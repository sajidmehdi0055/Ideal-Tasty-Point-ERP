<#
.SYNOPSIS
  Nightly backup of the ITP ERP database (ADR-0017 D-03, ADR-0022). Run by the scheduled
  task "ITP ERP nightly backup" as SYSTEM; may also be run by hand as administrator.
  Windows PowerShell 5.1 and PowerShell 7.

.DESCRIPTION
  1. backend\scripts\backup\backup.ps1 -Mode local writes itp-erp-<db>-<time>.dump and its
     .sha256 into the backup folder (settings.json BackupFolder) and removes backups older
     than RetentionDays there. The database owner login comes from config\pgpass.conf.
  2. If CopyFolder is set (a USB drive or a second disk): copies both files there, checks
     the SHA-256 of the copy, and removes copies older than RetentionDays there (only files
     named exactly like ERP backups). A copy folder this script creates on an NTFS drive is
     for SYSTEM and Administrators only. The copies are NOT encrypted: protect a USB drive
     with BitLocker To Go. A missing USB drive is reported, the backup itself
     still counts.
  3. Writes logs\last-backup.json (time, file, result; no secrets) for status.ps1, and appends
     everything to logs\backup-<yyyyMM>.log.
  The Purchaser bill photos are no longer copied (Purchaser module removed, owner decision
  2026-12-15); an existing <BackupFolder>\purchaser-photos mirror is left as it is.
  Exit code 0 = backup written (and copied, if a copy folder is set), 1 = backup failed,
  2 = backup written but the copy failed.
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\ITP-ERP'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$paths = Get-ItpPaths $InstallRoot
$transcript = $false
$exitCode = 1
$record = [ordered]@{
    time = (Get-Date -Format 's'); ok = $false; file = $null; size_bytes = $null
    copy_target = $null; copy_ok = $false; copy_message = 'no copy folder set'
}
try {
    Start-Transcript -LiteralPath (Join-Path $paths.Logs ('backup-{0}.log' -f (Get-Date -Format 'yyyyMM'))) -Append | Out-Null
    $transcript = $true
    $settings = Get-ItpSettings $paths
    $result = Invoke-ItpBackup $settings $paths
    if (-not $result.Ok) { throw 'backup.ps1 did not write a backup (see the lines above)' }
    $record.ok = $true
    $record.file = Split-Path -Leaf $result.File
    $record.size_bytes = (Get-Item -LiteralPath $result.File).Length
    $exitCode = 0

    if ($settings.CopyFolder) {
        $record.copy_target = $settings.CopyFolder
        try {
            $drive = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($settings.CopyFolder))
            if (-not (Test-Path -LiteralPath $drive)) { throw "drive $drive is not connected" }
            if (-not (Test-Path -LiteralPath $settings.CopyFolder)) {
                [void](New-Item -ItemType Directory -Path $settings.CopyFolder)
                # On an NTFS drive the copy folder is for SYSTEM and Administrators only. A FAT / exFAT
                # USB drive has no permissions: whoever holds the drive can read the copies (encrypt it).
                if ((New-Object System.IO.DriveInfo($drive)).DriveFormat -eq 'NTFS') { Set-ItpAcl -Path $settings.CopyFolder -Directory }
            }
            $target = Join-Path $settings.CopyFolder (Split-Path -Leaf $result.File)
            Copy-Item -LiteralPath $result.File -Destination $target -Force
            Copy-Item -LiteralPath "$($result.File).sha256" -Destination "$target.sha256" -Force
            $expected = ((Get-Content -LiteralPath "$($result.File).sha256" -Raw).Trim() -split '\s+')[0]
            $actual = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actual -ne $expected) {
                Remove-Item -LiteralPath $target, "$target.sha256" -Force -ErrorAction SilentlyContinue
                throw 'the copy is damaged (SHA-256 differs); it was removed'
            }
            # Retention in the copy folder: only files named exactly like this database's backups.
            $pattern = '^itp-erp-' + [regex]::Escape($settings.Database) + '-[0-9]{8}-[0-9]{6}\.dump$'
            $limit = (Get-Date).AddDays(-[int]$settings.RetentionDays)
            Get-ChildItem -LiteralPath $settings.CopyFolder -File |
                Where-Object { $_.Name -cmatch $pattern -and $_.LastWriteTime -lt $limit -and $_.FullName -ne $target } |
                ForEach-Object {
                    Remove-Item -LiteralPath $_.FullName -Force
                    if (Test-Path -LiteralPath "$($_.FullName).sha256") { Remove-Item -LiteralPath "$($_.FullName).sha256" -Force }
                    Write-Host "Copy retention: removed $($_.FullName)"
                }
            $record.copy_ok = $true
            $record.copy_message = 'copied and checked'
            Write-Host "COPY OK: $target"
        } catch {
            $record.copy_message = $_.Exception.Message
            Write-Host ('COPY FAILED: ' + $_.Exception.Message)
            $exitCode = 2
        }
    }

} catch {
    Write-Host ('NIGHTLY BACKUP FAILED: ' + $_.Exception.Message)
    $exitCode = 1
} finally {
    try { Write-ItpTextFile $paths.LastBackup (New-Object psobject -Property $record | ConvertTo-Json) } catch { Write-Host 'could not write last-backup.json' }
    if ($transcript) { Stop-Transcript | Out-Null }
}
exit $exitCode
