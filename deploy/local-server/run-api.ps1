<#
.SYNOPSIS
  Keeps the ITP ERP API running (ADR-0022). Started by the scheduled task "ITP ERP API"
  at Windows startup as LOCAL SERVICE. Windows PowerShell 5.1 and PowerShell 7.

.DESCRIPTION
  Starts node.exe with config\erp.env (API, notification worker and the built web app on
  one port). When node stops for any reason other than stop.ps1 / update.ps1, it is
  started again after 5 seconds, then 10, 20, 40 and at most 60 seconds between
  attempts; the wait goes back to 5 seconds after a run of more than 5 minutes.
  The API's output goes to logs\api\api-<time>.log / .err.log (kept 30 days); this
  script's own lines go to logs\api\supervisor.log. Never prints a secret.
  Do not run this by hand; use start.ps1.
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\ITP-ERP'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$paths = Get-ItpPaths $InstallRoot
$settings = Get-ItpSettings $paths
function Log([string]$Message) { Write-ItpLog $paths.ApiLogs 'supervisor' $Message }

# A stop request (stop.ps1, update.ps1) stays until start.ps1 removes it; this account cannot.
if (Test-Path -LiteralPath $paths.StopFlag) { Log 'stop file present; not starting (use start.ps1)'; exit 0 }

# A node.exe left over from an earlier supervisor (e.g. the task was ended) holds the port: end it.
$leftover = Get-ItpApiProcess $paths
if ($leftover) {
    Log "ending leftover API process $($leftover.Id)"
    Stop-Process -Id $leftover.Id -Force
    Start-Sleep -Seconds 2
}

$backendDir = Join-Path $paths.App 'backend'
$serverJs = Join-Path $backendDir 'dist\server.js'
$delay = 5
Log "supervisor started (port $($settings.Port))"
while ($true) {
    $supervisorLog = Join-Path $paths.ApiLogs 'supervisor.log'
    if ((Test-Path -LiteralPath $supervisorLog) -and (Get-Item -LiteralPath $supervisorLog).Length -gt 5MB) {
        Move-Item -LiteralPath $supervisorLog -Destination "$supervisorLog.1" -Force
    }
    Remove-ItpOldFiles $paths.ApiLogs 'api-*.log' 30
    if (-not (Test-Path -LiteralPath $serverJs -PathType Leaf)) {
        Log "missing $serverJs (build not finished?); waiting 60 s"
        Start-Sleep -Seconds 60
        if (Test-Path -LiteralPath $paths.StopFlag) { Log 'stop requested; supervisor ends'; exit 0 }
        continue
    }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $outLog = Join-Path $paths.ApiLogs "api-$stamp.log"
    $errLog = Join-Path $paths.ApiLogs "api-$stamp.err.log"
    $arguments = '--env-file="{0}" "{1}"' -f $paths.EnvFile, $serverJs
    $started = Get-Date
    $proc = Start-Process -FilePath $settings.NodeExe -ArgumentList $arguments -WorkingDirectory $backendDir `
        -RedirectStandardOutput $outLog -RedirectStandardError $errLog -NoNewWindow -PassThru
    # Keeps the process handle, so ExitCode is available after the process ended.
    $null = $proc.Handle
    Write-ItpTextFile $paths.PidFile ([string]$proc.Id)
    Log "API started (process $($proc.Id), log $outLog)"
    $proc.WaitForExit()
    $code = $proc.ExitCode
    Remove-Item -LiteralPath $paths.PidFile -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $paths.StopFlag) {
        Log "API stopped on request (exit code $code); supervisor ends"
        exit 0
    }
    if (((Get-Date) - $started).TotalMinutes -gt 5) { $delay = 5 }
    Log "API ended unexpectedly (exit code $code); starting again in $delay s"
    Start-Sleep -Seconds $delay
    if (Test-Path -LiteralPath $paths.StopFlag) { Log 'stop requested; supervisor ends'; exit 0 }
    $delay = [Math]::Min($delay * 2, 60)
}
