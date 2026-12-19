import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertReferenceDatabaseName, ReferenceRefused } from '../../scripts/reference/db-reference.js';
import { renderErrorCodesReference } from '../../scripts/reference/error-codes-reference.js';
import { code } from '../../scripts/reference/markdown.js';
import { renderPermissionsReference } from '../../scripts/reference/permissions-reference.js';
import { PERMISSION_CATALOG } from '../../src/identity/domain/permissions.js';

const REFERENCE_DIR = resolve('../docs/reference');
const committed = (name: string) => readFileSync(resolve(REFERENCE_DIR, name), 'utf8');
const STALE = 'is out of date: run `npm run db:reference` (or `npm run db:reference -- --no-db`) in backend/ and commit the result';

describe('generated reference docs (docs/reference) are up to date', () => {
  it('PERMISSIONS.md matches the permission catalog', () => {
    expect(renderPermissionsReference(), `PERMISSIONS.md ${STALE}`).toBe(committed('PERMISSIONS.md'));
  });

  it('ERROR-CODES.md matches the AppError codes in backend/src', () => {
    expect(renderErrorCodesReference(resolve('.')), `ERROR-CODES.md ${STALE}`).toBe(committed('ERROR-CODES.md'));
  });

  it('the generators are deterministic', () => {
    expect(renderPermissionsReference()).toBe(renderPermissionsReference());
    expect(renderErrorCodesReference(resolve('.'))).toBe(renderErrorCodesReference(resolve('.')));
  });

  it('PERMISSIONS.md lists every catalog code once', () => {
    const text = renderPermissionsReference();
    for (const definition of PERMISSION_CATALOG) {
      expect(text.split(`\n| \`${definition.code}\` |`).length - 1, definition.code).toBe(1);
    }
    expect(text).toMatch(/\| `users\.manage` \| Administration \| [^|]+ \| — \| Yes \| `OWNER` \|/);
  });

  it('ERROR-CODES.md lists codes with their status and file', () => {
    const text = renderErrorCodesReference(resolve('.'));
    expect(text).toContain('| `ACCOUNT_LOCKED` | 423 | `src/identity/application/auth-service.ts` |');
    expect(text).toContain('| `VALIDATION_ERROR` | 400 | `src/app.ts`, `src/inventory/api/purchase-bill-routes.ts` |');
    expect(text).not.toContain('Not listed');
  });
});

describe('db:reference database guard', () => {
  it('reads only databases whose name ends in _test or _demo', () => {
    for (const name of ['erp_test', 'erp_dbref_gen_test', 'erp_demo']) expect(() => assertReferenceDatabaseName(name)).not.toThrow();
    for (const name of ['erp_local', 'erp_test_dbref', 'erp_demo_backup', 'ERP_TEST', 'test', 'erp-test']) {
      expect(() => assertReferenceDatabaseName(name)).toThrow(ReferenceRefused);
    }
  });
});

describe('reference markdown helpers', () => {
  it('escapes pipes and keeps one line inside a table cell', () => {
    expect(code("CHECK (a || b)\n  AND c")).toBe('`CHECK (a \\|\\| b) AND c`');
    expect(code('a `b` c')).toBe('`` a `b` c ``');
  });
});
