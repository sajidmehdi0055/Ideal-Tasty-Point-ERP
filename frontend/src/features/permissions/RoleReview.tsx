import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, ErrorState, LoadingState } from '../../design-system/components';
import { ROLE_LABELS, type PermissionCode } from '../../lib/auth-types';
import { plural } from '../../lib/format';
import { previewRole } from './api';
import { describePermissionError } from './messages';
import { BACK_LINK_CLASS, RoleSaveError } from './parts';
import { missingRequirements } from './requires';
import type { CustomRoleBase, PermissionInfo, RolePreview, RolePreviewPerson } from './types';

export interface RoleChange {
  /** Null for a role that does not exist yet: nobody has it, so there is nothing to ask the server. */
  key: string | null;
  name: string;
  /** Only for a new role. */
  base: CustomRoleBase | null;
  /** "Role name" / "Description" lines that change, as shown. */
  details: { label: string; from: string; to: string }[];
  before: ReadonlySet<PermissionCode>;
  after: ReadonlySet<PermissionCode>;
  /** The state the editor was opened on. */
  revision: string | null;
}

type Preview = { status: 'none' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; value: RolePreview };

/** Mahir 7.1 review step: what will change and for whom, before anything is saved (approved design "Review before saving"). */
export function RoleReview({
  change,
  catalog,
  saving,
  error,
  conflict,
  onConflict,
  onReload,
  onBack,
  onSave,
}: {
  change: RoleChange;
  catalog: readonly PermissionInfo[];
  saving: boolean;
  error: string | undefined;
  conflict: boolean;
  /** The preview came from a newer role than the one being edited. */
  onConflict: () => void;
  onReload: () => void;
  onBack: () => void;
  onSave: () => void;
}) {
  const { key, before, after, revision } = change;
  const added = catalog.filter(item => after.has(item.code) && !before.has(item.code));
  const removed = catalog.filter(item => before.has(item.code) && !after.has(item.code));
  const needsPreview = key !== null && added.length + removed.length > 0;
  const [preview, setPreview] = useState<Preview>({ status: needsPreview ? 'loading' : 'none' });
  const [reloadToken, setReloadToken] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The step replaces the editor on the same page: start at its top, also for the keyboard and screen readers.
  useEffect(() => {
    headingRef.current?.focus();
    window.scrollTo?.(0, 0);
  }, []);

  // The review is mounted anew for each visit, so the change it asks about never changes meanwhile.
  useEffect(() => {
    if (!needsPreview || key === null) return;
    let ignore = false;
    async function load(roleKey: string) {
      setPreview({ status: 'loading' });
      try {
        const value = await previewRole(roleKey, catalog.filter(item => after.has(item.code)).map(item => item.code));
        if (ignore) return;
        setPreview({ status: 'live', value });
        if (value.revision !== revision) onConflict();
      } catch (failure) {
        if (!ignore) setPreview({ status: 'error', message: describePermissionError(failure, catalog) });
      }
    }
    void load(key);
    return () => {
      ignore = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reloadToken]);

  const labelOf = (code: PermissionCode) => catalog.find(item => item.code === code)?.label ?? code;
  const quoted = (codes: readonly PermissionCode[]) => codes.map(code => `“${labelOf(code)}”`).join(', ');
  const ready = preview.status === 'none' || preview.status === 'live';

  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5">
      <div className="flex flex-col gap-1">
        <button type="button" onClick={onBack} disabled={saving} className={BACK_LINK_CLASS}>
          ← Back to the role
        </button>
        <h2 ref={headingRef} tabIndex={-1} className="text-lg leading-[normal] font-bold break-words text-ink outline-none">
          Check the changes: {change.name}
        </h2>
        <p className="text-[13.5px] text-ink-secondary">
          {key === null
            ? `Nothing is saved yet. A new role based on ${change.base ? ROLE_LABELS[change.base] : ''}, with ${plural(after.size, 'permission', 'permissions')}.`
            : `Nothing is saved yet. ${plural(before.size, 'permission', 'permissions')} now, ${after.size} after saving.`}
        </p>
      </div>

      {error ? <RoleSaveError message={error} onReload={conflict ? onReload : undefined} /> : null}

      {change.details.length > 0 ? (
        <ReviewSection title="Name and description">
          {change.details.map(detail => (
            <li key={detail.label} className="break-words">
              {detail.label}: <span className="text-ink-muted">{detail.from || 'empty'}</span> → {detail.to || 'empty'}
            </li>
          ))}
        </ReviewSection>
      ) : null}

      {added.length > 0 ? (
        <ReviewSection title={`Will be allowed (${added.length})`} titleClass="text-success-700">
          {added.map(item => (
            <li key={item.code}>{item.label}</li>
          ))}
        </ReviewSection>
      ) : null}

      {removed.length > 0 ? (
        <ReviewSection title={`Will be taken away (${removed.length})`} titleClass="text-danger-700">
          {removed.map(item => {
            const missing = missingRequirements(item.code, after, catalog);
            return (
              <li key={item.code}>
                {item.label}
                {missing.length > 0 ? <span className="text-ink-muted"> (goes too, because it needs {quoted(missing)})</span> : null}
              </li>
            );
          })}
        </ReviewSection>
      ) : null}

      {preview.status === 'loading' ? (
        <section aria-label="Who is affected" className="rounded-card border border-line bg-canvas shadow-card">
          <LoadingState label="Checking who is affected…" rows={2} />
        </section>
      ) : null}
      {preview.status === 'error' ? (
        <section aria-label="Who is affected" className="rounded-card border border-line bg-canvas shadow-card">
          <ErrorState title="Couldn't check who is affected" message={preview.message} onRetry={() => setReloadToken(token => token + 1)} />
        </section>
      ) : null}
      {preview.status === 'live' ? (
        <ReviewSection title={`Who is affected (${preview.value.staff.length} staff)`}>
          {preview.value.staff.length === 0 ? <li className="text-ink-muted">Nobody has this role now.</li> : null}
          {preview.value.staff.map(person => {
            const notes = personNotes(person, preview.value, quoted);
            return (
              <li key={person.id}>
                {person.display_name}
                {person.active ? null : <Badge className="ml-2">Inactive</Badge>}
                {notes.length > 0 ? <span className="text-ink-muted"> ({notes.join('; ')})</span> : null}
              </li>
            );
          })}
        </ReviewSection>
      ) : null}

      <p className="rounded-control bg-warning-50 px-4 py-3 text-[13.5px] text-warning-700">
        {key === null
          ? 'Nobody has this role until you give it to them under Users. It is written to the history with your name.'
          : 'The change works from each person’s next action. Nobody is signed out. It is written to the history with your name.'}
      </p>

      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onBack} disabled={saving}>
          Back
        </Button>
        <Button onClick={onSave} loading={saving} disabled={!ready || conflict}>
          {key === null ? 'Save role' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}

/** Where a person's own Allow / Block makes the result differ from the role's change. */
function personNotes(person: RolePreviewPerson, preview: RolePreview, quoted: (codes: readonly PermissionCode[]) => string): string[] {
  const notes: string[] = [];
  const same = [
    ...preview.added.filter(code => !person.gains.includes(code)),
    ...preview.removed.filter(code => !person.loses.includes(code) && !person.keeps_by_allow.includes(code)),
  ];
  const alsoLoses = person.loses.filter(code => !preview.removed.includes(code));
  const alsoGains = person.gains.filter(code => !preview.added.includes(code));
  if (person.keeps_by_allow.length > 0) {
    notes.push(`has a personal “Allow” for ${quoted(person.keeps_by_allow)}, so keeps ${person.keeps_by_allow.length === 1 ? 'it' : 'them'}`);
  }
  if (alsoLoses.length > 0) notes.push(`also loses ${quoted(alsoLoses)}: a personal “Allow” that needs what is taken away`);
  if (alsoGains.length > 0) notes.push(`also gets ${quoted(alsoGains)}: a personal “Allow” that starts to work`);
  if (same.length > 0) notes.push(`no change for ${quoted(same)}, because of personal “Allow” or “Block” settings`);
  return notes;
}

function ReviewSection({ title, titleClass = 'text-ink', children }: { title: string; titleClass?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
      <h3 className={`mb-1.5 text-[15px] font-bold ${titleClass}`}>{title}</h3>
      <ul className="divide-y divide-line text-[13.5px] text-ink [&>li]:py-2.5">{children}</ul>
    </section>
  );
}
