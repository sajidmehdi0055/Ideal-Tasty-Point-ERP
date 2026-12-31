import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import {
  Button, EmptyState, ErrorState, getButtonClassName, Input, LoadingState, NoAccessState, Select, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow,
} from '../../design-system/components';
import { UsersIcon } from '../../design-system/icons';
import { useCurrentUser } from '../../lib/auth';
import { can } from '../../lib/auth-types';
import { useCopyAge } from '../../lib/copy-status';
import { useDebouncedValue } from '../../lib/paging';
import { useCsvDownload } from '../../lib/use-csv-download';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { useMediaQuery } from '../../lib/use-media-query';
import { describeStaffError, downloadStaff, listStaff, readChoices, type FreeEntry, type LinkKind, type StaffRow } from './api';
import { EntriesDialog, KIND_LABEL } from './EntriesDialog';
import { CloseLoginButton, dayText, LinkBadges, orDash, STAFF_PATH } from './parts';

/**
 * Users → Staff (`/admin/staff`, docs/design/mahir-11.5/Main.dc.html; contract 7.1): who works here, and what each one is
 * in the ERP. Needs `staff.view`; changes need `staff.manage`. The live copy shows it and changes nothing.
 */
const STATES = [{ value: 'working', label: 'Kaam par' }, { value: 'left', label: 'Chhor gaye' }, { value: 'all', label: 'Sab' }];
const SEARCH_DEBOUNCE_MS = 300;
const WIDE_QUERY = '(min-width: 768px)';

export function StaffPage() {
  const user = useCurrentUser();
  const [params] = useSearchParams();
  if (!can(user, 'staff.view')) return <NoAccessState title="Staff aap ke liye nahi" who="the Owner and Managers" message="Yeh screen sirf Owner aur Manager ko nazar aati hai." />;
  // The link of the notice "… chhor gaya, login band karein".
  const open = params.get('open');
  if (open) return <Navigate to={`${STAFF_PATH}/${encodeURIComponent(open)}`} replace />;
  return <StaffContent canManage={can(user, 'staff.manage')} canClose={can(user, 'users.manage')} />;
}

const countText = (entries: readonly FreeEntry[]) => (['LOGIN', 'RIDER', 'WAITER'] as const satisfies readonly LinkKind[]).flatMap(kind => {
  const count = entries.filter(entry => entry.kind === kind).length;
  return count === 0 ? [] : [`${count} ${KIND_LABEL[kind].toLowerCase()}${count === 1 ? '' : 's'}`];
}).join(', ');

function StaffContent({ canManage, canClose }: { canManage: boolean; canClose: boolean }) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [position, setPosition] = useState('');
  const [department, setDepartment] = useState('');
  const [state, setState] = useState('working');
  const readOnly = useCopyAge() !== null;
  const wide = useMediaQuery(WIDE_QUERY);
  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const filters = { state, position_id: position || undefined, department: department || undefined, search: applied || undefined };
  const { load, retry } = useKeyedLoad(JSON.stringify(filters), () => listStaff(filters), describeStaffError);
  const choices = useKeyedLoad('choices', readChoices, describeStaffError);
  const { downloading, exportCsv } = useCsvDownload(() => downloadStaff(filters), describeStaffError, 'CSV nahi ban saki');
  // Kept while the choices are read again, so the filters do not jump.
  const words = choices.load.status === 'live' ? choices.load.data : null;
  const entries = words?.entries ?? [];
  const entriesOpen = params.get('entries') !== null;
  const showEntries = (on: boolean) => setParams(on ? { entries: '1' } : {}, { replace: true });
  const reload = () => {
    retry();
    choices.retry();
  };
  const filtered = position !== '' || department !== '' || applied !== '' || state !== 'working';
  const add = canManage && !readOnly ? <Link to={`${STAFF_PATH}/new`} className={getButtonClassName()}>Add staff</Link> : null;

  let body;
  if (load.status === 'loading') body = <div className="rounded-card border border-line bg-canvas"><LoadingState label="Staff ki list aa rahi hai…" /></div>;
  else if (load.status === 'error') body = <div className="rounded-card border border-line bg-canvas"><ErrorState title="List nahi aa saki" message={load.message} onRetry={reload} /></div>;
  else if (load.data.length === 0) {
    body = (
      <div className="rounded-card border border-line bg-canvas">
        <EmptyState icon={<UsersIcon />} title={filtered ? 'Is talash mein koi nahi mila' : 'Abhi staff mein koi nahi'}
          message={filtered ? 'Doosra naam, kaam ya haal chunein.' : 'Jo yahan kaam karte hain unhein ek ek kar ke likhein.'} action={filtered ? undefined : add} />
      </div>
    );
  } else if (wide) body = <StaffTable rows={load.data} showLeft={state !== 'working' || load.data.some(row => row.left_on !== null)} canManage={canManage && !readOnly} canClose={canClose} readOnly={readOnly} onChanged={reload} />;
  else {
    body = (
      <ul aria-label="Staff" className="flex flex-col gap-2.5">
        {load.data.map(row => (
          <li key={row.id} className="flex flex-col gap-2 rounded-card border border-line bg-canvas p-3.5 text-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-words font-bold text-ink">{row.name}</p>
                <p className="text-ink-secondary">{row.position.name} · {row.department ?? 'Sab'}</p>
              </div>
              <RowLink row={row} canManage={canManage && !readOnly} />
            </div>
            <p className="text-ink-secondary">{orDash(row.phone)} · {row.left_on ? `Chhora ${dayText(row.left_on)}` : `Kab se ${dayText(row.joined_on)}`}</p>
            <div className="flex flex-wrap items-center gap-2">
              <LinkBadges staff={row} />
              {canClose && row.still_open.includes('LOGIN') ? <CloseLoginButton staff={row} disabled={readOnly} onDone={reload} /> : null}
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 items-end gap-3 md:flex md:flex-wrap">
        <div className="col-span-2 md:flex-[2_1_220px]">
          <Input label="Talash" type="search" className="w-full bg-canvas" maxLength={100} placeholder="Naam ya phone" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        <div className="md:flex-[1_1_140px]">
          <Select label="Kaam" value={position} onChange={event => setPosition(event.target.value)}
            options={[{ value: '', label: 'Sab' }, ...(words?.positions ?? []).map(entry => ({ value: entry.id, label: entry.name })),
              ...(words?.closed_positions ?? []).map(entry => ({ value: entry.id, label: `${entry.name} (band)` }))]} />
        </div>
        <div className="md:flex-[1_1_140px]">
          <Select label="Department" value={department} onChange={event => setDepartment(event.target.value)}
            options={[{ value: '', label: 'Sab' }, ...(words?.departments ?? []).map(word => ({ value: word, label: word }))]} />
        </div>
        <div className="col-span-2 md:flex-[1_1_130px]">
          <Select label="Haal" value={state} onChange={event => setState(event.target.value)} options={STATES} />
        </div>
        <div className="col-span-2 flex flex-wrap gap-3">
          <Button variant="secondary" loading={downloading} onClick={() => void exportCsv()}>CSV</Button>
          <Link to={`${STAFF_PATH}/positions`} className={getButtonClassName({ variant: 'secondary' })}>Kaam ki list</Link>
          {add}
        </div>
      </div>

      {entries.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-card bg-warning-50 px-4 py-3 text-sm text-warning-700">
          <p className="min-w-0 flex-[1_1_300px]">
            <strong>{entries.length === 1 ? '1 naam ERP mein pehle se hai' : `${entries.length} log ERP mein pehle se hain`} magar staff mein nahi:</strong> {countText(entries)}. Ek ek kar ke staff mein le aayein, dobara
            likhna nahi parega.
          </p>
          <Button variant="secondary" onClick={() => showEntries(true)}>Dekhein</Button>
        </div>
      ) : null}
      {choices.load.status === 'error' ? <p className="text-[13px] text-danger-700">Kaam aur department ki list nahi aa saki: {choices.load.message}</p> : null}
      {body}
      {entriesOpen && words ? <EntriesDialog entries={entries} readOnly={readOnly} onClose={() => showEntries(false)} onLinked={reload} /> : null}
    </div>
  );
}

function RowLink({ row, canManage }: { row: StaffRow; canManage: boolean }) {
  return (
    <Link to={`${STAFF_PATH}/${row.id}`} aria-label={`${row.name}: ${canManage ? 'edit' : 'dekhein'}`} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
      {canManage ? 'Edit' : 'Dekhein'}
    </Link>
  );
}

function StaffTable({ rows, showLeft, canManage, canClose, readOnly, onChanged }: {
  rows: StaffRow[]; showLeft: boolean; canManage: boolean; canClose: boolean; readOnly: boolean; onChanged: () => void;
}) {
  return (
    <Table ariaLabel="Staff">
      <TableHead>
        <TableRow>
          {['Naam', 'Kaam', 'Department', 'Phone', 'Kab se', ...(showLeft ? ['Chhora'] : []), 'ERP mein'].map(label => <TableHeaderCell key={label}>{label}</TableHeaderCell>)}
          <TableHeaderCell><span className="sr-only">Edit</span></TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map(row => (
          <TableRow key={row.id}>
            <TableCell className="min-w-[140px] font-bold">{row.name}</TableCell>
            <TableCell>{row.position.name}</TableCell>
            <TableCell>{row.department ?? 'Sab'}</TableCell>
            <TableCell className="whitespace-nowrap tabular-nums">{orDash(row.phone)}</TableCell>
            <TableCell className="whitespace-nowrap">{dayText(row.joined_on)}</TableCell>
            {showLeft ? <TableCell className="whitespace-nowrap">{dayText(row.left_on)}</TableCell> : null}
            <TableCell>
              <span className="flex flex-wrap items-center gap-2">
                <LinkBadges staff={row} />
                {canClose && row.still_open.includes('LOGIN') ? <CloseLoginButton staff={row} disabled={readOnly} onDone={onChanged} /> : null}
              </span>
            </TableCell>
            <TableCell className="text-right"><RowLink row={row} canManage={canManage} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
