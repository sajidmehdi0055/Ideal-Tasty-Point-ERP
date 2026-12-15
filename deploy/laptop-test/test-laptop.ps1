<#
.SYNOPSIS
  TEST copy of the ITP ERP on the owner's own Windows laptop: a separate database
  itp_test in the existing Docker PostgreSQL, served on http://127.0.0.1:3100.
  Windows PowerShell 5.1 and PowerShell 7. A normal (not administrator) PowerShell window is enough.

.DESCRIPTION
  This is NOT the restaurant server install (that is deploy/local-server/install.ps1).
  The real database erp_local is never touched: every database command of this script
  names only the database itp_test (hard-coded guard) and the logins itp_test_owner /
  itp_test_app. backend/.env (the development settings) is never read for the test copy.

   1. Checks: Git, Node.js 24 with npm, Docker running, the PostgreSQL container of
      backend/compose.yaml (started if it is stopped; it keeps its existing data; if it
      does not exist the script stops), the web port. Nothing is installed: a missing
      program is named and the script stops.
   2. Code update: git fetch origin, then git merge --ff-only origin/main, only on the
      branch main and only when no tracked file is changed. Never resets, never deletes
      files (untracked files such as notes and backend\tmp stay as they are).
   3. Settings: deploy\laptop-test\.local\test.env (API) and owner.env (migrations).
      Random passwords and the login secret are made on the first run and reused later.
      The folder is ignored by Git and readable only by this Windows user. Never shown.
   4. Database: logins itp_test_owner (owns the database, runs migrations) and
      itp_test_app (the API; only the grants of backend\scripts\runtime-grants.sql) and
      the database itp_test, through "docker exec ... psql" as the container's postgres.
   5. npm ci in backend and frontend (when the lockfile changed since the last run). npm ci
      deletes and reinstalls backend\node_modules and frontend\node_modules (shared with
      the development setup).
   6. Database migrations as itp_test_owner, then runtime-grants.sql for itp_test_app.
   7. Offers to create the Owner login whenever itp_test has none (you type the password,
      hidden). Offers the demo data when itp_test is new or setup was never finished
      (.local\setup-done.stamp missing); the stamp is written once an Owner exists.
      With -LoadDemoStaff it then adds 30 dummy staff logins and dummy POS data.
   8. Builds backend and frontend (overwrites backend\dist and frontend\dist).
   9. Starts the ERP in this window: http://127.0.0.1:3100. Ctrl+C stops it.

  Running it again later: pulls the new code, migrates, builds and starts.

.PARAMETER Port
  Web port of the test copy. Default 3100 (3000 stays free for the development server).

.PARAMETER NoStart
  Do everything, but do not start the ERP at the end.

.PARAMETER Reset
  Deletes the test database itp_test and makes it new and empty (asks you to type
  DELETE TEST first), and deletes .local\setup-done.stamp. Only itp_test, never erp_local.

.PARAMETER SkipUpdate
  Do not fetch new code from GitHub (e.g. without internet). Uses the code as it is.

.PARAMETER LoadDemo
  Load the demo data now (it is offered by itself only when the database is new or
  setup was never finished).

.PARAMETER LoadDemoStaff
  After the Owner and demo data step: add 30 dummy staff logins (Manager, Cashier, Store
  Keeper, Kitchen, Purchaser, one department screen per POS department) and dummy POS data
  (departments, menu, counters, tables, delivery areas, riders, credit customers, 200 customers with dummy addresses). Needs an
  Owner and the demo data. Asks twice, hidden, for ONE test password for all 30 staff (not a
  real password); it is given only to that one command and never stored or shown. Running it
  again adds nothing new.

.PARAMETER CleanInstall
  Run npm ci in backend and frontend even when the lockfiles did not change.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\laptop-test\test-laptop.ps1

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\laptop-test\test-laptop.ps1 -Reset
#>
[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 3100,
    [switch]$NoStart,
    [switch]$Reset,
    [switch]$SkipUpdate,
    [switch]$LoadDemo,
    [switch]$LoadDemoStaff,
    [switch]$CleanInstall
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\local-server\common.ps1')

# --- Fixed names (never parameters) ----------------------------------------------------
# The test copy uses exactly this database and these two logins. erp_local is never used.
$TestDatabase = 'itp_test'
$OwnerRole = 'itp_test_owner'
$AppRole = 'itp_test_app'

# Text sent to psql and docker goes as UTF-8 (Windows PowerShell 5.1 would use ASCII).
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$BackendDir = Join-Path $RepoRoot 'backend'
$FrontendDir = Join-Path $RepoRoot 'frontend'
$LocalDir = Join-Path $PSScriptRoot '.local'
$TestEnvFile = Join-Path $LocalDir 'test.env'
$OwnerEnvFile = Join-Path $LocalDir 'owner.env'
# Written when step 7 finished (an Owner exists, demo data loaded or declined); deleted by -Reset.
$SetupStamp = Join-Path $LocalDir 'setup-done.stamp'
$script:ContainerId = ''
$script:PgPort = 5432
$script:LastExit = 0

$stepCount = 9
$script:stepNumber = 0
function Step([string]$Text) {
    $script:stepNumber++
    Write-Host ''
    Write-Host ("STEP {0}/{1}: {2}" -f $script:stepNumber, $stepCount, $Text) -ForegroundColor Cyan
}
function Ok([string]$Text) { Write-Host ('  OK    ' + $Text) -ForegroundColor Green }
function Warn([string]$Text) { Write-Host ('  NOTE  ' + $Text) -ForegroundColor Yellow }

# --- Safety guards ------------------------------------------------------------------------

# The only database this script may create, change, migrate or delete.
function Assert-TestDatabaseName([string]$Name) {
    if ($Name -cne 'itp_test') {
        throw "SAFETY STOP: this script works only on the database 'itp_test', never on '$Name'. Nothing was changed."
    }
}

# SQL that names the real database is never sent, whatever happens.
function Assert-SafeSql([string]$Sql) {
    if ($Sql -match 'erp_local') { throw 'SAFETY STOP: this script never sends SQL that names erp_local. Nothing was changed.' }
}

# Every connection string used for the test copy must point at itp_test on this PC.
function Assert-TestUrl([string]$Url, [string]$Role) {
    if ($Url -cnotmatch ('^postgres://' + $Role + ':[0-9a-f]{64}@127\.0\.0\.1:[0-9]{2,5}/itp_test$')) {
        throw "SAFETY STOP: the test settings file does not point at the database itp_test as $Role. Delete the folder $LocalDir and run the script again."
    }
}

function Assert-EnvFileUrl([string]$EnvFile, [string]$Role) {
    $values = Read-EnvFile $EnvFile
    $url = ''
    if ($values.ContainsKey('DATABASE_URL')) { $url = [string]$values['DATABASE_URL'] }
    Assert-TestUrl $url $Role
}

# --- Small helpers ---------------------------------------------------------------------------

# Runs a program and returns its exit code and standard output lines (error output
# goes to the screen). Optional text is sent to its standard input.
function Invoke-Capture {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$ArgumentList = @(),
        [string]$InputText
    )
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($PSBoundParameters.ContainsKey('InputText')) {
            $out = $InputText | & $FilePath @ArgumentList
        } else {
            $out = & $FilePath @ArgumentList
        }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $saved
    }
    if ($null -eq $code) { $code = 0 }
    return [pscustomobject]@{ Code = [int]$code; Lines = @($out | ForEach-Object { "$_" }) }
}

function Read-YesNo([string]$Question, [bool]$DefaultYes = $true) {
    $hint = '[Y/n]'
    if (-not $DefaultYes) { $hint = '[y/N]' }
    while ($true) {
        $answer = "$(Read-Host "$Question $hint")".Trim()
        if ($answer -eq '') { return $DefaultYes }
        if ($answer -match '^(y|yes|haan|han|ha|ji)$') { return $true }
        if ($answer -match '^(n|no|nahi|nahin)$') { return $false }
        Write-Host '  Please type y (yes / haan) or n (no / nahi).'
    }
}

# Asks twice with hidden input; returns the text (in memory only) or '' when the two differ
# or it is too short. Never shown, never written to a file.
function Read-HiddenTwice([string]$Prompt, [int]$MinLength) {
    $first = Read-Host -AsSecureString $Prompt
    $second = Read-Host -AsSecureString 'Type it again'
    $texts = @()
    foreach ($secure in @($first, $second)) {
        $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        try { $texts += [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
        finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    }
    $first.Dispose()
    $second.Dispose()
    if ($texts[0] -cne $texts[1]) { Write-Host '  The two entries do not match.'; return '' }
    if ($texts[0].Length -lt $MinLength) { Write-Host "  Too short: use at least $MinLength characters."; return '' }
    return $texts[0]
}

# KEY=value lines of an env file as a hashtable (comments and empty lines skipped).
function Read-EnvFile([string]$Path) {
    $values = @{}
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $values }
    foreach ($line in [System.IO.File]::ReadAllLines($Path)) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $values[$Matches[1]] = $Matches[2].Trim() }
    }
    return $values
}

# Permissions: only the current Windows user, nothing inherited from the parent folder.
function Set-UserOnlyAcl([string]$Path, [switch]$Directory) {
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($Directory) {
        $acl = New-Object System.Security.AccessControl.DirectorySecurity
        $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    } else {
        $acl = New-Object System.Security.AccessControl.FileSecurity
        $inherit = [System.Security.AccessControl.InheritanceFlags]::None
    }
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid,
        [System.Security.AccessControl.FileSystemRights]::FullControl, $inherit,
        [System.Security.AccessControl.PropagationFlags]::None,
        [System.Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
    # Not Set-Acl: in Windows PowerShell 5.1 it also tries to write the audit (SACL) part,
    # which needs SeSecurityPrivilege (admin) and stops a normal window. SetAccessControl
    # writes only the parts changed here (the permission list).
    (Get-Item -LiteralPath $Path -Force).SetAccessControl($acl)
}

# Writes a settings file that holds secrets: the permissions are set BEFORE the content goes in.
function Write-UserOnlyFile([string]$Path, [string]$Text) {
    if (-not (Test-Path -LiteralPath $Path)) {
        $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        $stream.Dispose()
    }
    Set-UserOnlyAcl -Path $Path
    Write-ItpTextFile $Path $Text
}

# The password inside an existing DATABASE_URL line of an env file, or a new random one.
function Get-StoredPassword([string]$EnvFile, [string]$Role) {
    $values = Read-EnvFile $EnvFile
    if ($values.ContainsKey('DATABASE_URL') -and $values['DATABASE_URL'] -cmatch ('^postgres://' + $Role + ':([0-9a-f]{64})@')) {
        return $Matches[1]
    }
    return (New-ItpSecret 32)
}

# Runs $Action with the variables of $EnvFile set in this process (they win over anything
# inherited) and with dotenv pointed at the same file, so that backend\.env is never read.
# The previous values are put back afterwards (also after Ctrl+C).
function Invoke-WithEnvFile([string]$EnvFile, [scriptblock]$Action) {
    $values = Read-EnvFile $EnvFile
    if (-not $values.ContainsKey('DATABASE_URL')) { throw "$EnvFile has no DATABASE_URL" }
    # dotenv (backend scripts and the API: import 'dotenv/config') reads this path instead of .env.
    $values['DOTENV_CONFIG_PATH'] = $EnvFile
    $values['DOTENV_CONFIG_QUIET'] = 'true'
    $saved = @{}
    foreach ($key in @($values.Keys)) {
        $saved[$key] = [System.Environment]::GetEnvironmentVariable($key, 'Process')
        # An empty value removes the variable (e.g. VAPID keys: push stays off).
        [System.Environment]::SetEnvironmentVariable($key, [string]$values[$key], 'Process')
    }
    try {
        & $Action
    } finally {
        foreach ($key in @($saved.Keys)) { [System.Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
    }
}

# --- Docker PostgreSQL -------------------------------------------------------------------------

function Get-ComposeProject {
    $compose = Join-Path $BackendDir 'compose.yaml'
    if (-not (Test-Path -LiteralPath $compose -PathType Leaf)) { throw "backend\compose.yaml not found in $RepoRoot" }
    foreach ($line in [System.IO.File]::ReadAllLines($compose)) {
        if ($line -match '^name:\s*([A-Za-z0-9_.-]+)\s*$') { return $Matches[1] }
    }
    return 'backend'
}

# The container of the compose service "postgres" (by its compose labels): Id and State, or $null.
function Get-PostgresContainer([string]$Project) {
    $r = Invoke-Capture -FilePath 'docker' -ArgumentList @('ps', '-a',
        '--filter', "label=com.docker.compose.project=$Project",
        '--filter', 'label=com.docker.compose.service=postgres',
        '--format', '{{.ID}} {{.State}}')
    if ($r.Code -ne 0) { throw "docker ps failed (exit code $($r.Code))" }
    $found = @()
    foreach ($line in $r.Lines) {
        if ($line -match '^([0-9a-f]{6,64})\s+(\S+)') { $found += [pscustomobject]@{ Id = $Matches[1]; State = $Matches[2] } }
    }
    if ($found.Count -eq 0) { return $null }
    $running = @($found | Where-Object { $_.State -eq 'running' })
    if ($running.Count -gt 0) { return $running[0] }
    return $found[0]
}

function Wait-PostgresReady {
    for ($i = 0; $i -lt 60; $i++) {
        $r = Invoke-Capture -FilePath 'docker' -ArgumentList @('exec', $script:ContainerId, 'pg_isready', '-q', '-U', 'postgres')
        if ($r.Code -eq 0) { return }
        Start-Sleep -Seconds 1
    }
    throw 'PostgreSQL in Docker did not become ready within 60 seconds. Look at Docker Desktop (Containers) for the postgres container.'
}

# psql inside the container as its 'postgres' administrator (no password needed there).
# SQL goes through standard input, never the command line.
function Invoke-AdminSql([string]$Sql) {
    Assert-SafeSql $Sql
    $r = Invoke-Capture -FilePath 'docker' -InputText $Sql -ArgumentList @('exec', '-i', $script:ContainerId,
        'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres')
    if ($r.Code -ne 0) { throw "psql (database server administration) failed with exit code $($r.Code); see the message above." }
    return $r.Lines
}

# psql inside the container, connected to itp_test only.
function Invoke-TestDbSql([string]$Sql, [string]$User = 'postgres', [string[]]$PsqlVars = @()) {
    Assert-SafeSql $Sql
    Assert-TestDatabaseName $TestDatabase
    $psqlArgs = @('exec', '-i', $script:ContainerId, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
        '-U', $User, '-d', $TestDatabase)
    foreach ($v in $PsqlVars) { $psqlArgs += @('-v', $v) }
    $r = Invoke-Capture -FilePath 'docker' -InputText $Sql -ArgumentList $psqlArgs
    if ($r.Code -ne 0) { throw "psql on $TestDatabase failed with exit code $($r.Code); see the message above." }
    return $r.Lines
}

function Get-FirstValue($Lines) {
    $values = @($Lines | Where-Object { "$_".Trim() -ne '' })
    if ($values.Count -eq 0) { return '' }
    return "$($values[0])".Trim()
}

function Remove-TestDatabase([string]$Name) {
    Assert-TestDatabaseName $Name
    [void](Invoke-AdminSql ("DROP DATABASE IF EXISTS {0} WITH (FORCE);" -f $Name))
}

# The only file this script ever deletes: .local\setup-done.stamp (for -Reset). Nothing else.
function Remove-SetupStamp {
    $parent = [System.IO.Path]::GetFullPath((Split-Path -Parent $SetupStamp))
    if ($parent -ne [System.IO.Path]::GetFullPath($LocalDir) -or (Split-Path -Leaf $SetupStamp) -cne 'setup-done.stamp') {
        throw 'SAFETY STOP: the setup stamp is not deploy\laptop-test\.local\setup-done.stamp. Nothing was deleted.'
    }
    if (Test-Path -LiteralPath $SetupStamp -PathType Leaf) {
        Remove-Item -LiteralPath $SetupStamp -Force
    }
}

# --- Files that change what runs -------------------------------------------------------------

function Get-SelfHash {
    $parts = @()
    foreach ($file in @($PSCommandPath, (Join-Path $PSScriptRoot '..\local-server\common.ps1'))) {
        $parts += (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    }
    return ($parts -join '|')
}

function Test-PortFree([int]$Number) {
    $netTcp = Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue
    if ($netTcp) {
        $listener = Get-NetTCPConnection -LocalPort $Number -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($listener) { return $false }
    }
    $probe = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Number)
    try { $probe.Start(); $probe.Stop(); return $true } catch { return $false }
}

$exitCode = 1
try {
    Write-Host 'ITP ERP - TEST copy on this laptop (database itp_test; erp_local is never touched)' -ForegroundColor Cyan

    # ---------------------------------------------------------------------------------------
    Step 'Checking this laptop'
    if ([System.Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'This script is for Windows.' }
    Ok ("Windows {0}, PowerShell {1}" -f [System.Environment]::OSVersion.Version, $PSVersionTable.PSVersion)
    if (-not (Test-Path -LiteralPath (Join-Path $BackendDir 'package.json')) -or -not (Test-Path -LiteralPath (Join-Path $FrontendDir 'package.json'))) {
        throw "This script must stay in deploy\laptop-test of the ERP folder ($RepoRoot has no backend / frontend)."
    }
    Ok "ERP folder: $RepoRoot"

    $gitCmd = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $gitCmd) { throw 'Git is not installed or not on PATH. Install "Git for Windows" (https://git-scm.com/download/win), open a NEW PowerShell window and run this script again.' }
    $gitExe = $gitCmd.Source
    Ok "Git ($gitExe)"

    $nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $nodeCmd) {
        throw 'Node.js is not installed. Install Node.js 24 LTS from https://nodejs.org/en/download (Windows Installer .msi, 64-bit), open a NEW PowerShell window and run this script again. Nothing was changed.'
    }
    $nodeExe = $nodeCmd.Source
    $nodeVersion = "$(& $nodeExe --version)".Trim()
    if ($nodeVersion -notmatch '^v24\.') {
        throw ("Node.js $nodeVersion is installed, but the ERP needs Node.js 24 (package.json: >=24 <25). " +
            'Install Node.js 24 LTS from https://nodejs.org/en/download (Windows Installer .msi, 64-bit; it replaces the current version). ' +
            'If you use nvm-windows instead: nvm install 24, then nvm use 24. Then open a NEW PowerShell window and run this script again. Nothing was changed.')
    }
    $npmCmd = Join-Path (Split-Path -Parent $nodeExe) 'npm.cmd'
    if (-not (Test-Path -LiteralPath $npmCmd -PathType Leaf)) {
        $npmFound = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $npmFound) { throw 'npm.cmd not found (it comes with Node.js). Reinstall Node.js 24 LTS.' }
        $npmCmd = $npmFound.Source
    }
    Ok "Node.js $nodeVersion ($nodeExe)"

    $dockerCmd = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $dockerCmd) { throw 'Docker is not installed or not on PATH. The test copy uses the PostgreSQL that runs in Docker Desktop (backend\compose.yaml).' }
    $dockerInfo = Invoke-Capture -FilePath 'docker' -ArgumentList @('info', '--format', '{{.ServerVersion}}')
    if ($dockerInfo.Code -ne 0) {
        throw 'Docker Desktop is not running. Start it (Start menu > Docker Desktop), wait until it says "Engine running", then run this script again.'
    }
    Ok "Docker $(Get-FirstValue $dockerInfo.Lines)"

    $project = Get-ComposeProject
    $container = Get-PostgresContainer $project
    if (-not $container) {
        # Not created here: "docker compose" would read backend\.env, which this script never reads.
        Write-Host '  Roman Urdu: PostgreSQL ka container nahi mila. Pehle usay waise hi start karein jaise aap aam taur par karte hain (cd backend; docker compose up -d), phir yeh script dobara chalayein.' -ForegroundColor Yellow
        throw 'No PostgreSQL container found. Start it the way you normally do (cd backend; docker compose up -d), then run again.'
    } elseif ($container.State -ne 'running') {
        if ($container.State -eq 'paused') { throw 'The PostgreSQL container is paused. Resume it in Docker Desktop, then run this script again.' }
        Warn "The PostgreSQL container is '$($container.State)': starting it (same container, same data)."
        Invoke-ItpNativeChecked -FilePath 'docker' -ArgumentList @('start', $container.Id) -What 'docker start (PostgreSQL)'
    }
    $script:ContainerId = $container.Id
    Wait-PostgresReady
    $portInfo = Invoke-Capture -FilePath 'docker' -ArgumentList @('port', $script:ContainerId, '5432/tcp')
    $hostPort = 0
    foreach ($line in $portInfo.Lines) { if ($line -match ':([0-9]{2,5})\s*$') { $hostPort = [int]$Matches[1]; break } }
    if ($portInfo.Code -ne 0 -or $hostPort -eq 0) { throw 'The PostgreSQL container does not publish port 5432 to this PC (see backend\compose.yaml, ports).' }
    $script:PgPort = $hostPort
    $serverVersion = Get-FirstValue (Invoke-AdminSql 'SHOW server_version;')
    Ok "PostgreSQL $serverVersion in Docker (container $($script:ContainerId), 127.0.0.1:$($script:PgPort))"

    if (-not $NoStart) {
        if (-not (Test-PortFree $Port)) {
            throw "Port $Port is already in use (is the test copy already running in another window?). Close it, or choose another port: -Port 3200"
        }
        Ok "Port $Port is free"
    }

    # A typed confirmation before anything is changed.
    if ($Reset) {
        Write-Host ''
        Write-Host "  -Reset deletes the TEST database '$TestDatabase' with everything in it and makes it new and empty." -ForegroundColor Yellow
        Write-Host '  Your real database erp_local is NOT touched.' -ForegroundColor Yellow
        $typed = "$(Read-Host '  Type DELETE TEST to continue (anything else stops)')"
        if ($typed -cne 'DELETE TEST') {
            Write-Host '  Nothing was deleted or changed.'
            exit 1
        }
    }

    # ---------------------------------------------------------------------------------------
    Step 'Updating the code from GitHub'
    $branch = Get-FirstValue (Invoke-Capture -FilePath $gitExe -ArgumentList @('-C', $RepoRoot, 'symbolic-ref', '--short', '-q', 'HEAD')).Lines
    if ($SkipUpdate) {
        Warn "-SkipUpdate: the code is used as it is (branch '$branch')."
    } else {
        if ($branch -cne 'main') {
            throw "The ERP folder is on branch '$branch', not 'main'. Switch back first (git switch main), then run this script again. Nothing was changed."
        }
        $status = Invoke-Capture -FilePath $gitExe -ArgumentList @('-C', $RepoRoot, 'status', '--porcelain', '--untracked-files=no')
        if ($status.Code -ne 0) { throw "git status failed (exit code $($status.Code))." }
        $changed = @($status.Lines | Where-Object { "$_".Trim() -ne '' })
        if ($changed.Count -gt 0) {
            Write-Host '  Changed tracked files:'
            foreach ($line in $changed) { Write-Host "    $line" }
            throw ('Some files that belong to the ERP code were changed on this laptop (list above), so the update was NOT done. ' +
                'Keep your changes elsewhere or undo them yourself, then run again. Or run with -SkipUpdate to test the code as it is. Nothing was changed.')
        }
        $hashBefore = Get-SelfHash
        $headBefore = Get-FirstValue (Invoke-Capture -FilePath $gitExe -ArgumentList @('-C', $RepoRoot, 'rev-parse', '--short', 'HEAD')).Lines
        $code = Invoke-ItpNative -FilePath $gitExe -ArgumentList @('-C', $RepoRoot, 'fetch', 'origin')
        if ($code -ne 0) { throw 'git fetch origin failed (no internet?). Run again later, or with -SkipUpdate to test the code as it is.' }
        $code = Invoke-ItpNative -FilePath $gitExe -ArgumentList @('-C', $RepoRoot, 'merge', '--ff-only', 'origin/main')
        if ($code -ne 0) {
            throw ('git merge --ff-only origin/main failed: this laptop has commits on main that are not on GitHub, or a new file would ' +
                'replace one of your untracked files (see the message above). Nothing was reset or deleted. Ask the Master.')
        }
        $headAfter = Get-FirstValue (Invoke-Capture -FilePath $gitExe -ArgumentList @('-C', $RepoRoot, 'rev-parse', '--short', 'HEAD')).Lines
        if ($headBefore -eq $headAfter) { Ok "Code is up to date ($headAfter)" } else { Ok "Code updated: $headBefore -> $headAfter" }
        if ((Get-SelfHash) -ne $hashBefore) {
            Write-Host ''
            Write-Host 'This test script itself was updated with the new code. Run the SAME command again to continue with the new version.' -ForegroundColor Yellow
            exit 2
        }
    }

    # ---------------------------------------------------------------------------------------
    Step 'Test settings (passwords and secrets stay in deploy\laptop-test\.local, never shown)'
    if (-not (Test-Path -LiteralPath $LocalDir)) { [void](New-Item -ItemType Directory -Path $LocalDir) }
    Set-UserOnlyAcl -Path $LocalDir -Directory
    # Bill photos (Purchaser app): a folder OUTSIDE the project (the API refuses one inside it),
    # only for this Windows user. Test photos only; kept across runs.
    $photoDir = Join-Path $env:LOCALAPPDATA 'ITP-ERP-Test\photos'
    if (-not (Test-Path -LiteralPath $photoDir)) { [void](New-Item -ItemType Directory -Path $photoDir -Force) }
    Set-UserOnlyAcl -Path $photoDir -Directory
    $firstSettings = -not (Test-Path -LiteralPath $TestEnvFile)
    $ownerPw = Get-StoredPassword $OwnerEnvFile $OwnerRole
    $appPw = Get-StoredPassword $TestEnvFile $AppRole
    $kept = Read-EnvFile $TestEnvFile
    $jwt = ''
    if ($kept.ContainsKey('AUTH_JWT_SECRET') -and $kept['AUTH_JWT_SECRET'] -cmatch '^[0-9a-f]{96}$') { $jwt = $kept['AUTH_JWT_SECRET'] }
    if (-not $jwt) { $jwt = New-ItpSecret 48 }
    $kept = $null
    $frontendDist = Join-Path $FrontendDir 'dist'
    $ownerUrl = 'postgres://{0}:{1}@127.0.0.1:{2}/{3}' -f $OwnerRole, $ownerPw, $script:PgPort, $TestDatabase
    $appUrl = 'postgres://{0}:{1}@127.0.0.1:{2}/{3}' -f $AppRole, $appPw, $script:PgPort, $TestDatabase
    $ownerText = @(
        '# ITP ERP laptop TEST copy - migration owner of itp_test. Made by test-laptop.ps1; rewritten on every run.'
        '# Contains a password: never copy, send or commit this file.'
        "DATABASE_URL=$ownerUrl"
        'AUTH_PASSWORD_MIN_LENGTH=8'
        ''
    ) -join "`r`n"
    $testText = @(
        '# ITP ERP laptop TEST copy - API settings. Made by test-laptop.ps1; rewritten on every run.'
        '# Contains secrets: never copy, send or commit this file.'
        "DATABASE_URL=$appUrl"
        "AUTH_JWT_SECRET=$jwt"
        'HOST=127.0.0.1'
        "PORT=$Port"
        "FRONTEND_DIST=$frontendDist"
        "PURCHASER_PHOTO_DIR=$photoDir"
        'AUTH_COOKIE_SECURE=false'
        'AUTH_PASSWORD_MIN_LENGTH=8'
        'NODE_ID=laptop-test'
        'NOTIFICATION_WORKER=on'
        '# Phone push stays OFF on the test copy.'
        'VAPID_PUBLIC_KEY='
        'VAPID_PRIVATE_KEY='
        'VAPID_SUBJECT='
        ''
    ) -join "`r`n"
    Write-UserOnlyFile $OwnerEnvFile $ownerText
    Write-UserOnlyFile $TestEnvFile $testText
    $ownerText = $null
    $testText = $null
    $jwt = $null
    $ownerUrl = $null
    $appUrl = $null
    Assert-EnvFileUrl $OwnerEnvFile $OwnerRole
    Assert-EnvFileUrl $TestEnvFile $AppRole
    if ($firstSettings) { Ok 'New passwords and login secret made (only this Windows user can read the folder)' } else { Ok 'Existing passwords and login secret kept' }

    # ---------------------------------------------------------------------------------------
    Step "Test database $TestDatabase and its logins (in the same Docker PostgreSQL; erp_local untouched)"
    Assert-TestDatabaseName $TestDatabase
    if ($Reset) {
        Remove-TestDatabase $TestDatabase
        Remove-SetupStamp
        Ok "Test database $TestDatabase deleted (and the setup stamp, so the Owner login and demo data are offered again)"
    }
    $existed = (Get-FirstValue (Invoke-AdminSql "SELECT count(*) FROM pg_database WHERE datname = '$TestDatabase';")) -eq '1'
    $roleSql = @'
\set VERBOSITY terse
SET log_min_messages = panic;
SET log_min_error_statement = panic;
SET log_min_duration_statement = -1;
SET log_statement = 'none';
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{{OWNER}}') THEN
    ALTER ROLE {{OWNER}} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '{{OWNER_PW}}';
  ELSE
    CREATE ROLE {{OWNER}} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '{{OWNER_PW}}';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{{APP}}') THEN
    ALTER ROLE {{APP}} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '{{APP_PW}}';
  ELSE
    CREATE ROLE {{APP}} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '{{APP_PW}}';
  END IF;
END
$do$;
SELECT format('CREATE DATABASE %I OWNER %I ENCODING %L TEMPLATE template0', '{{DB}}', '{{OWNER}}', 'UTF8')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '{{DB}}') \gexec
SELECT pg_catalog.pg_get_userbyid(datdba) FROM pg_database WHERE datname = '{{DB}}';
'@
    $roleSql = $roleSql.Replace('{{OWNER_PW}}', $ownerPw).Replace('{{APP_PW}}', $appPw)
    $roleSql = $roleSql.Replace('{{OWNER}}', $OwnerRole).Replace('{{APP}}', $AppRole).Replace('{{DB}}', $TestDatabase)
    $dbOwner = @(Invoke-AdminSql $roleSql | Where-Object { "$_".Trim() -ne '' } | Select-Object -Last 1)
    $roleSql = $null
    $ownerPw = $null
    $appPw = $null
    if ($dbOwner.Count -eq 0 -or "$($dbOwner[0])".Trim() -cne $OwnerRole) {
        throw "A database $TestDatabase already exists but belongs to '$($dbOwner -join '')', not $OwnerRole. It was not changed. If it is an old test database, run with -Reset."
    }
    # Only the two test logins may connect to the test database.
    $connectSql = @'
REVOKE CONNECT, TEMPORARY ON DATABASE {{DB}} FROM PUBLIC;
GRANT CONNECT ON DATABASE {{DB}} TO {{OWNER}};
GRANT CONNECT ON DATABASE {{DB}} TO {{APP}};
'@
    [void](Invoke-AdminSql ($connectSql.Replace('{{DB}}', $TestDatabase).Replace('{{OWNER}}', $OwnerRole).Replace('{{APP}}', $AppRole)))
    $databaseIsNew = -not $existed
    if ($databaseIsNew) { Ok "Logins $OwnerRole (migrations) and $AppRole (API) and NEW empty database $TestDatabase" }
    else { Ok "Logins $OwnerRole and $AppRole; database $TestDatabase kept with its data" }

    # ---------------------------------------------------------------------------------------
    Step 'Packages (npm ci from the lockfiles, only when they changed)'
    foreach ($dir in @($BackendDir, $FrontendDir)) {
        $part = Split-Path -Leaf $dir
        $stampFile = Join-Path $LocalDir "npm-$part.stamp"
        $lockHash = (Get-FileHash -LiteralPath (Join-Path $dir 'package-lock.json') -Algorithm SHA256).Hash
        $wanted = "$lockHash $nodeVersion"
        $current = ''
        if (Test-Path -LiteralPath $stampFile -PathType Leaf) { $current = "$(Get-Content -LiteralPath $stampFile -Raw)".Trim() }
        $haveModules = Test-Path -LiteralPath (Join-Path $dir 'node_modules')
        if ($CleanInstall -or -not $haveModules -or $current -ne $wanted) {
            Write-Host "  npm ci in $part (a few minutes the first time; needs the internet)..."
            $code = Invoke-ItpNative -FilePath $npmCmd -ArgumentList @('ci', '--ignore-scripts', '--no-audit', '--no-fund') -WorkingDirectory $dir
            if ($code -ne 0) {
                throw "npm ci in $part failed (exit code $code). If a message says EPERM or 'operation not permitted': close every other window that runs the ERP (npm run dev) or an editor terminal in $part, then run again."
            }
            Write-ItpTextFile $stampFile $wanted
            Ok "$part packages installed"
        } else {
            Ok "$part packages unchanged"
        }
    }

    # ---------------------------------------------------------------------------------------
    Step "Database migrations and runtime grants ($TestDatabase only)"
    Assert-EnvFileUrl $OwnerEnvFile $OwnerRole
    # node-pg-migrate directly (NOT "npm run migrate", which loads backend\.env): the connection comes
    # from owner.env only - set in this process, given to node (--env-file) and to node-pg-migrate's
    # own dotenv (--envPath), so no .env file of the backend folder is read.
    $migrateArgs = @("--env-file=$OwnerEnvFile", 'node_modules\node-pg-migrate\bin\node-pg-migrate.js', 'up',
        '-m', 'migrations', '--no-single-transaction', '--envPath', $OwnerEnvFile)
    Invoke-WithEnvFile $OwnerEnvFile {
        Invoke-ItpNativeChecked -FilePath $nodeExe -ArgumentList $migrateArgs -WorkingDirectory $BackendDir -What "Database migrations ($TestDatabase)"
    }
    $grantsSql = [System.IO.File]::ReadAllText((Join-Path $BackendDir 'scripts\runtime-grants.sql'))
    # As the migration owner (the grant file's own instruction), for the API login only.
    [void](Invoke-TestDbSql $grantsSql $OwnerRole @("runtime_role=$AppRole", 'schema_name=public'))
    $migrations = Get-FirstValue (Invoke-TestDbSql 'SELECT count(*) FROM pgmigrations;')
    Ok "$TestDatabase is up to date ($migrations migrations); grants for $AppRole applied"

    # ---------------------------------------------------------------------------------------
    Step 'Owner login (when there is none) and demo data (new test database or unfinished setup)'
    $ownerCountSql = "SELECT count(*) FROM app_user WHERE role = 'OWNER' AND active;"
    $owners = [int](Get-FirstValue (Invoke-TestDbSql $ownerCountSql))
    $setupDone = Test-Path -LiteralPath $SetupStamp -PathType Leaf
    if ($owners -eq 0) {
        Write-Host '  The test copy has no Owner login yet. Without one you cannot sign in.'
        Write-Host '  Use a test password (not your real one). You type it yourself; it is hidden and never stored by this script.'
        if (Read-YesNo '  Create the Owner login for the TEST copy now?' $true) {
            $tries = 0
            while ($owners -eq 0 -and $tries -lt 3) {
                $tries++
                Invoke-WithEnvFile $OwnerEnvFile {
                    Push-Location -LiteralPath $BackendDir
                    try {
                        # Called directly (not through a pipe): it needs this window for the hidden password.
                        & $npmCmd run user:create-owner
                    } finally {
                        Pop-Location
                    }
                }
                $owners = [int](Get-FirstValue (Invoke-TestDbSql $ownerCountSql))
            }
            if ($owners -eq 0) { Warn 'No Owner was created. Run the script again to try once more.' } else { Ok 'Owner login created' }
        } else {
            Warn 'No Owner created. Run the script again to be asked again.'
        }
        if ($owners -eq 0 -and $LoadDemo) { Warn 'The demo data needs an Owner login, so it was not loaded.' }
    } else {
        Ok "$owners active Owner login(s)"
    }

    if ($owners -gt 0 -and ($databaseIsNew -or -not $setupDone -or $LoadDemo)) {
        $loadIt = $true
        # Default Yes only on a new database; on an existing one demo:load may refuse (it holds real-looking data), so default No.
        if (-not $LoadDemo) { $loadIt = Read-YesNo '  Load the demo data (sample items, suppliers, locations, opening stock) into the TEST copy?' $databaseIsNew }
        if ($loadIt) {
            $ownerUser = Get-FirstValue (Invoke-TestDbSql "SELECT username FROM app_user WHERE role = 'OWNER' AND active ORDER BY created_at, username LIMIT 1;")
            if ($ownerUser -cnotmatch '^[A-Za-z0-9._-]{3,50}$') { throw "Unexpected Owner username in $TestDatabase." }
            Invoke-WithEnvFile $OwnerEnvFile {
                Invoke-ItpNativeChecked -FilePath $npmCmd -ArgumentList @('run', 'demo:load', '--', '--owner', $ownerUser) -WorkingDirectory $BackendDir -What 'Demo data'
            }
            Ok "Demo data loaded (as Owner $ownerUser)"
        } else {
            Ok 'Demo data skipped (later: run the script with -LoadDemo)'
        }
    }
    if ($LoadDemoStaff) {
        $kitchenSql = "SELECT count(*) FROM stock_location WHERE location_type = 'KITCHEN' AND active AND name IN ('Upper Kitchen', 'Lower Kitchen');"
        if ($owners -eq 0) {
            Warn 'The demo staff need an Owner login, so they were not added.'
        } elseif ([int](Get-FirstValue (Invoke-TestDbSql $kitchenSql)) -lt 2) {
            Warn 'The demo staff need the demo data first (its kitchens). Run the script with -LoadDemo -LoadDemoStaff.'
        } else {
            $staffOwner = Get-FirstValue (Invoke-TestDbSql "SELECT username FROM app_user WHERE role = 'OWNER' AND active ORDER BY created_at, username LIMIT 1;")
            if ($staffOwner -cnotmatch '^[A-Za-z0-9._-]{3,50}$') { throw "Unexpected Owner username in $TestDatabase." }
            $minLength = 8
            $ownerSettings = Read-EnvFile $OwnerEnvFile
            if ($ownerSettings.ContainsKey('AUTH_PASSWORD_MIN_LENGTH') -and "$($ownerSettings['AUTH_PASSWORD_MIN_LENGTH'])" -match '^[0-9]{1,3}$') {
                $minLength = [int]$ownerSettings['AUTH_PASSWORD_MIN_LENGTH']
            }
            $ownerSettings = $null
            Write-Host '  The 30 demo staff all get ONE test password (typed hidden, not a real password).'
            Write-Host '  Each of them must choose a new password at the first sign-in.'
            $staffText = ''
            $tries = 0
            while ($staffText -eq '' -and $tries -lt 3) {
                $tries++
                $staffText = Read-HiddenTwice '  Test password for the 30 demo staff (not a real password)' $minLength
            }
            if ($staffText -eq '') {
                Warn 'No test password was set, so the demo staff were not added. Run the script with -LoadDemoStaff to try again.'
            } else {
                Invoke-WithEnvFile $OwnerEnvFile {
                    # Only for this one child process; removed right after it.
                    [System.Environment]::SetEnvironmentVariable('DEMO_STAFF_PASSWORD', $staffText, 'Process')
                    try {
                        Invoke-ItpNativeChecked -FilePath $npmCmd -ArgumentList @('run', 'demo:staff', '--', '--owner', $staffOwner) -WorkingDirectory $BackendDir -What 'Demo staff'
                    } finally {
                        [System.Environment]::SetEnvironmentVariable('DEMO_STAFF_PASSWORD', $null, 'Process')
                    }
                }
                Ok "Demo staff and POS data ready (as Owner $staffOwner)"
            }
            $staffText = $null
        }
    }
    # Step 7 is finished once an Owner exists: the demo data is then not offered again by itself.
    if ($owners -gt 0 -and -not $setupDone) {
        Write-ItpTextFile $SetupStamp ("setup done {0}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
    }

    # ---------------------------------------------------------------------------------------
    Step 'Building backend and frontend'
    Invoke-ItpNativeChecked -FilePath $npmCmd -ArgumentList @('run', 'build') -WorkingDirectory $BackendDir -What 'Build (backend)'
    Invoke-ItpNativeChecked -FilePath $npmCmd -ArgumentList @('run', 'build') -WorkingDirectory $FrontendDir -What 'Build (frontend)'
    if (-not (Test-Path -LiteralPath (Join-Path $frontendDist 'index.html'))) { throw "The frontend build made no $frontendDist\index.html" }
    Ok 'Built'

    # ---------------------------------------------------------------------------------------
    Step 'Starting the TEST copy'
    if ($NoStart) {
        Ok '-NoStart: not started. Run the script again without -NoStart to start it.'
        $exitCode = 0
    } else {
        Assert-EnvFileUrl $TestEnvFile $AppRole
        Write-Host ''
        Write-Host '  ==================================================================' -ForegroundColor Green
        # 127.0.0.1, not localhost: the sign-in cookie belongs to the host name (not the port), so
        # the dev copy on localhost and this test copy would otherwise sign each other out.
        Write-Host "    Open http://127.0.0.1:$Port  -  press Ctrl+C to stop" -ForegroundColor Green
        Write-Host "    (TEST copy, database $TestDatabase. Your real erp_local is not used.)" -ForegroundColor Green
        Write-Host '  ==================================================================' -ForegroundColor Green
        Write-Host ''
        Invoke-WithEnvFile $TestEnvFile {
            Push-Location -LiteralPath $BackendDir
            try {
                # In the foreground, directly in this window: Ctrl+C stops it.
                & $nodeExe "--env-file=$TestEnvFile" 'dist\server.js'
                $script:LastExit = $LASTEXITCODE
            } finally {
                Pop-Location
            }
        }
        if ($null -eq $script:LastExit) { $script:LastExit = 0 }
        Write-Host "The TEST copy stopped (exit code $($script:LastExit))."
        $exitCode = [int]$script:LastExit
    }
} catch {
    Write-Host ''
    Write-Host ('STOPPED: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host 'Your real database erp_local was not touched. Fix the point above and run the script again.' -ForegroundColor Yellow
    $exitCode = 1
}
exit $exitCode
