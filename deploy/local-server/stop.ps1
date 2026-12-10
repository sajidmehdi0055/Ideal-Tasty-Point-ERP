<#
.SYNOPSIS
  Stops the ITP ERP (ADR-0022). Windows PowerShell 5.1 and PowerShell 7.
  Run in PowerShell opened with "Run as administrator".

.DESCRIPTION
  Asks the API to stop (stop file): it ends the live streams, lets the notification
  event in progress finish and closes its database connections. If it has not stopped
  after -TimeoutSeconds it is ended; no data is lost, because every change is one
  database transaction. The database (PostgreSQL service) keeps running, so the
  nightly backup still works.

  The ERP starts again at the next Windows start, or with start.ps1. With -Disable it
  stays stopped also after a Windows restart, until start.ps1 is run.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\stop.ps1
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\ITP-ERP',
    [ValidateRange(5, 300)]
    [int]$TimeoutSeconds = 20,
    [switch]$Disable
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$exitCode = 1
try {
    Assert-ItpAdmin
    $paths = Get-ItpPaths $InstallRoot
    [void](Get-ItpSettings $paths)
    Stop-ItpApi $paths -TimeoutSeconds $TimeoutSeconds -Disable:$Disable
    if (Get-ItpApiProcess $paths) { throw 'the API process is still running' }
    if ($Disable) {
        Write-Host 'ERP STOPPED (stays stopped after a restart until start.ps1 is run)' -ForegroundColor Yellow
    } else {
        Write-Host 'ERP STOPPED (starts again at the next Windows start, or with start.ps1)' -ForegroundColor Yellow
    }
    $exitCode = 0
} catch {
    Write-Host ('STOP FAILED: ' + $_.Exception.Message) -ForegroundColor Red
}
exit $exitCode
