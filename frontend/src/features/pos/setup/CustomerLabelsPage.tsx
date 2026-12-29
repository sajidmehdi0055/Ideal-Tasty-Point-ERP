import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  LoadMore,
  PageIntro,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '../../../design-system/components';
import { upsertRow, usePagedList, type PagedState } from '../../../lib/paging';
import {
  createCustomerGroup,
  createCustomerLevel,
  listCustomerGroups,
  listCustomerLevels,
  updateCustomerGroup,
  updateCustomerLevel,
} from '../api';
import { LABELS_NOTE, LEVEL_TONES, LevelBadge } from '../customer-labels';
import { describePosError } from '../messages';
import { formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import type { CustomerGroupRow, CustomerLevelColour, CustomerLevelInput, CustomerLevelRow } from '../types';
import { ConfirmSwitchOffDialog, NameFormDialog } from './dialogs';
import { ErrorBanner, nameError, OnOffBadge, PosSetupScreen, RowActions } from './shared';

/**
 * "Groups aur levels" (`/pos-setup/customers`, docs/engineering/mahir-9.4-groups-levels-contract.md 2, 3, 7;
 * `pos.setup`): the names set by hand and the levels the server works out from spend or orders.
 */
const PAGE_SIZE = 100;
const NAME_MAX = 40;
const count = (value: number) => value.toLocaleString('en-US');

export function PosCustomerLabelsPage() {
  return (
    <PosSetupScreen permissions={['pos.setup']} title="Groups aur levels">
      <PageIntro title="Groups aur levels" />
      <div className="flex flex-wrap items-start gap-4">
        <GroupsCard />
        <LevelsCard />
      </div>
      <p className="text-[13px] text-ink-secondary">{LABELS_NOTE}</p>
    </PosSetupScreen>
  );
}

/** Loading, error, empty, or the table with "Load more". */
function ListBody<T>({ state, noun, empty, onRetry, onLoadMore, head, row }: {
  state: PagedState<T>; noun: string; empty: string; onRetry: () => void; onLoadMore: () => void; head: string[]; row: (entry: T) => ReactNode;
}) {
  if (state.status === 'loading') return <LoadingState label={`${noun} khul rahe hain…`} rows={3} />;
  if (state.status === 'error') return <ErrorState title={`${noun} nahi khule`} message={state.message} onRetry={onRetry} />;
  if (state.rows.length === 0) return <EmptyState title={empty} />;
  return (
    <>
      <Table>
        <TableHead>
          <TableRow>
            {head.map(label => (
              <TableHeaderCell key={label}>{label}</TableHeaderCell>
            ))}
            <TableHeaderCell>
              <span className="sr-only">Actions</span>
            </TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>{state.rows.map(row)}</TableBody>
      </Table>
      {state.nextCursor ? <LoadMore noun={noun.toLowerCase()} state={state.more} onLoadMore={onLoadMore} /> : null}
    </>
  );
}

/** Switching on at once and off after a question; one row at a time. */
function useSwitch<T extends { id: string; name: string }>(change: (id: string, active: boolean) => Promise<T>, applied: (row: T) => void) {
  const toast = useToast();
  const [off, setOff] = useState<T | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [error, setError] = useState<string>();
  async function apply(row: T, active: boolean) {
    const saved = await change(row.id, active);
    applied(saved);
    toast.success({ title: `${saved.name} ${active ? 'chalu' : 'band'} ho gaya` });
  }
  async function switchOn(row: T) {
    setBusyId(row.id);
    setError(undefined);
    try {
      await apply(row, true);
    } catch (failure) {
      setError(`${row.name} chalu nahi hua: ${describePosError(failure)}`);
    } finally {
      setBusyId(undefined);
    }
  }
  const dialog = (message: (row: T) => ReactNode) =>
    off ? (
      <ConfirmSwitchOffDialog
        title={`${off.name} band karein?`}
        message={message(off)}
        confirmLabel="Switch off"
        onConfirm={async () => {
          await apply(off, false);
          setOff(null);
        }}
        onClose={() => setOff(null)}
      />
    ) : null;
  return { busyId, error, onSwitch: (row: T, next: boolean) => (next ? void switchOn(row) : setOff(row)), dialog };
}

function GroupsCard() {
  const toast = useToast();
  const list = usePagedList<CustomerGroupRow>('customer-groups', cursor => listCustomerGroups({ limit: PAGE_SIZE, cursor }), describePosError);
  const [editing, setEditing] = useState<CustomerGroupRow | 'NEW' | null>(null);
  const put = (row: CustomerGroupRow) => list.patch(rows => upsertRow(rows, row));
  const switching = useSwitch<CustomerGroupRow>((id, active) => updateCustomerGroup(id, { active }), put);
  const row = editing === 'NEW' ? null : editing;
  return (
    <Card title="Groups" className="min-w-0 flex-[1_1_420px]" data-testid="groups-card">
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-secondary">Haath se lagta hai</p>
        <ListBody
          state={list.state}
          noun="Groups"
          empty="Abhi koi group nahi"
          onRetry={list.retry}
          onLoadMore={list.loadMore}
          head={['Group', 'Customers']}
          row={group => (
            <tr key={group.id} data-testid={`group-row-${group.id}`}>
              <TableCell className="font-semibold">
                <span className="flex flex-wrap items-center gap-2">
                  {group.name}
                  {group.active ? null : <OnOffBadge active={false} />}
                </span>
              </TableCell>
              <TableCell className="tabular-nums">{count(group.customer_count)}</TableCell>
              <TableCell>
                <RowActions name={group.name} active={group.active} busy={switching.busyId === group.id} onEdit={() => setEditing(group)} onSwitch={next => switching.onSwitch(group, next)} />
              </TableCell>
            </tr>
          )}
        />
        <ErrorBanner>{switching.error}</ErrorBanner>
        {list.state.status === 'live' ? (
          <div>
            <Button variant="secondary" onClick={() => setEditing('NEW')}>
              + Group
            </Button>
          </div>
        ) : null}
      </div>
      {editing ? (
        <NameFormDialog
          title={row ? `Group badlein: ${row.name}` : 'Naya group'}
          maxName={NAME_MAX}
          withUrdu={false}
          initial={row ?? undefined}
          submitLabel="Group save"
          onSubmit={async ({ name, sort_order }) => {
            const saved = row ? await updateCustomerGroup(row.id, { name, sort_order }) : await createCustomerGroup({ name, sort_order });
            put(saved);
            toast.success({ title: `${saved.name} save ho gaya` });
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {switching.dialog(group => (
        <p>
          {group.customer_count > 0 ? `${count(group.customer_count)} customers par yeh group laga hai. ` : ''}Band group kahin nahi dikhega aur chuna nahi ja sakega. Dobara chalu karne par wapas aa jayega.
        </p>
      ))}
    </Card>
  );
}

/** "30 din mein Rs 20,000 ya 15 orders". */
export function ruleText(level: Pick<CustomerLevelInput, 'window_days' | 'min_spend' | 'min_orders'>): string {
  const parts = [paisaOf(level.min_spend) > 0n ? formatRs(level.min_spend) : null, level.min_orders > 0 ? `${count(level.min_orders)} orders` : null];
  return `${level.window_days} din mein ${parts.filter(Boolean).join(' ya ')}`;
}

function LevelsCard() {
  const toast = useToast();
  const list = usePagedList<CustomerLevelRow>('customer-levels', cursor => listCustomerLevels({ limit: PAGE_SIZE, cursor }), describePosError);
  // `form` starts the form again after a save or Cancel.
  const [editing, setEditing] = useState<{ level: CustomerLevelRow | null; form: number }>({ level: null, form: 0 });
  const open = (level: CustomerLevelRow | null) => setEditing(current => ({ level, form: current.form + 1 }));
  // Another limit, rank or switch can move customers of every level (L-6): all counts are read again.
  const put = (row: CustomerLevelRow) => {
    list.patch(rows => upsertRow(rows, row));
    list.retry();
  };
  const switching = useSwitch<CustomerLevelRow>((id, active) => updateCustomerLevel(id, { active }), put);
  return (
    <Card title="Levels" className="min-w-0 flex-[999_1_520px]" data-testid="levels-card">
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-secondary">Khareedari ya orders se khud milta hai</p>
        <ListBody
          state={list.state}
          noun="Levels"
          empty="Abhi koi level nahi"
          onRetry={list.retry}
          onLoadMore={list.loadMore}
          head={['Level', 'Shart', 'Rehta hai', 'Customers']}
          row={level => (
            <tr key={level.id} data-testid={`level-row-${level.id}`}>
              <TableCell>
                <span className="flex flex-wrap items-center gap-2">
                  <LevelBadge level={level} />
                  {level.active ? null : <OnOffBadge active={false} />}
                </span>
              </TableCell>
              <TableCell className="min-w-48">{ruleText(level)}</TableCell>
              <TableCell className="whitespace-nowrap">{level.hold_days} din</TableCell>
              <TableCell className="tabular-nums">{level.active ? count(level.customer_count) : '—'}</TableCell>
              <TableCell>
                <RowActions name={level.name} active={level.active} busy={switching.busyId === level.id} onEdit={() => open(level)} onSwitch={next => switching.onSwitch(level, next)} />
              </TableCell>
            </tr>
          )}
        />
        <ErrorBanner>{switching.error}</ErrorBanner>
      </div>
      <LevelForm
        key={editing.form}
        level={editing.level}
        focus={editing.level !== null}
        onCancel={() => open(null)}
        onSaved={saved => {
          put(saved);
          open(null);
          toast.success({ title: `${saved.name} save ho gaya` });
        }}
      />
      {switching.dialog(level => (
        <p>{level.customer_count > 0 ? `${count(level.customer_count)} customers se yeh level foran hat jayega.` : 'Yeh level kisi ko nahi milega.'}</p>
      ))}
    </Card>
  );
}

const COLOURS: { value: CustomerLevelColour; label: string }[] = [
  { value: 'AMBER', label: 'Sunehra' },
  { value: 'GREY', label: 'Grey' },
  { value: 'BLUE', label: 'Neela' },
  { value: 'GREEN', label: 'Hara' },
];

type LevelErrors = Partial<Record<keyof CustomerLevelInput, string>>;

/** A whole number from `min` to `max`, or null. */
function wholeNumber(text: string, min: number, max: number): number | null {
  const value = /^\d{1,9}$/.test(text.trim()) ? Number(text.trim()) : null;
  return value !== null && value >= min && value <= max ? value : null;
}

function LevelForm({ level, focus, onSaved, onCancel }: { level: CustomerLevelRow | null; focus: boolean; onSaved: (level: CustomerLevelRow) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState({
    name: level?.name ?? '',
    rank: level ? String(level.rank) : '',
    min_spend: level ? fromPaisa(paisaOf(level.min_spend)).replace(/\.00$/, '') : '',
    min_orders: level ? String(level.min_orders) : '',
    window_days: String(level?.window_days ?? 30),
    hold_days: String(level?.hold_days ?? 30),
  });
  const [colour, setColour] = useState<CustomerLevelColour>(level?.colour ?? 'AMBER');
  const [errors, setErrors] = useState<LevelErrors>({});
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (focus) formRef.current?.querySelector('input')?.focus();
  }, [focus]);

  const field = (name: keyof typeof draft) => ({
    value: draft[name],
    error: errors[name],
    disabled: saving,
    onChange: (event: { target: { value: string } }) => setDraft(current => ({ ...current, [name]: event.target.value })),
  });

  function read(): CustomerLevelInput | null {
    const spend = parseAmount(draft.min_spend.trim() === '' ? '0' : draft.min_spend);
    const orders = wholeNumber(draft.min_orders.trim() === '' ? '0' : draft.min_orders, 0, 99_999);
    const rank = wholeNumber(draft.rank, 1, 99);
    const windowDays = wholeNumber(draft.window_days, 1, 365);
    const holdDays = wholeNumber(draft.hold_days, 1, 365);
    const next: LevelErrors = {};
    const name = draft.name.trim();
    if (nameError(name, NAME_MAX)) next.name = `Naam 1 se ${NAME_MAX} huroof tak likhein.`;
    if (rank === null) next.rank = '1 se 99 tak likhein.';
    if (spend === null) next.min_spend = 'Raqam likhein, jaise 20000 (0 = shart nahi).';
    if (orders === null) next.min_orders = 'Poora number likhein (0 = shart nahi).';
    if (spend === 0n && orders === 0) next.min_spend = 'Khareedari ya orders, kam az kam aik shart likhein.';
    if (windowDays === null) next.window_days = '1 se 365 tak likhein.';
    if (holdDays === null) next.hold_days = '1 se 365 tak likhein.';
    setErrors(next);
    if (Object.keys(next).length > 0 || rank === null || spend === null || orders === null || windowDays === null || holdDays === null) return null;
    return { name, colour, rank, min_spend: fromPaisa(spend), min_orders: orders, window_days: windowDays, hold_days: holdDays };
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    const input = read();
    if (!input) return;
    // An edit sends only what changed.
    const before: CustomerLevelInput | null = level && { ...level, min_spend: fromPaisa(paisaOf(level.min_spend)) };
    const change = before ? Object.fromEntries(Object.entries(input).filter(([key, value]) => before[key as keyof CustomerLevelInput] !== value)) : input;
    if (Object.keys(change).length === 0) {
      onCancel();
      return;
    }
    setSaving(true);
    try {
      onSaved(level ? await updateCustomerLevel(level.id, change) : await createCustomerLevel(input));
    } catch (failure) {
      setSaving(false);
      setFormError(describePosError(failure));
    }
  }

  const title = level ? `Level badlein: ${level.name}` : 'Naya level';
  return (
    <form ref={formRef} aria-label={title} noValidate onSubmit={event => void save(event)} className="mt-5 flex flex-col gap-3.5 border-t border-line pt-5">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <div className="grid gap-x-2.5 gap-y-3.5 sm:grid-cols-2">
        <Input label="Naam" placeholder="Gold" maxLength={NAME_MAX + 10} {...field('name')} />
        <Input label="Tarteeb (bara = behtar)" inputMode="numeric" {...field('rank')} />
        <Input label="Khareedari Rs" placeholder="0 = shart nahi" inputMode="decimal" {...field('min_spend')} />
        <Input label="Orders" placeholder="0 = shart nahi" inputMode="numeric" {...field('min_orders')} />
        <Input label="Kitne din mein" inputMode="numeric" {...field('window_days')} />
        <Input label="Level kitne din rahe" inputMode="numeric" {...field('hold_days')} />
      </div>
      <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2" disabled={saving}>
        <legend className="mb-1.5 text-xs font-semibold text-ink">Rang</legend>
        {COLOURS.map(option => (
          <label key={option.value} className="flex min-h-8 cursor-pointer items-center gap-1.5">
            <input type="radio" name="level-colour" value={option.value} checked={colour === option.value} onChange={() => setColour(option.value)} className="h-4 w-4 accent-action" />
            <Badge tone={LEVEL_TONES[option.value]}>{option.label}</Badge>
          </label>
        ))}
      </fieldset>
      <p className="text-[13px] text-ink-secondary">Save karte hi yeh shart sab customers par lagegi, pichle bills par bhi. Kisi ka level foran badal sakta hai.</p>
      <ErrorBanner>{formError}</ErrorBanner>
      <div className="flex justify-end gap-2.5">
        <Button variant="secondary" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" loading={saving}>
          Level save
        </Button>
      </div>
    </form>
  );
}
