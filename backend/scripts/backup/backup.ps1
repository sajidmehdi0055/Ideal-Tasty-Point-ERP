<#
.SYNOPSIS
  Backup of the ERP PostgreSQL database (ADR-0017 D-03). Windows PowerShell 5.1 and PowerShell 7.

.DESCRIPTION
  Writes itp-erp-<Database>-<yyyyMMdd-HHmmss>.dump (pg_dump custom format) and a
  .dump.sha256 file (sha256sum format) into -BackupFolder. The dump is written to a
  temporary name first and renamed only after pg_dump succeeded and the file is not
  empty; on failure the temporary file is removed and the script exits with code 1.

  After a successful backup, backups older than -RetentionDays are removed. Only files
  directly in -BackupFolder whose name is exactly itp-erp-<Database>-<8 digits>-<6 digits>.dump
  (and their .sha256 file) are ever removed. Nothing else is touched.

  The backup folder must be outside the Git working tree of the project (also after
  resolving junctions and symbolic links): backups contain password hashes and business
  data. The .dump and .sha256 files, and the backup folder when this script creates it,
  get owner-only permissions (current user and SYSTEM, nothing inherited), like
  'umask 077' in backup.sh; the folder must be on an NTFS drive.

.PARAMETER BackupFolder
  Required. For example D:\ITP-ERP-Backups. Created if it does not exist.

.PARAMETER Database
  Database name. Default erp_local.

.PARAMETER BillFilesFolder
  Optional (Mahir 4.2, docs/engineering/mahir-4.2-purchase-bill-contract.md 5.5; restored from PUR-1 7.7 point 5): after a successful dump the
  bill file folder is mirrored into <BackupFolder>\bill-files with robocopy /E /XJ /XC /XN /XO /XD _probe:
  a file already in the mirror is never overwritten and nothing is deleted there; junctions and
  symbolic links are never followed or copied (/XJ), and the files copied are counted without
  entering any link.

.PARAMETER RetentionDays
  Keep backups this many days (1-365). Default 14.

.PARAMETER Mode
  docker (default): pg_dump runs inside the Docker Compose service "postgres"
  (docker compose -f <backend>\compose.yaml exec -T postgres pg_dump -U postgres -Fc <Database>).
  local: a local pg_dump; the connection comes from the environment variables PGHOST,
  PGPORT, PGUSER and PGPASSWORD (or a pgpass.conf file). No password is ever put on the
  command line or in this script.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File backup.ps1 -BackupFolder D:\ITP-ERP-Backups
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BackupFolder,

    [string]$Database = 'erp_local',

    [ValidateRange(1, 365)]
    [int]$RetentionDays = 14,

    [ValidateSet('docker', 'local')]
    [string]$Mode = 'docker',

    [string]$BillFilesFolder = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# Quotes one argument for a Windows command line (ProcessStartInfo.Arguments).
function ConvertTo-ProcessArgument([string]$Value) {
    if ($Value -ne '' -and $Value -notmatch '[\s"]') { return $Value }
    $escaped = ($Value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

# Owner-only access, like 'umask 077' in backup.sh: full control for the current
# Windows user and SYSTEM only, inherited permissions removed. Backups hold password
# hashes and business data. Throws if the permissions cannot be set (for example on
# a FAT/exFAT drive, which has no permissions): no backup is better than an open one.
function Set-OwnerOnlyAcl([string]$Path, [switch]$Directory) {
    $userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $systemSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
    if ($Directory) {
        $acl = New-Object System.Security.AccessControl.DirectorySecurity
        $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    } else {
        $acl = New-Object System.Security.AccessControl.FileSecurity
        $inherit = [System.Security.AccessControl.InheritanceFlags]::None
    }
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($userSid, $systemSid)) {
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid,
            [System.Security.AccessControl.FileSystemRights]::FullControl, $inherit,
            [System.Security.AccessControl.PropagationFlags]::None,
            [System.Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
    }
    try {
        Set-Acl -LiteralPath $Path -AclObject $acl
    } catch {
        throw "cannot restrict access to '$Path' to the current user (is the drive NTFS?): $($_.Exception.Message)"
    }
}

# Creates a new, empty file that only the current user (and SYSTEM) can open,
# before any data is written into it. Removes it again if that fails.
function New-OwnerOnlyFile([string]$Path) {
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::CreateNew,
        [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $stream.Dispose()
    try {
        Set-OwnerOnlyAcl $Path
    } catch {
        Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
        throw
    }
}

# Target of a junction or symbolic link, as an ordinary path, or $null.
# PowerShell 7 has LinkTarget; Windows PowerShell 5.1 has Target.
function Get-ReparseTarget($Item) {
    foreach ($name in @('LinkTarget', 'Target')) {
        $prop = $Item.PSObject.Properties[$name]
        $value = $null
        if ($prop) { try { $value = $prop.Value } catch { $value = $null } }
        if ($value) {
            $target = [string](@($value)[0])
            if ($target -match '^(\\\?\?\\|\\\\\?\\)(UNC\\)?(.*)$') {
                if ($Matches[2]) { $target = '\\' + $Matches[3] } else { $target = $Matches[3] }
            }
            if ($target) { return $target }
        }
    }
    return $null
}

# Real files below a folder, counted without ever entering a junction or symbolic link (PUR-1 build
# review Security MINOR-2; the same walk as Get-ItpBillFileCount in deploy/local-server/common.ps1). Kept here on
# purpose: backup.ps1 runs as a standalone script (scheduled task, restore test) and does not load deploy/ files.
function Get-BillFileCount([string]$Root) {
    if (-not (Test-Path -LiteralPath $Root -PathType Container)) { return 0 }
    $count = 0
    $pending = New-Object System.Collections.Stack
    $pending.Push($Root)
    while ($pending.Count -gt 0) {
        $dir = [string]$pending.Pop()
        foreach ($item in @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)) {
            if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { continue }
            if ($item.PSIsContainer) {
                if (-not ($dir -eq $Root -and $item.Name -eq '_probe')) { $pending.Push($item.FullName) }
            } else {
                $count++
            }
        }
    }
    return $count
}

# Real path of $Path: each existing part that is a junction or symbolic link is
# replaced by its target (also links inside the target), so a link cannot hide that
# a folder is inside the project. Parts that do not exist yet are kept as they are.
function Resolve-RealPath([string]$Path) {
    $pending = [System.IO.Path]::GetFullPath($Path)
    for ($hops = 0; $hops -le 32; $hops++) {
        $root = [System.IO.Path]::GetPathRoot($pending)
        $parts = @($pending.Substring($root.Length).Split([char[]]@('\', '/'),
                [System.StringSplitOptions]::RemoveEmptyEntries))
        $current = $root
        $relinked = $false
        for ($i = 0; $i -lt $parts.Count; $i++) {
            $current = [System.IO.Path]::Combine($current, $parts[$i])
            $item = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
            if (-not $item) { break }
            if (-not ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { continue }
            $target = Get-ReparseTarget $item
            if (-not $target) { continue }
            # A relative target is relative to the folder that holds the link.
            $pending = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine(
                    [System.IO.Path]::GetDirectoryName($current), $target))
            $rest = @($parts | Select-Object -Skip ($i + 1))
            if ($rest.Count -gt 0) { $pending = [System.IO.Path]::Combine($pending, ($rest -join '\')) }
            $relinked = $true
            break
        }
        if (-not $relinked) { return $pending }
    }
    throw "'$Path' has too many links (more than 32)"
}

$tmpPath = $null
# Checksum written under a temporary name before anything is published.
$shaTmpPath = $null
# Set only while this run's dump is under its final name but its .sha256 is not yet:
# if publishing the checksum fails, that dump is removed so no dump stays without it.
$publishedPath = $null
$exitCode = 1
try {
    # --- Validate parameters --------------------------------------------------
    if ($Database -cnotmatch '^[a-z_][a-z0-9_]{0,48}$') {
        throw "database name '$Database' is not allowed (lower-case letters, digits, underscore; max 49 characters)"
    }
    if ([string]::IsNullOrWhiteSpace($BackupFolder)) {
        throw '-BackupFolder is required (a folder outside the project, e.g. D:\ITP-ERP-Backups)'
    }

    $backendDir = [System.IO.Path]::GetFullPath((Join-Path (Join-Path $PSScriptRoot '..') '..'))
    $composeFile = Join-Path $backendDir 'compose.yaml'

    # --- Backup folder: never inside a Git working tree -------------------------
    # Absolute path relative to the current PowerShell location; may not exist yet.
    $folderAbs = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackupFolder)
    # Checked as typed and with every junction / symbolic link resolved.
    foreach ($start in @($folderAbs, (Resolve-RealPath $folderAbs))) {
        $dir = $start
        while ($dir) {
            if (Test-Path -LiteralPath (Join-Path $dir '.git')) {
                throw "backup folder '$folderAbs' is inside the Git working tree '$dir'. Backups contain password hashes and business data; choose a folder outside the project."
            }
            $parent = [System.IO.Path]::GetDirectoryName($dir)
            if (-not $parent -or $parent -eq $dir) { break }
            $dir = $parent
        }
    }
    if (-not (Test-Path -LiteralPath $folderAbs -PathType Container)) {
        try {
            [System.IO.Directory]::CreateDirectory($folderAbs) | Out-Null
        } catch {
            throw "backup folder '$folderAbs' does not exist and cannot be created: $($_.Exception.Message)"
        }
        Set-OwnerOnlyAcl $folderAbs -Directory
        Write-Host "Created backup folder $folderAbs (only the current user can open it)"
    }

    # --- Dump -------------------------------------------------------------------
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $baseName = "itp-erp-$Database-$stamp.dump"
    $finalPath = Join-Path $folderAbs $baseName
    $partialPath = Join-Path $folderAbs ".$baseName.partial"
    if (Test-Path -LiteralPath $finalPath) {
        throw "'$finalPath' already exists (another backup in the same second?)"
    }
    # Owner-only before any data goes in; pg_dump and the copy below keep these permissions.
    New-OwnerOnlyFile $partialPath
    $tmpPath = $partialPath

    Write-Host "Backing up database '$Database' ($Mode mode) to $finalPath"
    if ($Mode -eq 'docker') {
        if (-not (Test-Path -LiteralPath $composeFile -PathType Leaf)) { throw "compose file not found: $composeFile" }
        $dockerCmd = Get-Command docker -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $dockerCmd) { throw "'docker' command not found. Is Docker Desktop installed and running?" }

        # Binary-safe streaming: PowerShell 5.1 '>' would corrupt the dump, so the
        # output of docker is copied byte for byte into the file.
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $dockerCmd.Path
        $psi.Arguments = (@('compose', '-f', $composeFile, 'exec', '-T', 'postgres',
                'pg_dump', '-U', 'postgres', '-Fc', $Database) |
            ForEach-Object { ConvertTo-ProcessArgument $_ }) -join ' '
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $false
        # compose.yaml requires POSTGRES_PASSWORD when the file is read, even for 'exec'.
        # 'exec' runs in the already-running container and does not use it, so if it is
        # not set, a non-secret placeholder is given to the docker process only.
        if (-not $env:POSTGRES_PASSWORD) {
            $psi.EnvironmentVariables['POSTGRES_PASSWORD'] = 'not-used-by-compose-exec'
        }
        $out = [System.IO.File]::Open($tmpPath, [System.IO.FileMode]::Truncate,
            [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        try {
            $proc = [System.Diagnostics.Process]::Start($psi)
            $proc.StandardOutput.BaseStream.CopyTo($out)
            $proc.WaitForExit()
            $dumpExit = $proc.ExitCode
        } finally {
            $out.Dispose()
        }
    } else {
        $pgDumpCmd = Get-Command pg_dump -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $pgDumpCmd) { throw "'pg_dump' command not found (install the PostgreSQL client tools and add them to PATH)" }
        # -w: never ask for a password (a scheduled run would hang); use PGPASSWORD or pgpass.conf.
        $ErrorActionPreference = 'Continue'
        & $pgDumpCmd.Path -w -Fc -d $Database -f $tmpPath
        $dumpExit = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
    }
    if ($dumpExit -ne 0) {
        $hint = ''
        if ($Mode -eq 'docker') { $hint = ' Is Docker Desktop running and the database container started (docker compose up -d postgres)?' }
        throw "pg_dump did not succeed (exit code $dumpExit); partial file removed, no backup was written.$hint"
    }
    if (-not (Test-Path -LiteralPath $tmpPath -PathType Leaf) -or (Get-Item -LiteralPath $tmpPath).Length -eq 0) {
        throw 'pg_dump produced an empty file; it was removed, no backup was written'
    }

    # --- Checksum, then publish under the final name ------------------------------
    # The checksum is written under a temporary name first; only then are both renamed.
    # A dump is never left under its final name without its .sha256.
    $hash = (Get-FileHash -LiteralPath $tmpPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $shaText = "$hash  $baseName`n"
    # Owner-only before the text goes in; marked as this run's own only once created.
    New-OwnerOnlyFile "$partialPath.sha256"
    $shaTmpPath = "$partialPath.sha256"
    try {
        [System.IO.File]::WriteAllText($shaTmpPath, $shaText, (New-Object System.Text.UTF8Encoding($false)))
    } catch {
        throw "could not write the checksum file; no backup was written: $($_.Exception.Message)"
    }
    [System.IO.File]::Move($tmpPath, $finalPath)
    $tmpPath = $null
    $publishedPath = $finalPath
    try {
        [System.IO.File]::Move($shaTmpPath, "$finalPath.sha256")
    } catch {
        throw "could not write $finalPath.sha256; the dump was removed, no backup was written: $($_.Exception.Message)"
    }
    $shaTmpPath = $null
    $publishedPath = $null
    Write-Host ("Backup written: {0} ({1} bytes)" -f $finalPath, (Get-Item -LiteralPath $finalPath).Length)
    Write-Host "SHA-256: $hash"

    # --- Retention (only after a successful backup) ------------------------------
    $pattern = '^itp-erp-' + [regex]::Escape($Database) + '-[0-9]{8}-[0-9]{6}\.dump$'
    $limit = (Get-Date).AddDays(-$RetentionDays)
    $removed = 0
    $candidates = @(Get-ChildItem -LiteralPath $folderAbs -File |
        Where-Object {
            $_.Name -cmatch $pattern -and
            $_.LastWriteTime -lt $limit -and
            $_.FullName -ne $finalPath -and
            -not ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
        })
    foreach ($f in $candidates) {
        Remove-Item -LiteralPath $f.FullName -Force
        Write-Host "Retention: removed $($f.FullName)"
        $sha = $f.FullName + '.sha256'
        if (Test-Path -LiteralPath $sha -PathType Leaf) {
            Remove-Item -LiteralPath $sha -Force
            Write-Host "Retention: removed $sha"
        }
        $removed++
    }
    Write-Host "Retention: $removed old backup(s) removed (keep $RetentionDays days)."
    # --- Bill files (Mahir 4.2 5.5, as PUR-1 7.7 point 5): dump first, then bill files ----------------------
    if ($BillFilesFolder) {
        if (-not (Test-Path -LiteralPath $BillFilesFolder -PathType Container)) { throw "bill file folder '$BillFilesFolder' does not exist (the database backup above was written)" }
        $fileTarget = Join-Path $folderAbs 'bill-files'
        if (-not (Test-Path -LiteralPath $fileTarget)) { [void](New-Item -ItemType Directory -Path $fileTarget) }
        $filesBefore = Get-BillFileCount $fileTarget
        $ErrorActionPreference = 'Continue'
        & robocopy.exe $BillFilesFolder $fileTarget /E /XJ /XC /XN /XO /XD _probe /R:1 /W:1 /NP /NFL /NDL | Out-Host
        $fileCode = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        if ($fileCode -ge 8) { throw "copying the bill files failed (robocopy exit code $fileCode; the database backup above was written)" }
        $filesCopied = (Get-BillFileCount $fileTarget) - $filesBefore
        Write-Host "Bill files: mirrored into $fileTarget, $filesCopied new (existing files never overwritten, links skipped)"
    }
    Write-Host 'BACKUP OK'
    $exitCode = 0
} catch {
    [Console]::Error.WriteLine('BACKUP FAILED: ' + $_.Exception.Message)
    $exitCode = 1
} finally {
    # Removes only this run's own files: the temporary dump and checksum, and a dump
    # this run published whose checksum could not be published.
    foreach ($own in @($tmpPath, $shaTmpPath, $publishedPath)) {
        if ($own -and (Test-Path -LiteralPath $own -PathType Leaf)) {
            Remove-Item -LiteralPath $own -Force -ErrorAction SilentlyContinue
        }
    }
}
exit $exitCode
