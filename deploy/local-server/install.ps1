<#
.SYNOPSIS
  Installs the ITP ERP on this Windows PC as the restaurant's local server (ADR-0022).
  Windows PowerShell 5.1 and PowerShell 7. Run in PowerShell opened with "Run as administrator".

.DESCRIPTION
  Safe to run again: it keeps existing secrets, the database and its data, and only
  repairs or refreshes settings, builds, permissions, the firewall rule and the tasks.
  It never deletes data and never prints a password or secret.

   1. Checks: administrator, Windows, memory, disk, Node.js 24, npm, Git, PostgreSQL 17
      (client programs and Windows service), the ERP port.
   2. Creates <InstallRoot> itself (an existing folder is accepted only when this
      installer made it and it belongs to Administrators) with config, logs, run and
      control: SYSTEM and Administrators only; LOCAL SERVICE, which runs the API, may
      read the program, erp.env and control\stop.flag and write only logs\api and run.
   3. Program code in <InstallRoot>\app, cloned from -Bundle after checking that the
      bundle carries exactly -ExpectedCommit (the id the Master sends separately).
   4. Settings: config\settings.json (no secrets), config\erp.env (API settings with
      the generated AUTH_JWT_SECRET and database password) and config\pgpass.conf
      (database owner login). Secrets are generated here and never shown.
   5. Database: asks once for the password of the PostgreSQL 'postgres' account
      (chosen in the PostgreSQL installer; not stored), creates the owner and runtime
      logins and the database. PostgreSQL is set to listen on this PC only and to
      start automatically.
   6. npm ci and production builds of backend and frontend.
   7. Database migrations, then runtime grants.
   8. The first Owner of the ERP (asked in this window), if there is none yet.
   9. Windows Firewall: the ERP port, Private network profile and local subnet only.
  10. Scheduled tasks: "ITP ERP API" (at startup, as LOCAL SERVICE, restarts the API
      if it stops) and "ITP ERP nightly backup" (daily, as SYSTEM). Sleep is switched
      off while on mains power.
  11. Starts the ERP, waits for the health check and prints the address for the staff.

.PARAMETER InstallRoot
  Default C:\ITP-ERP.

.PARAMETER Bundle
  Git bundle with the program (first install only, when <InstallRoot>\app does not exist yet).

.PARAMETER ExpectedCommit
  The full commit id (40 characters) of the program version, sent by the Master separately
  from the bundle file. Required with -Bundle: a bundle with any other content is refused.

.PARAMETER Port
  The ERP's web port on the LAN. Default 8080.

.PARAMETER BackupFolder
  Nightly backups; best on a second internal disk. Default D:\ITP-ERP-Backups. Must be NTFS.

.PARAMETER CopyFolder
  Optional second copy of every backup, e.g. on a USB drive: E:\ITP-ERP-Backups.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\install.ps1 -Bundle E:\itp-erp.bundle -ExpectedCommit <40-character id from the Master> -BackupFolder D:\ITP-ERP-Backups -CopyFolder E:\ITP-ERP-Backups
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\ITP-ERP',
    [string]$Bundle = '',
    [string]$ExpectedCommit = '',
    [string]$Branch = 'main',
    [ValidateRange(80, 65535)]
    [int]$Port = 8080,
    [string]$Database = 'erp_local',
    [string]$BackupFolder = 'D:\ITP-ERP-Backups',
    [string]$CopyFolder = '',
    [ValidateRange(1, 365)]
    [int]$RetentionDays = 14,
    [ValidatePattern('^([01][0-9]|2[0-3]):[0-5][0-9]$')]
    [string]$BackupTime = '23:30',
    [string]$PgBin = '',
    [ValidateRange(1, 65535)]
    [int]$PgPort = 5432,
    [switch]$SkipPowerSettings
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$ownerRole = 'itp_owner'
$runtimeRole = 'itp_runtime'
$stepCount = 11
function Step([int]$Number, [string]$Text) { Write-Host ''; Write-Host ("STEP {0}/{1}: {2}" -f $Number, $stepCount, $Text) -ForegroundColor Cyan }
function Ok([string]$Text) { Write-Host ('  OK    ' + $Text) -ForegroundColor Green }
function Warn([string]$Text) { Write-Host ('  WARN  ' + $Text) -ForegroundColor Yellow }

# Replaces (or adds) one non-secret KEY=value line in erp.env, keeping the file's permissions.
function Set-EnvLine([string]$Path, [string]$Key, [string]$Value) {
    $lines = @([System.IO.File]::ReadAllLines($Path))
    $found = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match ('^' + [regex]::Escape($Key) + '=')) { $lines[$i] = "$Key=$Value"; $found = $true }
    }
    if (-not $found) { $lines += "$Key=$Value" }
    Write-ItpTextFile $Path (($lines -join "`r`n") + "`r`n")
}

function Read-PostgresPassword {
    Write-Host ''
    Write-Host "The password of the PostgreSQL 'postgres' account is needed once (the one typed in the PostgreSQL installer)."
    Write-Host 'It is not stored anywhere and not shown.'
    $secure = Read-Host -AsSecureString "PostgreSQL 'postgres' password"
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { return [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

# psql as the 'postgres' superuser; SQL through standard input, password only in this process's environment.
function Invoke-SuperSql($Settings, [string]$Password, [string]$Sql) {
    $psql = Join-Path $Settings.PgBin 'psql.exe'
    $env:PGPASSWORD = $Password
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = $Sql | & $psql -X -w -q -A -t -v ON_ERROR_STOP=1 -h $Settings.PgHost -p ([string]$Settings.PgPort) -U postgres -d postgres
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $saved
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
    if ($code -ne 0) { throw "psql as 'postgres' failed (exit code $code). Is the password right and the PostgreSQL service running?" }
    return $output
}

$transcript = $false
$exitCode = 1
try {
    Assert-ItpAdmin
    $paths = Get-ItpPaths $InstallRoot
    # A re-run keeps what the installation already uses, unless a parameter is given explicitly.
    if (Test-Path -LiteralPath $paths.Settings -PathType Leaf) {
        $kept = Get-Content -LiteralPath $paths.Settings -Raw | ConvertFrom-Json
        foreach ($name in @('Port', 'Database', 'BackupFolder', 'CopyFolder', 'RetentionDays', 'BackupTime', 'PgBin', 'PgPort', 'Branch')) {
            if (-not $PSBoundParameters.ContainsKey($name) -and $kept.PSObject.Properties[$name]) {
                Set-Variable -Name $name -Value $kept.$name
            }
        }
        $Port = [int]$Port
        $PgPort = [int]$PgPort
        $RetentionDays = [int]$RetentionDays
        Write-Host ("Existing installation: keeping port {0}, backup folder {1}, copy folder '{2}', backup at {3} (give a parameter to change one)." -f $Port, $BackupFolder, $CopyFolder, $BackupTime)
    }
    Assert-ItpName $Database 'Database'
    if (Test-Path -LiteralPath $paths.UpdateMarker) {
        throw 'An update did not finish. Run update.ps1 -Resume or update.ps1 -Rollback first.'
    }

    # ------------------------------------------------------------------------------
    Step 1 'Checking this PC'
    if ([System.Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'This installer is for Windows.' }
    if (-not [System.Environment]::Is64BitOperatingSystem) { throw '64-bit Windows is required.' }
    Ok ("Windows {0}, PowerShell {1}" -f [System.Environment]::OSVersion.Version, $PSVersionTable.PSVersion)

    $memoryGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
    if ($memoryGb -lt 4) { throw "This PC has $memoryGb GB memory; at least 4 GB (8 GB recommended) is needed." }
    if ($memoryGb -lt 8) { Warn "$memoryGb GB memory: works, 8 GB recommended." } else { Ok "$memoryGb GB memory" }

    $nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $nodeCmd) { throw 'Node.js is not installed (install Node.js 24 LTS, Windows Installer .msi, 64-bit).' }
    $nodeVersion = (& $nodeCmd.Source --version).Trim()
    if ($nodeVersion -notmatch '^v24\.') { throw "Node.js $nodeVersion found; version 24 is required." }
    Ok "Node.js $nodeVersion ($($nodeCmd.Source))"
    if (-not (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $nodeCmd.Source) 'npm.cmd'))) { throw 'npm.cmd not found next to node.exe.' }

    $gitCmd = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $gitCmd) { throw 'Git is not installed (install Git for Windows).' }
    Ok "Git ($($gitCmd.Source))"

    if (-not $PgBin) {
        $pgRoot = Join-Path $env:ProgramFiles 'PostgreSQL'
        $candidate = Get-ChildItem -LiteralPath $pgRoot -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d+$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'bin\psql.exe')) } |
            Sort-Object { [int]$_.Name } -Descending | Select-Object -First 1
        if (-not $candidate) { throw "PostgreSQL is not installed in $pgRoot (install PostgreSQL 17 for Windows x86-64)." }
        $PgBin = Join-Path $candidate.FullName 'bin'
    }
    foreach ($tool in @('psql.exe', 'pg_dump.exe', 'pg_restore.exe', 'pg_isready.exe')) {
        if (-not (Test-Path -LiteralPath (Join-Path $PgBin $tool))) { throw "$tool not found in $PgBin" }
    }
    $pgVersionText = (& (Join-Path $PgBin 'psql.exe') --version).Trim()
    if ($pgVersionText -notmatch '\(PostgreSQL\) (\d+)') { throw "Cannot read the PostgreSQL version from '$pgVersionText'" }
    $pgMajor = [int]$Matches[1]
    if ($pgMajor -lt 17) { throw "PostgreSQL $pgMajor found; version 17 is required." }
    if ($pgMajor -gt 17) { Warn "PostgreSQL $pgMajor found; the ERP is tested with 17." } else { Ok $pgVersionText }

    $pgService = Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue |
        Sort-Object @{ Expression = { $_.Name -like "*-$pgMajor" }; Descending = $true } | Select-Object -First 1
    if (-not $pgService) { throw 'No PostgreSQL Windows service found (the PostgreSQL installer creates one).' }
    if ($pgService.Status -ne 'Running') { Start-Service -Name $pgService.Name; $pgService.Refresh() }
    Ok "PostgreSQL service $($pgService.Name): $($pgService.Status)"

    $installDrive = Get-PSDrive -Name ($paths.Root.Substring(0, 1)) -PSProvider FileSystem
    $freeGb = [math]::Round($installDrive.Free / 1GB, 1)
    if ($freeGb -lt 5) { throw "Only $freeGb GB free on drive $($installDrive.Name):; at least 5 GB needed." }
    if ($freeGb -lt 20) { Warn "$freeGb GB free on drive $($installDrive.Name): (20 GB or more recommended)." } else { Ok "$freeGb GB free on drive $($installDrive.Name):" }

    if ($BackupFolder.Substring(0, 1) -ieq $paths.Root.Substring(0, 1)) {
        Warn "The backup folder is on the same disk as the ERP. A second disk (or the USB copy, -CopyFolder) is strongly recommended."
    }

    # On a re-run, stop the running ERP first (it holds the port and the build folders).
    $apiTask = Get-ScheduledTask -TaskName $ItpApiTaskName -ErrorAction SilentlyContinue
    if ($apiTask -and (Test-Path -LiteralPath $paths.Control)) {
        Write-Host '  The ERP is installed already: stopping it for the update of the installation.'
        Stop-ItpApi $paths
    }
    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener) {
        $owner = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
        $ownerName = 'unknown'
        if ($owner) { $ownerName = $owner.ProcessName }
        throw "Port $Port is already used by '$ownerName'. Choose another port with -Port."
    }
    Ok "Port $Port is free"

    # ------------------------------------------------------------------------------
    Step 2 'Folders and permissions'
    # The ERP folder is created here, by this script. An existing folder is used only when it is
    # this installer's own (marker file), is a real folder and belongs to Administrators or SYSTEM:
    # a folder prepared by someone else could keep rights for its earlier owner.
    $trustedOwners = @($ItpSidAdministrators, $ItpSidSystem)
    if (Test-Path -LiteralPath $paths.Root) {
        if (-not (Test-Path -LiteralPath $paths.Marker -PathType Leaf)) {
            throw "$($paths.Root) already exists and was not created by this installer. Move it away (or choose another -InstallRoot) and run again."
        }
        foreach ($dir in @($paths.Root, $paths.App, $paths.Config, $paths.Logs, $paths.ApiLogs, $paths.Run, $paths.Control,
                $paths.Data, $paths.BillFiles, $paths.BillFilesProbe)) {
            if (Test-ItpReparsePoint $dir) { throw "$dir is a link, not a real folder. Nothing was changed. Ask the Master." }
        }
        $rootOwner = Get-ItpOwnerSid $paths.Root
        if ($trustedOwners -notcontains $rootOwner) {
            throw "$($paths.Root) belongs to another account ($rootOwner), not to Administrators. Nothing was changed. Ask the Master."
        }
    } else {
        [void](New-Item -ItemType Directory -Path $paths.Root)
        Set-ItpOwnerRecursive $paths.Root
        Set-ItpAcl -Path $paths.Root -ReadSids @($ItpSidLocalService) -Directory
        Write-ItpTextFile $paths.Marker "ITP ERP local server (ADR-0022). Created by install.ps1.`r`n"
    }
    # Root (and app): read for LOCAL SERVICE; nobody else but SYSTEM and Administrators.
    Set-ItpAcl -Path $paths.Root -ReadSids @($ItpSidLocalService) -Directory
    foreach ($dir in @($paths.Config, $paths.Logs, $paths.ApiLogs, $paths.Run, $paths.Control)) {
        if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir) }
    }
    # config: settings and erp.env readable by the API account (pgpass.conf has its own, tighter permissions).
    Set-ItpAcl -Path $paths.Config -ReadSids @($ItpSidLocalService) -Directory
    # logs: install / update / backup records and last-backup.json; administrators only.
    Set-ItpAcl -Path $paths.Logs -Directory
    # logs\api and run: the only places the API account may write (its own logs and api.pid).
    Set-ItpAcl -Path $paths.ApiLogs -ModifySids @($ItpSidLocalService) -Directory
    Set-ItpAcl -Path $paths.Run -ModifySids @($ItpSidLocalService) -Directory
    # control: stop.flag. The API account can read it, never create or remove it.
    Set-ItpAcl -Path $paths.Control -ReadSids @($ItpSidLocalService) -Directory
    # <InstallRoot>-Data\bill-files, by default C:\ITP-ERP-Data\bill-files (Mahir 4.2,
    # docs/engineering/mahir-4.2-purchase-bill-contract.md 5.5; restored from PUR-1 7.7 point 1): bill files. The API
    # account may read and create files there, never delete, rename away or re-permission them. Re-running
    # the installer keeps the folder and its files (the rights are applied again). _probe is the health
    # check's own subfolder (7.4): LOCAL SERVICE may create and remove its probe file there, nothing else.
    foreach ($dir in @($paths.Data, $paths.BillFiles, $paths.BillFilesProbe)) {
        if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir) }
        if (Test-ItpReparsePoint $dir) { throw "$dir is a link, not a real folder. Ask the Master." }
    }
    Set-ItpAcl -Path $paths.Data -ReadSids @($ItpSidLocalService) -Directory
    Set-ItpBillFilesAcl $paths.BillFiles
    Set-ItpProbeFolderAcl $paths.BillFilesProbe
    Set-ItpOwnerRecursive $paths.Data
    Set-ItpOwnerRecursive $paths.Root
    Ok "$($paths.Root) (config, logs, run, control) and $($paths.BillFiles), owner Administrators"
    # Security MINOR-2: no junction or symbolic link may sit inside the bill file folder (the copies skip them
    # with robocopy /XJ; their presence means someone planted one). Reported, not removed.
    $fileLinks = @(Find-ItpReparsePoints $paths.BillFiles)
    if ($fileLinks.Count -gt 0) {
        Warn "$($fileLinks.Count) link(s) (junction / symbolic link) inside $($paths.BillFiles); they are never copied. Ask the Master:"
        foreach ($link in $fileLinks) { Warn "  $link" }
    } else {
        Ok "no link inside $($paths.BillFiles)"
    }
    $transcriptPath = Join-Path $paths.Logs ('install-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Start-Transcript -LiteralPath $transcriptPath | Out-Null
    $transcript = $true

    $backupDrive = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($BackupFolder))
    if (-not (Test-Path -LiteralPath $backupDrive)) { throw "Drive $backupDrive for the backup folder does not exist. Give -BackupFolder on an existing disk." }
    if (-not (Test-Path -LiteralPath $BackupFolder)) {
        [void](New-Item -ItemType Directory -Path $BackupFolder)
        Set-ItpAcl -Path $BackupFolder -Directory
        Ok "Backup folder $BackupFolder created (SYSTEM and Administrators only)"
    } else {
        Ok "Backup folder $BackupFolder exists (permissions not changed)"
    }

    # ------------------------------------------------------------------------------
    Step 3 'Program code'
    if (-not (Test-Path -LiteralPath (Join-Path $paths.App '.git'))) {
        if (Test-Path -LiteralPath $paths.App) { throw "$($paths.App) exists but is not a Git copy of the ERP. Move it away and run again." }
        if (-not $Bundle) { throw "No program in $($paths.App). Give the bundle: -Bundle E:\itp-erp.bundle -ExpectedCommit <id from the Master>" }
        if (-not (Test-Path -LiteralPath $Bundle -PathType Leaf)) { throw "Bundle not found: $Bundle" }
        if (-not $ExpectedCommit) { throw '-ExpectedCommit is required with -Bundle: the full commit id the Master sent you separately from the bundle file.' }
        $Bundle = (Resolve-Path -LiteralPath $Bundle).ProviderPath
        Assert-ItpBundleCommit $gitCmd.Source $Bundle $Branch $ExpectedCommit
        # 'git bundle verify' needs a repository to run in (outside one it fails with
        # "need a repository to verify a bundle"), so verify inside a fresh empty one.
        $verifyRepo = Join-Path ([System.IO.Path]::GetTempPath()) ('itp-bundle-verify-' + [guid]::NewGuid().ToString('N'))
        try {
            Invoke-ItpNativeChecked -FilePath $gitCmd.Source -ArgumentList @('init', '-q', $verifyRepo) -What 'git init (bundle check)'
            Invoke-ItpNativeChecked -FilePath $gitCmd.Source -ArgumentList @('-C', $verifyRepo, 'bundle', 'verify', $Bundle) -What 'git bundle verify'
        } finally {
            if (Test-Path -LiteralPath $verifyRepo) { Remove-Item -LiteralPath $verifyRepo -Recurse -Force -ErrorAction SilentlyContinue }
        }
        Invoke-ItpNativeChecked -FilePath $gitCmd.Source -ArgumentList @('clone', '--branch', $Branch, $Bundle, $paths.App) -What 'git clone'
    }
    if (Test-ItpReparsePoint $paths.App) { throw "$($paths.App) is a link, not a real folder. Ask the Master." }
    # The program folder: owner Administrators, and only the permissions the root passes on.
    Set-ItpOwnerRecursive $paths.App
    Reset-ItpInheritedAcl $paths.App
    if ($ExpectedCommit) {
        Assert-ItpCommitHash $ExpectedCommit
        $safeDir = 'safe.directory=' + ($paths.App -replace '\\', '/')
        $installedCommit = (& $gitCmd.Source -c $safeDir -C $paths.App rev-parse HEAD).Trim()
        if ($installedCommit -cne $ExpectedCommit) {
            throw "The program in $($paths.App) is version $installedCommit, not the expected $ExpectedCommit. Ask the Master."
        }
        Ok "Program version $ExpectedCommit"
    }

    # ------------------------------------------------------------------------------
    Step 4 'Settings and secrets'
    $settings = [pscustomobject]@{
        Port          = $Port
        Database      = $Database
        PgHost        = 'localhost'
        PgPort        = $PgPort
        PgBin         = $PgBin
        PgService     = $pgService.Name
        OwnerRole     = $ownerRole
        RuntimeRole   = $runtimeRole
        NodeExe       = $nodeCmd.Source
        GitExe        = $gitCmd.Source
        BackupFolder  = $BackupFolder
        CopyFolder    = $CopyFolder
        RetentionDays = $RetentionDays
        BackupTime    = $BackupTime
        Branch        = $Branch
    }
    if (Test-Path -LiteralPath $paths.Settings) {
        $previous = Get-Content -LiteralPath $paths.Settings -Raw | ConvertFrom-Json
        if ($previous.Database -cne $Database) { throw "This installation uses database '$($previous.Database)'; -Database cannot be changed by a re-run." }
    }
    Write-ItpTextFile $paths.Settings ($settings | ConvertTo-Json)
    Ok "settings.json (no secrets)"

    $newSecrets = $false
    $haveEnv = Test-Path -LiteralPath $paths.EnvFile
    $havePgPass = Test-Path -LiteralPath $paths.PgPass
    if ($haveEnv -ne $havePgPass) {
        throw "Only one of erp.env and pgpass.conf exists in $($paths.Config). Do not delete these files; ask the Master."
    }
    if (-not $haveEnv) {
        $newSecrets = $true
        $ownerPassword = New-ItpSecret 32
        $runtimePassword = New-ItpSecret 32
        $jwtSecret = New-ItpSecret 48
        $pgpassText = ("localhost:{0}:*:{1}:{2}`r`n127.0.0.1:{0}:*:{1}:{2}`r`n" -f $PgPort, $ownerRole, $ownerPassword)
        Write-ItpProtectedFile -Path $paths.PgPass -Text $pgpassText
        $envText = @(
            '# ITP ERP API settings (ADR-0022 local server). Contains secrets: never copy, send or share this file.'
            "DATABASE_URL=postgres://${runtimeRole}:$runtimePassword@localhost:$PgPort/$Database"
            "AUTH_JWT_SECRET=$jwtSecret"
            '# Plain HTTP on the restaurant LAN (ADR-0014): true only once the ERP is served over HTTPS.'
            'AUTH_COOKIE_SECURE=false'
            'NODE_ID=main'
            'NOTIFICATION_WORKER=on'
            '# Phone push (P1b) is OFF while these are empty. Browsers allow push only over HTTPS, so leave them'
            '# empty on the plain-HTTP restaurant network. With HTTPS: the Master generates the pair once'
            '# (npm run push:keys in the backend) and fills all three. Never share the private key.'
            'VAPID_PUBLIC_KEY='
            'VAPID_PRIVATE_KEY='
            'VAPID_SUBJECT='
            ''
        ) -join "`r`n"
        Write-ItpProtectedFile -Path $paths.EnvFile -Text $envText -ReadSids @($ItpSidLocalService)
        $jwtSecret = $null
        $pgpassText = $null
        $envText = $null
        Ok 'New secrets generated into erp.env and pgpass.conf (not shown)'
    } else {
        Ok 'Existing erp.env and pgpass.conf kept'
    }
    # The permissions of the two secret files are set again on every run.
    Set-ItpAcl -Path $paths.PgPass
    Set-ItpAcl -Path $paths.EnvFile -ReadSids @($ItpSidLocalService)
    # Non-secret lines are refreshed on every run.
    Set-EnvLine $paths.EnvFile 'HOST' '0.0.0.0'
    Set-EnvLine $paths.EnvFile 'PORT' ([string]$Port)
    Set-EnvLine $paths.EnvFile 'FRONTEND_DIST' (Join-Path $paths.App 'frontend\dist')
    Set-EnvLine $paths.EnvFile 'STOP_FILE' $paths.StopFlag
    # The password-free test login is never part of the restaurant server (laptop test copy only).
    if (Test-ItpQuickLoginLine $paths.EnvFile) {
        throw "SAFETY STOP: erp.env contains TEST_QUICK_LOGIN or TEST_OWNER_LOGIN (password-free test login, laptop test copy only). Remove that line from $($paths.EnvFile), then run install.ps1 again."
    }
    # Mahir 4.2 (5.5): the bill file folder.
    Set-EnvLine $paths.EnvFile 'BILL_FILES_DIR' $paths.BillFiles

    # ------------------------------------------------------------------------------
    Step 5 'Database'
    $ownerWorks = $false
    if (-not $newSecrets) {
        try {
            [void](Invoke-ItpOwnerSql $settings $paths 'SELECT 1;' 'postgres')
            $ownerWorks = $true
        } catch {
            $ownerWorks = $false
        }
    }
    $databaseExists = $false
    if ($ownerWorks) {
        $exists = Invoke-ItpOwnerSql $settings $paths ("SELECT count(*) FROM pg_database WHERE datname = '$Database';") 'postgres'
        $databaseExists = ((@($exists) -join '').Trim() -eq '1')
    }
    if (-not ($ownerWorks -and $databaseExists)) {
        # The passwords to give the logins are the ones in the config files (new or from an earlier, unfinished run).
        $ownerPassword = $null
        $runtimePassword = $null
        $pgpassLine = @([System.IO.File]::ReadAllLines($paths.PgPass))[0]
        if ($pgpassLine -match ':([0-9a-f]{64})$') { $ownerPassword = $Matches[1] }
        foreach ($line in [System.IO.File]::ReadAllLines($paths.EnvFile)) {
            if ($line -match '^DATABASE_URL=postgres://[a-z_0-9]+:([0-9a-f]{64})@') { $runtimePassword = $Matches[1] }
        }
        $pgpassLine = $null
        if (-not $ownerPassword -or -not $runtimePassword) {
            throw "erp.env or pgpass.conf in $($paths.Config) was changed by hand. Ask the Master (do not delete these files)."
        }
        $superPassword = Read-PostgresPassword
        try {
            $roleSql = @'
\set VERBOSITY terse
SET log_min_messages = panic;
SET log_min_error_statement = panic;
SET log_statement = 'none';
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{{OWNER}}') THEN
    ALTER ROLE {{OWNER}} WITH LOGIN NOSUPERUSER CREATEDB NOCREATEROLE NOREPLICATION PASSWORD '{{OWNER_PW}}';
  ELSE
    CREATE ROLE {{OWNER}} WITH LOGIN NOSUPERUSER CREATEDB NOCREATEROLE NOREPLICATION PASSWORD '{{OWNER_PW}}';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{{RUNTIME}}') THEN
    ALTER ROLE {{RUNTIME}} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD '{{RUNTIME_PW}}';
  ELSE
    CREATE ROLE {{RUNTIME}} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD '{{RUNTIME_PW}}';
  END IF;
END
$do$;
SELECT format('CREATE DATABASE %I OWNER %I ENCODING %L TEMPLATE template0', '{{DB}}', '{{OWNER}}', 'UTF8')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '{{DB}}') \gexec
SELECT pg_catalog.pg_get_userbyid(datdba) FROM pg_database WHERE datname = '{{DB}}';
'@
            $roleSql = $roleSql.Replace('{{OWNER_PW}}', $ownerPassword).Replace('{{RUNTIME_PW}}', $runtimePassword)
            $roleSql = $roleSql.Replace('{{OWNER}}', $ownerRole).Replace('{{RUNTIME}}', $runtimeRole).Replace('{{DB}}', $Database)
            $dbOwner = (@(Invoke-SuperSql $settings $superPassword $roleSql) | Where-Object { "$_".Trim() -ne '' } | Select-Object -Last 1)
            $roleSql = $null
            if ("$dbOwner".Trim() -cne $ownerRole) {
                throw "Database '$Database' already exists and belongs to '$dbOwner', not '$ownerRole'. Nothing in it was changed. Ask the Master."
            }
            Ok "Logins $ownerRole (migrations, backups) and $runtimeRole (API) and database $Database"

            # PostgreSQL only for programs on this PC: the ERP reaches the LAN through the API, never the database.
            $listen = (@(Invoke-SuperSql $settings $superPassword 'SHOW listen_addresses;') -join '').Trim()
            if ($listen -ne 'localhost') {
                [void](Invoke-SuperSql $settings $superPassword "ALTER SYSTEM SET listen_addresses = 'localhost';")
                Write-Host "  PostgreSQL listened on '$listen'; now 'localhost' only. Restarting the PostgreSQL service."
                Restart-Service -Name $settings.PgService
                $readyTool = Join-Path $settings.PgBin 'pg_isready.exe'
                for ($wait = 0; $wait -lt 30; $wait++) {
                    if ((Invoke-ItpNative -FilePath $readyTool -ArgumentList @('-q', '-h', 'localhost', '-p', [string]$PgPort)) -eq 0) { break }
                    Start-Sleep -Seconds 1
                }
            }
            Ok 'PostgreSQL listens on this PC only'
        } finally {
            $superPassword = $null
        }
    } else {
        Ok "Database $Database and login $ownerRole work"
        $listen = (@(Invoke-ItpOwnerSql $settings $paths 'SHOW listen_addresses;' 'postgres') -join '').Trim()
        if ($listen -ne 'localhost') { Warn "PostgreSQL listens on '$listen' (expected 'localhost'). Ask the Master." }
    }
    $ownerPassword = $null
    $runtimePassword = $null
    [void](Invoke-ItpOwnerSql $settings $paths ("GRANT CONNECT ON DATABASE {0} TO {1};" -f $Database, $runtimeRole))

    Set-Service -Name $settings.PgService -StartupType Automatic
    # Restart the database service by itself if it ever stops unexpectedly.
    Invoke-ItpNative -FilePath 'sc.exe' -ArgumentList @('failure', $settings.PgService, 'reset=', '86400', 'actions=', 'restart/60000/restart/60000/restart/60000') | Out-Null
    Ok "PostgreSQL service starts automatically and restarts after a failure"

    # ------------------------------------------------------------------------------
    Step 6 'Installing packages and building (a few minutes; needs the internet for the first install)'
    Invoke-ItpBuild $settings $paths $true $true
    Ok 'Backend and frontend built'

    # ------------------------------------------------------------------------------
    Step 7 'Database migrations and runtime grants'
    Invoke-ItpMigrate $settings $paths
    Invoke-ItpRuntimeGrants $settings $paths
    Ok 'Database is up to date'

    # ------------------------------------------------------------------------------
    Step 8 'First Owner'
    $ownerSql = "SELECT count(*) FROM app_user WHERE role = 'OWNER' AND active;"
    $owners = [int]((@(Invoke-ItpOwnerSql $settings $paths $ownerSql) -join '').Trim())
    $tries = 0
    while ($owners -eq 0 -and $tries -lt 3) {
        $tries++
        Write-Host '  No Owner yet. Create the first Owner now (the password is typed hidden).'
        Set-ItpOwnerPgEnv $settings $paths
        $env:DATABASE_URL = Get-ItpOwnerDatabaseUrl $settings
        Push-Location -LiteralPath (Join-Path $paths.App 'backend')
        try {
            # Called directly (not through a pipe): it needs this console for the hidden password.
            & (Get-ItpNpmCmd $settings) run user:create-owner
        } finally {
            Pop-Location
            Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
        }
        $owners = [int]((@(Invoke-ItpOwnerSql $settings $paths $ownerSql) -join '').Trim())
    }
    if ($owners -eq 0) { throw 'No Owner was created. Run install.ps1 again to try once more.' }
    Ok "$owners active Owner(s)"

    # ------------------------------------------------------------------------------
    Step 9 'Windows Firewall'
    Get-NetFirewallRule -Group $ItpFirewallGroup -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -DisplayName "ITP ERP web (TCP $Port, restaurant network)" -Group $ItpFirewallGroup `
        -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Private `
        -RemoteAddress LocalSubnet -Program $settings.NodeExe | Out-Null
    Ok "Port $Port open for the Private network profile and the local subnet only"
    # The rule is for the Private profile only. On a Public or Domain network Windows does not apply it.
    $networkWarning = ''
    $profiles = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue)
    $privateCount = @($profiles | Where-Object { "$($_.NetworkCategory)" -eq 'Private' }).Count
    foreach ($p in $profiles) {
        if ("$($p.NetworkCategory)" -ne 'Private') {
            Warn ("Network '{0}' is '{1}': the firewall rule does NOT apply there, no rule was created for it." -f $p.Name, $p.NetworkCategory)
        }
    }
    if ($privateCount -eq 0) {
        $networkWarning = "No network of this PC is 'Private', so staff PCs and phones CANNOT reach the ERP yet. Set the restaurant network to Private (Settings > Network & Internet > the network > Properties > Private); nothing else is needed. On a company (Domain) network ask the Master."
        Warn $networkWarning
    }

    # ------------------------------------------------------------------------------
    Step 10 'Start at boot, nightly backup, power settings'
    $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $runApi = Join-Path $paths.App 'deploy\local-server\run-api.ps1'
    $apiAction = New-ScheduledTaskAction -Execute $psExe -WorkingDirectory (Join-Path $paths.App 'backend') `
        -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -InstallRoot "{1}"' -f $runApi, $paths.Root)
    $apiPrincipal = New-ScheduledTaskPrincipal -UserId (Get-ItpAccountName $ItpSidLocalService) -LogonType ServiceAccount -RunLevel Limited
    $apiSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $ItpApiTaskName -Description 'ITP ERP: runs the API and web app (ADR-0022). Managed by deploy\local-server.' `
        -Action $apiAction -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $apiPrincipal -Settings $apiSettings -Force | Out-Null
    Ok "Task '$ItpApiTaskName': at startup, as LOCAL SERVICE, restarts the API whenever it stops"

    $backupScript = Join-Path $paths.App 'deploy\local-server\backup-nightly.ps1'
    $backupAction = New-ScheduledTaskAction -Execute $psExe `
        -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -InstallRoot "{1}"' -f $backupScript, $paths.Root)
    $backupPrincipal = New-ScheduledTaskPrincipal -UserId (Get-ItpAccountName $ItpSidSystem) -LogonType ServiceAccount -RunLevel Highest
    $backupSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $ItpBackupTaskName -Description 'ITP ERP: nightly database backup (ADR-0017 D-03, ADR-0022).' `
        -Action $backupAction -Trigger (New-ScheduledTaskTrigger -Daily -At $BackupTime) -Principal $backupPrincipal -Settings $backupSettings -Force | Out-Null
    Ok "Task '$ItpBackupTaskName': daily at $BackupTime, keeps $RetentionDays days"

    if (-not $SkipPowerSettings) {
        foreach ($setting in @('standby-timeout-ac', 'hibernate-timeout-ac')) {
            Invoke-ItpNative -FilePath 'powercfg.exe' -ArgumentList @('/change', $setting, '0') | Out-Null
        }
        Ok 'Sleep and hibernate switched off on mains power'
    }

    # ------------------------------------------------------------------------------
    Step 11 'Starting the ERP'
    Start-ItpApi $settings $paths
    $status = Wait-ItpHealth $Port 120
    if ($status -ne 'ok') { throw "The ERP did not become healthy (status: $status). See $($paths.ApiLogs) and run status.ps1." }
    Ok 'ERP is running (health: ok)'

    # The first backup now, by the scheduled task itself (as SYSTEM): proves the nightly task works.
    Start-ScheduledTask -TaskName $ItpBackupTaskName
    Start-Sleep -Seconds 3
    $deadline = (Get-Date).AddMinutes(5)
    while ((Get-Date) -lt $deadline -and (Get-ScheduledTask -TaskName $ItpBackupTaskName).State -eq 'Running') { Start-Sleep -Seconds 3 }
    $backupResult = (Get-ScheduledTaskInfo -TaskName $ItpBackupTaskName).LastTaskResult
    if ($backupResult -eq 0) { Ok "First backup written to $BackupFolder" }
    elseif ($backupResult -eq 2) { Warn "First backup written, but the copy to $CopyFolder failed (is the USB drive connected?)" }
    else { Warn "The first backup did not succeed (result $backupResult). See logs\backup-*.log and run status.ps1." }
    Write-Host ''
    Write-Host 'INSTALL OK' -ForegroundColor Green
    if ($networkWarning) { Write-Host ('IMPORTANT: ' + $networkWarning) -ForegroundColor Yellow }
    Write-Host "On this PC:  http://localhost:$Port/"
    foreach ($ip in Get-ItpLanAddresses) { Write-Host "Staff:       http://${ip}:$Port/   (bookmark this; fix the address in the router, see LOCAL-SERVER.md)" }
    $exitCode = 0
} catch {
    Write-Host ''
    Write-Host ('INSTALL FAILED: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host 'Nothing was deleted. Fix the cause and run install.ps1 again; it continues where it can.'
    $exitCode = 1
} finally {
    if (Test-Path Env:PGPASSWORD) { Remove-Item Env:PGPASSWORD }
    if ($transcript) { Stop-Transcript | Out-Null }
}
exit $exitCode
