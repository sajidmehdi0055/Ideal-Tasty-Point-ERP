import { useEffect, useState } from 'react';
import { Button, Modal, useToast } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { addCustomerAddress, listDeliveryAreas } from '../api';
import { CUSTOMER_DELIVERY_TEXT as T, describePosError } from '../messages';
import { AddressBook } from '../pay/CustomersPage';
import type { CounterCustomer, DeliveryArea } from '../types';
import { AddressFields, addressInputOf, EMPTY_ADDRESS, validateAddress, type AddressDraft } from './AddressPopup';
import { CustomerSearch } from './CustomerQuickAdd';

/**
 * Mahir 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 6 F-3, D-9; design `dAddr`): "Customer
 * addresses" from the Register bar — a customer from the A1 search, his active addresses (A3, the Customers screen's
 * address list, with each area's charge), and a new address (A4, the shared address fields and checks: label, area,
 * address, landmark) with "Address save karein". Edit / switch off per row only with `customer.credit.manage` (A5,
 * the same list). No new route; nothing is deleted.
 */
export function CustomerAddressesDialog({ areas: givenAreas, onClose }: { areas?: readonly DeliveryArea[] | undefined; onClose: () => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const canManage = can(user, 'customer.credit.manage');
  // A4 is the Cashier's (PKQ-102: `pos.order.create` + `customer.view`), and every holder of customer.credit.manage.
  const canAdd = canManage || (can(user, 'pos.order.create') && can(user, 'customer.view'));
  const [fetchedAreas, setFetchedAreas] = useState<DeliveryArea[] | null>(null);
  const areas = givenAreas ?? fetchedAreas ?? [];
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<CounterCustomer | null>(null);
  const [draft, setDraft] = useState<AddressDraft>(EMPTY_ADDRESS);
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const errors = validateAddress(draft);
  const valid = Object.keys(errors).length === 0;

  // Without the Counter's start data (e.g. a test of the bar alone) the active areas are read once.
  useEffect(() => {
    if (givenAreas) return undefined;
    let ignore = false;
    listDeliveryAreas({ active: true }).then(
      rows => !ignore && setFetchedAreas(rows),
      () => !ignore && setFetchedAreas([]),
    );
    return () => {
      ignore = true;
    };
  }, [givenAreas]);

  function pick(customer: CounterCustomer | null) {
    setPicked(customer);
    setDraft(EMPTY_ADDRESS);
    setShown(false);
    setError(null);
    if (!customer) setTyped('');
  }

  async function save() {
    setShown(true);
    if (!picked) {
      setError(T.pickCustomer);
      return;
    }
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      await addCustomerAddress(picked.id, addressInputOf(draft));
      setDraft(EMPTY_ADDRESS);
      setShown(false);
      setRefresh(value => value + 1);
      toast.success({ title: T.addressSaved, detail: picked.name });
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="medium"
      title={T.addressesTitle}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {T.close}
          </Button>
          {canAdd ? (
            <Button onClick={() => void save()} loading={saving} disabled={!picked}>
              {T.saveAddress}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="addresses-dialog">
        <div className="flex flex-col gap-1">
          <span className="text-[13px] font-semibold text-ink">{T.addressesCustomer}</span>
          <CustomerSearch
            text={typed}
            picked={picked}
            canLookup
            canAdd={false}
            autoAdd={false}
            onType={setTyped}
            onPick={pick}
            onClear={() => pick(null)}
            onAdd={() => undefined}
          />
        </div>
        {picked ? (
          <>
            <AddressBook customerId={picked.id} customerName={picked.name} canManage={canManage} areas={areas} refreshToken={refresh} />
            {canAdd ? (
              <form
                aria-label={T.saveAddress}
                className="flex flex-col gap-2 rounded-control border border-line-strong p-3"
                onSubmit={event => {
                  event.preventDefault();
                  void save();
                }}
                noValidate
              >
                <AddressFields draft={draft} onChange={change => setDraft(current => ({ ...current, ...change }))} errors={shown ? errors : {}} areas={[...areas]} />
                <button type="submit" hidden />
              </form>
            ) : null}
          </>
        ) : (
          <p className="text-[13px] text-ink-muted">{T.pickCustomer}</p>
        )}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
