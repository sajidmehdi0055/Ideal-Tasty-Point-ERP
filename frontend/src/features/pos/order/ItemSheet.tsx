import { useState } from 'react';
import { Button, Modal } from '../../../design-system/components';
import { formatMoney, toPaisa } from '../money';
import type { SellingItem } from '../types';
import {
  ADDONS_PER_LINE_MAX,
  INSTRUCTION_MAX_LENGTH,
  instructionError,
  LINE_QUANTITY_MAX,
  offeredAddons,
  paisaToMoney,
  type CartItemEntry,
  type MenuIndex,
} from './cart';
import { Stepper, TouchButton, Urdu } from './shared';

export type ItemChoice = Pick<CartItemEntry, 'sizeId' | 'addonIds' | 'instruction' | 'quantity'>;

/**
 * The item sheet (docs/engineering/pos-2-contract.md 11.2): size buttons,
 * add-on chips (each once, price shown), instruction (≤ 140, plain text),
 * quantity stepper, "Add". No request: everything comes from the cached menu.
 */
export function ItemSheet({
  item,
  index,
  initial,
  onAdd,
  onClose,
}: {
  item: SellingItem;
  index: MenuIndex;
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
  const groups = offeredAddons(index, item.addon_group_ids);
  const size = item.sizes.find(candidate => candidate.id === sizeId);
  const instructionProblem = instructionError(instruction);

  let unit = size ? (toPaisa(size.price) ?? 0n) : 0n;
  for (const id of addonIds) unit += toPaisa(index.addons.get(id)?.price ?? '0') ?? 0n;
  const total = paisaToMoney(unit * BigInt(quantity));

  function toggleAddon(id: string) {
    setAddonIds(current => (current.includes(id) ? current.filter(other => other !== id) : current.length >= ADDONS_PER_LINE_MAX ? current : [...current, id]));
  }

  function submit() {
    setTouched(true);
    if (!size || instructionProblem) return;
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
          </span>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!size}>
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
              {item.sizes.map(option => (
                <TouchButton key={option.id} pressed={option.id === sizeId} onClick={() => setSizeId(option.id)} label={`${option.name} ${formatMoney(option.price)}`}>
                  <span className="block">{option.name}</span>
                  <Urdu className="block text-[13px] font-normal">{option.name_ur}</Urdu>
                  <span className="block text-[13px] font-normal tabular-nums">{formatMoney(option.price)}</span>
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
        {groups.map(({ group, addons }) => (
          <fieldset key={group.id} className="flex flex-col gap-2">
            <legend className="mb-1 text-[13px] font-semibold text-ink">{group.name}</legend>
            <div className="flex flex-wrap gap-2">
              {addons.map(addon => (
                <TouchButton key={addon.id} pressed={addonIds.includes(addon.id)} onClick={() => toggleAddon(addon.id)} label={`${addon.name} + ${formatMoney(addon.price)}`}>
                  {addon.name} <span className="font-normal tabular-nums">+{formatMoney(addon.price)}</span>
                  <Urdu className="block text-[12.5px] font-normal">{addon.name_ur}</Urdu>
                </TouchButton>
              ))}
            </div>
          </fieldset>
        ))}
        <InstructionField value={instruction} onChange={setInstruction} error={instructionProblem} />
        <div className="flex items-center gap-3">
          <span className="text-[13px] font-semibold text-ink">Quantity</span>
          <Stepper value={quantity} min={1} max={LINE_QUANTITY_MAX} onChange={setQuantity} label="Quantity" />
        </div>
      </form>
    </Modal>
  );
}

/** Free text for the kitchen (O-24: ≤ 140 characters, no preset chips). */
export function InstructionField({
  value,
  onChange,
  error,
  label = 'Instruction for the kitchen',
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  label?: string;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
      {label}
      <input
        type="text"
        value={value}
        maxLength={INSTRUCTION_MAX_LENGTH + 20}
        placeholder="e.g. No onion"
        onChange={event => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        className="h-11 rounded-control border border-line-strong bg-canvas px-3 text-[14px] font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
      />
      <span className={`text-[11.5px] font-normal ${error ? 'text-danger-600' : 'text-ink-muted'}`}>
        {error ?? `${value.trim().length} / ${INSTRUCTION_MAX_LENGTH}`}
      </span>
    </label>
  );
}
