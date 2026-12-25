import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Modal, Select, useToast } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { plural } from '../../../lib/format';
import { setCustomersGroup } from '../api';
import { describePosError } from '../messages';
import { ErrorBanner } from '../setup/shared';

type Group = { id: string; name: string };

/** The server's limit for one change (mahir-9.4-groups-levels-contract.md 6). */
export const GROUP_MAX_CUSTOMERS = 200;

/** The active groups, with the customer's own one while the list is not read. */
export function withGroup(groups: Group[], own: Group | null | undefined): Group[] {
  return own && !groups.some(group => group.id === own.id) ? [own, ...groups] : groups;
}

/** Mahir 9.4 (G-3): one group for the ticked customers, or none. */
export function CustomerGroupDialog({
  customerIds,
  remove,
  groups,
  onSaved,
  onClose,
}: {
  customerIds: readonly string[];
  remove: boolean;
  groups: Group[];
  onSaved: (group: Group | null) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const canSetUp = useCan()('pos.setup');
  const [groupId, setGroupId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const group = groups.find(entry => entry.id === groupId) ?? null;
  const who = plural(customerIds.length, 'customer', 'customers');

  async function save() {
    setSaving(true);
    setError(undefined);
    try {
      const { changed } = await setCustomersGroup([...customerIds], remove ? null : groupId);
      toast.success({ title: remove ? 'Group hat gaya' : `Group lag gaya: ${group?.name ?? ''}`, detail: `${plural(changed, 'customer', 'customers')} badle.` });
      onSaved(remove ? null : group);
    } catch (failure) {
      setSaving(false);
      setError(describePosError(failure));
    }
  }

  return (
    <Modal
      open
      size="small"
      title={remove ? 'Group hatayein' : 'Group lagayein'}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={!remove && !group}>
            {remove ? 'Group hatayein' : 'Group lagayein'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13.5px] text-ink">
        <p>{remove ? `${who} ka group hat jayega.` : `${who} par yeh group lagega; pehle wala group hat jayega.`}</p>
        {remove ? null : groups.length === 0 ? (
          <p className="text-ink-secondary">
            Abhi koi chalu group nahi.{' '}
            {canSetUp ? (
              <Link to="/pos-setup/customers" className="font-semibold underline">
                Groups aur levels kholein
              </Link>
            ) : null}
          </p>
        ) : (
          <Select label="Group" placeholder="Group chunein" value={groupId} options={groups.map(entry => ({ value: entry.id, label: entry.name }))} onChange={event => setGroupId(event.target.value)} />
        )}
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}
