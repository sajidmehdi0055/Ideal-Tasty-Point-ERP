import { useEffect, useState } from 'react';
import { Badge, Button, EmptyState, ErrorState, LoadingState, Modal, NoAccessState, PageIntro, SearchField, useToast } from '../../design-system/components';
import { DataCell, DataRow, DataTable, DataTableToolbar, ResultCount, useTableSettings, type ColumnDef } from '../../design-system/data-table';
import { CircleAlertIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCurrentUser } from '../../lib/auth';
import { can, ROLE_LABELS, roleNameOf, ROLES } from '../../lib/auth-types';
import { formatDate, formatDateTime, formatTime } from '../../lib/format';
import { useMediaQuery } from '../../lib/use-media-query';
import { ToolbarSelect } from '../stock/components/ToolbarSelect';
import { endUserSession, listAllSessions, listUserSessions, revokeUserSessions, type UserSessionRow, type UserSessionView } from './api';
import { deviceNameOf, ExpiredLoginBadge, sessionEndText, SessionKindBadge } from './DevicesDialog';
import { describeUsersError } from './messages';

const COLUMNS: readonly ColumnDef[] = [
  { id: 'person', label: 'Person', required: true, minWidth: 150 },
  { id: 'device', label: 'Device', required: true, minWidth: 190, defaultWidth: 300 },
  { id: 'signed_in', label: 'Signed in', required: true, minWidth: 110, defaultWidth: 130 },
  { id: 'last_used', label: 'Last used', required: true, minWidth: 110, defaultWidth: 130 },
  { id: 'notifications', label: 'Notifications', required: true, minWidth: 125, defaultWidth: 135 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 270, defaultWidth: 280, align: 'right', resizable: false },
];
/** Here the six columns do not fit and Actions would be out of sight, so Notifications moves into the Device cell. */
const NARROW_QUERY = '(max-width: 1099px)';
const NARROW_COLUMNS = COLUMNS.filter(column => column.id !== 'notifications');

type Kind = 'ALL' | 'APPROVAL_PHONE' | 'STATION_SCREEN';
const KIND_OPTIONS: { value: Kind; label: string }[] = [
  { value: 'ALL', label: 'All devices' },
  { value: 'APPROVAL_PHONE', label: 'Approval phones' },
  { value: 'STATION_SCREEN', label: 'Department screens' },
];

const ALL_ROLES = { value: '', label: 'All roles' };
/** A custom role by its id, a built-in one by its code (people of a custom role are not under its base). */
const roleKeyOf = (row: UserSessionRow) => row.user.custom_role?.id ?? row.user.role;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Administration → Devices and logins (`/admin/devices`, Mahir 7.3): every login of every user. Needs `users.manage` (Owner only). */
export function DevicesPage() {
  const user = useCurrentUser();
  if (!can(user, 'users.manage')) {
    return <NoAccessState title="You don't have access to Devices and logins" who="an Owner" />;
  }
  return <DevicesContent ownId={user.id} />;
}

type Asking = { row: UserSessionRow; everywhere: boolean };

function DevicesContent({ ownId }: { ownId: string }) {
  const wide = !useMediaQuery(NARROW_QUERY);
  const settings = useTableSettings('admin-devices', wide ? COLUMNS : NARROW_COLUMNS);
  const [status, setStatus] = useState<'loading' | 'live' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [reading, setReading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);
  const [sessions, setSessions] = useState<UserSessionRow[]>([]);
  const [search, setSearch] = useState('');
  const [role, setRole] = useState(ALL_ROLES);
  const [kind, setKind] = useState<Kind>('ALL');
  const [asking, setAsking] = useState<Asking | null>(null);

  useEffect(() => {
    let ignore = false;
    async function load() {
      setReading(true);
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const list = await listAllSessions();
        if (ignore) return;
        setSessions(list);
        setStatus('live');
      } catch (error) {
        if (ignore) return;
        setLoadError(describeUsersError(error));
        setStatus('error');
      }
      setReading(false);
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  const reload = () => setReloadToken(token => token + 1);

  // The built-in roles, then the custom roles of the people in the list; the chosen one stays when its last login ends.
  const customRoles = new Map(sessions.flatMap(({ user }) => (user.custom_role ? [[user.custom_role.id, user.custom_role.name] as const] : [])));
  const roleOptions = [
    ALL_ROLES,
    ...ROLES.map(value => ({ value: value as string, label: ROLE_LABELS[value] })),
    ...[...customRoles].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  if (!roleOptions.some(option => option.value === role.value)) roleOptions.push(role);

  const term = search.trim().toLowerCase();
  const shown = sessions.filter(row =>
    row.user.display_name.toLowerCase().includes(term) && (role.value === '' || roleKeyOf(row) === role.value) && (kind === 'ALL' || row.session_class === kind));

  let body;
  if (status === 'loading') body = <LoadingState label="Loading logins…" rows={6} />;
  else if (status === 'error') {
    // Not "nothing was changed": this may be the reading after a sign-out.
    body = <ErrorState title="Couldn't load the logins" message={loadError} onRetry={reload} safeNote={false} />;
  } else if (shown.length === 0) {
    body = sessions.length === 0 ? (
      <EmptyState title="No logins to show" message="Nobody is signed in now." />
    ) : (
      <EmptyState
        title="No login matches"
        message="Change the search or the filters to see other logins."
        action={
          <Button
            variant="secondary"
            onClick={() => {
              setSearch('');
              setRole(ALL_ROLES);
              setKind('ALL');
            }}
          >
            Clear filters
          </Button>
        }
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Logins">
        {shown.map(row => (
          <SessionRow key={row.id} row={row} wide={wide} own={row.user.id === ownId} onAsk={everywhere => setAsking({ row, everywhere })} />
        ))}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Devices and logins"
        description="Every phone, computer and kitchen screen that is signed in now."
        actions={
          <Button variant="secondary" onClick={reload} loading={reading && status === 'live'} disabled={reading}>
            Refresh
          </Button>
        }
      />
      <section aria-label="Devices and logins" className="overflow-hidden rounded-card border max-lg:[&_td]:px-2.5! max-lg:[&_th]:px-2.5! border-line bg-canvas shadow-card">
        {status === 'live' ? (
          <DataTableToolbar
            start={
              <>
                <SearchField
                  label="Search a person"
                  placeholder="Search a person"
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  onClear={() => setSearch('')}
                  className="w-60"
                />
                <ToolbarSelect
                  label="Role"
                  value={role.value}
                  options={roleOptions}
                  onChange={value => setRole(roleOptions.find(option => option.value === value) ?? ALL_ROLES)}
                  className="w-[170px]"
                />
                <ToolbarSelect label="Kind of device" value={kind} options={KIND_OPTIONS} onChange={setKind} className="w-[170px]" />
              </>
            }
            end={
              <ResultCount>
                {plural(shown.length, 'login', 'logins')}, {plural(new Set(shown.map(row => row.user.id)).size, 'person', 'people')}
              </ResultCount>
            }
          />
        ) : null}
        {body}
      </section>
      <p className="text-[12.5px] leading-5 text-ink-muted">
        Sign out always asks first. A cashier&apos;s open shift stays open after a sign-out. A department screen must be signed in again on the spot.
      </p>
      {asking ? (
        <SignOutDialog
          asking={asking}
          onDone={() => {
            setAsking(null);
            reload();
          }}
          onClose={() => setAsking(null)}
        />
      ) : null}
    </div>
  );
}

function TwoLines({ at }: { at: string }) {
  return (
    <span className="flex flex-col leading-tight" title={formatDateTime(at)}>
      <span className="whitespace-nowrap">{formatDate(at)}</span>
      <span className="text-xs whitespace-nowrap text-ink-muted">{formatTime(at)}</span>
    </span>
  );
}

function SessionRow({ row, wide, own, onAsk }: { row: UserSessionRow; wide: boolean; own: boolean; onAsk: (everywhere: boolean) => void }) {
  const name = row.user.display_name;
  return (
    <DataRow data-testid={`login-${row.id}`}>
      <DataCell wrap>
        <span className="flex flex-col gap-0.5 py-2">
          <span className="text-[13.5px] font-semibold break-words">{name}</span>
          <span className="text-[12.5px] text-ink-muted break-words">{roleNameOf(row.user)}</span>
        </span>
      </DataCell>
      <DataCell wrap>
        <span className="flex flex-wrap items-center gap-1.5 py-1 break-words [&>*]:whitespace-normal!" title={sessionEndText(row)}>
          {deviceNameOf(row)}
          <SessionKindBadge session={row} />
          <ExpiredLoginBadge session={row} />
          {wide ? null : (
            <Badge tone={row.push_on ? 'success' : 'neutral'} dot>
              {row.push_on ? 'Notifications on' : 'Notifications off'}
            </Badge>
          )}
        </span>
      </DataCell>
      <DataCell className="text-ink-secondary!">
        <TwoLines at={row.created_at} />
      </DataCell>
      <DataCell className="text-ink-secondary!">{row.current ? 'Now' : <TwoLines at={row.last_used_at} />}</DataCell>
      {wide ? (
        <DataCell>
          <Badge tone={row.push_on ? 'success' : 'neutral'} dot>
            {row.push_on ? 'On' : 'Off'}
          </Badge>
        </DataCell>
      ) : null}
      <DataCell align="right" wrap>
        {row.current ? (
          <span className="text-ink-muted">This device</span>
        ) : (
          <span className="flex flex-wrap justify-end gap-1.5 py-1 [&>*]:whitespace-nowrap">
            <Button size="xs" variant="secondary" aria-label={`Sign out ${name} on ${deviceNameOf(row)}`} onClick={() => onAsk(false)}>
              Sign out
            </Button>
            {/* On the Owner's own logins it would end the one he is using. */}
            {own ? null : (
              <Button size="xs" variant="secondary" className="text-danger-700!" aria-label={`Sign out ${name} everywhere`} onClick={() => onAsk(true)}>
                Sign out everywhere
              </Button>
            )}
          </span>
        )}
      </DataCell>
    </DataRow>
  );
}

function SignOutDialog({ asking: { row, everywhere }, onDone, onClose }: {
  asking: Asking;
  onDone: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string>();
  /** "Everywhere" names what really ends: read again now, because the list may be old. 'unknown' = that reading failed. */
  const [fresh, setFresh] = useState<readonly UserSessionView[] | 'unknown'>();
  const { user } = row;
  useEffect(() => {
    if (!everywhere) return undefined;
    let cancelled = false;
    listUserSessions(user.id).then(
      sessions => { if (!cancelled) setFresh(sessions); },
      () => { if (!cancelled) setFresh('unknown'); },
    );
    return () => { cancelled = true; };
  }, [everywhere, user.id]);
  const name = user.display_name;
  const device = deviceNameOf(row);
  const action = everywhere ? 'Sign out everywhere' : 'Sign out';

  async function confirm() {
    setSubmitting(true);
    setFailure(undefined);
    try {
      if (everywhere) await revokeUserSessions(user.id);
      else await endUserSession(user.id, row.id);
      toast.success(everywhere ? { title: 'Signed out everywhere', detail: `${name} must sign in again.` } : { title: 'Signed out', detail: `${name}, ${device}.` });
      onDone();
    } catch (error) {
      // It ended by itself meanwhile: that is what was asked for, the list is simply out of date.
      if (error instanceof ApiError && error.code === 'SESSION_NOT_FOUND') {
        toast.success({ title: 'Already signed out', detail: `${name}, ${device}.` });
        onDone();
        return;
      }
      setFailure(describeUsersError(error));
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={everywhere ? `Sign out ${name} everywhere?` : `Sign out ${name}?`}
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void confirm()} loading={submitting} disabled={everywhere && fresh === undefined}>
            {action}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13.5px] text-ink-secondary">
        {failure ? (
          <p role="alert" className="flex items-center gap-2 rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
            <CircleAlertIcon className="h-4 w-4 shrink-0" />
            {failure}
          </p>
        ) : null}
        {everywhere ? (
          fresh === undefined ? (
            <p>Reading the logins of {name}…</p>
          ) : fresh === 'unknown' ? (
            <p>
              Every login of <span className="font-semibold text-ink">{name}</span> ends now. Phone notifications stop there too. (How many could not be read.)
            </p>
          ) : (
            <p>
              {plural(fresh.length, 'login', 'logins')} of <span className="font-semibold text-ink">{name}</span> {fresh.length === 1 ? 'ends' : 'end'} now
              {fresh.length > 0 ? `: ${fresh.map(deviceNameOf).join('; ')}` : ''}. Phone notifications stop there too.
            </p>
          )
        ) : (
          <p>
            <span className="font-semibold text-ink">{name}</span> is signed out on <span className="font-semibold text-ink">{device}</span> now, and its
            phone notifications stop. Other logins stay.
          </p>
        )}
        {user.role === 'STATION' ? <p>This department screen must be signed in again on the spot.</p> : null}
        {user.role === 'CASHIER' ? <p>An open shift stays open.</p> : null}
      </div>
    </Modal>
  );
}
