import { useEffect, useState } from 'react';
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
        if (!ignore) setState({ labels: NO_LABELS, error: `Groups aur levels nahi khule: ${describePosError(failure)}` });
      },
    );
    return () => {
      ignore = true;
    };
  }, []);
  return state;
}
