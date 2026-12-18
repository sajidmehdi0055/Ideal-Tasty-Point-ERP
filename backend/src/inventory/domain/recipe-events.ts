import { z } from 'zod';
import { isPlainText } from '../../platform/text/plain-text.js';

/**
 * RCP-1 events for the transactional outbox (docs/engineering/rcp-1-prd-0-contract.md
 * 10): the Owner's approval of a recipe change (PKQ-26) and its resolve. The
 * Notifications module renders them (notifications/domain/templates.ts) and
 * never reads recipe tables. No quantity and no cost in any fact.
 *
 * RP-16 (accepted by the Security design review under conditions, 10): the
 * proposer's `change_note` is only in the NEED facts and the NEED payload
 * allow-list; the facts schema re-applies the POS text rules (8.1) before the
 * outbox row is written, so a note stored before a rule change cannot slip
 * through. The RESOLVE facts carry no note. Strict: an unknown key fails the
 * business call (a programming error).
 */
const id = z.uuid();
const name = z.string().min(1).max(120);
const at = z.iso.datetime({ offset: true });
const count = z.number().int().min(0).max(40);

export const RECIPE_CHANGE_APPROVAL_NEEDED = 'recipe.change_approval_needed';
export const RECIPE_CHANGE_APPROVAL_RESOLVED = 'recipe.change_approval_resolved';

export const recipeChangeNeededFacts = z.object({
  version_id: id,
  target_kind: z.enum(['SIZE', 'ADDON', 'BATCH']),
  item_name: name,
  size_name: name,
  version_no: z.number().int().positive(),
  proposed_by_name: name,
  proposed_role: z.string().regex(/^[A-Z_]{1,20}$/),
  lines_added: count,
  lines_removed: count,
  lines_changed: count,
  change_note: z.string().refine(value => isPlainText(value, 3, 300), 'change_note must be plain text of 3 … 300 characters').nullable(),
}).strict();
export type RecipeChangeNeededFacts = z.infer<typeof recipeChangeNeededFacts>;

export const RECIPE_CHANGE_OUTCOMES = ['APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
export const recipeChangeResolvedFacts = z.object({
  version_id: id,
  outcome: z.enum(RECIPE_CHANGE_OUTCOMES),
  by_name: name.nullable(),
  at,
}).strict();
export type RecipeChangeResolvedFacts = z.infer<typeof recipeChangeResolvedFacts>;
