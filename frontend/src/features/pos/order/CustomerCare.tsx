import { useState, type FormEvent } from 'react';
import { Button, Modal, useToast } from '../../../design-system/components';
import { formatDate } from '../../../lib/format';
import { useMediaQuery } from '../../../lib/use-media-query';
import { saveAllergyPreference } from '../api';
import { AllergyBox } from '../customer-labels';
import { describePosError } from '../messages';
import type { AllergyPreferenceBody, CounterCustomer, DeliveryArea } from '../types';
import { CUSTOMER_NOT_PICKED, INSTRUCTION_MAX_LENGTH } from './cart';
import { lastSaid, useCustomerHistory } from './CustomerHistory';
import { AllergyPreferenceFields, CustomerQuickAdd, CustomerSearch, validateCare, type CareDraft } from './CustomerQuickAdd';

/**
 * CRM-6 "Counter and kitchen" (docs/engineering/crm-6-counter-kitchen-contract.md 5; boards Crm6Pasand, Crm6Likhna,
 * Crm6DineIn C, Crm6Later): what the Counter knows about the picked customer — the allergy in red (it reaches the
 * kitchen by itself), "Pichli dafa kaha tha" and "Hamesha ki pasand" (added to the kitchen remark only with
 * "Lagayein"), the window that writes the allergy and the preference, and the Customer box of a sent dine-in order.
 */
export const CARE_TEXT = {
  toKitchen: 'Yeh khud kitchen ko jayegi',
  onSave: 'Save karte hi kitchen ke khule card par bhi aa jayegi',
  atSend: 'Order bhejte waqt yeh likhi thi',
  change: 'Badlein',
  lastTime: (date: string) => `Pichli dafa kaha tha (${date})`,
  preference: 'Hamesha ki pasand',
  apply: 'Lagayein',
  applied: 'Lag gaya',
  askFirst: 'Pehle customer se poochein',
  write: '+ Allergy ya pasand likhein',
  /** The one line of the closed part on a small screen. */
  short: 'Pasand',
  title: (name: string) => `${name}: allergy aur pasand`,
  restFixed: 'Naam, number, udhaar aur baqi record yahan se nahi badalta.',
  newCustomer: 'Naya customer',
  empty: 'Khali karein',
  /** R-5 DEFAULT: nothing is cut; the Counter says the text was not added. */
  noRoom: `Remarks mein jagah nahi (${INSTRUCTION_MAX_LENGTH} huroof tak): yeh nahi laga. Remarks khol kar chhota karein.`,
  lastTimeFailed: 'Pichli dafa ki baat nahi mili',
  retry: 'Dobara koshish',
  saved: 'Allergy aur pasand save ho gayi',
} as const;

/** PKQ-371: on a screen this low (1366x768, a phone) "Pichli dafa" and "Hamesha ki pasand" are one line until pressed. */
export const LOW_SCREEN = '(max-height: 899px)';

/** R-5: the kitchen remark with `text` added after it, or null when it would pass the limit (never cut). */
export function appendRemark(remark: string, text: string): string | null {
  const before = remark.trim();
  const next = before === '' ? text.trim() : `${before}, ${text.trim()}`;
  return next.length > INSTRUCTION_MAX_LENGTH ? null : next;
}

function Suggestion({
  label,
  text,
  remark,
  onApply,
  refused,
  testId,
}: {
  label: string;
  text: string;
  /** The order's kitchen remark now: "Lag gaya" while it holds the text. */
  remark: string;
  onApply: () => void;
  refused: boolean;
  testId: string;
}) {
  const applied = remark.includes(text.trim());
  return (
    <div className="flex flex-col gap-0.5" data-testid={testId}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[11.5px] font-bold tracking-[.03em] text-ink-secondary">{label}</div>
          <div className="text-[14px] font-semibold break-words text-ink">{text}</div>
        </div>
        {applied ? (
          <span role="status" className="shrink-0 rounded-control bg-success-50 px-2 py-1 text-[12.5px] font-bold text-success-700">
            {CARE_TEXT.applied}
          </span>
        ) : (
          <Button size="xs" variant="secondary" className="shrink-0" onClick={onApply} aria-label={`${CARE_TEXT.apply}: ${label}`}>
            {CARE_TEXT.apply}
          </Button>
        )}
      </div>
      {refused && !applied ? (
        <p role="alert" className="text-[12.5px] font-semibold text-danger-700">
          {CARE_TEXT.noRoom}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The strip under the picked customer of a new order (board "Pasand" A, B): no box without its text, and nothing at
 * all for a customer with neither allergy, preference nor a last-time text (board C: only `CareLink`). On a low screen
 * the two suggestions are one line that opens when pressed (PKQ-371); the allergy always shows in full.
 */
export function CustomerCareStrip({
  customer,
  canRead,
  onEdit,
  kitchenRemark,
  onKitchenRemark,
}: {
  customer: CounterCustomer;
  /** `customer.view`: the last orders are read for "Pichli dafa kaha tha". */
  canRead: boolean;
  /** "Badlein" (null: not offered). */
  onEdit: (() => void) | null;
  kitchenRemark: string;
  /** "Lagayein" writes the order's kitchen remark, with the text it added (null: the remarks cannot be changed here). */
  onKitchenRemark: ((remark: string, applied: string) => void) | null;
}) {
  const { state, retry } = useCustomerHistory(canRead ? customer.id : null);
  const [refused, setRefused] = useState<{ customerId: string; which: 'last' | 'preference' } | null>(null);
  const low = useMediaQuery(LOW_SCREEN);
  /** The customer whose closed part was opened: another customer starts closed. */
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = !low || openFor === customer.id;
  const allergy = (customer.allergy ?? '').trim();
  const preference = (customer.preference ?? '').trim();
  const last = canRead && state.status === 'live' ? lastSaid(state.history.last_orders) : null;
  const failed = canRead && state.status === 'error' ? state.message : null;
  const suggests = onKitchenRemark !== null && (last !== null || preference !== '');
  if (allergy === '' && preference === '' && last === null && failed === null) return null;

  function apply(which: 'last' | 'preference', text: string) {
    const next = appendRemark(kitchenRemark, text);
    setRefused(next === null ? { customerId: customer.id, which } : null);
    if (next !== null) onKitchenRemark?.(next, text.trim());
  }
  const refusedNow = refused?.customerId === customer.id ? refused.which : null;
  const nothingApplied = !(last && kitchenRemark.includes(last.text)) && !(preference && kitchenRemark.includes(preference));

  return (
    <div className="flex shrink-0 flex-col gap-1.5" data-testid="customer-care">
      {allergy ? (
        <AllergyBox
          text={allergy}
          hint={CARE_TEXT.toKitchen}
          testId="care-allergy"
          action={
            onEdit ? (
              <Button size="xs" variant="secondary" className="shrink-0" onClick={onEdit} aria-label={`${CARE_TEXT.change}: allergy aur pasand`}>
                {CARE_TEXT.change}
              </Button>
            ) : null
          }
        />
      ) : null}
      {suggests || failed ? (
        <div className="flex flex-col gap-1.5 rounded-control border border-line px-3 py-1.5">
          {low && suggests ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpenFor(open ? null : customer.id)}
              data-testid="care-toggle"
              className="-mx-1 flex min-h-8 items-center gap-2 rounded-control px-1 text-left text-[13.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className="shrink-0 font-bold text-ink-secondary">{CARE_TEXT.short}:</span>
              <span className="min-w-0 flex-1 truncate font-semibold text-ink">{[last?.text, preference].filter(Boolean).join(' · ')}</span>
              <span aria-hidden="true" className="shrink-0 text-ink-secondary">
                {open ? '▴' : '▾'}
              </span>
            </button>
          ) : null}
          {open && last && onKitchenRemark ? (
            <Suggestion
              label={CARE_TEXT.lastTime(formatDate(last.at))}
              text={last.text}
              remark={kitchenRemark}
              onApply={() => apply('last', last.text)}
              refused={refusedNow === 'last'}
              testId="care-last"
            />
          ) : null}
          {failed ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] font-medium text-danger-700" data-testid="care-last-error">
              <span className="min-w-0 flex-1">
                {CARE_TEXT.lastTimeFailed}: {failed}
              </span>
              <Button size="xs" variant="secondary" onClick={retry}>
                {CARE_TEXT.retry}
              </Button>
            </p>
          ) : null}
          {open && preference && onKitchenRemark ? (
            <Suggestion
              label={CARE_TEXT.preference}
              text={preference}
              remark={kitchenRemark}
              onApply={() => apply('preference', preference)}
              refused={refusedNow === 'preference'}
              testId="care-preference"
            />
          ) : null}
          {open && suggests && nothingApplied ? <p className="text-[11.5px] text-ink-secondary">{CARE_TEXT.askFirst}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Board "Pasand" C: the one small button of a customer without an allergy on his record. */
export function CareLink({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="care-write"
      className="inline-flex min-h-8 shrink-0 items-center self-start rounded-control px-1 text-[12.5px] font-semibold text-action underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
    >
      {CARE_TEXT.write}
    </button>
  );
}

/**
 * Board "Likhna" B: "<name>: allergy aur pasand" — `PATCH /api/pos/customers/:id/allergy-preference` (R-7: only
 * these two texts; who and when is recorded by the server). Only the changed keys are sent; an emptied text clears it.
 */
export function AllergyPreferenceDialog({ customer, onSaved, onClose }: { customer: CounterCustomer; onSaved: (customer: CounterCustomer) => void; onClose: () => void }) {
  const toast = useToast();
  const before: CareDraft = { allergy: customer.allergy ?? '', preference: customer.preference ?? '' };
  const [draft, setDraft] = useState<CareDraft>(before);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = validateCare(draft);
  const body: AllergyPreferenceBody = {
    ...(draft.allergy.trim() !== before.allergy.trim() ? { allergy: draft.allergy.trim() || null } : {}),
    ...(draft.preference.trim() !== before.preference.trim() ? { preference: draft.preference.trim() || null } : {}),
  };
  const dirty = Object.keys(body).length > 0;

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (Object.keys(errors).length > 0 || saving) return;
    if (!dirty) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await saveAllergyPreference(customer.id, body);
      toast.success({ title: CARE_TEXT.saved, detail: saved.name });
      onSaved(saved);
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  const formId = 'customer-care-form';
  return (
    <Modal
      open
      size="medium"
      title={CARE_TEXT.title(customer.name)}
      onClose={onClose}
      dismissible={!saving}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={saving}>
            Save
          </Button>
        </>
      )}
    >
      <form id={formId} noValidate onSubmit={event => void save(event)} className="flex flex-col gap-3">
        <AllergyPreferenceFields
          draft={draft}
          onChange={change => setDraft(current => ({ ...current, ...change }))}
          errors={errors}
          preferenceLabel="Hamesha ki pasand (sirf Counter par)"
          autoFocus
        />
        <p className="text-[13px] text-ink-secondary">{CARE_TEXT.restFixed}</p>
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/** Board "Dine-in" C: asked at Send / Save, so a typed number is never dropped silently. */
export function UnpickedCustomer({ onNew, onClear }: { onNew: (() => void) | null; onClear: () => void }) {
  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 rounded-control bg-warning-50 px-3 py-1.5 text-[13.5px] font-bold text-warning-700" data-testid="customer-not-picked">
      <span className="min-w-0 flex-1">{CUSTOMER_NOT_PICKED}</span>
      {onNew ? (
        <Button size="xs" onClick={onNew}>
          {CARE_TEXT.newCustomer}
        </Button>
      ) : null}
      <Button size="xs" variant="secondary" onClick={onClear}>
        {CARE_TEXT.empty}
      </Button>
    </div>
  );
}

/** R-2 (board "Later"): the customer of the sent dine-in order while "Add items" is open — set, changed or removed. */
export interface OrderCustomer {
  /** The order's own customer (name, phone, the allergy it kept) or the newly picked one; null = none. */
  shown: (Pick<CounterCustomer, 'name' | 'phone'> & { allergy?: string | null }) | null;
  /** The typed text while nobody is picked. */
  text: string;
  /** The customer differs from the order's (or a number is typed and nobody picked): Save (no new line) or "Send added items" writes it, or asks. */
  changed: boolean;
  /** Save or Send met a typed number without a picked customer. */
  unpicked: boolean;
  onType: (text: string) => void;
  onPick: (customer: CounterCustomer | null) => void;
  /** "Save" with no new line: `PUT /api/pos/orders/:id/customer`. */
  onSave: () => void;
}

export function OrderCustomerBox({ box, canLookup, canAdd, areas }: { box: OrderCustomer; canLookup: boolean; canAdd: boolean; areas: DeliveryArea[] }) {
  const [adding, setAdding] = useState<string | null>(null);
  const allergy = (box.shown?.allergy ?? '').trim();
  return (
    <div className="flex shrink-0 flex-col gap-1.5" data-testid="order-customer">
      <div className="flex items-start">
        <CustomerSearch
          text={box.text}
          picked={box.shown}
          canLookup={canLookup}
          canAdd={canAdd}
          autoAdd={false}
          onType={box.onType}
          onPick={box.onPick}
          onClear={() => box.onPick(null)}
          onAdd={setAdding}
          onNew={canAdd ? () => setAdding(box.text) : null}
        />
      </div>
      {box.unpicked && !box.shown && box.text.trim() !== '' ? <UnpickedCustomer onNew={canAdd ? () => setAdding(box.text) : null} onClear={() => box.onType('')} /> : null}
      {allergy ? <AllergyBox text={allergy} hint={box.changed ? CARE_TEXT.onSave : CARE_TEXT.atSend} testId="order-customer-allergy" /> : null}
      {adding !== null ? (
        <CustomerQuickAdd
          initial={adding}
          areas={areas}
          onCreated={created => {
            setAdding(null);
            box.onPick(created);
          }}
          onExisting={existing => {
            setAdding(null);
            box.onPick(existing);
          }}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </div>
  );
}
