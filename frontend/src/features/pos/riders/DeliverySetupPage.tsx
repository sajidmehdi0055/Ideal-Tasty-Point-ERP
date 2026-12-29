import { useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, Input, LoadingState, Modal, NoAccessState, PageIntro, useToast } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { createDeliveryArea, createRider, listDeliveryAreas, listRiders, updateDeliveryArea, updateRider } from '../api';
import { describePosError } from '../messages';
import { formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import { PHONE_PATTERN } from '../order/cart';
import { Urdu } from '../order/shared';
import type { DeliveryArea, DeliveryAreaInput, RiderInput, RiderRow } from '../types';
import { REASON_MAX, REASON_MIN } from './rider-math';

/** O-11 / 6.5 limits. */
export const AREA_CHARGE_MAX = '100000.00';
export const RETURN_MINUTES_MIN = 5;
export const RETURN_MINUTES_MAX = 720;

/** "45 min", "1 h 30 min". */
export function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * Delivery setup (`/pos/delivery-setup`, docs/engineering/pos-4-contract.md
 * 14.7, 6.5; `pos.rider.manage` — Owner, Manager; PKQ-39, PKQ-09b, PKQ-40):
 * Riders (name, phone, note, switch off — allowed while he owes: he can
 * still pay) and Delivery areas (name, Urdu name, charge, return time, order,
 * switch off; a change applies to new orders only). Nothing is deleted.
 */
export function DeliverySetupPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.rider.manage')) {
    return <NoAccessState title="You don't have access to Delivery setup" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DeliverySetupScreen />;
}

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: T[] };

function DeliverySetupScreen() {
  const toast = useToast();
  // Mahir 11.2: All settings opens the tab it names.
  const asked = (useLocation().state as { tab?: unknown } | null)?.tab;
  const [tab, setTab] = useState<'RIDERS' | 'AREAS'>(asked === 'AREAS' ? 'AREAS' : 'RIDERS');
  const [riders, setRiders] = useState<Load<RiderRow>>({ status: 'loading' });
  const [areas, setAreas] = useState<Load<DeliveryArea>>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [riderForm, setRiderForm] = useState<RiderRow | 'new' | null>(null);
  const [areaForm, setAreaForm] = useState<DeliveryArea | 'new' | null>(null);
  const [switching, setSwitching] = useState<RiderRow | null>(null);

  useEffect(() => {
    let ignore = false;
    listRiders().then(
      rows => !ignore && setRiders({ status: 'live', rows }),
      (error: unknown) => !ignore && setRiders({ status: 'error', message: describePosError(error) }),
    );
    listDeliveryAreas().then(
      rows => !ignore && setAreas({ status: 'live', rows }),
      (error: unknown) => !ignore && setAreas({ status: 'error', message: describePosError(error) }),
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  // A save's answer replaces its own row (ADR-0021: no list reload).
  const putRider = (row: RiderRow) =>
    setRiders(current => (current.status === 'live' ? { status: 'live', rows: upsert(current.rows, row).sort((a, b) => a.name.localeCompare(b.name)) } : current));
  const putArea = (row: DeliveryArea) =>
    setAreas(current =>
      current.status === 'live' ? { status: 'live', rows: upsert(current.rows, row).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)) } : current,
    );

  async function setRiderActive(row: RiderRow, active: boolean) {
    try {
      putRider(await updateRider(row.id, { active }));
      toast.success({ title: active ? `${row.name} switched on` : `${row.name} switched off` });
    } catch (error) {
      toast.error({ title: "Couldn't save the rider", detail: describePosError(error) });
    }
  }
  async function setAreaActive(row: DeliveryArea, active: boolean) {
    try {
      putArea(await updateDeliveryArea(row.id, { active }));
      toast.success({ title: active ? `${row.name} switched on` : `${row.name} switched off` });
    } catch (error) {
      toast.error({ title: "Couldn't save the area", detail: describePosError(error) });
    }
  }

  let body;
  if (tab === 'RIDERS') {
    if (riders.status === 'loading') body = <LoadingState label="Loading riders…" rows={4} />;
    else if (riders.status === 'error') body = <ErrorState title="Couldn't load riders" message={riders.message} onRetry={() => setToken(value => value + 1)} />;
    else if (riders.rows.length === 0) body = <EmptyState title="No rider yet" message="Add the riders who take deliveries. The cashier picks one at each hand-over." />;
    else
      body = (
        <ul className="flex flex-col divide-y divide-line" aria-label="Riders">
          {riders.rows.map(row => (
            <li key={row.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13.5px]" data-testid={`setup-rider-${row.id}`}>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-bold text-ink">{row.name}</span>
                <span className="block text-ink-secondary">
                  {row.phone}
                  {row.note ? ` · ${row.note}` : ''}
                </span>
              </span>
              {paisaOf(row.outstanding) > 0n ? <span className="font-semibold text-warning-700">owes {formatRs(row.outstanding)}</span> : null}
              {paisaOf(row.debt ?? '0.00') > 0n ? <span className="font-semibold text-danger-700">Owes from write-off {formatRs(row.debt)}</span> : null}
              <Badge tone={row.active ? 'success' : 'neutral'} dot>
                {row.active ? 'Active' : 'Switched off'}
              </Badge>
              <Button size="sm" variant="secondary" onClick={() => setRiderForm(row)}>
                Edit
              </Button>
              <Button size="sm" variant="ghost" onClick={() => (row.active && (paisaOf(row.outstanding) > 0n || paisaOf(row.debt ?? '0.00') > 0n) ? setSwitching(row) : void setRiderActive(row, !row.active))}>
                {row.active ? 'Switch off' : 'Switch on'}
              </Button>
            </li>
          ))}
        </ul>
      );
  } else if (areas.status === 'loading') body = <LoadingState label="Loading delivery areas…" rows={4} />;
  else if (areas.status === 'error') body = <ErrorState title="Couldn't load delivery areas" message={areas.message} onRetry={() => setToken(value => value + 1)} />;
  else if (areas.rows.length === 0) body = <EmptyState title="No delivery area yet" message="Add the areas you deliver to, each with its charge and return time." />;
  else
    body = (
      <ul className="flex flex-col divide-y divide-line" aria-label="Delivery areas">
        {areas.rows.map(row => (
          <li key={row.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13.5px]" data-testid={`setup-area-${row.id}`}>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-bold text-ink">
                {row.name} <Urdu className="ml-1 font-normal text-ink-secondary">{row.name_ur}</Urdu>
              </span>
              <span className="block text-ink-secondary">
                Charge {formatRs(row.delivery_charge)} · back in {minutesText(row.return_minutes)} · order {row.sort_order}
              </span>
            </span>
            <Badge tone={row.active ? 'success' : 'neutral'} dot>
              {row.active ? 'Active' : 'Switched off'}
            </Badge>
            <Button size="sm" variant="secondary" onClick={() => setAreaForm(row)}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void setAreaActive(row, !row.active)}>
              {row.active ? 'Switch off' : 'Switch on'}
            </Button>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Delivery setup"
        description="Riders and delivery areas. The cashier picks the area on every delivery order (its charge goes on the bill) and the rider at hand-over."
        actions={
          tab === 'RIDERS' ? (
            <Button onClick={() => setRiderForm('new')}>Add rider</Button>
          ) : (
            <Button onClick={() => setAreaForm('new')}>Add area</Button>
          )
        }
      />
      <div role="tablist" aria-label="Delivery setup" className="flex gap-2">
        {(
          [
            ['RIDERS', 'Riders'],
            ['AREAS', 'Delivery areas'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`min-h-11 rounded-control border px-4 text-[14px] font-semibold ${tab === id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <section aria-label={tab === 'RIDERS' ? 'Riders list' : 'Delivery areas list'} className="rounded-card border border-line bg-canvas shadow-card">
        {body}
      </section>
      {riderForm ? (
        <RiderDialog
          rider={riderForm === 'new' ? null : riderForm}
          onSaved={row => {
            putRider(row);
            setRiderForm(null);
            toast.success({ title: `${row.name} saved` });
          }}
          onClose={() => setRiderForm(null)}
        />
      ) : null}
      {areaForm ? (
        <AreaDialog
          area={areaForm === 'new' ? null : areaForm}
          onSaved={row => {
            putArea(row);
            setAreaForm(null);
            toast.success({ title: `${row.name} saved` });
          }}
          onClose={() => setAreaForm(null)}
        />
      ) : null}
      {switching ? (
        <Modal
          open
          size="small"
          title={`Switch off ${switching.name}?`}
          onClose={() => setSwitching(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setSwitching(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                data-autofocus
                onClick={() => {
                  const row = switching;
                  setSwitching(null);
                  void setRiderActive(row, false);
                }}
              >
                Switch off
              </Button>
            </>
          }
        >
          {paisaOf(switching.outstanding) > 0n ? (
            <p className="text-[14px] text-ink" data-testid="switch-off-warning">
              {switching.name} owes {formatRs(switching.outstanding)}; he can still pay. No new order can be handed to him.
            </p>
          ) : null}
          {/* POS-5 (6.14, PKQ-70): a rider who owes from write-offs may be switched off, after this confirmation. */}
          {paisaOf(switching.debt ?? '0.00') > 0n ? (
            <p className="text-[14px] text-ink" data-testid="switch-off-debt">
              {switching.name} still owes {formatRs(switching.debt)} from write-offs — switch off anyway? He can still pay it at any POS.
            </p>
          ) : null}
        </Modal>
      ) : null}
    </div>
  );
}

function upsert<T extends { id: string }>(rows: T[], row: T): T[] {
  return rows.some(entry => entry.id === row.id) ? rows.map(entry => (entry.id === row.id ? row : entry)) : [...rows, row];
}

function RiderDialog({ rider, onSaved, onClose }: { rider: RiderRow | null; onSaved: (row: RiderRow) => void; onClose: () => void }) {
  const [name, setName] = useState(rider?.name ?? '');
  const [phone, setPhone] = useState(rider?.phone ?? '');
  const [note, setNote] = useState(rider?.note ?? '');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const errors = {
    name: name.trim() === '' ? 'Enter the rider’s name.' : name.trim().length > 40 ? 'Use at most 40 characters.' : undefined,
    phone: !PHONE_PATTERN.test(phone.trim()) ? 'Enter a phone number like 0300 1234567.' : undefined,
    note: note.trim() !== '' && (note.trim().length < REASON_MIN || note.trim().length > REASON_MAX) ? `A note has ${REASON_MIN} … ${REASON_MAX} characters.` : undefined,
  };
  const valid = !errors.name && !errors.phone && !errors.note;
  async function save(event?: FormEvent) {
    event?.preventDefault();
    setTouched(true);
    if (!valid) return;
    setSaving(true);
    setProblem(null);
    const body: RiderInput = { name: name.trim(), phone: phone.trim(), note: note.trim() === '' ? null : note.trim() };
    try {
      onSaved(rider ? await updateRider(rider.id, body) : await createRider(body));
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      size="small"
      title={rider ? `Edit ${rider.name}` : 'Add rider'}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            Save
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={event => void save(event)} noValidate>
        <Input label="Name" required value={name} onChange={event => setName(event.target.value)} error={touched ? errors.name : undefined} data-autofocus autoComplete="off" />
        <Input label="Phone" required value={phone} inputMode="tel" onChange={event => setPhone(event.target.value)} error={touched ? errors.phone : undefined} autoComplete="off" />
        <Input label="Note (optional)" value={note} onChange={event => setNote(event.target.value)} error={touched ? errors.note : undefined} autoComplete="off" />
        {rider && paisaOf(rider.outstanding) > 0n ? <p className="text-[12.5px] text-warning-700">{rider.name} owes {formatRs(rider.outstanding)} now.</p> : null}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

function AreaDialog({ area, onSaved, onClose }: { area: DeliveryArea | null; onSaved: (row: DeliveryArea) => void; onClose: () => void }) {
  const [name, setName] = useState(area?.name ?? '');
  const [nameUr, setNameUr] = useState(area?.name_ur ?? '');
  const [charge, setCharge] = useState(area ? area.delivery_charge.replace(/\.00$/, '') : '');
  const [minutes, setMinutes] = useState(area ? String(area.return_minutes) : '45');
  const [sortOrder, setSortOrder] = useState(String(area?.sort_order ?? 0));
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const chargePaisa = parseAmount(charge);
  const minutesValue = /^\d{1,4}$/.test(minutes.trim()) ? Number(minutes.trim()) : NaN;
  const sortValue = /^\d{1,4}$/.test(sortOrder.trim()) ? Number(sortOrder.trim()) : NaN;
  const errors = {
    name: name.trim() === '' ? 'Enter the area’s name.' : name.trim().length > 40 ? 'Use at most 40 characters.' : undefined,
    nameUr: nameUr.trim().length > 60 ? 'Use at most 60 characters.' : undefined,
    charge:
      chargePaisa === null ? 'Enter the charge, like 150 (0 for free delivery).' : chargePaisa > paisaOf(AREA_CHARGE_MAX) ? `Not more than ${formatRs(AREA_CHARGE_MAX)}.` : undefined,
    minutes:
      Number.isNaN(minutesValue) || minutesValue < RETURN_MINUTES_MIN || minutesValue > RETURN_MINUTES_MAX
        ? `Enter ${RETURN_MINUTES_MIN} … ${RETURN_MINUTES_MAX} minutes.`
        : undefined,
    sort: Number.isNaN(sortValue) ? 'Enter 0 … 9999.' : undefined,
  };
  const valid = !errors.name && !errors.nameUr && !errors.charge && !errors.minutes && !errors.sort;
  async function save(event?: FormEvent) {
    event?.preventDefault();
    setTouched(true);
    if (!valid || chargePaisa === null) return;
    setSaving(true);
    setProblem(null);
    const body: DeliveryAreaInput = {
      name: name.trim(),
      name_ur: nameUr.trim() === '' ? null : nameUr.trim(),
      delivery_charge: fromPaisa(chargePaisa),
      return_minutes: minutesValue,
      sort_order: sortValue,
    };
    try {
      onSaved(area ? await updateDeliveryArea(area.id, body) : await createDeliveryArea(body));
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      size="small"
      title={area ? `Edit ${area.name}` : 'Add delivery area'}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            Save
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={event => void save(event)} noValidate>
        {area ? (
          <p className="rounded-control bg-info-50 px-3 py-2 text-[13px] font-semibold text-info-700" data-testid="area-new-orders-only">
            Changes new orders only. Orders already taken keep their charge and return time.
          </p>
        ) : null}
        <Input label="Name" required value={name} onChange={event => setName(event.target.value)} error={touched ? errors.name : undefined} data-autofocus autoComplete="off" />
        <Input label="Urdu name (optional)" dir="rtl" lang="ur" value={nameUr} onChange={event => setNameUr(event.target.value)} error={touched ? errors.nameUr : undefined} autoComplete="off" />
        <div className="grid grid-cols-2 gap-3">
          <Input label="Delivery charge (Rs)" required value={charge} inputMode="decimal" onChange={event => setCharge(event.target.value)} error={touched ? errors.charge : undefined} autoComplete="off" />
          <Input
            label="Return time (minutes)"
            required
            value={minutes}
            inputMode="numeric"
            onChange={event => setMinutes(event.target.value)}
            error={touched ? errors.minutes : undefined}
            hint={!errors.minutes ? `Back in ${minutesText(minutesValue)}; late after that.` : undefined}
            autoComplete="off"
          />
        </div>
        <Input label="Order on the list" value={sortOrder} inputMode="numeric" onChange={event => setSortOrder(event.target.value)} error={touched ? errors.sort : undefined} autoComplete="off" />
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}
