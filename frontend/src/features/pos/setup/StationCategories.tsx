import { useState } from 'react';
import { Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { ApiError, apiClient, codeSuffix } from '../../../lib/api-client';
import { formatDateTime } from '../../../lib/format';
import { useKeyedLoad } from '../../../lib/use-keyed-load';
import { describePosError } from '../messages';
import type { DepartmentRow } from '../types';

/**
 * "Mera stock mein kaun si categories" (Mahir 4.5, issuance contract 3 and 4.5; design Setup): which item
 * categories a department's station sees on its "Mera stock" tab. `pos.setup` (Owner, Manager). Each save is a new
 * version (the audit trail); a stale version answers 409 and the dialog reads the current set again.
 */
export interface StationCategories {
  department_id: string;
  /** 0 = never set. */
  version_no: number;
  category_ids: string[];
  categories: { id: string; name: string; active: boolean }[];
  changed_by_name: string | null;
  changed_at: string | null;
}

const path = (departmentId: string) => `/api/inventory/station-stock-categories/${encodeURIComponent(departmentId)}`;

export function getStationCategories(departmentId: string): Promise<StationCategories> {
  return apiClient.get<StationCategories>(path(departmentId));
}

export function saveStationCategories(departmentId: string, body: { version_no: number; category_ids: string[] }): Promise<StationCategories> {
  return apiClient.put<StationCategories>(path(departmentId), body);
}

export const MAX_STATION_CATEGORIES = 200;

function describeSaveError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'STATION_CATEGORIES_CHANGED') return `Kisi aur ne abhi yeh categories badli hain. Nayi list dikhayi ja rahi hai; dobara chun kar save karein. ${codeSuffix(error)}`;
    if (error.code === 'ITEM_CATEGORY_NOT_FOUND') return `Ek category ab maujood nahi. List dobara load karein. ${codeSuffix(error)}`;
    if (error.code === 'POS_DEPARTMENT_NOT_FOUND') return `Yeh department ab maujood nahi. ${codeSuffix(error)}`;
  }
  return describePosError(error);
}

export function StationCategoriesDialog({ row, locationName, onSaved, onClose }: { row: DepartmentRow; locationName: string | null; onSaved: (saved: StationCategories) => void; onClose: () => void }) {
  const [token, setToken] = useState(0);
  const { load, retry } = useKeyedLoad(`${row.id}:${token}`, () => getStationCategories(row.id), describePosError);
  const [chosen, setChosen] = useState<{ version: number; ids: Set<string> } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const data = load.status === 'live' ? load.data : null;
  // The selection starts from the version shown; a reload (409) starts it again from the new one.
  const selected = data ? (chosen && chosen.version === data.version_no ? chosen.ids : new Set(data.category_ids)) : new Set<string>();
  const toggle = (id: string, on: boolean) => {
    if (!data) return;
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setChosen({ version: data.version_no, ids: next });
  };
  const unchanged = data ? selected.size === data.category_ids.length && data.category_ids.every(id => selected.has(id)) : true;

  async function save() {
    if (!data) return;
    setSaving(true);
    setError(undefined);
    try {
      const saved = await saveStationCategories(row.id, { version_no: data.version_no, category_ids: [...selected] });
      onSaved(saved);
    } catch (failure) {
      setError(describeSaveError(failure));
      if (failure instanceof ApiError && failure.code === 'STATION_CATEGORIES_CHANGED') {
        setChosen(null);
        setToken(value => value + 1);
      }
    } finally {
      setSaving(false);
    }
  }

  let body;
  if (load.status === 'loading') body = <LoadingState label="Loading categories…" rows={4} />;
  else if (load.status === 'error') body = <ErrorState title="Categories load nahi huin" message={load.message} onRetry={retry} />;
  else {
    const { data: answer } = load;
    body = (
      <div className="flex flex-col gap-4">
        <section aria-label="Mera stock mein kaun si categories" className="flex flex-col gap-3">
          <h3 className="text-[14px] font-extrabold text-ink">Mera stock mein kaun si categories</h3>
          {answer.categories.length === 0 ? (
            <p className="text-[13px] text-ink-muted">Abhi koi item category nahi bani. Catalog Settings mein categories banayen.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {answer.categories.map(category => (
                <label key={category.id} className="flex items-center gap-2 rounded-control border border-line px-3 py-2 text-[13.5px] font-semibold text-ink">
                  <input
                    type="checkbox"
                    checked={selected.has(category.id)}
                    disabled={saving || (!selected.has(category.id) && selected.size >= MAX_STATION_CATEGORIES)}
                    onChange={event => toggle(category.id, event.target.checked)}
                    className="h-4 w-4 accent-action"
                  />
                  {category.name}
                  {category.active ? null : <span className="text-[12px] font-medium text-ink-muted">(band)</span>}
                </label>
              ))}
            </div>
          )}
          <p className="text-[13px] text-ink-secondary">
            Stock location:{' '}
            {row.stock_location_id ? <b className="text-ink">{locationName ?? 'juri hui'}</b> : <b className="text-warning-700">juri hui nahi</b>}
            {row.stock_location_id && locationName ? ' (pehle se juri hui)' : ''}
          </p>
          {answer.changed_at ? (
            <p className="text-[12.5px] text-ink-muted">
              Aakhri badlao: {answer.changed_by_name ?? '—'}, {formatDateTime(answer.changed_at)}
            </p>
          ) : null}
        </section>
        <section aria-label="Qaida" className="rounded-control bg-canvas-sunken px-3 py-2.5 text-[12.5px] leading-5 text-ink-secondary">
          <h3 className="font-extrabold text-ink">Qaida</h3>
          <p>Koi category na chuni ho to station ko apni location ka saara maal dikhega.</p>
          <p>Station ko kabhi price ya doosri location ka maal nahi dikhta.</p>
        </section>
      </div>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={`Department: ${row.name}`}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Wapas
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={!data || saving || unchanged}>
            Save karein
          </Button>
        </>
      }
    >
      {error ? (
        <p role="alert" className="mb-3 text-[13px] font-medium text-danger-700">
          {error}
        </p>
      ) : null}
      {body}
    </Modal>
  );
}
