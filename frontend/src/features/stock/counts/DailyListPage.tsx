import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  getButtonClassName,
  LoadingState,
  NoAccessState,
  PageIntro,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '../../../design-system/components';
import { CircleAlertIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import { listLocations } from '../api';
import { ItemPicker } from '../ledger/ItemPicker';
import { orderLocationTree } from '../locations-tree';
import type { StockLocation } from '../types';
import { getDailyList, updateDailyList } from './api';
import { CLOSING_PATH, keepsDailyList } from './closing';
import { describeCountError } from './messages';
import type { DailyListItem } from './types';

type Load = { status: 'off' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; items: DailyListItem[] };

/**
 * Roz ginne wali list `/stock/counts/daily-list` (Mahir 4.7; contract D-4,
 * 5.2; PKQ-205): each location's own list of items for the daily closing
 * count, kept by an Owner or Manager login with `count.finalise`. Taking an
 * item off keeps it (Band) and it can be put back; nothing is deleted.
 */
export function DailyListPage() {
  const user = useCurrentUser();
  if (!keepsDailyList(user)) {
    return <NoAccessState title="You don't have access to Roz ginne wali list" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DailyListScreen />;
}

function DailyListScreen() {
  const toast = useToast();
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [locationId, setLocationId] = useState('');
  const [loaded, setLoaded] = useState<Load & { key: string }>({ status: 'off', key: '' });
  const [token, setToken] = useState(0);
  const key = `${locationId}#${token}`;
  const state: Load = !locationId ? { status: 'off' } : loaded.key === key ? loaded : { status: 'loading' };
  const setState = (next: Load) => setLoaded({ ...next, key } as Load & { key: string });
  const [picked, setPicked] = useState<Item | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string>();

  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations(rows);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, []);
  const options = useMemo(
    () =>
      orderLocationTree(locations)
        .filter(row => row.location.active)
        .map(({ location, parent }) => ({ value: location.id, label: parent ? `${location.name} · ${parent.name}` : location.name })),
    [locations],
  );

  useEffect(() => {
    if (!locationId) return;
    let ignore = false;
    getDailyList(locationId).then(
      items => {
        if (!ignore) setLoaded({ status: 'live', items, key });
      },
      (error: unknown) => {
        if (!ignore) setLoaded({ status: 'error', message: describeCountError(error), key });
      },
    );
    return () => {
      ignore = true;
    };
  }, [locationId, key]);

  async function change(key: string, body: { add?: string[]; remove?: string[] }, done: string) {
    setBusy(key);
    setFormError(undefined);
    try {
      const items = await updateDailyList(locationId, body);
      setState({ status: 'live', items });
      toast.success({ title: done });
      return true;
    } catch (error) {
      setFormError(describeCountError(error));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const items = state.status === 'live' ? state.items : [];
  const active = items.filter(item => item.active).length;

  let body;
  if (!locationId) body = <EmptyState title="Location chunein" message="Har location ki apni roz ginne wali list hai." />;
  else if (state.status === 'loading' || state.status === 'off') body = <LoadingState label="Loading list…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="List nahi mili" message={state.message} onRetry={() => setToken(value => value + 1)} />;
  else if (items.length === 0) body = <EmptyState title="List khali hai" message="Upar se item chun kar list mein jodein." />;
  else
    body = (
      <Table>
        <TableHead>
          <tr>
            <TableHeaderCell>Item</TableHeaderCell>
            <TableHeaderCell>Unit</TableHeaderCell>
            <TableHeaderCell>List mein</TableHeaderCell>
            <TableHeaderCell>
              <span className="sr-only">Actions</span>
            </TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {items.map(item => (
            <TableRow key={item.item_id}>
              <TableCell data-testid={`daily-${item.item_id}`}>
                <span className="font-semibold">{item.item_name}</span> <span className="text-ink-muted">{item.item_code}</span>
              </TableCell>
              <TableCell>{unitLabel(item.base_uom)}</TableCell>
              <TableCell>
                <Badge tone={item.active ? 'success' : 'neutral'}>{item.active ? 'Haan' : 'Hata di'}</Badge>
              </TableCell>
              <TableCell className="text-right">
                <Button
                  size="xs"
                  variant={item.active ? 'danger-text' : 'secondary'}
                  loading={busy === item.item_id}
                  aria-label={`${item.active ? 'List se hatayein' : 'Wapas dalein'} ${item.item_name}`}
                  onClick={() =>
                    void change(item.item_id, item.active ? { remove: [item.item_id] } : { add: [item.item_id] }, item.active ? `${item.item_name} list se hat gaya` : `${item.item_name} list mein wapas`)
                  }
                >
                  {item.active ? 'List se hatayein' : 'Wapas dalein'}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Roz ginne wali list"
        description='Har location ki apni list: "Roz ki" ginti mein yeh items aate hain, taa ke roz saare items na ginne parein. Sirf Owner / Manager badal sakte hain.'
        actions={
          <Link to={CLOSING_PATH} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
            Closing Inventory
          </Link>
        }
      />
      <div className="relative z-30 grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
        <Select label="Location" placeholder="Location chunein" options={options} value={locationId} onChange={event => setLocationId(event.target.value)} />
        <ItemPicker value={picked} onChange={setPicked} disabled={!locationId || busy !== null} />
        <Button
          variant="secondary"
          disabled={!picked || !locationId}
          loading={busy === 'add'}
          onClick={() => {
            if (!picked) return;
            const name = picked.item_name;
            void change('add', { add: [picked.id] }, `${name} list mein jud gaya`).then(ok => {
              if (ok) setPicked(null);
            });
          }}
        >
          List mein jodein
        </Button>
      </div>
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
          <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {formError}
        </p>
      ) : null}
      {state.status === 'live' && items.length > 0 ? (
        <p className="text-[13px] text-ink-secondary">
          {active} items list mein{items.length > active ? `, ${items.length - active} hata diye gaye` : ''}. Jis item ka is location par stock record nahi, woh ginti shuru karte waqt
          chhoot jata hai.
        </p>
      ) : null}
      <section aria-label="Roz ginne wali list">{body}</section>
    </div>
  );
}
