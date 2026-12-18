import { useState, type FormEvent } from 'react';
import { Button, Modal } from '../../../design-system/components';
import { REMARKS_TEXT } from '../messages';
import type { ReadyNote } from '../types';
import { instructionError } from './cart';
import { InstructionField } from './ItemSheet';

/** The cart's order remarks (Mahir 1.5 D-6, D-7): typed text, trimmed when sent. */
export interface CartRemarks {
  kitchen: string;
  bill: string;
}

export const NO_REMARKS: CartRemarks = { kitchen: '', bill: '' };

/** True when either order remark has text. */
export function hasRemarks(remarks: CartRemarks): boolean {
  return remarks.kitchen.trim() !== '' || remarks.bill.trim() !== '';
}

/**
 * The cart's Remarks window (docs/engineering/mahir-1.5-remarks-contract.md F-6, approved Counter design):
 * "Kitchen remarks" — the ready-note buttons and free text (≤ 140; on every kitchen ticket of the order, the
 * kitchen slip and the order detail) — and "Bill remarks" — free text only (≤ 140; the bill / receipt and the
 * order detail, never the kitchen). Both are sent with the order and never change afterwards (D-8): while
 * adding items to a sent order the window only shows them (`readOnly`).
 */
export function RemarksDialog({
  initial,
  notes,
  readOnly = false,
  onSave,
  onClose,
}: {
  initial: CartRemarks;
  notes: readonly ReadyNote[];
  /** Add-items mode (F-7): the sent order's remarks, shown only. */
  readOnly?: boolean;
  onSave: (remarks: CartRemarks) => void;
  onClose: () => void;
}) {
  const [kitchen, setKitchen] = useState(initial.kitchen);
  const [bill, setBill] = useState(initial.bill);
  const kitchenProblem = instructionError(kitchen);
  const billProblem = instructionError(bill);
  const dirty = kitchen !== initial.kitchen || bill !== initial.bill;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (kitchenProblem || billProblem) return;
    onSave({ kitchen: kitchen.trim(), bill: bill.trim() });
  }

  if (readOnly) {
    return (
      <Modal
        open
        size="medium"
        title={REMARKS_TEXT.title}
        onClose={onClose}
        footer={
          <Button variant="secondary" onClick={onClose}>
            {REMARKS_TEXT.close}
          </Button>
        }
      >
        <div className="flex flex-col gap-3" data-testid="remarks-read-only">
          <p className="rounded-control bg-info-50 px-3 py-2 text-[13px] font-semibold text-info-700">{REMARKS_TEXT.fixed}</p>
          <RemarkText label={REMARKS_TEXT.kitchenLabel} text={initial.kitchen} testId="remarks-kitchen-text" />
          <RemarkText label={REMARKS_TEXT.billLabel} text={initial.bill} testId="remarks-bill-text" />
        </div>
      </Modal>
    );
  }

  const formId = 'cart-remarks-form';
  return (
    <Modal
      open
      size="medium"
      title={REMARKS_TEXT.title}
      onClose={onClose}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose}>
            {REMARKS_TEXT.cancel}
          </Button>
          <Button type="submit" form={formId}>
            {REMARKS_TEXT.save}
          </Button>
        </>
      )}
    >
      <form id={formId} noValidate onSubmit={submit} className="flex flex-col gap-4">
        <InstructionField
          label={REMARKS_TEXT.kitchenLabel}
          value={kitchen}
          onChange={setKitchen}
          error={kitchenProblem}
          notes={notes}
          hint={REMARKS_TEXT.privacy}
        />
        <InstructionField label={REMARKS_TEXT.billLabel} value={bill} onChange={setBill} error={billProblem} placeholder="" />
        <p className="text-[12.5px] text-ink-secondary" data-testid="remarks-hint">
          {REMARKS_TEXT.hint}
        </p>
      </form>
    </Modal>
  );
}

function RemarkText({ label, text, testId }: { label: string; text: string; testId: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[13px] font-semibold text-ink">{label}</span>
      <span className={`text-[14px] ${text ? 'text-ink' : 'text-ink-muted'}`} data-testid={testId}>
        {text || REMARKS_TEXT.none}
      </span>
    </div>
  );
}
