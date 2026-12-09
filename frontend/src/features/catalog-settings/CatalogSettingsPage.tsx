import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Badge, NoAccessState } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { UomMasterPanel } from './uom/UomMasterPanel';
import { BrandsPanel } from './brands/BrandsPanel';
import { PackVariantsPanel } from './pack-variants/PackVariantsPanel';

type TabKey = 'uom' | 'brands' | 'pack-variants';

interface LocationState {
  tab?: TabKey;
}

// Tab labels as in the approved Figma frame (132:14179).
// Identity 1B: each tab needs its master's view permission (ADR-0015).
const TABS: { key: TabKey; label: string; pending: boolean; view: string }[] = [
  { key: 'uom', label: 'Units of measure', pending: false, view: 'uom.view' },
  { key: 'brands', label: 'Brands', pending: false, view: 'brand.view' },
  { key: 'pack-variants', label: 'Pack variants', pending: false, view: 'pack_variant.view' },
];

export function CatalogSettingsPage() {
  const can = useCan();
  const visibleTabs = TABS.filter(tab => can(tab.view));
  const location = useLocation();
  const requestedTab = (location.state as LocationState | null)?.tab;
  const initialTab =
    visibleTabs.find(tab => tab.key === requestedTab)?.key ?? visibleTabs[0]?.key ?? 'uom';
  const [activeTab, setActiveTab] = useState<TabKey>(initialTab);
  // Each tab renders its own panel, so the tab strip remounts on a switch;
  // put focus back on the chosen tab.
  const refocusTab = useRef(false);
  useEffect(() => {
    if (!refocusTab.current) return;
    refocusTab.current = false;
    document.getElementById(`catalog-tab-${activeTab}`)?.focus();
  }, [activeTab]);

  if (visibleTabs.length === 0) {
    return <NoAccessState title="You don't have access to Catalog Settings" who="" message={NO_PERMISSION_MESSAGE} />;
  }

  const tabs = (
    <div role="tablist" aria-label="Catalog Settings" className="flex gap-6 border-b border-line px-4">
      {visibleTabs.map(tab => {
        const selected = activeTab === tab.key;
        return (
          <button
            key={tab.key}
            id={`catalog-tab-${tab.key}`}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => {
              refocusTab.current = tab.key !== activeTab;
              setActiveTab(tab.key);
            }}
            className={`-mb-px flex items-center gap-1.5 border-b-2 pb-2.5 pt-3 text-[13.5px] leading-[normal] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${
              selected ? 'border-action font-bold text-ink' : 'border-transparent font-medium text-ink-muted hover:text-ink'
            }`}
          >
            {tab.label}
            {tab.pending ? <Badge tone="warning">Pending</Badge> : null}
          </button>
        );
      })}
    </div>
  );

  if (activeTab === 'uom') return <UomMasterPanel tabs={tabs} canManage={can('uom.manage')} />;
  if (activeTab === 'brands') return <BrandsPanel tabs={tabs} canManage={can('brand.manage')} />;
  return <PackVariantsPanel tabs={tabs} canManage={can('pack_variant.manage')} />;
}
