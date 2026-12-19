import { Button, Input } from '../../../design-system/components';
import { ClockIcon } from '../../../design-system/icons';
import { crossesMidnight, DAY_SHORT, isClockTime, ISO_DAYS, timingText, type SellTiming } from '../timing';

/**
 * Mahir 3.4 food timing (docs/engineering/mahir-3.4-food-timing-contract.md D-1, D-4): the "Timing" fields of the
 * category form, the item form and the deal form / wizard — off = "Hamesha" (no timing, sold all the time); on =
 * the days (Mon … Sun, "Sab din") and the from / to times. One window per record (contract 5).
 */
export interface TimingDraft {
  on: boolean;
  days: number[];
  from: string;
  to: string;
}

export const TIMING_OFF: TimingDraft = { on: false, days: [...ISO_DAYS], from: '', to: '' };

export function timingDraftOf(timing: SellTiming | null | undefined): TimingDraft {
  return timing ? { on: true, days: [...timing.days].sort((a, b) => a - b), from: timing.from, to: timing.to } : TIMING_OFF;
}

/** The timing to send: null when off (call only when `timingDraftError` is null). */
export function timingFromDraft(draft: TimingDraft): SellTiming | null {
  return draft.on ? { days: [...draft.days].sort((a, b) => a - b), from: draft.from, to: draft.to } : null;
}

/** Why the draft cannot be saved (null = it can): at least one day, both times HH:MM. */
export function timingDraftError(draft: TimingDraft): string | null {
  if (!draft.on) return null;
  if (draft.days.length === 0) return 'Kam se kam aik din chunein.';
  if (!isClockTime(draft.from) || !isClockTime(draft.to)) return 'Se aur Tak ka waqt likhein (24 ghante wala, jaise 07:00).';
  return null;
}

/** A small clock badge with the window ("07:00–11:30"), e.g. on the category list. */
export function TimingBadge({ timing }: { timing: SellTiming | null | undefined }) {
  if (!timing) return null;
  const text = timingText(timing);
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-info-50 px-1.5 text-[11px] font-semibold text-info-700" title={`Timing: ${text}`} data-testid="timing-badge">
      <ClockIcon className="h-3 w-3" />
      {text}
    </span>
  );
}

export function TimingFields({
  value,
  onChange,
  inherited = null,
  error = null,
  readOnly = false,
}: {
  value: TimingDraft;
  onChange: (next: TimingDraft) => void;
  /** An item's / deal's category timing: it applies while the item has none of its own (D-2). */
  inherited?: SellTiming | null;
  /** Shown after a Save attempt (`timingDraftError`). */
  error?: string | null;
  readOnly?: boolean;
}) {
  const change = (patch: Partial<TimingDraft>) => onChange({ ...value, ...patch });
  const toggleDay = (day: number) => change({ days: value.days.includes(day) ? value.days.filter(entry => entry !== day) : [...value.days, day].sort((a, b) => a - b) });
  const times = isClockTime(value.from) && isClockTime(value.to);
  return (
    <fieldset className="flex flex-col gap-3" data-testid="timing-fields">
      <legend className="sr-only">Timing</legend>
      <button
        type="button"
        role="switch"
        aria-checked={value.on}
        aria-label="Timing"
        disabled={readOnly}
        onClick={() => onChange(value.on ? { ...value, on: false } : { ...value, on: true, days: value.days.length > 0 ? value.days : [...ISO_DAYS] })}
        className="inline-flex min-h-9 items-center gap-2.5 self-start rounded-full border border-line bg-canvas py-0 pl-1.5 pr-3 text-[13px] font-semibold text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60"
      >
        <span aria-hidden="true" className={`relative h-5 w-9 rounded-full transition-colors ${value.on ? 'bg-action' : 'bg-line-strong'}`}>
          <span className={`absolute top-[3px] h-[14px] w-[14px] rounded-full bg-white transition-all ${value.on ? 'left-[19px]' : 'left-[3px]'}`} />
        </span>
        {value.on ? 'Sirf in dinon aur waqt' : 'Hamesha (har din, har waqt)'}
      </button>
      {!value.on && inherited ? (
        <p className="text-[12.5px] text-ink-secondary" data-testid="timing-inherited">
          Category ka waqt lagta hai: <b className="text-ink">{timingText(inherited)}</b>. Apna waqt lagane se category ka waqt is par nahi lagega.
        </p>
      ) : null}
      {value.on ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Din">
            {ISO_DAYS.map(day => {
              const on = value.days.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  disabled={readOnly}
                  onClick={() => toggleDay(day)}
                  className={`h-9 min-w-[44px] rounded-control px-2 text-[13px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60 ${
                    on ? 'bg-action text-on-action' : 'bg-canvas-sunken text-ink-secondary hover:bg-canvas-hover'
                  }`}
                >
                  {DAY_SHORT[day]}
                </button>
              );
            })}
            <Button size="xs" variant="ghost" disabled={readOnly || value.days.length === 7} onClick={() => change({ days: [...ISO_DAYS] })}>
              Sab din
            </Button>
          </div>
          <div className="grid max-w-[360px] grid-cols-2 gap-3">
            <Input label="Se" type="time" step={60} value={value.from} disabled={readOnly} onChange={event => change({ from: event.target.value.slice(0, 5) })} />
            <Input label="Tak" type="time" step={60} value={value.to} disabled={readOnly} onChange={event => change({ to: event.target.value.slice(0, 5) })} />
          </div>
          {times && value.from === value.to ? (
            <p className="text-[12.5px] text-ink-secondary" data-testid="timing-hint">
              Se aur Tak barabar: chune hue dinon mein poora din.
            </p>
          ) : null}
          {times && crossesMidnight(value) ? (
            <p className="text-[12.5px] text-ink-secondary" data-testid="timing-hint">
              Yeh waqt raat 12 baje ke baad tak jata hai aur shuru wale din ka hissa hai: jaise Fri chuna to Friday {value.from} se Saturday {value.to} se pehle tak.
            </p>
          ) : null}
          {inherited ? <p className="text-[12.5px] text-ink-muted">Category ka waqt ({timingText(inherited)}) is par nahi lagega; yahi waqt lagega.</p> : null}
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-[12.5px] font-medium text-danger-700">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
