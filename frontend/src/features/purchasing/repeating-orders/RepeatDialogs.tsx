import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal, Select, useToast } from '../../../design-system/components';
import { XIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { ROLE_LABELS } from '../../../lib/auth-types';
import { formatDateTime, formatQuantity } from '../../../lib/format';
import type { Item } from '../../items/types';
import { ItemPicker } from '../../stock/ledger/ItemPicker';
import { QUANTITY_INPUT_PATTERN, parseQuantity } from '../../stock/quantity';
import { packOptionsFor, usePackCatalog, useSuppliers, type LoadState } from '../lookups';
import type { Supplier } from '../types';
import { ReasonPrompt } from '../purchase-orders/ReasonDialog';
import { useRequestKeys } from '../supplier-ledger/hooks';
import { amountText } from '../supplier-ledger/messages';
import { ErrorBox } from '../supplier-ledger/parts';
import { SupplierSelect } from '../SupplierPicker';
import { changeRepeatingOrder, createRepeatingOrder, getRepeatingOrder, listRepeatingOrders, skipRepeatDraft, stopRepeatingOrder } from './api';
import { DAY_LABELS, daysText, describeRepeatError, isRepeatCode, plain, repeatPackLabel, WEEK } from './messages';
import { REPEAT_MAX_LINES, type RepeatDraft, type RepeatLineInput, type RepeatOrder, type RepeatOrderDetail, type RLine } from './types';

interface Line {
  key: string;
  itemId: string;
  itemName: string;
  itemCode: string;
  packId: string;
  packLabel: string;
  packUnit: string | undefined;
  quantity: string;
  rate: string;
}

let seed = 0;
const nextKey = () => `repeat-line-${++seed}`;

const fromServer = (line: RLine): Line => ({
  key: nextKey(),
  itemId: line.item.id,
  itemName: line.item.name,
  itemCode: line.item.code,
  packId: line.pack.id,
  packLabel: repeatPackLabel(line.pack),
  packUnit: line.pack.uom_name,
  quantity: plain(line.quantity),
  rate: line.rate === null ? '' : plain(line.rate),
});

const toInput = (line: Line): RepeatLineInput => ({
  pack_variant_id: line.packId,
  quantity: line.quantity.trim(),
  ...(line.rate.trim() ? { rate: line.rate.trim() } : {}),
});

const signature = (days: readonly number[], lines: readonly Line[]) => JSON.stringify([days, lines.map(toInput)]);

/** A positive decimal as the server takes it; `what` names the field in the message. */
function checkDecimal(value: string, required: boolean, what: 'Miqdar' | 'Rate'): string | undefined {
  const text = value.trim();
  if (!text) return required ? `${what} likhein.` : undefined;
  const parsed = QUANTITY_INPUT_PATTERN.test(text) ? parseQuantity(text) : null;
  if (parsed === null || parsed <= 0n) return `${what} sahi likhein, maslan ${what === 'Rate' ? '860 ya 860.50' : '40 ya 2.5'} (zero se zyada).`;
  return undefined;
}

/** Pir … Itwar as pressed / not pressed buttons (picture "Kis din"). */
function DayButtons({ value, onChange, error, disabled }: { value: number[]; onChange: (days: number[]) => void; error: string | undefined; disabled: boolean }) {
  return (
    <div role="group" aria-label="Kis din" className="flex flex-col gap-1.5">
      <span aria-hidden="true" className="text-xs font-semibold text-ink">
        Kis din
      </span>
      <div className="flex flex-wrap gap-1.5">
        {WEEK.map(day => {
          const on = value.includes(day);
          return (
            <button
              key={day}
              type="button"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onChange(on ? value.filter(entry => entry !== day) : [...value, day].sort((a, b) => a - b))}
              className={`min-h-10 min-w-[52px] rounded-control border-[1.5px] px-3 text-[13px] font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50 ${
                on ? 'border-info-700 bg-info-50 text-info-700' : 'border-line-strong bg-canvas text-ink-secondary hover:bg-canvas-hover'
              }`}
            >
              {DAY_LABELS[day]}
            </button>
          );
        })}
      </div>
      {error ? (
        <p role="alert" className="text-xs font-medium text-danger-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * D-6: suppliers that already have a running order (null while unknown). If they cannot be read, every supplier is
 * offered and the server still refuses a second one (409 REPEAT_ORDER_EXISTS).
 */
function useRunningSuppliers(wanted: boolean): ReadonlySet<string> | 'loading' | null {
  const [running, setRunning] = useState<ReadonlySet<string> | 'loading' | null>(wanted ? 'loading' : null);
  useEffect(() => {
    if (!wanted) return;
    let ignore = false;
    listRepeatingOrders('RUNNING').then(
      list => {
        if (!ignore) setRunning(new Set(list.orders.filter(entry => !entry.stopped).map(entry => entry.supplier.id)));
      },
      () => {
        if (!ignore) setRunning(null);
      },
    );
    return () => {
      ignore = true;
    };
  }, [wanted]);
  return running;
}

function withoutRunning(state: LoadState<Supplier[]>, running: ReadonlySet<string> | 'loading' | null): LoadState<Supplier[]> {
  if (state.status !== 'live') return state;
  if (running === 'loading') return { status: 'loading' };
  return running ? { status: 'live', data: state.data.filter(supplier => !running.has(supplier.id)) } : state;
}

const cellInput =
  'h-9 w-full rounded-control border bg-canvas px-2 text-right text-[13px] tabular-nums text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';

/**
 * "Naya repeating order" (no order) and the change of a running one (picture "Repeating order: <supplier>").
 * D-6: the supplier is fixed once made; a change is a new version (`expected_version`), applied from the next draft (D-7).
 * "Band karein" stops it for good. Amounts are only the server's estimate of the saved version.
 */
export function RepeatOrderFormDialog({ order, onSaved, onClose }: { order?: RepeatOrder | undefined; onSaved: (order: RepeatOrder) => void; onClose: () => void }) {
  const can = useCan();
  const toast = useToast();
  const keyFor = useRequestKeys();
  const suppliers = useSuppliers(!order);
  const running = useRunningSuppliers(!order);
  const catalog = usePackCatalog(can('pack_variant.view'));
  const [original] = useState(() => (order ? order.lines.map(fromServer) : []));
  const [supplierId, setSupplierId] = useState(order?.supplier.id ?? '');
  const [days, setDays] = useState<number[]>(order?.days ?? []);
  const [lines, setLines] = useState<Line[]>(original);
  const [expected, setExpected] = useState(order?.version_no ?? 0);
  const [addItem, setAddItem] = useState<Item | null>(null);
  const [addPackId, setAddPackId] = useState('');
  const [pickerKey, setPickerKey] = useState(0);
  const [errors, setErrors] = useState<{ supplier?: string; days?: string; lines?: string; add?: string }>({});
  const [lineErrors, setLineErrors] = useState<Record<string, { quantity?: string; rate?: string; general?: string }>>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);

  const catalogData = catalog.state.status === 'live' ? catalog.state.data : null;
  const used = new Set(lines.map(line => line.packId));
  const addOptions = catalogData && addItem ? packOptionsFor(catalogData, addItem, true).filter(option => !used.has(option.pack.id)) : [];
  const full = lines.length >= REPEAT_MAX_LINES;
  const changed = signature(days, lines) !== signature(order?.days ?? [], original);
  const dirty = changed || (!order && Boolean(supplierId)) || addItem !== null;

  function clear() {
    setFormError(undefined);
    setErrors({});
  }

  function addLine() {
    const option = addOptions.find(entry => entry.pack.id === addPackId);
    if (!addItem || !catalogData || !option) {
      setErrors(current => ({ ...current, add: addItem ? 'Pack chunein.' : 'Pehle item chunein.' }));
      return;
    }
    setLines(current => [
      ...current,
      {
        key: nextKey(),
        itemId: addItem.id,
        itemName: addItem.item_name,
        itemCode: addItem.item_code,
        packId: option.pack.id,
        packLabel: option.label,
        packUnit: catalogData.uomsById.get(option.pack.pack_uom_id)?.name,
        quantity: '',
        rate: '',
      },
    ]);
    setAddItem(null);
    setAddPackId('');
    setPickerKey(value => value + 1);
    clear();
  }

  function update(key: string, patch: Partial<Pick<Line, 'quantity' | 'rate'>>) {
    setLines(current => current.map(line => (line.key === key ? { ...line, ...patch } : line)));
    setLineErrors(current => ({ ...current, [key]: {} }));
    setFormError(undefined);
  }

  function remove(key: string) {
    setLines(current => current.filter(line => line.key !== key));
    clear();
  }

  function showServerError(error: unknown) {
    if (error instanceof ApiError && error.code === 'PACK_INACTIVE' && typeof error.details?.line_no === 'number') {
      const line = lines[error.details.line_no - 1];
      if (line) {
        setLineErrors({ [line.key]: { general: describeRepeatError(error) } });
        return;
      }
    }
    if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      setFormError(error.issues.map(issue => issue.message).join(' '));
      return;
    }
    if (isRepeatCode(error, 'REPEAT_ORDER_CHANGED') && typeof error.details?.current_version === 'number') setExpected(error.details.current_version);
    setFormError(describeRepeatError(error));
  }

  async function submit() {
    const found: typeof errors = {};
    if (!order && !supplierId) found.supplier = 'Supplier chunein.';
    if (days.length === 0) found.days = 'Kam se kam ek din chunein.';
    if (lines.length === 0) found.lines = 'Kam se kam ek item daalein.';
    const perLine: typeof lineErrors = {};
    for (const line of lines) {
      const quantity = checkDecimal(line.quantity, true, 'Miqdar');
      const rate = checkDecimal(line.rate, false, 'Rate');
      if (quantity || rate) perLine[line.key] = { ...(quantity ? { quantity } : {}), ...(rate ? { rate } : {}) };
    }
    setErrors(found);
    setLineErrors(perLine);
    setFormError(undefined);
    if (Object.keys(found).length > 0 || Object.keys(perLine).length > 0) return;
    if (order && !changed) {
      setFormError('Abhi kuch nahi badla.');
      return;
    }
    setSubmitting(true);
    try {
      const body = { days, lines: lines.map(toInput) };
      const saved = order
        ? await changeRepeatingOrder(order.id, { expected_version: expected, ...body }, keyFor(JSON.stringify([order.id, expected, body])))
        : await createRepeatingOrder({ supplier_id: supplierId, ...body }, keyFor(JSON.stringify([supplierId, body])));
      toast.success({ title: order ? 'Repeating order badal gaya' : 'Repeating order ban gaya', detail: order ? 'Agle kache order se lagu hoga.' : undefined });
      onSaved(saved);
    } catch (error) {
      setSubmitting(false);
      showServerError(error);
    }
  }

  let packHint: string | undefined;
  if (catalog.state.status === 'not-allowed') packHint = 'Pack chunne ke liye “List pack variants” ka haq chahiye.';
  else if (catalog.state.status === 'error') packHint = catalog.state.message;
  else if (catalogData && addItem && addOptions.length === 0) packHint = 'Is item ka koi aur chalu pack nahi.';

  return (
    <>
      <Modal
        open
        size="wide"
        title={order ? `Repeating order: ${order.supplier.name}` : 'Naya repeating order'}
        onClose={onClose}
        dismissible={!submitting}
        dirty={dirty}
        footer={({ requestClose }) => (
          <>
            {order ? (
              <Button variant="secondary" onClick={() => setStopping(true)} disabled={submitting} className="mr-auto text-danger-700!">
                Band karein
              </Button>
            ) : null}
            <Button variant="secondary" onClick={requestClose} disabled={submitting}>
              Wapas
            </Button>
            <Button onClick={() => void submit()} loading={submitting}>
              Save karein
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-4">
          {formError ? <ErrorBox>{formError}</ErrorBox> : null}
          {order ? null : (
            <SupplierSelect
              value={supplierId}
              onChange={id => {
                setSupplierId(id);
                clear();
              }}
              activeOnly
              state={withoutRunning(suppliers.state, running)}
              onRetry={suppliers.retry}
              hint="Ek supplier ka ek hi chalta repeating order. Supplier baad mein nahi badalta."
              error={errors.supplier}
              disabled={submitting}
            />
          )}
          <DayButtons
            value={days}
            onChange={next => {
              setDays(next);
              clear();
            }}
            error={errors.days}
            disabled={submitting}
          />

          <fieldset className="flex flex-col gap-2.5 rounded-card border border-line p-3">
            <legend className="px-1 text-xs font-semibold text-ink">Item daalein</legend>
            <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[1fr_1fr_auto]">
              <ItemPicker
                key={pickerKey}
                value={addItem}
                onChange={next => {
                  setAddItem(next);
                  const options = catalogData && next ? packOptionsFor(catalogData, next, true).filter(option => !used.has(option.pack.id)) : [];
                  setAddPackId(options.length === 1 && options[0] ? options[0].pack.id : '');
                  clear();
                }}
                placeholder="Naam ya code"
                disabled={submitting || full}
              />
              <Select
                label="Pack"
                placeholder={!addItem ? 'Pehle item chunein' : addOptions.length > 0 ? 'Pack chunein' : 'Koi chalu pack nahi'}
                options={addOptions.map(option => ({ value: option.pack.id, label: option.label }))}
                value={addPackId}
                onChange={event => {
                  setAddPackId(event.target.value);
                  clear();
                }}
                hint={packHint}
                disabled={submitting || full || !addItem || !catalogData}
              />
              <Button variant="secondary" onClick={addLine} disabled={submitting || full} className="md:mt-[22px]">
                Daalein
              </Button>
            </div>
            {errors.add ? (
              <p role="alert" className="text-xs font-medium text-danger-600">
                {errors.add}
              </p>
            ) : null}
            {full ? <p className="text-[11px] text-ink-muted">Ek repeating order mein zyada se zyada {REPEAT_MAX_LINES} items.</p> : null}
          </fieldset>

          {errors.lines ? (
            <p role="alert" className="text-xs font-medium text-danger-600">
              {errors.lines}
            </p>
          ) : null}
          <div className="overflow-x-auto rounded-control border border-line">
            <table aria-label="Items" className="w-full min-w-[560px] table-fixed text-[13px] tabular-nums">
              <colgroup>
                <col />
                <col className="w-[170px]" />
                <col className="w-[120px]" />
                <col className="w-[130px]" />
                <col className="w-10" />
              </colgroup>
              <thead className="bg-canvas-sunken text-left text-xs font-semibold text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2">Item</th>
                  <th scope="col" className="px-3 py-2">Pack</th>
                  <th scope="col" className="px-2 py-2 text-right">Miqdar</th>
                  <th scope="col" className="px-2 py-2 text-right">Rate (Rs)</th>
                  <th scope="col" className="px-1 py-2">
                    <span className="sr-only">Hatayein</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-5 text-center text-ink-muted">
                      Abhi koi item nahi. Upar item aur pack chun kar “Daalein” dabayein.
                    </td>
                  </tr>
                ) : (
                  lines.map(line => {
                    const lineError = lineErrors[line.key];
                    return (
                      <tr key={line.key} className="align-top">
                        <th scope="row" className="px-3 py-2 pt-3 text-left font-bold text-ink">
                          <span className="block truncate" title={line.itemName}>
                            {line.itemName}
                          </span>
                          {lineError?.general ? (
                            <span role="alert" className="mt-1 block text-xs font-medium text-danger-600">
                              {lineError.general}
                            </span>
                          ) : null}
                        </th>
                        <td className="px-3 py-2 pt-3 text-ink-secondary">
                          <span className="block truncate" title={line.packLabel}>
                            {line.packLabel}
                          </span>
                        </td>
                        <td className="px-2 py-2">
                          <input
                            aria-label={`Miqdar: ${line.itemName}`}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder={line.packUnit ?? 'pack'}
                            value={line.quantity}
                            disabled={submitting}
                            aria-invalid={lineError?.quantity ? true : undefined}
                            onChange={event => update(line.key, { quantity: event.target.value })}
                            className={`${cellInput} ${lineError?.quantity ? 'border-danger-600' : 'border-line-strong'}`}
                          />
                          {lineError?.quantity ? (
                            <span role="alert" className="mt-1 block text-[11px] font-medium text-danger-600">
                              {lineError.quantity}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-2 py-2">
                          <input
                            aria-label={`Rate: ${line.itemName} (zaroori nahi)`}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="zaroori nahi"
                            value={line.rate}
                            disabled={submitting}
                            aria-invalid={lineError?.rate ? true : undefined}
                            onChange={event => update(line.key, { rate: event.target.value })}
                            className={`${cellInput} ${lineError?.rate ? 'border-danger-600' : 'border-line-strong'}`}
                          />
                          {lineError?.rate ? (
                            <span role="alert" className="mt-1 block text-[11px] font-medium text-danger-600">
                              {lineError.rate}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-1 py-2 text-center">
                          <button
                            type="button"
                            aria-label={`Hatayein: ${line.itemName}`}
                            onClick={() => remove(line.key)}
                            disabled={submitting}
                            className="mt-1.5 rounded-control p-1 text-ink-muted hover:bg-canvas-hover hover:text-danger-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
                          >
                            <XIcon className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              <tfoot className="border-t border-line-strong bg-canvas-sunken font-extrabold">
                <tr>
                  <th scope="row" className="px-3 py-2 text-left">
                    Kul andazan
                  </th>
                  <td colSpan={3} className="px-2 py-2 text-right" data-testid="repeat-estimate">
                    {order && !changed ? (order.estimate === null ? '–' : `Rs ${amountText(order.estimate)}`) : <span className="text-xs font-medium text-ink-muted">Save ke baad aayega</span>}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="text-xs text-ink-muted">
            Rate zaroori nahi. Kache order mein price list ka tay rate pehle aata hai, warna yahan ka rate. Supplier ko khud kuch nahi jata.
          </p>
        </div>
      </Modal>
      {stopping && order ? (
        <ReasonPrompt
          title={`${order.supplier.name} ka repeating order band karein?`}
          explain="Band hone ke baad is ka kacha order nahi banega. Dobara chalane ke liye naya repeating order banayein. Purana record rehta hai."
          keepLabel="Wapas"
          confirmLabel="Band karein"
          hint="Zaroori nahi. Record mein rehti hai."
          labels={{ reason: 'Wajah', missing: 'Wajah likhein.' }}
          optional
          describe={describeRepeatError}
          onSubmit={async reason => {
            try {
              const saved = await stopRepeatingOrder(order.id, { expected_version: expected, ...(reason ? { reason } : {}) }, keyFor(JSON.stringify(['stop', order.id, expected, reason])));
              toast.success({ title: 'Repeating order band ho gaya' });
              onSaved(saved);
            } catch (error) {
              if (isRepeatCode(error, 'REPEAT_ORDER_CHANGED') && typeof error.details?.current_version === 'number') setExpected(error.details.current_version);
              throw error;
            }
          }}
          onClose={() => setStopping(false)}
        />
      ) : null}
    </>
  );
}

/** "Is dafa nahi": today's draft becomes no PO (contract 4 skip; once only). */
export function SkipDraftDialog({ draft, onDone, onClose }: { draft: RepeatDraft; onDone: () => void; onClose: () => void }) {
  const toast = useToast();
  const keyFor = useRequestKeys();
  return (
    <ReasonPrompt
      title={`${draft.supplier.name}: is dafa nahi?`}
      explain="Aaj ka yeh kacha order PO nahi banega. Repeating order chalta rahega; agle din par naya kacha order banega."
      keepLabel="Wapas"
      confirmLabel="Is dafa nahi"
      hint="Zaroori nahi. Record mein rehti hai."
      labels={{ reason: 'Wajah', missing: 'Wajah likhein.' }}
      optional
      describe={describeRepeatError}
      onSubmit={async reason => {
        const body = reason ? { reason } : {};
        await skipRepeatDraft(draft.id, body, keyFor(JSON.stringify([draft.id, body])));
        toast.success({ title: `${draft.supplier.name}: is dafa nahi` });
        onDone();
      }}
      onClose={onClose}
    />
  );
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; detail: RepeatOrderDetail };

const who = (entry: { name: string; role: string; at: string }) => (
  <>
    {entry.name} ({ROLE_LABELS[entry.role as keyof typeof ROLE_LABELS] ?? entry.role})
    <span className="block text-xs text-ink-muted">{formatDateTime(entry.at)}</span>
  </>
);

/** Every version of one repeating order, newest first; old versions stay (contract 3). */
export function RepeatHistoryDialog({ order, onClose }: { order: RepeatOrder; onClose: () => void }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  useEffect(() => {
    let ignore = false;
    getRepeatingOrder(order.id).then(
      detail => {
        if (!ignore) setLoad({ status: 'live', detail });
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeRepeatError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [order.id, token]);

  let body: ReactNode;
  if (load.status === 'loading') body = <LoadingState label="Record aa raha hai…" rows={3} />;
  else if (load.status === 'error')
    body = (
      <ErrorState
        title="Record nahi khul saka"
        message={load.message}
        onRetry={() => {
          setLoad({ status: 'loading' });
          setToken(value => value + 1);
        }}
      />
    );
  else
    body = (
      <div className="overflow-x-auto rounded-control border border-line">
        <table aria-label="Repeating order ka record" className="w-full text-[13px] tabular-nums">
          <thead className="bg-canvas-sunken text-left text-xs font-semibold text-ink-muted">
            <tr>
              <th scope="col" className="px-3 py-2">#</th>
              <th scope="col" className="px-3 py-2">Halat</th>
              <th scope="col" className="px-3 py-2">Kis din</th>
              <th scope="col" className="px-3 py-2">Items</th>
              <th scope="col" className="px-3 py-2">Kis ne</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {load.detail.versions.map(version => (
              <tr key={version.version_no} data-testid={`repeat-version-${version.version_no}`} className="align-top">
                <td className="px-3 py-2 text-ink-muted">{version.version_no}</td>
                <td className="px-3 py-2">
                  {version.stopped ? <Badge tone="neutral">Band kiya</Badge> : <Badge tone={version.version_no === 1 ? 'info' : 'neutral'}>{version.version_no === 1 ? 'Banaya' : 'Badla'}</Badge>}
                  {version.reason ? <span className="mt-1 block text-xs text-ink-secondary">{version.reason}</span> : null}
                </td>
                <td className="px-3 py-2">{version.stopped ? '–' : daysText(version.days)}</td>
                <td className="px-3 py-2 text-ink-secondary">
                  {version.stopped
                    ? '–'
                    : version.lines.map(line => (
                        <span key={line.line_no} className="block">
                          {line.item.name} · {formatQuantity(line.quantity).text} {line.pack.uom_name}
                          {line.rate === null ? '' : ` @ ${amountText(line.rate)}`}
                        </span>
                      ))}
                </td>
                <td className="px-3 py-2 text-ink-secondary">{who(version.created)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <Modal
      open
      size="wide"
      title={`Record: ${order.supplier.name}`}
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Wapas
        </Button>
      }
    >
      {body}
    </Modal>
  );
}
