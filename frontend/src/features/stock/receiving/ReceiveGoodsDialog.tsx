import { useCallback, useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { ItemLevels } from '../../items/types';
import { Badge, Button, Input, Modal, Select, useToast } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon, PlusIcon } from '../../../design-system/icons';
import { ApiError, SERVER_UNREACHABLE_MESSAGE } from '../../../lib/api-client';
import { INACTIVE_MASTER_MESSAGES, inactiveMasterMessage } from '../../../lib/inactive-masters';
import { formatQuantity, isValidCalendarDate, karachiToday, unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import type { ItemLookup } from '../item-lookup';
import { AgreedRateNote, useAgreedRatePrefill, useAgreedRates } from '../../purchasing/price-list/agreed-rate';
import { codeSuffix, describeStockError } from '../format';
import { ItemPicker } from '../ledger/ItemPicker';
import { locationPath, orderLocationTree } from '../locations-tree';
import { formatQuantityValue, parseQuantity } from '../quantity';
import type { StockLocation } from '../types';
import {
  createReceipt,
  getItemWithLevels,
  getPurchaseOrder,
  getPaymentAccounts,
  getRateComparison,
  getSupplierBalance,
  listPurchaseOrders,
  listSuppliers,
} from './api';
import { BillFilePicker, PHOTO_NOT_SAVED_MESSAGE, uploadBillFiles } from './components/BillFiles';
import { BillTotalsPanel, type PaymentAccountsState, type SupplierBalanceState } from './components/BillTotalsPanel';
import { useCan } from '../../../lib/auth';
import {
  checkPositiveDecimal,
  computeBill,
  EMPTY_BILL_FORM,
  formatPlainDate,
  formatRs,
  givenParts,
  lineAmount,
  lineIndexFromMessage,
  multiplyQuantities,
  PAID_OVER_TOTAL,
  RATE_LOOKUP_DEBOUNCE_MS,
  type BillErrors,
  type BillForm,
} from './helpers';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { serverPartErrors } from '../../purchasing/payment-parts/parts-form';
import type { PackLookup } from './pack-lookup';
import { PurchaseOrderSelect } from './PurchaseOrderSelect';
import { SupplierSelect } from './SupplierSelect';
import {
  MAX_BILL_NO_CHARS,
  MAX_RECEIPT_LINES,
  OPEN_PO_STATUSES,
  PURCHASE_ORDER_STATUS_LABELS,
  type GoodsReceipt,
  type GoodsReceiptInput,
  type GoodsReceiptLineInput,
  type PurchaseOrder,
  type PurchaseOrderLine,
  type PurchaseOrderSummary,
  type Supplier,
} from './types';

type Mode = 'direct' | 'po';

type Loadable<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; value: T };

interface DirectLine {
  key: string;
  item: Item | null;
  packId: string;
  quantity: string;
  rate: string;
}

interface PoLineInput {
  quantity: string;
  rate: string;
}

interface LineErrors {
  item?: string;
  pack?: string;
  quantity?: string;
  rate?: string;
  line?: string;
}

interface FieldErrors {
  supplier?: string | undefined;
  location?: string | undefined;
  date?: string | undefined;
  billNo?: string | undefined;
  po?: string | undefined;
  lines?: string | undefined;
  /** By direct-line key or PO line id. */
  line?: Record<string, LineErrors>;
  /** Mahir 4.2: the bill panel's fields. */
  bill?: BillErrors;
}

export interface ReceiptSaved {
  receipt: GoodsReceipt;
  supplierName: string;
  locationLabel: string;
  poNumber: string | null;
}

interface ReceiveGoodsDialogProps {
  locations: StockLocation[];
  packs: PackLookup;
  items: ItemLookup;
  /** po.view: offer "Against a purchase order". */
  canViewPurchaseOrders: boolean;
  /** Opens the form on this purchase order (`/receiving?po=<id>`). */
  initialPoId?: string | undefined;
  onSaved: (saved: ReceiptSaved) => void;
  onClose: () => void;
}

let lineCounter = 0;
function newDirectLine(): DirectLine {
  lineCounter += 1;
  return { key: `line-${lineCounter}`, item: null, packId: '', quantity: '', rate: '' };
}

const FORM_ID = 'receive-goods-form';

/**
 * Receive goods (S-05 direct receipt, ADR-0009; against a purchase order,
 * ADR-0010). One receipt = one supplier delivery; all lines are saved
 * together or none. Receipts are create-only — a wrong quantity is corrected
 * with a stock adjustment, never by editing (ADR-0009 O-04).
 *
 * Retry protection: the form makes one `Idempotency-Key` when it opens and
 * sends it with every Save of this form, so a retry after a lost answer
 * returns the receipt that was already saved instead of a second one.
 */
export function ReceiveGoodsDialog({
  locations,
  packs,
  items,
  canViewPurchaseOrders,
  initialPoId,
  onSaved,
  onClose,
}: ReceiveGoodsDialogProps) {
  const modeName = useId();
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [today] = useState(() => karachiToday());
  const [mode, setMode] = useState<Mode>(initialPoId && canViewPurchaseOrders ? 'po' : 'direct');
  const [suppliers, setSuppliers] = useState<Loadable<Supplier[]>>({ status: 'loading' });
  const [orders, setOrders] = useState<Loadable<PurchaseOrderSummary[]>>({ status: 'loading' });
  const [ordersRetry, setOrdersRetry] = useState(0);
  const [poId, setPoId] = useState(initialPoId && canViewPurchaseOrders ? initialPoId : '');
  const [po, setPo] = useState<Loadable<PurchaseOrder> | null>(null);
  const [poRetry, setPoRetry] = useState(0);
  const [supplierId, setSupplierId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [receiptDate, setReceiptDate] = useState(today);
  const [billNo, setBillNo] = useState('');
  const [directLines, setDirectLines] = useState<DirectLine[]>(() => [newDirectLine()]);
  const [typedInputs, setTypedInputs] = useState<Record<string, Partial<PoLineInput>>>({});
  /** Mahir 4.4 Part B: agreed rates put into untouched PO-line rate fields (not typed, so the line stays untouched). */
  const [agreedFill, setAgreedFill] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  // Mahir 4.2 F-1 (contract D-8): the bill panel and files need purchase.view; without it the server saves a zero bill.
  const can = useCan();
  const canBill = can('purchase.view');
  // Mahir 4.4 (contract 7): the supplier's total is hidden without either balance code.
  const seesBalance = canBill && (can('supplier.balance.total') || can('supplier.balance.view'));
  const toast = useToast();
  const [billForm, setBillForm] = useState<BillForm>(EMPTY_BILL_FORM);
  const [billFiles, setBillFiles] = useState<File[]>([]);
  const [supplierBalance, setSupplierBalance] = useState<(SupplierBalanceState & { supplierId: string }) | null>(null);

  // Mahir 10.4a: the own banks and wallets, for the money given now.
  const [accounts, setAccounts] = useState<PaymentAccountsState>({ status: 'loading' });
  const [accountsRetry, setAccountsRetry] = useState(0);
  useEffect(() => {
    if (!canBill) return;
    let ignore = false;
    getPaymentAccounts().then(
      list => {
        if (!ignore) setAccounts({ status: 'live', accounts: list });
      },
      (error: unknown) => {
        if (!ignore) setAccounts({ status: 'error', message: describeStockError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [canBill, accountsRetry]);

  const ensureItems = items.ensure;

  useEffect(() => {
    if (!seesBalance || !supplierId) return;
    let ignore = false;
    getSupplierBalance(supplierId)
      .then(value => {
        if (!ignore) setSupplierBalance({ status: 'live', value, supplierId });
      })
      .catch(() => {
        if (!ignore) setSupplierBalance({ status: 'error', supplierId });
      });
    return () => {
      ignore = true;
    };
  }, [seesBalance, supplierId]);

  useEffect(() => {
    let ignore = false;
    listSuppliers()
      .then(list => {
        if (!ignore) setSuppliers({ status: 'live', value: list });
      })
      .catch((error: unknown) => {
        if (!ignore) setSuppliers({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (!canViewPurchaseOrders) return;
    let ignore = false;
    listPurchaseOrders()
      .then(list => {
        if (!ignore) setOrders({ status: 'live', value: list });
      })
      .catch((error: unknown) => {
        if (!ignore) setOrders({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [canViewPurchaseOrders, ordersRetry]);

  useEffect(() => {
    if (!poId) return;
    let ignore = false;
    getPurchaseOrder(poId)
      .then(order => {
        if (ignore) return;
        setPo({ status: 'live', value: order });
        // ADR-0010 A-04: the receipt supplier is the PO supplier.
        setSupplierId(order.supplier_id);
        ensureItems(order.lines.map(line => line.item_id));
      })
      .catch((error: unknown) => {
        if (ignore) return;
        const message =
          error instanceof ApiError && error.status === 404
            ? 'This purchase order was not found in your branch.'
            : describeStockError(error);
        setPo({ status: 'error', message });
      });
    return () => {
      ignore = true;
    };
  }, [poId, poRetry, ensureItems]);

  const locationById = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const activeLocationRows = orderLocationTree(locations).filter(row => row.location.active);
  const supplierList = suppliers.status === 'live' ? suppliers.value : [];
  const inactiveSupplierIds = useMemo(
    () => new Set(suppliers.status === 'live' ? suppliers.value.filter(entry => !entry.active).map(entry => entry.id) : []),
    [suppliers],
  );
  const openOrders = useMemo(
    () => (orders.status === 'live' ? orders.value.filter(order => OPEN_PO_STATUSES.includes(order.status)) : []),
    [orders],
  );
  const order = po?.status === 'live' ? po.value : null;
  const orderIsOpen = order ? OPEN_PO_STATUSES.includes(order.status) : false;
  const packsAllowed = packs.state.status !== 'not-allowed';

  const dirty =
    locationId !== '' ||
    billFiles.length > 0 ||
    (canBill && (billForm.discount.trim() !== '' || billForm.tax.trim() !== '' || billForm.charges.trim() !== '' || givenParts(billForm).length > 0 || billForm.parts.length > 1)) ||
    billNo.trim() !== '' ||
    receiptDate !== today ||
    (mode === 'direct' && (supplierId !== '' || directLines.some(line => line.item || line.quantity.trim() || line.rate.trim()))) ||
    (mode === 'po' &&
      (poId !== (initialPoId ?? '') || Object.values(typedInputs).some(input => input.quantity?.trim() || input.rate?.trim())));

  function clearErrors() {
    setErrors({});
    setFormError(undefined);
  }

  function switchMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    setPoId('');
    setPo(null);
    setTypedInputs({});
    setAgreedFill({});
    setSupplierId('');
    setDirectLines([newDirectLine()]);
    clearErrors();
  }

  function choosePo(id: string) {
    setPoId(id);
    setPo(id ? { status: 'loading' } : null);
    setTypedInputs({});
    setAgreedFill({});
    setSupplierId('');
    clearErrors();
  }

  function updateDirectLine(key: string, patch: Partial<DirectLine>) {
    setDirectLines(lines => lines.map(line => (line.key === key ? { ...line, ...patch } : line)));
    setErrors(current => {
      if (!current.line?.[key]) return current;
      const line = { ...current.line };
      delete line[key];
      return { ...current, line };
    });
  }

  function chooseItem(key: string, item: Item | null) {
    const choices = item ? packs.activePacksFor(item) : [];
    // One active pack variant: nothing to choose, so it is preset.
    updateDirectLine(key, { item, packId: choices.length === 1 && choices[0] ? choices[0].id : '' });
  }

  function addLine() {
    setDirectLines(lines => (lines.length >= MAX_RECEIPT_LINES ? lines : [...lines, newDirectLine()]));
  }

  function removeLine(key: string) {
    setDirectLines(lines => (lines.length <= 1 ? lines : lines.filter(line => line.key !== key)));
  }

  function setPoInput(lineId: string, patch: Partial<PoLineInput>) {
    setTypedInputs(current => ({ ...current, [lineId]: { ...current[lineId], ...patch } }));
    setErrors(current => {
      if (!current.line?.[lineId]) return current;
      const line = { ...current.line };
      delete line[lineId];
      return { ...current, line };
    });
  }

  const supplierName = (id: string) => supplierList.find(supplier => supplier.id === id)?.name ?? '';
  /** What the Store Keeper typed on each PO line; an untouched field is empty. */
  const poInputs = useMemo(() => {
    const inputs: Record<string, PoLineInput> = {};
    for (const poLine of order?.lines ?? []) {
      const typed = typedInputs[poLine.id] ?? {};
      inputs[poLine.id] = { quantity: typed.quantity ?? '', rate: typed.rate ?? agreedFill[poLine.id] ?? '' };
    }
    return inputs;
  }, [order, typedInputs, agreedFill]);

  // Mahir 4.4 Part B (contract 5, D-6, D-7): the agreed rate of the chosen supplier fills an empty rate field once.
  const agreed = useAgreedRates(supplierId, mode === 'direct' ? directLines.map(line => line.packId) : (order?.lines ?? []).map(line => line.pack_variant_id));
  const fillRate = useCallback(
    (slot: string, rate: string) => {
      if (mode === 'direct') setDirectLines(lines => lines.map(line => (line.key === slot && !line.rate.trim() ? { ...line, rate } : line)));
      else setAgreedFill(current => ({ ...current, [slot]: rate }));
    },
    [mode],
  );
  useAgreedRatePrefill(
    supplierId,
    agreed,
    mode === 'direct'
      ? directLines.map(line => ({ slot: line.key, packId: line.packId, rate: line.rate }))
      : (order?.lines ?? []).map(line => ({ slot: line.id, packId: line.pack_variant_id, rate: poInputs[line.id]?.rate ?? '' })),
    fillRate,
  );

  const location = locationById.get(locationId);
  const locationLabel = location ? locationPath(location, locationById) : '';

  /** D-2: Σ round(pack_quantity × rate, 6) of the lines typed so far (a sum only; shares and landed cost come from the server). */
  const itemsAmount = useMemo(() => {
    const typed = mode === 'direct' ? directLines : Object.values(poInputs);
    let total = 0n;
    for (const line of typed) total += lineAmount(line.quantity, line.rate) ?? 0n;
    return total;
  }, [mode, directLines, poInputs]);
  const bill = useMemo(() => computeBill(itemsAmount, billForm, accounts.status === 'live' ? accounts.accounts : []), [itemsAmount, billForm, accounts]);

  function changeBill(patch: Partial<BillForm>) {
    setBillForm(current => ({ ...current, ...patch }));
    setErrors(current => {
      if (!current.bill) return current;
      const next = { ...current.bill };
      for (const field of Object.keys(patch)) {
        if (field === 'discount' || field === 'discountType') delete next.discount;
        else if (field === 'parts') {
          delete next.paid;
          delete next.parts;
        } else delete next[field as keyof BillErrors];
      }
      return { ...current, bill: next };
    });
  }

  /** Client checks mirror the server's rules; the server stays the final guard. Returns the body and line keys in body order. */
  function validate(): { errors: FieldErrors; body?: GoodsReceiptInput; keys: string[] } {
    const next: FieldErrors = {};
    const lineErrors: Record<string, LineErrors> = {};
    const keys: string[] = [];
    const lines: GoodsReceiptLineInput[] = [];

    if (mode === 'po') {
      if (!poId) next.po = 'Choose a purchase order.';
      else if (order && !orderIsOpen) {
        next.po = `${order.po_number} is ${PURCHASE_ORDER_STATUS_LABELS[order.status].toLowerCase()} and cannot receive goods.`;
      }
    }
    if (!supplierId) next.supplier = 'Choose a supplier.';
    if (!location) next.location = 'Choose the location receiving the goods.';
    if (!receiptDate) next.date = 'Enter the receipt date.';
    else if (!isValidCalendarDate(receiptDate)) next.date = 'Enter a valid date.';
    else if (receiptDate > today) next.date = 'The receipt date cannot be in the future.';
    else if (mode === 'po' && order && receiptDate < order.order_date) {
      next.date = `Not before the purchase order date (${formatPlainDate(order.order_date)}).`;
    }
    if (billNo.trim().length > MAX_BILL_NO_CHARS) next.billNo = `Use at most ${MAX_BILL_NO_CHARS} characters.`;

    if (mode === 'direct') {
      for (const line of directLines) {
        const errs: LineErrors = {};
        if (!line.item) errs.item = 'Choose an item.';
        if (!line.packId) errs.pack = 'Choose a pack.';
        const quantity = checkPositiveDecimal(line.quantity, 'Enter the quantity received.');
        if ('error' in quantity) errs.quantity = quantity.error;
        const rate = checkPositiveDecimal(line.rate, 'Enter the rate from the bill.');
        if ('error' in rate) errs.rate = rate.error;
        if (Object.keys(errs).length > 0) {
          lineErrors[line.key] = errs;
          continue;
        }
        const pack = packs.state.status === 'live' ? packs.state.packs.find(candidate => candidate.id === line.packId) : undefined;
        if (!line.item || !pack) continue;
        keys.push(line.key);
        lines.push({
          item_id: line.item.id,
          brand_id: pack.brand_id,
          pack_variant_id: pack.id,
          pack_quantity: line.quantity.trim(),
          rate: line.rate.trim(),
        });
      }
    } else if (order) {
      for (const poLine of order.lines) {
        const input = poInputs[poLine.id];
        const hasQuantity = Boolean(input?.quantity.trim());
        // Only a typed rate touches a line: an agreed rate put in by the form does not ask for a quantity.
        const hasRate = Boolean(typedInputs[poLine.id]?.rate?.trim());
        if (!hasQuantity && !hasRate) continue;
        const errs: LineErrors = {};
        const quantity = checkPositiveDecimal(input?.quantity ?? '', 'Enter the quantity received, or clear the rate.');
        if ('error' in quantity) errs.quantity = quantity.error;
        const rate = checkPositiveDecimal(input?.rate ?? '', 'Enter the rate from the bill.');
        if ('error' in rate) errs.rate = rate.error;
        if (Object.keys(errs).length > 0) {
          lineErrors[poLine.id] = errs;
          continue;
        }
        keys.push(poLine.id);
        lines.push({
          item_id: poLine.item_id,
          brand_id: poLine.brand_id,
          pack_variant_id: poLine.pack_variant_id,
          pack_quantity: (input?.quantity ?? '').trim(),
          rate: (input?.rate ?? '').trim(),
          purchase_order_line_id: poLine.id,
        });
      }
      if (lines.length === 0 && Object.keys(lineErrors).length === 0) {
        next.lines = 'Enter the quantity received for at least one line.';
      }
    }
    if (Object.keys(lineErrors).length > 0) next.line = lineErrors;
    if (canBill && Object.keys(bill.errors).length > 0) next.bill = bill.errors;
    if (Object.keys(next).length > 0) return { errors: next, keys };

    const body: GoodsReceiptInput = {
      supplier_id: supplierId,
      location_id: locationId,
      receipt_date: receiptDate,
      ...(billNo.trim() ? { supplier_bill_no: billNo.trim() } : {}),
      ...(mode === 'po' && order ? { purchase_order_id: order.id } : {}),
      lines,
      ...(canBill && bill.input ? { bill: bill.input } : {}),
    };
    return { errors: next, body, keys };
  }

  function handleServerError(error: unknown, keys: string[]) {
    if (!(error instanceof ApiError)) {
      setFormError(describeStockError(error));
      return;
    }
    const suffix = codeSuffix(error);
    const atLine = (index: number | null, field: keyof LineErrors, text: string) => {
      const key = index === null ? undefined : keys[index];
      if (key) setErrors({ line: { [key]: { [field]: `${text} ${suffix}` } } });
      else setFormError(`${error.message} ${suffix}`);
    };
    const index = lineIndexFromMessage(error.message);

    switch (error.code) {
      case 'IDEMPOTENCY_CONFLICT':
        setFormError(
          `This form already saved a receipt with different details (for example before a lost connection). Close this form and check the receipts list before recording the delivery again. ${suffix}`,
        );
        return;
      case 'INVALID_RECEIPT_DATE':
        setErrors({ date: `The receipt date cannot be in the future (Asia/Karachi date). ${suffix}` });
        return;
      case 'RECEIPT_BEFORE_ORDER':
        setErrors({
          date: order
            ? `Not before the purchase order date (${formatPlainDate(order.order_date)}). ${suffix}`
            : `${error.message} ${suffix}`,
        });
        return;
      case 'RECEIPT_BEFORE_OPENING': {
        const match = /\((\d{4}-\d{2}-\d{2})\) for item (\S+)/.exec(error.message);
        const itemName = match?.[2] ? (items.itemOf(match[2])?.item_name ?? directLines.find(line => line.item?.id === match[2])?.item?.item_name) : undefined;
        setErrors({
          date: match?.[1]
            ? `${itemName ?? 'An item'} has opening stock at ${locationLabel} dated ${formatPlainDate(match[1])}; the receipt cannot be dated before it. ${suffix}`
            : `${error.message} ${suffix}`,
        });
        return;
      }
      case 'LOCATION_INACTIVE':
        setErrors({ location: `${INACTIVE_MASTER_MESSAGES.LOCATION_INACTIVE} ${suffix}` });
        return;
      case 'SUPPLIER_INACTIVE':
        setErrors({ supplier: `${INACTIVE_MASTER_MESSAGES.SUPPLIER_INACTIVE} ${suffix}` });
        return;
      case 'ITEM_INACTIVE':
        atLine(index, 'item', INACTIVE_MASTER_MESSAGES.ITEM_INACTIVE);
        return;
      case 'PACK_VARIANT_INACTIVE':
      case 'BRAND_INACTIVE':
      case 'UOM_INACTIVE':
        atLine(index, 'pack', inactiveMasterMessage(error) ?? error.message);
        return;
      case 'INVALID_REFERENCE':
        if (index !== null) atLine(index, 'pack', 'This pack variant does not belong to the chosen item.');
        else setErrors({ supplier: `This supplier no longer exists. ${suffix}` });
        return;
      case 'INVALID_QUANTITY':
        atLine(index, 'quantity', 'The quantity in base units must be above zero and below 1,000,000,000,000.');
        return;
      case 'PO_NOT_OPEN':
        setErrors({ po: `${error.message}. Goods that arrive later are received as a direct receipt. ${suffix}` });
        return;
      case 'PURCHASE_ORDER_NOT_FOUND':
        setErrors({ po: `This purchase order was not found in your branch. ${suffix}` });
        return;
      case 'INVALID_BILL': {
        const reason = error.details?.reason;
        const atParts = serverPartErrors(error, givenParts(billForm), ['bill', 'payments']);
        if (atParts) setErrors({ bill: { parts: atParts } });
        else if (reason === 'DISCOUNT_NOT_BELOW_ITEMS') setErrors({ bill: { discount: `The discount must be less than the items amount. ${suffix}` } });
        else if (reason === 'PERCENT_OVER_100') setErrors({ bill: { discount: `A discount percent cannot be over 100. ${suffix}` } });
        else if (reason === 'PAID_OVER_TOTAL') setErrors({ bill: { paid: `${PAID_OVER_TOTAL} ${suffix}` } });
        else if (reason === 'LINE_NOT_POSITIVE') {
          const lineNo = Number(error.details?.line_no);
          const key = Number.isInteger(lineNo) && lineNo >= 1 ? keys[lineNo - 1] : undefined;
          const text = `After the discount this line's cost would be zero or less. Lower the discount. ${suffix}`;
          if (key) setErrors({ line: { [key]: { line: text } }, bill: { discount: `Too large for line ${lineNo}. ${suffix}` } });
          else setErrors({ bill: { discount: text } });
        } else setFormError(`${error.message} ${suffix}`);
        return;
      }
      case 'PO_SUPPLIER_MISMATCH':
      case 'PO_LINE_MISMATCH':
        setFormError(`The purchase order has changed since this form loaded it. Choose it again and re-enter the lines. ${suffix}`);
        return;
    }

    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const mapped: FieldErrors = {};
      const lineMap: Record<string, LineErrors> = {};
      const unmatched: string[] = [];
      const atParts = serverPartErrors(error, givenParts(billForm), ['bill', 'payments']);
      if (atParts) mapped.bill = { parts: atParts };
      for (const issue of error.issues) {
        const [field, position, lineField] = issue.path;
        if (field === 'supplier_id') mapped.supplier = issue.message;
        else if (field === 'location_id') mapped.location = issue.message;
        else if (field === 'receipt_date') mapped.date = issue.message;
        else if (field === 'supplier_bill_no') mapped.billNo = issue.message;
        else if (field === 'purchase_order_id') mapped.po = issue.message;
        else if (field === 'bill' && position === 'payments' && atParts) continue;
        else if (field === 'bill') {
          const billField = position;
          const target: keyof BillErrors =
            billField === 'discount_value' || billField === 'discount_type'
              ? 'discount'
              : billField === 'tax_amount'
                ? 'tax'
                : billField === 'other_charges'
                  ? 'charges'
                  : 'paid';
          mapped.bill = { ...mapped.bill, [target]: issue.message };
        }
        else if (field === 'lines' && typeof position === 'number' && keys[position]) {
          const key = keys[position];
          const target: keyof LineErrors =
            lineField === 'item_id'
              ? 'item'
              : lineField === 'pack_variant_id' || lineField === 'brand_id'
                ? 'pack'
                : lineField === 'pack_quantity'
                  ? 'quantity'
                  : lineField === 'rate'
                    ? 'rate'
                    : 'line';
          lineMap[key] = { ...lineMap[key], [target]: issue.message };
        } else if (field === 'lines') mapped.lines = issue.message;
        else unmatched.push(issue.message);
      }
      if (Object.keys(lineMap).length > 0) mapped.line = lineMap;
      if (Object.keys(mapped).length > 0) {
        setErrors(mapped);
        if (unmatched.length > 0) setFormError(unmatched.join(' '));
        return;
      }
    }
    if (error.code === 'NETWORK_ERROR' || error.status >= 500) {
      // Same key + same body on retry: the server returns the receipt it already saved, never a second one.
      setFormError(
        `${error.code === 'NETWORK_ERROR' ? SERVER_UNREACHABLE_MESSAGE : 'The server could not save the receipt.'} It may or may not have been saved. Pressing Save again is safe — this form records the delivery only once.`,
      );
      return;
    }
    if (error.status === 404) {
      setFormError(`The location or an item no longer exists in your branch — close this form, refresh and try again. ${suffix}`);
      return;
    }
    setFormError(describeStockError(error));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const result = validate();
    setErrors(result.errors);
    setFormError(undefined);
    if (!result.body) return;
    setSubmitting(true);
    let receipt: GoodsReceipt;
    try {
      receipt = await createReceipt(result.body, idempotencyKey);
    } catch (error) {
      setSubmitting(false);
      handleServerError(error, result.keys);
      return;
    }
    // F-1: the files go right after a successful save; a failed upload leaves the bill saved and says so.
    if (canBill && billFiles.length > 0) {
      const saved = receipt.bill;
      const upload = saved ? await uploadBillFiles(saved.id, billFiles) : null;
      if (saved && upload) receipt = { ...receipt, bill: { ...saved, files: [...saved.files, ...upload.saved] } };
      const failed = upload ? upload.failed.map(entry => entry.message) : ['The server sent no bill for this receipt.'];
      if (failed.length > 0) toast.error({ title: PHOTO_NOT_SAVED_MESSAGE, detail: failed.join(' ') });
    }
    onSaved({ receipt, supplierName: supplierName(supplierId), locationLabel, poNumber: order?.po_number ?? null });
  }

  const segment = (value: Mode, label: string) => {
    const selected = mode === value;
    return (
      <label
        className={`flex h-[30px] flex-1 cursor-pointer items-center justify-center rounded-[4px] text-[13px] transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
          selected ? 'bg-canvas font-semibold text-ink shadow-card' : 'font-medium text-ink-muted hover:text-ink'
        }`}
      >
        <input
          type="radio"
          name={modeName}
          value={value}
          checked={selected}
          disabled={submitting}
          onChange={() => switchMode(value)}
          className="sr-only"
        />
        {label}
      </label>
    );
  };

  const supplierLocked = mode === 'po';
  const lineCount = mode === 'direct' ? directLines.length : order?.lines.length ?? 0;

  return (
    <Modal
      open
      size="medium"
      title="Receive goods"
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID} loading={submitting} className="font-semibold">
            Save receipt
          </Button>
        </>
      )}
    >
      <form id={FORM_ID} noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}

        {canViewPurchaseOrders ? (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-xs font-semibold text-ink">Receive</legend>
            <div className="flex rounded-control border border-line bg-canvas-sunken p-[3px]">
              {segment('direct', 'Direct receipt')}
              {segment('po', 'Against a purchase order')}
            </div>
          </fieldset>
        ) : null}

        {mode === 'po' ? (
          <PurchaseOrderSelect
            orders={openOrders}
            state={orders.status}
            loadError={orders.status === 'error' ? orders.message : undefined}
            onRetry={() => {
              setOrders({ status: 'loading' });
              setOrdersRetry(token => token + 1);
            }}
            value={poId}
            current={order}
            onChange={choosePo}
            error={errors.po}
            disabled={submitting}
            inactiveSupplierIds={inactiveSupplierIds}
          />
        ) : null}

        <div className="grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-2">
          <SupplierSelect
            suppliers={supplierList}
            state={suppliers.status}
            value={supplierId}
            onChange={id => {
              setSupplierId(id);
              setErrors(current => ({ ...current, supplier: undefined }));
            }}
            locked={supplierLocked}
            hint={
              suppliers.status === 'error'
                ? `Could not load suppliers: ${suppliers.message}`
                : supplierLocked
                  ? order
                    ? `The supplier of ${order.po_number}.`
                    : 'Comes from the purchase order.'
                  : 'Active suppliers only.'
            }
            error={errors.supplier}
            disabled={submitting}
          />
          <Select
            label="Receiving location"
            placeholder={activeLocationRows.length > 0 ? 'Choose a location' : 'No active locations'}
            options={activeLocationRows.map(({ location: row, parent }) => ({
              value: row.id,
              label: parent ? `${row.name} · ${parent.name}` : row.name,
            }))}
            value={locationId}
            onChange={event => {
              setLocationId(event.target.value);
              setErrors(current => ({ ...current, location: undefined, date: undefined }));
            }}
            hint={activeLocationRows.length > 0 ? 'Any active location of the branch.' : 'Add or activate a location in Stock Locations first.'}
            error={errors.location}
            disabled={submitting}
          />
          <Input
            label="Receipt date"
            type="date"
            max={today}
            min={mode === 'po' && order ? order.order_date : undefined}
            value={receiptDate}
            onChange={event => {
              setReceiptDate(event.target.value);
              setErrors(current => ({ ...current, date: undefined }));
            }}
            hint={
              mode === 'po' && order
                ? `Today or earlier, not before the order date (${formatPlainDate(order.order_date)}).`
                : 'Today or earlier (Asia/Karachi date).'
            }
            error={errors.date}
            disabled={submitting}
          />
          <Input
            label="Supplier bill no. (optional)"
            autoComplete="off"
            maxLength={MAX_BILL_NO_CHARS + 20}
            value={billNo}
            onChange={event => setBillNo(event.target.value)}
            hint="As printed on the supplier's bill."
            error={errors.billNo}
            disabled={submitting}
          />
        </div>

        <section aria-label="Receipt lines" className="flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-xs font-semibold text-ink">
              Lines{lineCount > 0 ? <span className="ml-1 font-normal text-ink-muted">({lineCount})</span> : null}
            </h3>
            <p className="text-[11px] text-ink-muted">Quantity in packs · rate per pack, as on the bill</p>
          </div>
          {errors.lines ? (
            <p role="alert" className="text-xs font-medium text-danger-600">
              {errors.lines}
            </p>
          ) : null}

          {mode === 'direct' ? (
            <>
              {!packsAllowed ? (
                <p role="note" className="rounded-control bg-warning-50 px-3 py-2 text-xs text-warning-700">
                  Choosing a pack needs permission to view pack variants. Ask an Owner to give it to you in Users →
                  Roles &amp; permissions.
                </p>
              ) : packs.state.status === 'error' ? (
                <p role="alert" className="flex items-center justify-between gap-3 rounded-control bg-danger-50 px-3 py-2 text-xs text-danger-700">
                  <span>Could not load pack variants: {packs.state.message}</span>
                  <button type="button" onClick={packs.retry} className="shrink-0 font-semibold hover:underline">
                    Retry
                  </button>
                </p>
              ) : null}
              {directLines.map((line, index) => (
                <DirectLineRow
                  key={line.key}
                  index={index}
                  line={line}
                  packs={packs}
                  errors={errors.line?.[line.key]}
                  canRemove={directLines.length > 1}
                  agreedRate={line.packId ? agreed?.get(line.packId) : undefined}
                  disabled={submitting}
                  onItem={item => chooseItem(line.key, item)}
                  onChange={patch => updateDirectLine(line.key, patch)}
                  onRemove={() => removeLine(line.key)}
                />
              ))}
              <div className="flex items-center justify-between gap-3">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={addLine}
                  disabled={submitting || directLines.length >= MAX_RECEIPT_LINES}
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  Add line
                </Button>
                {directLines.length >= MAX_RECEIPT_LINES ? (
                  <p className="text-[11px] text-ink-muted">A receipt can have at most {MAX_RECEIPT_LINES} lines.</p>
                ) : null}
              </div>
            </>
          ) : po?.status === 'loading' ? (
            <p className="rounded-control bg-canvas-sunken px-3 py-3 text-xs text-ink-muted" role="status">
              Loading purchase order lines…
            </p>
          ) : po?.status === 'error' ? (
            <p role="alert" className="flex items-center justify-between gap-3 rounded-control bg-danger-50 px-3 py-2 text-xs text-danger-700">
              <span>Could not load the purchase order: {po.message}</span>
              <button
                type="button"
                onClick={() => {
                  setPo({ status: 'loading' });
                  setPoRetry(token => token + 1);
                }}
                className="shrink-0 font-semibold hover:underline"
              >
                Retry
              </button>
            </p>
          ) : order ? (
            orderIsOpen ? (
              <ul className="flex flex-col gap-2">
                {order.lines.map(poLine => (
                  <PoLineRow
                    key={poLine.id}
                    line={poLine}
                    input={poInputs[poLine.id]}
                    items={items}
                    packs={packs}
                    errors={errors.line?.[poLine.id]}
                    agreedRate={agreed?.get(poLine.pack_variant_id)}
                    disabled={submitting}
                    onChange={patch => setPoInput(poLine.id, patch)}
                  />
                ))}
              </ul>
            ) : (
              <p role="alert" className="rounded-control bg-warning-50 px-3 py-2 text-xs text-warning-700">
                {order.po_number} is {PURCHASE_ORDER_STATUS_LABELS[order.status].toLowerCase()} and takes no more receipts.
                Goods that arrive later are received as a direct receipt.
              </p>
            )
          ) : (
            <p className="rounded-control bg-canvas-sunken px-3 py-3 text-xs text-ink-muted">
              Choose a purchase order to see its lines.
            </p>
          )}
        </section>

        {canBill ? (
          <>
            <BillTotalsPanel
              form={billForm}
              sums={bill.sums}
              errors={errors.bill ?? {}}
              supplierBalance={seesBalance && supplierId ? (supplierBalance?.supplierId === supplierId ? supplierBalance : { status: 'loading' }) : null}
              accounts={accounts}
              onRetryAccounts={() => {
                setAccounts({ status: 'loading' });
                setAccountsRetry(value => value + 1);
              }}
              disabled={submitting}
              onChange={changeBill}
            />
            <BillFilePicker files={billFiles} onChange={setBillFiles} disabled={submitting} />
          </>
        ) : null}

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          {mode === 'po'
            ? 'Receive any part of the order now; more or less than ordered is allowed and shown on the order. '
            : ''}
          A receipt is final: it adds stock and records the purchase rate. It cannot be edited or deleted — a wrong
          quantity is corrected with a stock adjustment.
        </p>
      </form>
    </Modal>
  );
}

interface DirectLineRowProps {
  index: number;
  line: DirectLine;
  packs: PackLookup;
  errors: LineErrors | undefined;
  canRemove: boolean;
  /** Mahir 4.4 Part B: the supplier's agreed rate of this pack, when the user may see it. */
  agreedRate: string | undefined;
  disabled: boolean;
  onItem: (item: Item | null) => void;
  onChange: (patch: Partial<DirectLine>) => void;
  onRemove: () => void;
}

/** The pack unit's name ("kg", "BAG") for the agreed-rate note. */
function packUnitName(packs: PackLookup, packId: string): string {
  if (packs.state.status !== 'live') return 'pack';
  const pack = packs.state.packs.find(candidate => candidate.id === packId);
  return (pack && packs.state.uoms.get(pack.pack_uom_id)?.name) ?? 'pack';
}

function DirectLineRow({ index, line, packs, errors, canRemove, agreedRate, disabled, onItem, onChange, onRemove }: DirectLineRowProps) {
  const unit = line.item ? unitLabel(line.item.base_uom) : '';
  const choices = line.item ? packs.activePacksFor(line.item) : [];
  const pack = choices.find(candidate => candidate.id === line.packId);
  const quantity = checkPositiveDecimal(line.quantity, '');
  const factor = pack ? parseQuantity(pack.conversion_factor) : null;
  const base = 'value' in quantity && factor !== null ? multiplyQuantities(quantity.value, factor) : null;
  const packsReady = packs.state.status === 'live';

  let packHint = 'Brand and pack size.';
  if (!line.item) packHint = 'Choose the item first.';
  else if (packsReady && choices.length === 0) packHint = 'No active pack variant for this item — add one in Catalog Settings.';

  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-line px-3.5 pb-3.5 pt-2.5" aria-label={`Line ${index + 1}`}>
      <legend className="sr-only">Line {index + 1}</legend>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Line {index + 1}</span>
        {canRemove ? (
          <Button variant="danger-text" size="xs" onClick={onRemove} disabled={disabled} aria-label={`Remove line ${index + 1}`}>
            Remove
          </Button>
        ) : null}
      </div>
      <ItemPicker value={line.item} onChange={onItem} error={errors?.item} disabled={disabled} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.6fr_1fr_1fr]">
        <Select
          label="Pack"
          placeholder={line.item ? (choices.length > 0 ? 'Choose a pack' : 'No pack variants') : 'Choose a pack'}
          options={choices.map(choice => ({ value: choice.id, label: packs.packLabel(choice.id, unit) }))}
          value={line.packId}
          onChange={event => onChange({ packId: event.target.value })}
          hint={packHint}
          error={errors?.pack}
          disabled={disabled || !line.item || !packsReady}
        />
        <Input
          label="Quantity (packs)"
          inputMode="decimal"
          autoComplete="off"
          value={line.quantity}
          onChange={event => onChange({ quantity: event.target.value })}
          hint={base !== null ? `= ${formatQuantityValue(base)} ${unit} in stock` : 'Above zero.'}
          error={errors?.quantity}
          disabled={disabled}
        />
        <Input
          label="Rate per pack"
          inputMode="decimal"
          autoComplete="off"
          value={line.rate}
          onChange={event => onChange({ rate: event.target.value })}
          hint="Bill rate, above zero."
          error={errors?.rate}
          disabled={disabled}
        />
      </div>
      <LineAmount quantity={line.quantity} rate={line.rate} />
      <AgreedRateNote agreed={agreedRate} typed={line.rate} quantity={line.quantity} unit={packUnitName(packs, line.packId)} where="bill" />
      {line.item ? (
        <LineCostHints itemId={line.item.id} brandId={pack?.brand_id ?? ''} packId={pack?.id ?? ''} rate={line.rate} unit={unit} />
      ) : null}
      {errors?.line ? (
        <p role="alert" className="text-xs font-medium text-danger-600">
          {errors.line}
        </p>
      ) : null}
    </fieldset>
  );
}

interface PoLineRowProps {
  line: PurchaseOrderLine;
  input: PoLineInput | undefined;
  items: ItemLookup;
  packs: PackLookup;
  errors: LineErrors | undefined;
  agreedRate: string | undefined;
  disabled: boolean;
  onChange: (patch: Partial<PoLineInput>) => void;
}

function PoLineRow({ line, input, items, packs, errors, agreedRate, disabled, onChange }: PoLineRowProps) {
  const name = items.nameOf(line.item_id);
  const unit = items.unitOf(line.item_id);
  const ordered = parseQuantity(line.ordered_quantity) ?? 0n;
  const received = parseQuantity(line.received_quantity) ?? 0n;
  const now = checkPositiveDecimal(input?.quantity ?? '', '');
  const nowValue = 'value' in now ? now.value : null;
  const after = nowValue !== null ? received + nowValue : null;
  const excessAfter = after !== null && after > ordered ? after - ordered : null;
  const pendingAfter = after !== null ? (after < ordered ? ordered - after : 0n) : null;
  const packText = packs.state.status === 'live' ? packs.packLabel(line.pack_variant_id, unit) : 'Pack as ordered';

  return (
    <li className="flex flex-col gap-2.5 rounded-control border border-line px-3.5 py-3" aria-label={`PO line ${line.line_no}: ${name}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[13px] font-semibold text-ink">{name}</span>
          <span className="truncate text-xs text-ink-muted">{packText}</span>
        </div>
        <dl className="flex gap-3 text-xs tabular-nums">
          <div className="flex gap-1">
            <dt className="text-ink-muted">Ordered</dt>
            <dd className="font-semibold text-ink">{formatQuantity(line.ordered_quantity).text}</dd>
          </div>
          <div className="flex gap-1">
            <dt className="text-ink-muted">Received</dt>
            <dd className="font-semibold text-ink">{formatQuantity(line.received_quantity).text}</dd>
          </div>
          <div className="flex gap-1">
            <dt className="text-ink-muted">Pending</dt>
            <dd className="font-semibold text-ink">{formatQuantity(line.pending_quantity).text}</dd>
          </div>
          {parseQuantity(line.excess_quantity) ? (
            <div className="flex gap-1">
              <dt className="text-ink-muted">Excess</dt>
              <dd className="font-semibold text-warning-700">{formatQuantity(line.excess_quantity).text}</dd>
            </div>
          ) : null}
        </dl>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Input
          label="Received now (packs)"
          inputMode="decimal"
          autoComplete="off"
          value={input?.quantity ?? ''}
          onChange={event => onChange({ quantity: event.target.value })}
          hint="Leave empty if this line did not come."
          error={errors?.quantity}
          disabled={disabled}
        />
        <Input
          label="Rate per pack"
          inputMode="decimal"
          autoComplete="off"
          value={input?.rate ?? ''}
          onChange={event => onChange({ rate: event.target.value })}
          hint={line.rate ? `PO estimate ${formatQuantity(line.rate).text}. Enter the bill rate.` : 'Enter the bill rate.'}
          error={errors?.rate}
          disabled={disabled}
        />
      </div>
      <LineAmount quantity={input?.quantity ?? ''} rate={input?.rate ?? ''} />
      <AgreedRateNote agreed={agreedRate} typed={input?.rate ?? ''} quantity={input?.quantity ?? ''} unit={packUnitName(packs, line.pack_variant_id)} where="bill" />
      <LineCostHints itemId={line.item_id} brandId={line.brand_id} packId={line.pack_variant_id} rate={input?.rate ?? ''} unit={unit} />
      {after !== null ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary" data-testid={`po-line-after-${line.id}`}>
          After this receipt: {formatQuantityValue(after)} of {formatQuantity(line.ordered_quantity).text} received
          {pendingAfter !== null && pendingAfter > 0n ? ` · ${formatQuantityValue(pendingAfter)} pending` : ''}
          {excessAfter !== null ? (
            <Badge tone="warning">Excess {formatQuantityValue(excessAfter)}</Badge>
          ) : pendingAfter === 0n ? (
            <Badge tone="success">Complete</Badge>
          ) : null}
        </p>
      ) : null}
      {errors?.line ? (
        <p role="alert" className="text-xs font-medium text-danger-600">
          {errors.line}
        </p>
      ) : null}
    </li>
  );
}

/** Mahir 4.2 F-1: the line's Amount (packs × rate) while typing. */
function LineAmount({ quantity, rate }: { quantity: string; rate: string }) {
  const amount = lineAmount(quantity, rate);
  if (amount === null) return null;
  return (
    <p className="flex justify-end gap-1.5 text-xs" data-testid="line-amount">
      <span className="text-ink-muted">Amount</span>
      <span className="font-semibold tabular-nums text-ink">{formatRs(amount)}</span>
    </p>
  );
}

/** The rate badge reads the last rate this long after the pack is chosen (contract F-4: fetched once per pack, debounced). */
export { RATE_LOOKUP_DEBOUNCE_MS };

type Lookup<T> = { status: 'idle' | 'loading' } | { status: 'error' } | { status: 'live'; value: T };

/**
 * Mahir 4.1 F-4, information only (INV-18, contract 7.3): never blocks Save,
 * asks for no confirmation and sets no threshold.
 * - "+7% pichli rate se" / "−5% pichli rate se" / "First purchase": the typed
 *   rate against the last rate of the same item + brand + pack (purchase.view).
 * - "Avg now Rs x / unit": the item's average cost before this receipt
 *   (item.cost.view with stock.view).
 */
function LineCostHints({ itemId, brandId, packId, rate, unit }: { itemId: string; brandId: string; packId: string; rate: string; unit: string }) {
  const can = useCan();
  const showRate = can('purchase.view');
  const showAvg = can('item.cost.view') && can('stock.view');
  const [last, setLast] = useState<Lookup<string | null> & { key?: string }>({ status: 'idle' });
  const [levels, setLevels] = useState<Lookup<ItemLevels | undefined> & { key?: string }>({ status: 'idle' });
  const packKey = brandId && packId ? `${itemId}|${brandId}|${packId}` : '';

  useEffect(() => {
    if (!showRate || !packKey) return;
    let ignore = false;
    const timer = setTimeout(() => {
      setLast({ status: 'loading', key: packKey });
      getRateComparison({ item_id: itemId, brand_id: brandId, pack_variant_id: packId })
        .then(result => {
          if (!ignore) setLast({ status: 'live', value: result.current_rate, key: packKey });
        })
        .catch(() => {
          if (!ignore) setLast({ status: 'error', key: packKey });
        });
    }, RATE_LOOKUP_DEBOUNCE_MS);
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [showRate, packKey, itemId, brandId, packId]);

  useEffect(() => {
    if (!showAvg || !itemId) return;
    let ignore = false;
    getItemWithLevels(itemId)
      .then(item => {
        if (!ignore) setLevels({ status: 'live', value: item.levels, key: itemId });
      })
      .catch(() => {
        if (!ignore) setLevels({ status: 'error', key: itemId });
      });
    return () => {
      ignore = true;
    };
  }, [showAvg, itemId]);

  const badges: ReactNode[] = [];
  if (showRate && packKey && last.key === packKey) {
    if (last.status === 'error') {
      badges.push(<span key="rate" className="text-ink-muted">Last rate not available.</span>);
    } else if (last.status === 'live') {
      const badge = rateChangeBadge(rate, last.value);
      if (badge) badges.push(<span key="rate">{badge}</span>);
    }
  }
  if (showAvg && levels.key === itemId) {
    if (levels.status === 'live' && levels.value && 'avg_cost' in levels.value) {
      const avg = levels.value.avg_cost;
      badges.push(
        <span key="avg" className="text-ink-secondary" data-testid="avg-now">
          {avg ? (
            <>
              Avg now <span className="font-semibold text-ink">Rs {formatQuantity(avg).text}</span> / {unit || 'unit'}
              {levels.value.cost_source === 'DEFAULT' ? ' (default)' : ''}
            </>
          ) : (
            'Avg now: no price yet'
          )}
        </span>,
      );
    } else if (levels.status === 'error') {
      badges.push(<span key="avg" className="text-ink-muted">Average cost not available.</span>);
    }
  }
  if (badges.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-3 text-xs" role="note" aria-label="Rate information">
      {badges}
    </p>
  );
}

/** The INV-18 rate badge: up / down / same against the last rate, or "First purchase". Null while the rate is not a valid number. */
function rateChangeBadge(typed: string, lastRate: string | null) {
  if (lastRate === null) return <Badge tone="info">First purchase</Badge>;
  const value = checkPositiveDecimal(typed, '');
  const last = parseQuantity(lastRate);
  if (!('value' in value) || last === null || last <= 0n) return null;
  // Whole percent, rounded half away from zero, from exact millionths.
  const diff = value.value - last;
  const scaled = (diff * 1000n) / last; // tenths of a percent
  const percent = Number(scaled >= 0n ? (scaled + 5n) / 10n : (scaled - 5n) / 10n);
  if (percent === 0) return <Badge tone="neutral">Same as last rate</Badge>;
  return percent > 0 ? (
    <Badge tone="warning">+{percent}% pichli rate se</Badge>
  ) : (
    <Badge tone="success">−{Math.abs(percent)}% pichli rate se</Badge>
  );
}
