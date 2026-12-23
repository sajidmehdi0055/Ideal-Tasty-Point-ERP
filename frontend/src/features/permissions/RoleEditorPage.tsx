import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  NoAccessState,
  PageIntro,
  Select,
  useToast,
} from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { ROLE_LABELS, type PermissionCode } from '../../lib/auth-types';
import { LeaveDialog, useLeaveGuard } from '../../lib/leave-guard';
import { createRole, getPermissionMatrix, putCustomRole, putRolePermissions } from './api';
import { describePermissionError, isRoleChanged } from './messages';
import { BackLink, RoleSaveError } from './parts';
import { closeUnderRequirements, RECEIVE_EXCESS, sameSet, withTicks } from './requires';
import { RoleReview, type RoleChange } from './RoleReview';
import {
  blockedFor,
  CUSTOM_ROLE_BASES,
  groupCatalog,
  isCustomRoleBase,
  OWNER_MANAGER_ONLY_HINT,
  ownerManagerOnlyBlocks,
  ROLE_DESCRIPTION_MAX_LENGTH,
  ROLE_NAME_MAX_LENGTH,
  STATION_KDS_ONLY_HINT,
  type CustomRoleBase,
  type EditableRole,
  type PermissionInfo,
  type PermissionMatrix,
  type RoleListEntry,
} from './types';

/** `/admin/permissions/roles/new` (also `?copy=<role>`) and `/admin/permissions/roles/<role>`; a role's key is a code or an id, never "new". */
const NEW = 'new';
const LIST_PATH = '/admin/permissions';

type EditableEntry = Exclude<RoleListEntry, { base_role: 'OWNER' }> & { base_role: EditableRole };
type Source = { mode: 'new' } | { mode: 'copy' | 'edit'; role: EditableEntry };

/** What the address asks for, or null when there is no such role or it cannot be changed (Owner) or copied (Department screen). */
function sourceOf(matrix: PermissionMatrix, roleKey: string, copyKey: string | null): Source | null {
  if (roleKey === NEW && copyKey === null) return { mode: 'new' };
  const key = roleKey === NEW ? copyKey : roleKey;
  const role = matrix.role_list?.find((entry): entry is EditableEntry => entry.key === key && entry.editable && entry.base_role !== 'OWNER');
  if (!role) return null;
  if (roleKey !== NEW) return { mode: 'edit', role };
  return isCustomRoleBase(role.base_role) ? { mode: 'copy', role } : null;
}

/** Mahir 7.1: create, copy and edit a role, then a review step before saving. Needs `users.manage` (Owner only). */
export function RoleEditorPage() {
  const can = useCan();
  const { role = NEW } = useParams<{ role: string }>();
  const [search] = useSearchParams();
  const copy = search.get('copy');
  if (!can('users.manage')) {
    return <NoAccessState title="You don't have access to Roles & permissions" who="an Owner" />;
  }
  return <EditorLoader key={`${role} ${copy ?? ''}`} roleKey={role} copyKey={copy} />;
}

function EditorLoader({ roleKey, copyKey }: { roleKey: string; copyKey: string | null }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; matrix: PermissionMatrix }>({
    status: 'loading',
  });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    async function load() {
      setState({ status: 'loading' });
      try {
        const matrix = await getPermissionMatrix();
        if (!ignore) setState({ status: 'live', matrix });
      } catch (error) {
        if (!ignore) setState({ status: 'error', message: describePermissionError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  const reload = () => setReloadToken(token => token + 1);
  const source = state.status === 'live' ? sourceOf(state.matrix, roleKey, copyKey) : null;
  if (state.status === 'live' && source) return <Editor matrix={state.matrix} source={source} onReload={reload} />;

  return (
    <div className="flex flex-col gap-5">
      <BackLink to={LIST_PATH}>Roles &amp; permissions</BackLink>
      <section aria-label="Role" className="rounded-card border border-line bg-canvas shadow-card">
        {state.status === 'loading' ? <LoadingState label="Loading the role…" rows={8} /> : null}
        {state.status === 'error' ? <ErrorState title="Couldn't load the role" message={state.message} onRetry={reload} /> : null}
        {state.status === 'live' ? (
          <EmptyState title="This role cannot be opened" message="It does not exist, or it cannot be changed. Choose a role from the list of roles." />
        ) : null}
      </section>
    </div>
  );
}

interface Draft {
  name: string;
  description: string;
  base: EditableRole | '';
  codes: ReadonlySet<PermissionCode>;
}

function draftOf(source: Source): Draft {
  if (source.mode === 'new') return { name: '', description: '', base: '', codes: new Set() };
  const { role } = source;
  return {
    name: source.mode === 'copy' ? `Copy of ${role.name}`.slice(0, ROLE_NAME_MAX_LENGTH) : role.name,
    description: role.description ?? '',
    base: role.base_role,
    codes: new Set(role.permissions),
  };
}

type FieldErrors = { name?: string; description?: string; base?: string };

function Editor({ matrix, source, onReload }: { matrix: PermissionMatrix; source: Source; onReload: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { catalog } = matrix;
  const [initial] = useState(() => draftOf(source));
  const [draft, setDraft] = useState(initial);
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  /** Someone else changed the role: only loading it again helps, saving would be refused again. */
  const [conflict, setConflict] = useState(false);

  const custom = source.mode !== 'edit' || source.role.kind === 'CUSTOM';
  const name = draft.name.trim();
  const description = draft.description.trim();
  /** The permissions of a base now: what a new role starts from (contract R-2). */
  const listOf = (base: EditableRole | '') => new Set(matrix.role_list?.find(entry => entry.key === base)?.permissions ?? []);
  /** What "Changed" compares with: the saved role, the copied one, or the base of a new one. */
  const start = source.mode === 'new' ? listOf(draft.base) : initial.codes;
  const dirty =
    draft.name !== initial.name || draft.description !== initial.description || draft.base !== initial.base || !sameSet(draft.codes, initial.codes);
  const guard = useLeaveGuard(dirty);

  function setBase(base: CustomRoleBase) {
    setDraft(current => {
      // A new role whose ticks were not touched starts from the other base; ticks already made are kept, as far as the base may hold them.
      if (source.mode === 'new' && sameSet(current.codes, listOf(current.base))) return { ...current, base, codes: listOf(base) };
      const allowed = catalog.filter(item => current.codes.has(item.code) && !blockedFor(base, item)).map(item => item.code);
      return { ...current, base, codes: closeUnderRequirements(allowed, catalog) };
    });
  }

  function setCodes(codes: readonly PermissionCode[], checked: boolean) {
    setDraft(current => (current.base === '' ? current : { ...current, codes: withTicks(current.base, current.codes, codes, checked, catalog) }));
  }

  function discard() {
    setDraft(initial);
    setFieldErrors({});
    if (!conflict) setSaveError(undefined);
  }

  function review() {
    const errors: FieldErrors = {};
    if (custom) {
      if (!name) errors.name = 'Enter a name for the role.';
      else if (name.length > ROLE_NAME_MAX_LENGTH) errors.name = `Use at most ${ROLE_NAME_MAX_LENGTH} characters.`;
      if (description.length > ROLE_DESCRIPTION_MAX_LENGTH) errors.description = `Use at most ${ROLE_DESCRIPTION_MAX_LENGTH} characters.`;
      if (draft.base === '') errors.base = 'Choose the role it is based on.';
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    if (!conflict) setSaveError(undefined);
    setStep('review');
  }

  function markConflict() {
    setConflict(true);
    setSaveError(describePermissionError(new ApiError(409, 'ROLE_CHANGED', '')));
  }

  async function save() {
    const permissions = catalog.filter(item => draft.codes.has(item.code)).map(item => item.code);
    setSaving(true);
    setSaveError(undefined);
    try {
      if (source.mode !== 'edit') {
        if (!isCustomRoleBase(draft.base)) return;
        await createRole({ name, description: description || null, base_role: draft.base, permissions });
      } else if (source.role.kind === 'CUSTOM') {
        const { key, active, revision } = source.role;
        await putCustomRole(key, { name, description: description || null, active, permissions, revision });
      } else {
        await putRolePermissions(source.role.base_role, permissions, source.role.revision);
      }
      toast.success(
        source.mode === 'edit'
          ? { title: 'Role saved', detail: `${name}. People see the change on their next action.` }
          : { title: 'Role created', detail: `${name}. Give it to people under Users.` },
      );
      guard.allowLeave();
      void navigate(LIST_PATH);
    } catch (error) {
      if (isRoleChanged(error)) {
        markConflict();
        return;
      }
      const errors = fieldErrorsOf(error);
      if (errors) {
        setFieldErrors(errors);
        setStep('edit');
      } else setSaveError(describePermissionError(error, catalog));
    } finally {
      setSaving(false);
    }
  }

  const leaveDialog = <LeaveDialog guard={guard} message="The changes to this role are not saved yet. If you leave now, they are lost." />;

  if (step === 'review') {
    const details = [
      { label: 'Role name', from: initial.name, to: name },
      { label: 'Description', from: initial.description, to: description },
    ].filter(detail => detail.from !== detail.to);
    const change: RoleChange = {
      name,
      details: source.mode === 'edit' ? details : [],
      after: draft.codes,
      ...(source.mode === 'edit'
        ? { key: source.role.key, base: null, before: initial.codes, revision: source.role.revision }
        : { key: null, base: isCustomRoleBase(draft.base) ? draft.base : null, before: new Set<PermissionCode>(), revision: null }),
    };
    return (
      <>
        <RoleReview
          change={change}
          catalog={catalog}
          saving={saving}
          error={saveError}
          conflict={conflict}
          onConflict={markConflict}
          onReload={onReload}
          onBack={() => setStep('edit')}
          onSave={() => void save()}
        />
        {leaveDialog}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <BackLink to={LIST_PATH}>Roles &amp; permissions</BackLink>
        <PageIntro
          title={source.mode === 'new' ? 'New role' : source.mode === 'copy' ? `New role: copy of ${source.role.name}` : `Edit role: ${source.role.name}`}
          actions={
            <>
              <span className="mr-1 text-[13.5px] text-ink-secondary tabular-nums" aria-live="polite">
                {draft.codes.size} of {catalog.length} allowed
              </span>
              <Button variant="secondary" onClick={discard} disabled={!dirty}>
                Discard
              </Button>
              <Button onClick={review} disabled={source.mode === 'edit' && !dirty}>
                Review and save
              </Button>
            </>
          }
        />
      </div>

      {saveError ? <RoleSaveError message={saveError} onReload={conflict ? onReload : undefined} /> : null}

      <section aria-label="About this role" className="rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
        {custom ? (
          <div className="grid gap-4 md:grid-cols-3">
            <Input
              label="Role name"
              value={draft.name}
              onChange={event => setDraft(current => ({ ...current, name: event.target.value }))}
              error={fieldErrors.name}
              autoComplete="off"
            />
            <Input
              label="Description"
              value={draft.description}
              onChange={event => setDraft(current => ({ ...current, description: event.target.value }))}
              error={fieldErrors.description}
              autoComplete="off"
            />
            <Select
              label="Based on"
              placeholder="Choose a role"
              options={CUSTOM_ROLE_BASES.map(base => ({ value: base, label: ROLE_LABELS[base] }))}
              value={draft.base}
              onChange={event => {
                if (isCustomRoleBase(event.target.value)) setBase(event.target.value);
              }}
              error={fieldErrors.base}
              hint={source.mode === 'edit' ? 'Decides the kind of login. Cannot be changed.' : 'Decides the kind of login. Cannot be changed after the first save.'}
              disabled={source.mode === 'edit'}
            />
          </div>
        ) : (
          <p className="text-[13.5px] text-ink-secondary">
            A built-in role keeps its name; only its permissions can change. Custom roles based on it do not change with it.
          </p>
        )}
      </section>

      {draft.base === '' ? (
        <section aria-label="Permissions" className="rounded-card border border-line bg-canvas shadow-card">
          <EmptyState title="Choose what the role is based on" message="The new role starts with the permissions of that role. Then change them here." />
        </section>
      ) : (
        <PermissionPicker base={draft.base} catalog={catalog} ticked={draft.codes} start={start} onChange={setCodes} />
      )}
      {leaveDialog}
    </div>
  );
}

/** A refusal that belongs to one of the fields of the editor. */
function fieldErrorsOf(error: unknown): FieldErrors | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'ROLE_NAME_TAKEN') return { name: describePermissionError(error) };
  if (error.code !== 'VALIDATION_ERROR') return null;
  const issueOf = (field: string) => error.issues?.find(issue => issue.path[0] === field)?.message;
  const errors: FieldErrors = {};
  const [name, description, base] = [issueOf('name'), issueOf('description'), issueOf('base_role')];
  if (name) errors.name = name;
  if (description) errors.description = description;
  if (base) errors.base = base;
  return Object.keys(errors).length > 0 ? errors : null;
}

function PermissionPicker({
  base,
  catalog,
  ticked,
  start,
  onChange,
}: {
  base: EditableRole;
  catalog: readonly PermissionInfo[];
  ticked: ReadonlySet<PermissionCode>;
  start: ReadonlySet<PermissionCode>;
  onChange: (codes: readonly PermissionCode[], checked: boolean) => void;
}) {
  const groups = groupCatalog(catalog);
  const [picked, setPicked] = useState<string>();
  const panelRef = useRef<HTMLElement>(null);
  // A Department screen starts at the one group it may have.
  const current = groups.find(entry => entry.group === picked) ?? groups.find(entry => entry.items.some(item => !blockedFor(base, item))) ?? groups[0];
  if (!current) return null;
  const grantable = current.items.filter(item => !blockedFor(base, item)).map(item => item.code);
  const labelOf = (code: PermissionCode) => catalog.find(item => item.code === code)?.label ?? code;

  function pick(group: string) {
    setPicked(group);
    // Far down a long group: show the next one from its top (below the page header).
    const panel = panelRef.current;
    if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView();
  }

  return (
    <div className="flex flex-col gap-5 md:flex-row md:items-start">
      <nav
        aria-label="Permission groups"
        className="flex max-h-64 shrink-0 flex-col gap-0.5 overflow-y-auto rounded-card border border-line bg-canvas p-2 shadow-card md:sticky md:top-20 md:max-h-[calc(100vh-6rem)] md:w-60 lg:w-72"
      >
        {groups.map(({ group, items }) => {
          const selected = group === current.group;
          return (
            <button
              key={group}
              type="button"
              aria-pressed={selected}
              onClick={() => pick(group)}
              className={`flex min-h-11 shrink-0 items-center justify-between gap-2 rounded-control px-3 text-left text-[13.5px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${
                selected ? 'bg-info-50 text-info-700' : 'text-ink hover:bg-canvas-hover'
              }`}
            >
              <span>{group}</span>
              <span className="text-[12.5px] font-medium whitespace-nowrap tabular-nums">
                {items.filter(item => ticked.has(item.code)).length} / {items.length}
              </span>
            </button>
          );
        })}
      </nav>

      <section ref={panelRef} aria-label="Permissions" className="min-w-0 flex-1 scroll-mt-20 rounded-card border border-line bg-canvas shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <h3 className="text-base font-bold text-ink">{current.group}</h3>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => onChange(grantable, false)} disabled={grantable.length === 0}>
              Allow none
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onChange(grantable, true)} disabled={grantable.length === 0}>
              Allow all
            </Button>
          </div>
        </div>
        {base === 'STATION' ? <p className="border-b border-line bg-info-50 px-5 py-2 text-[12.5px] text-info-700">{STATION_KDS_ONLY_HINT}.</p> : null}
        <ul className="divide-y divide-line">
          {current.items.map(item => {
            const blocked = blockedFor(base, item);
            const on = !blocked && ticked.has(item.code);
            const id = `permission-${item.code}`;
            const notes = [
              item.requires.length > 0 ? `Needs: ${item.requires.map(labelOf).join(', ')}` : '',
              item.code === RECEIVE_EXCESS && base === 'KITCHEN' ? 'Not meant for Kitchen users' : '',
            ].filter(Boolean);
            return (
              <li key={item.code}>
                <label className={`flex min-h-[52px] items-center gap-3.5 px-5 py-1.5 ${blocked ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-canvas-hover'}`}>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={blocked}
                    onChange={event => onChange([item.code], event.target.checked)}
                    aria-labelledby={`${id}-label`}
                    aria-describedby={`${id}-notes ${id}-badges`}
                    className="h-[18px] w-[18px] shrink-0 cursor-pointer rounded accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60"
                  />
                  <span className="min-w-0 flex-1 text-[13.5px]">
                    <span id={`${id}-label`} className="font-medium text-ink">
                      {item.label}
                    </span>
                    <span id={`${id}-notes`}>
                      {notes.map(note => (
                        <span key={note} className="mt-0.5 block text-[12.5px] text-ink-muted">
                          {note}
                        </span>
                      ))}
                    </span>
                  </span>
                  <span id={`${id}-badges`} className="flex shrink-0 flex-wrap justify-end gap-1.5">
                    {item.owner_only ? <Badge tone="warning">Owner only</Badge> : null}
                    {!item.owner_only && ownerManagerOnlyBlocks(base, item.code) ? <Badge tone="warning">{OWNER_MANAGER_ONLY_HINT}</Badge> : null}
                    {on !== (!blocked && start.has(item.code)) ? <Badge tone="info">Changed</Badge> : null}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
