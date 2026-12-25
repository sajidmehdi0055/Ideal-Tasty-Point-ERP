import { z } from 'zod';
import { AppError } from '../../errors.js';

const UNIQUE_VIOLATION = '23505';

/** Unique index of the migration -> the clean 409 of contract 5.8 (a lost race; the service checks first). */
const DUPLICATE_BY_CONSTRAINT: Readonly<Record<string, () => AppError>> = {
  pos_department_branch_name_unique: () => new AppError(409, 'DUPLICATE_DEPARTMENT_NAME', 'A department with this name already exists'),
  pos_counter_branch_name_unique: () => new AppError(409, 'DUPLICATE_COUNTER_NAME', 'A POS counter with this name already exists'),
  pos_table_branch_name_unique: () => new AppError(409, 'DUPLICATE_TABLE_NAME', 'A table with this name already exists'),
  menu_category_branch_name_unique: () => new AppError(409, 'DUPLICATE_MENU_CATEGORY_NAME', 'A menu category with this name already exists'),
  menu_item_branch_name_unique: () => new AppError(409, 'DUPLICATE_MENU_ITEM_NAME', 'A menu item or deal with this name already exists'),
  menu_item_branch_code_unique: () => new AppError(409, 'DUPLICATE_MENU_ITEM_CODE', 'A menu item or deal with this code already exists'),
  menu_item_size_name_unique: () => new AppError(409, 'DUPLICATE_SIZE_NAME', 'This item already has a size with this name'),
  menu_addon_group_branch_name_unique: () => new AppError(409, 'DUPLICATE_ADDON_GROUP_NAME', 'An add-on group with this name already exists'),
  menu_addon_name_unique: () => new AppError(409, 'DUPLICATE_ADDON_NAME', 'This group already has an add-on with this name'),
};
/** Migration 202612130020: the same rule on pos_name_key(name) (ZWNJ / ZWJ / LRM / RLM ignored), same answers. */
const DUPLICATE_BY_KEY_CONSTRAINT: Readonly<Record<string, () => AppError>> = {
  pos_department_branch_name_key_unique: DUPLICATE_BY_CONSTRAINT.pos_department_branch_name_unique!,
  pos_counter_branch_name_key_unique: DUPLICATE_BY_CONSTRAINT.pos_counter_branch_name_unique!,
  pos_table_branch_name_key_unique: DUPLICATE_BY_CONSTRAINT.pos_table_branch_name_unique!,
  menu_category_branch_name_key_unique: DUPLICATE_BY_CONSTRAINT.menu_category_branch_name_unique!,
  menu_item_branch_name_key_unique: DUPLICATE_BY_CONSTRAINT.menu_item_branch_name_unique!,
  menu_item_size_name_key_unique: DUPLICATE_BY_CONSTRAINT.menu_item_size_name_unique!,
  menu_addon_group_branch_name_key_unique: DUPLICATE_BY_CONSTRAINT.menu_addon_group_branch_name_unique!,
  menu_addon_name_key_unique: DUPLICATE_BY_CONSTRAINT.menu_addon_name_unique!,
  // Mahir parity 1.4 (migration 202612250010): the waiter list has only the name-key index.
  pos_waiter_branch_name_key_unique: () => new AppError(409, 'DUPLICATE_WAITER_NAME', 'A waiter with this name already exists'),
  // Mahir parity 3.1 (migration 202612280010): the variant list's name-key and letter indexes.
  menu_variant_branch_name_key_unique: () => new AppError(409, 'DUPLICATE_VARIANT_NAME', 'A variant with this name already exists'),
  menu_variant_branch_letter_unique: () => new AppError(409, 'DUPLICATE_VARIANT_LETTER', 'Another variant already has this letter'),
  // Mahir parity 9.2 (migration 202612310610): the hall list's name-key index.
  pos_hall_branch_name_key_unique: () => new AppError(409, 'DUPLICATE_HALL_NAME', 'A hall with this name already exists'),
  // Mahir parity 3.6b (migration 202612310320): the price group list's name-key index.
  menu_price_group_branch_name_key_unique: () => new AppError(409, 'DUPLICATE_PRICE_GROUP_NAME', 'A price group with this name already exists'),
  // Mahir parity 9.4 (migration 202612310660): customer groups and levels.
  pos_customer_group_branch_name_key_unique: () => new AppError(409, 'DUPLICATE_CUSTOMER_GROUP_NAME', 'A customer group with this name already exists'),
  pos_customer_level_branch_name_key_unique: () => new AppError(409, 'DUPLICATE_CUSTOMER_LEVEL_NAME', 'A customer level with this name already exists'),
  pos_customer_level_branch_rank_unique: () => new AppError(409, 'DUPLICATE_CUSTOMER_LEVEL_RANK', 'Another active level already has this rank'),
};

/** The DUPLICATE_* error of a unique violation on one of the POS-1 name / code indexes, else null. */
export function duplicateFromUniqueViolation(error: unknown): AppError | null {
  if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== UNIQUE_VIOLATION) return null;
  const constraint = 'constraint' in error && typeof error.constraint === 'string' ? error.constraint : '';
  return (DUPLICATE_BY_CONSTRAINT[constraint] ?? DUPLICATE_BY_KEY_CONSTRAINT[constraint])?.() ?? null;
}

/** Runs `work`; a unique violation on a POS-1 name / code index becomes its DUPLICATE_* answer. */
export async function mapDuplicates<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw duplicateFromUniqueViolation(error) ?? error;
  }
}

/** A 400 VALIDATION_ERROR with `issues`, for a rule that depends on the stored record (e.g. its kind). */
export function validationError(path: (string | number)[], message: string): z.ZodError {
  return new z.ZodError([{ code: 'custom', path, message, input: undefined }]);
}
