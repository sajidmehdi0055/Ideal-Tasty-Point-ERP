import { useEffect, useMemo, useState } from 'react';
import { ActiveStatusBadge, Badge, Button, Checkbox, ErrorState, Input, LoadingState, Modal, NoAccessState, PageIntro, useToast } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { useHashSection } from '../../../lib/use-hash-section';
import { createExpenseHead, createPaymentMethod, getBillSettings, listExpenseHeads, listPaymentMethods, saveBillSettings, updateExpenseHead, updatePaymentMethod } from '../api';
import { accountNoError, BANK_TEXT, describePosError, describeTopBarError, maskedAccount, TOP_BAR_TEXT } from '../messages';
import { computeBill, fromPaisa, toPaisa } from '../money';
import type { BillSettings, ExpenseHead, ExpenseHeadPatch, PaymentMethod, PaymentMethodPatch, Receipt, TaxSetting } from '../types';
import { BillReceipt } from './receipt/Receipts';

/**
 * Billing setup (`/pos/billing`, docs/engineering/pos-3-contract.md 13.10,
 * 6.9; `pos.bill.setup`): payment methods (Cash cannot be switched off;
 * Credit can; named Card / Online methods with "reference required"), the tax
 * setting — "No tax" by default (PKQ-07), Exclusive "added to the price" or
 * Inclusive "included in the price", rate and label, with the warning
 * "Changes the total of every new bill" and a confirmation — and the receipt
 * header / footer with a live receipt preview drawn by the receipt component.
 */
export const HEADER_MAX = 300;
export const FOOTER_MAX = 200;
/** 21 (N-4): a receipt header or footer has at most 8 lines; a run of blank lines counts as one. */
export const RECEIPT_TEXT_MAX_LINES = 8;

/** The server's reading of a receipt text: each line trimmed at its end, the whole trimmed, blank-line runs collapsed to one. */
export function receiptTextOf(value: string): string {
  return value.replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd()).join('\n').trim().replace(/\n{3,}/g, '\n\n');
}

function receiptTextError(value: string, max: number): string | undefined {
  const text = receiptTextOf(value);
  if (text.length > max) return `At most ${max} characters.`;
  if (text.split('\n').length > RECEIPT_TEXT_MAX_LINES) return `At most ${RECEIPT_TEXT_MAX_LINES} lines.`;
  return undefined;
}
const RATE_PATTERN = /^(0|[1-9][0-9]?)(\.[0-9]{1,2})?$/;
const KIND_LABELS: Record<PaymentMethod['kind'], string> = { CASH: 'Cash', CARD: 'Card', ONLINE: 'Online', BANK: BANK_TEXT.kindLabel, CREDIT: 'Credit (udhaar)' };

export function BillingSetupPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.bill.setup')) {
    return <NoAccessState title="You don't have access to Billing setup" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <BillingScreen />;
}

type TaxMode = 'NONE' | 'EXCLUSIVE' | 'INCLUSIVE';

function BillingScreen() {
  const toast = useToast();
  const [load, setLoad] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; settings: BillSettings; methods: PaymentMethod[] }>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [mode, setMode] = useState<TaxMode>('NONE');
  const [rate, setRate] = useState('');
  const [label, setLabel] = useState('GST');
  const [header, setHeader] = useState('');
  const [footer, setFooter] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<PaymentMethod | 'NEW' | null>(null);

  useEffect(() => {
    let ignore = false;
    Promise.all([getBillSettings(), listPaymentMethods()]).then(
      ([settings, methods]) => {
        if (ignore) return;
        setLoad({ status: 'live', settings, methods });
        setMode(settings.tax?.mode ?? 'NONE');
        setRate(settings.tax ? settings.tax.rate.replace(/\.00$/, '') : '');
        setLabel(settings.tax?.label ?? 'GST');
        setHeader(settings.receipt_header ?? '');
        setFooter(settings.receipt_footer ?? '');
      },
      (failure: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describePosError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  // Mahir 11.2: All settings opens this page at one section (`#tax` …).
  useHashSection(load.status === 'live');

  const rateError = mode !== 'NONE' && (!RATE_PATTERN.test(rate.trim()) || (toPaisa(rate.trim()) ?? 0n) <= 0n) ? 'Type a rate between 0.01 and 99.99, like 16.' : undefined;
  const labelError = mode !== 'NONE' && (label.trim() === '' || label.trim().length > 20) ? 'Type a label of 1 to 20 characters, like GST.' : undefined;
  const headerError = receiptTextError(header, HEADER_MAX);
  const footerError = receiptTextError(footer, FOOTER_MAX);
  const valid = !rateError && !labelError && !headerError && !footerError;

  const draft: BillSettings = useMemo(() => {
    const tax: TaxSetting | null =
      mode === 'NONE' || rateError || labelError ? null : { mode, rate: fromPaisa(toPaisa(rate.trim()) ?? 0n), label: label.trim() };
    return { tax, receipt_header: receiptTextOf(header) || null, receipt_footer: receiptTextOf(footer) || null };
  }, [mode, rate, label, header, footer, rateError, labelError]);

  const saved = load.status === 'live' ? load.settings : null;
  const taxChanged = saved !== null && JSON.stringify(saved.tax) !== JSON.stringify(draft.tax);
  const changed = saved !== null && (taxChanged || saved.receipt_header !== draft.receipt_header || saved.receipt_footer !== draft.receipt_footer);

  async function save() {
    if (!valid || !saved) return;
    if (taxChanged && !confirming) {
      setConfirming(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await saveBillSettings(draft);
      setLoad(current => (current.status === 'live' ? { ...current, settings: next } : current));
      setConfirming(false);
      toast.success({ title: 'Billing settings saved', detail: next.tax ? `${next.tax.label} ${next.tax.rate}% ${next.tax.mode === 'EXCLUSIVE' ? 'added to' : 'included in'} new bills.` : 'No tax on new bills.' });
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  if (load.status === 'loading') return <LoadingState label="Loading billing setup…" rows={4} />;
  if (load.status === 'error') return <ErrorState title="Couldn't load billing setup" message={load.message} onRetry={() => setToken(value => value + 1)} />;
  const methods = [...load.methods].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title="Billing setup" description="Payment methods, the tax setting and the receipt text. Changes apply to new bills; a paid bill never changes." />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex flex-col gap-5">
          <section id="payment-methods" tabIndex={-1} aria-label="Payment methods" className="scroll-mt-20 outline-none rounded-card border border-line bg-canvas shadow-card">
            <div className="flex items-center justify-between px-4 pt-3">
              <h2 className="text-[15px] font-bold text-ink">Payment methods</h2>
              <Button size="sm" onClick={() => setEditing('NEW')}>
                Add method
              </Button>
            </div>
            <table className="mt-2 w-full text-[13.5px]" aria-label="Payment methods">
              <thead className="bg-canvas-muted text-left text-[12px] font-semibold text-ink-secondary">
                <tr>
                  <th className="px-4 py-2">Name</th>
                  <th className="px-4 py-2">Kind</th>
                  <th className="px-4 py-2">Reference</th>
                  <th className="px-4 py-2 text-right">Order</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {methods.map(method => (
                  <tr key={method.id} data-testid={`method-${method.id}`}>
                    <td className="px-4 py-2 font-semibold text-ink">
                      {method.name}
                      {method.kind === 'BANK' && maskedAccount(method.account_last4) ? (
                        <span className="block text-[12px] font-normal text-ink-secondary" data-testid={`account-${method.id}`}>
                          {maskedAccount(method.account_last4)}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2">{KIND_LABELS[method.kind]}</td>
                    <td className="px-4 py-2">{method.reference_required ? <Badge tone="info">Required</Badge> : <span className="text-ink-muted">—</span>}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{method.sort_order}</td>
                    <td className="px-4 py-2">
                      <ActiveStatusBadge active={method.active} />
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Button size="xs" variant="secondary" onClick={() => setEditing(method)} aria-label={`Edit ${method.name}`}>
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <ExpenseHeadsSection />

          <section id="tax" tabIndex={-1} aria-label="Tax" className="scroll-mt-20 outline-none flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3 shadow-card">
            <h2 className="text-[15px] font-bold text-ink">Tax</h2>
            <div role="radiogroup" aria-label="Tax" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  ['NONE', 'No tax', 'Bills have no tax line (default)'],
                  ['EXCLUSIVE', 'Exclusive', 'Added to the price'],
                  ['INCLUSIVE', 'Inclusive', 'Included in the price'],
                ] as const
              ).map(([value, title, note]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={mode === value}
                  onClick={() => setMode(value)}
                  className={`flex min-h-14 flex-col items-start rounded-control border px-3 py-2 text-left ${mode === value ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'}`}
                >
                  <span className="text-[14px] font-bold">{title}</span>
                  <span className="text-[12px]">{note}</span>
                </button>
              ))}
            </div>
            {mode !== 'NONE' ? (
              <div className="grid grid-cols-2 gap-3">
                <Input label="Rate (%)" value={rate} inputMode="decimal" onChange={event => setRate(event.target.value)} error={rate !== '' ? rateError : undefined} required />
                <Input label="Label on the bill" value={label} maxLength={25} onChange={event => setLabel(event.target.value)} error={labelError} required />
              </div>
            ) : null}
            {taxChanged ? (
              <p className="rounded-control bg-warning-50 px-3 py-2 text-[13px] font-semibold text-warning-700" data-testid="tax-warning">
                Changes the total of every new bill.
              </p>
            ) : null}
          </section>

          <section id="receipt-text" tabIndex={-1} aria-label="Receipt text" className="scroll-mt-20 outline-none flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3 shadow-card">
            <h2 className="text-[15px] font-bold text-ink">Receipt text</h2>
            <TextArea label={`Header (restaurant name, address, phone, NTN — up to ${HEADER_MAX} characters, ${RECEIPT_TEXT_MAX_LINES} lines)`} value={header} onChange={setHeader} rows={4} error={headerError} />
            <TextArea label={`Footer (up to ${FOOTER_MAX} characters, ${RECEIPT_TEXT_MAX_LINES} lines)`} value={footer} onChange={setFooter} rows={2} error={footerError} />
          </section>

          {confirming ? (
            <p role="alert" className="rounded-control border-2 border-warning-600 bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700" data-testid="tax-confirm">
              {draft.tax ? `${draft.tax.label} ${draft.tax.rate}% ${draft.tax.mode === 'EXCLUSIVE' ? 'will be added to' : 'will be shown inside'} every new bill.` : 'New bills will have no tax.'} Bills
              already paid do not change. Save?
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-[13px] font-medium text-danger-700">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void save()} loading={saving} disabled={!valid || !changed}>
              {confirming ? 'Yes, save' : 'Save billing settings'}
            </Button>
            {confirming ? (
              <Button variant="secondary" onClick={() => setConfirming(false)} disabled={saving}>
                Back
              </Button>
            ) : null}
          </div>
        </div>

        <aside aria-label="Receipt preview" className="flex flex-col gap-2">
          <h2 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Receipt preview (80 mm)</h2>
          <div className="w-[302px] rounded-card border border-line bg-white p-3 text-black shadow-card" data-testid="receipt-preview">
            <BillReceipt receipt={sampleReceipt(draft)} />
          </div>
        </aside>
      </div>

      {editing ? (
        <MethodDialog
          method={editing === 'NEW' ? null : editing}
          onSaved={method => {
            setLoad(current =>
              current.status === 'live'
                ? { ...current, methods: current.methods.some(entry => entry.id === method.id) ? current.methods.map(entry => (entry.id === method.id ? method : entry)) : [...current.methods, method] }
                : current,
            );
            setEditing(null);
            toast.success({ title: `${method.name} saved` });
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function TextArea({ label, value, onChange, rows, error }: { label: string; value: string; onChange: (value: string) => void; rows: number; error?: string | undefined }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
      {label}
      <textarea
        value={value}
        rows={rows}
        onChange={event => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        className={`rounded-control border px-3 py-2 text-[13.5px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${error ? 'border-danger-600' : 'border-line-strong'}`}
      />
      {error ? <span className="font-medium text-danger-600">{error}</span> : null}
    </label>
  );
}

/** A sample bill with the draft's header, footer and tax (5.1 computed here), for the preview. */
export function sampleReceipt(settings: BillSettings): Receipt {
  const figures = computeBill('1440.00', settings);
  return {
    kind: 'RECEIPT', duplicate: false, reprint_no: null, printed_at: '2026-12-13T07:15:00.000Z',
    header: settings.receipt_header, footer: settings.receipt_footer, bill_number: 1201,
    order_number: 1043, token_no: 23, order_type: 'TAKEAWAY', table_name: null,
    customer_name: null, customer_phone: null, delivery_address: null,
    counter_name: 'POS 1', cashier_name: 'Cashier', taken_by_name: 'Cashier',
    lines: [
      { kind: 'ITEM', quantity: 1, name: 'Chicken Tikka Pizza', name_ur: 'چکن تکہ پیزا', size_name: 'Medium', size_name_ur: null, part_label: null, addons: [{ name: 'Extra cheese', name_ur: null, unit_price: '150.00' }], unit_price: '1200.00', line_total: '1350.00' },
      { kind: 'ITEM', quantity: 1, name: 'Pepsi', name_ur: 'پیپسی', size_name: 'Regular', size_name_ur: null, part_label: null, addons: [], unit_price: '90.00', line_total: '90.00' },
    ],
    subtotal: figures.subtotal, discount_total: '0.00', tax: figures.tax, total: figures.total,
    payments: [{ method_name: 'Cash', method_kind: 'CASH', amount: figures.total, reference: null, tendered: '2000.00', change_due: fromPaisa((toPaisa('2000.00') ?? 0n) - (toPaisa(figures.total) ?? 0n)), customer_name: null }],
    change_due: '0.00', paid_at: '2026-12-13T07:15:00.000Z', credit: null,
    delivery_charge: '0.00', delivery_charge_changed: false, delivery_area_name: null, delivery_area_name_ur: null, rider_name: null, rider_receipt_number: null,
    cancelled_total: '0.00', discounts: [],
  };
}

function MethodDialog({ method, onSaved, onClose }: { method: PaymentMethod | null; onSaved: (method: PaymentMethod) => void; onClose: () => void }) {
  const [name, setName] = useState(method?.name ?? '');
  const [kind, setKind] = useState<'CARD' | 'ONLINE' | 'BANK'>(method?.kind === 'ONLINE' || method?.kind === 'BANK' ? method.kind : 'CARD');
  const [referenceRequired, setReferenceRequired] = useState(method?.reference_required ?? false);
  // Mahir 1.9 (F-5, D-7): the full account number is on the setup route only (`pos.bill.setup`).
  const [accountNo, setAccountNo] = useState(method?.account_no ?? '');
  const [accountTouched, setAccountTouched] = useState(false);
  const [sortOrder, setSortOrder] = useState(String(method?.sort_order ?? 5));
  const [active, setActive] = useState(method?.active ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const referenceAllowed = method === null || method.kind === 'CARD' || method.kind === 'ONLINE' || method.kind === 'BANK';
  const isBank = (method?.kind ?? kind) === 'BANK';
  const accountError = isBank ? accountNoError(accountNo) : null;
  const isCash = method?.kind === 'CASH';
  const nameError = name.trim() === '' || name.trim().length > 40 ? 'Type a name of 1 to 40 characters.' : undefined;
  const orderError = !/^\d{1,4}$/.test(sortOrder.trim()) ? 'A number from 0 to 9999.' : undefined;

  async function save() {
    if (nameError || orderError || accountError) {
      setAccountTouched(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (!method) {
        onSaved(
          await createPaymentMethod({
            name: name.trim(),
            kind,
            reference_required: referenceRequired,
            sort_order: Number(sortOrder),
            ...(kind === 'BANK' ? { account_no: accountNo.trim() } : {}),
          }),
        );
      } else {
        const patch: PaymentMethodPatch = {};
        if (name.trim() !== method.name) patch.name = name.trim();
        if (referenceAllowed && referenceRequired !== method.reference_required) patch.reference_required = referenceRequired;
        if (isBank && accountNo.trim() !== (method.account_no ?? '')) patch.account_no = accountNo.trim();
        if (Number(sortOrder) !== method.sort_order) patch.sort_order = Number(sortOrder);
        if (active !== method.active) patch.active = active;
        onSaved(Object.keys(patch).length === 0 ? method : await updatePaymentMethod(method.id, patch));
      }
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={method ? `Edit ${method.name}` : 'Add payment method'}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={nameError !== undefined || orderError !== undefined}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input label="Name" value={name} maxLength={45} onChange={event => setName(event.target.value)} error={nameError} required autoFocus data-autofocus hint="e.g. JazzCash, Easypaisa, Bank card" />
        {!method ? (
          <div role="radiogroup" aria-label="Kind" className="grid grid-cols-3 gap-2">
            {(['CARD', 'ONLINE', 'BANK'] as const).map(value => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={kind === value}
                onClick={() => {
                  // D-2: a new bank starts with the transaction number required (DEFAULT (Master)).
                  if (value === 'BANK' && kind !== 'BANK') setReferenceRequired(true);
                  setKind(value);
                }}
                className={`min-h-11 rounded-control border text-[14px] font-semibold ${kind === value ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
              >
                {KIND_LABELS[value]}
              </button>
            ))}
          </div>
        ) : (
          <p className="text-[13px] text-ink-secondary">Kind: {KIND_LABELS[method.kind]} (a method keeps its kind).</p>
        )}
        {isBank ? (
          <Input
            label={BANK_TEXT.accountNo}
            value={accountNo}
            maxLength={40}
            onChange={event => setAccountNo(event.target.value)}
            onBlur={() => setAccountTouched(true)}
            error={accountTouched && accountError ? accountError : undefined}
            hint={BANK_TEXT.accountHint}
            required
            autoComplete="off"
          />
        ) : null}
        {referenceAllowed ? (
          <Checkbox label={isBank ? BANK_TEXT.referenceRequired : 'Reference required (slip or transaction number)'} checked={referenceRequired} onChange={setReferenceRequired} />
        ) : null}
        <Input label="Order" value={sortOrder} inputMode="numeric" onChange={event => setSortOrder(event.target.value)} error={orderError} />
        {method ? (
          isCash ? (
            <p className="text-[13px] text-ink-secondary">Cash is always on: every counter takes cash.</p>
          ) : (
            <Checkbox label="Active (offered on the pay dialog)" checked={active} onChange={setActive} />
          )
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/**
 * Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.1, 9 F-5, D-3): the branch's expense heads, the payment-methods
 * pattern — add, rename, reorder, switch off / on; never deleted (no delete button, no delete route). No starting list.
 */
function ExpenseHeadsSection() {
  const toast = useToast();
  const [load, setLoad] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; heads: ExpenseHead[] }>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [editing, setEditing] = useState<ExpenseHead | 'NEW' | null>(null);

  useEffect(() => {
    let ignore = false;
    listExpenseHeads({ all: true }).then(
      heads => {
        if (!ignore) setLoad({ status: 'live', heads });
      },
      (failure: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeTopBarError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  const heads = load.status === 'live' ? [...load.heads].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)) : [];
  return (
    <section id="expense-heads" tabIndex={-1} aria-label={TOP_BAR_TEXT.headsSection} className="scroll-mt-20 outline-none rounded-card border border-line bg-canvas shadow-card">
      <div className="flex items-center justify-between px-4 pt-3">
        <h2 className="text-[15px] font-bold text-ink">{TOP_BAR_TEXT.headsSection}</h2>
        <Button size="sm" onClick={() => setEditing('NEW')} disabled={load.status !== 'live'}>
          {TOP_BAR_TEXT.addHead}
        </Button>
      </div>
      <p className="px-4 pt-1 text-[12.5px] text-ink-secondary">{TOP_BAR_TEXT.headsNote}</p>
      {load.status === 'loading' ? (
        <p className="px-4 py-3 text-[13px] text-ink-muted" role="status">
          Loading expense heads…
        </p>
      ) : load.status === 'error' ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-[13px] font-medium text-danger-700">
          {load.message}
          <Button size="xs" variant="secondary" onClick={() => setToken(value => value + 1)}>
            Try again
          </Button>
        </p>
      ) : heads.length === 0 ? (
        <p className="px-4 py-3 text-[13px] text-ink-muted">{TOP_BAR_TEXT.noHeadsYet}</p>
      ) : (
        <table className="mt-2 w-full text-[13.5px]" aria-label={TOP_BAR_TEXT.headsSection}>
          <thead className="bg-canvas-muted text-left text-[12px] font-semibold text-ink-secondary">
            <tr>
              <th className="px-4 py-2">Name</th>
              <th className="px-4 py-2 text-right">Order</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {heads.map(head => (
              <tr key={head.id} data-testid={`head-${head.id}`}>
                <td className="px-4 py-2 font-semibold text-ink">{head.name}</td>
                <td className="px-4 py-2 text-right tabular-nums">{head.sort_order}</td>
                <td className="px-4 py-2">
                  <ActiveStatusBadge active={head.active} />
                </td>
                <td className="px-4 py-2 text-right">
                  <Button size="xs" variant="secondary" onClick={() => setEditing(head)} aria-label={TOP_BAR_TEXT.editHead(head.name)}>
                    Edit
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing ? (
        <HeadDialog
          head={editing === 'NEW' ? null : editing}
          onSaved={head => {
            setLoad(current =>
              current.status === 'live'
                ? { status: 'live', heads: current.heads.some(entry => entry.id === head.id) ? current.heads.map(entry => (entry.id === head.id ? head : entry)) : [...current.heads, head] }
                : current,
            );
            setEditing(null);
            toast.success({ title: `${head.name} saved` });
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

function HeadDialog({ head, onSaved, onClose }: { head: ExpenseHead | null; onSaved: (head: ExpenseHead) => void; onClose: () => void }) {
  const [name, setName] = useState(head?.name ?? '');
  const [sortOrder, setSortOrder] = useState(String(head?.sort_order ?? 0));
  const [active, setActive] = useState(head?.active ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameError = name.trim() === '' || name.trim().length > 40 ? TOP_BAR_TEXT.headNameError : undefined;
  const orderError = !/^\d{1,4}$/.test(sortOrder.trim()) ? 'A number from 0 to 9999.' : undefined;

  async function save() {
    if (nameError || orderError) return;
    setSaving(true);
    setError(null);
    try {
      if (!head) onSaved(await createExpenseHead({ name: name.trim(), sort_order: Number(sortOrder) }));
      else {
        const patch: ExpenseHeadPatch = {};
        if (name.trim() !== head.name) patch.name = name.trim();
        if (Number(sortOrder) !== head.sort_order) patch.sort_order = Number(sortOrder);
        if (active !== head.active) patch.active = active;
        onSaved(Object.keys(patch).length === 0 ? head : await updateExpenseHead(head.id, patch));
      }
    } catch (failure) {
      setError(describeTopBarError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={head ? TOP_BAR_TEXT.editHead(head.name) : TOP_BAR_TEXT.addHead}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={nameError !== undefined || orderError !== undefined}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input label={TOP_BAR_TEXT.headName} value={name} maxLength={45} onChange={event => setName(event.target.value)} error={name !== '' ? nameError : undefined} hint={TOP_BAR_TEXT.headNameHint} required autoFocus data-autofocus />
        <Input label={TOP_BAR_TEXT.headOrder} value={sortOrder} inputMode="numeric" onChange={event => setSortOrder(event.target.value)} error={orderError} />
        {head ? <Checkbox label={TOP_BAR_TEXT.headActive} checked={active} onChange={setActive} /> : null}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
