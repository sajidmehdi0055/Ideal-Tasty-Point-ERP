import { useState, type FormEvent } from 'react';
import {
  Button,
  Checkbox,
  ErrorState,
  Input,
  LoadingState,
  LoadMore,
  Modal,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '../../../design-system/components';
import { usePagedList } from '../../../lib/paging';
import { addTablesInBulk, changeTablesInBulk, createPlace, listPlaces, updatePlace } from '../api';
import { ChoiceChips, Panel } from '../bookings/parts';
import { describePosError } from '../messages';
import type { HallRow, TableRow as DiningTable, WaiterRow } from '../types';
import { ConfirmSwitchOffDialog, NameFormDialog, type NameFormValues } from './dialogs';
import { ErrorBanner, nameError, OnOffBadge } from './shared';

/**
 * Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 2, 8; design docs/design/mahir-9.2/TableSetup.dc.html):
 * the parts "POS setup › Tables" has more than the other setup lists: halls, a waiter's halls, hall and seats of a table,
 * and many tables at once. The list itself stays PlacesPages.tsx.
 */
export const HALL_ALL = '';
const HALL_NONE = 'none';
const LIST_LIMIT = 100;
const SEATS_MAX = 99;
/** H-3: tables made in one save; H-4: tables changed in one save. */
const ADD_MAX = 100;
const CHANGE_MAX = 200;

export type TablePlace = { hall_id: string | null; seats: number | null };

type SetupDialog = { kind: 'HALL'; row: HallRow | null } | { kind: 'HALL_OFF'; row: HallRow } | { kind: 'WAITER'; row: WaiterRow } | { kind: 'BULK' };

/** The halls and waiters of the page, the chosen hall filter and the open dialog. */
export function useTablesSetup() {
  const halls = usePagedList<HallRow>('halls', cursor => listPlaces('halls', { limit: LIST_LIMIT, cursor }), describePosError);
  const waiters = usePagedList<WaiterRow>('waiters', cursor => listPlaces('waiters', { active: true, limit: LIST_LIMIT, cursor }), describePosError);
  const [hallId, setHallId] = useState(HALL_ALL);
  const [dialog, setDialog] = useState<SetupDialog | null>(null);
  return { halls, waiters, hallId, setHallId, dialog, setDialog, hallRows: halls.state.status === 'live' ? halls.state.rows : [] };
}
export type TablesSetup = ReturnType<typeof useTablesSetup>;

const seatsError = `Kursiyan 1 se ${SEATS_MAX} tak, ya khali.`;
/** "" = none; undefined = not a number of seats. */
function parseSeats(text: string): number | null | undefined {
  const value = text.trim();
  if (value === '') return null;
  return /^\d{1,2}$/.test(value) && Number(value) >= 1 ? Number(value) : undefined;
}
/** Active halls to choose from, with the table's own when that one is off. */
const hallOptions = (halls: readonly HallRow[], own?: string | null) => [
  { value: '', label: 'Hall nahi' },
  ...halls.filter(hall => hall.active || hall.id === own).map(hall => ({ value: hall.id, label: hall.name })),
];

export function HallChips({ setup, total }: { setup: TablesSetup; total: number | null }) {
  return (
    <ChoiceChips
      label="Hall"
      value={setup.hallId}
      onChange={setup.setHallId}
      options={[
        { value: HALL_ALL, label: total === null ? 'Sab' : `Sab ${total}` },
        ...setup.hallRows.filter(hall => hall.active).map(hall => ({ value: hall.id, label: hall.name })),
        ...(setup.hallRows.length > 0 ? [{ value: HALL_NONE, label: 'Hall nahi' }] : []),
      ]}
    />
  );
}

/** The left card: halls, then each waiter's halls. */
export function HallsCard({ setup, canManage }: { setup: TablesSetup; canManage: boolean }) {
  const { halls, waiters, setDialog } = setup;
  const nameButton = 'text-left font-semibold text-ink underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus';
  return (
    <Panel label="Halls" className="basis-full lg:flex-[1_1_340px]">
      <h3 className="text-[16px] font-bold text-ink">Halls</h3>
      <p className="mb-3 text-[13px] text-ink-muted">Table isi tarteeb mein dikhti hain</p>
      {halls.state.status === 'loading' ? (
        <LoadingState label="Halls aa rahe hain…" rows={2} />
      ) : halls.state.status === 'error' ? (
        <ErrorState title="Halls nahi aa sake" message={halls.state.message} onRetry={halls.retry} />
      ) : halls.state.rows.length === 0 ? (
        <p className="text-[13px] text-ink-muted">Abhi koi hall nahi. &quot;+ Hall&quot; se Gents, Family … banayein.</p>
      ) : (
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell className="w-1/2">Hall</TableHeaderCell>
              <TableHeaderCell>Tables</TableHeaderCell>
              <TableHeaderCell>Halat</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {halls.state.rows.map(row => (
              <tr key={row.id} data-testid={`hall-row-${row.id}`}>
                <TableCell className="font-semibold">
                  {canManage ? (
                    <button type="button" className={nameButton} onClick={() => setDialog({ kind: 'HALL', row })} aria-label={`${row.name} hall badlein`}>
                      {row.name}
                    </button>
                  ) : (
                    row.name
                  )}
                </TableCell>
                <TableCell className="tabular-nums">{row.active_table_count}</TableCell>
                <TableCell>
                  <OnOffBadge active={row.active} on="Chalu" off="Band" />
                </TableCell>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
      {halls.state.status === 'live' && halls.state.nextCursor ? <LoadMore noun="halls" state={halls.state.more} onLoadMore={halls.loadMore} /> : null}

      <h3 className="mt-[18px] text-[16px] font-bold text-ink">Waiter ka hall</h3>
      <p className="mb-3 text-[13px] text-ink-muted">Order par waiter pehle se chuna hua aata hai; badla ja sakta hai</p>
      {waiters.state.status === 'loading' ? (
        <LoadingState label="Waiters aa rahe hain…" rows={2} />
      ) : waiters.state.status === 'error' ? (
        <ErrorState title="Waiters nahi aa sake" message={waiters.state.message} onRetry={waiters.retry} />
      ) : waiters.state.rows.length === 0 ? (
        <p className="text-[13px] text-ink-muted">Koi chalu waiter nahi. POS setup › Waiters mein banayein.</p>
      ) : (
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell className="w-1/2">Waiter</TableHeaderCell>
              <TableHeaderCell>Hall</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {waiters.state.rows.map(row => (
              <tr key={row.id} data-testid={`waiter-row-${row.id}`}>
                <TableCell className="font-semibold">
                  {canManage ? (
                    <button type="button" className={nameButton} onClick={() => setDialog({ kind: 'WAITER', row })} aria-label={`${row.name} ke hall badlein`}>
                      {row.name}
                    </button>
                  ) : (
                    row.name
                  )}
                </TableCell>
                <TableCell>{row.halls.map(hall => hall.name).join(', ') || '—'}</TableCell>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
      {waiters.state.status === 'live' && waiters.state.nextCursor ? <LoadMore noun="waiters" state={waiters.state.more} onLoadMore={waiters.loadMore} /> : null}
    </Panel>
  );
}

/** The dialogs of the page beside the table's own. `onTables`: read the tables again. */
export function TablesSetupDialogs({ setup, onTables }: { setup: TablesSetup; onTables: () => void }) {
  const toast = useToast();
  const { dialog, setDialog, halls, waiters } = setup;
  const close = () => setDialog(null);
  if (dialog === null) return null;

  async function saveHall(row: HallRow | null, values: Partial<Pick<HallRow, 'name' | 'sort_order' | 'active'>>, done: (name: string) => string) {
    const { data } = row ? await updatePlace<HallRow>('halls', row.id, values) : await createPlace<HallRow>('halls', values as NameFormValues);
    close();
    toast.success({ title: done(data.name) });
    halls.retry();
    // The tables and waiters show the hall's name; its order changes nothing there.
    if (row) {
      waiters.retry();
      onTables();
    }
  }

  if (dialog.kind === 'BULK') return <BulkAddDialog setup={setup} onTables={onTables} onClose={close} />;
  if (dialog.kind === 'WAITER') return <WaiterHallsDialog setup={setup} row={dialog.row} onClose={close} />;
  const { row } = dialog;
  if (dialog.kind === 'HALL_OFF') {
    return (
      <ConfirmSwitchOffDialog
        title={`${dialog.row.name} band karein?`}
        message={<p>Band hall mein table nahi rakhi ja sakti. Jis hall mein chalu tables hon wo band nahi hota.</p>}
        confirmLabel="Band karein"
        onConfirm={() => saveHall(row, { active: false }, name => `${name} band ho gaya`)}
        onClose={close}
      />
    );
  }
  return (
    <NameFormDialog
      title={row ? `${row.name} badlein` : 'Naya hall'}
      maxName={40}
      withUrdu={false}
      initial={row ?? undefined}
      submitLabel={row ? 'Save' : 'Hall banayein'}
      onSubmit={({ name, sort_order }) => saveHall(row, { name, sort_order }, saved => `${saved} save ho gaya`)}
      onOpenExisting={id => {
        const existing = setup.hallRows.find(hall => hall.id === id);
        setDialog(existing ? { kind: 'HALL', row: existing } : null);
      }}
      onClose={close}
    >
      {row ? (
        <SwitchInDialog
          active={row.active}
          onOff={() => setDialog({ kind: 'HALL_OFF', row })}
          onOn={() => saveHall(row, { active: true }, name => `${name} chalu ho gaya`)}
        />
      ) : null}
    </NameFormDialog>
  );
}

/** "Band karein" / "Chalu karein" of the record whose dialog is open (the boards show one button per row). */
function SwitchInDialog({ active, onOff, onOn }: { active: boolean; onOff: () => void; onOn: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function on() {
    setBusy(true);
    try {
      await onOn();
    } catch (failure) {
      setBusy(false);
      setError(describePosError(failure));
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <OnOffBadge active={active} on="Chalu" off="Band" />
        <Button size="sm" variant={active ? 'danger-text' : 'secondary'} loading={busy} onClick={() => (active ? onOff() : void on())}>
          {active ? 'Band karein' : 'Chalu karein'}
        </Button>
      </div>
      <ErrorBanner>{error}</ErrorBanner>
    </div>
  );
}

function WaiterHallsDialog({ setup, row, onClose }: { setup: TablesSetup; row: WaiterRow; onClose: () => void }) {
  const toast = useToast();
  const own = row.halls.map(hall => hall.id);
  const [ids, setIds] = useState(own);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const active = setup.hallRows.filter(hall => hall.active);
  async function save() {
    setSaving(true);
    setError(undefined);
    try {
      const { data } = await updatePlace<WaiterRow>('waiters', row.id, { hall_ids: ids });
      setup.waiters.patch(rows => rows.map(entry => (entry.id === data.id ? data : entry)));
      toast.success({ title: `${data.name} ke hall save ho gaye` });
      onClose();
    } catch (failure) {
      setSaving(false);
      setError(describePosError(failure));
    }
  }
  return (
    <Modal
      open
      size="small"
      title={`${row.name} ke hall`}
      onClose={onClose}
      dirty={[...ids].sort().join() !== [...own].sort().join()}
      dismissible={!saving}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            Save
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-muted">Hall ka ek hi waiter ho to table chunte hi uska naam aa jata hai. Koi hall na chunna bhi theek hai.</p>
        {active.length === 0 ? <p className="text-[13.5px] text-ink-secondary">Koi chalu hall nahi.</p> : null}
        {active.map(hall => (
          <Checkbox key={hall.id} label={hall.name} checked={ids.includes(hall.id)} onChange={on => setIds(current => (on ? [...current, hall.id] : current.filter(id => id !== hall.id)))} />
        ))}
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}

/** H-3: "Table 17" … "Table 32" in one save, all or nothing. */
function BulkAddDialog({ setup, onTables, onClose }: { setup: TablesSetup; onTables: () => void; onClose: () => void }) {
  const toast = useToast();
  const [values, setValues] = useState({ prefix: 'Table', from: '', to: '', hall: setup.hallId === HALL_NONE ? '' : setup.hallId, seats: '' });
  const [errors, setErrors] = useState<{ prefix?: string; from?: string; to?: string; seats?: string }>({});
  const [failure, setFailure] = useState<string>();
  const [saving, setSaving] = useState(false);
  const set = (change: Partial<typeof values>) => setValues(current => ({ ...current, ...change }));
  const number = (text: string) => (/^\d{1,4}$/.test(text.trim()) && Number(text) >= 1 ? Number(text) : null);
  const [from, to] = [number(values.from), number(values.to)];
  const count = from !== null && to !== null && to >= from ? to - from + 1 : 0;
  const prefix = values.prefix.trim();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const seats = parseSeats(values.seats);
    const next: typeof errors = {};
    const nameProblem = nameError(prefix, 40 - 1 - String(to ?? 1).length);
    if (nameProblem) next.prefix = nameProblem;
    if (from === null) next.from = '1 se 9999.';
    if (to === null || count === 0) next.to = '"Se" se chhota nahi.';
    else if (count > ADD_MAX) next.to = `Ek dafa mein ${ADD_MAX} tables tak.`;
    if (seats === undefined) next.seats = seatsError;
    setErrors(next);
    setFailure(undefined);
    if (Object.keys(next).length > 0 || from === null || to === null || seats === undefined) return;
    setSaving(true);
    try {
      const { items } = await addTablesInBulk({ prefix, from, to, ...(values.hall ? { hall_id: values.hall } : {}), ...(seats === null ? {} : { seats }) });
      toast.success({ title: `${items.length} tables ban gayin` });
      setup.halls.retry();
      onTables();
      onClose();
    } catch (error) {
      setSaving(false);
      setFailure(describePosError(error));
    }
  }
  return (
    <Modal
      open
      size="small"
      title="Bohat si tables"
      onClose={onClose}
      dirty={values.from !== '' || values.to !== '' || values.seats !== ''}
      dismissible={!saving}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="bulk-tables" loading={saving}>
            {count > 0 && count <= ADD_MAX ? `${count} tables banayein` : 'Tables banayein'}
          </Button>
        </>
      )}
    >
      <form id="bulk-tables" noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-4">
        <Input label="Naam" value={values.prefix} onChange={event => set({ prefix: event.target.value })} error={errors.prefix} />
        <div className="grid grid-cols-2 items-start gap-3">
          <Input label="Number se" data-autofocus inputMode="numeric" value={values.from} onChange={event => set({ from: event.target.value })} error={errors.from} className="w-full" />
          <Input label="Number tak" inputMode="numeric" value={values.to} onChange={event => set({ to: event.target.value })} error={errors.to} className="w-full" />
          <Select label="Hall" options={hallOptions(setup.hallRows)} value={values.hall} onChange={event => set({ hall: event.target.value })} />
          <Input label="Kursiyan" inputMode="numeric" value={values.seats} onChange={event => set({ seats: event.target.value })} error={errors.seats} className="w-full" />
        </div>
        {count > 0 && prefix ? (
          <p className="text-[13px] text-ink-secondary">
            {prefix} {from}
            {count > 1 ? ` … ${prefix} ${to}` : ''}. Koi naam pehle se ho to koi table nahi banti.
          </p>
        ) : null}
        <ErrorBanner>{failure}</ErrorBanner>
      </form>
    </Modal>
  );
}

/** Create or change one table: name, order, hall, seats, and its switch. */
export function TableFormDialog({
  setup,
  row,
  onSubmit,
  onSwitch,
  onOpenExisting,
  onClose,
}: {
  setup: TablesSetup;
  row: DiningTable | null;
  onSubmit: (values: NameFormValues, place: TablePlace) => Promise<void>;
  onSwitch: (row: DiningTable, active: boolean) => void;
  onOpenExisting: (id: string, name: string) => void;
  onClose: () => void;
}) {
  const [start] = useState({ hall: row ? (row.hall_id ?? '') : setup.hallId === HALL_NONE ? '' : setup.hallId, seats: String(row?.seats ?? '') });
  const [hall, setHall] = useState(start.hall);
  const [seats, setSeats] = useState(start.seats);
  const [error, setError] = useState<string>();
  return (
    <NameFormDialog
      title={row ? `${row.name} badlein` : 'Nayi table'}
      maxName={40}
      withUrdu={false}
      initial={row ?? undefined}
      extraDirty={hall !== start.hall || seats !== start.seats}
      extraCheck={() => {
        const ok = parseSeats(seats) !== undefined;
        setError(ok ? undefined : seatsError);
        return ok;
      }}
      submitLabel={row ? 'Save' : 'Table banayein'}
      onSubmit={values => onSubmit(values, { hall_id: hall || null, seats: parseSeats(seats) ?? null })}
      onOpenExisting={onOpenExisting}
      onClose={onClose}
    >
      <Select label="Hall" options={hallOptions(setup.hallRows, row?.hall_id)} value={hall} onChange={event => setHall(event.target.value)} />
      <Input label="Kursiyan" hint="Khali chhor sakte hain (1 – 99)." inputMode="numeric" value={seats} onChange={event => setSeats(event.target.value)} error={error} />
      {row ? <SwitchInDialog active={row.active} onOff={() => onSwitch(row, false)} onOn={() => onSwitch(row, true)} /> : null}
    </NameFormDialog>
  );
}

const TICK = 'h-4 w-4 cursor-pointer rounded accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

/** The tables with hall and seats; ticked ones move or get seats together (H-4). */
export function TablesTable({
  setup,
  rows,
  canManage,
  busyId,
  onEdit,
  onTables,
}: {
  setup: TablesSetup;
  rows: DiningTable[];
  canManage: boolean;
  busyId: string | undefined;
  onEdit: (row: DiningTable) => void;
  onTables: () => void;
}) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // Only what is on screen is changed: a filter hides a ticked row, and so leaves it out.
  const ids = rows.filter(row => ticked.has(row.id)).map(row => row.id);
  const all = ids.length === rows.length;
  const tick = (id: string, on: boolean) =>
    setTicked(current => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <div className="flex flex-col gap-3">
      {ids.length > 0 ? <BulkChange setup={setup} ids={ids} onClear={() => setTicked(new Set())} onTables={onTables} /> : null}
      <Table>
        <TableHead>
          <TableRow>
            {canManage ? (
              <TableHeaderCell className="w-10">
                <input type="checkbox" className={TICK} aria-label="Sab chunein" checked={all} onChange={() => setTicked(new Set(all ? [] : rows.map(row => row.id)))} />
              </TableHeaderCell>
            ) : null}
            <TableHeaderCell>Table</TableHeaderCell>
            <TableHeaderCell>Hall</TableHeaderCell>
            <TableHeaderCell>Kursiyan</TableHeaderCell>
            <TableHeaderCell>Tarteeb</TableHeaderCell>
            <TableHeaderCell>Halat</TableHeaderCell>
            {canManage ? (
              <TableHeaderCell>
                <span className="sr-only">Kaam</span>
              </TableHeaderCell>
            ) : null}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(row => (
            <tr key={row.id} data-testid={`place-row-${row.id}`}>
              {canManage ? (
                <TableCell>
                  <input type="checkbox" className={TICK} aria-label={`${row.name} chunein`} checked={ticked.has(row.id)} onChange={event => tick(row.id, event.target.checked)} />
                </TableCell>
              ) : null}
              <TableCell className="font-semibold">{row.name}</TableCell>
              <TableCell>{row.hall_name ?? <span className="text-ink-muted">Hall nahi</span>}</TableCell>
              <TableCell className="tabular-nums">{row.seats ?? '—'}</TableCell>
              <TableCell className="tabular-nums">{row.sort_order}</TableCell>
              <TableCell>
                <OnOffBadge active={row.active} on="Chalu" off="Band" />
              </TableCell>
              {canManage ? (
                <TableCell>
                  <Button size="sm" variant="secondary" loading={busyId === row.id} onClick={() => onEdit(row)} aria-label={`${row.name} badlein`}>
                    Badlein
                  </Button>
                </TableCell>
              ) : null}
            </tr>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const KEEP = 'keep';

function BulkChange({ setup, ids, onClear, onTables }: { setup: TablesSetup; ids: string[]; onClear: () => void; onTables: () => void }) {
  const toast = useToast();
  const [hall, setHall] = useState(KEEP);
  const [seats, setSeats] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const wanted = parseSeats(seats);
  async function save() {
    if (wanted === undefined) return setError(seatsError);
    if (ids.length > CHANGE_MAX) return setError(`Ek dafa mein ${CHANGE_MAX} tables tak.`);
    setSaving(true);
    setError(undefined);
    try {
      const { items } = await changeTablesInBulk({ ids, ...(hall === KEEP ? {} : { hall_id: hall || null }), ...(wanted === null ? {} : { seats: wanted }) });
      toast.success({ title: `${items.length} tables badal gayin` });
      setup.halls.retry();
      onTables();
      onClear();
    } catch (failure) {
      setSaving(false);
      setError(describePosError(failure));
    }
  }
  return (
    <div role="group" aria-label="Chuni hui tables" className="flex flex-col gap-2 rounded-control bg-info-50 p-3">
      <div className="flex flex-wrap items-end gap-3">
        <b className="self-center text-[14px] text-ink">{ids.length} chuni hui</b>
        <div className="w-[180px]">
          <Select label="Hall" options={[{ value: KEEP, label: 'Na badlein' }, ...hallOptions(setup.hallRows)]} value={hall} onChange={event => setHall(event.target.value)} />
        </div>
        <div className="w-[120px]">
          <Input label="Kursiyan" placeholder="Na badlein" inputMode="numeric" value={seats} onChange={event => setSeats(event.target.value)} className="w-full" />
        </div>
        <Button loading={saving} disabled={hall === KEEP && seats.trim() === ''} onClick={() => void save()}>
          Sab par lagayein
        </Button>
        <Button variant="ghost" disabled={saving} onClick={onClear}>
          Rehne dein
        </Button>
      </div>
      <ErrorBanner>{error}</ErrorBanner>
    </div>
  );
}
