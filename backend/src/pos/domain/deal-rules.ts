import { z } from 'zod';
import { AppError } from '../../errors.js';
import { paisa, type DealPartInput } from './schemas.js';

/** One option of a part as asked: its size and its extra amount, or null when the old shape (option_size_ids) gave none. */
export interface DealOptionAsked { size_id: string; extra_price: string | null }

/** The options of a part in the order given, from either input shape (Mahir 3.2: `options`, before it `option_size_ids`). */
export function partOptions(part: Pick<DealPartInput, 'option_size_ids' | 'options'>): DealOptionAsked[] {
  if (part.options) return part.options.map(option => ({ size_id: option.size_id, extra_price: option.extra_price }));
  return (part.option_size_ids ?? []).map(sizeId => ({ size_id: sizeId, extra_price: null }));
}

/**
 * 400 VALIDATION_ERROR: each part gives exactly one of option_size_ids / options, and (Mahir 3.2, D-3) an extra amount
 * above 0 only on a CHOICE part. Then 400 DEAL_PART_OPTIONS_INVALID (contract 5.8): FIXED exactly one option, CHOICE at
 * least two, each option once.
 */
export function checkDealPartOptions(parts: readonly Pick<DealPartInput, 'kind' | 'option_size_ids' | 'options'>[]): void {
  const issues: { code: 'custom'; path: (string | number)[]; message: string; input: undefined }[] = [];
  const issue = (path: (string | number)[], message: string) => issues.push({ code: 'custom', path, message, input: undefined });
  parts.forEach((part, index) => {
    if ((part.option_size_ids === undefined) === (part.options === undefined)) {
      issue(['parts', index, 'options'], 'Give either options or option_size_ids');
    } else if (part.kind === 'FIXED') {
      part.options?.forEach((option, optionIndex) => {
        if (paisa(option.extra_price) !== 0n) issue(['parts', index, 'options', optionIndex, 'extra_price'], 'Only an option of a choice part has an extra amount');
      });
    }
  });
  if (issues.length > 0) throw new z.ZodError(issues);
  const invalid = parts.flatMap((part, index) => {
    const ids = partOptions(part).map(option => option.size_id);
    const ok = new Set(ids).size === ids.length && (part.kind === 'FIXED' ? ids.length === 1 : ids.length >= 2);
    return ok ? [] : [index];
  });
  if (invalid.length > 0) {
    throw new AppError(400, 'DEAL_PART_OPTIONS_INVALID', 'A fixed part needs exactly one option and a choice part at least two, each once', { parts: invalid });
  }
}
