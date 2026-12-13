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
  3. PUR-1 (docs/engineering/pur-1-contract.md 7.7 point 2): after the dump succeeded, copies new
     bill photos from data\purchaser-photos into <BackupFolder>\purchaser-photos (and into
     <CopyFolder>\purchaser-photos when a copy folder is set) with robocopy /E /XJ /XC /XN /XO /XD _probe:
     only files not yet in the mirror are copied, a file already there is never overwritten, nothing
     is deleted in the target (never /MIR or /PURGE). Dump first, then photos: every photo a dump
     references was on disk before its row committed. The photo mirror is never pruned by retention.
  4. Writes logs\last-backup.json (time, file, result, photos_ok / photos_copied / photos_message;
     no secrets) for status.ps1, and appends everything to logs\backup-<yyyyMM>.log.
  Exit code 0 = backup written (and copied, if a copy folder is set), 1 = backup failed,
  2 = backup written but a copy (dump or photos) failed.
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
    photos_ok = $false; photos_copied = 0; photos_message = 'not run'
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

    # Bill photos (PUR-1 7.7 point 2), only after the dump succeeded.
    try {
        if (-not (Test-Path -LiteralPath $paths.PurchaserPhotos)) {
            $record.photos_ok = $true
            $record.photos_message = 'no bill photo folder'
        } else {
            $targets = @(Join-Path $settings.BackupFolder 'purchaser-photos')
            if ($settings.CopyFolder -and $record.copy_ok) { $targets += (Join-Path $settings.CopyFolder 'purchaser-photos') }
            $copied = 0
            foreach ($target in $targets) {
                $photoCopy = Copy-ItpPhotos $paths.PurchaserPhotos $target
                if (-not $photoCopy.Ok) { throw "robocopy into $target failed (exit code $($photoCopy.Code))" }
                if ($target -eq $targets[0]) { $copied = $photoCopy.Copied }
                Write-Host "PHOTOS OK: $target ($($photoCopy.Copied) new)"
            }
            $record.photos_ok = $true
            $record.photos_copied = $copied
            $record.photos_message = 'copied'
        }
    } catch {
        $record.photos_message = $_.Exception.Message
        Write-Host ('PHOTO COPY FAILED: ' + $_.Exception.Message)
        $exitCode = 2
    }
} catch {
    Write-Host ('NIGHTLY BACKUP FAILED: ' + $_.Exception.Message)
    $exitCode = 1
} finally {
    try { Write-ItpTextFile $paths.LastBackup (New-Object psobject -Property $record | ConvertTo-Json) } catch { Write-Host 'could not write last-backup.json' }
    if ($transcript) { Stop-Transcript | Out-Null }
}
exit $exitCode
