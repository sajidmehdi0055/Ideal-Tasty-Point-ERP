import { useEffect, useState } from 'react';
import { Button, Modal, Select } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { describeStockError } from '../../stock/format';
import { listPurchasers } from '../../purchaser/api';
import { PO_PURCHASER_TEXT } from '../../purchaser/messages';
import type { PurchaserOption } from '../../purchaser/types';
import { assignPurchaseOrder } from '../api';
import type { PurchaseOrderView } from '../types';

export type PurchaserOptionsState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; options: PurchaserOption[] };

/** The active purchasers of the branch (pur-1-contract 8.14, po.assign), read when `enabled`. */
export function usePurchaserOptions(enabled: boolean): { state: PurchaserOptionsState; retry: () => void } {
  const [state, setState] = useState<PurchaserOptionsState>({ status: 'loading' });
  const [token, setToken] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let ignore = false;
    listPurchasers()
      .then(options => {
        if (!ignore) setState({ status: 'live', options });
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [enabled, token]);
  return { state, retry: () => setToken(value => value + 1) };
}

/** "Aslam · 3 open orders" for the picker. */
export function purchaserOptionLabel(option: PurchaserOption): string {
  return `${option.display_name} · ${PO_PURCHASER_TEXT.openCount(option.open_po_count)}`;
}

export function describeAssignError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'PURCHASER_NOT_ASSIGNABLE') return PO_PURCHASER_TEXT.notAssignable;
    if (error.code === 'PO_NOT_OPEN') return PO_PURCHASER_TEXT.poNotOpen;
  }
  return describeStockError(error);
}

/**
 * Assign / change the purchaser of an open PO (pur-1-contract 9.1, 13.7; po.assign),
 * or — with `remove` — confirm removing him.
 */
export function AssignPurchaserDialog({
  order,
  remove = false,
  onDone,
  onClose,
}: {
  order: PurchaseOrderView;
  remove?: boolean;
  onDone: (updated: PurchaseOrderView, message: string) => void;
  onClose: () => void;
}) {
  const options = usePurchaserOptions(!remove);
  const [chosen, setChosen] = useState(order.assigned_purchaser_id ?? '');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const currentName = order.assigned_purchaser_name ?? '';

  async function save() {
    const target = remove ? null : chosen;
    if (!remove && !target) {
      setError('Choose a purchaser.');
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const updated = await assignPurchaseOrder(order.id, target);
      const name = updated.assigned_purchaser_name ?? (options.state.status === 'live' ? options.state.options.find(option => option.id === target)?.display_name : undefined) ?? '';
      onDone(updated, target ? PO_PURCHASER_TEXT.assigned(order.po_number, name) : PO_PURCHASER_TEXT.removed(order.po_number));
    } catch (failure) {
      setSaving(false);
      setError(describeAssignError(failure));
    }
  }

  const list = options.state.status === 'live' ? options.state.options : [];
  return (
    <Modal
      open
      title={remove ? PO_PURCHASER_TEXT.removeTitle(order.po_number, currentName) : PO_PURCHASER_TEXT.assignTitle(order.po_number)}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant={remove ? 'danger' : 'primary'} loading={saving} onClick={() => void save()}>
            {remove ? PO_PURCHASER_TEXT.removeConfirm : PO_PURCHASER_TEXT.save}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {remove ? (
          <p className="text-[13.5px] text-ink-secondary">{PO_PURCHASER_TEXT.removeHint}</p>
        ) : options.state.status === 'error' ? (
          <p role="alert" className="flex items-center justify-between gap-2 text-[13px] text-danger-700">
            {options.state.message}
            <button type="button" className="font-semibold hover:underline" onClick={options.retry}>
              Retry
            </button>
          </p>
        ) : options.state.status === 'live' && list.length === 0 ? (
          <p className="text-[13px] text-ink-muted">{PO_PURCHASER_TEXT.noPurchasers}</p>
        ) : (
          <Select
            label={PO_PURCHASER_TEXT.pick}
            placeholder={options.state.status === 'loading' ? 'Loading…' : PO_PURCHASER_TEXT.pickPlaceholder}
            options={list.map(option => ({ value: option.id, label: purchaserOptionLabel(option) }))}
            value={chosen}
            onChange={event => {
              setChosen(event.target.value);
              setError(undefined);
            }}
            disabled={saving || options.state.status !== 'live'}
          />
        )}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
