<#
.SYNOPSIS
  Health report of the ITP ERP local server (ADR-0022). Windows PowerShell 5.1 and PowerShell 7.
  Run in PowerShell opened with "Run as administrator".

.DESCRIPTION
  Prints one line per check with OK, WARN or FAIL:
    Database   PostgreSQL service running and accepting connections
    API        scheduled task, API process and GET /api/health
    Worker     notification worker (from the health check) and the notification backlog
    Disk       free space on the ERP disk and the backup disk
    Backup     age of the newest nightly backup, and the last copy to the USB / second folder
    Photos     the last nightly copy of the bill photos (PUR-1; WARN when it failed), and any junction or
               symbolic link inside data\purchaser-photos (WARN; the folder itself a link: FAIL)
    Firewall   the ERP's firewall rule
  Exit code 0 = no FAIL, 1 = at least one FAIL. Shows no secret.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\status.ps1
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\ITP-ERP'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$script:failures = 0
function Report([string]$Level, [string]$Area, [string]$Text) {
    $color = 'Green'
    if ($Level -eq 'WARN') { $color = 'Yellow' }
    if ($Level -eq 'FAIL') { $color = 'Red'; $script:failures++ }
    Write-Host ('{0,-5} {1,-9} {2}' -f $Level, $Area, $Text) -ForegroundColor $color
}

function Report-Disk([string]$Area, [string]$Folder) {
    $root = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($Folder))
    $disk = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='{0}'" -f $root.TrimEnd('\')) -ErrorAction SilentlyContinue
    if (-not $disk) { Report 'FAIL' $Area "drive $root not found"; return }
    $freeGb = [math]::Round($disk.FreeSpace / 1GB, 1)
    $percent = [math]::Round(100 * $disk.FreeSpace / $disk.Size)
    $text = "$root $freeGb GB free ($percent %)"
    if ($freeGb -lt 2) { Report 'FAIL' $Area $text }
    elseif ($freeGb -lt 10 -or $percent -lt 10) { Report 'WARN' $Area "$text - make space soon" }
    else { Report 'OK' $Area $text }
}

$exitCode = 1
try {
    Assert-ItpAdmin
    $paths = Get-ItpPaths $InstallRoot
    $settings = Get-ItpSettings $paths
    Write-Host ("ITP ERP status  {0}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm'))

    # Database
    $service = Get-Service -Name $settings.PgService -ErrorAction SilentlyContinue
    $ready = Invoke-ItpNative -FilePath (Join-Path $settings.PgBin 'pg_isready.exe') -ArgumentList @('-q', '-h', $settings.PgHost, '-p', [string]$settings.PgPort)
    if (-not $service) { Report 'FAIL' 'Database' "service $($settings.PgService) not found" }
    elseif ($service.Status -ne 'Running') { Report 'FAIL' 'Database' "service $($settings.PgService) is $($service.Status)" }
    elseif ($ready -ne 0) { Report 'FAIL' 'Database' 'service running but not accepting connections' }
    else { Report 'OK' 'Database' "PostgreSQL running ($($settings.PgService))" }

    # API
    $task = Get-ScheduledTask -TaskName $ItpApiTaskName -ErrorAction SilentlyContinue
    $proc = Get-ItpApiProcess $paths
    $health = Get-ItpHealth ([int]$settings.Port)
    $taskState = 'missing'
    if ($task) { $taskState = "$($task.State)" }
    $procText = 'no API process'
    if ($proc) { $procText = "process $($proc.Id), up since $($proc.StartTime.ToString('yyyy-MM-dd HH:mm'))" }
    if ($health -eq 'ok' -or $health -eq 'degraded') { Report 'OK' 'API' "answering on port $($settings.Port); task $taskState; $procText" }
    elseif (Test-Path -LiteralPath $paths.UpdateMarker) { Report 'FAIL' 'API' 'an update did not finish: run update.ps1 -Resume (finish) or update.ps1 -Rollback (go back), or call the Master' }
    elseif (Test-Path -LiteralPath $paths.StopFlag) { Report 'FAIL' 'API' "stopped on request (stop.ps1 / update.ps1); task $taskState. Start with start.ps1" }
    else { Report 'FAIL' 'API' "health '$health'; task $taskState; $procText. See the newest api-*.err.log in $($paths.ApiLogs)" }

    # Worker (runs inside the API process)
    if ($health -eq 'ok') {
        $backlog = $null
        try {
            $backlog = (@(Invoke-ItpOwnerSql $settings $paths "SELECT count(*) FROM outbox_event WHERE processed_at IS NULL AND next_attempt_at < clock_timestamp() - interval '2 minutes';") -join '').Trim()
        } catch {
            $backlog = $null
        }
        if ($null -eq $backlog) { Report 'WARN' 'Worker' 'running; backlog could not be read' }
        elseif ([int]$backlog -gt 0) { Report 'WARN' 'Worker' "running, but $backlog notification event(s) waiting more than 2 minutes" }
        else { Report 'OK' 'Worker' 'notification worker running, nothing waiting' }
    } elseif ($health -eq 'degraded') {
        Report 'FAIL' 'Worker' 'notification worker or its database listener is not running (alerts are late). Restart: stop.ps1 then start.ps1'
    } else {
        Report 'FAIL' 'Worker' 'not running (the API is not running)'
    }

    # Disk
    Report-Disk 'Disk' $paths.Root
    Report-Disk 'Disk' $settings.BackupFolder

    # Backup
    $newest = Get-ItpNewestBackup $settings.BackupFolder $settings.Database
    if (-not $newest) {
        Report 'FAIL' 'Backup' "no backup in $($settings.BackupFolder)"
    } else {
        $stampText = $newest.Name.Substring($newest.Name.Length - 20, 15)
        $taken = [datetime]::ParseExact($stampText, 'yyyyMMdd-HHmmss', [System.Globalization.CultureInfo]::InvariantCulture)
        $hours = [math]::Round(((Get-Date) - $taken).TotalHours, 1)
        $text = "newest $($newest.Name), $hours hours old"
        if ($hours -gt 50) { Report 'FAIL' 'Backup' $text }
        elseif ($hours -gt 26) { Report 'WARN' 'Backup' "$text (last night's backup is missing)" }
        else { Report 'OK' 'Backup' $text }
    }
    if ($settings.CopyFolder) {
        if (Test-Path -LiteralPath $paths.LastBackup) {
            $last = Get-Content -LiteralPath $paths.LastBackup -Raw | ConvertFrom-Json
            if ($last.copy_ok) { Report 'OK' 'Backup' "copy in $($settings.CopyFolder) at $($last.time)" }
            else { Report 'WARN' 'Backup' "last copy to $($settings.CopyFolder) failed: $($last.copy_message)" }
        } else {
            Report 'WARN' 'Backup' 'no nightly backup has run yet'
        }
    }

    # Photos (PUR-1, docs/engineering/pur-1-contract.md 7.7 point 2): the last nightly bill photo copy.
    if (Test-Path -LiteralPath $paths.LastBackup) {
        $lastPhotos = Get-Content -LiteralPath $paths.LastBackup -Raw | ConvertFrom-Json
        if ($lastPhotos.PSObject.Properties.Name -contains 'photos_ok') {
            if ($lastPhotos.photos_ok) { Report 'OK' 'Photos' "bill photos copied at $($lastPhotos.time) ($($lastPhotos.photos_copied) new)" }
            else { Report 'WARN' 'Photos' "bill photo copy failed: $($lastPhotos.photos_message)" }
        }
    }

    # Photos (Security MINOR-2): the photo folder and everything inside it must be real folders and files.
    if (Test-Path -LiteralPath $paths.PurchaserPhotos) {
        if (Test-ItpReparsePoint $paths.PurchaserPhotos) {
            Report 'FAIL' 'Photos' "$($paths.PurchaserPhotos) is a link, not a real folder. Ask the Master."
        } else {
            $photoLinks = @(Find-ItpReparsePoints $paths.PurchaserPhotos)
            if ($photoLinks.Count -gt 0) {
                Report 'WARN' 'Photos' "$($photoLinks.Count) link(s) inside the photo folder (never copied; ask the Master), first: $($photoLinks[0])"
            } else {
                Report 'OK' 'Photos' 'no link inside the photo folder'
            }
        }
    }

    # Firewall
    $rule = Get-NetFirewallRule -Group $ItpFirewallGroup -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $rule) { Report 'FAIL' 'Firewall' 'ERP rule missing: staff PCs cannot connect (run install.ps1 again)' }
    elseif ("$($rule.Enabled)" -ne 'True') { Report 'FAIL' 'Firewall' 'ERP rule is disabled' }
    else { Report 'OK' 'Firewall' "$($rule.DisplayName)" }
    $privateNetworks = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { "$($_.NetworkCategory)" -eq 'Private' }).Count
    if ($privateNetworks -eq 0) { Report 'WARN' 'Firewall' "no network of this PC is 'Private': the rule does not apply, staff devices cannot connect" }

    Write-Host ''
    foreach ($ip in Get-ItpLanAddresses) { Write-Host "Staff address: http://${ip}:$($settings.Port)/" }
    if ($script:failures -eq 0) { Write-Host 'STATUS OK' -ForegroundColor Green; $exitCode = 0 }
    else { Write-Host "STATUS: $($script:failures) problem(s)" -ForegroundColor Red }
} catch {
    Write-Host ('STATUS CHECK FAILED: ' + $_.Exception.Message) -ForegroundColor Red
}
exit $exitCode
