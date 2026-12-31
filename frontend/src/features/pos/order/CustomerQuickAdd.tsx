import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Checkbox, Input, Modal, Spinner, useToast } from '../../../design-system/components';
import { XIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { karachiToday } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { createCounterCustomer, lookupCustomers } from '../api';
import { BLACKLIST_APPROVAL_TEXT, CUSTOMER_DELIVERY_TEXT, describePosError } from '../messages';
import { reasonError } from '../riders/DeliveryChargeDialog';
import { CUSTOMER_SEARCH_DELAY_MS } from '../pay/CustomerPicker';
import { REASON_MAX, REASON_MIN } from '../pay/shift-parts';
import type { CounterCustomer, CustomerProfile, CustomerType, DeliveryArea } from '../types';
import { AddressFields, addressInputOf, EMPTY_ADDRESS, isEmptyAddress, validateAddress, type AddressDraft } from './AddressPopup';
import { CONTROL, CUSTOMER_NAME_MAX, PHONE_PATTERN } from './cart';

/**
 * Mahir 1.2 (mahir-1.2-customer-address-contract.md 4, 6.1, 6.2): the Counter's
 * customer search (A1) and the big "Naya customer" form (A2), plus the profile
 * fields and checks the Customers screen reuses (one copy). The Counter never
 * shows or sets credit here: credit stays on the Customers screen.
 */

// --- Profile fields (contract 4), shared with the Customers screen ------------------------------------
export interface ProfileDraft {
  customerType: CustomerType;
  altPhone: string;
  landline: string;
  email: string;
  dateOfBirth: string;
  city: string;
  ntn: string;
  blacklisted: boolean;
  /** Mahir 1.11 (F-8, D-5; PENDING PKQ-150): the reason, required when the blacklist is ticked now. */
  blacklistReason: string;
  /** Blacklisted already when the form opened: the reason is not edited in place (D-7). */
  blacklistedBefore: boolean;
}
export type ProfileErrors = Partial<Record<keyof ProfileDraft, string>>;

export const CITY_MAX = 60;
export const EMAIL_MAX = 120;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/;
const NTN_PATTERN = /^[0-9A-Za-z-]{1,20}$/;

export function profileDraftOf(customer: Partial<CustomerProfile> | null): ProfileDraft {
  return {
    customerType: customer?.customer_type ?? 'INDIVIDUAL',
    altPhone: customer?.alt_phone ?? '',
    landline: customer?.landline ?? '',
    email: customer?.email ?? '',
    dateOfBirth: customer?.date_of_birth ?? '',
    city: customer?.city ?? '',
    ntn: customer?.ntn ?? '',
    blacklisted: customer?.blacklisted ?? false,
    blacklistReason: '',
    blacklistedBefore: customer?.blacklisted ?? false,
  };
}

/** A reason is asked when the tick is set now (not for a customer blacklisted already). */
function asksBlacklistReason(draft: ProfileDraft): boolean {
  return draft.blacklisted && !draft.blacklistedBefore;
}

export function validateProfile(draft: ProfileDraft, today: string = karachiToday()): ProfileErrors {
  const errors: ProfileErrors = {};
  const phone = 'Type the number like 0300-1234567.';
  if (draft.altPhone.trim() && !PHONE_PATTERN.test(draft.altPhone.trim())) errors.altPhone = phone;
  if (draft.landline.trim() && !PHONE_PATTERN.test(draft.landline.trim())) errors.landline = 'Type the number like 021-1234567.';
  const email = draft.email.trim();
  if (email && (email.length < 3 || email.length > EMAIL_MAX || !EMAIL_PATTERN.test(email))) errors.email = 'Type the email like naam@example.com.';
  const dob = draft.dateOfBirth;
  if (dob && (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || dob < '1900-01-01' || dob > today)) errors.dateOfBirth = 'Choose a date between 1900 and today.';
  if (draft.city.trim().length > CITY_MAX) errors.city = `At most ${CITY_MAX} characters.`;
  if (draft.ntn.trim() && !NTN_PATTERN.test(draft.ntn.trim())) errors.ntn = 'Up to 20 letters, digits or dashes.';
  if (asksBlacklistReason(draft) && reasonError(draft.blacklistReason)) errors.blacklistReason = CUSTOMER_DELIVERY_TEXT.reasonRequired;
  return errors;
}

/** The API's profile fields (empty → null); Mahir 1.11: `blacklist_reason` when the blacklist is set now. */
export function profileValues(draft: ProfileDraft): CustomerProfile & { blacklist_reason?: string } {
  const text = (value: string) => value.trim() || null;
  return {
    ...(asksBlacklistReason(draft) ? { blacklist_reason: draft.blacklistReason.trim() } : {}),
    customer_type: draft.customerType,
    alt_phone: text(draft.altPhone),
    landline: text(draft.landline),
    email: text(draft.email),
    date_of_birth: draft.dateOfBirth || null,
    city: text(draft.city),
    ntn: text(draft.ntn),
    blacklisted: draft.blacklisted,
  };
}

/** Only the profile fields that differ from the saved customer (A7 patch). */
export function profilePatch(draft: ProfileDraft, customer: Partial<CustomerProfile>): Partial<CustomerProfile> & { blacklist_reason?: string } {
  const { blacklist_reason: reason, ...next } = profileValues(draft);
  const patch: Partial<CustomerProfile> & { blacklist_reason?: string } = reason !== undefined ? { blacklist_reason: reason } : {};
  for (const key of Object.keys(next) as (keyof CustomerProfile)[]) {
    const before = customer[key] ?? (key === 'customer_type' ? 'INDIVIDUAL' : key === 'blacklisted' ? false : null);
    if (next[key] !== before) Object.assign(patch, { [key]: next[key] });
  }
  return patch;
}

const TYPES: { value: CustomerType; label: string }[] = [
  { value: 'INDIVIDUAL', label: 'Individual' },
  { value: 'BUSINESS', label: 'Business' },
];

export function CustomerTypeSwitch({ value, onChange }: { value: CustomerType; onChange: (type: CustomerType) => void }) {
  return (
    <div role="radiogroup" aria-label="Customer type" className="flex gap-1.5">
      {TYPES.map(type => (
        <button
          key={type.value}
          type="button"
          role="radio"
          aria-checked={value === type.value}
          onClick={() => onChange(type.value)}
          className={`min-h-[38px] rounded-full border px-3.5 text-[14px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
            value === type.value ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'
          }`}
        >
          {type.label}
        </button>
      ))}
    </div>
  );
}

/** "Mazeed" fields: alternate number, landline, email, date of birth, city, NTN and the blacklist mark. */
export function ProfileFields({
  draft,
  onChange,
  errors,
  blacklistNeedsApproval = false,
  withDateOfBirth = true,
}: {
  draft: ProfileDraft;
  onChange: (change: Partial<ProfileDraft>) => void;
  errors: ProfileErrors;
  /** Mahir 1.11 amendment 1 (E-1, E-5): a Cashier's tick raises a request that a Manager / Owner approves. */
  blacklistNeedsApproval?: boolean;
  /** CRM-4: the Customers form asks for the birthday with the special days. */
  withDateOfBirth?: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Input label="Doosra number" value={draft.altPhone} inputMode="tel" placeholder="03xx-xxxxxxx" onChange={event => onChange({ altPhone: event.target.value })} error={errors.altPhone} autoComplete="off" />
        <Input label="Landline" value={draft.landline} inputMode="tel" placeholder="021-xxxxxxx" onChange={event => onChange({ landline: event.target.value })} error={errors.landline} autoComplete="off" />
        <Input label="Email" value={draft.email} maxLength={EMAIL_MAX + 10} placeholder="naam@example.com" onChange={event => onChange({ email: event.target.value })} error={errors.email} autoComplete="off" />
        {withDateOfBirth ? <Input label="Date of birth" type="date" value={draft.dateOfBirth} onChange={event => onChange({ dateOfBirth: event.target.value })} error={errors.dateOfBirth} /> : null}
        <Input label="City" value={draft.city} maxLength={CITY_MAX + 10} onChange={event => onChange({ city: event.target.value })} error={errors.city} autoComplete="off" />
        <Input label="NTN (business)" value={draft.ntn} maxLength={30} placeholder="Sirf business ke liye" onChange={event => onChange({ ntn: event.target.value })} error={errors.ntn} autoComplete="off" />
      </div>
      <div className="text-danger-700">
        <Checkbox
          label={blacklistNeedsApproval ? BLACKLIST_APPROVAL_TEXT.tickLabel : CUSTOMER_DELIVERY_TEXT.tickLabel}
          checked={draft.blacklisted}
          onChange={blacklisted => onChange({ blacklisted })}
        />
      </div>
      {blacklistNeedsApproval && asksBlacklistReason(draft) ? (
        <p className="text-[12.5px] font-medium text-warning-700" data-testid="blacklist-needs-approval">
          {BLACKLIST_APPROVAL_TEXT.pendingTag}: {BLACKLIST_APPROVAL_TEXT.cashierNote}
        </p>
      ) : null}
      {asksBlacklistReason(draft) ? (
        <Input
          label={CUSTOMER_DELIVERY_TEXT.reason}
          value={draft.blacklistReason}
          maxLength={210}
          onChange={event => onChange({ blacklistReason: event.target.value })}
          error={errors.blacklistReason}
          required
          autoComplete="off"
        />
      ) : null}
    </div>
  );
}

// --- CRM-2 / CRM-6: allergy and preference (one copy of the limits, the checks and the two fields) -------
export const ALLERGY_MAX = 100;
export const PREFERENCE_MAX = 200;
export interface CareDraft {
  allergy: string;
  preference: string;
}
export type CareErrors = Partial<Record<keyof CareDraft, string>>;

function careTextError(text: string, max: number): string | undefined {
  if (text.trim().length > max) return `At most ${max} characters.`;
  return CONTROL.test(text.trim()) ? 'Use plain text only.' : undefined;
}

export function validateCare(draft: CareDraft): CareErrors {
  const errors: CareErrors = {};
  const allergy = careTextError(draft.allergy, ALLERGY_MAX);
  const preference = careTextError(draft.preference, PREFERENCE_MAX);
  if (allergy) errors.allergy = allergy;
  if (preference) errors.preference = preference;
  return errors;
}

/** CRM-6 (design "Likhna" A and B): the allergy (it goes to the kitchen) and the preference (Counter only), both optional. */
export function AllergyPreferenceFields({
  draft,
  onChange,
  errors,
  preferenceLabel = 'Pasand (sirf Counter par)',
  autoFocus = false,
}: {
  draft: CareDraft;
  onChange: (change: Partial<CareDraft>) => void;
  errors: CareErrors;
  preferenceLabel?: string;
  autoFocus?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Input
        label="Allergy (kitchen ko jati hai)"
        value={draft.allergy}
        maxLength={ALLERGY_MAX + 10}
        onChange={event => onChange({ allergy: event.target.value })}
        error={errors.allergy}
        autoComplete="off"
        data-autofocus={autoFocus ? true : undefined}
      />
      <Input
        label={preferenceLabel}
        value={draft.preference}
        maxLength={PREFERENCE_MAX + 10}
        onChange={event => onChange({ preference: event.target.value })}
        error={errors.preference}
        autoComplete="off"
      />
    </div>
  );
}

/** A note has 3 to 200 characters, or none (existing `optionalNote`). */
export function noteError(note: string): string | undefined {
  const length = note.trim().length;
  return length > 0 && (length < REASON_MIN || length > REASON_MAX) ? `A note has ${REASON_MIN} to ${REASON_MAX} characters (or none).` : undefined;
}

/** Typed text that looks like a phone number (digits, spaces, dashes, a leading +). */
export function looksLikePhone(text: string): boolean {
  return /^[+]?[0-9][0-9 -]*$/.test(text.trim());
}

// --- "Naya customer" (A2) --------------------------------------------------------------------------
export function CustomerQuickAdd({
  initial,
  areas,
  onCreated,
  onExisting,
  onClose,
}: {
  /** The text typed in the search box: a phone goes to Mobile, a name to Naam. */
  initial: string;
  areas: DeliveryArea[];
  onCreated: (customer: CounterCustomer) => void;
  /** 409 DUPLICATE_CUSTOMER_PHONE: the customer who already has this phone is picked instead. */
  onExisting: (customer: CounterCustomer) => void;
  onClose: () => void;
}) {
  const user = useCurrentUser();
  const toast = useToast();
  // Amendment 1 (E-5): without `customer.credit.manage` the tick raises a BLACKLIST request (the customer is not blacklisted yet).
  const blacklistNeedsApproval = !can(user, 'customer.credit.manage');
  const typedPhone = looksLikePhone(initial);
  const [name, setName] = useState(typedPhone ? '' : initial.trim());
  const [phone, setPhone] = useState(typedPhone ? initial.trim() : '');
  const [note, setNote] = useState('');
  /** CRM-6 (R-6): the allergy and the preference, both optional. */
  const [care, setCare] = useState<CareDraft>({ allergy: '', preference: '' });
  const [profile, setProfile] = useState<ProfileDraft>(() => profileDraftOf(null));
  const [address, setAddress] = useState<AddressDraft>(EMPTY_ADDRESS);
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameError = name.trim() === '' ? 'Naam likhein.' : name.trim().length > CUSTOMER_NAME_MAX ? `At most ${CUSTOMER_NAME_MAX} characters.` : undefined;
  const phoneError = phone.trim() === '' ? 'Mobile number likhein.' : !PHONE_PATTERN.test(phone.trim()) ? 'Type the number like 0300-1234567.' : undefined;
  const profileErrors = validateProfile(profile);
  const addressErrors = validateAddress(address, true);
  const noteProblem = noteError(note);
  const careErrors = validateCare(care);
  const valid = !nameError && !phoneError && !noteProblem && Object.keys(careErrors).length === 0 && Object.keys(profileErrors).length === 0 && Object.keys(addressErrors).length === 0;

  async function save() {
    setShown(true);
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await createCounterCustomer({
        name: name.trim(),
        phone: phone.trim(),
        ...profileValues(profile),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(care.allergy.trim() ? { allergy: care.allergy.trim() } : {}),
        ...(care.preference.trim() ? { preference: care.preference.trim() } : {}),
        ...(isEmptyAddress(address) ? {} : { address: addressInputOf(address) }),
      });
      const { blacklist_request: request, ...customer } = created;
      if (request) toast.success({ title: BLACKLIST_APPROVAL_TEXT.quickAddSent(request.request_number), detail: customer.name });
      onCreated(customer);
    } catch (failure) {
      const existing = failure instanceof ApiError && failure.code === 'DUPLICATE_CUSTOMER_PHONE' ? await existingCustomer(failure, phone.trim()) : null;
      if (existing) {
        onExisting(existing);
        return;
      }
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="medium"
      title="Naya customer"
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            Save karein
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
      >
        <CustomerTypeSwitch value={profile.customerType} onChange={customerType => setProfile(current => ({ ...current, customerType }))} />
        <b className="text-[13px] tracking-[.05em] text-ink-secondary">ZAROORI</b>
        <div className="grid grid-cols-2 gap-3">
          <Input
            label={profile.customerType === 'BUSINESS' ? 'Business ka naam' : 'Naam'}
            value={name}
            maxLength={CUSTOMER_NAME_MAX + 10}
            placeholder="Poora naam"
            onChange={event => setName(event.target.value)}
            error={shown ? nameError : undefined}
            required
            autoComplete="off"
            data-autofocus={typedPhone || initial.trim() === '' ? true : undefined}
          />
          <Input
            label="Mobile"
            value={phone}
            inputMode="tel"
            placeholder="03xx-xxxxxxx"
            onChange={event => setPhone(event.target.value)}
            error={shown ? phoneError : undefined}
            required
            autoComplete="off"
            data-autofocus={!typedPhone && initial.trim() !== '' ? true : undefined}
          />
        </div>
        <AllergyPreferenceFields draft={care} onChange={change => setCare(current => ({ ...current, ...change }))} errors={shown ? careErrors : {}} />
        <b className="text-[13px] tracking-[.05em] text-ink-secondary">PEHLA ADDRESS (delivery ke liye)</b>
        <AddressFields draft={address} onChange={change => setAddress(current => ({ ...current, ...change }))} errors={shown ? addressErrors : {}} areas={areas} />
        <details className="rounded-[10px] border border-line px-3.5 py-2.5" open={Object.keys(shown ? profileErrors : {}).length > 0 || undefined}>
          <summary className="cursor-pointer text-[15px] font-bold">Mazeed (optional)</summary>
          <div className="mt-3 flex flex-col gap-3">
            <ProfileFields
              draft={profile}
              onChange={change => setProfile(current => ({ ...current, ...change }))}
              errors={shown ? profileErrors : {}}
              blacklistNeedsApproval={blacklistNeedsApproval}
            />
            <Input
              label="Note (rider / counter ke liye)"
              value={note}
              maxLength={REASON_MAX + 10}
              placeholder="Maslan: gate number 2 se aana"
              onChange={event => setNote(event.target.value)}
              error={shown ? noteProblem : undefined}
              autoComplete="off"
            />
          </div>
        </details>
        <p className="text-[13px] text-ink-secondary">Udhaar (credit) ki ijazat aur had pehle ki tarah Customers screen se, sirf jin ke paas haq hai.</p>
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** The customer named in a 409 DUPLICATE_CUSTOMER_PHONE: from its details when complete, else found again by phone (A1). */
async function existingCustomer(error: ApiError, phone: string): Promise<CounterCustomer | null> {
  const detail = error.details?.customer as Partial<CounterCustomer> | undefined;
  if (detail && typeof detail.id === 'string' && Array.isArray(detail.addresses) && detail.stats) return detail as CounterCustomer;
  try {
    const rows = await lookupCustomers(typeof detail?.phone === 'string' ? detail.phone : phone, 10);
    return rows.find(row => row.id === detail?.id) ?? (rows.length === 1 ? rows[0]! : null);
  } catch {
    return null;
  }
}

// --- The Counter's customer search (A1) ---------------------------------------------------------
type Answer = { query: string } & ({ status: 'error'; message: string } | { status: 'live'; rows: CounterCustomer[] });

/**
 * "Walk-In (naam ya phone)": typing asks A1 after 250 ms (the last answer wins);
 * a picked customer shows as "Name · phone" with × to remove. Nothing found →
 * "+ Add", or the add popup at once when `autoAdd` (contract 6.2).
 */
export function CustomerSearch({
  text,
  picked,
  canLookup,
  canAdd,
  autoAdd,
  onType,
  onPick,
  onClear,
  onAdd,
  onNew = null,
  error,
}: {
  text: string;
  /** Shown as "Name · phone" (CRM-6: a sent order's own customer has only these two). */
  picked: Pick<CounterCustomer, 'name' | 'phone'> | null;
  canLookup: boolean;
  canAdd: boolean;
  autoAdd: boolean;
  onType: (text: string) => void;
  onPick: (customer: CounterCustomer) => void;
  onClear: () => void;
  onAdd: (typed: string) => void;
  /** UI Counter 1: "+" (Naya customer) inside the field while no customer is picked (null: not offered). */
  onNew?: (() => void) | null;
  error?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<Answer>({ query: '', status: 'live', rows: [] });
  const typed = picked ? '' : text.trim();
  const query = useDebouncedValue(typed, CUSTOMER_SEARCH_DELAY_MS);
  const asking = canLookup && !picked && query.length >= 2;
  const active = canLookup && !picked && typed.length >= 2;
  const autoAdded = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const pickedText = picked ? `${picked.name} · ${picked.phone}` : null;

  // A picked customer shows from the start (name first; a long one ends in "…"), not scrolled to where the typing ended.
  useLayoutEffect(() => {
    const field = input.current;
    if (!pickedText || !field) return;
    field.setSelectionRange(0, 0);
    field.scrollLeft = 0;
  }, [pickedText]);

  useEffect(() => {
    if (!asking) return undefined;
    let ignore = false;
    lookupCustomers(query).then(
      rows => {
        if (ignore) return;
        setAnswer({ query, status: 'live', rows });
      },
      (failure: unknown) => {
        if (!ignore) setAnswer({ query, status: 'error', message: describePosError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [asking, query]);

  // Only the answer for what is typed now is shown (a quicker older answer never is).
  const state: { status: 'idle' | 'loading' } | Answer = !active ? { status: 'idle' } : query !== typed || answer.query !== query ? { status: 'loading' } : answer;
  const nothing = state.status === 'live' && state.rows.length === 0;

  // PKQ-44 / contract 6.2: nothing found opens the add popup with the typed value (once per typed value).
  useEffect(() => {
    if (nothing && autoAdd && canAdd && open && autoAdded.current !== query) {
      autoAdded.current = query;
      setOpen(false);
      onAdd(query);
    }
  }, [nothing, autoAdd, canAdd, open, query, onAdd]);

  function pick(customer: CounterCustomer) {
    setOpen(false);
    onPick(customer);
  }

  const showList = open && state.status !== 'idle' && !picked;
  return (
    <div
      className="relative min-w-0 flex-1"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <label className="flex h-10 items-center gap-1 rounded-control border border-line-strong bg-canvas-muted pl-2.5 pr-1 focus-within:border-primary-500">
        <span className="sr-only">Customer naam ya phone</span>
        <input
          aria-label="Customer naam ya phone"
          placeholder="Walk-In (naam ya phone)"
          ref={input}
          value={pickedText ?? text}
          title={pickedText ?? undefined}
          readOnly={picked !== null}
          onChange={event => {
            onType(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={event => {
            if (event.key === 'Escape') setOpen(false);
            if (event.key === 'Enter' && state.status === 'live' && state.rows[0]) {
              event.preventDefault();
              pick(state.rows[0]);
            }
          }}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          className="min-w-0 flex-1 truncate border-0 bg-transparent text-[15px] text-ink outline-none"
        />
        {picked ? (
          <button type="button" onClick={onClear} aria-label="Customer hatayen" className="flex h-8 w-8 items-center justify-center rounded-control text-ink-secondary hover:bg-canvas-hover">
            <XIcon className="h-4 w-4" />
          </button>
        ) : onNew ? (
          <button
            type="button"
            onClick={onNew}
            aria-label="Naya customer"
            title="Naya customer"
            className="pos-3d flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-action text-[20px] font-bold leading-none text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            +
          </button>
        ) : null}
      </label>
      {error ? (
        <p className="mt-1 text-[12.5px] font-medium text-danger-700" data-testid="customer-error">
          {error}
        </p>
      ) : null}
      {showList ? (
        <ul aria-label="Saved customers" className="absolute left-0 top-[44px] z-20 flex min-w-full w-max max-w-[472px] flex-col gap-0.5 rounded-[10px] border border-line-strong bg-canvas p-1 shadow-card">
          {state.status === 'loading' ? (
            <li className="flex items-center gap-2 px-2.5 py-2 text-[13px] text-ink-muted">
              <Spinner size="sm" /> Searching…
            </li>
          ) : null}
          {state.status === 'error' ? (
            <li role="alert" className="px-2.5 py-2 text-[13px] text-danger-700">
              {state.message}
            </li>
          ) : null}
          {state.status === 'live'
            ? state.rows.map(customer => (
                <li key={customer.id}>
                  <button
                    type="button"
                    onClick={() => pick(customer)}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-control px-2.5 text-left text-[14px] text-ink hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <b className="w-[120px] shrink-0 tabular-nums">{customer.phone}</b>
                    <span className="min-w-0 flex-1 truncate">{customer.name}</span>
                    {customer.blacklisted ? <span className="text-[12px] font-bold text-danger-700">Blacklist</span> : null}
                    <span className="shrink-0 text-[12.5px] text-ink-secondary">{customer.stats.order_count} orders</span>
                  </button>
                </li>
              ))
            : null}
          {nothing ? (
            <li className="flex items-center gap-2.5 px-2.5 py-2 text-[14px] text-ink-secondary">
              <span className="flex-1">Koi saved customer nahi mila.</span>
              {canAdd ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setOpen(false);
                    onAdd(query);
                  }}
                >
                  + Add
                </Button>
              ) : null}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
