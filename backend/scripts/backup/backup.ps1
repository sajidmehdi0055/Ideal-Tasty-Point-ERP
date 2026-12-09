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

  The backup folder must be outside the Git working tree of the project: backups
  contain password hashes and business data.

.PARAMETER BackupFolder
  Required. For example D:\ITP-ERP-Backups. Created if it does not exist.

.PARAMETER Database
  Database name. Default erp_local.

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
    [string]$Mode = 'docker'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# Quotes one argument for a Windows command line (ProcessStartInfo.Arguments).
function ConvertTo-ProcessArgument([string]$Value) {
    if ($Value -ne '' -and $Value -notmatch '[\s"]') { return $Value }
    $escaped = ($Value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

$tmpPath = $null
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
    $dir = $folderAbs
    while ($dir) {
        if (Test-Path -LiteralPath (Join-Path $dir '.git')) {
            throw "backup folder '$folderAbs' is inside the Git working tree '$dir'. Backups contain password hashes and business data; choose a folder outside the project."
        }
        $parent = [System.IO.Path]::GetDirectoryName($dir)
        if (-not $parent -or $parent -eq $dir) { break }
        $dir = $parent
    }
    if (-not (Test-Path -LiteralPath $folderAbs -PathType Container)) {
        try {
            [System.IO.Directory]::CreateDirectory($folderAbs) | Out-Null
        } catch {
            throw "backup folder '$folderAbs' does not exist and cannot be created: $($_.Exception.Message)"
        }
        Write-Host "Created backup folder $folderAbs"
    }

    # --- Dump -------------------------------------------------------------------
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $baseName = "itp-erp-$Database-$stamp.dump"
    $finalPath = Join-Path $folderAbs $baseName
    $tmpPath = Join-Path $folderAbs ".$baseName.partial"
    if (Test-Path -LiteralPath $finalPath) {
        throw "'$finalPath' already exists (another backup in the same second?)"
    }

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
        $out = [System.IO.File]::Open($tmpPath, [System.IO.FileMode]::CreateNew,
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
    $hash = (Get-FileHash -LiteralPath $tmpPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [System.IO.File]::Move($tmpPath, $finalPath)
    $tmpPath = $null
    $shaText = "$hash  $baseName`n"
    [System.IO.File]::WriteAllText("$finalPath.sha256", $shaText, (New-Object System.Text.UTF8Encoding($false)))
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
    Write-Host 'BACKUP OK'
    $exitCode = 0
} catch {
    [Console]::Error.WriteLine('BACKUP FAILED: ' + $_.Exception.Message)
    $exitCode = 1
} finally {
    # Removes only this run's own temporary file.
    if ($tmpPath -and (Test-Path -LiteralPath $tmpPath)) {
        Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
    }
}
exit $exitCode
