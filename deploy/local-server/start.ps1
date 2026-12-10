<#
.SYNOPSIS
  Starts the ITP ERP (ADR-0022) and waits until it is healthy. Windows PowerShell 5.1 and PowerShell 7.
  Run in PowerShell opened with "Run as administrator".

.DESCRIPTION
  Starts the PostgreSQL service if needed, enables and starts the scheduled task
  "ITP ERP API" and waits up to 90 seconds for /api/health to say ok.
  Refuses while an update is unfinished (control\update-in-progress.json): then use
  update.ps1 -Resume or update.ps1 -Rollback.
  Exit code 0 = running and healthy, 1 = not.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\start.ps1
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\ITP-ERP'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$exitCode = 1
try {
    Assert-ItpAdmin
    $paths = Get-ItpPaths $InstallRoot
    $settings = Get-ItpSettings $paths
    Start-ItpApi $settings $paths
    Write-Host 'Starting the ERP; waiting for the health check...'
    $status = Wait-ItpHealth ([int]$settings.Port) 90
    if ($status -eq 'ok') {
        Write-Host 'ERP STARTED' -ForegroundColor Green
        Write-Host "On this PC: http://localhost:$($settings.Port)/"
        foreach ($ip in Get-ItpLanAddresses) { Write-Host "Staff:      http://${ip}:$($settings.Port)/" }
        $exitCode = 0
    } else {
        Write-Host "ERP NOT HEALTHY (status: $status). Run status.ps1 and look at the newest files in $($paths.ApiLogs)." -ForegroundColor Red
    }
} catch {
    Write-Host ('START FAILED: ' + $_.Exception.Message) -ForegroundColor Red
}
exit $exitCode
