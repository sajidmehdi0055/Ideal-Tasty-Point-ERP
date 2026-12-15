import { useState, type FormEvent } from 'react';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { inactiveMasterMessage } from '../../../lib/inactive-masters';
import type { Item } from '../../items/types';
import { ItemPicker } from '../../stock/ledger/ItemPicker';
import { codeSuffix, describeStockError } from '../../stock/format';
import { createPurchase } from '../api';
import { karachiToday } from '../../../lib/format';
import { validateBusinessDate, validatePositiveDecimal } from '../format';
import { packOptionsFor, type CatalogState, type LoadState } from '../lookups';
import { SupplierSelect } from '../SupplierPicker';
import type { PurchaseRecordView, Supplier } from '../types';

interface FieldErrors {
  supplier?: string;
  date?: string;
  item?: string;
  pack?: string;
  quantity?: string;
  rate?: string;
}

export interface PurchaseSaved {
  record: PurchaseRecordView;
  item: Item;
  supplierName: string;
  packLabel: string;
}

interface RecordPurchaseDialogProps {
  suppliers: LoadState<Supplier[]>;
  onRetrySuppliers: () => void;
  catalog: CatalogState;
  onRetryCatalog: () => void;
  onSaved: (saved: PurchaseSaved) => void;
  onClose: () => void;
  /** "Today" for the date default and the future check; tests pass a fixed time. */
  now?: Date | undefined;
}

const FIELD_BY_PATH: Record<string, keyof FieldErrors> = {
  supplier_id: 'supplier',
  purchase_date: 'date',
  item_id: 'item',
  brand_id: 'pack',
  pack_variant_id: 'pack',
  quantity: 'quantity',
  rate: 'rate',
};

/**
 * S-03 Record purchase (`POST /api/inventory/purchases`, purchase.record).
 * A purchase record is permanent: the API has no edit or void. The purchase
 * date is a plain Asia/Karachi business date — backdating is allowed, the
 * future is not, year 0000 is not a date. Rate is per pack.
 */
export function RecordPurchaseDialog({
  suppliers,
  onRetrySuppliers,
  catalog,
  onRetryCatalog,
  onSaved,
  onClose,
  now,
}: RecordPurchaseDialogProps) {
  const [today] = useState(() => karachiToday(now));
  const [supplierId, setSupplierId] = useState('');
  const [date, setDate] = useState(today);
  const [dateUnreadable, setDateUnreadable] = useState(false);
  const [item, setItem] = useState<Item | null>(null);
  const [packId, setPackId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [rate, setRate] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const catalogData = catalog.status === 'live' ? catalog.data : null;
  // ADR-0016 D-02: a new purchase record may use only a pack variant whose variant, brand and pack unit are active.
  const packOptions = catalogData && item ? packOptionsFor(catalogData, item, true) : [];
  const chosenPack = packOptions.find(option => option.pack.id === packId);
  const packUnit = chosenPack ? (catalogData?.uomsById.get(chosenPack.pack.pack_uom_id)?.name ?? 'pack') : null;
  const supplierList = suppliers.status === 'live' ? suppliers.data : [];
  const supplier = supplierList.find(entry => entry.id === supplierId);

  const dirty =
    supplierId !== '' || date !== today || item !== null || packId !== '' || quantity.trim() !== '' || rate.trim() !== '';

  function validate(): FieldErrors {
    const next: FieldErrors = {};
    if (!supplierId) next.supplier = 'Choose a supplier.';
    const dateError = dateUnreadable ? 'Enter a real calendar date (year 0001 or later).' : validateBusinessDate(date, today);
    if (dateError) next.date = dateError;
    if (!item) next.item = 'Choose an item.';
    if (item && !chosenPack) next.pack = 'Choose the brand and pack.';
    const quantityError = validatePositiveDecimal(quantity, 'quantity');
    if (quantityError) next.quantity = quantityError;
    const rateError = validatePositiveDecimal(rate, 'rate');
    if (rateError) next.rate = rateError;
    return next;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const clientErrors = validate();
    setErrors(clientErrors);
    setFormError(undefined);
    if (Object.keys(clientErrors).length > 0 || !item || !chosenPack) return;
    setSubmitting(true);
    try {
      const record = await createPurchase({
        supplier_id: supplierId,
        item_id: item.id,
        brand_id: chosenPack.pack.brand_id,
        pack_variant_id: chosenPack.pack.id,
        quantity: quantity.trim(),
        rate: rate.trim(),
        purchase_date: date.trim(),
      });
      onSaved({ record, item, supplierName: supplier?.name ?? 'Supplier', packLabel: chosenPack.label });
    } catch (error) {
      setSubmitting(false);
      if (!(error instanceof ApiError)) {
        setFormError(describeStockError(error));
        return;
      }
      if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
        const mapped: FieldErrors = {};
        for (const issue of error.issues) {
          const field = FIELD_BY_PATH[String(issue.path[0])];
          if (field) mapped[field] = issue.message;
        }
        if (Object.keys(mapped).length > 0) {
          setErrors(mapped);
          return;
        }
      }
      const inactive = inactiveMasterMessage(error);
      if (inactive) {
        const text = `${inactive} ${codeSuffix(error)}`;
        if (error.code === 'SUPPLIER_INACTIVE') setErrors({ supplier: text });
        else if (error.code === 'ITEM_INACTIVE') setErrors({ item: text });
        else setErrors({ pack: text });
        return;
      }
      if (error.code === 'INVALID_REFERENCE') {
        setFormError(
          `The supplier, brand or pack no longer matches what the server has — close this dialog, refresh and choose again. ${codeSuffix(error)}`,
        );
        return;
      }
      if (error.status === 404) {
        setErrors({ item: `This item no longer exists for your branch. ${codeSuffix(error)}` });
        return;
      }
      setFormError(describeStockError(error));
    }
  }

  let packHint = 'Choose an item first.';
  let packPlaceholder = 'Choose an item first';
  if (catalog.status === 'not-allowed') {
    packHint = 'Choosing a brand and pack needs the “List pack variants” permission. Ask an Owner.';
    packPlaceholder = 'Not available';
  } else if (catalog.status === 'loading') {
    packPlaceholder = 'Loading packs…';
    packHint = '';
  } else if (catalog.status === 'error') {
    packPlaceholder = 'Packs could not be loaded';
    packHint = catalog.message;
  } else if (item) {
    packPlaceholder = packOptions.length > 0 ? 'Choose brand and pack' : 'No pack variants for this item';
    packHint =
      packOptions.length > 0
        ? 'Brand and pack size of what was bought.'
        : 'Add a pack variant for this item in Catalog Settings first.';
  }

  return (
    <Modal
      open
      size="medium"
      title="Record purchase"
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="record-purchase-form" loading={submitting} className="font-semibold">
            Save purchase
          </Button>
        </>
      )}
    >
      <form id="record-purchase-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? (
          <p
            role="alert"
            className="flex items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <SupplierSelect
            value={supplierId}
            onChange={id => setSupplierId(id)}
            activeOnly
            state={suppliers}
            onRetry={onRetrySuppliers}
            error={errors.supplier}
            disabled={submitting}
          />
          <Input
            label="Purchase date"
            type="date"
            required
            max={today}
            value={date}
            onChange={event => {
              setDate(event.target.value);
              setDateUnreadable(event.target.validity?.badInput ?? false);
            }}
            hint="Asia/Karachi date. Earlier dates are allowed; future dates are not."
            error={errors.date}
            disabled={submitting}
          />
        </div>

        <ItemPicker
          value={item}
          onChange={next => {
            setItem(next);
            setPackId('');
          }}
          error={errors.item}
          disabled={submitting}
        />

        <div className="flex flex-col gap-1">
          <Select
            label="Brand and pack"
            required
            placeholder={packPlaceholder}
            options={packOptions.map(option => ({
              value: option.pack.id,
              label: option.label,
            }))}
            value={packId}
            onChange={event => setPackId(event.target.value)}
            hint={packHint || undefined}
            error={errors.pack}
            disabled={submitting || !item || catalog.status !== 'live'}
          />
          {catalog.status === 'error' ? (
            <button
              type="button"
              onClick={onRetryCatalog}
              className="self-start text-xs font-semibold text-action hover:underline"
            >
              Retry loading packs
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Input
            label={packUnit ? `Quantity (${packUnit})` : 'Quantity (packs)'}
            required
            inputMode="decimal"
            autoComplete="off"
            value={quantity}
            onChange={event => setQuantity(event.target.value)}
            hint="Number of packs. Above zero, up to 6 decimals."
            error={errors.quantity}
            disabled={submitting}
          />
          <Input
            label={packUnit ? `Rate per ${packUnit}` : 'Rate per pack'}
            required
            inputMode="decimal"
            autoComplete="off"
            value={rate}
            onChange={event => setRate(event.target.value)}
            hint="Bill rate for one pack. Above zero, up to 6 decimals."
            error={errors.rate}
            disabled={submitting}
          />
        </div>

        <p className="flex gap-2 text-xs text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          A purchase record is permanent — it cannot be edited or voided later. It records the rate only and does not
          change stock. Goods received through Receiving are recorded here automatically.
        </p>
      </form>
    </Modal>
  );
}
