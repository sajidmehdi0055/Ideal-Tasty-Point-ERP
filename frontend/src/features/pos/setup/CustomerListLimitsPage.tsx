import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, ErrorState, LoadingState, useToast } from '../../../design-system/components';
import { getCustomerListLimits, updateCustomerListLimits } from '../api';
import { describePosError } from '../messages';
import type { CustomerListLimits } from '../types';
import { ErrorBanner, PosSetupScreen } from './shared';

/**
 * The limits of the customer lists `/pos-setup/customer-lists` (CRM-2, docs/engineering/crm-2-customer-lists-contract.md 5;
 * design docs/design/crm/Settings.dc.html; owner PKQ-343). Only the changed numbers are sent. `pos.setup`.
 */
export function CustomerListLimitsPage() {
  return (
    <PosSetupScreen permissions={['pos.setup']} title="Customer lists">
      <Limits />
    </PosSetupScreen>
  );
}

type Key = keyof CustomerListLimits;
/** `text`: the word after the box. */
interface Field { key: Key; label: string; min: number; max: number; text: string }
const GROUPS: { name: string; about: string; fields: Field[] }[] = [
  { name: 'Naye', about: 'Jin ka pehla order itne din ke andar aaya', fields: [{ key: 'crm_new_days', label: 'Naye, din', min: 1, max: 365, text: 'din' }] },
  { name: 'Rozana wale', about: 'Itne din mein kam az kam itne orders', fields: [
    { key: 'crm_regular_days', label: 'Rozana wale, din', min: 1, max: 365, text: 'din mein' },
    { key: 'crm_regular_orders', label: 'Rozana wale, orders', min: 1, max: 999, text: 'orders' }] },
  { name: 'Nahi aaye (pehli list)', about: 'Aakhri order ko itne din ho gaye', fields: [{ key: 'crm_not_seen_days', label: 'Nahi aaye pehli list, din', min: 1, max: 364, text: 'din' }] },
  { name: 'Nahi aaye (doosri list)', about: 'Pehli list se zyada din. Yeh customers pehli list mein bhi hote hain', fields: [{ key: 'crm_lost_days', label: 'Nahi aaye doosri list, din', min: 2, max: 365, text: 'din' }] },
  { name: 'Zyada khareedne wale', about: 'Itne din ki khareedari mein upar ke itne customers', fields: [
    { key: 'crm_top_days', label: 'Zyada khareedne wale, din', min: 1, max: 365, text: 'din, upar ke' },
    { key: 'crm_top_count', label: 'Zyada khareedne wale, tadaad', min: 1, max: 500, text: 'customers' }] },
  { name: 'Shikayat wale', about: 'Itne din mein koi shikayat likhi gayi', fields: [{ key: 'crm_complaint_days', label: 'Shikayat wale, din', min: 1, max: 365, text: 'din' }] },
];
const FIELDS = GROUPS.flatMap(group => group.fields);
type Draft = Record<Key, string>;
const draftOf = (saved: CustomerListLimits) => Object.fromEntries(FIELDS.map(({ key }) => [key, String(saved[key])])) as Draft;

function errorsOf(draft: Draft): Partial<Record<Key, string>> {
  const errors: Partial<Record<Key, string>> = {};
  for (const { key, min, max } of FIELDS) {
    const text = draft[key].trim();
    if (!/^[0-9]{1,4}$/.test(text) || Number(text) < min || Number(text) > max) errors[key] = `${min} se ${max} tak poora number likhein.`;
  }
  if (!errors.crm_not_seen_days && !errors.crm_lost_days && Number(draft.crm_lost_days) <= Number(draft.crm_not_seen_days)) {
    errors.crm_lost_days = 'Doosri list ke din pehli list se zyada hone chahiye.';
  }
  return errors;
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; saved: CustomerListLimits; draft: Draft };

function Limits() {
  const toast = useToast();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let ignore = false;
    getCustomerListLimits().then(
      saved => {
        if (!ignore) setLoad({ status: 'live', saved, draft: draftOf(saved) });
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  if (load.status === 'loading') return <LoadingState label="Hadein aa rahi hain…" rows={5} />;
  if (load.status === 'error') {
    return (
      <ErrorState
        title="Hadein nahi khul sakin"
        message={load.message}
        onRetry={() => {
          setLoad({ status: 'loading' });
          setToken(value => value + 1);
        }}
      />
    );
  }
  const { saved, draft } = load;
  const errors = errorsOf(draft);
  const valid = Object.keys(errors).length === 0;
  const dirty = FIELDS.some(({ key }) => draft[key].trim() !== String(saved[key]));
  const changed = Object.fromEntries(FIELDS.filter(({ key }) => Number(draft[key]) !== saved[key]).map(({ key }) => [key, Number(draft[key])])) as Partial<CustomerListLimits>;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid || Object.keys(changed).length === 0) return;
    setProblem(undefined);
    setSaving(true);
    try {
      const next = await updateCustomerListLimits(changed);
      setLoad({ status: 'live', saved: next, draft: draftOf(next) });
      toast.success({ title: 'Hadein save ho gayin' });
    } catch (error) {
      setProblem(`Hadein save nahi huin: ${describePosError(error)}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,760px)_minmax(0,380px)]">
      <Card title="Customer lists ki hadein">
        <form onSubmit={event => void save(event)} noValidate>
          {GROUPS.map(group => (
            <div key={group.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line py-3">
              <div className="min-w-0">
                <div className="text-[14px] font-bold text-ink">{group.name}</div>
                <div className="text-[13px] text-ink-secondary">{group.about}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 text-[14px]">
                {group.fields.map(({ key, label, text }) => (
                  <span key={key} className="flex items-center gap-2.5">
                    <input
                      aria-label={label}
                      aria-invalid={errors[key] ? true : undefined}
                      aria-describedby={errors[key] ? `${key}-error` : undefined}
                      inputMode="numeric"
                      value={draft[key]}
                      disabled={saving}
                      onChange={event => setLoad({ status: 'live', saved, draft: { ...draft, [key]: event.target.value } })}
                      className={`h-11 w-[84px] rounded-control border bg-canvas px-3 text-right text-[14px] tabular-nums text-ink focus-visible:outline-2 focus-visible:outline-focus ${errors[key] ? 'border-danger-600' : 'border-line-strong'}`}
                    />
                    {text}
                  </span>
                ))}
              </div>
              {group.fields.filter(({ key }) => errors[key]).map(({ key }) => (
                <p key={key} id={`${key}-error`} role="alert" className="basis-full text-right text-[13px] font-medium text-danger-700">{errors[key]}</p>
              ))}
            </div>
          ))}
          <div className="flex flex-col gap-3 pt-3">
            <ErrorBanner>{problem}</ErrorBanner>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 flex-1 text-[13px] text-ink-secondary">Badalte hi sab lists naye hisaab se ban jati hain. Har tabdeeli ka record rehta hai.</p>
              <Button type="submit" loading={saving} disabled={!dirty || !valid}>Mahfooz karein</Button>
            </div>
          </div>
        </form>
      </Card>
      <Card title="Yahan jo nahi badalta">
        <div className="flex flex-col gap-3">
          <Fixed name="Udhaar wale">Jis par koi raqam baqi hai. Is ki koi hadd nahi.</Fixed>
          <Fixed name="Gold / Silver">
            Alag screen par: <Link to="/pos-setup/customers" className="font-bold text-info-700 hover:underline">Groups & levels</Link>
          </Fixed>
          <Link to="/pos/customer-lists" className="text-[13.5px] font-bold text-info-700 hover:underline">Customer lists kholein</Link>
        </div>
      </Card>
    </div>
  );
}

function Fixed({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-[14px] font-bold text-ink">{name}</div>
      <div className="text-[13px] text-ink-secondary">{children}</div>
    </div>
  );
}
