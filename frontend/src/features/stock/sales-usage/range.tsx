import { useState } from 'react';
import { Input } from '../../../design-system/components';
import { karachiDayKey } from '../../../lib/format';

/**
 * The date range of the POS-6 reports (pos-6-contract 7.1, 7.2, 11): "Today"
 * (00:00 Asia/Karachi → now), "7 days" (00:00 six days back → now) or a custom
 * day range of at most 31 days. The server takes ISO instants (`to − from` ≤
 * 31 days), so a preset's `to` is read again at every load ("now").
 */
export type RangePreset = 'TODAY' | 'WEEK' | 'CUSTOM';
export interface RangeChoice {
  preset: RangePreset;
  /** CUSTOM only: Asia/Karachi days, YYYY-MM-DD, both included. */
  fromDay: string;
  toDay: string;
}

export const MAX_RANGE_DAYS = 31;

const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Pure calendar arithmetic on YYYY-MM-DD (no time zone involved). */
export function addDays(day: string, days: number): string {
  const match = PLAIN_DATE.exec(day);
  if (!match) return day;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days)).toISOString().slice(0, 10);
}

/** 00:00 of a Karachi day as an ISO instant (Pakistan has no daylight saving: always +05:00). */
export function karachiDayStart(day: string): string {
  return new Date(`${day}T00:00:00+05:00`).toISOString();
}

export function presetRange(preset: RangePreset, now: Date = new Date()): RangeChoice {
  const today = karachiDayKey(now);
  return { preset, fromDay: preset === 'WEEK' ? addDays(today, -6) : today, toDay: today };
}

/** The `from` / `to` the server gets; null when a custom range is not valid (the reason in `error`). */
export function rangeQuery(choice: RangeChoice, now: Date = new Date()): { from: string; to: string } | { error: string } {
  if (choice.preset !== 'CUSTOM') {
    const fixed = presetRange(choice.preset, now);
    return { from: karachiDayStart(fixed.fromDay), to: now.toISOString() };
  }
  if (!choice.fromDay || !choice.toDay) return { error: 'Choose both days.' };
  if (choice.fromDay > choice.toDay) return { error: 'The first day must be on or before the last day.' };
  const from = karachiDayStart(choice.fromDay);
  const end = karachiDayStart(addDays(choice.toDay, 1));
  const to = end > now.toISOString() ? now.toISOString() : end;
  if (from >= to) return { error: 'The range starts in the future.' };
  if (Date.parse(to) - Date.parse(from) > MAX_RANGE_DAYS * 86_400_000) return { error: `Choose at most ${MAX_RANGE_DAYS} days.` };
  return { from, to };
}

const PRESETS: { id: RangePreset; label: string }[] = [
  { id: 'TODAY', label: 'Today' },
  { id: 'WEEK', label: '7 days' },
  { id: 'CUSTOM', label: 'Custom' },
];

/** Today · 7 days · Custom chips (the Recipes chip style), with two day fields for Custom. */
export function RangePicker({ value, onChange, error }: { value: RangeChoice; onChange: (next: RangeChoice) => void; error?: string | undefined }) {
  // Typed days are applied only once both are set (a half-typed range asks the server nothing).
  const [draft, setDraft] = useState(value);
  const pick = (preset: RangePreset) => {
    const next = preset === 'CUSTOM' ? { ...value, preset } : presetRange(preset);
    setDraft(next);
    onChange(next);
  };
  const edit = (patch: Partial<RangeChoice>) => {
    const next = { ...draft, ...patch, preset: 'CUSTOM' as const };
    setDraft(next);
    if (next.fromDay && next.toDay) onChange(next);
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div role="group" aria-label="Range" className="flex flex-wrap gap-1.5">
        {PRESETS.map(entry => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={value.preset === entry.id}
            onClick={() => pick(entry.id)}
            className={`min-h-9 rounded-full border px-3.5 text-[13px] font-semibold ${
              value.preset === entry.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
            }`}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {value.preset === 'CUSTOM' ? (
        <>
          <div className="w-[160px]">
            <Input label="From day" type="date" value={draft.fromDay} onChange={event => edit({ fromDay: event.target.value })} />
          </div>
          <div className="w-[160px]">
            <Input label="To day" type="date" value={draft.toDay} onChange={event => edit({ toDay: event.target.value })} error={error} />
          </div>
        </>
      ) : null}
    </div>
  );
}
