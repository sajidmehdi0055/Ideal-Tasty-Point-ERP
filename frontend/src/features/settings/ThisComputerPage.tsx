import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, getButtonClassName, PageIntro } from '../../design-system/components';
import { useCurrentUser } from '../../lib/auth';
import { useTheme, type ThemeName } from '../../lib/theme';
import { useHashSection } from '../../lib/use-hash-section';
import { autoPrintEnabled, setAutoPrint } from '../pos/pay/receipt/print';
import { riderSlipPrintEnabled, setRiderSlipPrint } from '../pos/riders/rider-math';
import { SETTINGS_PATH, usesCounterPrint } from './settings-list';

const SECTION = 'scroll-mt-20 outline-none';
const THEMES: { value: ThemeName; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/**
 * This computer `/settings/this-computer` (Mahir 11.2): the settings kept in this browser only. The two print switches
 * are the same stored values as the ticks in the Pay and Rider out windows, the theme the same as the header's.
 */
export function ThisComputerPage() {
  const user = useCurrentUser();
  const { theme, setTheme } = useTheme();
  const [bill, setBill] = useState(autoPrintEnabled);
  const [riderSlip, setRiderSlip] = useState(riderSlipPrintEnabled);
  useHashSection(true);
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageIntro
        title="Sirf isi computer ki settings"
        description="Yahan ka badlao doosre computer par asar nahi karta. Har counter par alag se set karein."
        actions={
          <Link to={SETTINGS_PATH} className={getButtonClassName({ variant: 'secondary' })}>
            All settings
          </Link>
        }
      />
      {usesCounterPrint(user) ? (
        <Card title="Printing" id="printing" tabIndex={-1} className={SECTION}>
          <div className="flex flex-col gap-4">
            <Tick
              label="Payment ke baad bill khud print ho"
              note="Yehi tick payment ki window mein bhi hai, dono ek hi hain."
              checked={bill}
              onChange={on => {
                setAutoPrint(on);
                setBill(on);
              }}
            />
            <Tick
              label="Rider ko order dete waqt slip khud print ho"
              note="Yehi tick rider ki window mein bhi hai."
              checked={riderSlip}
              onChange={on => {
                setRiderSlipPrint(on);
                setRiderSlip(on);
              }}
            />
          </div>
        </Card>
      ) : null}
      <Card title="Screen ka rang" id="theme" tabIndex={-1} className={SECTION}>
        <div role="radiogroup" aria-label="Screen ka rang" className="flex flex-wrap gap-6">
          {THEMES.map(({ value, label }) => (
            <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[14px] font-medium text-ink">
              <input type="radio" name="theme" checked={theme === value} onChange={() => setTheme(value)} className="h-4 w-4 accent-action" />
              {label}
            </label>
          ))}
        </div>
      </Card>
      <Card
        title="Phone notifications"
        actions={
          <Link to="/settings/notifications" className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
            Screen kholein
          </Link>
        }
      >
        <p className="text-[13px] text-ink-muted">Is phone ya computer par khabar aaye ya nahi.</p>
      </Card>
    </div>
  );
}

function Tick({ label, note, checked, onChange }: { label: string; note: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} aria-label={label} className="h-5 w-5 shrink-0 accent-action" />
      <span>
        <span className="block text-[14px] font-semibold text-ink">{label}</span>
        <span className="block text-[13px] text-ink-muted">{note}</span>
      </span>
    </label>
  );
}
