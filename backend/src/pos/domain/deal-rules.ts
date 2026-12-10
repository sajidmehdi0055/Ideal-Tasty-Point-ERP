import { AppError } from '../../errors.js';
import type { DealPartInput } from './schemas.js';

/** 400 DEAL_PART_OPTIONS_INVALID (contract 5.8): FIXED exactly one option, CHOICE at least two, each option once. */
export function checkDealPartOptions(parts: readonly Pick<DealPartInput, 'kind' | 'option_size_ids'>[]): void {
  const invalid = parts.flatMap((part, index) => {
    const ids = part.option_size_ids;
    const ok = new Set(ids).size === ids.length && (part.kind === 'FIXED' ? ids.length === 1 : ids.length >= 2);
    return ok ? [] : [index];
  });
  if (invalid.length > 0) {
    throw new AppError(400, 'DEAL_PART_OPTIONS_INVALID', 'A fixed part needs exactly one option and a choice part at least two, each once', { parts: invalid });
  }
}
