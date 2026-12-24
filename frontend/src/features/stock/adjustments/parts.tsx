import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Badge, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { approveAdjustment, getAdjustment, listAdjustmentReasons, rejectAdjustment } from './api';
import { describeAdjustmentError, DIRECTION_TEXT, DIRECTIONS, STATUS_CHIP } from './messages';
import type { AdjustmentDocument, AdjustmentReason, AdjustmentStatus, Direction } from './types';

/** "− kam" red, "+ zyada" green (design); the text always says the direction. */
export function DirectionTag({ direction }: { direction: Direction }) {
  return <span className={`font-bold ${direction === 'DOWN' ? 'text-danger-700' : 'text-success-700'}`}>{DIRECTION_TEXT[direction]}</span>;
}

export function StatusChip({ status }: { status: AdjustmentStatus }) {
  const chip = STATUS_CHIP[status];
  return <Badge tone={chip.tone}>{chip.label}</Badge>;
}

/** A row of choice buttons as in the design (pressed = chosen): the list's "Dikhayein" and a line's "Taraf". */
export function PressedGroup<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  compact = false,
}: {
  label: string;
  value: T | null;
  options: readonly { id: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(option => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          disabled={disabled}
          onClick={() => onChange(option.id)}
          className={`${compact ? 'h-10 px-2.5 text-[12.5px]' : 'min-h-10 px-4 text-[13px]'} whitespace-nowrap rounded-control border font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
            value === option.id ? 'border-action bg-info-50 text-info-700' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** "Taraf": kam or zyada. */
export function DirectionToggle({ labels, ...rest }: { value: Direction | null; onChange: (direction: Direction) => void; labels: Record<Direction, string>; disabled?: boolean; compact?: boolean }) {
  return <PressedGroup label="Taraf" options={DIRECTIONS.map(direction => ({ id: direction, label: labels[direction] }))} {...rest} />;
}

export type ReasonsLoad = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; reasons: AdjustmentReason[] };

/** `GET /reasons` (open ones; `includeClosed` for filters and the settings page). */
export function useAdjustmentReasons(includeClosed = false) {
  const [state, setState] = useState<ReasonsLoad>({ status: 'loading' });
  const [token, setToken] = useState(0);
  useEffect(() => {
    let ignore = false;
    listAdjustmentReasons(includeClosed).then(
      reasons => {
        if (!ignore) setState({ status: 'live', reasons });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeAdjustmentError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [includeClosed, token]);
  const retry = useCallback(() => setToken(value => value + 1), []);
  const patch = useCallback((update: (reasons: AdjustmentReason[]) => AdjustmentReason[]) => {
    setState(current => (current.status === 'live' ? { status: 'live', reasons: update(current.reasons) } : current));
  }, []);
  return { state, retry, patch };
}

/**
 * OK / Radd (contract 5): one `Idempotency-Key` per decision, kept for a Retry
 * of the same decision. `409 ADJUSTMENT_ALREADY_DECIDED` (someone decided
 * first) reads the document again and says so; it resolves like a decision.
 * Other errors are thrown to the caller (a failed approval stays PENDING, D-3).
 */
export function useAdjustmentDecision(onDecided: (document: AdjustmentDocument) => void) {
  const toast = useToast();
  const keys = useRef(new Map<string, string>());
  const decidedRef = useRef(onDecided);
  useLayoutEffect(() => {
    decidedRef.current = onDecided;
  });

  return useCallback(
    async (document: Pick<AdjustmentDocument, 'id' | 'number'>, rejectReason?: string): Promise<void> => {
      const slot = `${document.id}:${rejectReason === undefined ? 'APPROVE' : `REJECT:${rejectReason}`}`;
      const key = keys.current.get(slot) ?? newIdempotencyKey();
      keys.current.set(slot, key);
      try {
        const saved = rejectReason === undefined ? await approveAdjustment(document.id, key) : await rejectAdjustment(document.id, rejectReason, key);
        keys.current.delete(slot);
        decidedRef.current(saved);
        toast.success({
          title: `${saved.number} ${saved.status === 'POSTED' ? 'lag gaya' : 'radd'}`,
          detail: saved.status === 'POSTED' ? 'Stock badal gaya.' : 'Stock nahi badla.',
        });
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'ADJUSTMENT_ALREADY_DECIDED') throw error;
        keys.current.delete(slot);
        void getAdjustment(document.id).then(fresh => decidedRef.current(fresh), () => {});
        toast.error({ title: 'Already decided', detail: describeAdjustmentError(error) });
      }
    },
    [toast],
  );
}
