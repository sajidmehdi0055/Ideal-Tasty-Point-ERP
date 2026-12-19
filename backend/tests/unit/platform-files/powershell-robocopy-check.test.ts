import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Static PowerShell check rule 10 (deploy/local-server/test/check-powershell.mjs;
 * pur-1-contract.md 21; restored from git 3fc8ae6^ with the Mahir 4.2 bill file copies): every robocopy call passes /XJ. The checker is run on
 * fixtures and on mutated copies of the real scripts (a mutation that drops /XJ
 * must be reported; the unmutated copy must pass).
 */
const checker = resolve('../deploy/local-server/test/check-powershell.mjs');
const dir = mkdtempSync(join(tmpdir(), 'ps-robocopy-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let seq = 0;
/** Runs the checker on `text` saved as <dir>/<n>/<name>; the findings (empty when it passed). */
function check(text: string, name = 'common.ps1'): string {
  seq += 1;
  const sub = mkdtempSync(join(dir, `${seq}-`));
  const file = join(sub, name);
  writeFileSync(file, text);
  try {
    execFileSync(process.execPath, [checker, file], { stdio: 'pipe' });
    return '';
  } catch (error) {
    return String((error as { stderr?: Buffer }).stderr ?? error);
  }
}
const inFunction = (line: string) => `function Copy-Test {\n    ${line}\n}\n`;
const RULE = 'robocopy without /XJ';

describe('PowerShell static check rule 10: robocopy always with /XJ', () => {
  it.each([
    "& robocopy $a $b /E",
    "& 'robocopy.exe' $a $b /E",
    "robocopy $a $b /E",
    "Invoke-ItpNative -FilePath 'robocopy.exe' -ArgumentList @($a, $b, '/E')",
    'Invoke-ItpNative -FilePath robocopy.exe -ArgumentList @($a, $b)',
    'Invoke-ItpNative -FilePath robocopy -ArgumentList @($a, $b)',
    'Invoke-ItpNative -FilePath:robocopy.exe -ArgumentList @($a, $b)',
    'Start-Process robocopy -ArgumentList $a, $b, \'/E\' -Wait',
    'Start-Process robocopy.exe $a -Wait',
    "Start-Process 'robocopy.exe' -ArgumentList $a -Wait",
    'Start-Process -FilePath robocopy -ArgumentList $a -Wait -NoNewWindow',
    'Start-Process -Wait -NoNewWindow -FilePath robocopy.exe -ArgumentList $a',
    '$p = Start-Process -PassThru robocopy -ArgumentList $a',
  ])('reports %s', line => {
    expect(check(inFunction(line))).toContain(RULE);
  });

  it.each([
    "& robocopy $a $b /E /XJ",
    "Invoke-ItpNative -FilePath robocopy.exe -ArgumentList @($a, $b, '/E', '/XJ')",
    "Start-Process robocopy -ArgumentList $a, $b, '/E', '/XJ' -Wait",
    'Start-Process -FilePath robocopy.exe -ArgumentList "$a $b /E /XJ" -Wait',
    "throw \"robocopy into $target failed\"",
    "# Start-Process robocopy $a $b",
    "Write-Host 'robocopy copies the bill files'",
  ])('accepts %s', line => {
    expect(check(inFunction(line))).toBe('');
  });

  it('mutation: dropping /XJ from the real robocopy calls is reported; the scripts as shipped pass', () => {
    const common = readFileSync(resolve('../deploy/local-server/common.ps1'), 'utf8');
    const backup = readFileSync(resolve('scripts/backup/backup.ps1'), 'utf8');
    expect(check(common)).toBe('');
    expect(check(backup, 'backup.ps1')).toBe('');

    const commonCall = "-FilePath 'robocopy.exe' -ArgumentList @($Source, $Target, '/E', '/XJ',";
    expect(common).toContain(commonCall);
    expect(check(common.replace(commonCall, "-FilePath 'robocopy.exe' -ArgumentList @($Source, $Target, '/E',"))).toContain(RULE);
    expect(check(common.replace(commonCall, "-FilePath robocopy.exe -ArgumentList @($Source, $Target, '/E',"))).toContain(RULE);

    const backupCall = '& robocopy.exe $BillFilesFolder $fileTarget /E /XJ /XC';
    expect(backup).toContain(backupCall);
    expect(check(backup.replace(backupCall, '& robocopy.exe $BillFilesFolder $fileTarget /E /XC'), 'backup.ps1')).toContain(RULE);
    expect(check(backup.replace(backupCall, 'Start-Process robocopy -Wait -ArgumentList $BillFilesFolder, $fileTarget, \'/E\'; #'), 'backup.ps1'))
      .toContain(RULE);
  });
});
