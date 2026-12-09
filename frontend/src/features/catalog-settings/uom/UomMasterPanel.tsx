import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { upsertRow } from '../../../lib/paging';
import { byName } from '../shared';
import {
  Checkbox,
  SearchField,
  LoadingState,
  ErrorState,
  EmptyState,
  Button,
  PageIntro,
  useToast,
} from '../../../design-system/components';
import {
  ColumnsMenu,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useSlashFocus,
  useTableSettings,
} from '../../../design-system/data-table';
import { ApiError } from '../../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { listUoms, createUom, updateUom } from './api';
import { UOM_COLUMNS, UOM_COLUMNS_READ_ONLY, UomTable } from './UomTable';
import { UomFormDialog } from './UomFormDialog';
import { UNIT_TYPE_LABELS, type Uom, type UomInput } from './types';
import type { UomFieldErrors } from './validation';

type Status = 'loading' | 'live' | 'error';

function describeUomError(error: ApiError): string {
  if (error.status === 401) {
    return 'Not signed in — your session has ended. Sign in again.';
  }
  if (error.status === 403) {
    return NO_PERMISSION_MESSAGE;
  }
  return error.message;
}

interface UomMasterPanelProps {
  /** Catalog Settings tab strip, shown at the top of the table card. */
  tabs?: ReactNode;
  /** `uom.manage` (ADR-0015): New unit, Edit, Activate / Deactivate. Without it the list is read-only. */
  canManage?: boolean;
}

export function UomMasterPanel({ tabs, canManage = true }: UomMasterPanelProps = {}) {
  const toast = useToast();
  const [uoms, setUoms] = useState<Uom[]>([]);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  // Figma 132:14179: "Show inactive" starts unticked — inactive units are hidden until ticked.
  const [showInactive, setShowInactive] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [togglingId, setTogglingId] = useState<string>();
  const [toggleError, setToggleError] = useState<string>();

  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit'; uom?: Uom } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<UomFieldErrors>();

  const settings = useTableSettings('uom', canManage ? UOM_COLUMNS : UOM_COLUMNS_READ_ONLY);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;

    async function load() {
      setStatus('loading');
      setError('');
      try {
        const result = await listUoms();
        if (ignore) return;
        // One order for loaded and saved rows (byName), so a saved unit lands where a reload puts it.
        setUoms([...result].sort(byName));
        setStatus('live');
      } catch (err) {
        if (ignore) return;
        setError(err instanceof ApiError ? describeUomError(err) : 'Something went wrong.');
        setStatus('error');
      }
    }

    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  // Units the "Show inactive" box allows; the search narrows these further.
  const listedUoms = useMemo(() => (showInactive ? uoms : uoms.filter(uom => uom.active)), [uoms, showInactive]);
  const filteredUoms = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return listedUoms;
    return listedUoms.filter(uom => uom.name.toLowerCase().includes(query));
  }, [listedUoms, search]);

  /** ADR-0021 D-01.1: a save puts its own row (the server answer) in place, in the list's order (byName); no reload. */
  function putUom(saved: Uom) {
    setUoms(current => upsertRow(current, saved).sort(byName));
  }

  function closeDialog() {
    setDialog(null);
    setServerError(undefined);
    setFieldErrors(undefined);
  }

  async function handleSubmit(values: UomInput & { active?: boolean }) {
    if (!dialog) return;
    setSubmitting(true);
    setServerError(undefined);
    setFieldErrors(undefined);
    try {
      if (dialog.mode === 'create') {
        const created = await createUom(values);
        toast.success({
          title: 'Unit created',
          detail: `${created.name} was added as a ${UNIT_TYPE_LABELS[created.unit_type].toLowerCase()} unit.`,
        });
        putUom(created);
      } else {
        const updated = await updateUom(dialog.uom!.id, values);
        toast.success({ title: 'Unit updated', detail: `${updated.name} was saved.` });
        putUom(updated);
      }
      closeDialog();
    } catch (err) {
      // Dialog errors stay inline in the dialog (never a toast).
      if (err instanceof ApiError && err.code === 'DUPLICATE_UOM_NAME') {
        setFieldErrors({ name: 'A UOM with this name already exists' });
        setServerError('Please fix the highlighted fields.');
      } else if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.issues) {
        const mapped: UomFieldErrors = {};
        for (const issue of err.issues) {
          const field = issue.path[0];
          if (typeof field === 'string') mapped[field as keyof UomFieldErrors] = issue.message;
        }
        setFieldErrors(mapped);
        setServerError('Please fix the highlighted fields.');
      } else if (err instanceof ApiError) {
        setServerError(describeUomError(err));
      } else {
        setServerError('Something went wrong.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleActive(uom: Uom) {
    setTogglingId(uom.id);
    setToggleError(undefined);
    try {
      const updated = await updateUom(uom.id, { active: !uom.active });
      toast.success(
        uom.active
          ? { title: 'Unit deactivated', detail: `${uom.name} is now inactive.` }
          : { title: 'Unit activated', detail: `${uom.name} is now active.` },
      );
      putUom(updated);
    } catch (err) {
      setToggleError(
        `Couldn't ${uom.active ? 'deactivate' : 'activate'} ${uom.name}: ${
          err instanceof ApiError ? describeUomError(err) : 'something went wrong.'
        }`,
      );
    } finally {
      setTogglingId(undefined);
    }
  }

  const openCreate = () => setDialog({ mode: 'create' });
  const searching = search.trim() !== '';
  const unitsText = (count: number) => `${count} ${count === 1 ? 'unit' : 'units'}`;
  const countText = searching ? `${filteredUoms.length} of ${unitsText(listedUoms.length)}` : unitsText(listedUoms.length);
  const inactiveCount = uoms.length - uoms.filter(uom => uom.active).length;
  // Footer (Figma: "12 units · all active") — counts every unit loaded, whatever the filters.
  const footerText = `${unitsText(uoms.length)} · ${
    inactiveCount === 0 ? 'all active' : `${inactiveCount} inactive${showInactive ? '' : ' hidden'}`
  }`;

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Units of measure"
        description="Units used for item base units, pack sizes and stock quantities. Names are unique."
        actions={
          canManage ? (
            <Button variant="primary" onClick={openCreate}>
              New unit
            </Button>
          ) : undefined
        }
      />

      <div className="rounded-card border border-line bg-canvas shadow-card">
        {tabs}
        <DataTableToolbar
          start={
            <>
              <SearchField
                ref={searchRef}
                shortcutHint="/"
                label="Search units by name"
                placeholder="Search units"
                value={search}
                onChange={event => setSearch(event.target.value)}
                onClear={() => setSearch('')}
                className="w-full max-w-[280px] [&_input]:h-9"
              />
              <Checkbox label="Show inactive" checked={showInactive} onChange={setShowInactive} />
            </>
          }
          end={
            <>
              {status === 'live' ? <ResultCount>{countText}</ResultCount> : null}
              <ColumnsMenu settings={settings} />
              <DensityToggle settings={settings} />
            </>
          }
        />

        {toggleError ? (
          <p role="alert" className="mx-4 mb-3 rounded-control bg-danger-50 px-3.5 py-2.5 text-[13px] font-medium text-danger-700">
            {toggleError}
          </p>
        ) : null}

        {status === 'loading' ? <LoadingState label="Loading units…" /> : null}

        {status === 'error' ? <ErrorState message={error} onRetry={() => setReloadToken(token => token + 1)} /> : null}

        {status === 'live' ? (
          filteredUoms.length === 0 ? (
            <EmptyState
              title={uoms.length === 0 ? 'No UOMs yet' : searching ? 'No units match your search' : 'No active units'}
              message={
                uoms.length === 0
                  ? 'Add the units you use for items, for example KG, LITER or PACKET.'
                  : searching
                    ? 'Check the spelling or clear the search.'
                    : 'Tick “Show inactive” to see the inactive units.'
              }
              action={
                uoms.length === 0 && canManage ? (
                  <Button variant="primary" size="sm" onClick={openCreate}>
                    New unit
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <UomTable
              uoms={filteredUoms}
              settings={settings}
              onEdit={canManage ? uom => setDialog({ mode: 'edit', uom }) : undefined}
              onToggleActive={canManage ? uom => void handleToggleActive(uom) : undefined}
              togglingId={togglingId}
            />
          )
        ) : null}

        {status === 'live' && uoms.length > 0 ? (
          <p className="border-t border-line px-4 py-3 text-xs text-ink-muted">{footerText}</p>
        ) : null}
      </div>

      {dialog ? (
        <UomFormDialog
          open
          mode={dialog.mode}
          initialValues={dialog.uom}
          submitting={submitting}
          serverError={serverError}
          serverFieldErrors={fieldErrors}
          onSubmit={values => void handleSubmit(values)}
          onClose={closeDialog}
        />
      ) : null}
    </div>
  );
}
