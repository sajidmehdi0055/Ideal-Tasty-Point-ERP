import { useRef, useState } from 'react';
import { useToast } from '../../../design-system/components';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { markHandoverDelivered } from '../api';
import { describeDeliveredError } from '../messages';
import { retryable } from '../order/send-utils';
import type { RiderHandover } from '../types';

/**
 * Mahir parity 2.8 "Delivered" (docs/engineering/mahir-2-order-lists-contract.md 5, owner answer 4), shared by the
 * Dispatcher and the Delivery list: one POST per hand-over with its own Idempotency-Key (kept for a retry of the same
 * hand-over, dropped after an answer). Changes no money. A refusal (409 HANDOVER_ALREADY_DELIVERED / HANDOVER_NOT_OUT)
 * is shown as a toast and `onDone` is not called.
 */
export function useMarkDelivered(onDone: (handover: RiderHandover) => void): {
  busyId: string | null;
  mark: (handoverId: string, label: string) => Promise<void>;
} {
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());

  async function mark(handoverId: string, label: string) {
    let key = keys.current.get(handoverId);
    if (!key) {
      key = newIdempotencyKey();
      keys.current.set(handoverId, key);
    }
    setBusyId(handoverId);
    try {
      const answer = await markHandoverDelivered(handoverId, key);
      keys.current.delete(handoverId);
      onDone(answer.handover);
      toast.success({ title: `${label} delivered` });
    } catch (error) {
      // A network failure keeps the key: pressing again repeats the same request once (never twice).
      if (!retryable(error)) keys.current.delete(handoverId);
      toast.error({ title: `Couldn't mark ${label} delivered`, detail: describeDeliveredError(error) });
    } finally {
      setBusyId(null);
    }
  }

  return { busyId, mark };
}

/** The phone's digits for a `tel:` link ("+" kept), or null when there is no number. */
export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^0-9+]/g, '');
  return digits.replace(/\+/g, '').length >= 5 ? `tel:${digits}` : null;
}

/**
 * The WhatsApp link of a Pakistani mobile number (https://wa.me/923001234567, no message text): 03xx-xxxxxxx,
 * 3xx-xxxxxxx, 92 3xx… and +92 / 0092 forms. Null for any other number (the button is hidden).
 */
export function whatsappHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/[^0-9]/g, '');
  if (digits.startsWith('0092')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('03')) digits = `92${digits.slice(1)}`;
  else if (digits.length === 10 && digits.startsWith('3')) digits = `92${digits}`;
  return digits.length === 12 && digits.startsWith('923') ? `https://wa.me/${digits}` : null;
}
