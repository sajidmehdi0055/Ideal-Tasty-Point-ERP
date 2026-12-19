<#
.SYNOPSIS
  Checks a backup of the ITP ERP by restoring it into a separate test database (ADR-0017 D-03,
  ADR-0022). Windows PowerShell 5.1 and PowerShell 7. Run in PowerShell opened with
  "Run as administrator".

.DESCRIPTION
  Runs backend\scripts\backup\restore-test.ps1 -Mode local as the database owner login
  (config\pgpass.conf): checks the SHA-256, restores into <db>_restore_check, compares the
  row count of every table with the real database, prints PASS or FAIL and drops the test
  database again. The real database is only read.
  Without -DumpFile the newest backup in the backup folder is checked. Best right after a
  backup, before the restaurant opens (rows added after the backup show as differences).
  Mahir 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.5; restored from PUR-1 7.7 point 3): also checks that every bill file the
  restored database names is in <BackupFolder>\bill-files with its size and SHA-256 (every
  file, every run) and prints "Bill files: n present, m missing, k changed"; missing or changed fails.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\restore-test.ps1
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\ITP-ERP',
    [string]$DumpFile = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$exitCode = 1
try {
    Assert-ItpAdmin
    $paths = Get-ItpPaths $InstallRoot
    $settings = Get-ItpSettings $paths
    if (-not $DumpFile) {
        $newest = Get-ItpNewestBackup $settings.BackupFolder $settings.Database
        if (-not $newest) { throw "no backup found in $($settings.BackupFolder)" }
        $DumpFile = $newest.FullName
    }
    Write-Host "Checking $DumpFile"
    Set-ItpOwnerPgEnv $settings $paths
    $checker = Join-Path $paths.App 'backend\scripts\backup\restore-test.ps1'
    $shell = (Get-Process -Id $PID).Path
    $fileMirror = Join-Path $settings.BackupFolder 'bill-files'
    $exitCode = Invoke-ItpNative -FilePath $shell -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', $checker, '-DumpFile', $DumpFile, '-Database', $settings.Database, '-Mode', 'local', '-BillFilesFolder', $fileMirror)
} catch {
    Write-Host ('RESTORE TEST NOT RUN: ' + $_.Exception.Message) -ForegroundColor Red
    $exitCode = 1
}
exit $exitCode
