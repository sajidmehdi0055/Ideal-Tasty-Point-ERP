import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, ErrorState, LoadingState, Modal, NoAccessState, useToast, useToastPlacement } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { useExtraLiveTopics } from '../../notifications/NotificationsProvider';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import { addOrderLines, createOrder, getPosStart } from '../api';
import { readSellingMenu, useSellingMenu } from '../menu-cache';
import { describePosError } from '../messages';
import type { AddLinesBody, CreateOrderBody, OrderType, PosOrder, PosStart, SellingItem } from '../types';
import { AvailabilityPanel } from './AvailabilityPanel';
import {
  CART_LINES_MAX,
  cartTotal,
  describeEntry,
  indexMenu,
  newEntryKey,
  sameItem,
  snapshotPrices,
  toCartLine,
  validateCustomer,
  withQuantity,
  type CartEntry,
  type CustomerErrors,
  type CustomerFields,
  type MenuIndex,
} from './cart';
import { CartPanel, type CartMode } from './CartPanel';
import { CloseDayDialog, useStartDay } from './DayDialogs';
import { DealSheet, type DealChoice } from './DealSheet';
import { useHandOver } from './HandOver';
import { ItemSheet, type ItemChoice } from './ItemSheet';
import { OrderBoard, type BoardTab } from './OrderBoard';
import { OrderDetail } from './OrderDetail';
import { SellPanel } from './SellPanel';
import { clearPendingSend, loadCounterId, loadPendingSend, saveCounterId, savePendingSend, type PendingSend } from './send-store';
import { karachiToday, orderHandle, orderLabel, shortDate, TouchButton } from './shared';
import { usePosBoard } from './use-board';

/** A send that gets no answer in this time shows "Retry" (same key and body: the server answers the first result). */
export const SEND_TIMEOUT_MS = 20_000;

const EMPTY_CUSTOMER: CustomerFields = { tableId: '', name: '', phone: '', address: '' };

/**
 * The Counter — the POS selling screen and the order board
 * (docs/engineering/pos-2-contract.md 11.2, 11.3; `pos.order.view`, selling
 * needs `pos.order.create`). Opens with `GET /api/pos/start` and the cached
 * selling menu (usually a 304); the cart is built in the browser without a
 * request; Send makes one `POST` with an `Idempotency-Key` (11.7). The board
 * follows POS_ORDER live rows, which this page adds to the app stream only
 * while it is open (9.5).
 */
export function PosPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.order.view')) {
    return <NoAccessState title="You don't have access to the Counter" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PosScreen />;
}

type StartState = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'live'; start: PosStart; offsetMs: number };

function retryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.code === 'NETWORK_ERROR' || error.code === 'TIMEOUT' || error.status === 0 || error.status >= 500;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ApiError(0, 'TIMEOUT', 'The server did not answer in time. Retry sends the same order again safely.')),
      ms,
    );
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function PosScreen() {
  const user = useCurrentUser();
  const toast = useToast();
  // "Sent" toasts at the top, one at a time: never over Send to kitchen (review fix MINOR-2).
  useToastPlacement('top');
  const canSell = can(user, 'pos.order.create');
  const canHandOver = can(user, 'pos.order.done');
  const canManageDay = can(user, 'pos.day.manage');
  const canAvailability = can(user, 'menu.availability');

  // --- Start data (6.3) -------------------------------------------------------
  const [startState, setStartState] = useState<StartState>({ status: 'loading' });
  const [startToken, setStartToken] = useState(0);
  const reloadStart = useCallback(() => setStartToken(value => value + 1), []);
  const board = usePosBoard({ onDataReset: reloadStart });
  const { applyStart } = board;
  useEffect(() => {
    let ignore = false;
    getPosStart().then(
      start => {
        if (ignore) return;
        applyStart(start);
        setStartState({ status: 'live', start, offsetMs: Date.parse(start.server_time) - Date.now() || 0 });
      },
      (error: unknown) => {
        if (ignore) return;
        // A re-read that fails keeps the rows on screen (11.6: live reloads keep rows).
        setStartState(current => (current.status === 'live' ? current : { status: 'error', error }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [startToken, applyStart]);
  const start = startState.status === 'live' ? startState.start : null;
  const day = start?.day ?? null;

  // POS_ORDER on the app stream only while the Counter is open (9.5). A fresh connection caught nothing up: read again.
  useExtraLiveTopics(['POS_ORDER'], hello => {
    if (hello.fresh) reloadStart();
  });

  // --- Menu (POS-1 cache) -------------------------------------------------------
  const { state: menuState, retry: retryMenu } = useSellingMenu();
  const menu = menuState.status === 'live' ? menuState.menu : null;
  const index = useMemo<MenuIndex | null>(() => (menu ? indexMenu(menu) : null), [menu]);

  // --- Counter of this device (O-15) ------------------------------------------
  const [counterId, setCounterIdState] = useState<string | null>(loadCounterId);
  const counter = start?.counters.find(entry => entry.id === counterId) ?? null;
  const chooseCounter = (id: string) => {
    saveCounterId(id);
    setCounterIdState(id);
  };
  const [counterDialog, setCounterDialog] = useState(false);
  const mustChooseCounter = canSell && start !== null && counter === null;

  // --- Cart ---------------------------------------------------------------------
  const [entries, setEntries] = useState<CartEntry[]>([]);
  const [mode, setMode] = useState<CartMode>({ kind: 'NEW' });
  const [orderType, setOrderType] = useState<OrderType>('TAKEAWAY');
  const [customer, setCustomer] = useState<CustomerFields>(EMPTY_CUSTOMER);
  const [customerErrors, setCustomerErrors] = useState<CustomerErrors>({});
  const [serverBlocked, setServerBlocked] = useState<ReadonlyMap<string, string>>(new Map());
  const [sheet, setSheet] = useState<{ item: SellingItem; editKey: string | null } | null>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; pending: PendingSend } | null>(null);
  const owner = { userId: user.id, branchId: user.branch_id };
  const [restored, setRestored] = useState<PendingSend | null>(() => loadPendingSend(owner));
  /** The key of the current cart (11.7): made at the first Send, kept while the cart and its body are unchanged. */
  const keyRef = useRef<{ key: string; body: string } | null>(null);

  /** Any change of what would be sent: a new key at the next Send, and a failed send is not retried. */
  const touched = useCallback(() => {
    keyRef.current = null;
    setFailure(current => {
      if (current) clearPendingSend();
      return null;
    });
  }, []);

  const changeEntries = useCallback(
    (update: (current: CartEntry[]) => CartEntry[]) => {
      setEntries(update);
      touched();
    },
    [touched],
  );

  const views = useMemo(() => (index ? entries.map(entry => describeEntry(entry, index)) : []), [entries, index]);
  const total = useMemo(() => (index ? cartTotal(entries, index) : '0.00'), [entries, index]);

  function addItem(item: SellingItem, choice: ItemChoice, editKey: string | null) {
    if (!index) return;
    const base = { kind: 'ITEM' as const, itemId: item.id, sizeId: choice.sizeId, addonIds: choice.addonIds, instruction: choice.instruction };
    changeEntries(current => {
      if (editKey) {
        return current.map(entry =>
          entry.key === editKey ? { ...base, key: editKey, quantity: choice.quantity, seen: { ...snapshotPrices({ ...base, key: editKey, quantity: choice.quantity }, index), ...entry.seen } } : entry,
        );
      }
      const same = current.find(entry => sameItem(entry, base));
      if (same) return current.map(entry => (entry === same ? { ...entry, quantity: Math.min(99, entry.quantity + choice.quantity) } : entry));
      const key = newEntryKey();
      return [...current, { ...base, key, quantity: choice.quantity, seen: snapshotPrices({ ...base, key, quantity: choice.quantity }, index) }];
    });
    setServerBlocked(current => (editKey && current.has(editKey) ? withoutKey(current, editKey) : current));
  }

  function addDeal(deal: SellingItem, choice: DealChoice, editKey: string | null) {
    if (!index) return;
    const key = editKey ?? newEntryKey();
    const base = { kind: 'DEAL' as const, key, itemId: deal.id, quantity: choice.quantity, parts: choice.parts };
    const entry = { ...base, seen: snapshotPrices(base, index) };
    changeEntries(current => (editKey ? current.map(existing => (existing.key === editKey ? { ...entry, seen: { ...entry.seen, ...existing.seen } } : existing)) : [...current, entry]));
    setServerBlocked(current => (editKey && current.has(editKey) ? withoutKey(current, editKey) : current));
  }

  /** A tile tap: one size and no add-ons → added at once (another tap adds 1); otherwise the sheet. */
  function pick(item: SellingItem) {
    if (!canSell || sending) return;
    if (item.kind === 'ITEM' && item.sizes.length === 1 && item.addon_group_ids.length === 0) {
      addItem(item, { sizeId: item.sizes[0]!.id, addonIds: [], instruction: '', quantity: 1 }, null);
      return;
    }
    setSheet({ item, editKey: null });
  }

  function editEntry(key: string) {
    const entry = entries.find(candidate => candidate.key === key);
    const item = entry && index?.items.get(entry.itemId);
    if (!entry || !item) return;
    setSheet({ item, editKey: key });
  }

  function removeEntry(key: string) {
    changeEntries(current => current.filter(entry => entry.key !== key));
    setServerBlocked(current => (current.has(key) ? withoutKey(current, key) : current));
  }

  function setQuantity(key: string, quantity: number) {
    if (!index) return;
    changeEntries(current => current.map(entry => (entry.key === key ? withQuantity(entry, quantity, index) : entry)));
  }

  function changeCustomer(change: Partial<CustomerFields>) {
    setCustomer(current => ({ ...current, ...change }));
    setCustomerErrors(current => {
      const next = { ...current };
      for (const field of Object.keys(change) as (keyof CustomerFields)[]) delete next[field];
      return next;
    });
    touched();
  }

  function changeOrderType(type: OrderType) {
    setOrderType(type);
    setCustomerErrors({});
    touched();
  }

  function resetCart() {
    setEntries([]);
    setCustomer(EMPTY_CUSTOMER);
    setCustomerErrors({});
    setOrderType('TAKEAWAY');
    setServerBlocked(new Map());
    setMode({ kind: 'NEW' });
    keyRef.current = null;
  }

  const lineProblem = views.some(view => view.problem !== null || view.total === null) || entries.some(entry => serverBlocked.has(entry.key));
  let sendBlocked: string | null = null;
  if (!index) sendBlocked = 'The menu is loading.';
  else if (!day) sendBlocked = 'Start the business day first.';
  else if (mode.kind === 'NEW' && !counter) sendBlocked = "Choose this device's counter first.";
  else if (lineProblem) sendBlocked = 'Remove the lines marked in red to send.';
  else if (entries.length > CART_LINES_MAX) sendBlocked = `An order has at most ${CART_LINES_MAX} lines. Send these and add the rest to the order.`;

  // --- Send (6.5 / 6.6, 11.7) ------------------------------------------------------
  async function deliver(pending: PendingSend, sentKeys: string[]) {
    setSending(true);
    setFailure(null);
    try {
      const request =
        pending.kind === 'CREATE' ? createOrder(pending.body, pending.key) : addOrderLines(pending.orderId, pending.body, pending.key);
      const order = await withTimeout(request, SEND_TIMEOUT_MS);
      clearPendingSend();
      setRestored(null);
      board.applySaved(order);
      toast.success({ title: pending.kind === 'CREATE' ? `${orderLabel(order)} sent` : `Added to ${orderLabel(order)}` });
      if (sentKeys.length > 0) resetCart();
    } catch (error) {
      if (retryable(error)) {
        const message =
          error instanceof ApiError && error.code === 'TIMEOUT'
            ? error.message
            : 'The order did not reach the server (or its answer was lost). Retry sends the same order again safely — it is never taken twice.';
        setFailure({ message, pending });
        return;
      }
      clearPendingSend();
      setRestored(null);
      keyRef.current = null;
      handleRefusal(error, sentKeys);
    } finally {
      setSending(false);
    }
  }

  function handleRefusal(error: unknown, sentKeys: string[]) {
    const code = error instanceof ApiError ? error.code : '';
    if (code === 'MENU_CHANGED') {
      // Re-read the menu once; the cart recomputes and marks the changed lines (11.2).
      void readSellingMenu().catch(() => undefined);
      toast.error({ title: 'Prices changed', detail: 'The cart shows the new prices. Check them with the customer, then send again.' });
      return;
    }
    if ((code === 'ITEM_NOT_AVAILABLE' || code === 'DEAL_CHOICE_INVALID') && error instanceof ApiError) {
      const lines = Array.isArray(error.details?.lines) ? (error.details.lines as { line_index?: unknown }[]) : [];
      const marked = new Map(serverBlocked);
      for (const line of lines) {
        const key = typeof line.line_index === 'number' ? sentKeys[line.line_index] : undefined;
        if (key) marked.set(key, code === 'ITEM_NOT_AVAILABLE' ? 'Not available today' : 'This deal changed on the menu — remove it and add it again');
      }
      setServerBlocked(marked);
      void readSellingMenu().catch(() => undefined);
      toast.error({ title: code === 'ITEM_NOT_AVAILABLE' ? 'Some items are not available today' : 'A deal changed', detail: describePosError(error) });
      return;
    }
    if (code === 'NO_OPEN_DAY' || code === 'DAY_NOT_OPEN') {
      reloadStart();
      toast.error({ title: 'Day not started', detail: describePosError(error) });
      return;
    }
    if (code === 'COUNTER_INACTIVE' || code === 'POS_COUNTER_NOT_FOUND') {
      setCounterIdState(null);
      reloadStart();
    }
    if (code === 'TABLE_INACTIVE' || code === 'POS_TABLE_NOT_FOUND') {
      setCustomerErrors({ tableId: 'This table is switched off. Choose another table.' });
      reloadStart();
    }
    if (code === 'ORDER_DONE' || code === 'POS_ORDER_NOT_FOUND') setMode({ kind: 'NEW' });
    toast.error({ title: "The order was not sent", detail: describePosError(error) });
  }

  function send() {
    if (!index || sending || sendBlocked) return;
    const lines = entries.map(entry => toCartLine(entry, index));
    const sentKeys = entries.map(entry => entry.key);
    let pending: PendingSend;
    if (mode.kind === 'NEW') {
      const errors = validateCustomer(orderType, customer);
      setCustomerErrors(errors);
      if (Object.keys(errors).length > 0 || !counter) return;
      const name = customer.name.trim();
      const phone = customer.phone.trim();
      const body: CreateOrderBody = {
        pos_counter_id: counter.id,
        order_type: orderType,
        ...(orderType === 'DINE_IN' ? { pos_table_id: customer.tableId } : {}),
        ...(orderType !== 'DINE_IN' && name ? { customer_name: name } : {}),
        ...(orderType !== 'DINE_IN' && phone ? { customer_phone: phone } : {}),
        ...(orderType === 'DELIVERY' ? { delivery_address: customer.address.trim() } : {}),
        menu_version: index.menu.menu_version,
        expected_total: total,
        lines,
      };
      pending = { ...owner, key: '', kind: 'CREATE', orderId: null, label: 'New order', body };
    } else {
      const body: AddLinesBody = { menu_version: index.menu.menu_version, expected_batch_total: total, lines };
      pending = { ...owner, key: '', kind: 'ADD_LINES', orderId: mode.order.id, label: orderLabel(mode.order), body };
    }
    const bodyText = JSON.stringify(pending.body);
    if (!keyRef.current || keyRef.current.body !== bodyText) keyRef.current = { key: newIdempotencyKey(), body: bodyText };
    pending = { ...pending, key: keyRef.current.key };
    savePendingSend(pending);
    void deliver(pending, sentKeys);
  }

  // Ctrl+Enter sends (keyboard friendly).
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        sendRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // --- Board, detail, hand-over --------------------------------------------------------
  const [view, setView] = useState<'SELL' | 'ORDERS'>(canSell ? 'SELL' : 'ORDERS');
  const [boardTab, setBoardTab] = useState<BoardTab>('IN_KITCHEN');
  const [detailId, setDetailId] = useState<string | null>(null);
  const handOver = useHandOver(order => board.applySaved(order));
  const [availabilityOpen, setAvailabilityOpen] = useState(false);
  const [closeDayOpen, setCloseDayOpen] = useState(false);
  const startDay = useStartDay(() => reloadStart());

  // --- Render ---------------------------------------------------------------------------
  if (startState.status === 'loading') return <LoadingState label="Opening the Counter…" />;
  if (startState.status === 'error') {
    if (startState.error instanceof ApiError && startState.error.status === 403) {
      return <NoAccessState title="You don't have access to the Counter" who="" message={NO_PERMISSION_MESSAGE} />;
    }
    return <ErrorState title="Couldn't open the Counter" message={describePosError(startState.error)} onRetry={reloadStart} />;
  }
  const liveStart = startState.start;
  const today = karachiToday();

  let sellArea;
  if (menuState.status === 'error') sellArea = <ErrorState title="Couldn't load the menu" message={describePosError(menuState.error)} onRetry={retryMenu} />;
  else if (!menu || !index) sellArea = <LoadingState label="Loading the menu…" />;
  else
    sellArea = (
      <div className="grid min-h-[calc(100vh-190px)] grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 rounded-card border border-line bg-canvas p-3 shadow-card">
          {menu.categories.length === 0 ? (
            <p className="p-6 text-center text-[13.5px] text-ink-muted">Nothing is offered on the POS yet. An Owner sets up the menu under POS setup.</p>
          ) : (
            <SellPanel menu={menu} onPick={pick} />
          )}
        </div>
        <CartPanel
          views={views}
          serverBlocked={serverBlocked}
          total={total}
          mode={mode}
          orderType={orderType}
          onOrderType={changeOrderType}
          tables={liveStart.tables}
          customer={customer}
          onCustomer={changeCustomer}
          customerErrors={customerErrors}
          onQuantity={setQuantity}
          onRemove={removeEntry}
          onEdit={editEntry}
          onSend={send}
          onCancelAdd={() => {
            setMode({ kind: 'NEW' });
            touched();
          }}
          sending={sending}
          sendBlocked={sendBlocked}
          failure={failure?.message ?? null}
          onRetry={() => failure && void deliver(failure.pending, entries.map(entry => entry.key))}
        />
      </div>
    );

  const detailRow = detailId ? board.rowById(detailId) : undefined;

  return (
    <div className="flex flex-col gap-3">
      <header className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-canvas px-3 py-2 shadow-card">
        <h1 className="mr-2 text-[18px] font-extrabold text-ink">Counter</h1>
        {day ? (
          <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink-secondary" data-testid="day-status">
            <Badge tone="success" dot>
              Day {shortDate(day.business_date)}
            </Badge>
            {day.business_date !== today ? (
              <span className="font-semibold text-warning-700">Day started on {shortDate(day.business_date)} — close it when service ends</span>
            ) : null}
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-2 text-[13px]" data-testid="day-status">
            <Badge tone="warning" dot>
              Day not started
            </Badge>
            {canManageDay ? (
              <Button size="sm" onClick={startDay.start} loading={startDay.starting}>
                Start day
              </Button>
            ) : (
              <span className="text-ink-secondary">Ask a Cashier or Manager to start the day.</span>
            )}
            <Button size="sm" variant="secondary" onClick={reloadStart}>
              Check again
            </Button>
          </span>
        )}
        {canSell && counter ? (
          <Button size="sm" variant="ghost" onClick={() => setCounterDialog(true)} aria-label={`Counter ${counter.name}: change`}>
            {counter.name}
          </Button>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {canAvailability && menu ? (
            <Button size="sm" variant="secondary" onClick={() => setAvailabilityOpen(true)}>
              Not available today
            </Button>
          ) : null}
          {canManageDay && day ? (
            <Button size="sm" variant="secondary" onClick={() => setCloseDayOpen(true)}>
              Close day
            </Button>
          ) : null}
          {canManageDay ? (
            <Link to="/pos/days" className="px-2 text-[13px] font-semibold text-ink-secondary hover:text-ink">
              Business days
            </Link>
          ) : null}
        </div>
      </header>

      {restored && !failure ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-control border border-warning-50 bg-warning-50 px-3 py-2 text-[13px] text-warning-700">
          <span className="min-w-0 flex-1">
            An order was being sent when this page was closed ({restored.label}). Send it again — if it already arrived, it is not taken twice.
          </span>
          <Button size="sm" onClick={() => void deliver(restored, [])} loading={sending}>
            Send again
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              clearPendingSend();
              setRestored(null);
            }}
          >
            Discard
          </Button>
        </div>
      ) : null}

      <div role="tablist" aria-label="Counter" className="flex gap-2">
        {canSell ? (
          <button
            type="button"
            role="tab"
            aria-selected={view === 'SELL'}
            onClick={() => setView('SELL')}
            className={`min-h-12 rounded-control border px-5 text-[15px] font-bold ${view === 'SELL' ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
          >
            {mode.kind === 'ADD' ? `Adding to ${orderHandle(mode.order)}` : 'New order'}
          </button>
        ) : null}
        <button
          type="button"
          role="tab"
          aria-selected={view === 'ORDERS'}
          onClick={() => setView('ORDERS')}
          data-highlighted={board.highlighted.size > 0 || undefined}
          className={`min-h-12 rounded-control border px-5 text-[15px] font-bold ${
            view === 'ORDERS' ? 'border-action bg-action text-on-action' : board.highlighted.size > 0 ? 'border-success-600 bg-success-50 text-success-700' : 'border-line-strong bg-canvas text-ink'
          }`}
        >
          Orders · {board.inKitchen.length} in kitchen · {board.ready.length} ready
        </button>
      </div>

      {view === 'SELL' && canSell ? (
        sellArea
      ) : (
        <OrderBoard
          board={board}
          tab={boardTab}
          onTab={setBoardTab}
          clockOffsetMs={startState.offsetMs}
          canHandOver={canHandOver}
          handOverBusyId={handOver.busyId}
          onOpen={row => setDetailId(row.id)}
          onHandOver={row => handOver.start({ id: row.id, label: orderLabel(row) })}
        />
      )}

      {sheet && index ? (
        sheet.item.kind === 'DEAL' ? (
          <DealSheet
            deal={sheet.item}
            index={index}
            initial={sheetInitialDeal(entries, sheet.editKey)}
            onClose={() => setSheet(null)}
            onAdd={choice => {
              addDeal(sheet.item, choice, sheet.editKey);
              setSheet(null);
            }}
          />
        ) : (
          <ItemSheet
            item={sheet.item}
            index={index}
            initial={sheetInitialItem(entries, sheet.editKey)}
            onClose={() => setSheet(null)}
            onAdd={choice => {
              addItem(sheet.item, choice, sheet.editKey);
              setSheet(null);
            }}
          />
        )
      ) : null}

      {detailId ? (
        <OrderDetail
          orderId={detailId}
          row={detailRow}
          canAddItems={canSell}
          canHandOver={canHandOver}
          handOverBusy={handOver.busyId === detailId}
          onAddItems={order => addItemsTo(order)}
          onHandOver={order => handOver.start({ id: order.id, label: orderLabel(order) })}
          onClose={() => setDetailId(null)}
        />
      ) : null}
      {handOver.dialog}

      {(mustChooseCounter || counterDialog) && liveStart ? (
        <CounterDialog
          counters={liveStart.counters}
          current={counter?.id ?? null}
          forced={mustChooseCounter}
          onChoose={id => {
            chooseCounter(id);
            setCounterDialog(false);
          }}
          onClose={() => setCounterDialog(false)}
        />
      ) : null}

      {availabilityOpen && menu ? (
        <AvailabilityPanel menu={menu} onChanged={() => void readSellingMenu().catch(() => undefined)} onClose={() => setAvailabilityOpen(false)} />
      ) : null}
      {closeDayOpen && day ? (
        <CloseDayDialog
          day={day}
          onOrderDone={order => board.applySaved(order)}
          onClosed={() => {
            setCloseDayOpen(false);
            reloadStart();
          }}
          onClose={() => setCloseDayOpen(false)}
        />
      ) : null}
    </div>
  );

  function addItemsTo(order: PosOrder) {
    setDetailId(null);
    setMode({ kind: 'ADD', order });
    setView('SELL');
    touched();
  }
}

function withoutKey(map: ReadonlyMap<string, string>, key: string): Map<string, string> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

function sheetInitialItem(entries: CartEntry[], key: string | null): ItemChoice | undefined {
  const entry = key ? entries.find(candidate => candidate.key === key) : undefined;
  return entry?.kind === 'ITEM'
    ? { sizeId: entry.sizeId, addonIds: entry.addonIds, instruction: entry.instruction, quantity: entry.quantity }
    : undefined;
}

function sheetInitialDeal(entries: CartEntry[], key: string | null): DealChoice | undefined {
  const entry = key ? entries.find(candidate => candidate.key === key) : undefined;
  return entry?.kind === 'DEAL' ? { quantity: entry.quantity, parts: entry.parts } : undefined;
}

/** The counter this device sells at (O-15: chosen once per device; a switched-off counter asks again). */
function CounterDialog({
  counters,
  current,
  forced,
  onChoose,
  onClose,
}: {
  counters: { id: string; name: string }[];
  current: string | null;
  forced: boolean;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal open size="small" title="Which counter is this?" onClose={onClose} dismissible={!forced}>
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] text-ink-secondary">This device remembers the counter. Orders sent from here are recorded at it.</p>
        {counters.length === 0 ? (
          <p role="alert" className="text-[13.5px] font-medium text-warning-700">
            No POS counter is set up. An Owner adds one under POS setup → Counters.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {counters.map(entry => (
              <TouchButton key={entry.id} pressed={entry.id === current} onClick={() => onChoose(entry.id)} className="text-center">
                {entry.name}
              </TouchButton>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
