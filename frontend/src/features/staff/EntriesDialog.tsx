import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorBox, Modal, Select, useToast } from '../../design-system/components';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { describeStaffError, listStaff, patchStaff, type FreeEntry, type LinkKind, type StaffRow } from './api';
import { orDash, STAFF_PATH, useWrite } from './parts';

export const KIND_LABEL: Record<LinkKind, string> = { LOGIN: 'Login', RIDER: 'Rider', WAITER: 'Waiter' };
/** The form's and the server's field of each kind, and the link of a person. */
export const LINK_FIELD = { LOGIN: 'login_id', RIDER: 'rider', WAITER: 'waiter' } as const;
export const linkOf = (staff: StaffRow, kind: LinkKind) => ({ LOGIN: staff.login, RIDER: staff.rider, WAITER: staff.waiter })[kind];
export const entryKey = (entry: Pick<FreeEntry, 'kind' | 'id'>) => `${entry.kind}:${entry.id}`;

/**
 * The banner's "Dekhein" (contract 7.2): the logins, riders and waiters no record names, one by one. "Naya banda" opens
 * the form filled in; "Mojood bande se jorein" gives the entry to someone who is in the list, so a cashier who is also a
 * waiter stays one person.
 */
export function EntriesDialog({ entries, readOnly, onClose, onLinked }: { entries: readonly FreeEntry[]; readOnly: boolean; onClose: () => void; onLinked: () => void }) {
  const [joining, setJoining] = useState<string | null>(null);
  const navigate = useNavigate();
  return (
    <Modal open size="medium" title="Staff mein nahi" onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Band karein</Button>}>
      {entries.length === 0 ? <EmptyState title="Sab staff mein aa gaye" message="ERP ka har login, rider aur waiter kisi bande ke record mein hai." /> : (
        <ul className="flex flex-col divide-y divide-line">
          {entries.map(entry => (
            <li key={entryKey(entry)} className="flex flex-col gap-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 text-sm">
                  <p className="break-words font-bold text-ink">{entry.name}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-ink-secondary">
                    <Badge tone={entry.kind === 'LOGIN' ? 'info' : 'success'}>{entry.role_label ? `Login: ${entry.role_label}` : KIND_LABEL[entry.kind]}</Badge>
                    {entry.phone}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={readOnly} aria-label={`${entry.name}: naya banda`} onClick={() => void navigate(`${STAFF_PATH}/new?from=${entryKey(entry)}`)}>Naya banda</Button>
                  <Button size="sm" variant="secondary" disabled={readOnly} aria-label={`${entry.name}: mojood bande se jorein`} aria-expanded={joining === entryKey(entry)}
                    onClick={() => setJoining(current => (current === entryKey(entry) ? null : entryKey(entry)))}>
                    Mojood bande se jorein
                  </Button>
                </div>
              </div>
              {joining === entryKey(entry) ? <JoinForm entry={entry} onLinked={() => { setJoining(null); onLinked(); }} /> : null}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function JoinForm({ entry, onLinked }: { entry: FreeEntry; onLinked: () => void }) {
  const toast = useToast();
  const { load } = useKeyedLoad('working', () => listStaff({ state: 'working' }), describeStaffError);
  const [chosen, setChosen] = useState('');
  const { busy, error, run } = useWrite();
  const people = load.status === 'live' ? load.data.filter(person => person.left_on === null && linkOf(person, entry.kind) === null) : [];
  const person = people.find(row => row.id === chosen);
  return (
    <div className="flex flex-col gap-2.5 rounded-card border border-line bg-canvas-sunken p-3">
      <Select
        label={`${entry.name} kaun hai?`}
        value={chosen}
        onChange={event => setChosen(event.target.value)}
        placeholder={load.status === 'loading' ? 'List aa rahi hai…' : 'Banda chunein'}
        options={people.map(row => ({ value: row.id, label: `${row.name}, ${row.position.name}, ${orDash(row.phone)}` }))}
      />
      {load.status === 'error' ? <ErrorBox>{load.message}</ErrorBox> : null}
      {load.status === 'live' && people.length === 0 ? <p className="text-[13px] text-ink-muted">Staff mein aisa koi nahi jis ka {KIND_LABEL[entry.kind].toLowerCase()} khali ho.</p> : null}
      {error ? <ErrorBox>{describeStaffError(error)}</ErrorBox> : null}
      <div>
        <Button size="sm" disabled={!person} loading={busy} onClick={() => void run(async () => {
          await patchStaff(person!.id, person!.version, { [LINK_FIELD[entry.kind]]: entry.id });
          toast.success({ title: 'Jor diya', detail: `${KIND_LABEL[entry.kind]} ${entry.name} ab ${person!.name} ke record mein hai.` });
          onLinked();
        })}>
          Jorein
        </Button>
      </div>
    </div>
  );
}
