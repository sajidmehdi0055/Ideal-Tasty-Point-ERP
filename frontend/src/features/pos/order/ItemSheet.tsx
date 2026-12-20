import { useState } from 'react';
import { Button, Modal } from '../../../design-system/components';
import { formatMoney, fromPaisa, toPaisa } from '../money';
import type { ReadyNote, SellingItem } from '../types';
import {
  addonGroupCounts,
  addonRulesMet,
  canPickAddon,
  INSTRUCTION_MAX_LENGTH,
  instructionError,
  LINE_QUANTITY_MAX,
  pickAddon,
  remarkHasNote,
  toggleReadyNote,
  type CartItemEntry,
  type MenuIndex,
} from './cart';
import { AddonGroupRuleLegend, GroupPriceMark, Stepper, TouchButton, Urdu } from './shared';

export type ItemChoice = Pick<CartItemEntry, 'sizeId' | 'addonIds' | 'instruction' | 'quantity'>;

/**
 * The item sheet (docs/engineering/pos-2-contract.md 11.2): size buttons,
 * add-on chips (each once, price shown), instruction (≤ 140, plain text),
 * quantity stepper, "Add". No request: everything comes from the cached menu.
 * Mahir 1.5 (F-3): the active ready notes as tap buttons above the instruction.
 * Mahir 3.3 (D-3): each add-on group shows its rule ("lazmi" when min ≥ 1); a group at its max takes no more
 * ticks; "Add" waits until every group is within its rule (cart.ts `addonRulesMet`, the server's check).
 */
export function ItemSheet({
  item,
  index,
  notes = [],
  initial,
  onAdd,
  onClose,
}: {
  item: SellingItem;
  index: MenuIndex;
  /** Mahir 1.5 (5.1): the active ready notes (start data). */
  notes?: readonly ReadyNote[];
  /** Editing a cart line: its current choices. */
  initial?: ItemChoice | undefined;
  onAdd: (choice: ItemChoice) => void;
  onClose: () => void;
}) {
  const [sizeId, setSizeId] = useState(initial?.sizeId ?? (item.sizes.length === 1 ? (item.sizes[0]?.id ?? '') : ''));
  const [addonIds, setAddonIds] = useState<string[]>(initial?.addonIds ?? []);
  const [instruction, setInstruction] = useState(initial?.instruction ?? '');
  const [quantity, setQuantity] = useState(initial?.quantity ?? 1);
  const [touched, setTouched] = useState(false);
  const groups = addonGroupCounts(index, item.addon_group_ids, addonIds);
  const rulesMet = addonRulesMet(index, item.addon_group_ids, addonIds);
  // Mahir 3.6b (S-2, S-4): the sizes at the cart's prices (the index is the menu priced for the order type).
  const sizes = index.items.get(item.id)?.sizes ?? item.sizes;
  const size = sizes.find(candidate => candidate.id === sizeId);
  const instructionProblem = instructionError(instruction);

  let unit = size ? (toPaisa(size.price) ?? 0n) : 0n;
  for (const id of addonIds) unit += toPaisa(index.addons.get(id)?.price ?? '0') ?? 0n;
  const total = fromPaisa(unit * BigInt(quantity));

  function toggleAddon(id: string) {
    setAddonIds(current => pickAddon(index, item.addon_group_ids, current, id));
  }

  function submit() {
    setTouched(true);
    if (!size || instructionProblem || !rulesMet) return;
    onAdd({ sizeId, addonIds, instruction: instruction.trim(), quantity });
  }

  return (
    <Modal
      open
      size="medium"
      title={item.name}
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-[15px] font-bold tabular-nums" data-testid="sheet-total">
            {size ? formatMoney(total) : '—'}
            {size?.priced_by ? <GroupPriceMark name={size.priced_by} className="ml-2" /> : null}
          </span>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!size || !rulesMet}>
            {initial ? 'Save line' : 'Add'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={event => {
          event.preventDefault();
          submit();
        }}
      >
        <Urdu className="block text-[18px] text-ink-secondary">{item.name_ur}</Urdu>
        {item.sizes.length > 1 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-[13px] font-semibold text-ink">Size</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {sizes.map(option => (
                <TouchButton key={option.id} pressed={option.id === sizeId} onClick={() => setSizeId(option.id)} label={`${option.name} ${formatMoney(option.price)}`}>
                  <span className="block">{option.name}</span>
                  <Urdu className="block text-[13px] font-normal">{option.name_ur}</Urdu>
                  <span className="block text-[13px] font-normal tabular-nums">{formatMoney(option.price)}</span>
                  {option.priced_by ? <GroupPriceMark name={option.priced_by} /> : null}
                </TouchButton>
              ))}
            </div>
            {touched && !size ? (
              <p role="alert" className="text-[12.5px] font-medium text-danger-600">
                Choose a size.
              </p>
            ) : null}
          </fieldset>
        ) : null}
        {groups.map(({ group, addons, rule, chosen }) => (
          <fieldset key={group.id} className="flex flex-col gap-2" data-testid={`addon-group-${group.id}`}>
            <AddonGroupRuleLegend name={group.name} rule={rule} chosen={chosen} />
            <div className="flex flex-wrap gap-2">
              {addons.map(addon => (
                <TouchButton
                  key={addon.id}
                  pressed={addonIds.includes(addon.id)}
                  disabled={!canPickAddon(index, item.addon_group_ids, addonIds, addon.id)}
                  onClick={() => toggleAddon(addon.id)}
                  label={`${addon.name} + ${formatMoney(addon.price)}`}
                >
                  {addon.name} <span className="font-normal tabular-nums">+{formatMoney(addon.price)}</span>
                  {addon.priced_by ? <GroupPriceMark name={addon.priced_by} className="ml-1" /> : null}
                  <Urdu className="block text-[12.5px] font-normal">{addon.name_ur}</Urdu>
                </TouchButton>
              ))}
            </div>
          </fieldset>
        ))}
        <InstructionField value={instruction} onChange={setInstruction} error={instructionProblem} notes={notes} />
        <div className="flex items-center gap-3">
          <span className="text-[13px] font-semibold text-ink">Quantity</span>
          <Stepper value={quantity} min={1} max={LINE_QUANTITY_MAX} onChange={setQuantity} label="Quantity" />
        </div>
      </form>
    </Modal>
  );
}

/**
 * Free text for the kitchen (O-24: ≤ 140 characters, plain text). Mahir 1.5 (F-3, D-5): with `notes`, a row of
 * ready-note buttons above the box (note text, Urdu text under it); a button is on while its text is in the
 * remark, and a tap adds or removes it (`toggleReadyNote`). Also the kitchen remark of the Remarks window (F-6).
 */
export function InstructionField({
  value,
  onChange,
  error,
  label = 'Instruction for the kitchen',
  notes = [],
  placeholder = 'e.g. No onion',
  hint,
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  label?: string;
  notes?: readonly ReadyNote[];
  placeholder?: string;
  hint?: string | undefined;
}) {
  const [noteError, setNoteError] = useState<string | null>(null);
  const shownError = error ?? noteError;
  function tap(note: ReadyNote) {
    const result = toggleReadyNote(value, note.name);
    if ('error' in result) {
      setNoteError(result.error);
      return;
    }
    setNoteError(null);
    onChange(result.text);
  }
  const field = (
    <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
      {label}
      <input
        type="text"
        value={value}
        maxLength={INSTRUCTION_MAX_LENGTH + 20}
        placeholder={placeholder}
        onChange={event => {
          setNoteError(null);
          onChange(event.target.value);
        }}
        aria-invalid={shownError ? true : undefined}
        className="h-11 rounded-control border border-line-strong bg-canvas px-3 text-[14px] font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
      />
      <span className={`text-[11.5px] font-normal ${shownError ? 'text-danger-600' : 'text-ink-muted'}`} role={shownError ? 'alert' : undefined}>
        {shownError ?? `${value.trim().length} / ${INSTRUCTION_MAX_LENGTH}${hint ? ` · ${hint}` : ''}`}
      </span>
    </label>
  );
  if (notes.length === 0) return field;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Ready notes" data-testid="ready-notes">
        {notes.map(note => (
          <TouchButton
            key={note.id}
            pressed={remarkHasNote(value, note.name)}
            onClick={() => tap(note)}
            label={note.name}
            className="min-h-10! px-2.5! py-1! text-center text-[13px]!"
          >
            <span className="block">{note.name}</span>
            <Urdu className="block text-[12px] font-normal">{note.name_ur}</Urdu>
          </TouchButton>
        ))}
      </div>
      {field}
    </div>
  );
}
