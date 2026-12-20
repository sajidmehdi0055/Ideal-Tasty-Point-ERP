import { useState } from 'react';
import { Badge, Button, Modal } from '../../../design-system/components';
import { formatMoney, formatRs, fromPaisa, paisaOf } from '../money';
import type { ReadyNote, SellingDealPart, SellingItem } from '../types';
import {
  addonGroupCounts,
  addonRulesMet,
  canPickAddon,
  instructionError,
  LINE_QUANTITY_MAX,
  menuLineTotal,
  optionExtra,
  optionLabel,
  partNeeds,
  pickAddon,
  type CartDealPartEntry,
  type MenuIndex,
} from './cart';
import { InstructionField } from './ItemSheet';
import { AddonGroupRuleLegend, GroupPriceMark, Stepper, TouchButton, Urdu } from './shared';

export interface DealChoice {
  quantity: number;
  parts: CartDealPartEntry[];
}

interface OptionState {
  quantity: number;
  addonIds: string[];
  instruction: string;
}

/** part id → option size id → what is chosen. */
type Choices = Record<string, Record<string, OptionState>>;

const EMPTY: OptionState = { quantity: 0, addonIds: [], instruction: '' };

/** Parts whose choice is decided by the menu (FIXED, or a CHOICE with one offered option) follow the deal quantity. */
function autoFill(parts: readonly SellingDealPart[], dealQuantity: number, choices: Choices): Choices {
  const next: Choices = { ...choices };
  for (const part of parts) {
    const current = { ...(next[part.id] ?? {}) };
    const chosen = Object.entries(current).filter(([, state]) => state.quantity > 0);
    const only = part.options.length === 1 ? part.options[0] : undefined;
    if (part.kind === 'FIXED' || only) {
      const sizeId = (only ?? part.options[0])?.size_id;
      if (sizeId) current[sizeId] = { ...(current[sizeId] ?? EMPTY), quantity: partNeeds(part, dealQuantity) };
    } else if (chosen.length === 1) {
      const [sizeId, state] = chosen[0]!;
      current[sizeId] = { ...state, quantity: partNeeds(part, dealQuantity) };
    }
    next[part.id] = current;
  }
  return next;
}

function fromEntries(entries: readonly CartDealPartEntry[]): Choices {
  const choices: Choices = {};
  for (const entry of entries) {
    const part = (choices[entry.partId] ??= {});
    const existing = part[entry.sizeId];
    part[entry.sizeId] = existing
      ? { ...existing, quantity: existing.quantity + entry.quantity }
      : { quantity: entry.quantity, addonIds: [...entry.addonIds], instruction: entry.instruction };
  }
  return choices;
}

/**
 * The deal sheet (docs/engineering/pos-2-contract.md 11.2, 8.2): each part of
 * the deal — FIXED shown, CHOICE as option buttons with per-option steppers
 * until the chosen quantity = part quantity × deal quantity (a choice may be
 * split, e.g. 3 Pepsi + 1 7up for 2 deals, O-8); optional add-ons and an
 * instruction per chosen option. "Add" is enabled only when every part adds up.
 * Mahir 3.2 (D-5): an option with an extra amount shows "+Rs 100"; the total
 * is the cart's own line total (cart.ts), extras included.
 * Mahir 1.5 (F-3): each instruction offers the active ready notes as tap buttons.
 * Mahir 3.3 (D-3): a chosen option's add-ons are shown per group with its rule (per piece, as on the item window);
 * "Add" also waits until every chosen option's groups are within their rules.
 */
export function DealSheet({
  deal,
  index,
  notes = [],
  initial,
  onAdd,
  onClose,
}: {
  deal: SellingItem;
  index: MenuIndex;
  /** Mahir 1.5 (5.1): the active ready notes (start data). */
  notes?: readonly ReadyNote[];
  initial?: DealChoice | undefined;
  onAdd: (choice: DealChoice) => void;
  onClose: () => void;
}) {
  const parts = deal.deal_parts ?? [];
  const [quantity, setQuantityState] = useState(initial?.quantity ?? 1);
  const [choices, setChoices] = useState<Choices>(() => autoFill(parts, initial?.quantity ?? 1, initial ? fromEntries(initial.parts) : {}));
  const [touched, setTouched] = useState(false);

  function setQuantity(next: number) {
    setQuantityState(next);
    setChoices(current => autoFill(parts, next, current));
  }

  function update(partId: string, sizeId: string, change: Partial<OptionState>) {
    setChoices(current => {
      const part = { ...(current[partId] ?? {}) };
      part[sizeId] = { ...(part[sizeId] ?? EMPTY), ...change };
      return { ...current, [partId]: part };
    });
  }

  const remaining = (part: SellingDealPart) =>
    partNeeds(part, quantity) - Object.values(choices[part.id] ?? {}).reduce((total, state) => total + state.quantity, 0);
  const instructionProblems = parts.flatMap(part =>
    Object.values(choices[part.id] ?? {})
      .filter(state => state.quantity > 0)
      .map(state => instructionError(state.instruction))
      .filter((problem): problem is string => problem !== null),
  );
  const groupsOf = (part: SellingDealPart, sizeId: string) => part.options.find(option => option.size_id === sizeId)?.addon_group_ids ?? [];
  const rulesMet = parts.every(part =>
    Object.entries(choices[part.id] ?? {}).every(([sizeId, state]) => state.quantity <= 0 || addonRulesMet(index, groupsOf(part, sizeId), state.addonIds)),
  );
  const complete = parts.length > 0 && parts.every(part => remaining(part) === 0) && instructionProblems.length === 0 && rulesMet;

  function chosen(): CartDealPartEntry[] {
    const entries: CartDealPartEntry[] = [];
    for (const part of parts) {
      for (const option of part.options) {
        const state = choices[part.id]?.[option.size_id];
        if (!state || state.quantity <= 0) continue;
        entries.push({ partId: part.id, sizeId: option.size_id, quantity: state.quantity, addonIds: state.addonIds, instruction: state.instruction.trim() });
      }
    }
    return entries;
  }
  const total = menuLineTotal({ kind: 'DEAL', itemId: deal.id, quantity, parts: chosen() }, index) ?? 0n;

  function submit() {
    setTouched(true);
    if (!complete) return;
    onAdd({ quantity, parts: chosen() });
  }

  return (
    <Modal
      open
      size="medium"
      title={deal.name}
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-[15px] font-bold tabular-nums" data-testid="sheet-total">
            {formatMoney(fromPaisa(total))}
          </span>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!complete}>
            {initial ? 'Save line' : 'Add'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Urdu className="block text-[18px] text-ink-secondary">{deal.name_ur}</Urdu>
        <div className="flex items-center gap-3">
          <span className="text-[13px] font-semibold text-ink">Deals</span>
          <Stepper value={quantity} min={1} max={LINE_QUANTITY_MAX} onChange={setQuantity} label="Number of deals" />
        </div>
        {parts.map(part => {
          const left = remaining(part);
          const needs = partNeeds(part, quantity);
          return (
            <fieldset key={part.id} className="flex flex-col gap-2 rounded-control border border-line p-3" data-testid={`deal-part-${part.id}`}>
              <legend className="px-1 text-[13.5px] font-bold text-ink">
                {part.label} <Urdu className="font-normal">{part.label_ur}</Urdu> · {needs}
              </legend>
              {part.kind === 'FIXED' ? (
                <p className="text-[14px] font-semibold text-ink">
                  {part.options[0] ? optionLabel(part.options[0]) : 'Not offered now'} ×{needs}
                  {part.options[0] ? <ExtraTag option={part.options[0]} /> : null}
                </p>
              ) : (
                <p className={`text-[12.5px] font-semibold ${left === 0 ? 'text-success-700' : 'text-warning-700'}`} role="status" data-testid="part-remaining">
                  {left === 0 ? 'All chosen' : left > 0 ? `Choose ${left} more` : `${-left} too many`}
                </p>
              )}
              {part.options.map(option => {
                const state = choices[part.id]?.[option.size_id] ?? EMPTY;
                const groups = addonGroupCounts(index, option.addon_group_ids, state.addonIds);
                return (
                  <div key={option.size_id} className="flex flex-col gap-2 border-t border-line pt-2 first:border-t-0 first:pt-0">
                    {part.kind === 'CHOICE' ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[14px] font-semibold text-ink">
                          {optionLabel(option)} <Urdu className="font-normal">{option.item_name_ur}</Urdu>
                          <ExtraTag option={option} />
                        </span>
                        <Stepper
                          value={state.quantity}
                          min={0}
                          max={state.quantity + Math.max(0, left)}
                          onChange={value => update(part.id, option.size_id, { quantity: value })}
                          label={`${part.label}: ${optionLabel(option)}`}
                        />
                      </div>
                    ) : null}
                    {state.quantity > 0
                      ? groups.map(({ group, addons, rule, chosen }) => (
                          <fieldset key={group.id} className="flex flex-col gap-2" data-testid={`addon-group-${part.id}-${option.size_id}-${group.id}`}>
                            <AddonGroupRuleLegend name={group.name} rule={rule} chosen={chosen} />
                            <div className="flex flex-wrap gap-2">
                              {addons.map(addon => (
                                <TouchButton
                                  key={addon.id}
                                  pressed={state.addonIds.includes(addon.id)}
                                  disabled={!canPickAddon(index, option.addon_group_ids, state.addonIds, addon.id)}
                                  label={`${optionLabel(option)}: ${addon.name} + ${formatMoney(addon.price)}`}
                                  onClick={() => update(part.id, option.size_id, { addonIds: pickAddon(index, option.addon_group_ids, state.addonIds, addon.id) })}
                                >
                                  {addon.name} <span className="font-normal tabular-nums">+{formatMoney(addon.price)}</span>
                                  {addon.priced_by ? <GroupPriceMark name={addon.priced_by} className="ml-1" /> : null}
                                  {state.quantity > 1 ? <span className="font-normal"> ×{state.quantity}</span> : null}
                                </TouchButton>
                              ))}
                            </div>
                          </fieldset>
                        ))
                      : null}
                    {state.quantity > 0 ? (
                      <InstructionField
                        label={`Instruction: ${optionLabel(option)}`}
                        value={state.instruction}
                        onChange={value => update(part.id, option.size_id, { instruction: value })}
                        error={instructionError(state.instruction)}
                        notes={notes}
                      />
                    ) : null}
                  </div>
                );
              })}
              {touched && left !== 0 ? (
                <p role="alert" className="text-[12.5px] font-medium text-danger-600">
                  {part.label} needs exactly {needs}.
                </p>
              ) : null}
            </fieldset>
          );
        })}
        {parts.length === 0 ? <Badge tone="danger">This deal has no parts that can be sold now.</Badge> : null}
      </div>
    </Modal>
  );
}

/** Mahir 3.2 (D-5): "+Rs 100" (per unit) on an option with an extra amount; nothing for 0. */
function ExtraTag({ option }: { option: SellingDealPart['options'][number] }) {
  const extra = optionExtra(option);
  if (paisaOf(extra) <= 0n) return null;
  return <span className="ml-1.5 text-[13px] font-semibold tabular-nums text-warning-700">+{formatRs(extra)}</span>;
}
