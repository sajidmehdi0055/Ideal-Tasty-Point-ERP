/**
 * Mahir 3.3 (docs/engineering/mahir-3.3-addons-studio-contract.md D-1, 5): an add-on group's rule — at least
 * `min_select` (0 … 9) and at most `max_select` (1 … 20, null = no limit) of its add-ons per line (per deal part
 * piece). "Lazmi" (must choose) = min ≥ 1. One place for the rule and its text: the Add-ons studio and the Counter
 * (order/cart.ts) both read it from here.
 */
export const MIN_SELECT_LIMIT = 9;
export const MAX_SELECT_FLOOR = 1;
export const MAX_SELECT_LIMIT = 20;

export interface AddonRule {
  min: number;
  /** null = no limit. */
  max: number | null;
}

/** The rule of a group row or a selling-menu group (a menu cached before 3.3 has neither field: 0 / no limit). */
export function addonRule(group: { min_select?: number | null | undefined; max_select?: number | null | undefined }): AddonRule {
  return { min: group.min_select ?? 0, max: group.max_select ?? null };
}

export const isLazmi = (rule: AddonRule) => rule.min >= 1;

/** "0 se 3", "1" (min = max), "Marzi se, jitne chahein" (no limit), "Kam se kam 2". */
export function ruleRange(rule: AddonRule): string {
  if (rule.max === null) return rule.min === 0 ? 'Marzi se, jitne chahein' : `Kam se kam ${rule.min}`;
  if (rule.max === rule.min) return String(rule.min);
  return `${rule.min} se ${rule.max}`;
}

/** The studio's rule text: "0 se 3 · ikhtiyari", "1 · lazmi". */
export function ruleText(rule: AddonRule): string {
  return `${ruleRange(rule)} · ${isLazmi(rule) ? 'lazmi' : 'ikhtiyari'}`;
}

/** How a line's count of a group's add-ons stands against the rule. */
export function ruleStatus(rule: AddonRule, chosen: number): 'OK' | 'TOO_FEW' | 'TOO_MANY' {
  if (chosen < rule.min) return 'TOO_FEW';
  if (rule.max !== null && chosen > rule.max) return 'TOO_MANY';
  return 'OK';
}

/** What the cashier still has to do for a group ("1 aur chunein", "2 kam karein"); null when within the rule. */
export function ruleHint(rule: AddonRule, chosen: number): string | null {
  const status = ruleStatus(rule, chosen);
  if (status === 'TOO_FEW') return `${rule.min - chosen} aur chunein`;
  if (status === 'TOO_MANY') return `${chosen - (rule.max ?? chosen)} kam karein`;
  return null;
}
