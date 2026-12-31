import { useState, type FormEvent } from 'react';
import {
  Badge, Button, Checkbox, ErrorBox, ErrorState, Input, LoadingState, Modal, NoAccessState, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast,
} from '../../design-system/components';
import { useCurrentUser } from '../../lib/auth';
import { can } from '../../lib/auth-types';
import { useCopyAge } from '../../lib/copy-status';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { createPosition, describeStaffError, listPositions, patchPosition, type StaffPosition } from './api';
import { useWrite } from './parts';

/** Users → Staff → Positions (docs/design/mahir-11.5/Positions.dc.html; PKQ-389): a word for each work, never a right. */
export function PositionsPage() {
  const user = useCurrentUser();
  if (!can(user, 'staff.view')) return <NoAccessState title="Kaam ki list aap ke liye nahi" who="the Owner and Managers" message="Yeh screen sirf Owner aur Manager ko nazar aati hai." />;
  return <PositionsContent canManage={can(user, 'staff.manage')} />;
}

function PositionsContent({ canManage }: { canManage: boolean }) {
  const readOnly = useCopyAge() !== null;
  const { load, retry } = useKeyedLoad('positions', listPositions, describeStaffError);
  const [editing, setEditing] = useState<StaffPosition | 'new' | null>(null);
  return (
    <div className="flex max-w-[760px] flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-[1_1_260px] text-sm text-ink-secondary">Jis naam par log hon woh band ho sakta hai, mitaya nahi ja sakta.</p>
        {canManage ? <Button disabled={readOnly} onClick={() => setEditing('new')}>Add position</Button> : null}
      </div>
      {load.status === 'loading' ? <LoadingState label="Kaam ki list aa rahi hai…" /> : null}
      {load.status === 'error' ? <ErrorState title="List nahi aa saki" message={load.message} onRetry={retry} /> : null}
      {load.status === 'live' ? (
        <Table ariaLabel="Positions">
          <TableHead>
            <TableRow>
              <TableHeaderCell>Kaam</TableHeaderCell>
              <TableHeaderCell className="text-right">Log</TableHeaderCell>
              <TableHeaderCell><span className="sr-only">Edit</span></TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {load.data.map(position => (
              <TableRow key={position.id}>
                <TableCell className="font-bold">
                  <span className="flex flex-wrap items-center gap-2">{position.name}{position.active ? null : <Badge>Band</Badge>}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{position.staff_count}</TableCell>
                <TableCell className="text-right">
                  {canManage ? <Button size="sm" variant="secondary" disabled={readOnly} aria-label={`${position.name}: edit`} onClick={() => setEditing(position)}>Edit</Button> : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      {editing ? <PositionDialog position={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); retry(); }} /> : null}
    </div>
  );
}

function PositionDialog({ position, onClose, onSaved }: { position: StaffPosition | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(position?.name ?? '');
  const [active, setActive] = useState(position?.active ?? true);
  const { busy, error, run } = useWrite();
  const typed = name.trim();
  const dirty = typed !== (position?.name ?? '') || active !== (position?.active ?? true);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (typed === '' || !dirty) return;
    void run(async () => {
      if (position) await patchPosition(position.id, { ...(typed === position.name ? {} : { name: typed }), ...(active === position.active ? {} : { active }) });
      else await createPosition(typed);
      toast.success({ title: position ? 'Kaam badal gaya' : 'Naya kaam list mein aa gaya', detail: typed });
      onSaved();
    });
  };
  return (
    <Modal
      open
      size="small"
      title={position ? 'Edit position' : 'Add position'}
      onClose={onClose}
      dismissible={!busy}
      dirty={dirty && typed !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" disabled={busy} onClick={requestClose}>Cancel</Button>
          <Button type="submit" form="position-form" loading={busy} disabled={typed === '' || !dirty}>Save</Button>
        </>
      )}
    >
      <form id="position-form" onSubmit={save} className="flex flex-col gap-3.5">
        <Input label="Kaam ka naam" data-autofocus maxLength={40} value={name} onChange={event => setName(event.target.value)} hint="Kaam ke naam se ERP mein koi ijazat nahi milti." />
        {position ? <Checkbox label="Chalu (naye bande ke liye chun sakte hain)" checked={active} onChange={setActive} /> : null}
        {position && !active && position.staff_count > 0 ? <p className="text-[13px] text-ink-secondary">{position.staff_count} log is kaam par hain, un ka kaam yahi rahega.</p> : null}
        {error ? <ErrorBox>{describeStaffError(error)}</ErrorBox> : null}
      </form>
    </Modal>
  );
}
