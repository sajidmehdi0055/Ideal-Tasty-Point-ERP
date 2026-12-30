<#
.SYNOPSIS
  Keeps the ITP ERP API running (ADR-0022). Started by the scheduled task "ITP ERP API"
  at Windows startup as LOCAL SERVICE. Windows PowerShell 5.1 and PowerShell 7.

.DESCRIPTION
  Starts node.exe with config\erp.env (API, notification worker and the built web app on
  one port). When node stops for any reason other than stop.ps1 / update.ps1, it is
  started again after 5 seconds, then 10, 20, 40 and at most 60 seconds between
  attempts; the wait goes back to 5 seconds after a run of more than 5 minutes.

  It does not start while control\stop.flag exists (stop.ps1) or while an update is
  unfinished (control\update-in-progress.json): only start.ps1 / update.ps1, run by an
  administrator, clear those.

  Logs in logs\api: the API's output goes to api-<yyyyMMdd>.log, a new file every day
  and whenever a file reaches 50 MB (api-<yyyyMMdd>-1.log, ...); error output to
  api-<yyyyMMdd>.err.log; files older than 30 days are removed. This script's own lines
  go to supervisor.log (5 MB, one older file kept). Never prints a secret.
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
$maxLogBytes = 50MB
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Log([string]$Message) {
    $supervisorLog = Join-Path $paths.ApiLogs 'supervisor.log'
    if ((Test-Path -LiteralPath $supervisorLog) -and (Get-Item -LiteralPath $supervisorLog).Length -gt 5MB) {
        Move-Item -LiteralPath $supervisorLog -Destination "$supervisorLog.1" -Force
    }
    Write-ItpLog $paths.ApiLogs 'supervisor' $Message
}

# Today's API log file that is still below the size limit.
function Get-ApiLogPath([string]$Day) {
    for ($n = 0; $n -lt 10000; $n++) {
        $name = "api-$Day.log"
        if ($n -gt 0) { $name = "api-$Day-$n.log" }
        $candidate = Join-Path $paths.ApiLogs $name
        if (-not (Test-Path -LiteralPath $candidate) -or (Get-Item -LiteralPath $candidate).Length -lt $maxLogBytes) { return $candidate }
    }
    throw 'too many API log files for one day'
}

function Test-MustNotRun {
    if (Test-Path -LiteralPath $paths.StopFlag) { Log 'stop file present; not running (use start.ps1)'; return $true }
    if (Test-Path -LiteralPath $paths.UpdateMarker) { Log 'an update is unfinished; not running (use update.ps1 -Resume or -Rollback)'; return $true }
    if (Test-ItpQuickLoginLine $paths.EnvFile) { Log 'erp.env contains TEST_QUICK_LOGIN or TEST_OWNER_LOGIN (password-free test login, laptop test copy only); not running. Remove that line.'; return $true }
    return $false
}

if (Test-MustNotRun) { exit 0 }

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
    Remove-ItpOldFiles $paths.ApiLogs 'api-*.log' 30
    if (-not (Test-Path -LiteralPath $serverJs -PathType Leaf)) {
        Log "missing $serverJs (build not finished?); waiting 60 s"
        Start-Sleep -Seconds 60
        if (Test-MustNotRun) { exit 0 }
        continue
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $settings.NodeExe
    $psi.Arguments = '--env-file="{0}" "{1}"' -f $paths.EnvFile, $serverJs
    $psi.WorkingDirectory = $backendDir
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $started = Get-Date
    $proc = [System.Diagnostics.Process]::Start($psi)
    # Error output is small (start-up problems, crashes): read aside, written when the process ends.
    $errorTask = $proc.StandardError.ReadToEndAsync()
    Write-ItpTextFile $paths.PidFile ([string]$proc.Id)
    Log "API started (process $($proc.Id))"

    # The API's output, line by line, into a file per day and per 50 MB.
    $writer = $null
    $writerDay = ''
    $writerBytes = 0
    try {
        while ($true) {
            $line = $proc.StandardOutput.ReadLine()
            if ($null -eq $line) { break }
            $day = Get-Date -Format 'yyyyMMdd'
            if ($null -eq $writer -or $day -ne $writerDay -or $writerBytes -ge $maxLogBytes) {
                if ($writer) { $writer.Dispose(); $writer = $null }
                $logPath = Get-ApiLogPath $day
                $writerBytes = 0
                if (Test-Path -LiteralPath $logPath) { $writerBytes = (Get-Item -LiteralPath $logPath).Length }
                $writer = New-Object System.IO.StreamWriter($logPath, $true, $utf8)
                $writer.AutoFlush = $true
                $writerDay = $day
                Remove-ItpOldFiles $paths.ApiLogs 'api-*.log' 30
            }
            $writer.WriteLine($line)
            $writerBytes += $line.Length + 2
        }
    } finally {
        if ($writer) { $writer.Dispose() }
    }
    $proc.WaitForExit()
    $code = $proc.ExitCode
    $errorText = $errorTask.Result
    if ($errorText) {
        $errPath = Join-Path $paths.ApiLogs ('api-{0}.err.log' -f (Get-Date -Format 'yyyyMMdd'))
        [System.IO.File]::AppendAllText($errPath, ((Get-Date -Format 's') + "`r`n" + $errorText + "`r`n"), $utf8)
    }
    Remove-Item -LiteralPath $paths.PidFile -Force -ErrorAction SilentlyContinue
    if (Test-MustNotRun) {
        Log "API stopped on request (exit code $code); supervisor ends"
        exit 0
    }
    if (((Get-Date) - $started).TotalMinutes -gt 5) { $delay = 5 }
    Log "API ended unexpectedly (exit code $code); starting again in $delay s"
    Start-Sleep -Seconds $delay
    if (Test-MustNotRun) { exit 0 }
    $delay = [Math]::Min($delay * 2, 60)
}
