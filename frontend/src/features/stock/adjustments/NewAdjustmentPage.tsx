import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, getButtonClassName, IconButton, Input, LoadingState, NoAccessState, PageIntro, Select, useToast } from '../../../design-system/components';
import { CircleAlertIcon, PlusIcon, XIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatQuantity, plural, unitLabel } from '../../../lib/format';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { LeaveDialog, useLeaveGuard } from '../../../lib/leave-guard';
import type { Item } from '../../items/types';
import { listBalances, listLocations } from '../api';
import { ItemPicker } from '../ledger/ItemPicker';
import { balanceAfterAdjustment, formatQuantityValue, isPositiveQuantity, QUANTITY_INPUT_PATTERN } from '../quantity';
import { usePackLookup, type PackLookup } from '../receiving/pack-lookup';
import type { StockLocation } from '../types';
import { createAdjustment } from './api';
import {
  ADJUSTMENTS_PATH,
  cleanNote,
  countsAtOnce,
  describeAdjustmentError,
  DIRECTION_TEXT,
  DIRECTIONS,
  failedLineNos,
  MAX_LINES,
  NOTE_MAX,
  noteError,
  noteLabel,
  placesFor,
  reasonsFor,
} from './messages';
import { DirectionToggle, useAdjustmentReasons } from './parts';
import type { AdjustmentCreate, AdjustmentReason, Direction } from './types';

interface DraftLine {
  key: number;
  item: Item | null;
  packId: string;
  direction: Direction | null;
  quantity: string;
  reasonId: string;
  note: string;
}
type LineErrors = Partial<Record<'item' | 'direction' | 'quantity' | 'reason' | 'note', string>>;

const emptyLine = (key: number): DraftLine => ({ key, item: null, packId: '', direction: null, quantity: '', reasonId: '', note: '' });
const touched = (line: DraftLine) => line.item !== null || line.quantity.trim() !== '' || line.reasonId !== '' || line.note.trim() !== '' || line.direction !== null;

function lineErrors(line: DraftLine, reasons: readonly AdjustmentReason[]): LineErrors {
  const errors: LineErrors = {};
  const quantity = line.quantity.trim();
  const reason = reasons.find(entry => entry.id === line.reasonId) ?? null;
  if (!line.item) errors.item = 'Item chunein.';
  if (!line.direction) errors.direction = 'Kam ya zyada chunein.';
  if (!quantity) errors.quantity = 'Miqdar likhein.';
  else if (!QUANTITY_INPUT_PATTERN.test(quantity)) errors.quantity = 'Sada number, 6 decimal tak, maslan 2.5.';
  else if (!isPositiveQuantity(quantity)) errors.quantity = 'Miqdar zero se zyada ho.';
  if (!reason) errors.reason = 'Wajah chunein.';
  const note = noteError(line.note, reason);
  if (note) errors.note = note;
  return errors;
}

/**
 * "Naya adjustment" `/stock/adjustments/new` (contract 1.2, 5 `POST /`; design
 * New.dc.html): one location, 1 … 100 lines; each line its item, unit, kam /
 * zyada, quantity, reason (only the open reasons of that direction) and a note
 * where the reason needs one. "Ab hai" is the server's balance and only for
 * `stock.view` (D-10); "Baad mein" and "Minus ho jayega" beside it use the
 * ledger dialog's base-unit helper. No Rs before the save: it is shown from
 * the saved document, which opens after the save. One
 * `Idempotency-Key` per document, kept for Retry while the body is unchanged.
 */
export function NewAdjustmentPage() {
  const can = useCan();
  if (!can('stock.adjust') && !can('stock.adjust.request')) {
    return <NoAccessState title="You don't have access to Stock Adjustments" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <NewAdjustmentForm />;
}

function NewAdjustmentForm() {
  const can = useCan();
  const user = useCurrentUser();
  const toast = useToast();
  const navigate = useNavigate();
  const atOnce = countsAtOnce(user);
  const showStock = can('stock.view');
  const packs = usePackLookup(can('pack_variant.view'));
  const reasons = useAdjustmentReasons();

  const [locations, setLocations] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: StockLocation[] }>({ status: 'loading' });
  const [locationsToken, setLocationsToken] = useState(0);
  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations({ status: 'live', rows });
      },
      (error: unknown) => {
        if (!ignore) setLocations({ status: 'error', message: describeAdjustmentError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [locationsToken]);
  const places = useMemo(() => (locations.status === 'live' ? placesFor(user, locations.rows).filter(location => location.active) : []), [user, locations]);

  const nextKey = useRef(1);
  const [locationId, setLocationId] = useState(user.role === 'KITCHEN' ? (user.kitchen_location?.id ?? '') : '');
  const [lines, setLines] = useState<DraftLine[]>(() => [emptyLine(0)]);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; lines: number[] }>();
  // One key per document: kept for a Retry of the same body, new as soon as the body changes (else 409 IDEMPOTENCY_CONFLICT).
  const [sent, setSent] = useState<{ key: string; body: string } | null>(null);
  const guard = useLeaveGuard(!busy && lines.some(touched));

  const location = places.find(entry => entry.id === locationId) ?? null;
  const allReasons = reasons.state.status === 'live' ? reasons.state.reasons : [];
  const errors = lines.map(line => lineErrors(line, allReasons));
  const valid = location !== null && errors.every(entry => Object.keys(entry).length === 0);

  const edit = (key: number, patch: Partial<DraftLine>) => {
    setFailure(undefined);
    setLines(current => current.map(line => (line.key === key ? { ...line, ...patch } : line)));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFailure(undefined);
    if (!valid || !location) {
      setShowErrors(true);
      return;
    }
    const body: AdjustmentCreate = {
      location_id: location.id,
      lines: lines.map(line => ({
        item_id: line.item!.id,
        ...(line.packId ? { pack_variant_id: line.packId } : {}),
        direction: line.direction!,
        quantity: line.quantity.trim(),
        reason_id: line.reasonId,
        ...(cleanNote(line.note) ? { note: cleanNote(line.note) } : {}),
      })),
    };
    const text = JSON.stringify(body);
    const key = sent && sent.body === text ? sent.key : newIdempotencyKey();
    setSent({ key, body: text });
    setBusy(true);
    try {
      const saved = await createAdjustment(body, key);
      toast.success({
        title: saved.status === 'POSTED' ? `${saved.number} lag gaya` : `${saved.number} likh diya`,
        detail: saved.status === 'POSTED' ? 'Stock badal gaya.' : 'Owner ya Manager ki OK ke baad stock badlega.',
      });
      guard.allowLeave();
      void navigate(`${ADJUSTMENTS_PATH}?open=${encodeURIComponent(saved.id)}`);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'IDEMPOTENCY_CONFLICT') setSent(null);
      setFailure({ message: describeAdjustmentError(error), lines: failedLineNos(error) });
      setBusy(false);
    }
  }

  if (user.role === 'KITCHEN' && !user.kitchen_location) {
    return <EmptyState title="No kitchen is set for your login" message="Ask the Owner to set your main kitchen on Users." />;
  }
  if (locations.status === 'loading' || reasons.state.status === 'loading') return <LoadingState label="Loading…" rows={4} />;
  if (locations.status === 'error') return <ErrorState title="Couldn't load locations" message={locations.message} onRetry={() => setLocationsToken(value => value + 1)} />;
  if (reasons.state.status === 'error') return <ErrorState title="Couldn't load the reasons" message={reasons.state.message} onRetry={reasons.retry} />;

  return (
    <form noValidate onSubmit={event => void submit(event)} aria-label="Naya adjustment" className="flex flex-col gap-4">
      <PageIntro title="Naya adjustment" description="Ek location, kai items. Har line ki apni wajah. Save ke baad badalta ya mitta nahi." />
      <div className="grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Select
          label="Location"
          value={location?.id ?? ''}
          placeholder={places.length === 0 ? 'Koi location nahi jo aap use kar sakein' : 'Chunein…'}
          options={places.map(entry => ({ value: entry.id, label: entry.name }))}
          onChange={event => setLocationId(event.target.value)}
          disabled={busy}
          error={showErrors && !location ? 'Location chunein.' : undefined}
        />
        <Input label="Tareekh" value={`Aaj, ${formatDate(new Date())}`} readOnly disabled />
      </div>

      <ul aria-label="Lines" className="flex flex-col gap-2">
        {lines.map((line, index) => (
          <LineFields
            key={line.key}
            index={index}
            line={line}
            errors={showErrors ? errors[index]! : {}}
            failed={failure?.lines.includes(index + 1) ?? false}
            reasons={allReasons}
            packs={packs}
            locationId={showStock ? (location?.id ?? null) : null}
            busy={busy}
            onEdit={patch => edit(line.key, patch)}
            onRemove={lines.length > 1 ? () => setLines(current => current.filter(entry => entry.key !== line.key)) : undefined}
          />
        ))}
      </ul>
      <div>
        <Button
          variant="secondary"
          disabled={busy || lines.length >= MAX_LINES}
          onClick={() => {
            const key = nextKey.current;
            nextKey.current += 1;
            setLines(current => [...current, emptyLine(key)]);
          }}
        >
          <PlusIcon className="h-4 w-4" /> Item jodein
        </Button>
        {lines.length >= MAX_LINES ? <span className="ml-3 text-[12px] text-ink-muted">Ek adjustment mein {MAX_LINES} lines tak.</span> : null}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[2fr_1fr]">
        <section aria-label="Save ke baad" className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
          <h3 className="text-[15px] font-extrabold text-ink">Save ke baad</h3>
          <p className="text-[13.5px] leading-5 text-ink-secondary">
            {atOnce ? 'Aap Owner ya Manager hain: stock foran badal jata hai.' : 'Owner ya Manager ki OK ke baad stock badalta hai; tab tak "OK ka intezar".'}
          </p>
          <p className="text-[13.5px] leading-5 text-ink-secondary">Minus stock ka qaida wahi rehta hai jo aaj hai.</p>
        </section>
        <section aria-label="Kul" className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
          <h3 className="text-[15px] font-extrabold text-ink">Kul</h3>
          {DIRECTIONS.map(direction => (
            <p key={direction} className="text-[13.5px] leading-5 text-ink-secondary">
              {direction === 'DOWN' ? 'Kam' : 'Zyada'}: {plural(lines.filter(line => line.direction === direction).length, 'line', 'lines')}
            </p>
          ))}
          {can('item.cost.view') ? <p className="text-[12.5px] leading-5 text-ink-muted">Rs save ke baad document par dikhte hain.</p> : null}
        </section>
      </div>

      {failure ? (
        <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
          <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {failure.message}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3.5">
        <Link to={ADJUSTMENTS_PATH} className={getButtonClassName({ variant: 'secondary' })}>
          Wapas
        </Link>
        <Button type="submit" loading={busy}>
          {failure && sent ? 'Dobara koshish' : 'Save karein'}
        </Button>
      </div>
      <LeaveDialog guard={guard} message="Yeh adjustment abhi save nahi hua." />
    </form>
  );
}

function LineFields({
  index,
  line,
  errors,
  failed,
  reasons,
  packs,
  locationId,
  busy,
  onEdit,
  onRemove,
}: {
  index: number;
  line: DraftLine;
  errors: LineErrors;
  /** The server named this line in a refusal (`line_nos`). */
  failed: boolean;
  reasons: readonly AdjustmentReason[];
  packs: PackLookup;
  /** The location to read "Ab hai" at; null without `stock.view` or before a location is chosen. */
  locationId: string | null;
  busy: boolean;
  onEdit: (patch: Partial<DraftLine>) => void;
  onRemove: (() => void) | undefined;
}) {
  const offered = line.direction ? reasonsFor(reasons, line.direction) : [];
  const reason = offered.find(entry => entry.id === line.reasonId) ?? null;
  const itemPacks = line.item ? packs.activePacksFor(line.item) : [];
  const unit = line.item ? unitLabel(line.item.base_uom) : '';
  return (
    <li
      data-testid={`adjustment-line-${index + 1}`}
      className={`grid grid-cols-2 items-start gap-x-3 gap-y-2 rounded-card border bg-canvas px-4 py-3 shadow-card md:grid-cols-6 xl:grid-cols-[minmax(0,2.2fr)_auto_minmax(0,0.9fr)_minmax(0,1.2fr)_minmax(0,1.8fr)_minmax(0,1.5fr)_auto] ${
        failed ? 'border-danger-600' : 'border-line'
      }`}
    >
      <div className="col-span-2 flex flex-col gap-1 md:col-span-3 xl:col-span-1">
        <ItemPicker value={line.item} onChange={item => onEdit({ item, packId: '' })} placeholder="Naam ya code" label={`Item ${index + 1}`} disabled={busy} error={errors.item} />
        {line.item && locationId ? (
          <StockNow itemId={line.item.id} locationId={locationId} unit={unit} direction={line.direction} quantity={line.packId ? '' : line.quantity} />
        ) : null}
      </div>
      <div className="col-span-2 flex flex-col gap-1.5 md:col-span-3 xl:col-span-1">
        <span className="text-xs font-semibold text-ink">Kam / zyada</span>
        <DirectionToggle
          compact
          value={line.direction}
          labels={DIRECTION_TEXT}
          disabled={busy}
          onChange={direction => onEdit({ direction, reasonId: reasonsFor(reasons, direction).some(entry => entry.id === line.reasonId) ? line.reasonId : '' })}
        />
        {errors.direction ? <p role="alert" className="text-xs font-medium text-danger-600">{errors.direction}</p> : null}
      </div>
      <div className="md:col-span-2 xl:col-span-1">
        <Input label="Miqdar" inputMode="decimal" autoComplete="off" value={line.quantity} onChange={event => onEdit({ quantity: event.target.value })} disabled={busy} error={errors.quantity} />
      </div>
      <div className="md:col-span-2 xl:col-span-1">
        <Select
          label="Unit"
          value={itemPacks.some(pack => pack.id === line.packId) ? line.packId : ''}
          options={[{ value: '', label: line.item ? unit : 'Base unit' }, ...itemPacks.map(pack => ({ value: pack.id, label: packs.packLabel(pack.id, unit) }))]}
          onChange={event => onEdit({ packId: event.target.value })}
          disabled={busy || !line.item}
        />
      </div>
      <div className="col-span-2 xl:col-span-1">
        <Select
          label="Wajah"
          value={reason?.id ?? ''}
          placeholder={line.direction ? 'Chunein…' : 'Pehle kam / zyada chunein'}
          options={offered.map(entry => ({ value: entry.id, label: entry.name }))}
          onChange={event => onEdit({ reasonId: event.target.value })}
          disabled={busy || !line.direction}
          error={errors.reason}
        />
      </div>
      <div className="col-span-2 md:col-span-5 xl:col-span-1">
        <Input label={noteLabel(reason)} value={line.note} maxLength={NOTE_MAX + 20} dir="auto" onChange={event => onEdit({ note: event.target.value })} disabled={busy} error={errors.note} />
      </div>
      <div className="col-span-2 flex justify-end md:col-span-1 md:pt-[22px]">
        {onRemove ? (
          <IconButton label={`Line ${index + 1} hatayein`} icon={<XIcon />} onClick={onRemove} disabled={busy} />
        ) : null}
      </div>
    </li>
  );
}

/**
 * "Ab hai": the pair's balance as `GET /stock/balances` sends it (`stock.view`); nothing is shown when it sends none.
 * "Baad mein" beside it for a base-unit quantity, by the ledger dialog's exact helper (a pack line shows none: the
 * server converts packs); each line is shown on its own, the server adds up lines of one item.
 */
function StockNow({ itemId, locationId, unit, direction, quantity }: { itemId: string; locationId: string; unit: string; direction: Direction | null; quantity: string }) {
  const pair = `${itemId}:${locationId}`;
  const [answer, setAnswer] = useState<{ pair: string; quantity: string | null } | null>(null);
  useEffect(() => {
    let ignore = false;
    listBalances({ item_id: itemId, location_id: locationId }).then(
      rows => {
        if (!ignore) setAnswer({ pair, quantity: rows[0]?.quantity ?? null });
      },
      () => {
        if (!ignore) setAnswer(null);
      },
    );
    return () => {
      ignore = true;
    };
  }, [itemId, locationId, pair]);
  // Nothing while loading or when the read failed: no figure is better than a wrong one.
  if (answer?.pair !== pair) return null;
  if (answer.quantity === null) {
    return (
      <p className="text-[12px] text-ink-muted" data-testid="stock-now">
        Ab hai: yahan koi stock entry nahi
      </p>
    );
  }
  const after = balanceAfterAdjustment(answer.quantity, quantity, direction);
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-muted" data-testid="stock-now">
      <span>
        Ab hai: {formatQuantity(answer.quantity).text} {unit}
      </span>
      {after !== null ? (
        <span className={after < 0n ? 'font-semibold text-warning-700' : 'font-semibold text-ink-secondary'}>
          Baad mein: {formatQuantityValue(after)} {unit}
        </span>
      ) : null}
      {after !== null && after < 0n ? <Badge tone="warning">Minus ho jayega</Badge> : null}
    </p>
  );
}
