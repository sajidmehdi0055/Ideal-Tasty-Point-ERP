import { useCallback, useState, type ReactNode } from 'react';
import { Button, Modal, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { markOrderDone } from '../api';
import { describePosError } from '../messages';
import type { NotReadyTicket, PosOrder } from '../types';

/**
 * Hand-over (docs/engineering/pos-2-contract.md 6.7, 12.2, R-39; owner
 * CONFIRMED 2026-12-11): "Done" asks the server first; when some tickets are
 * not Ready the cashier confirms "Pizza is not marked Ready. Hand over
 * anyway?" — those items then count as Ready, recorded in the cashier's name
 * ("Woh cheezen tab 'Tayyar' maani jayengi") — and Done is sent again with
 * `confirm_not_ready: true`.
 */
export interface HandOverTarget {
  id: string;
  label: string;
}

interface Phase {
  target: HandOverTarget;
  /** Set once the server said some tickets are not Ready: the confirmation is shown. */
  tickets: NotReadyTicket[] | null;
  sending: boolean;
  error?: string;
}

function notReadyTickets(error: ApiError): NotReadyTicket[] {
  const tickets = error.details?.tickets;
  return Array.isArray(tickets) ? (tickets as NotReadyTicket[]) : [];
}

/** "Pizza", "Pizza and Cold drinks", "Pizza, Juice and Cold drinks". */
export function departmentList(tickets: readonly NotReadyTicket[]): string {
  const names = [...new Set(tickets.map(ticket => ticket.department_name))];
  if (names.length <= 1) return names[0] ?? 'Some items';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function useHandOver(onDone: (order: PosOrder) => void): {
  start: (target: HandOverTarget) => void;
  busyId: string | null;
  dialog: ReactNode;
} {
  const toast = useToast();
  const [phase, setPhase] = useState<Phase | null>(null);

  const send = useCallback(
    async (target: HandOverTarget, confirmed: boolean) => {
      setPhase(current => ({ target, tickets: confirmed ? (current?.tickets ?? []) : null, sending: true }));
      try {
        const order = await markOrderDone(target.id, confirmed ? { confirm_not_ready: true } : {});
        setPhase(null);
        onDone(order);
        toast.success({ title: 'Handed over', detail: `${target.label} is Done.` });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'ORDER_NOT_READY') {
          setPhase({ target, tickets: notReadyTickets(error), sending: false });
          return;
        }
        if (confirmed) {
          setPhase(current => (current ? { ...current, sending: false, error: describePosError(error) } : current));
          return;
        }
        setPhase(null);
        toast.error({ title: `Couldn't mark ${target.label} Done`, detail: describePosError(error) });
      }
    },
    [onDone, toast],
  );

  const start = useCallback((target: HandOverTarget) => void send(target, false), [send]);
  const tickets = phase?.tickets ?? [];
  const several = new Set(tickets.map(ticket => ticket.department_name)).size > 1;

  const dialog = phase && phase.tickets !== null ? (
    <Modal
      open
      size="small"
      title="Hand over anyway?"
      onClose={() => setPhase(null)}
      dismissible={!phase.sending}
      footer={
        <>
          <Button variant="secondary" onClick={() => setPhase(null)} disabled={phase.sending}>
            Not yet
          </Button>
          <Button onClick={() => void send(phase.target, true)} loading={phase.sending}>
            Hand over
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13.5px] text-ink-secondary" data-testid="hand-over-confirm">
        <p className="text-[15px] font-semibold text-ink">
          {departmentList(tickets)} {several ? 'are' : 'is'} not marked Ready. Hand over {phase.target.label} anyway?
        </p>
        {tickets.length > 0 ? (
          <ul className="list-disc pl-5">
            {tickets.map(ticket => (
              <li key={ticket.id}>
                {ticket.department_name}
                {ticket.batch_no > 1 ? ' (added items)' : ''}: {ticket.lines_not_ready} {ticket.lines_not_ready === 1 ? 'item' : 'items'} not Ready
              </li>
            ))}
          </ul>
        ) : null}
        <p>
          Those items will count as Ready now, recorded in your name. <span lang="ur-Latn">Woh cheezen tab &lsquo;Tayyar&rsquo; maani jayengi.</span>
        </p>
        {phase.error ? (
          <p role="alert" className="font-medium text-danger-700">
            {phase.error}
          </p>
        ) : null}
      </div>
    </Modal>
  ) : null;

  return { start, busyId: phase?.sending ? phase.target.id : null, dialog };
}
