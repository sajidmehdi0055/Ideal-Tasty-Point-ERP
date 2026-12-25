import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, ErrorState, Input, LoadingState, useToast } from '../../../design-system/components';
import { getPosSettings, updatePosSettings, type PosSettings } from '../api';
import { describePosError } from '../messages';
import { ErrorBanner, PosSetupScreen } from './shared';

/**
 * Waqt ki hadein `/pos-setup/time-limits` (Mahir 8.5, docs/engineering/mahir-8.5-timing-waiter-contract.md T-5, T-9;
 * owner PKQ-228: the limits are settings, never fixed): the kitchen limit (the "late after" minutes of the kitchen
 * screens) and the delivery limit (written to the door; empty until someone sets it). `pos.setup`.
 */
export function PosTimeLimitsPage() {
  return (
    <PosSetupScreen permissions={['pos.setup']} title="Waqt ki hadein">
      <TimeLimits />
    </PosSetupScreen>
  );
}

export const KITCHEN_RANGE = { min: 1, max: 240 } as const;
export const DELIVERY_RANGE = { min: 5, max: 240 } as const;
type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; saved: PosSettings };

/** A whole number inside the range, or what is wrong with the text. */
function parseMinutes(text: string, { min, max }: { min: number; max: number }): { value: number } | { error: string } {
  const trimmed = text.trim();
  if (!/^[0-9]{1,4}$/.test(trimmed) || Number(trimmed) < min || Number(trimmed) > max) return { error: `${min} se ${max} tak poora number likhein.` };
  return { value: Number(trimmed) };
}

function TimeLimits() {
  const toast = useToast();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [kitchen, setKitchen] = useState('');
  const [delivery, setDelivery] = useState('');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const show = (saved: PosSettings) => {
    setLoad({ status: 'live', saved });
    setKitchen(String(saved.late_after_minutes));
    setDelivery(saved.delivery_limit_minutes === null ? '' : String(saved.delivery_limit_minutes));
  };
  useEffect(() => {
    let ignore = false;
    getPosSettings().then(
      saved => {
        if (!ignore) show(saved);
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  if (load.status === 'loading') return <LoadingState label="Hadein aa rahi hain…" rows={2} />;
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
  const { saved } = load;
  const kitchenParsed = parseMinutes(kitchen, KITCHEN_RANGE);
  // Empty = no delivery limit.
  const deliveryParsed = delivery.trim() === '' ? { value: null } : parseMinutes(delivery, DELIVERY_RANGE);
  const kitchenValue = 'value' in kitchenParsed ? kitchenParsed.value : null;
  const deliveryValue = 'value' in deliveryParsed ? deliveryParsed.value : undefined;
  const kitchenChanged = kitchenValue !== null && kitchenValue !== saved.late_after_minutes;
  const deliveryChanged = deliveryValue !== undefined && deliveryValue !== saved.delivery_limit_minutes;
  const invalid = 'error' in kitchenParsed || 'error' in deliveryParsed;
  const dirty = kitchen.trim() !== String(saved.late_after_minutes) || delivery.trim() !== (saved.delivery_limit_minutes === null ? '' : String(saved.delivery_limit_minutes));

  async function save(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    setProblem(undefined);
    if (invalid || (!kitchenChanged && !deliveryChanged)) return;
    setSaving(true);
    try {
      // Only the keys that change are sent (and audited).
      show(await updatePosSettings({ ...(kitchenChanged ? { late_after_minutes: kitchenValue } : {}), ...(deliveryChanged ? { delivery_limit_minutes: deliveryValue } : {}) }));
      setTried(false);
      toast.success({ title: 'Hadein save ho gayin' });
    } catch (error) {
      setProblem(`Hadein save nahi huin: ${describePosError(error)}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="Waqt ki hadein" data-testid="time-limits">
      <form className="flex max-w-[560px] flex-col gap-5" onSubmit={event => void save(event)} noValidate>
        <p className="text-[13.5px] leading-normal text-ink-secondary">
          In do hadon se "Kitchen aur delivery ka waqt" ki report batati hai ke kaunsa order der se hua. Report aaj ki had muddat ke har din par lagati hai: had badlein to purane dinon ka hisaab bhi
          nayi had se banta hai.
        </p>
        <div className="flex flex-col gap-1.5">
          <Input
            label="Kitchen ki had (minute)"
            inputMode="numeric"
            required
            value={kitchen}
            onChange={event => setKitchen(event.target.value)}
            error={tried && 'error' in kitchenParsed ? kitchenParsed.error : undefined}
            hint={`Order likhne se "Tayyar" tak. ${KITCHEN_RANGE.min} se ${KITCHEN_RANGE.max} minute.`}
          />
          <p role="note" className="rounded-control border border-warning-600 bg-warning-50 px-3 py-2 text-[13px] leading-normal text-ink" data-testid="kitchen-limit-warning">
            Yeh wahi had hai jis ke baad kitchen ki screens aur Counter par order laal ho jata hai. Yahan badlein to woh screens bhi foran badal jati hain.
          </p>
        </div>
        <Input
          label="Delivery ki had (minute)"
          inputMode="numeric"
          value={delivery}
          onChange={event => setDelivery(event.target.value)}
          placeholder="set nahi"
          error={tried && 'error' in deliveryParsed ? deliveryParsed.error : undefined}
          hint={`Order likhne se customer ke darwaze ("Delivered") tak. ${DELIVERY_RANGE.min} se ${DELIVERY_RANGE.max} minute; khali chhorein to koi had nahi.`}
        />
        {saved.delivery_limit_minutes === null ? (
          <p className="text-[13px] text-ink-secondary" data-testid="delivery-limit-unset">
            Delivery ki had abhi set nahi: report mein "had ke andar" ka hisaab nahi banta.
          </p>
        ) : null}
        <ErrorBanner>{problem}</ErrorBanner>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" loading={saving} disabled={!dirty}>
            Save karein
          </Button>
          <Link to="/pos/reports/timing" className="text-[13.5px] font-bold text-info-700 hover:underline">
            Kitchen aur delivery ka waqt (report)
          </Link>
        </div>
      </form>
    </Card>
  );
}
