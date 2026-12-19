<#
.SYNOPSIS
  Restore test of an ERP backup (ADR-0017 D-03). Windows PowerShell 5.1 and PowerShell 7.

.DESCRIPTION
  1. Verifies the SHA-256 of the dump against its .sha256 file.
  2. Creates the NEW database <Database>_restore_check (refuses if it already exists).
  3. pg_restore --no-owner of the dump into it.
  4. Compares the row count of every table in schema public with the source database,
     prints a table and PASS or FAIL.
  5. With -BillFilesFolder (Mahir 4.2, docs/engineering/mahir-4.2-purchase-bill-contract.md 5.5; restored from PUR-1 7.7 point 3): reads
     storage_path, size_bytes and sha256 of every purchase_bill_file row of the restored database and
     checks that each file exists in the bill file folder with that size and SHA-256 (every file, every
     run); prints "Bill files: n present, m missing, k changed"; missing or changed files FAIL.
  6. Drops <Database>_restore_check (always, also on failure).
  The source database is only read (row counts). Nothing is restored over it.
  Run it soon after the backup: rows added to the source since the backup show up as
  differences. Exit code 0 = PASS, 1 = FAIL.

.PARAMETER BillFilesFolder
  Optional: the bill file mirror (<BackupFolder>\bill-files) to check against the restored rows.

  TRUST BOUNDARY: restore only backups from the owner's own protected backup folder
  (or the owner's own off-site copy). pg_restore runs as the database superuser, so a
  changed dump can do anything in the database server. The .sha256 file only detects
  accidental damage; whoever can change the dump can also change its .sha256 file.
  This script writes no files; it only reads the dump.

.PARAMETER DumpFile
  The .dump file to check. Its .sha256 file must be next to it.

.PARAMETER Database
  Source database to compare with. Default: read from the file name
  itp-erp-<Database>-<yyyyMMdd-HHmmss>.dump.

.PARAMETER Mode
  docker (default): psql / pg_restore run inside the Docker Compose service "postgres".
  local: local psql / pg_restore; connection from PGHOST, PGPORT, PGUSER, PGPASSWORD
  (or pgpass.conf).

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File restore-test.ps1 -DumpFile D:\ITP-ERP-Backups\itp-erp-erp_local-20261209-233000.dump
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$DumpFile,

    [string]$Database = '',

    [ValidateSet('docker', 'local')]
    [string]$Mode = 'docker',

    [string]$BillFilesFolder = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$script:DockerExe = $null
$script:ComposeFile = $null
$script:PsqlExe = $null
$script:PgRestoreExe = $null

# Quotes one argument for a Windows command line (ProcessStartInfo.Arguments).
function ConvertTo-ProcessArgument([string]$Value) {
    if ($Value -ne '' -and $Value -notmatch '[\s"]') { return $Value }
    $escaped = ($Value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

# Runs one SQL statement (no double quotes in it) and returns the output lines.
function Invoke-Psql([string]$Db, [string]$Sql) {
    $psqlArgs = @('-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', $Db, '-c', $Sql)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($Mode -eq 'docker') {
            $output = & $script:DockerExe compose -f $script:ComposeFile exec -T postgres psql -U postgres @psqlArgs
        } else {
            $output = & $script:PsqlExe -w @psqlArgs
        }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    if ($code -ne 0) { throw "psql failed (exit code $code) on database '$Db'" }
    return @($output | Where-Object { $_ -ne $null -and "$_" -ne '' } | ForEach-Object { "$_" })
}

function Test-DatabaseExists([string]$Name) {
    $rows = @(Invoke-Psql 'postgres' "SELECT 1 FROM pg_database WHERE datname = '$Name'")
    return ($rows.Count -gt 0 -and $rows[0] -eq '1')
}

# Exact row count of every ordinary / partitioned table in schema public, as "table|count".
$CountSql = "SELECT c.relname || '|' || (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', c.relname), false, true, '')))[1]::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname"

function Get-RowCounts([string]$Db) {
    $result = New-Object 'System.Collections.Generic.Dictionary[string,string]'
    foreach ($line in @(Invoke-Psql $Db $CountSql)) {
        $parts = $line.Split('|')
        if ($parts.Count -eq 2) { $result[$parts[0]] = $parts[1] }
    }
    return , $result
}

$exitCode = 1
$checkDb = $null
$checkDbCreated = $false
$placeholderSet = $false
try {
    # --- Parameters ------------------------------------------------------------
    $fileAbs = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DumpFile)
    if (-not (Test-Path -LiteralPath $fileAbs -PathType Leaf)) { throw "dump file not found: $fileAbs" }
    $name = [System.IO.Path]::GetFileName($fileAbs)
    if (-not $Database) {
        if ($name -cmatch '^itp-erp-([a-z_][a-z0-9_]*)-[0-9]{8}-[0-9]{6}\.dump$') {
            $Database = $Matches[1]
        } else {
            throw "cannot read the database name from '$name'; pass -Database"
        }
    }
    if ($Database -cnotmatch '^[a-z_][a-z0-9_]{0,48}$') {
        throw "database name '$Database' is not allowed (lower-case letters, digits, underscore; max 49 characters)"
    }
    $checkDb = "${Database}_restore_check"

    if ($Mode -eq 'docker') {
        $backendDir = [System.IO.Path]::GetFullPath((Join-Path (Join-Path $PSScriptRoot '..') '..'))
        $script:ComposeFile = Join-Path $backendDir 'compose.yaml'
        if (-not (Test-Path -LiteralPath $script:ComposeFile -PathType Leaf)) { throw "compose file not found: $($script:ComposeFile)" }
        $cmd = Get-Command docker -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $cmd) { throw "'docker' command not found. Is Docker Desktop installed and running?" }
        $script:DockerExe = $cmd.Path
        # compose.yaml requires POSTGRES_PASSWORD when the file is read, even for 'exec',
        # which does not use it. A non-secret placeholder is set for this script only and
        # removed again at the end.
        if (-not $env:POSTGRES_PASSWORD) {
            $env:POSTGRES_PASSWORD = 'not-used-by-compose-exec'
            $placeholderSet = $true
        }
    } else {
        $cmd = Get-Command psql -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $cmd) { throw "'psql' command not found (install the PostgreSQL client tools and add them to PATH)" }
        $script:PsqlExe = $cmd.Path
        $cmd = Get-Command pg_restore -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $cmd) { throw "'pg_restore' command not found (install the PostgreSQL client tools and add them to PATH)" }
        $script:PgRestoreExe = $cmd.Path
    }

    # --- 1. Checksum -----------------------------------------------------------
    $shaFile = "$fileAbs.sha256"
    if (-not (Test-Path -LiteralPath $shaFile -PathType Leaf)) { throw "checksum file not found: $shaFile" }
    $firstLine = "$(Get-Content -LiteralPath $shaFile -TotalCount 1)"
    $expected = ($firstLine.Trim() -split '\s+')[0].ToLowerInvariant()
    if ($expected -cnotmatch '^[0-9a-f]{64}$') { throw "checksum file $shaFile is not valid" }
    $actual = (Get-FileHash -LiteralPath $fileAbs -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expected -ne $actual) {
        throw "SHA-256 mismatch: the file is damaged or changed (expected $expected, got $actual)"
    }
    Write-Host "SHA-256 OK: $actual"

    # --- 2. Source must exist; check database must NOT exist ---------------------
    if (-not (Test-DatabaseExists $Database)) { throw "source database '$Database' does not exist" }
    if (Test-DatabaseExists $checkDb) {
        throw "database '$checkDb' already exists. It is not touched; check it and drop it by hand if it is a leftover."
    }

    # --- 3. Create and restore -------------------------------------------------
    Write-Host "Creating check database $checkDb"
    Invoke-Psql 'postgres' "CREATE DATABASE $checkDb" | Out-Null
    $checkDbCreated = $true

    Write-Host "Restoring $name into $checkDb (pg_restore --no-owner)"
    $restoreExit = 1
    if ($Mode -eq 'docker') {
        # Binary-safe: the dump is copied byte for byte into pg_restore's standard input.
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $script:DockerExe
        $psi.Arguments = (@('compose', '-f', $script:ComposeFile, 'exec', '-T', 'postgres',
                'pg_restore', '-U', 'postgres', '--no-owner', '-d', $checkDb) |
            ForEach-Object { ConvertTo-ProcessArgument $_ }) -join ' '
        $psi.UseShellExecute = $false
        $psi.RedirectStandardInput = $true
        $proc = [System.Diagnostics.Process]::Start($psi)
        $in = [System.IO.File]::OpenRead($fileAbs)
        try {
            $in.CopyTo($proc.StandardInput.BaseStream)
        } catch {
            [Console]::Error.WriteLine('Could not send the whole dump to pg_restore: ' + $_.Exception.Message)
        } finally {
            $in.Dispose()
            try { $proc.StandardInput.Close() } catch { }
        }
        $proc.WaitForExit()
        $restoreExit = $proc.ExitCode
    } else {
        $ErrorActionPreference = 'Continue'
        & $script:PgRestoreExe -w --no-owner -d $checkDb $fileAbs
        $restoreExit = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
    }

    # --- 4. Compare row counts ---------------------------------------------------
    $src = Get-RowCounts $Database
    $dst = Get-RowCounts $checkDb
    $tables = @(@($src.Keys) + @($dst.Keys) | Sort-Object -Unique -CaseSensitive)
    $diffs = 0
    Write-Host ('{0,-40} {1,12} {2,12}  {3}' -f 'TABLE', 'SOURCE', 'RESTORED', 'RESULT')
    foreach ($t in $tables) {
        $s = 'missing'; if ($src.ContainsKey($t)) { $s = $src[$t] }
        $d = 'missing'; if ($dst.ContainsKey($t)) { $d = $dst[$t] }
        $r = 'ok'
        if ($s -ne $d) { $r = 'DIFFERENT'; $diffs++ }
        Write-Host ('{0,-40} {1,12} {2,12}  {3}' -f $t, $s, $d, $r)
    }
    Write-Host "Tables: $($tables.Count), different: $diffs"

    # --- 5. Bill files (Mahir 4.2 5.5, as PUR-1 7.7 point 3) ------------------------------------
    $fileProblems = 0
    if ($BillFilesFolder) {
        $fileRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BillFilesFolder)
        $hasFiles = @(Invoke-Psql $checkDb "SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'purchase_bill_file'")
        $present = 0; $missing = 0; $changed = 0
        if ($hasFiles.Count -gt 0) {
            foreach ($line in @(Invoke-Psql $checkDb "SELECT storage_path || '|' || size_bytes || '|' || sha256 FROM public.purchase_bill_file ORDER BY storage_path")) {
                $parts = $line.Split('|')
                if ($parts.Count -ne 3 -or $parts[0] -cnotmatch '^[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$') { $missing++; continue }
                $file = Join-Path $fileRoot ($parts[0] -replace '/', '\')
                if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
                    $missing++
                    Write-Host "Bill file missing: $($parts[0])"
                    continue
                }
                $size = (Get-Item -LiteralPath $file).Length
                $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
                if ([string]$size -ne $parts[1] -or $hash -ne $parts[2]) {
                    $changed++
                    Write-Host "Bill file changed: $($parts[0])"
                    continue
                }
                $present++
            }
        }
        Write-Host "Bill files: $present present, $missing missing, $changed changed"
        $fileProblems = $missing + $changed
    }

    if ($restoreExit -ne 0) { throw "pg_restore reported errors (exit code $restoreExit, see above)" }
    if ($fileProblems -gt 0) { throw "$fileProblems bill file(s) missing or changed in $BillFilesFolder (restore them from an older USB copy and tell the Master)" }
    if ($tables.Count -eq 0) { throw 'no tables found in schema public' }
    if ($diffs -gt 0) {
        throw "$diffs table(s) have different row counts (if the ERP was used after the backup, run a new backup and test again)"
    }
    Write-Host 'RESTORE TEST PASS'
    $exitCode = 0
} catch {
    [Console]::Error.WriteLine('RESTORE TEST FAIL: ' + $_.Exception.Message)
    $exitCode = 1
} finally {
    $ErrorActionPreference = 'Continue'
    if ($checkDbCreated) {
        Write-Host "Dropping check database $checkDb"
        try {
            Invoke-Psql 'postgres' "DROP DATABASE IF EXISTS $checkDb WITH (FORCE)" | Out-Null
        } catch {
            [Console]::Error.WriteLine("WARNING: could not drop $checkDb; drop it by hand. $($_.Exception.Message)")
        }
    }
    if ($placeholderSet) { Remove-Item Env:POSTGRES_PASSWORD -ErrorAction SilentlyContinue }
}
exit $exitCode
