<#
.SYNOPSIS
  Brings the bill photos back after a full restore of the ITP ERP database (PUR-1,
  docs/engineering/pur-1-contract.md 7.7 point 4; LOCAL-SERVER.md section 10). Windows
  PowerShell 5.1 and PowerShell 7. Run in PowerShell opened with "Run as administrator",
  BEFORE the ERP is started on the restored database.

.DESCRIPTION
  1. Copies photos that are missing in C:\ITP-ERP\data\purchaser-photos from the backup mirror
     (<BackupFolder>\purchaser-photos, or -PhotoBackup) with robocopy /E /XC /XN /XO /XD _probe:
     a file that is already there is never overwritten here.
  2. For EVERY purchaser_photo row of the restored database: a live file whose SHA-256 differs
     from its row (re-check N-4) is replaced by the backup copy whose SHA-256 matches. The old file
     is first moved to C:\ITP-ERP\data\purchaser-photos-replaced\<date>\ so nothing is lost. A row
     whose backup copy does not match either is listed for the Master (restore it from an older
     USB copy).
  3. Applies the bill photo folder rights again (Set-ItpPhotoFolderAcl).
  Exit code 0 = every photo matches its row, 1 = at least one photo is missing or changed (listed).

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\restore-photos.ps1
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\ITP-ERP',
    [string]$PhotoBackup = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$exitCode = 1
try {
    Assert-ItpAdmin
    $paths = Get-ItpPaths $InstallRoot
    $settings = Get-ItpSettings $paths
    if (-not $PhotoBackup) { $PhotoBackup = Join-Path $settings.BackupFolder 'purchaser-photos' }
    if (-not (Test-Path -LiteralPath $PhotoBackup -PathType Container)) { throw "photo backup folder not found: $PhotoBackup" }
    foreach ($dir in @($paths.Data, $paths.PurchaserPhotos)) {
        if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir) }
        if (Test-ItpReparsePoint $dir) { throw "$dir is a link, not a real folder. Nothing was changed. Ask the Master." }
    }

    # 1. Missing files back from the mirror (never overwriting here).
    $copy = Copy-ItpPhotos $PhotoBackup $paths.PurchaserPhotos
    if (-not $copy.Ok) { throw "robocopy from $PhotoBackup failed (exit code $($copy.Code))" }
    Write-Host "Copied back: $($copy.Copied) missing photo(s)"

    # 2. Every row: the live file must have the row's SHA-256; otherwise a matching backup copy replaces it.
    $rows = @(Invoke-ItpOwnerSql $settings $paths "SELECT storage_path || '|' || sha256 FROM purchaser_photo ORDER BY storage_path" |
        Where-Object { $_ -ne $null -and "$_" -ne '' })
    $replacedRoot = Join-Path (Join-Path $paths.Data 'purchaser-photos-replaced') (Get-Date -Format 'yyyyMMdd-HHmmss')
    $ok = 0; $replaced = 0; $unmatched = 0
    foreach ($row in $rows) {
        $parts = "$row".Split('|')
        if ($parts.Count -ne 2 -or $parts[0] -cnotmatch '^[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}\.(jpg|png|webp)$') { $unmatched++; Write-Host "Row not understood: $row"; continue }
        $relative = $parts[0] -replace '/', '\'
        $live = Join-Path $paths.PurchaserPhotos $relative
        $liveHash = ''
        if (Test-Path -LiteralPath $live -PathType Leaf) { $liveHash = (Get-FileHash -LiteralPath $live -Algorithm SHA256).Hash.ToLowerInvariant() }
        if ($liveHash -eq $parts[1]) { $ok++; continue }
        $copyFile = Join-Path $PhotoBackup $relative
        $copyHash = ''
        if (Test-Path -LiteralPath $copyFile -PathType Leaf) { $copyHash = (Get-FileHash -LiteralPath $copyFile -Algorithm SHA256).Hash.ToLowerInvariant() }
        if ($copyHash -ne $parts[1]) {
            $unmatched++
            Write-Host "NO MATCHING COPY (tell the Master; try an older USB copy): $($parts[0])"
            continue
        }
        if ($liveHash) {
            $aside = Join-Path $replacedRoot $relative
            $asideDir = Split-Path -Parent $aside
            if (-not (Test-Path -LiteralPath $asideDir)) { [void](New-Item -ItemType Directory -Path $asideDir -Force) }
            Move-Item -LiteralPath $live -Destination $aside
        }
        $liveDir = Split-Path -Parent $live
        if (-not (Test-Path -LiteralPath $liveDir)) { [void](New-Item -ItemType Directory -Path $liveDir -Force) }
        Copy-Item -LiteralPath $copyFile -Destination $live -Force
        $replaced++
        Write-Host "Replaced from the backup copy: $($parts[0])"
    }
    if (Test-Path -LiteralPath $replacedRoot) { Set-ItpAcl -Path (Split-Path -Parent $replacedRoot) -Directory }

    # 3. The folder rights again (files copied in get the inherited entries).
    Set-ItpPhotoFolderAcl $paths.PurchaserPhotos
    if (-not (Test-Path -LiteralPath $paths.PhotoProbe)) { [void](New-Item -ItemType Directory -Path $paths.PhotoProbe) }
    Set-ItpAcl -Path $paths.PhotoProbe -ModifySids @($ItpSidLocalService) -Directory
    Write-Host "Photos: $($rows.Count) rows, $ok matched, $replaced replaced from the backup, $unmatched without a matching copy"
    if ($unmatched -gt 0) { throw "$unmatched photo(s) have no matching copy; the list is above" }
    Write-Host 'PHOTO RESTORE OK'
    $exitCode = 0
} catch {
    Write-Host ('PHOTO RESTORE NOT COMPLETE: ' + $_.Exception.Message) -ForegroundColor Red
    $exitCode = 1
}
exit $exitCode
