import { useEffect, useState } from 'react';
import { Button, ErrorState, LoadingState, Modal, SearchField, useToast } from '../../../design-system/components';
import { listItems, setItemAvailability } from '../api';
import { describePosError } from '../messages';
import type { MenuItemRow, SellingMenu } from '../types';
import { Urdu } from './shared';

/**
 * "Not available today" (docs/engineering/pos-2-contract.md 11.2, 6.9;
 * `menu.availability`): the menu's items with a switch (switching off calls
 * `PATCH /api/pos/menu/items/:id/availability`) and a "Hidden today" tab from
 * `GET /api/pos/menu/items?available=false&active=true` to switch them back.
 * Every POS re-reads the menu through its MENU event; this screen also asks
 * the menu cache once (`onChanged`).
 */
export function AvailabilityPanel({ menu, onChanged, onClose }: { menu: SellingMenu; onChanged: () => void; onClose: () => void }) {
  const toast = useToast();
  const [tab, setTab] = useState<'ON' | 'HIDDEN'>('ON');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [hidden, setHidden] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: MenuItemRow[] } | null>(null);
  const [hiddenToken, setHiddenToken] = useState(0);
  const [switchedOff, setSwitchedOff] = useState<ReadonlySet<string>>(new Set());

  const wantHidden = tab === 'HIDDEN';
  useEffect(() => {
    if (!wantHidden) return undefined;
    let ignore = false;
    listItems({ available: false, active: true, limit: 500 }).then(
      page => {
        if (!ignore) setHidden({ status: 'live', rows: page.rows });
      },
      (error: unknown) => {
        if (!ignore) setHidden({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [wantHidden, hiddenToken]);

  async function change(id: string, name: string, available: boolean) {
    setBusy(id);
    try {
      await setItemAvailability(id, available);
      toast.success({ title: available ? 'Back on the menu' : 'Not available today', detail: name });
      if (available) setHidden(current => (current?.status === 'live' ? { status: 'live', rows: current.rows.filter(row => row.id !== id) } : current));
      else setSwitchedOff(current => new Set(current).add(id));
      onChanged();
    } catch (error) {
      toast.error({ title: `Couldn't change ${name}`, detail: describePosError(error) });
    } finally {
      setBusy(null);
    }
  }

  const needle = search.trim().toLowerCase();
  const matches = (name: string, nameUr: string | null) => needle === '' || `${name} ${nameUr ?? ''}`.toLowerCase().includes(needle);
  const seen = new Set<string>();
  const onMenu = menu.categories.flatMap(category =>
    category.items.filter(item => {
      if (seen.has(item.id) || switchedOff.has(item.id) || !matches(item.name, item.name_ur)) return false;
      seen.add(item.id);
      return true;
    }),
  );

  let body;
  if (tab === 'ON') {
    body = (
      <ul className="flex flex-col divide-y divide-line" aria-label="On the menu today">
        {onMenu.map(item => (
          <AvailabilityRow key={item.id} name={item.name} nameUr={item.name_ur} deal={item.kind === 'DEAL'} available busy={busy === item.id} onChange={() => void change(item.id, item.name, false)} />
        ))}
      </ul>
    );
  } else if (!hidden || hidden.status === 'loading') {
    body = <LoadingState label="Loading hidden items…" rows={3} />;
  } else if (hidden.status === 'error') {
    body = <ErrorState title="Couldn't load hidden items" message={hidden.message} onRetry={() => setHiddenToken(value => value + 1)} />;
  } else {
    const rows = hidden.rows.filter(row => matches(row.name, row.name_ur));
    body =
      rows.length === 0 ? (
        <p className="p-4 text-center text-[13.5px] text-ink-muted">Nothing is hidden today.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line" aria-label="Hidden today">
          {rows.map(row => (
            <AvailabilityRow key={row.id} name={row.name} nameUr={row.name_ur} deal={row.kind === 'DEAL'} available={false} busy={busy === row.id} onChange={() => void change(row.id, row.name, true)} />
          ))}
        </ul>
      );
  }

  return (
    <Modal open size="medium" title="Not available today" onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="flex flex-col gap-3">
        <div role="tablist" aria-label="Availability" className="grid grid-cols-2 gap-1.5">
          {(['ON', 'HIDDEN'] as const).map(id => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`min-h-11 rounded-control border text-[14px] font-semibold ${tab === id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
            >
              {id === 'ON' ? 'On the menu' : 'Hidden today'}
            </button>
          ))}
        </div>
        <SearchField label="Search items" placeholder="Search items" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} />
        {body}
      </div>
    </Modal>
  );
}

function AvailabilityRow({
  name,
  nameUr,
  deal,
  available,
  busy,
  onChange,
}: {
  name: string;
  nameUr: string | null;
  deal: boolean;
  available: boolean;
  busy: boolean;
  onChange: () => void;
}) {
  return (
    <li className="flex items-center gap-3 py-2">
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-semibold text-ink">
          {name}
          {deal ? <span className="ml-1.5 text-[11px] font-semibold text-info-700">Deal</span> : null}
        </span>
        <Urdu className="block text-[13px] text-ink-secondary">{nameUr}</Urdu>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={available}
        aria-label={`${name} available today`}
        disabled={busy}
        onClick={onChange}
        className={`relative h-8 w-14 shrink-0 rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50 ${
          available ? 'bg-success-600' : 'bg-line-strong'
        }`}
      >
        <span aria-hidden="true" className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${available ? 'left-7' : 'left-1'}`} />
      </button>
    </li>
  );
}
