<#
.SYNOPSIS
  Updates the ITP ERP from a Git bundle (ADR-0022). Windows PowerShell 5.1 and PowerShell 7.
  Run in PowerShell opened with "Run as administrator", best when nobody is using the ERP.

.DESCRIPTION
   1. Checks that the bundle carries exactly the commit named with -ExpectedCommit (the
      Master sends that id separately from the file), then the bundle (git bundle verify) and that the new version is a fast-forward of
      the installed one (never a rewrite of history). Already up to date: nothing happens.
   2. Backup first (backup.ps1, as every night). No backup = no update.
   3. Stops the ERP (stays stopped until the update finishes, also over a restart).
   4. Fast-forwards the program to the new version.
   5. npm ci where package-lock.json changed; builds backend and frontend.
   6. Database migrations, then runtime grants (every time, backend/README.md).
   7. Starts the ERP and waits for the health check.

  On a failure:
  - before any database migration was applied: the program is set back to the old version,
    rebuilt and started again ("UPDATE FAILED - OLD VERSION RUNNING").
  - after a migration was applied: the ERP stays stopped ("UPDATE FAILED - ERP STOPPED").
    Going back then means restoring the backup from step 2 over the database, which needs
    the owner's approval (LOCAL-SERVER.md, "Full restore"). Call the Master.
  Everything is written to logs\update-<time>.log.

.PARAMETER Bundle
  The .bundle file the Master gave you, e.g. E:\itp-erp-20261215.bundle.

.PARAMETER ExpectedCommit
  The full commit id (40 characters) of the new version, sent by the Master separately
  from the bundle file. A bundle with any other content is refused.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\update.ps1 -Bundle E:\itp-erp-20261215.bundle -ExpectedCommit <40-character id from the Master>
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Bundle,
    [Parameter(Mandatory = $true)]
    [string]$ExpectedCommit,
    [string]$InstallRoot = 'C:\ITP-ERP'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

function Phase([string]$Text) { Write-Host ''; Write-Host ('== ' + $Text) -ForegroundColor Cyan }

function Test-Changed($Settings, $Paths, [string]$From, [string]$To, [string]$File) {
    $out = Invoke-ItpGit $Settings $Paths @('diff', '--name-only', $From, $To, '--', $File)
    return (@($out | Where-Object { "$_".Trim() -ne '' }).Count -gt 0)
}

$transcript = $false
$exitCode = 1
$oldCommit = $null
$newCommit = $null
$stopped = $false
$codeMoved = $false
$migrationsBefore = -1
$backupFile = $null
try {
    Assert-ItpAdmin
    $paths = Get-ItpPaths $InstallRoot
    $settings = Get-ItpSettings $paths
    Start-Transcript -LiteralPath (Join-Path $paths.Logs ('update-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))) | Out-Null
    $transcript = $true
    $branch = 'main'
    if ($settings.PSObject.Properties['Branch'] -and $settings.Branch) { $branch = [string]$settings.Branch }

    Phase 'Checking the bundle'
    $bundlePath = (Resolve-Path -LiteralPath $Bundle).ProviderPath
    # The commit id comes from the Master by another way than the file: a changed bundle is refused here.
    Assert-ItpBundleCommit $settings.GitExe $bundlePath $branch $ExpectedCommit
    [void](Invoke-ItpGit $settings $paths @('bundle', 'verify', $bundlePath))
    $dirty = @(Invoke-ItpGit $settings $paths @('status', '--porcelain', '--untracked-files=no') | Where-Object { "$_".Trim() -ne '' })
    if ($dirty.Count -gt 0) { throw "the program folder has local changes ($($dirty.Count) file(s)); nothing was changed. Ask the Master." }
    $current = (@(Invoke-ItpGit $settings $paths @('rev-parse', '--abbrev-ref', 'HEAD'))[0]).Trim()
    if ($current -ne $branch) { throw "the program folder is on '$current', expected '$branch'. Ask the Master." }
    [void](Invoke-ItpGit $settings $paths @('fetch', '--no-tags', $bundlePath, "refs/heads/${branch}"))
    $oldCommit = (@(Invoke-ItpGit $settings $paths @('rev-parse', 'HEAD'))[0]).Trim()
    $newCommit = (@(Invoke-ItpGit $settings $paths @('rev-parse', 'FETCH_HEAD'))[0]).Trim()
    if ($newCommit -cne $ExpectedCommit) { throw "the fetched version ($newCommit) is not the expected one. Nothing was changed. Ask the Master." }
    if ($oldCommit -eq $newCommit) {
        Write-Host "Already up to date ($($oldCommit.Substring(0, 10))). Nothing changed."
        $exitCode = 0
        return
    }
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $settings.GitExe -c ('safe.directory=' + ($paths.App -replace '\\', '/')) -C $paths.App merge-base --is-ancestor $oldCommit $newCommit
    $isAncestor = $LASTEXITCODE
    $ErrorActionPreference = $saved
    if ($isAncestor -ne 0) { throw 'the bundle is not a newer version of the installed program (not a fast-forward). Nothing was changed. Ask the Master.' }
    Write-Host ("Update {0} -> {1}:" -f $oldCommit.Substring(0, 10), $newCommit.Substring(0, 10))
    Invoke-ItpGit $settings $paths @('log', '--oneline', '--no-decorate', "$oldCommit..$newCommit") | ForEach-Object { Write-Host "  $_" }

    Phase 'Backup before the update'
    $backup = Invoke-ItpBackup $settings $paths
    if (-not $backup.Ok) { throw 'the backup failed, so nothing was updated. Run status.ps1 and backup-nightly.ps1 to see why.' }
    $backupFile = $backup.File
    $migrationsBefore = Get-ItpMigrationCount $settings $paths

    Phase 'Stopping the ERP'
    Stop-ItpApi $paths
    $stopped = $true

    Phase 'New program version'
    [void](Invoke-ItpGit $settings $paths @('merge', '--ff-only', $newCommit))
    $codeMoved = $true
    $backendLock = Test-Changed $settings $paths $oldCommit $newCommit 'backend/package-lock.json'
    $frontendLock = Test-Changed $settings $paths $oldCommit $newCommit 'frontend/package-lock.json'
    Invoke-ItpBuild $settings $paths $backendLock $frontendLock

    Phase 'Database migrations and runtime grants'
    Invoke-ItpMigrate $settings $paths
    Invoke-ItpRuntimeGrants $settings $paths

    Phase 'Starting the ERP'
    Start-ItpApi $settings $paths
    $stopped = $false
    $status = Wait-ItpHealth ([int]$settings.Port) 120
    if ($status -ne 'ok') { throw "the new version did not become healthy (status: $status)" }
    Write-Host ''
    Write-Host ("UPDATE OK: {0} -> {1}" -f $oldCommit.Substring(0, 10), $newCommit.Substring(0, 10)) -ForegroundColor Green
    $exitCode = 0
} catch {
    $reason = $_.Exception.Message
    Write-Host ''
    Write-Host ('UPDATE PROBLEM: ' + $reason) -ForegroundColor Red
    if (-not $codeMoved) {
        if ($stopped) {
            try { Start-ItpApi $settings $paths; [void](Wait-ItpHealth ([int]$settings.Port) 90) } catch { Write-Host ('Could not start the ERP again: ' + $_.Exception.Message) }
        }
        Write-Host 'UPDATE NOT DONE: nothing was changed; the installed version is running as before.' -ForegroundColor Yellow
    } else {
        $migrationsNow = -1
        try { $migrationsNow = Get-ItpMigrationCount $settings $paths } catch { $migrationsNow = -1 }
        if ($migrationsBefore -ge 0 -and $migrationsNow -eq $migrationsBefore) {
            Write-Host 'No database change was made. Going back to the old version...'
            try {
                Stop-ItpApi $paths
                # The program folder is a deployment copy with no local work (checked above): set it back.
                [void](Invoke-ItpGit $settings $paths @('reset', '--hard', $oldCommit))
                $backendLock = Test-Changed $settings $paths $newCommit $oldCommit 'backend/package-lock.json'
                $frontendLock = Test-Changed $settings $paths $newCommit $oldCommit 'frontend/package-lock.json'
                Invoke-ItpBuild $settings $paths $backendLock $frontendLock
                Invoke-ItpRuntimeGrants $settings $paths
                Start-ItpApi $settings $paths
                $status = Wait-ItpHealth ([int]$settings.Port) 120
                if ($status -ne 'ok') { throw "old version health: $status" }
                Write-Host ("UPDATE FAILED - OLD VERSION RUNNING ({0}). Tell the Master: {1}" -f $oldCommit.Substring(0, 10), $reason) -ForegroundColor Yellow
            } catch {
                Write-Host ('UPDATE FAILED and going back failed too: ' + $_.Exception.Message) -ForegroundColor Red
                Write-Host 'The ERP may be stopped. Run status.ps1 and call the Master.' -ForegroundColor Red
            }
        } else {
            try { Stop-ItpApi $paths } catch { Write-Host ('Could not stop the API: ' + $_.Exception.Message) }
            Write-Host 'UPDATE FAILED - ERP STOPPED.' -ForegroundColor Red
            Write-Host 'The database was already changed by the new version, so the old version is not started on it.' -ForegroundColor Red
            Write-Host "Backup made just before the update: $backupFile" -ForegroundColor Red
            Write-Host 'Call the Master. Going back means restoring that backup, which needs the owner''s approval (LOCAL-SERVER.md, Full restore).' -ForegroundColor Red
        }
    }
    $exitCode = 1
} finally {
    if ($transcript) { Stop-Transcript | Out-Null }
}
exit $exitCode
