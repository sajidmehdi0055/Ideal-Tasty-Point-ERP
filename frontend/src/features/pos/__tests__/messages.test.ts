import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { describePosError, existingIdOf, invalidPartIndexes } from '../messages';

/** Every code of contract 5.8 (VALIDATION_ERROR and FORBIDDEN are existing codes). */
const CODES: [number, string][] = [
  [400, 'DEPARTMENT_REQUIRED'], [400, 'DEAL_PART_OPTIONS_INVALID'], [400, 'DEAL_OPTION_NOT_ITEM'],
  [404, 'POS_DEPARTMENT_NOT_FOUND'], [404, 'POS_COUNTER_NOT_FOUND'], [404, 'POS_TABLE_NOT_FOUND'], [404, 'MENU_CATEGORY_NOT_FOUND'],
  [404, 'MENU_ITEM_NOT_FOUND'], [404, 'MENU_SIZE_NOT_FOUND'], [404, 'ADDON_GROUP_NOT_FOUND'], [404, 'ADDON_NOT_FOUND'],
  [404, 'PRICE_TARGET_NOT_FOUND'],
  [409, 'DUPLICATE_DEPARTMENT_NAME'], [409, 'DUPLICATE_COUNTER_NAME'], [409, 'DUPLICATE_TABLE_NAME'], [409, 'DUPLICATE_MENU_CATEGORY_NAME'],
  [409, 'DUPLICATE_MENU_ITEM_NAME'], [409, 'DUPLICATE_MENU_ITEM_CODE'], [409, 'DUPLICATE_SIZE_NAME'], [409, 'DUPLICATE_ADDON_GROUP_NAME'],
  [409, 'DUPLICATE_ADDON_NAME'],
  [409, 'DEPARTMENT_INACTIVE'], [409, 'MENU_CATEGORY_INACTIVE'], [409, 'ADDON_GROUP_INACTIVE'], [409, 'MENU_SIZE_INACTIVE'],
  [409, 'LAST_ACTIVE_SIZE'], [409, 'DEAL_SIZE_FIXED'], [409, 'PRICE_CHANGED'],
];

describe('POS error messages (contract 5.8)', () => {
  it.each(CODES)('%i %s has its own plain-English message with the code for support', (status, code) => {
    const message = describePosError(new ApiError(status, code, 'raw server text'));
    expect(message).not.toContain('raw server text');
    expect(message).toContain(`(${status} · ${code})`);
  });

  it('VALIDATION_ERROR shows the first issue; 403 the permission text; others the server text', () => {
    expect(describePosError(new ApiError(400, 'VALIDATION_ERROR', 'Bad', [{ path: ['name'], message: 'Name is too long' }]))).toBe(
      'Name is too long. (400 · VALIDATION_ERROR)',
    );
    expect(describePosError(new ApiError(403, 'FORBIDDEN', 'x'))).toBe(NO_PERMISSION_MESSAGE);
    expect(describePosError(new ApiError(500, 'INTERNAL', 'Server error'))).toBe('Server error');
    expect(describePosError(new Error('x'))).toBe('Something went wrong.');
  });

  it('reads existing_id of a duplicate and the part indexes of DEAL_PART_OPTIONS_INVALID', () => {
    expect(existingIdOf(new ApiError(409, 'DUPLICATE_MENU_ITEM_NAME', 'x', undefined, { existing_id: 'a1' }))).toBe('a1');
    expect(existingIdOf(new ApiError(409, 'PRICE_CHANGED', 'x', undefined, { existing_id: 'a1' }))).toBeNull();
    expect(invalidPartIndexes(new ApiError(400, 'DEAL_PART_OPTIONS_INVALID', 'x', undefined, { parts: [0, 2, 'x'] }))).toEqual([0, 2]);
  });
});
