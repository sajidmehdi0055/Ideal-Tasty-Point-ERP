import { useState, type FormEvent } from 'react';
import { Button, Input, Modal, useToast } from '../../../design-system/components';
import { putOrderInDue } from '../api';
import { describePosError } from '../messages';
import { formatRs } from '../money';
import { orderHandle } from '../order/shared';
import type { PosOrderRow } from '../types';

/** What the window needs of an order: a list row, or the order detail (with its phone). */
export type DueTarget = Pick<PosOrderRow, 'id' | 'order_number' | 'order_type' | 'token_no' | 'table_name' | 'customer_name' | 'payment_state' | 'grand_total'> & {
  customer_phone?: string | null;
};

/**
 * UI Counter 7, the "Due" button (docs/engineering/ui-counter-7-due-order-contract.md; owner PKQ-338): the order waits in Due
 * orders until its customer pays. The customer's name is needed: the order's own, else typed here. An order out with a
 * rider leaves his account. No money moves here.
 */
export function DueDialog({ order, riderName, onSaved, onClose }: {
  order: DueTarget;
  riderName?: string | undefined;
  onSaved: (row: PosOrderRow) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const known = order.customer_name;
  const ready = Boolean(known ?? name.trim());

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      const { order: row } = await putOrderInDue(order.id, known ? {} : { customer_name: name.trim(), ...(phone.trim() ? { customer_phone: phone.trim() } : {}) });
      toast.success({ title: `${orderHandle(order)} Due orders mein hai`, detail: `${row.customer_name ?? ''} · ${formatRs(row.grand_total)}` });
      onSaved(row);
    } catch (error) {
      setProblem(describePosError(error));
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title="Due order"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="due-form" disabled={!ready} loading={saving}>
            Due mein daalein
          </Button>
        </>
      }
    >
      <form id="due-form" onSubmit={event => void save(event)} className="flex flex-col gap-3">
        <p className="flex items-baseline justify-between gap-3 rounded-control bg-canvas-sunken px-3 py-2">
          <span className="font-semibold text-ink-secondary">
            {orderHandle(order)} · #{order.order_number}
          </span>
          <span className="text-[20px] font-extrabold tabular-nums text-ink">{formatRs(order.grand_total)}</span>
        </p>
        {known ? (
          <p className="text-[14px] font-bold text-ink" data-testid="due-customer">
            {known}
            {order.customer_phone ? <span className="font-medium text-ink-secondary"> · {order.customer_phone}</span> : null}
          </p>
        ) : (
          <>
            <Input label="Customer ka naam" required maxLength={60} value={name} onChange={event => setName(event.target.value)} autoFocus autoComplete="off" />
            <Input label="Phone (marzi se)" inputMode="tel" maxLength={20} value={phone} onChange={event => setPhone(event.target.value)} autoComplete="off" />
          </>
        )}
        {order.payment_state === 'WITH_RIDER' ? (
          <p className="rounded-control bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700">
            Yeh order {riderName ? `rider ${riderName}` : 'rider'} ke paas hai. Due karne se {formatRs(order.grand_total)} us ke zimme se utar jayenge; ab yeh customer ke zimme hain.
          </p>
        ) : null}
        <p className="text-[12.5px] text-ink-secondary">Paisa abhi nahi liya ja raha. Order Due orders mein rahega jab tak paisa na mile, din band ho jaye tab bhi.</p>
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
