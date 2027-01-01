import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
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
import { upsertRow } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';

/**
 * The reason list pattern of Mahir 4.6 (adjustment reasons) and 4.7 (count
 * difference reasons): per branch, Kam / Zyada / Dono, rename / direction /
 * note rule only before the first use, close / open, never deleted. One
 * screen and one hook, two lists.
 */
export type ReasonDirectionCode = 'DOWN' | 'UP' | 'BOTH';
export interface SettingsReason {
  id: string;
  name: string;
  direction: ReasonDirectionCode;
  note_required: boolean;
  active: boolean;
  used_count: number;
  /** False for a reason that can never be closed ("Doosri wajah"). */
  can_close?: boolean;
  /** The server's word on renaming (Mahir 4.7: false also for a reason chosen only as a draft); absent = before its first use. */
  can_rename?: boolean;
}
export const REASON_DIRECTION_TEXT: Record<ReasonDirectionCode, string> = { DOWN: 'Kam', UP: 'Zyada', BOTH: 'Dono' };
const DIRECTION_CODES: readonly ReasonDirectionCode[] = ['DOWN', 'UP', 'BOTH'];

export type ReasonListLoad<R> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; reasons: R[] };

/** Reads a reason list (`includeClosed` for filters and the settings page); `patch` applies a server answer. */
export function useReasonList<R extends { id: string }>(load: (includeClosed: boolean) => Promise<R[]>, describe: (error: unknown) => string, includeClosed = false) {
  const [state, setState] = useState<ReasonListLoad<R>>({ status: 'loading' });
  const [token, setToken] = useState(0);
  useEffect(() => {
    let ignore = false;
    load(includeClosed).then(
      reasons => {
        if (!ignore) setState({ status: 'live', reasons });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describe(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [load, describe, includeClosed, token]);
  const retry = useCallback(() => setToken(value => value + 1), []);
  const patch = useCallback((update: (reasons: R[]) => R[]) => {
    setState(current => (current.status === 'live' ? { status: 'live', reasons: update(current.reasons) } : current));
  }, []);
  return { state, retry, patch };
}

export interface ReasonSettingsProps<R extends SettingsReason> {
  title: string;
  description: string;
  footer: ReactNode;
  back: { to: string; label: string };
  load: (includeClosed: boolean) => Promise<R[]>;
  create: (body: { name: string; direction: ReasonDirectionCode; note_required: boolean }) => Promise<R>;
  update: (id: string, patch: { name?: string; direction?: ReasonDirectionCode; note_required?: boolean; active?: boolean }) => Promise<R>;
  describe: (error: unknown) => string;
  /** Error codes shown under the name field (name taken, reserved text). */
  nameErrorCodes: readonly string[];
  /** Toast detail after closing / opening. */
  closedDetail: string;
  openedDetail: string;
}

/** Settings page of a reason list: the table, "Nayi wajah", "Badlein" (before first use), "Band karein" / "Chalu karein". */
export function ReasonSettings<R extends SettingsReason>(props: ReasonSettingsProps<R>) {
  const toast = useToast();
  const { state, retry, patch } = useReasonList<R>(props.load, props.describe, true);
  const [editing, setEditing] = useState<R | 'new' | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  // Below Tailwind's `sm`: the row's buttons go under the reason's name.
  const phone = useMediaQuery('(max-width: 639px)');

  const saved = (reason: R) => patch(rows => (rows.some(row => row.id === reason.id) ? upsertRow(rows, reason) : [...rows, reason]));

  async function toggle(reason: R) {
    setToggling(reason.id);
    try {
      saved(await props.update(reason.id, { active: !reason.active }));
      toast.success({ title: reason.active ? `"${reason.name}" band ho gayi` : `"${reason.name}" chalu ho gayi`, detail: reason.active ? props.closedDetail : props.openedDetail });
    } catch (error) {
      toast.error({ title: `"${reason.name}" nahi badli`, detail: props.describe(error) });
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
            {phone ? null : (
              <TableHeaderCell>
                <span className="sr-only">Actions</span>
              </TableHeaderCell>
            )}
          </tr>
        </TableHead>
        <TableBody>
          {state.reasons.map(reason => {
            const actions = (
              <span className={`flex gap-1.5 whitespace-nowrap ${phone ? 'mt-1.5 font-normal' : 'justify-end'}`} data-testid={`reason-actions-${reason.id}`}>
                {(reason.can_rename ?? reason.used_count === 0) ? (
                  <Button size="xs" variant="secondary" onClick={() => setEditing(reason)} aria-label={`Badlein ${reason.name}`}>
                    Badlein
                  </Button>
                ) : reason.used_count === 0 ? (
                  <span className="self-center text-[12px] text-ink-muted" title="Yeh wajah ek jama ginti par chuni hui hai; naam, taraf aur note ka qaida ab nahi badal sakta.">
                    Ginti par chuni hui
                  </span>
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
            );
            return (
              <TableRow key={reason.id}>
                <TableCell className="min-w-[160px] font-semibold" data-testid={`reason-${reason.id}`}>
                  {reason.name}
                  {reason.note_required ? <span className="font-normal text-ink-muted"> (note lazmi)</span> : null}
                  {/* On a phone the buttons stand under the reason: in their own column they were out of view until the table was scrolled sideways. */}
                  {phone ? actions : null}
                </TableCell>
                <TableCell>{REASON_DIRECTION_TEXT[reason.direction]}</TableCell>
                <TableCell>
                  <Badge tone={reason.active ? 'success' : 'neutral'}>{reason.active ? 'Haan' : 'Nahi'}</Badge>
                </TableCell>
                <TableCell className="text-right tabular-nums">{reason.used_count}</TableCell>
                {phone ? null : <TableCell>{actions}</TableCell>}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title={props.title}
        description={props.description}
        actions={
          <>
            <Link to={props.back.to} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
              {props.back.label}
            </Link>
            <Button size="sm" onClick={() => setEditing('new')} disabled={state.status !== 'live'}>
              Nayi wajah
            </Button>
          </>
        }
      />
      {body}
      {editing ? (
        <ReasonForm<R>
          key={editing === 'new' ? 'new' : editing.id}
          reason={editing === 'new' ? null : editing}
          settings={props}
          onSaved={reason => {
            saved(reason);
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <p className="text-[13.5px] leading-5 text-ink-secondary">{props.footer}</p>
    </div>
  );
}

function ReasonForm<R extends SettingsReason>({
  reason,
  settings,
  onSaved,
  onClose,
}: {
  reason: R | null;
  settings: ReasonSettingsProps<R>;
  onSaved: (reason: R) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(reason?.name ?? '');
  const [direction, setDirection] = useState<ReasonDirectionCode>(reason?.direction ?? 'DOWN');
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
      const saved = reason ? await settings.update(reason.id, body) : await settings.create(body);
      toast.success({ title: reason ? `"${saved.name}" badal gayi` : `"${saved.name}" jud gayi` });
      onSaved(saved);
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && settings.nameErrorCodes.includes(error.code)) setNameError(settings.describe(error));
      else if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.issues?.[0]?.path[0] === 'name') setNameError(error.issues[0].message);
      else setFormError(settings.describe(error));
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
          options={DIRECTION_CODES.map(entry => ({ value: entry, label: REASON_DIRECTION_TEXT[entry] }))}
          onChange={event => setDirection(event.target.value as ReasonDirectionCode)}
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
