import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal } from '../../design-system/components';
import { CheckIcon, CircleAlertIcon, MinusIcon } from '../../design-system/icons';
import { ROLE_LABELS, type PermissionCode } from '../../lib/auth-types';
import { getPermissionMatrix, getUserPermissions, putUserPermissions } from '../permissions/api';
import { describePermissionError } from '../permissions/messages';
import { closeUnderRequirements, missingRequirements } from '../permissions/requires';
import {
  groupCatalog,
  OWNER_MANAGER_ONLY_HINT,
  ownerManagerOnlyBlocks,
  STATION_KDS_ONLY_HINT,
  stationMayHold,
  type OverrideEffect,
  type PermissionInfo,
  type PermissionOverride,
  type UserPermissions,
} from '../permissions/types';
import type { UserSummary } from './types';

type Choice = 'DEFAULT' | OverrideEffect;

const CHOICES: { value: Choice; label: string }[] = [
  { value: 'DEFAULT', label: 'Role default' },
  { value: 'GRANT', label: 'Allow' },
  { value: 'DENY', label: 'Block' },
];

function YesNo({ yes, yesText, noText }: { yes: boolean; yesText: string; noText: string }) {
  return yes ? (
    <span className="inline-flex items-center gap-1 text-success-700">
      <CheckIcon className="h-4 w-4" />
      <span className="sr-only">{yesText}</span>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-ink-muted">
      <MinusIcon className="h-4 w-4" />
      <span className="sr-only">{noText}</span>
    </span>
  );
}

function ChoiceGroup({
  name,
  label,
  value,
  disabled,
  onChange,
}: {
  name: string;
  label: string;
  value: Choice;
  disabled: boolean;
  onChange: (value: Choice) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-control border border-line-strong p-0.5">
      {CHOICES.map(choice => (
        <label key={choice.value} className="relative">
          <input
            type="radio"
            name={name}
            value={choice.value}
            checked={value === choice.value}
            disabled={disabled}
            onChange={() => onChange(choice.value)}
            className="peer sr-only"
          />
          <span
            className={`block cursor-pointer whitespace-nowrap rounded-[5px] px-2 py-1 text-[12px] font-medium text-ink-secondary transition-colors hover:text-ink peer-checked:font-semibold peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-focus peer-disabled:cursor-not-allowed ${
              choice.value === 'GRANT'
                ? 'peer-checked:bg-success-50 peer-checked:text-success-700'
                : choice.value === 'DENY'
                  ? 'peer-checked:bg-danger-50 peer-checked:text-danger-700'
                  : 'peer-checked:bg-canvas-hover peer-checked:text-ink'
            }`}
          >
            {choice.label}
          </span>
        </label>
      ))}
    </div>
  );
}

function choicesFrom(overrides: readonly PermissionOverride[]): Map<PermissionCode, OverrideEffect> {
  return new Map(overrides.map(override => [override.code, override.effect]));
}

/**
 * Users → Permissions (Identity 1B): per-user Allow / Block on top of the role,
 * for every grantable permission. Effective = (role ∪ Allow) − Block (ADR-0015).
 */
export function UserPermissionsDialog({
  user,
  onSaved,
  onClose,
}: {
  user: UserSummary;
  onSaved: (result: UserPermissions) => void;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<'loading' | 'live' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [catalog, setCatalog] = useState<PermissionInfo[]>([]);
  const [current, setCurrent] = useState<UserPermissions | null>(null);
  const [choices, setChoices] = useState<Map<PermissionCode, OverrideEffect>>(new Map());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus('loading');
      try {
        const [matrix, permissions] = await Promise.all([getPermissionMatrix(), getUserPermissions(user.id)]);
        if (ignore) return;
        setCatalog(matrix.catalog);
        setCurrent(permissions);
        setChoices(choicesFrom(permissions.overrides));
        setStatus('live');
      } catch (error) {
        if (ignore) return;
        setLoadError(describePermissionError(error));
        setStatus('error');
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [user.id, reloadToken]);

  // POS-2 4.3: a Department screen (STATION) can only ever hold kds.* codes, so only those rows are offered.
  const station = user.role === 'STATION';
  const grantable = useMemo(
    () => catalog.filter(item => !item.owner_only && (!station || stationMayHold(item.code))),
    [catalog, station],
  );
  const groups = useMemo(() => groupCatalog(grantable), [grantable]);
  const roleDefaults = useMemo(() => new Set(current?.role_permissions ?? []), [current]);

  /** The complete new override list, in catalog order (owner-only codes are never sent). */
  const nextOverrides: PermissionOverride[] = grantable.flatMap(item => {
    const effect = choices.get(item.code);
    return effect ? [{ code: item.code, effect }] : [];
  });
  const initial = current ? choicesFrom(current.overrides) : new Map<PermissionCode, OverrideEffect>();
  const dirty =
    nextOverrides.length !== [...initial].filter(([code]) => grantable.some(item => item.code === code)).length ||
    nextOverrides.some(override => initial.get(override.code) !== override.effect);

  function setChoice(code: PermissionCode, choice: Choice) {
    setChoices(currentChoices => {
      const next = new Map(currentChoices);
      if (choice === 'DEFAULT') next.delete(code);
      else next.set(code, choice);
      return next;
    });
  }

  async function save() {
    if (!dirty) {
      onClose();
      return;
    }
    setSaving(true);
    setSaveError(undefined);
    try {
      const result = await putUserPermissions(user.id, nextOverrides);
      onSaved(result);
    } catch (error) {
      setSaveError(describePermissionError(error, catalog));
      setSaving(false);
    }
  }

  // Effective = (role ∪ Allow) − Block, then drop codes whose requirements are missing (ADR-0015 closure rule).
  const beforeClosure = new Set(roleDefaults);
  for (const override of nextOverrides) {
    if (override.effect === 'GRANT') beforeClosure.add(override.code);
    else beforeClosure.delete(override.code);
  }
  const effectiveSet = closeUnderRequirements(beforeClosure, catalog);
  const labelOf = (code: PermissionCode) => catalog.find(item => item.code === code)?.label ?? code;

  const allowed = nextOverrides.filter(override => override.effect === 'GRANT').length;
  const blocked = nextOverrides.length - allowed;
  const roleLabel = ROLE_LABELS[user.role];

  let body;
  if (status === 'loading') body = <LoadingState label="Loading permissions…" rows={6} />;
  else if (status === 'error') {
    body = <ErrorState title="Couldn't load permissions" message={loadError} onRetry={() => setReloadToken(t => t + 1)} />;
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <p className="text-[13.5px] text-ink-secondary">
          <span className="font-semibold text-ink">{user.display_name}</span> is a {roleLabel}. “Role default” follows
          Roles &amp; permissions; Allow or Block applies to this person only.
        </p>
        {station ? (
          <p className="rounded-control bg-info-50 px-3 py-2 text-[12.5px] text-info-700" data-testid="station-kds-only">
            {STATION_KDS_ONLY_HINT}.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge tone="success">{allowed} allowed</Badge>
          <Badge tone="danger">{blocked} blocked</Badge>
          <span className="text-ink-muted">on top of the {roleLabel} role</span>
        </div>
        {saveError ? (
          <p
            role="alert"
            className="flex items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="h-4 w-4 shrink-0" />
            {saveError}
          </p>
        ) : null}
        <table className="w-full border-collapse text-[13px]" aria-label={`Permissions of ${user.display_name}`}>
          <thead>
            <tr className="border-b border-line text-left text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              <th className="py-2 pr-2 font-semibold">Permission</th>
              <th className="w-[52px] px-1 py-2 text-center font-semibold">Role</th>
              <th className="px-1 py-2 font-semibold">This user</th>
              <th className="w-[52px] py-2 pl-1 text-center font-semibold">Result</th>
            </tr>
          </thead>
          {groups.map(({ group, items }) => (
            <tbody key={group}>
              <tr className="bg-canvas-sunken">
                <th colSpan={4} scope="rowgroup" className="px-2 py-1.5 text-left text-xs font-semibold text-ink-secondary">
                  {group}
                </th>
              </tr>
              {items.map(item => {
                const choice: Choice = choices.get(item.code) ?? 'DEFAULT';
                const byRole = roleDefaults.has(item.code);
                const effective = effectiveSet.has(item.code);
                // Allowed by role or choice, but switched off because something it needs is not allowed.
                const missing = beforeClosure.has(item.code) && !effective ? missingRequirements(item.code, effectiveSet, catalog) : [];
                // Mahir 4.3 O-14: fixed for every role but Manager (the server refuses an Allow with MANAGER_ONLY_PERMISSION).
                const fixed = ownerManagerOnlyBlocks(user.role, item.code);
                return (
                  <tr key={item.code} className="border-b border-line last:border-b-0" data-testid={`user-permission-${item.code}`}>
                    <td className="py-1.5 pr-2 text-ink">
                      {item.label}
                      {missing.length > 0 ? (
                        <span className="block text-[11px] text-warning-700" data-testid="needs-hint">
                          needs {missing.map(labelOf).join(', ')}
                        </span>
                      ) : null}
                      {fixed ? (
                        <span className="block text-[11px] text-ink-muted" data-testid="owner-manager-only-hint">
                          {OWNER_MANAGER_ONLY_HINT}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-1 py-1.5 text-center" data-testid="role-default">
                      <YesNo yes={byRole} yesText="Role default: allowed" noText="Role default: not allowed" />
                    </td>
                    <td className="px-1 py-1.5">
                      <ChoiceGroup
                        name={`perm-${item.code}`}
                        label={item.label}
                        value={choice}
                        disabled={saving || fixed}
                        onChange={value => setChoice(item.code, value)}
                      />
                    </td>
                    <td className="py-1.5 pl-1 text-center" data-testid="effective">
                      <YesNo yes={effective} yesText="Result: allowed" noText="Result: not allowed" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={`Permissions for ${user.display_name}`}
      onClose={onClose}
      dismissible={!saving}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={status !== 'live'}>
            Save
          </Button>
        </>
      )}
    >
      {body}
    </Modal>
  );
}
