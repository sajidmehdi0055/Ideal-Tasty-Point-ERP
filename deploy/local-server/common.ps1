<#
.SYNOPSIS
  Shared helpers for the ITP ERP local server scripts (ADR-0022). Windows PowerShell 5.1 and PowerShell 7.

.DESCRIPTION
  Dot-source only:  . (Join-Path $PSScriptRoot 'common.ps1')
  Nothing here prints a password or a secret. Secrets live only in
  <InstallRoot>\config\erp.env (API) and <InstallRoot>\config\pgpass.conf
  (database owner login for migrations and backups); both files are readable
  only by SYSTEM and Administrators (erp.env also by LOCAL SERVICE, which runs the API).
#>

Set-StrictMode -Version 2.0

# Well-known security identifiers (never localized, unlike account names).
$script:ItpSidSystem = 'S-1-5-18'
$script:ItpSidLocalService = 'S-1-5-19'
$script:ItpSidAdministrators = 'S-1-5-32-544'

$script:ItpApiTaskName = 'ITP ERP API'
$script:ItpBackupTaskName = 'ITP ERP nightly backup'
$script:ItpFirewallGroup = 'ITP ERP'

function Test-ItpAdmin {
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object System.Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-ItpAdmin {
    if (-not (Test-ItpAdmin)) {
        throw 'Open PowerShell with "Run as administrator" and run this script again.'
    }
}

# Account name of a well-known SID in this Windows language (e.g. NT AUTHORITY\LOCAL SERVICE).
function Get-ItpAccountName([string]$Sid) {
    $id = New-Object System.Security.Principal.SecurityIdentifier($Sid)
    return $id.Translate([System.Security.Principal.NTAccount]).Value
}

function Get-ItpPaths([string]$InstallRoot) {
    $root = [System.IO.Path]::GetFullPath($InstallRoot)
    # "C:\ITP-ERP\" and "C:\ITP-ERP" are the same folder; a trailing backslash would also break quoted task arguments.
    if ($root.Length -gt 3) { $root = $root.TrimEnd('\') }
    $config = Join-Path $root 'config'
    $logs = Join-Path $root 'logs'
    $run = Join-Path $root 'run'
    # Mahir 4.2 (contract 5.5): the data folder sits beside the install root (C:\ITP-ERP -> C:\ITP-ERP-Data), so an
    # update or a new install of C:\ITP-ERP never touches the bill files.
    $data = "$root-Data"
    return [pscustomobject]@{
        Root       = $root
        App        = Join-Path $root 'app'
        Config     = $config
        Logs       = $logs
        ApiLogs    = Join-Path $logs 'api'
        Run        = $run
        Control    = Join-Path $root 'control'
        Marker     = Join-Path $root 'itp-erp-install.marker'
        Staging    = Join-Path $root 'staging'
        Previous   = Join-Path $root 'app.previous'
        Failed     = Join-Path $root 'app.failed'
        UpdateMarker = Join-Path (Join-Path $root 'control') 'update-in-progress.json'
        Settings   = Join-Path $config 'settings.json'
        EnvFile    = Join-Path $config 'erp.env'
        PgPass     = Join-Path $config 'pgpass.conf'
        StopFlag   = Join-Path (Join-Path $root 'control') 'stop.flag'
        PidFile    = Join-Path $run 'api.pid'
        LastBackup = Join-Path $logs 'last-backup.json'
        # Mahir 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.5; restored from PUR-1 7.4, 7.7): bill files and their write-probe subfolder.
        Data       = $data
        BillFiles = Join-Path $data 'bill-files'
        BillFilesProbe = Join-Path (Join-Path $data 'bill-files') '_probe'
    }
}

function Get-ItpSettings($Paths) {
    if (-not (Test-Path -LiteralPath $Paths.Settings -PathType Leaf)) {
        throw "Settings not found: $($Paths.Settings). Run install.ps1 first (or give -InstallRoot)."
    }
    $settings = Get-Content -LiteralPath $Paths.Settings -Raw | ConvertFrom-Json
    foreach ($name in @('Port', 'Database', 'PgHost', 'PgPort', 'PgBin', 'PgService', 'OwnerRole', 'RuntimeRole',
            'NodeExe', 'GitExe', 'BackupFolder', 'CopyFolder', 'RetentionDays')) {
        if (-not $settings.PSObject.Properties[$name]) { throw "settings.json has no '$name'. Run install.ps1 again." }
    }
    Assert-ItpName $settings.Database 'Database'
    Assert-ItpName $settings.OwnerRole 'OwnerRole'
    Assert-ItpName $settings.RuntimeRole 'RuntimeRole'
    return $settings
}

# Database and role names are put into SQL: only plain lower-case names are accepted.
function Assert-ItpName([string]$Value, [string]$What) {
    if ($Value -cnotmatch '^[a-z_][a-z0-9_]{0,40}$') {
        throw "$What '$Value' is not allowed (lower-case letters, digits, underscore; max 41 characters)"
    }
}

function Get-ItpNpmCmd($Settings) {
    $npm = Join-Path (Split-Path -Parent $Settings.NodeExe) 'npm.cmd'
    if (-not (Test-Path -LiteralPath $npm -PathType Leaf)) { throw "npm.cmd not found next to $($Settings.NodeExe)" }
    return $npm
}

# --- Files and permissions ------------------------------------------------------

# Replaces the permissions of a file or folder: SYSTEM and Administrators full
# control, plus the given SIDs; nothing inherited from the parent. Folders pass
# their permissions on to everything inside.
function Set-ItpAcl {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [string[]]$ReadSids = @(),
        [string[]]$ModifySids = @(),
        [switch]$Directory
    )
    if ($Directory) {
        $acl = New-Object System.Security.AccessControl.DirectorySecurity
        $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    } else {
        $acl = New-Object System.Security.AccessControl.FileSecurity
        $inherit = [System.Security.AccessControl.InheritanceFlags]::None
    }
    $acl.SetAccessRuleProtection($true, $false)
    $entries = New-Object System.Collections.ArrayList
    foreach ($sid in @($script:ItpSidSystem, $script:ItpSidAdministrators)) {
        [void]$entries.Add(@($sid, [System.Security.AccessControl.FileSystemRights]::FullControl))
    }
    foreach ($sid in $ModifySids) { [void]$entries.Add(@($sid, [System.Security.AccessControl.FileSystemRights]::Modify)) }
    foreach ($sid in $ReadSids) { [void]$entries.Add(@($sid, [System.Security.AccessControl.FileSystemRights]::ReadAndExecute)) }
    foreach ($entry in $entries) {
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            (New-Object System.Security.Principal.SecurityIdentifier($entry[0])), $entry[1], $inherit,
            [System.Security.AccessControl.PropagationFlags]::None,
            [System.Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

# Bill file folder (Mahir 4.2, docs/engineering/mahir-4.2-purchase-bill-contract.md 5.5; restored from PUR-1 7.7 point 1, review MAJOR-2):
# the API account (LOCAL SERVICE) may read and create, never delete or re-permission.
function Set-ItpBillFilesAcl([string]$Path) {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)             # nothing inherited from C:\ITP-ERP-Data
    $oici = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $none = [System.Security.AccessControl.PropagationFlags]::None
    $only = [System.Security.AccessControl.PropagationFlags]::InheritOnly
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    $full = [System.Security.AccessControl.FileSystemRights]::FullControl
    $fileRights = [System.Security.AccessControl.FileSystemRights]'ReadAndExecute, CreateFiles, CreateDirectories, WriteData, AppendData, WriteAttributes'
    foreach ($sid in @($script:ItpSidSystem, $script:ItpSidAdministrators)) {
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($sid)), $full, $oici, $none, $allow)))
    }
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($script:ItpSidLocalService)), $fileRights, $oici, $none, $allow)))
    # OWNER RIGHTS (S-1-3-4), inherited by every file and folder created inside: the API account owns what it
    # creates, and this entry replaces the owner's implicit READ_CONTROL / WRITE_DAC, so it cannot re-permission
    # its own files to give itself Delete.
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier('S-1-3-4')), $fileRights, $oici, $only, $allow)))
    Set-Acl -LiteralPath $Path -AclObject $acl
}

# The health probe folder bill-files\_probe (Mahir 4.2 5.5, as PUR-1 7.4; build review Security MINOR-3), protected
# (nothing inherited from the bill file folder). LOCAL SERVICE gets ReadAndExecute and CreateFiles on the
# folder itself only (no Delete, no subfolders, no re-permission), and Modify only through an inherit-only
# (OI)(IO) entry that applies to the files created inside: it can write and remove its probe file, never
# remove or rename the folder.
function Set-ItpProbeFolderAcl([string]$Path) {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $oici = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $noInherit = [System.Security.AccessControl.InheritanceFlags]::None
    $oi = [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    $none = [System.Security.AccessControl.PropagationFlags]::None
    $only = [System.Security.AccessControl.PropagationFlags]::InheritOnly
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    $full = [System.Security.AccessControl.FileSystemRights]::FullControl
    $folder = [System.Security.AccessControl.FileSystemRights]'ReadAndExecute, CreateFiles'
    $files = [System.Security.AccessControl.FileSystemRights]::Modify
    $localService = New-Object System.Security.Principal.SecurityIdentifier($script:ItpSidLocalService)
    foreach ($sid in @($script:ItpSidSystem, $script:ItpSidAdministrators)) {
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($sid)), $full, $oici, $none, $allow)))
    }
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($localService, $folder, $noInherit, $none, $allow)))
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($localService, $files, $oi, $only, $allow)))
    Set-Acl -LiteralPath $Path -AclObject $acl
}

# Mahir 4.2 (5.5, as PUR-1 7.7 point 2): copies bill files not yet in the mirror; a file already there is never overwritten
# (robocopy /XC /XN /XO; never /MIR or /PURGE, nothing is deleted in the target). /XJ (build review
# Security MINOR-2): junctions and symbolic links are never followed or copied, so a link planted in the
# bill file folder cannot pull other files into the backup. Exit codes 0 - 7 are success, 8 and above failure.
# Returns the robocopy exit code and the number of files copied (real files only, counted without
# entering any link).
function Copy-ItpBillFiles([string]$Source, [string]$Target) {
    if (-not (Test-Path -LiteralPath $Target)) { [void](New-Item -ItemType Directory -Path $Target) }
    $before = Get-ItpBillFileCount $Target
    $code = Invoke-ItpNative -FilePath 'robocopy.exe' -ArgumentList @($Source, $Target, '/E', '/XJ', '/XC', '/XN', '/XO', '/XD', '_probe', '/R:1', '/W:1', '/NP', '/NFL', '/NDL')
    $after = Get-ItpBillFileCount $Target
    return [pscustomobject]@{ Code = $code; Copied = ($after - $before); Ok = ($code -ge 0 -and $code -lt 8) }
}

# Every item below a folder, walked without ever entering a junction or symbolic link (a link itself is
# returned, its target is not). Top-level folders named in $SkipTop are neither returned nor entered.
function Get-ItpTreeItems([string]$Root, [string[]]$SkipTop = @()) {
    if (-not (Test-Path -LiteralPath $Root -PathType Container)) { return }
    $pending = New-Object System.Collections.Stack
    $pending.Push($Root)
    while ($pending.Count -gt 0) {
        $dir = [string]$pending.Pop()
        foreach ($item in @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)) {
            if ($dir -eq $Root -and $item.PSIsContainer -and ($SkipTop -contains $item.Name)) { continue }
            $item
            if ($item.PSIsContainer -and -not ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { $pending.Push($item.FullName) }
        }
    }
}

# Number of real bill files below a folder (no link, nothing behind a link, not _probe).
function Get-ItpBillFileCount([string]$Root) {
    $files = @(Get-ItpTreeItems $Root @('_probe') | Where-Object {
        -not $_.PSIsContainer -and -not ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) })
    return $files.Count
}

# Full paths of every junction, symbolic link or other reparse point below a folder (Security MINOR-2):
# the installer and status.ps1 report them; nothing in the bill file folder should ever be one.
function Find-ItpReparsePoints([string]$Root) {
    return @(Get-ItpTreeItems $Root | Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint } |
        ForEach-Object { $_.FullName })
}

# Owner of a file or folder as a SID string.
function Get-ItpOwnerSid([string]$Path) {
    return (Get-Acl -LiteralPath $Path).GetOwner([System.Security.Principal.SecurityIdentifier]).Value
}

function Test-ItpReparsePoint([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $item) { return $false }
    return [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
}

# Makes Administrators the owner of a folder and everything in it, so that no
# earlier owner keeps the right to change permissions there.
function Set-ItpOwnerRecursive([string]$Path) {
    $code = Invoke-ItpNative -FilePath 'icacls.exe' -ArgumentList @($Path, '/setowner', ('*' + $script:ItpSidAdministrators), '/T', '/C', '/L', '/Q')
    if ($code -ne 0) { throw "could not set the owner of $Path (icacls exit code $code)" }
}

# Removes every permission given directly on a folder and the things inside it:
# only what the parent folder passes on remains.
function Reset-ItpInheritedAcl([string]$Path) {
    $code = Invoke-ItpNative -FilePath 'icacls.exe' -ArgumentList @($Path, '/reset', '/T', '/C', '/L', '/Q')
    if ($code -ne 0) { throw "could not reset the permissions of $Path (icacls exit code $code)" }
}

function Assert-ItpCommitHash([string]$Value) {
    if ($Value -cnotmatch '^[0-9a-f]{40}$') {
        throw '-ExpectedCommit must be the full commit id (40 characters 0-9 a-f) that the Master sent you separately from the bundle.'
    }
}

# The commit a bundle carries for a branch (git bundle list-heads), or $null.
function Get-ItpBundleHead([string]$GitExe, [string]$Bundle, [string]$Branch) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $lines = & $GitExe bundle list-heads $Bundle 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $saved
    }
    if ($code -ne 0) { throw "git bundle list-heads failed (exit code $code): is $Bundle a bundle file?" }
    foreach ($line in $lines) {
        if ($line -cmatch ('^([0-9a-f]{40}) refs/heads/' + [regex]::Escape($Branch) + '$')) { return $Matches[1] }
    }
    return $null
}

# Refuses a bundle whose branch head is not exactly the commit the Master named.
function Assert-ItpBundleCommit([string]$GitExe, [string]$Bundle, [string]$Branch, [string]$ExpectedCommit) {
    Assert-ItpCommitHash $ExpectedCommit
    $head = Get-ItpBundleHead $GitExe $Bundle $Branch
    if (-not $head) { throw "the bundle has no branch '$Branch'. Nothing was changed. Ask the Master." }
    if ($head -cne $ExpectedCommit) {
        throw "the bundle is NOT the version the Master named (bundle: $head, expected: $ExpectedCommit). Nothing was changed. Do not use this file; ask the Master."
    }
}

# Writes a text file (UTF-8 without BOM) whose permissions are set BEFORE the
# content goes in. Used for erp.env and pgpass.conf.
function Write-ItpProtectedFile {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Text,
        [string[]]$ReadSids = @()
    )
    if (Test-Path -LiteralPath $Path) { throw "$Path already exists; it is never overwritten" }
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $stream.Dispose()
    try {
        Set-ItpAcl -Path $Path -ReadSids $ReadSids
        [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
    } catch {
        Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
        throw
    }
}

# The TEST COPY quick login (password-free sign-in buttons, TEST_QUICK_LOGIN) belongs only to
# deploy\laptop-test. True when an env file has a TEST_QUICK_LOGIN line (or TEST_OWNER_LOGIN, the test server's), whatever its value; the
# restaurant server refuses to install or run with it (the API itself also refuses it off the test copy).
function Test-ItpQuickLoginLine([string]$EnvFile) {
    if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) { return $false }
    foreach ($line in [System.IO.File]::ReadAllLines($EnvFile)) {
        if ($line -match '^\s*(export\s+)?TEST_(QUICK|OWNER)_LOGIN\s*=') { return $true }
    }
    return $false
}

function Write-ItpTextFile([string]$Path, [string]$Text) {
    [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

# Random secret as lower-case hex (safe in URLs, .env files and SQL literals).
function New-ItpSecret([int]$Bytes = 32) {
    $buffer = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
    $builder = New-Object System.Text.StringBuilder
    foreach ($b in $buffer) { [void]$builder.Append($b.ToString('x2')) }
    return $builder.ToString()
}

function Write-ItpLog([string]$LogFolder, [string]$Name, [string]$Message) {
    $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Add-Content -LiteralPath (Join-Path $LogFolder "$Name.log") -Value $line -Encoding UTF8
}

# Removes files matching $Filter in $Folder that are older than $Days days.
function Remove-ItpOldFiles([string]$Folder, [string]$Filter, [int]$Days) {
    $limit = (Get-Date).AddDays(-$Days)
    Get-ChildItem -LiteralPath $Folder -Filter $Filter -File -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -lt $limit } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
}

# --- Native programs -------------------------------------------------------------

# Runs a program, shows its output, returns only its exit code. Error output of
# the program never stops the script by itself (Windows PowerShell 5.1). Not for
# interactive programs (the output goes through Out-Host line by line).
function Invoke-ItpNative {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$ArgumentList = @(),
        [string]$WorkingDirectory = ''
    )
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    if ($WorkingDirectory) { Push-Location -LiteralPath $WorkingDirectory }
    try {
        & $FilePath @ArgumentList | Out-Host
        $code = $LASTEXITCODE
    } finally {
        if ($WorkingDirectory) { Pop-Location }
        $ErrorActionPreference = $saved
    }
    if ($null -eq $code) { $code = 0 }
    return [int]$code
}

function Invoke-ItpNativeChecked {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$ArgumentList = @(),
        [string]$WorkingDirectory = '',
        [Parameter(Mandatory = $true)][string]$What
    )
    $code = Invoke-ItpNative -FilePath $FilePath -ArgumentList $ArgumentList -WorkingDirectory $WorkingDirectory
    if ($code -ne 0) { throw "$What failed (exit code $code)" }
}

function Invoke-ItpGit($Settings, $Paths, [string[]]$GitArgs, [string]$Dir = '') {
    if (-not $Dir) { $Dir = $Paths.App }
    # safe.directory for this call only: the folder may be owned by Administrators, not this user.
    $safe = 'safe.directory=' + ($Dir -replace '\\', '/')
    $all = @('-c', $safe, '-C', $Dir) + $GitArgs
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $Settings.GitExe @all 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $saved
    }
    if ($code -ne 0) { throw ("git {0} failed (exit code {1}): {2}" -f $GitArgs[0], $code, ($output -join ' ')) }
    return $output
}

# Connection environment for the database owner login: password from
# pgpass.conf (never on a command line, never in an environment variable).
function Set-ItpOwnerPgEnv($Settings, $Paths) {
    $env:PGHOST = [string]$Settings.PgHost
    $env:PGPORT = [string]$Settings.PgPort
    $env:PGUSER = [string]$Settings.OwnerRole
    $env:PGDATABASE = [string]$Settings.Database
    $env:PGPASSFILE = $Paths.PgPass
    if (Test-Path Env:PGPASSWORD) { Remove-Item Env:PGPASSWORD }
    if (($env:Path -split ';') -notcontains $Settings.PgBin) { $env:Path = $Settings.PgBin + ';' + $env:Path }
}

function Get-ItpOwnerDatabaseUrl($Settings) {
    return 'postgres://{0}@{1}:{2}/{3}' -f $Settings.OwnerRole, $Settings.PgHost, $Settings.PgPort, $Settings.Database
}

# psql as the database owner. SQL goes through standard input, never the command line.
function Invoke-ItpOwnerSql($Settings, $Paths, [string]$Sql, [string]$Database = '') {
    Set-ItpOwnerPgEnv $Settings $Paths
    if (-not $Database) { $Database = $Settings.Database }
    $psql = Join-Path $Settings.PgBin 'psql.exe'
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = $Sql | & $psql -X -w -q -A -t -v ON_ERROR_STOP=1 -d $Database
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $saved
    }
    if ($code -ne 0) { throw "psql failed (exit code $code)" }
    return $output
}

function Get-ItpMigrationCount($Settings, $Paths) {
    $out = Invoke-ItpOwnerSql $Settings $Paths "SELECT count(*) FROM pgmigrations;"
    return [int](@($out | Where-Object { "$_".Trim() -ne '' })[0])
}

function Invoke-ItpMigrate($Settings, $Paths) {
    Set-ItpOwnerPgEnv $Settings $Paths
    $npm = Get-ItpNpmCmd $Settings
    $env:DATABASE_URL = Get-ItpOwnerDatabaseUrl $Settings
    try {
        Invoke-ItpNativeChecked -FilePath $npm -ArgumentList @('run', 'migrate') -WorkingDirectory (Join-Path $Paths.App 'backend') -What 'Database migration'
    } finally {
        Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
    }
}

function Invoke-ItpRuntimeGrants($Settings, $Paths) {
    Set-ItpOwnerPgEnv $Settings $Paths
    $psql = Join-Path $Settings.PgBin 'psql.exe'
    $grants = Join-Path $Paths.App 'backend\scripts\runtime-grants.sql'
    Invoke-ItpNativeChecked -FilePath $psql -What 'Runtime grants' -ArgumentList @(
        '-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-d', $Settings.Database,
        '-v', ('runtime_role=' + $Settings.RuntimeRole), '-v', 'schema_name=public', '-f', $grants)
}

# npm ci (only when asked) and the production builds of backend and frontend.
function Invoke-ItpBuild($Settings, $Paths, [bool]$InstallBackend, [bool]$InstallFrontend, [string]$AppDir = '') {
    if (-not $AppDir) { $AppDir = $Paths.App }
    $npm = Get-ItpNpmCmd $Settings
    foreach ($part in @(@('backend', $InstallBackend), @('frontend', $InstallFrontend))) {
        $dir = Join-Path $AppDir $part[0]
        if ($part[1]) {
            # --ignore-scripts as everywhere in this project; --prefer-offline reuses the npm cache.
            Invoke-ItpNativeChecked -FilePath $npm -ArgumentList @('ci', '--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund') -WorkingDirectory $dir -What "npm ci ($($part[0]))"
        }
        Invoke-ItpNativeChecked -FilePath $npm -ArgumentList @('run', 'build') -WorkingDirectory $dir -What "Build ($($part[0]))"
    }
}

# --- API process -------------------------------------------------------------------

# The running API process (node.exe) from the PID file, or $null.
function Get-ItpApiProcess($Paths) {
    if (-not (Test-Path -LiteralPath $Paths.PidFile -PathType Leaf)) { return $null }
    $text = (Get-Content -LiteralPath $Paths.PidFile -Raw).Trim()
    $apiId = 0
    if (-not [int]::TryParse($text, [ref]$apiId)) { return $null }
    $proc = Get-Process -Id $apiId -ErrorAction SilentlyContinue
    # run\api.pid is written by the low-rights account: only ever accept a node process.
    if ($proc -and $proc.ProcessName -eq 'node') { return $proc }
    return $null
}

# 'ok', 'degraded', 'down' (API answers 503) or 'unreachable'.
function Get-ItpHealth([int]$Port) {
    $url = "http://127.0.0.1:$Port/api/health"
    try {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
        return [string](($response.Content | ConvertFrom-Json).status)
    } catch {
        $resp = $null
        if ($_.Exception.PSObject.Properties['Response']) { $resp = $_.Exception.Response }
        if ($resp) { return 'down' }
        return 'unreachable'
    }
}

function Wait-ItpHealth([int]$Port, [int]$TimeoutSeconds = 90) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $status = 'unreachable'
    while ((Get-Date) -lt $deadline) {
        $status = Get-ItpHealth $Port
        if ($status -eq 'ok') { return $status }
        Start-Sleep -Seconds 2
    }
    return $status
}

# -DuringUpdate: only update.ps1, which owns the update-in-progress marker.
function Start-ItpApi($Settings, $Paths, [switch]$DuringUpdate) {
    if (-not $DuringUpdate -and (Test-Path -LiteralPath $Paths.UpdateMarker)) {
        throw 'An update did not finish (power cut or error during update.ps1). The ERP is not started on a half-updated program. Run update.ps1 -Resume to finish it, or update.ps1 -Rollback to go back; if unsure, call the Master.'
    }
    if (Test-Path -LiteralPath $Paths.StopFlag) { Remove-Item -LiteralPath $Paths.StopFlag -Force }
    $service = Get-Service -Name $Settings.PgService -ErrorAction SilentlyContinue
    if ($service -and $service.Status -ne 'Running') {
        Write-Host "Starting PostgreSQL service $($Settings.PgService)"
        Start-Service -Name $Settings.PgService
    }
    Enable-ScheduledTask -TaskName $script:ItpApiTaskName | Out-Null
    $task = Get-ScheduledTask -TaskName $script:ItpApiTaskName
    if ($task.State -ne 'Running') { Start-ScheduledTask -TaskName $script:ItpApiTaskName }
}

# Stays stopped (task disabled, stop file present) until Start-ItpApi.
# Graceful stop: the stop file makes the API end its streams, finish the
# notification event in flight and close the database pool; the supervisor
# (run-api.ps1) then ends too. Forced only after $TimeoutSeconds: even then no
# data is lost, because every change is one database transaction.
function Stop-ItpApi($Paths, [int]$TimeoutSeconds = 20) {
    # control\stop.flag: only administrators can create or remove it; the API account can only read it.
    Write-ItpTextFile $Paths.StopFlag ('stop requested ' + (Get-Date -Format 's'))
    Disable-ScheduledTask -TaskName $script:ItpApiTaskName | Out-Null
    $proc = Get-ItpApiProcess $Paths
    if ($proc) {
        if (-not $proc.WaitForExit($TimeoutSeconds * 1000)) {
            Write-Warning "The API did not stop within $TimeoutSeconds seconds; ending it (no data is lost: every change is a database transaction)."
            Stop-Process -Id $proc.Id -Force
        }
    }
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline -and (Get-ScheduledTask -TaskName $script:ItpApiTaskName).State -eq 'Running') {
        Start-Sleep -Seconds 1
    }
    if ((Get-ScheduledTask -TaskName $script:ItpApiTaskName).State -eq 'Running') {
        Stop-ScheduledTask -TaskName $script:ItpApiTaskName
    }
}

# --- Backup ---------------------------------------------------------------------------

# Runs backend\scripts\backup\backup.ps1 in local mode as the database owner.
# Returns @{ Ok; File; Lines }.
function Invoke-ItpBackup($Settings, $Paths) {
    Set-ItpOwnerPgEnv $Settings $Paths
    $backupScript = Join-Path $Paths.App 'backend\scripts\backup\backup.ps1'
    $shell = (Get-Process -Id $PID).Path
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $lines = & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $backupScript `
            -BackupFolder $Settings.BackupFolder -Database $Settings.Database `
            -RetentionDays ([int]$Settings.RetentionDays) -Mode local 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $saved
    }
    $file = $null
    foreach ($line in $lines) {
        Write-Host $line
        if ($line -match '^Backup written: (.+\.dump) \(\d+ bytes\)$') { $file = $Matches[1] }
    }
    $ok = ($code -eq 0) -and ($null -ne $file)
    if ($ok) {
        # backup.ps1 makes the files readable only by the account that ran it (SYSTEM
        # for the nightly task). Administrators may read them too, for the restore test
        # and the copy to USB. Nobody else.
        foreach ($f in @($file, "$file.sha256")) {
            Invoke-ItpNative -FilePath 'icacls.exe' -ArgumentList @($f, '/grant', ('*' + $script:ItpSidAdministrators + ':(R)')) | Out-Null
        }
    }
    return @{ Ok = $ok; File = $file; Lines = $lines }
}

# Newest backup of this database in a folder (by the time in its name), or $null.
function Get-ItpNewestBackup([string]$Folder, [string]$Database) {
    if (-not $Folder -or -not (Test-Path -LiteralPath $Folder -PathType Container)) { return $null }
    $pattern = '^itp-erp-' + [regex]::Escape($Database) + '-[0-9]{8}-[0-9]{6}\.dump$'
    $newest = Get-ChildItem -LiteralPath $Folder -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -cmatch $pattern } | Sort-Object Name -Descending | Select-Object -First 1
    return $newest
}

function Get-ItpLanAddresses {
    $addresses = @()
    try {
        $addresses = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
            ForEach-Object { $_.IPAddress })
    } catch {
        $addresses = @()
    }
    return $addresses
}
