import { useEffect, useState } from 'react';
import { Badge, Button, Input, Modal, Select } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { createLocation, listLocations } from '../../stock/api';
import { codeSuffix, describeStockError } from '../../stock/format';
import type { StockLocation } from '../../stock/types';
import { updatePlace } from '../api';
import { describePosError } from '../messages';
import type { DepartmentRow } from '../types';

/**
 * The department's stock location (docs/engineering/rcp-1-prd-0-contract.md
 * 12.5, 6.1, 6.2; owner PKQ-18 "Har department ki apni jagah"): one active
 * KITCHEN location of the branch per department, picked from
 * `GET /api/inventory/locations` (`location.view`, filtered here to KITCHEN;
 * those linked to another department are disabled with its name), or created
 * here ("Create kitchen location", `location.manage`) and then linked. If the
 * link fails after the create, the location exists and is offered in the
 * select. An existing link is not changed while a business day is open (m-6).
 */

/** The branch's locations, read once for the column (null while loading or without `location.view`). */
export function useStockLocations(enabled: boolean): [StockLocation[] | null, (location: StockLocation) => void] {
  const [locations, setLocations] = useState<StockLocation[] | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations(rows);
      },
      () => {
        if (!ignore) setLocations([]);
      },
    );
    return () => {
      ignore = true;
    };
  }, [enabled]);
  const add = (location: StockLocation) => setLocations(current => [...(current ?? []).filter(row => row.id !== location.id), location]);
  return [locations, add];
}

/** "Not linked" until POS-6 is live says what the link is needed for (12.5). */
export const NOT_LINKED_HINT = 'Needed for stock from sales';

export function StockLocationCell({ row, locations }: { row: DepartmentRow; locations: StockLocation[] | null }) {
  if (!row.stock_location_id) {
    return (
      <span className="flex flex-col gap-0.5">
        <Badge tone="warning" dot>
          Not linked
        </Badge>
        <span className="text-[11.5px] text-warning-700">{NOT_LINKED_HINT}</span>
      </span>
    );
  }
  const location = locations?.find(entry => entry.id === row.stock_location_id);
  return <span className="font-medium text-ink">{location ? location.name : locations === null ? '…' : 'Unknown location'}</span>;
}

const LINK_ERRORS: Record<string, string> = {
  DEPARTMENT_LOCATION_NOT_KITCHEN: 'Only a Kitchen location can be a department’s stock location.',
  LOCATION_INACTIVE: 'This location is switched off. Choose an active kitchen location.',
  LOCATION_NOT_FOUND: 'This location no longer exists in your branch.',
  DEPARTMENT_LOCATION_DAY_OPEN: 'A business day is open: an existing link cannot be changed or cleared now. Close the day first.',
};

export function describeLinkError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'DEPARTMENT_LOCATION_TAKEN') {
      const name = typeof error.details?.department_name === 'string' ? error.details.department_name : 'another department';
      return `This location is already the stock location of ${name}. ${codeSuffix(error)}`;
    }
    const known = LINK_ERRORS[error.code];
    if (known) return `${known} ${codeSuffix(error)}`;
  }
  return describePosError(error);
}

export function LinkLocationDialog({
  row,
  rows,
  locations,
  onLocationCreated,
  onSaved,
  onClose,
}: {
  row: DepartmentRow;
  /** The departments on screen: a location linked to one of them is disabled with its name. */
  rows: DepartmentRow[];
  locations: StockLocation[];
  onLocationCreated: (location: StockLocation) => void;
  onSaved: (saved: DepartmentRow, menuVersion: string | null) => void;
  onClose: () => void;
}) {
  const can = useCan();
  const [choice, setChoice] = useState(row.stock_location_id ?? '');
  const [newName, setNewName] = useState(row.name);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const linkedTo = new Map(rows.filter(entry => entry.id !== row.id && entry.stock_location_id).map(entry => [entry.stock_location_id ?? '', entry.name]));
  const kitchens = locations.filter(location => location.location_type === 'KITCHEN' && (location.active || location.id === row.stock_location_id));
  const options = [
    { value: '', label: 'Not linked' },
    ...kitchens.map(location => ({
      value: location.id,
      label: `${location.name}${linkedTo.has(location.id) ? ` — linked to ${linkedTo.get(location.id)}` : ''}${location.active ? '' : ' (switched off)'}`,
      disabled: linkedTo.has(location.id),
    })),
  ];

  async function link(locationId: string | null) {
    const { data, menuVersion } = await updatePlace<DepartmentRow>('departments', row.id, { stock_location_id: locationId });
    onSaved(data, menuVersion);
  }

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      await link(choice || null);
    } catch (failure) {
      setError(describeLinkError(failure));
    } finally {
      setBusy(false);
    }
  }

  async function createAndLink() {
    const name = newName.trim();
    if (!name) {
      setError('Enter a name for the kitchen location.');
      return;
    }
    setBusy(true);
    setError(undefined);
    let created: StockLocation;
    try {
      created = await createLocation({ name, location_type: 'KITCHEN' });
    } catch (failure) {
      setError(describeStockError(failure));
      setBusy(false);
      return;
    }
    onLocationCreated(created);
    setChoice(created.id);
    setCreating(false);
    try {
      await link(created.id);
    } catch (failure) {
      // The location exists now; it stays offered (and chosen) in the select.
      setError(`${created.name} was created, but linking failed: ${describeLinkError(failure)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="medium"
      title={`Stock location of ${row.name}`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={busy && !creating} disabled={busy || choice === (row.stock_location_id ?? '')}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-secondary">
          The kitchen location this department uses from stock. Sales of its items will reduce stock there once that part is switched on. The department&apos;s own
          Kitchen login (main kitchen = this location) raises its demands and receives its transfers.
        </p>
        <Select label="Kitchen location" options={options} value={choice} onChange={event => setChoice(event.target.value)} disabled={busy} />
        {can('location.manage') ? (
          creating ? (
            <div className="flex flex-col gap-2 rounded-control border border-line p-3">
              <Input label="New kitchen location" value={newName} maxLength={100} onChange={event => setNewName(event.target.value)} disabled={busy} />
              <div className="flex gap-2">
                <Button size="sm" onClick={() => void createAndLink()} loading={busy}>
                  Create and link
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setCreating(false)} disabled={busy}>
                  Back
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button size="sm" variant="secondary" onClick={() => setCreating(true)} disabled={busy}>
                Create kitchen location
              </Button>
            </div>
          )
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
