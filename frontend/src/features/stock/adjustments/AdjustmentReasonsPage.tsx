import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  getButtonClassName,
  Input,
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
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { upsertRow } from '../../../lib/paging';
import { createAdjustmentReason, updateAdjustmentReason } from './api';
import { ADJUSTMENTS_PATH, describeAdjustmentError, REASON_DIRECTION_LABELS, REASON_DIRECTIONS } from './messages';
import { useAdjustmentReasons } from './parts';
import type { AdjustmentReason, ReasonDirection } from './types';

/**
 * Settings "Adjustment ki wajahein" (contract 1.1, 5 `/reasons`; design
 * Reasons.dc.html; PKQ-191): Owner only (`stock.adjust.reason.manage`). Add a
 * reason; change its name, direction or note rule only before its first use
 * ("Kitni dafa" 0; the server refuses otherwise); close / open. A reason is
 * never deleted, and a closed one stays on old entries.
 */
export function AdjustmentReasonsPage() {
  const can = useCan();
  if (!can('stock.adjust.reason.manage')) {
    return <NoAccessState title="You don't have access to Adjustment ki wajahein" who="the Owner" message="Sirf Owner wajahein jod, badal ya band kar sakta hai." />;
  }
  return <ReasonsScreen />;
}

function ReasonsScreen() {
  const toast = useToast();
  const { state, retry, patch } = useAdjustmentReasons(true);
  /** The form on screen: a new reason, or one being changed. */
  const [editing, setEditing] = useState<AdjustmentReason | 'new' | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  const saved = (reason: AdjustmentReason) => patch(rows => (rows.some(row => row.id === reason.id) ? upsertRow(rows, reason) : [...rows, reason]));

  async function toggle(reason: AdjustmentReason) {
    setToggling(reason.id);
    try {
      saved(await updateAdjustmentReason(reason.id, { active: !reason.active }));
      toast.success({ title: reason.active ? `"${reason.name}" band ho gayi` : `"${reason.name}" chalu ho gayi`, detail: reason.active ? 'Naye adjustment mein nahi aayegi; purani entries par waisi hi rehti hai.' : 'Ab naye adjustment mein aayegi.' });
    } catch (error) {
      toast.error({ title: `"${reason.name}" nahi badli`, detail: describeAdjustmentError(error) });
    } finally {
      setToggling(null);
    }
  }

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading reasons…" rows={6} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the reasons" message={state.message} onRetry={retry} />;
  else if (state.reasons.length === 0) body = <EmptyState title="Abhi koi wajah nahi" message="Nayi wajah jodein." />;
  else
    body = (
      <Table>
        <TableHead>
          <tr>
            <TableHeaderCell>Wajah</TableHeaderCell>
            <TableHeaderCell>Taraf</TableHeaderCell>
            <TableHeaderCell>Chalu</TableHeaderCell>
            <TableHeaderCell className="text-right">Kitni dafa</TableHeaderCell>
            <TableHeaderCell>
              <span className="sr-only">Actions</span>
            </TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {state.reasons.map(reason => (
            <TableRow key={reason.id}>
              <TableCell className="font-semibold" data-testid={`reason-${reason.id}`}>
                {reason.name}
                {reason.note_required ? <span className="font-normal text-ink-muted"> (note lazmi)</span> : null}
              </TableCell>
              <TableCell>{REASON_DIRECTION_LABELS[reason.direction]}</TableCell>
              <TableCell>
                <Badge tone={reason.active ? 'success' : 'neutral'}>{reason.active ? 'Haan' : 'Nahi'}</Badge>
              </TableCell>
              <TableCell className="text-right tabular-nums">{reason.used_count}</TableCell>
              <TableCell>
                <span className="flex flex-wrap justify-end gap-1.5">
                  {reason.used_count === 0 ? (
                    <Button size="xs" variant="secondary" onClick={() => setEditing(reason)} aria-label={`Badlein ${reason.name}`}>
                      Badlein
                    </Button>
                  ) : null}
                  {reason.active && reason.can_close === false ? null : (
                    <Button
                      size="xs"
                      variant={reason.active ? 'danger-text' : 'secondary'}
                      loading={toggling === reason.id}
                      onClick={() => void toggle(reason)}
                      aria-label={`${reason.active ? 'Band karein' : 'Chalu karein'} ${reason.name}`}
                    >
                      {reason.active ? 'Band karein' : 'Chalu karein'}
                    </Button>
                  )}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Adjustment ki wajahein"
        description="Shuru ki 13 wajahein. Sirf Owner nayi wajah jod sakta hai ya band kar sakta hai. Purani entry ki wajah kabhi nahi badalti."
        actions={
          <>
            <Link to={ADJUSTMENTS_PATH} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
              Stock Adjustments
            </Link>
            <Button size="sm" onClick={() => setEditing('new')} disabled={state.status !== 'live'}>
              Nayi wajah
            </Button>
          </>
        }
      />
      {body}
      {editing ? (
        <ReasonForm
          key={editing === 'new' ? 'new' : editing.id}
          reason={editing === 'new' ? null : editing}
          onSaved={reason => {
            saved(reason);
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <p className="text-[13.5px] leading-5 text-ink-secondary">
        Band ki hui wajah naye adjustment mein nahi aati, magar purani entries par waisi hi likhi rehti hai. Naam sirf pehli dafa istemal se pehle badal sakta hai.
      </p>
    </div>
  );
}

function ReasonForm({ reason, onSaved, onClose }: { reason: AdjustmentReason | null; onSaved: (reason: AdjustmentReason) => void; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(reason?.name ?? '');
  const [direction, setDirection] = useState<ReasonDirection>(reason?.direction ?? 'DOWN');
  const [noteRequired, setNoteRequired] = useState(reason?.note_required ?? false);
  const [nameError, setNameError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const title = reason ? 'Wajah badlein' : 'Nayi wajah';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError('Naam likhein.');
      return;
    }
    setNameError(undefined);
    setBusy(true);
    try {
      const body = { name: trimmed, direction, note_required: noteRequired };
      const saved = reason ? await updateAdjustmentReason(reason.id, body) : await createAdjustmentReason(body);
      toast.success({ title: reason ? `"${saved.name}" badal gayi` : `"${saved.name}" jud gayi` });
      onSaved(saved);
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && (error.code === 'ADJUSTMENT_REASON_NAME_TAKEN' || error.code === 'RESERVED_REASON')) setNameError(describeAdjustmentError(error));
      else if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.issues?.[0]?.path[0] === 'name') setNameError(error.issues[0].message);
      else setFormError(describeAdjustmentError(error));
    }
  }

  return (
    <form noValidate onSubmit={event => void submit(event)} aria-label={title} className="flex flex-col gap-3.5 rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
      <h3 className="text-[15px] font-extrabold text-ink">{title}</h3>
      <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
        <Input label="Naam" value={name} placeholder="Maslan: Event mein diya" dir="auto" autoFocus onChange={event => setName(event.target.value)} disabled={busy} error={nameError} />
        <Select
          label="Taraf"
          value={direction}
          options={REASON_DIRECTIONS.map(entry => ({ value: entry, label: REASON_DIRECTION_LABELS[entry] }))}
          onChange={event => setDirection(event.target.value as ReasonDirection)}
          disabled={busy}
        />
        <div className="flex min-h-10 items-center sm:mt-[22px]">
          <Checkbox label="Note lazmi" checked={noteRequired} onChange={setNoteRequired} />
        </div>
      </div>
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
          <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {formError}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Wapas
        </Button>
        <Button type="submit" loading={busy}>
          Save karein
        </Button>
      </div>
    </form>
  );
}
