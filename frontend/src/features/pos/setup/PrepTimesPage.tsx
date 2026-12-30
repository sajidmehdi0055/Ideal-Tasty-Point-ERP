import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  Button, EmptyState, ErrorState, Input, LoadingState, PageIntro, Select, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast,
} from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { getBulkGrid, listCategories, listPlaces, saveBulk } from '../api';
import { describePosError } from '../messages';
import type { BulkChangedRow, BulkItem } from '../types';
import { ALL_PAGE, useReference } from './item-form-shared';
import { GENERAL_LIMIT_TEXT, KITCHEN_RANGE, parseMinutes, parsePrepMinutes, prepText, useGeneralKitchenLimit } from './prep-minutes';
import { ErrorBanner, PosSetupScreen } from './shared';
import { useMenuVersion } from './use-menu-version';

/**
 * Preparation time `/pos-setup/prep-times` (docs/engineering/item-preparation-time-contract.md 1, 4, 5; design
 * docs/design/item-preparation-time/List): the preparation time of every item, changed together and saved in one go
 * through the bulk edit's own read and save (one menu write, all or nothing). A 409 MENU_BULK_CHANGED saves nothing:
 * the list is read again, the items changed by someone else show their time now (marked), the other edits stay.
 */
export function PosPrepTimesPage() {
  return (
    <PosSetupScreen permissions={['menu.manage']} title="Preparation time">
      <PrepTimes />
    </PosSetupScreen>
  );
}

/** An edit: the time the screen showed when it started, and the text typed. */
interface Draft {
  expected: number | null;
  text: string;
}
type ListState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: BulkItem[]; truncated: boolean };

const timeOf = (row: BulkItem) => row.prep_minutes ?? null;
const itemsText = (count: number) => `${count} ${count === 1 ? 'item' : 'items'}`;

/** The drafts after `text` was put in for `row`; an edit back to the time shown is no edit. */
function withText(drafts: Record<string, Draft>, row: BulkItem, text: string): Record<string, Draft> {
  const next = { ...drafts };
  const expected = drafts[row.id] ? drafts[row.id]!.expected : timeOf(row);
  const parsed = parsePrepMinutes(text);
  if ('value' in parsed && parsed.value === expected) delete next[row.id];
  else next[row.id] = { expected, text };
  return next;
}

function PrepTimes() {
  const toast = useToast();
  const general = useGeneralKitchenLimit();
  const [categoryId, setCategoryId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [name, setName] = useState('');
  const [loaded, setLoaded] = useState<{ key: string; state: ListState } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [conflicts, setConflicts] = useState<ReadonlySet<string>>(() => new Set());
  const [forAll, setForAll] = useState('');
  const [forAllError, setForAllError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const categories = useReference(() => listCategories({ active: true, limit: ALL_PAGE }));
  const departments = useReference(() => listPlaces('departments', { active: true, limit: ALL_PAGE }));
  const reload = useRef<() => void>(() => undefined);
  const { note } = useMenuVersion(() => reload.current());
  const key = JSON.stringify({ categoryId, departmentId });

  useEffect(() => {
    let ignore = false;
    getBulkGrid({ category_id: categoryId || undefined, department_id: departmentId || undefined, kind: 'ITEM' }).then(
      ({ data, menuVersion }) => {
        if (ignore) return;
        note(menuVersion);
        setLoaded({ key, state: { status: 'live', rows: data.rows, truncated: data.truncated } });
      },
      error => {
        if (!ignore) setLoaded({ key, state: { status: 'error', message: describePosError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [categoryId, departmentId, key, note, refresh]);
  useLayoutEffect(() => {
    reload.current = () => setRefresh(token => token + 1);
  });

  // A new filter shows "loading" until its rows arrive; a reload of the same filter keeps the rows meanwhile.
  const list: ListState = loaded && loaded.key === key ? loaded.state : { status: 'loading' };
  const rows = list.status === 'live' ? list.rows : [];
  const search = name.trim().toLowerCase();
  const shown = search === '' ? rows : rows.filter(row => row.name.toLowerCase().includes(search) || (row.name_ur ?? '').includes(search));
  const pending = Object.entries(drafts).map(([id, draft]) => ({ id, expected: draft.expected, parsed: parsePrepMinutes(draft.text) }));
  const invalid = pending.some(entry => 'error' in entry.parsed);

  function applyToAll(event: FormEvent) {
    event.preventDefault();
    const parsed = parseMinutes(forAll, KITCHEN_RANGE);
    setForAllError('error' in parsed ? parsed.error : undefined);
    if ('error' in parsed) return;
    setDrafts(current => shown.reduce((next, row) => withText(next, row, String(parsed.value)), current));
  }

  async function save() {
    if (pending.length === 0 || invalid) return;
    setSaving(true);
    setSaveError(undefined);
    const cells = pending.flatMap(({ id, expected, parsed }) =>
      'value' in parsed ? [{ target: 'ITEM' as const, id, field: 'prep_minutes' as const, expected, value: parsed.value }] : []);
    try {
      const { data, menuVersion } = await saveBulk(cells);
      note(data.menu_version ?? menuVersion);
      setDrafts({});
      setConflicts(new Set());
      toast.success({ title: data.changed === 0 ? 'Kuch alag nahi tha, kuch save nahi hua' : `${itemsText(data.changed)} ka waqt save ho gaya` });
      reload.current();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'MENU_BULK_CHANGED' && Array.isArray(error.details?.rows)) {
        const changed = error.details.rows as BulkChangedRow[];
        const ids = new Set(changed.map(row => row.id));
        // Nothing was saved. Those items show the time stored now (the list is read again); the other edits stay.
        setDrafts(current => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
        setConflicts(ids);
        setSaveError(
          `Kisi aur ne abhi ${itemsText(changed.length)} ka waqt badla: ${changed.slice(0, 5).map(row => row.item_name).join(', ')}${changed.length > 5 ? ' …' : ''}. Kuch save nahi hua. Nishan wale items ka naya waqt dekh lein, phir dobara save karein. (409 · MENU_BULK_CHANGED)`,
        );
        reload.current();
      } else {
        setSaveError(describePosError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  const options = (entries: { id: string; name: string }[]) => [{ value: '', label: 'Sab' }, ...entries.map(entry => ({ value: entry.id, label: entry.name }))];
  let body;
  if (list.status === 'loading') body = <LoadingState label="Items aa rahe hain…" />;
  else if (list.status === 'error') body = <ErrorState title="Items nahi khul sake" message={list.message} onRetry={() => reload.current()} />;
  else if (shown.length === 0) {
    body = rows.length > 0 || categoryId || departmentId
      ? <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Is filter mein koi item nahi.</p>
      : <EmptyState title="Abhi koi item nahi" message="Menu tab par items banayein, phir yahan un ka waqt likhein." />;
  } else {
    body = (
      <Table ariaLabel="Preparation time">
        <TableHead>
          <TableRow>
            <TableHeaderCell>Item</TableHeaderCell>
            <TableHeaderCell className="hidden sm:table-cell">Category</TableHeaderCell>
            <TableHeaderCell className="hidden sm:table-cell">Department</TableHeaderCell>
            <TableHeaderCell className="w-[150px] sm:w-[270px]">Preparation time (minute)</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {shown.map(row => (
            <PrepRow
              key={row.id}
              row={row}
              draft={drafts[row.id]}
              conflict={conflicts.has(row.id)}
              placeholder={general === null ? undefined : String(general)}
              onChange={text => setDrafts(current => withText(current, row, text))}
            />
          ))}
        </TableBody>
      </Table>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Preparation time"
        description={`Har item kitne minute mein tayyar hona chahiye. ${GENERAL_LIMIT_TEXT} (${general === null ? '' : `abhi ${general} minute, `}"Time limits" mein badalti hai).`}
      />
      <div className="flex flex-wrap items-end gap-3 rounded-card border border-line bg-canvas p-4 shadow-card">
        <div className="min-w-[140px] flex-1 sm:max-w-[220px]">
          <Select label="Category" options={options(categories)} value={categoryId} onChange={event => setCategoryId(event.target.value)} />
        </div>
        <div className="min-w-[140px] flex-1 sm:max-w-[220px]">
          <Select label="Department" options={options(departments)} value={departmentId} onChange={event => setDepartmentId(event.target.value)} />
        </div>
        <div className="min-w-[180px] flex-[2_1_180px]">
          <Input label="Item ka naam" placeholder="Talash" value={name} onChange={event => setName(event.target.value)} />
        </div>
      </div>
      <form noValidate onSubmit={applyToAll} className="flex flex-wrap items-end gap-3 rounded-card border border-line bg-info-50 p-4">
        <div className="w-[290px]">
          <Input
            label="Neeche ke sab items par ek hi waqt (minute)"
            inputMode="numeric"
            className="w-[120px]"
            value={forAll}
            onChange={event => setForAll(event.target.value)}
            error={forAllError}
          />
        </div>
        <Button type="submit" disabled={shown.length === 0}>
          Sab par lagao
        </Button>
        <span className="self-center text-[13px] text-ink-secondary">Phir jo alag ho usay neeche badal lein.</span>
      </form>
      <ErrorBanner>{saveError}</ErrorBanner>
      {list.status === 'live' && list.truncated ? (
        <p role="status" className="text-[13px] text-warning-700">
          Sirf pehle 1,000 items dikh rahe hain. Baqi dekhne ke liye category ya department chunein.
        </p>
      ) : null}
      {body}
      <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 rounded-card border border-line bg-canvas px-4 py-3 shadow-card" data-testid="prep-footer">
        <span className="text-[13px] text-ink-secondary">{pending.length === 0 ? 'Koi tabdeeli nahi' : `${itemsText(pending.length)} ${pending.length === 1 ? 'badla hai' : 'badle hain'}`}</span>
        <Button onClick={() => void save()} loading={saving} disabled={pending.length === 0 || invalid}>
          Mehfooz karein
        </Button>
      </div>
    </div>
  );
}

function PrepRow({ row, draft, conflict, placeholder, onChange }: { row: BulkItem; draft: Draft | undefined; conflict: boolean; placeholder: string | undefined; onChange: (text: string) => void }) {
  const text = draft ? draft.text : prepText(timeOf(row));
  const parsed = parsePrepMinutes(text);
  const error = 'error' in parsed ? parsed.error : null;
  const note = draft ? 'badla hua' : conflict ? 'kisi aur ne badla' : text === '' ? 'aam had' : '';
  return (
    <TableRow>
      <th scope="row" className="px-4 py-3 text-left text-sm font-bold text-ink">
        {row.name}
        {row.active ? null : <span className="font-medium text-ink-muted"> (band)</span>}
        <span className="block text-[12px] font-medium text-ink-secondary sm:hidden">
          {row.category_name} · {row.department_name ?? '—'}
        </span>
      </th>
      <TableCell className="hidden sm:table-cell">{row.category_name}</TableCell>
      <TableCell className="hidden sm:table-cell">{row.department_name ?? '—'}</TableCell>
      <TableCell>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <input
            aria-label={`${row.name}: minute`}
            inputMode="numeric"
            value={text}
            placeholder={placeholder}
            aria-invalid={error ? true : undefined}
            onChange={event => onChange(event.target.value)}
            className={`h-11 w-[90px] rounded-control bg-canvas px-2.5 text-right text-[14px] font-bold tabular-nums text-ink outline-none placeholder:font-medium placeholder:text-ink-muted focus:ring-2 focus:ring-primary-100 ${
              error ? 'border-2 border-danger-600' : draft ? 'border-2 border-action' : conflict ? 'border-2 border-warning-600' : 'border border-line-strong'
            }`}
          />
          {note ? <span className={`text-[13px] ${conflict && !draft ? 'font-semibold text-warning-700' : 'text-ink-secondary'}`}>{note}</span> : null}
          {error ? (
            <span role="alert" className="w-full text-[12px] font-medium text-danger-600">
              {error}
            </span>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}
