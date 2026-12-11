<#
.SYNOPSIS
  Updates the ITP ERP from a Git bundle (ADR-0022). Windows PowerShell 5.1 and PowerShell 7.
  Run in PowerShell opened with "Run as administrator", from C:\ (not from inside C:\ITP-ERP).

.DESCRIPTION
  While the ERP keeps running:
   1. Checks that the bundle carries exactly the commit named with -ExpectedCommit (the
      Master sends that id separately from the file), that it is a valid bundle and a
      fast-forward of the installed version (never a rewrite of history).
      Already up to date: nothing happens.
   2. Prepares the new version in <InstallRoot>\staging: a copy of the program moved
      forward to the new commit, npm ci, builds of backend and frontend.
   3. Read-only data check of the new version (backend\scripts\pre-update-check.sql):
      data that a new migration would refuse (e.g. look-alike names in POS setup) stops
      the update here, with the rows to fix. Nothing was changed; the ERP keeps running.
   4. Backup (backup.ps1, as every night). No backup = no update.
  Then the short stop:
   5. Writes control\update-in-progress.json and stops the ERP.
   6. Swaps the folders: app -> app.previous (kept, with its build, for going back),
      staging -> app.
   7. Database migrations, then runtime grants (every time, backend/README.md).
   8. Starts the ERP, waits for the health check, removes the marker.

  On a failure:
  - in steps 1-4: nothing was changed; the installed version keeps running.
  - after the stop, before any database migration was applied: app.previous is swapped
    back and started ("UPDATE FAILED - OLD VERSION RUNNING"); no download, no rebuild.
  - after a migration was applied: the ERP stays stopped ("UPDATE FAILED - ERP STOPPED").
    Going back then means restoring the backup from step 4, which needs the owner's
    approval (LOCAL-SERVER.md, "Full restore"). Call the Master.

  Power cut or closed window in the middle: the marker stays, and start.ps1 and the
  start-at-boot task refuse to start the ERP. Then run
    update.ps1 -Resume     finishes the update (swap if needed, migrations, grants, start)
    update.ps1 -Rollback   goes back to app.previous (only while no migration was applied)
  Everything is written to logs\update-<time>.log.

.PARAMETER Bundle
  The .bundle file the Master gave you, e.g. E:\itp-erp-20261215.bundle.

.PARAMETER ExpectedCommit
  The full commit id (40 characters) of the new version, sent by the Master separately
  from the bundle file. A bundle with any other content is refused.

.PARAMETER Resume
  Finish an update that was interrupted (no -Bundle needed).

.PARAMETER Rollback
  Go back from an interrupted or failed update to the previous program, if the database
  was not changed yet (no -Bundle needed).

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\update.ps1 -Bundle E:\itp-erp-20261215.bundle -ExpectedCommit 0123456789abcdef0123456789abcdef01234567
#>
[CmdletBinding()]
param(
    [string]$Bundle = '',
    [string]$ExpectedCommit = '',
    [string]$InstallRoot = 'C:\ITP-ERP',
    [switch]$Resume,
    [switch]$Rollback
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

function Phase([string]$Text) { Write-Host ''; Write-Host ('== ' + $Text) -ForegroundColor Cyan }

function Get-Head([string]$Dir) {
    return (@(Invoke-ItpGit $settings $paths @('rev-parse', 'HEAD') $Dir)[0]).Trim()
}

function Test-Built([string]$Dir) {
    return (Test-Path -LiteralPath (Join-Path $Dir 'backend\dist\server.js') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $Dir 'frontend\dist\index.html') -PathType Leaf)
}

function Write-Marker($Values) {
    Write-ItpTextFile $paths.UpdateMarker (New-Object psobject -Property $Values | ConvertTo-Json)
}

function Read-Marker {
    if (-not (Test-Path -LiteralPath $paths.UpdateMarker -PathType Leaf)) { return $null }
    $m = Get-Content -LiteralPath $paths.UpdateMarker -Raw | ConvertFrom-Json
    foreach ($name in @('old_commit', 'new_commit', 'backup_file', 'migrations_before')) {
        if (-not $m.PSObject.Properties[$name]) { throw "update-in-progress.json is damaged (no $name). Call the Master." }
    }
    Assert-ItpCommitHash ([string]$m.old_commit)
    Assert-ItpCommitHash ([string]$m.new_commit)
    return $m
}

# Removes one of this installation's own program copies (staging, app.previous, app.failed).
function Remove-ProgramCopy([string]$Dir) {
    if (-not (Test-Path -LiteralPath $Dir)) { return }
    if (@($paths.Staging, $paths.Previous, $paths.Failed) -notcontains $Dir) { throw "refusing to remove $Dir" }
    if (Test-ItpReparsePoint $Dir) { throw "$Dir is a link, not a real folder. Call the Master." }
    # rd copes with read-only files and deep node_modules folders better than Remove-Item in Windows PowerShell 5.1.
    Invoke-ItpNative -FilePath 'cmd.exe' -ArgumentList @('/d', '/c', 'rd', '/s', '/q', $Dir) | Out-Null
    if (Test-Path -LiteralPath $Dir) { throw "could not remove the old program copy $Dir. Close every window and program inside it and try again." }
}

# No process may stand inside a folder that is renamed.
function Exit-ProgramFolders {
    Set-Location -LiteralPath $paths.Root
    [System.Environment]::CurrentDirectory = $paths.Root
}

function Move-Folder([string]$From, [string]$To) {
    try {
        Rename-Item -LiteralPath $From -NewName (Split-Path -Leaf $To)
    } catch {
        throw "could not rename $From to $To ($($_.Exception.Message)). Close every window and program that is inside $($paths.Root) and try again."
    }
}

# app -> app.previous, staging -> app. The earlier app.previous is replaced.
function Switch-ToNew {
    Exit-ProgramFolders
    Remove-ProgramCopy $paths.Previous
    Move-Folder $paths.App $paths.Previous
    try {
        Move-Folder $paths.Staging $paths.App
    } catch {
        Move-Folder $paths.Previous $paths.App
        throw
    }
}

# app -> app.failed (kept for the Master), app.previous -> app.
function Switch-ToPrevious {
    Exit-ProgramFolders
    Remove-ProgramCopy $paths.Failed
    Move-Folder $paths.App $paths.Failed
    try {
        Move-Folder $paths.Previous $paths.App
    } catch {
        Move-Folder $paths.Failed $paths.App
        throw
    }
}

# Step 3: read-only checks shipped with the new version, run while the ERP keeps running.
# Each output line of the SQL is a problem a migration would refuse; then nothing is stopped.
function Assert-PreUpdateCheck([string]$AppDir) {
    $file = Join-Path $AppDir 'backend\scripts\pre-update-check.sql'
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return }
    $problems = @(Invoke-ItpOwnerSql $settings $paths (Get-Content -LiteralPath $file -Raw) | Where-Object { "$_".Trim() -ne '' })
    if ($problems.Count -gt 0) {
        # The open-day line (POS-3 update) has its own heading; every other line is a look-alike name.
        $openDay = @($problems | Where-Object { "$_".Trim() -like 'A business day is open*' })
        $names = @($problems | Where-Object { "$_".Trim() -notlike 'A business day is open*' })
        $todo = @()
        if ($names.Count -gt 0) {
            Write-Host 'These names in POS setup look the same (hidden characters are shown as <U+....>):' -ForegroundColor Red
            foreach ($line in $names) { Write-Host ('  ' + $line) -ForegroundColor Red }
            $todo += 'open POS setup and rename one of the names that look the same (listed above)'
        }
        if ($openDay.Count -gt 0) {
            Write-Host 'A business day is still open in POS:' -ForegroundColor Red
            foreach ($line in $openDay) { Write-Host ('  ' + "$line".Trim()) -ForegroundColor Red }
            $todo += 'close the business day in POS (Business days)'
        }
        throw ('the data is not ready for this update. First ' + ($todo -join ', and ') + '; then run the update again. Nothing was changed.')
    }
}

# Steps 7 and 8: the program in app is the new one.
function Complete-Update($Marker) {
    Phase 'Database migrations and runtime grants'
    Invoke-ItpMigrate $settings $paths
    Invoke-ItpRuntimeGrants $settings $paths
    Phase 'Starting the ERP'
    Start-ItpApi $settings $paths -DuringUpdate
    $status = Wait-ItpHealth ([int]$settings.Port) 120
    if ($status -ne 'ok') { throw "the new version did not become healthy (status: $status)" }
    Remove-Item -LiteralPath $paths.UpdateMarker -Force
    Write-Host ''
    Write-Host ("UPDATE OK: {0} -> {1}" -f ([string]$Marker.old_commit).Substring(0, 10), ([string]$Marker.new_commit).Substring(0, 10)) -ForegroundColor Green
    Write-Host "The previous program is kept in $($paths.Previous) until the next update."
}

# Back to the previous program; only while the database is as before the update.
# Returns $true when the old version runs again.
function Undo-Update($Marker, [string]$Reason) {
    $migrationsNow = -1
    try { $migrationsNow = Get-ItpMigrationCount $settings $paths } catch { $migrationsNow = -1 }
    if ([int]$Marker.migrations_before -lt 0 -or $migrationsNow -ne [int]$Marker.migrations_before) {
        try { Stop-ItpApi $paths } catch { Write-Host ('Could not stop the API: ' + $_.Exception.Message) }
        Write-Host 'UPDATE FAILED - ERP STOPPED.' -ForegroundColor Red
        Write-Host 'The database was already changed by the new version (or could not be read), so the old version is not started on it.' -ForegroundColor Red
        Write-Host "Backup made just before the update: $($Marker.backup_file)" -ForegroundColor Red
        Write-Host 'Call the Master. Either the cause is fixed and "update.ps1 -Resume" finishes the update, or that backup is restored, which needs the owner''s approval (LOCAL-SERVER.md, Full restore).' -ForegroundColor Red
        return $false
    }
    Write-Host 'No database change was made. Going back to the previous program...'
    try {
        Stop-ItpApi $paths
        $head = Get-Head $paths.App
        if ($head -eq [string]$Marker.new_commit) {
            if (-not (Test-Path -LiteralPath $paths.Previous)) { throw "$($paths.Previous) is missing" }
            Switch-ToPrevious
        } elseif ($head -ne [string]$Marker.old_commit) {
            throw "the program folder is at an unexpected version ($head)"
        }
        Invoke-ItpRuntimeGrants $settings $paths
        Start-ItpApi $settings $paths -DuringUpdate
        $status = Wait-ItpHealth ([int]$settings.Port) 120
        if ($status -ne 'ok') { throw "old version health: $status" }
        Remove-Item -LiteralPath $paths.UpdateMarker -Force
        Write-Host ("UPDATE FAILED - OLD VERSION RUNNING ({0}). Tell the Master: {1}" -f ([string]$Marker.old_commit).Substring(0, 10), $Reason) -ForegroundColor Yellow
        return $true
    } catch {
        Write-Host ('UPDATE FAILED and going back failed too: ' + $_.Exception.Message) -ForegroundColor Red
        Write-Host 'The ERP is stopped. Run status.ps1 and call the Master.' -ForegroundColor Red
        return $false
    }
}

$transcript = $false
$exitCode = 1
$marker = $null
$afterStop = $false
$settings = $null
$paths = $null
try {
    Assert-ItpAdmin
    $paths = Get-ItpPaths $InstallRoot
    $settings = Get-ItpSettings $paths
    Start-Transcript -LiteralPath (Join-Path $paths.Logs ('update-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))) | Out-Null
    $transcript = $true
    $branch = 'main'
    if ($settings.PSObject.Properties['Branch'] -and $settings.Branch) { $branch = [string]$settings.Branch }
    if ($Resume -and $Rollback) { throw 'give either -Resume or -Rollback, not both' }
    $marker = Read-Marker

    if ($Rollback) {
        if (-not $marker) { throw 'no unfinished update: there is nothing to roll back.' }
        Phase 'Going back from the unfinished update'
        $afterStop = $true
        if (Undo-Update $marker 'rollback requested') { $exitCode = 0 }
    } elseif ($Resume) {
        if (-not $marker) { throw 'no unfinished update: there is nothing to resume.' }
        Phase 'Finishing the unfinished update'
        $afterStop = $true
        Stop-ItpApi $paths
        $head = Get-Head $paths.App
        if ($head -ne [string]$marker.new_commit) {
            if ($head -ne [string]$marker.old_commit) { throw "the program folder is at an unexpected version ($head). Call the Master." }
            $stagingReady = (Test-Path -LiteralPath $paths.Staging) -and (Test-Built $paths.Staging)
            if ($stagingReady) { $stagingReady = ((Get-Head $paths.Staging) -eq [string]$marker.new_commit) }
            if (-not $stagingReady) { throw 'the prepared new version is not complete; the update has to be run again from the bundle.' }
            Switch-ToNew
        }
        Complete-Update $marker
        $exitCode = 0
    } else {
        if ($marker) { throw 'an earlier update did not finish. Run update.ps1 -Resume to finish it or update.ps1 -Rollback to go back.' }
        if (-not $Bundle) { throw '-Bundle is required (the .bundle file from the Master).' }
        if (-not $ExpectedCommit) { throw '-ExpectedCommit is required (the full commit id the Master sent separately from the bundle).' }

        Phase 'Checking the bundle'
        $bundlePath = (Resolve-Path -LiteralPath $Bundle).ProviderPath
        # The commit id comes from the Master by another way than the file: a changed bundle is refused here.
        Assert-ItpBundleCommit $settings.GitExe $bundlePath $branch $ExpectedCommit
        [void](Invoke-ItpGit $settings $paths @('bundle', 'verify', $bundlePath))
        $dirty = @(Invoke-ItpGit $settings $paths @('status', '--porcelain', '--untracked-files=no') | Where-Object { "$_".Trim() -ne '' })
        if ($dirty.Count -gt 0) { throw "the program folder has local changes ($($dirty.Count) file(s)); nothing was changed. Ask the Master." }
        $current = (@(Invoke-ItpGit $settings $paths @('rev-parse', '--abbrev-ref', 'HEAD'))[0]).Trim()
        if ($current -ne $branch) { throw "the program folder is on '$current', expected '$branch'. Ask the Master." }
        $oldCommit = Get-Head $paths.App
        if ($oldCommit -eq $ExpectedCommit) {
            Write-Host "Already up to date ($($oldCommit.Substring(0, 10))). Nothing changed."
            $exitCode = 0
        } else {
            Phase 'Preparing the new version (the ERP keeps running)'
            Exit-ProgramFolders
            Remove-ProgramCopy $paths.Staging
            $safeSource = 'safe.directory=' + ($paths.App -replace '\\', '/')
            Invoke-ItpNativeChecked -FilePath $settings.GitExe -What 'Copy of the program' -ArgumentList @(
                '-c', $safeSource, 'clone', '--quiet', '--no-hardlinks', '--branch', $branch, $paths.App, $paths.Staging)
            Set-ItpOwnerRecursive $paths.Staging
            [void](Invoke-ItpGit $settings $paths @('fetch', '--no-tags', $bundlePath, "refs/heads/${branch}") $paths.Staging)
            $newCommit = (@(Invoke-ItpGit $settings $paths @('rev-parse', 'FETCH_HEAD') $paths.Staging)[0]).Trim()
            if ($newCommit -cne $ExpectedCommit) { throw "the fetched version ($newCommit) is not the expected one. Nothing was changed. Ask the Master." }
            try {
                [void](Invoke-ItpGit $settings $paths @('merge-base', '--is-ancestor', $oldCommit, $newCommit) $paths.Staging)
            } catch {
                throw 'the bundle is not a newer version of the installed program (not a fast-forward). Nothing was changed. Ask the Master.'
            }
            Write-Host ("Update {0} -> {1}:" -f $oldCommit.Substring(0, 10), $newCommit.Substring(0, 10))
            Invoke-ItpGit $settings $paths @('log', '--oneline', '--no-decorate', "$oldCommit..$newCommit") $paths.Staging | ForEach-Object { Write-Host "  $_" }
            [void](Invoke-ItpGit $settings $paths @('merge', '--ff-only', $newCommit) $paths.Staging)
            if ((Get-Head $paths.Staging) -cne $ExpectedCommit) { throw 'the prepared program is not at the expected version. Nothing was changed.' }
            Invoke-ItpBuild $settings $paths $true $true $paths.Staging
            if (-not (Test-Built $paths.Staging)) { throw 'the build of the new version is incomplete. Nothing was changed.' }

            Phase 'Checking the data for the new version (read only)'
            Assert-PreUpdateCheck $paths.Staging

            Phase 'Backup before the update'
            $backup = Invoke-ItpBackup $settings $paths
            if (-not $backup.Ok) { throw 'the backup failed, so nothing was updated. Run status.ps1 and backup-nightly.ps1 to see why.' }
            $migrationsBefore = Get-ItpMigrationCount $settings $paths

            Phase 'Stopping the ERP (short)'
            Write-Marker ([ordered]@{
                    started = (Get-Date -Format 's'); old_commit = $oldCommit; new_commit = $newCommit
                    backup_file = $backup.File; migrations_before = $migrationsBefore
                })
            $marker = Read-Marker
            $afterStop = $true
            Stop-ItpApi $paths
            Switch-ToNew
            Complete-Update $marker
            $exitCode = 0
        }
    }
} catch {
    $reason = $_.Exception.Message
    Write-Host ''
    Write-Host ('UPDATE PROBLEM: ' + $reason) -ForegroundColor Red
    if ($afterStop -and $marker) {
        [void](Undo-Update $marker $reason)
    } else {
        # Nothing was stopped or swapped by this run. Say what is really running.
        $health = 'unreachable'
        if ($settings) { $health = Get-ItpHealth ([int]$settings.Port) }
        if ($health -eq 'ok') {
            Write-Host 'UPDATE NOT DONE: nothing was changed; the installed version is running (health: ok).' -ForegroundColor Yellow
        } else {
            Write-Host "UPDATE NOT DONE: this run changed nothing, but the ERP's health is '$health'. Run status.ps1." -ForegroundColor Red
        }
    }
    $exitCode = 1
} finally {
    if ($transcript) { Stop-Transcript | Out-Null }
}
exit $exitCode
