import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IMPORT_STEPS } from '../types';

/*
 * One source of truth: backend/import-templates/<kind>.csv (ADR-0017 D-01).
 * frontend/public/import-templates/ holds byte-for-byte copies served as
 * static downloads; this test fails as soon as the two drift apart.
 */
const root = resolve(__dirname, '../../../../..');
const backendDir = resolve(root, 'backend/import-templates');
const publicDir = resolve(root, 'frontend/public/import-templates');

describe('import templates', () => {
  it('offers exactly one template per kind, in the step list', () => {
    const served = readdirSync(publicDir).sort();
    expect(served).toEqual(IMPORT_STEPS.map(step => `${step.kind}.csv`).sort());
  });

  it.each(IMPORT_STEPS.map(step => step.kind))('%s.csv is identical to the backend template', kind => {
    const backend = readFileSync(resolve(backendDir, `${kind}.csv`));
    const served = readFileSync(resolve(publicDir, `${kind}.csv`));
    expect(served.equals(backend)).toBe(true);
  });
});
