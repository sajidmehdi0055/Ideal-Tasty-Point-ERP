import { useEffect, useState, type ReactNode } from 'react';
import { Badge, type BadgeTone } from '../../design-system/components';
import { getCustomerLabels } from './api';
import { describePosError } from './messages';
import type { CustomerLabels, CustomerLevelColour, CustomerLevelLabel } from './types';

/** Mahir 9.4 (docs/engineering/mahir-9.4-groups-levels-contract.md 4, 7): the level badge and the labels a person can choose. */
export const LEVEL_TONES: Record<CustomerLevelColour, BadgeTone> = { AMBER: 'warning', GREY: 'neutral', BLUE: 'info', GREEN: 'success' };

/** Both screens say it: a label never changes money. */
export const LABELS_NOTE = 'Group aur level sirf pehchan hain. In se koi qeemat ya bill nahi badalta.';

/** The level's name on its colour; nothing without a level. */
export function LevelBadge({ level }: { level: CustomerLevelLabel | null | undefined }) {
  return level ? <Badge tone={LEVEL_TONES[level.colour]}>{level.name}</Badge> : null;
}

const NO_LABELS: CustomerLabels = { groups: [], levels: [] };

/** The active groups and levels; `error` when they cannot be read (the screen works without them). */
export function useCustomerLabels(): { labels: CustomerLabels; error: string | null } {
  const [state, setState] = useState<{ labels: CustomerLabels; error: string | null }>({ labels: NO_LABELS, error: null });
  useEffect(() => {
    let ignore = false;
    getCustomerLabels().then(
      labels => {
        if (!ignore) setState({ labels, error: null });
      },
      (failure: unknown) => {
        if (!ignore) setState({ labels: NO_LABELS, error: `Groups & levels nahi khule: ${describePosError(failure)}` });
      },
    );
    return () => {
      ignore = true;
    };
  }, []);
  return state;
}

/**
 * CRM-2 / CRM-6: the customer's allergy in red — the customer's page, the Counter cart and the order detail. `hint`
 * says where it goes or when it was written; `action` is a button beside it (the Counter's "Badlein").
 */
export function AllergyBox({ text, hint = null, action = null, testId }: { text: string; hint?: string | null; action?: ReactNode; testId: string }) {
  return (
    <div role="note" aria-label={`Allergy: ${text}`} className="flex shrink-0 items-start gap-2 rounded-control border border-danger-600 bg-danger-50 px-3 py-2 text-danger-700" data-testid={testId}>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-extrabold tracking-wide">ALLERGY</div>
        <div className="text-[15px] font-bold break-words">{text}</div>
        {hint ? <div className="text-[12px] font-medium">{hint}</div> : null}
      </div>
      {action}
    </div>
  );
}
