import { formatRs } from '../../platform/text/money.js';
import type { ActivityLogRow, Change, ChangeKind, IdsByEntity, Json, NameRow, NamesByEntity } from './activity-types.js';

/** What stands where a record of another branch, or one that is gone, would be named (contract 11). */
export const NAME_MISSING = '(naam nahi mila)';
/** A value that was there and is empty now. */
export const EMPTY = 'Khali';
export const HIDDEN_CHANGED = 'Badla gaya';
/** Contract 5.2: at most this many lines of a nested list, then "aur N". */
export const LIST_MAX = 20;
const TEXT_MAX = 300;

export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
export const rowsOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
/** A string or a number as text; anything else (an object, a list, a yes / no) is never text. */
export const scalar = (value: unknown): string | null =>
  (typeof value === 'string' && value.trim() !== '' ? value : typeof value === 'number' ? String(value) : null);
const at = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((x, key) => (isObject(x) ? x[key] : undefined), value);

const DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/;
/** "Rs 1,350"; null when the value is not an amount. */
export function rsText(value: unknown): string | null {
  const text = scalar(value);
  return text !== null && DECIMAL.test(text) ? formatRs(text) : null;
}
/** "2.500000" + "kg" as "2.5 kg". */
export function qtyText(value: unknown, unit?: string | null): string | null {
  const text = scalar(value);
  if (text === null || !DECIMAL.test(text)) return null;
  const plain = text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
  return unit ? `${plain} ${unit}` : plain;
}
const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric' });
const CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', hour: 'numeric', minute: '2-digit', hour12: true });
/** "30 Dec 2026" for a plain date, "30 Dec 2026, 3:36 PM" for a moment (Karachi). */
export function dateText(value: unknown): string | null {
  const text = scalar(value);
  if (text === null) return null;
  const plain = /^\d{4}-\d{2}-\d{2}$/.test(text);
  const date = new Date(plain ? `${text}T12:00:00+05:00` : text);
  if (Number.isNaN(date.getTime())) return null;
  return plain ? DAY.format(date) : `${DAY.format(date)}, ${CLOCK.format(date).replaceAll('\u202f', ' ')}`;
}

/** Decimal strings as millionths, for "before = after − quantity"; null when one is not a number. */
export function addQty(a: unknown, b: unknown, sign: 1 | -1): string | null {
  const [x, y] = [scalar(a), scalar(b)];
  if (x === null || y === null || !DECIMAL.test(x) || !DECIMAL.test(y)) return null;
  const units = (text: string) => {
    const [whole = '0', fraction = ''] = text.replace('-', '').split('.');
    const value = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0').slice(0, 6));
    return text.startsWith('-') ? -value : value;
  };
  const sum = units(x) + BigInt(sign) * units(y);
  const abs = sum < 0n ? -sum : sum;
  return `${sum < 0n ? '-' : ''}${abs / 1_000_000n}.${String(abs % 1_000_000n).padStart(6, '0')}`;
}

/**
 * Collects the names a page needs. The same pure functions run twice: first with nothing found (every name they ask
 * for is noted), then with the names read. No list of "which id is of which record" has to be kept beside them.
 */
export class Names {
  private readonly asked = new Map<string, Set<string>>();
  constructor(private readonly found: NamesByEntity = {}) {}
  get(entity: string, id: string): NameRow | undefined {
    const row = this.found[entity]?.get(id);
    if (!this.found[entity] || !row) {
      if (!this.asked.has(entity)) this.asked.set(entity, new Set());
      this.asked.get(entity)!.add(id);
    }
    return row;
  }
  /** Every id asked for and not found, per entity. */
  missing(): IdsByEntity {
    return Object.fromEntries([...this.asked].map(([entity, ids]) => [entity, [...ids]]));
  }
}

/** One audit row as the sentence functions read it: values by path, names by id; nothing here reaches the answer raw. */
export class RowView {
  readonly a: Json;
  readonly b: Json;
  constructor(readonly row: ActivityLogRow, private readonly names: Names) {
    this.a = isObject(row.after_data) ? row.after_data : {};
    this.b = isObject(row.before_data) ? row.before_data : {};
  }
  after(path: string): unknown { return at(this.a, path); }
  before(path: string): unknown { return at(this.b, path); }
  text(path: string): string | null { return scalar(this.after(path)) ?? scalar(this.before(path)); }
  rs(path: string): string { return rsText(this.after(path)) ?? 'Rs ?'; }
  info(entity: string, id: unknown): NameRow | null {
    const key = scalar(id);
    return key === null ? null : this.names.get(entity, key) ?? null;
  }
  /** The name of a record, NAME_MISSING when it cannot be read; null when the row names no record. */
  name(entity: string, id: unknown, field = 'name'): string | null {
    const key = scalar(id);
    return key === null ? null : this.names.get(entity, key)?.[field] ?? NAME_MISSING;
  }
  person(id: unknown): string | null { return this.name('person', id); }
  /** The name of the record the row is about. */
  self(entity: string, field = 'name'): string { return this.name(entity, this.row.entity_id, field) ?? NAME_MISSING; }
  /** True when the person of `id` is the one who did the work. */
  isActor(id: unknown): boolean { return scalar(id) === this.row.actor_id; }
  itemUnit(id: unknown): string | null { return this.info('item', id)?.unit ?? null; }
}

interface FieldBase { label: string }
/** A value by its key (a path with dots for a nested one). `always`: shown also when it did not change (after only). */
export interface ValueField extends FieldBase {
  key: string; kind: ChangeKind; entity?: string; words?: Readonly<Record<string, string>>; always?: boolean;
}
/** A nested list with its own small map; `by` pairs the lines before and after (unchanged ones are left out). */
export interface ListField {
  list: string; kind: ChangeKind; keep?: (line: Json) => boolean; by?: (line: Json) => string | null;
  label: (line: Json, x: RowView) => string; value: (line: Json, x: RowView) => string | null;
  /** What tells whether a line changed, when `value` is a shortened text. */
  whole?: (line: Json) => string; from?: (line: Json, x: RowView) => string | null;
}
/**
 * A list of which one line may give several fields (an adjustment: the stock and the reason). It is never cut here: as
 * many whole lines are shown as fit in LIST_MAX fields, and "aur N" counts the lines that are left, not their fields.
 */
export interface EachField { each: (x: RowView) => Json[]; show: (line: Json, x: RowView) => Change[] }
/** A value worked out from what is recorded (contract 9: the day's cash, a login that is locked). Never cut in a map: changesOf counts what is left. */
export interface DerivedField { derive: (x: RowView) => Change[] }
export type Field = ValueField | ListField | EachField | DerivedField;

export interface ActionEntry {
  /** The sentence without the name of the person. */
  text: (x: RowView) => string;
  where?: (x: RowView) => string | null;
  order?: (x: RowView) => string | null;
  fields: readonly Field[];
  /** The audit row holds only the changed keys, so a hidden key on both sides did change. */
  partial?: boolean;
}

const f = (kind: ChangeKind) => (key: string, label: string, extra: Partial<ValueField> = {}): ValueField => ({ key, label, kind, ...extra });
export const rs = f('rs');
export const qty = f('qty');
export const words = (key: string, label: string, map: Readonly<Record<string, string>>, extra: Partial<ValueField> = {}): ValueField =>
  ({ key, label, kind: 'text', words: map, ...extra });
export const txt = f('text');
export const yesNo = f('yes_no');
export const date = f('date_time');
export const hidden = f('hidden');
export const named = (key: string, label: string, entity: string, extra: Partial<ValueField> = {}): ValueField => ({ key, label, kind: 'name', entity, ...extra });

/** A new setup record: "ne naya rider Bilal banaya" (`naya` agrees with the word). */
export const created = (what: string, fields: readonly Field[], naya: 'naya' | 'nayi' = 'naya', key = 'name'): ActionEntry => ({
  text: x => `ne ${naya} ${what} ${x.text(key) ?? NAME_MISSING} ${naya === 'naya' ? 'banaya' : 'banayi'}`, fields,
});
/** A changed setup record, named by its audit row (a whole row) as it is after the change. */
export const changed = (what: string, fields: readonly Field[], badla: 'badla' | 'badli' = 'badla', key = 'name'): ActionEntry => ({
  text: x => `ne ${what} ${x.text(key) ?? NAME_MISSING} ${badla}`, fields,
});

function show(field: ValueField, value: unknown, x: RowView): string | null {
  if (value === undefined || value === null) return null;
  switch (field.kind) {
    case 'rs': return rsText(value);
    case 'qty': return qtyText(value);
    case 'yes_no': return typeof value === 'boolean' ? (value ? 'Haan' : 'Nahi') : null;
    case 'date_time': return dateText(value);
    case 'name': return x.name(field.entity!, value);
    case 'hidden': return HIDDEN_CHANGED;
    case 'text': {
      const text = scalar(value);
      if (text === null) return null;
      const shown = field.words?.[text] ?? text;
      return shown.length > TEXT_MAX ? `${shown.slice(0, TEXT_MAX)}…` : shown;
    }
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function valueChange(field: ValueField, x: RowView, entry: ActionEntry): Change | null {
  const [before, after] = [x.before(field.key), x.after(field.key)];
  const creates = x.row.before_data === null;
  if (field.kind === 'hidden') {
    // Without the value one can only say that it changed: on a new record there is nothing to say, and in a whole
    // row the same "(hidden)" on both sides does not tell whether it did.
    if (creates || (before === undefined && after === undefined)) return null;
    return same(before, after) && !(entry.partial && (before ?? after) !== null) ? null : { label: field.label, kind: 'hidden', before: null, after: HIDDEN_CHANGED };
  }
  if (!creates && !field.always && before !== undefined && same(before, after)) return null;
  const shownAfter = show(field, after, x);
  const shownBefore = field.always || creates ? null : show(field, before, x);
  if (shownAfter === null && shownBefore === null) return null;
  // Recorded as empty now; a key that is not in the new values at all is not called empty.
  return { label: field.label, kind: field.kind, before: shownBefore, after: shownAfter ?? (after === undefined ? null : EMPTY) };
}

function listChanges(field: ListField, x: RowView): { shown: Change[]; more: number } {
  const keep = field.keep ?? (() => true);
  const after = rowsOf(x.after(field.list)).filter(keep);
  const before = field.by ? rowsOf(x.before(field.list)).filter(keep) : [];
  const old = new Map(before.map(line => [field.by!(line), line]));
  const now = new Set(field.by ? after.map(field.by) : []);
  const pairs: { line: Json; was: Json | null; gone: boolean }[] = [
    ...after.map(line => ({ line, was: field.by ? old.get(field.by(line)) ?? null : null, gone: false })),
    ...before.filter(line => !now.has(field.by!(line))).map(line => ({ line, was: line, gone: true })),
  ];
  const changed = pairs.filter(({ line, was, gone }) => !was || gone || (field.whole ? field.whole(line) !== field.whole(was) : field.value(line, x) !== field.value(was, x)));
  return {
    shown: changed.slice(0, LIST_MAX).map(({ line, was, gone }) => ({
      label: field.label(line, x), kind: field.kind, before: field.from ? field.from(line, x) : was ? field.value(was, x) : null,
      after: gone ? EMPTY_LINE : field.value(line, x) ?? (was ? EMPTY : null),
    })),
    more: Math.max(0, changed.length - LIST_MAX),
  };
}
const EMPTY_LINE = 'Nikal diya';

function eachChanges(field: EachField, x: RowView): { shown: Change[]; more: number } {
  const lines = field.each(x);
  const shown: Change[] = [];
  let taken = 0;
  for (const line of lines) {
    // Only the lines that are shown are named (a count can have hundreds).
    if (shown.length >= LIST_MAX) break;
    const changes = field.show(line, x);
    if (shown.length + changes.length > LIST_MAX) break;
    shown.push(...changes);
    taken += 1;
  }
  return { shown, more: lines.length - taken };
}
/** Names in one text: the first ten, then "aur N". */
export const joinNames = (names: readonly string[]) => (names.length > 10 ? `${names.slice(0, 10).join(', ')}, aur ${names.length - 10}` : names.join(', '));

/** Every field of the map that has something to show; a key that is not in the map never comes here (contract 5.2). */
export function changesOf(x: RowView, entry: ActionEntry): { changes: Change[]; more_changes: number } {
  const changes: Change[] = [];
  let more = 0;
  for (const field of entry.fields) {
    if ('derive' in field) {
      const derived = field.derive(x);
      changes.push(...derived.slice(0, LIST_MAX));
      more += Math.max(0, derived.length - LIST_MAX);
    } else if ('list' in field || 'each' in field) {
      const list = 'list' in field ? listChanges(field, x) : eachChanges(field, x);
      changes.push(...list.shown);
      more += list.more;
    } else {
      const change = valueChange(field, x, entry);
      if (change) changes.push(change);
    }
  }
  return { changes, more_changes: more };
}
