#!/usr/bin/env node
/**
 * Static checks of the local-server PowerShell scripts, WITHOUT running PowerShell
 * (no pwsh here; ADR-0022). Node only, no dependency.
 *
 *   node deploy/local-server/test/check-powershell.mjs [files...]
 *
 * Default: every *.ps1 in deploy/local-server, deploy/laptop-test and backend/scripts/backup. Each
 * finding names file:line.
 * What it checks (the parts a missing PowerShell would otherwise hide):
 *  1. ASCII only: Windows PowerShell 5.1 reads a file without BOM as ANSI.
 *  2. Brackets ( ) { } [ ] balanced outside strings, comments and here-strings;
 *     here-strings closed; no unterminated string.
 *  3. No PowerShell 7-only syntax or parameters: ?? ??= ?. ?[ && || (pipeline chains),
 *     ternary "? :", ForEach-Object -Parallel, ConvertFrom-Json -AsHashtable,
 *     -AsByteStream, -SkipCertificateCheck, -NoProxy, $IsWindows / $IsLinux,
 *     Join-Path with a third path.
 *  4. Invoke-WebRequest always with -UseBasicParsing (5.1 without it needs Internet Explorer).
 *  5. No assignment to automatic variables ($args $input $PID $Host $Error $_ $PSItem
 *     $true $false $this ...; "$null = x" to discard is fine) - e.g. "$pid = " breaks.
 *  6. Every script (not common.ps1): comment help with .SYNOPSIS, [CmdletBinding()] param(),
 *     Set-StrictMode -Version 2.0, $ErrorActionPreference = 'Stop', an exit with a code.
 *  7. Every *-Itp* function used is defined in common.ps1 or the file itself; dot-sourced
 *     files exist.
 *  8. Secrets: no ConvertTo-SecureString -AsPlainText, no password on a command line
 *     (--superpassword, -Password, PGPASSWORD=), no Write-Host / Write-Output of a variable
 *     whose name says password / secret / jwt, no "> " redirect of pg_dump.
 *  9. deploy/laptop-test/test-laptop.ps1 (owner's laptop test copy): the itp_test guard is
 *     present and used before DROP DATABASE; no "npm run migrate" (it loads backend/.env);
 *     node-pg-migrate gets --envPath; no git reset / clean / checkout / stash / pull, no
 *     docker compose down / rm / volume commands, no Remove-Item except the one line that
 *     deletes .local\setup-done.stamp (for -Reset), no .Delete( / ::Delete(, no delete aliases
 *     (del, erase, rd, rmdir, ri, rm), no docker compose call at all (compose reads backend/.env).
 * 10. Every robocopy call passes /XJ on the same line (PUR-1 build review Security MINOR-2: a junction
 *     or symbolic link in the photo folder is never followed or copied). A call is "& robocopy",
 *     "-FilePath robocopy(.exe)" quoted or not, "Start-Process ... robocopy" or robocopy starting a line.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scriptDir = resolve(here, '..');
const laptopDir = resolve(scriptDir, '..', 'laptop-test');
const backupDir = resolve(scriptDir, '..', '..', 'backend', 'scripts', 'backup');
const ps1In = dir => readdirSync(dir).filter(name => name.endsWith('.ps1')).sort().map(name => join(dir, name));
const files = process.argv.length > 2
  ? process.argv.slice(2).map(file => resolve(file))
  : [...ps1In(scriptDir), ...ps1In(laptopDir), ...ps1In(backupDir)];

const findings = [];
const report = (file, line, message) => findings.push(`${basename(file)}:${line}: ${message}`);

/**
 * Replaces strings, here-strings and comments with spaces (keeping line breaks
 * and length), so the checks below see only code. Variables inside
 * double-quoted strings are kept in a separate list for the automatic-variable check.
 */
function stripCode(text, file) {
  const out = text.split('');
  let i = 0;
  let line = 1;
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '\n') { line++; i++; continue; }
    // Block comment <# ... #>
    if (c === '<' && next === '#') {
      const end = text.indexOf('#>', i + 2);
      if (end < 0) { report(file, line, 'unterminated <# comment'); blank(i, text.length); break; }
      for (let k = i; k < end + 2; k++) if (text[k] === '\n') line++;
      blank(i, end + 2); i = end + 2; continue;
    }
    if (c === '#') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      blank(i, stop); i = stop; continue;
    }
    // Here-strings @' ... '@ and @" ... "@ (terminator at the start of a line).
    if (c === '@' && (next === "'" || next === '"') && /\r?\n/.test(text.slice(i + 2, i + 4))) {
      const quote = next;
      const re = new RegExp(`\\n${quote}@`, 'g');
      re.lastIndex = i + 2;
      const m = re.exec(text);
      if (!m) { report(file, line, `unterminated here-string @${quote}`); blank(i, text.length); break; }
      const end = m.index + m[0].length;
      for (let k = i; k < end; k++) if (text[k] === '\n') line++;
      blank(i + 2, end - 2); i = end; continue;
    }
    if (c === "'") {
      let k = i + 1;
      for (; k < text.length; k++) {
        if (text[k] === "'" && text[k + 1] === "'") { k++; continue; }
        if (text[k] === "'") break;
      }
      if (k >= text.length) { report(file, line, 'unterminated single-quoted string'); break; }
      for (let j = i; j <= k; j++) if (text[j] === '\n') line++;
      blank(i + 1, k); i = k + 1; continue;
    }
    if (c === '"') {
      let k = i + 1;
      let depth = 0;
      for (; k < text.length; k++) {
        if (text[k] === '`') { k++; continue; }
        if (text[k] === '$' && text[k + 1] === '(') { depth++; k++; continue; }
        if (depth > 0 && text[k] === ')') { depth--; continue; }
        if (depth === 0 && text[k] === '"') {
          if (text[k + 1] === '"') { k++; continue; }
          break;
        }
      }
      if (k >= text.length) { report(file, line, 'unterminated double-quoted string'); break; }
      for (let j = i; j <= k; j++) if (text[j] === '\n') line++;
      blank(i + 1, k); i = k + 1; continue;
    }
    if (c === '`') { i += 2; continue; }
    i++;
  }
  return out.join('');
}

/** Number of positional arguments of a Join-Path call starting at `start` in one line of the original text. */
function joinPathArguments(line, start) {
  let k = start;
  let count = 0;
  while (k < line.length) {
    while (line[k] === ' ' || line[k] === '\t') k++;
    const c = line[k];
    if (c === undefined || c === ')' || c === '|' || c === ';' || c === '}' || c === '#') break;
    if (c === '-' && /[A-Za-z]/.test(line[k + 1] ?? '')) {
      // a named parameter: skip its name and value
      while (k < line.length && line[k] !== ' ') k++;
      while (line[k] === ' ') k++;
      k = skipArgument(line, k);
      continue;
    }
    k = skipArgument(line, k);
    count++;
  }
  return count;
}

function skipArgument(line, k) {
  const c = line[k];
  if (c === '(' || c === '[' || c === '{') {
    const close = { '(': ')', '[': ']', '{': '}' }[c];
    let depth = 0;
    for (; k < line.length; k++) {
      if (line[k] === "'" || line[k] === '"') { const q = line[k]; k++; while (k < line.length && line[k] !== q) k++; continue; }
      if (line[k] === c) depth++;
      else if (line[k] === close && --depth === 0) return k + 1;
    }
    return k;
  }
  if (c === "'" || c === '"') {
    let j = k + 1;
    while (j < line.length && line[j] !== c) j++;
    return j + 1;
  }
  let j = k;
  while (j < line.length && !' \t)|;}'.includes(line[j])) {
    if (line[j] === '(' || line[j] === '[') { j = skipArgument(line, j); continue; }
    j++;
  }
  return j;
}

function lineOf(text, index) {
  let n = 1;
  for (let k = 0; k < index; k++) if (text[k] === '\n') n++;
  return n;
}

const commonPath = join(scriptDir, 'common.ps1');
const commonText = readFileSync(commonPath, 'utf8');
const definedInCommon = new Set([...commonText.matchAll(/^function\s+([A-Za-z]+-Itp[A-Za-z]+)/gm)].map(m => m[1].toLowerCase()));

for (const file of files) {
  const raw = readFileSync(file);
  const text = raw.toString('utf8');
  const isCommon = basename(file) === 'common.ps1';

  // 1. ASCII only
  for (let k = 0; k < raw.length; k++) {
    if (raw[k] > 0x7e || (raw[k] < 0x20 && raw[k] !== 0x0a && raw[k] !== 0x0d && raw[k] !== 0x09)) {
      report(file, raw.subarray(0, k).toString('latin1').split('\n').length, `non-ASCII byte 0x${raw[k].toString(16)} (Windows PowerShell 5.1 reads files without BOM as ANSI)`);
      break;
    }
  }

  const code = stripCode(text, file);

  // 2. Brackets
  const stack = [];
  const pairs = { ')': '(', '}': '{', ']': '[' };
  for (let k = 0; k < code.length; k++) {
    const c = code[k];
    if (c === '`') { k++; continue; }
    if (c === '(' || c === '{' || c === '[') stack.push({ c, k });
    else if (c in pairs) {
      const top = stack.pop();
      if (!top || top.c !== pairs[c]) { report(file, lineOf(code, k), `unbalanced '${c}'`); break; }
    }
  }
  for (const open of stack) report(file, lineOf(code, open.k), `'${open.c}' is never closed`);

  // 3. PowerShell 7-only syntax and parameters
  const ps7 = [
    [/\?\?=?/, 'null-coalescing ?? (PowerShell 7 only)'],
    [/\$\{?[A-Za-z_][\w:]*\}?\?(\.|\[)/, 'null-conditional ?. / ?[ (PowerShell 7 only)'],
    [/(?<![|&])&&(?!&)|(?<!\|)\|\|(?!\|)/, 'pipeline chain && / || (PowerShell 7 only; use if ($LASTEXITCODE ...))'],
    [/\s\?\s[^:\n]+\s:\s/, 'ternary ? : (PowerShell 7 only)'],
    [/-Parallel\b/i, 'ForEach-Object -Parallel (PowerShell 7 only)'],
    [/-AsHashtable\b/i, 'ConvertFrom-Json -AsHashtable (PowerShell 6+ only)'],
    [/-AsByteStream\b/i, '-AsByteStream (PowerShell 6+; 5.1 uses -Encoding Byte)'],
    [/-SkipCertificateCheck\b/i, '-SkipCertificateCheck (PowerShell 6+ only)'],
    [/-NoProxy\b/i, '-NoProxy (PowerShell 7 only)'],
    [/\$Is(Windows|Linux|MacOS|CoreCLR)\b/i, '$IsWindows and friends (PowerShell 6+ only)'],
    [/\bclean\s*\{/i, 'clean block (PowerShell 7.3+ only)'],
  ];
  code.split('\n').forEach((lineText, index) => {
    for (const [re, message] of ps7) if (re.test(lineText)) report(file, index + 1, message);
    // Join-Path with three positional parts (5.1 has only -Path and -ChildPath).
    if (/Join-Path\s/i.test(lineText)) {
      const original = text.split('\n')[index];
      for (const m of original.matchAll(/Join-Path\s+/gi)) {
        if (joinPathArguments(original, m.index + m[0].length) > 2) report(file, index + 1, 'Join-Path with more than two parts (PowerShell 6+ only)');
      }
    }
    if (/Invoke-WebRequest\b/i.test(lineText) && !/-UseBasicParsing\b/i.test(lineText)) {
      report(file, index + 1, 'Invoke-WebRequest without -UseBasicParsing (fails on Windows PowerShell 5.1 without Internet Explorer)');
    }
    if (/Invoke-RestMethod\b/i.test(lineText) && !/-UseBasicParsing\b/i.test(lineText)) {
      report(file, index + 1, 'Invoke-RestMethod without -UseBasicParsing');
    }
  });

  // 5. Assignments to automatic variables
  const automatic = /\$(args|input|pid|host|error|_|psitem|true|false|this|myinvocation|pscmdlet|psscriptroot|pshome|profile|home|executioncontext|matches|stacktrace)\s*(\+|-)?=(?!=)/gi;
  for (const m of code.matchAll(automatic)) {
    if (m[1].toLowerCase() === 'matches') continue;
    report(file, lineOf(code, m.index), `assignment to the automatic variable $${m[1]}`);
  }
  for (const m of code.matchAll(/foreach\s*\(\s*\$(args|input|pid|host|error|_)\s+in\b/gi)) {
    report(file, lineOf(code, m.index), `loop variable $${m[1]} is an automatic variable`);
  }
  for (const m of code.matchAll(/param\s*\(([^)]*)\)/gi)) {
    for (const v of m[1].matchAll(/\$(args|input|pid|host|error)\b/gi)) report(file, lineOf(code, m.index), `parameter named $${v[1]}`);
  }

  // 6. Script structure
  if (!isCommon) {
    if (!/\.SYNOPSIS/.test(text)) report(file, 1, 'no comment help with .SYNOPSIS');
    if (!/\[CmdletBinding\(\)\]\s*param\s*\(/i.test(code)) report(file, 1, 'no [CmdletBinding()] param( block');
    if (!/^Set-StrictMode -Version 2\.0\s*$/m.test(code)) report(file, 1, 'no Set-StrictMode -Version 2.0');
    if (!/^\$ErrorActionPreference\s*=\s*'Stop'\s*$/m.test(text)) report(file, 1, "no $ErrorActionPreference = 'Stop'");
    if (!/^\s*exit\b/im.test(code)) report(file, 1, 'the script never calls exit <code> (the scheduled task / caller needs the exit code)');
  } else if (/\bexit\b/i.test(code)) {
    report(file, lineOf(code, code.search(/\bexit\b/i)), 'common.ps1 is dot-sourced and must not call exit');
  }

  // 7. Itp functions and dot-sourced files
  const ownFunctions = new Set([...text.matchAll(/^\s*function\s+([A-Za-z]+-Itp[A-Za-z]+)/gm)].map(m => m[1].toLowerCase()));
  for (const m of code.matchAll(/\b([A-Z][a-z]+-Itp[A-Za-z]+)\b/g)) {
    const name = m[1].toLowerCase();
    if (!definedInCommon.has(name) && !ownFunctions.has(name)) report(file, lineOf(code, m.index), `${m[1]} is not defined in common.ps1 or this file`);
  }
  for (const m of text.matchAll(/^\.\s+\(Join-Path \$PSScriptRoot '([^']+)'\)/gm)) {
    try { readFileSync(join(dirname(file), m[1].replace(/\\/g, '/'))); } catch { report(file, lineOf(text, m.index), `dot-sourced ${m[1]} does not exist`); }
  }
  // common.ps1 next to the script, or deploy/local-server/common.ps1 from deploy/laptop-test.
  if (!isCommon && /-Itp[A-Za-z]+/.test(code) && !/^\.\s+\(Join-Path \$PSScriptRoot '(\.\.\\local-server\\)?common\.ps1'\)/m.test(text)) {
    report(file, 1, 'uses Itp functions but does not dot-source common.ps1');
  }

  // 8. Secrets
  const secretRules = [
    [/ConvertTo-SecureString\b[^\n]*-AsPlainText/i, 'ConvertTo-SecureString -AsPlainText'],
    [/--superpassword|--password\b/i, 'password on a command line'],
    [/\s-Password\s+\$/i, '-Password with a variable (a password on a command line or in a task definition)'],
    [/PGPASSWORD=/i, 'PGPASSWORD= on a command line'],
    [/Write-(Host|Output|Verbose|Information|Warning)\b[^\n]*\$\{?\w*(password|secret|jwt|pgpass)\w*\}?/i, 'a password / secret variable is written to the output'],
    [/pg_dump[^\n|]*\s>\s/i, 'pg_dump output redirected with > (corrupts the dump in Windows PowerShell 5.1)'],
  ];
  text.split('\n').forEach((lineText, index) => {
    if (/^\s*#/.test(lineText)) return;
    for (const [re, message] of secretRules) if (re.test(lineText)) report(file, index + 1, message);
  });

  // 10. robocopy never follows a junction or symbolic link.
  // A call is "& robocopy", "-FilePath robocopy.exe" (quoted or not), "Start-Process robocopy" (any form, re-check nit)
  // or robocopy at the start of a line (a message text naming it is not). /XJ must be on the same line.
  const robocopyCall = new RegExp([
    /&\s*['"]?robocopy(\.exe)?\b/.source,
    /-FilePath(\s+|:\s*)['"]?robocopy(\.exe)?(['"\s]|$)/.source,
    /\bStart-Process\b[^\n]*\brobocopy(\.exe)?\b/.source,
    /^\s*robocopy(\.exe)?\s/.source,
  ].join('|'), 'i');
  text.split('\n').forEach((lineText, index) => {
    if (/^\s*#/.test(lineText) || !code.split('\n')[index]?.trim()) return;
    if (robocopyCall.test(lineText) && !/['"\s]\/XJ['"\s]/i.test(`${lineText} `)) {
      report(file, index + 1, 'robocopy without /XJ (junctions and symbolic links must never be followed or copied)');
    }
  });

  // 9. Laptop test copy: never the real database, never backend/.env, never destructive Git / Docker.
  if (basename(file) === 'test-laptop.ps1') {
    if (!/function Assert-TestDatabaseName\(\[string\]\$Name\) \{\s*if \(\$Name -cne 'itp_test'\)/.test(text)) {
      report(file, 1, "no hard-coded guard: function Assert-TestDatabaseName must refuse every name but 'itp_test'");
    }
    if (!/function Assert-SafeSql/.test(text)) report(file, 1, 'no Assert-SafeSql guard (SQL naming erp_local)');
    if (/Remove-Item/.test(text) && !/\$SetupStamp = Join-Path \$LocalDir 'setup-done\.stamp'/.test(text)) {
      report(file, 1, "Remove-Item: $SetupStamp must be Join-Path $LocalDir 'setup-done.stamp'");
    }
    if ((text.match(/\$SetupStamp\s*=(?!=)/g) || []).length > 1) {
      report(file, 1, '$SetupStamp must be assigned exactly once');
    }
    const laptopRules = [
      [/npm(\.cmd)?['"]?\s[^\n]*\brun['"]?,?\s*['"]?migrate\b|'run',\s*'migrate'/i, '"npm run migrate" loads backend/.env; run node-pg-migrate with --envPath'],
      [/\bgit\b[^\n]*['"\s](reset|clean|checkout|stash|pull|rebase|restore)['"\s]/i, 'destructive or implicit Git command (only fetch and merge --ff-only are allowed)'],
      [/'(reset|clean|checkout|stash|pull|rebase|restore)'/i, 'destructive or implicit Git command (only fetch and merge --ff-only are allowed)'],
      [/'down'|'rm'|'volume'|'prune'|\bcompose down\b/i, 'docker compose down / rm / volume / prune is never run by the laptop test script'],
      [/Remove-Item\b(?!\s+-LiteralPath \$SetupStamp -Force\s*$)/i, 'Remove-Item: the laptop test script deletes no file but .local\\setup-done.stamp'],
      [/\.Delete\s*\(|\b(del|erase|rd|rmdir|ri|rm)\s+[-$'"/]/i, 'file deletion: the laptop test script deletes no file but .local\\setup-done.stamp'],
      [/^\s*(&\s*)?['"]?docker(\.exe)?['"]?\s[^\n]*\bcompose\b[^\n]*\bup\b|'compose'/i, 'docker compose up reads backend/.env; the laptop test script never runs it'],
    ];
    code.split('\n').forEach((lineText, index) => {
      const original = text.split('\n')[index];
      if (/^\s*#/.test(original)) return;
      for (const [re, message] of laptopRules) if (re.test(original)) report(file, index + 1, message);
      if (/DROP DATABASE/i.test(original) && !/Assert-TestDatabaseName/.test(text.split('\n').slice(Math.max(0, index - 3), index).join('\n'))) {
        report(file, index + 1, 'DROP DATABASE without Assert-TestDatabaseName right before it');
      }
    });
    if (/node-pg-migrate/.test(text) && !/'--envPath'/.test(text)) report(file, 1, 'node-pg-migrate without --envPath (its dotenv would read backend/.env)');
  }
}

if (findings.length > 0) {
  console.error(findings.join('\n'));
  console.error(`\nPOWERSHELL STATIC CHECK FAILED: ${findings.length} finding(s) in ${files.length} file(s)`);
  process.exit(1);
}
console.log(`POWERSHELL STATIC CHECK OK: ${files.length} file(s): ${files.map(file => basename(file)).join(', ')}`);
