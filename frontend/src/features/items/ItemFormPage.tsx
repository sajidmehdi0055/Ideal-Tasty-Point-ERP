import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Card, ErrorState, LoadingState, NoAccessState, useToast } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { ApiError } from '../../lib/api-client';
import { createItem, getItem, getItemKitchenLevels, updateItem } from './api';
import { patchItemList } from './list-store';
import { ItemForm } from './components/ItemForm';
import type { Item, ItemInput } from './types';
import type { ItemFieldErrors } from './validation';

/** The item form stays a full page (not a dialog), capped to a readable width. */
const FORM_WIDTH = 'w-full max-w-2xl';

type LoadStatus ='idle' | 'loading' | 'loaded' | 'error';

/** Mahir 4.1 item errors (contract 5.2) → the field they belong to and the text shown. */
const ITEM_LEVEL_ERRORS: Record<string, [keyof ItemFieldErrors, string] | undefined> = {
  ITEM_CATEGORY_INACTIVE: ['category_id', 'This category is switched off. Choose another, or switch it on in Catalog Settings.'],
  ITEM_CATEGORY_NOT_FOUND: ['category_id', 'This category no longer exists in your branch. Choose another.'],
  INVALID_ITEM_LEVELS: ['max_qty', 'Max quantity cannot be below the reorder or alert quantity.'],
};

function describeItemError(error: ApiError): string {
  if (error.status === 401) {
    return 'Not signed in — your session has ended. Sign in again.';
  }
  if (error.status === 403) {
    return NO_PERMISSION_MESSAGE;
  }
  if (error.status === 404) return 'Item not found for your branch.';
  return error.message;
}

export function ItemFormPage() {
  const { id } = useParams<{ id: string }>();
  const mode: 'create' | 'edit' = id ? 'edit' : 'create';
  const navigate = useNavigate();
  const can = useCan();
  // Create needs item.create; edit needs item.edit (and item.view to load the item) — ADR-0015.
  const canEditItems = mode === 'create' ? can('item.create') : can('item.edit') && can('item.view');
  // Mahir 4.1: levels (stock.view) come with the item for the "Qeemat aur levels" tab.
  const withLevels = can('stock.view');
  const toast = useToast();

  const [item, setItem] = useState<Item | undefined>(undefined);
  const [loadStatus, setLoadStatus] = useState<LoadStatus>(mode === 'edit' ? 'loading' : 'idle');
  const [loadError, setLoadError] = useState<ApiError>();
  const [reloadToken, setReloadToken] = useState(0);

  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<ItemFieldErrors>();

  // Identifies the current route's edit target (mode + id). A save's async
  // callback captures this token and checks it before touching state/navigate,
  // so a stale response from a superseded route can never affect what the
  // user is now looking at (edit->new, edit A -> edit B, or unmount).
  const activeTokenRef = useRef<symbol | undefined>(undefined);

  useEffect(() => {
    const token = Symbol('item-form-route');
    activeTokenRef.current = token;
    let ignore = false;

    async function run() {
      // A new route target (including switching from a loaded edit page to
      // the create page) must never keep the previous target's item/form state.
      setItem(undefined);
      setLoadError(undefined);
      setServerError(undefined);
      setFieldErrors(undefined);
      setSubmitting(false);

      if (mode !== 'edit' || !id || !canEditItems) {
        setLoadStatus('idle');
        return;
      }

      setLoadStatus('loading');
      try {
        // Mahir 6.9: with stock.view also the levels per kitchen; without them the form is not shown (an error, not an empty table).
        const [fetched, kitchens] = await Promise.all(withLevels ? [getItem(id!, { levels: true }), getItemKitchenLevels(id!)] : [getItem(id!), undefined]);
        if (ignore) return;
        setItem(kitchens ? { ...fetched, kitchen_levels: kitchens } : fetched);
        setLoadStatus('loaded');
      } catch (err) {
        if (ignore) return;
        setLoadError(err instanceof ApiError ? err : new ApiError(0, 'UNKNOWN_ERROR', 'Something went wrong.'));
        setLoadStatus('error');
      }
    }

    void run();
    return () => {
      ignore = true;
      if (activeTokenRef.current === token) activeTokenRef.current = undefined;
    };
  }, [mode, id, reloadToken, canEditItems, withLevels]);

  if (!canEditItems) {
    return (
      <NoAccessState
        title="Not permitted"
        who=""
        message={`You don't have permission to ${mode === 'create' ? 'create' : 'edit'} items. An Owner can give it to you in Administration → Roles & permissions.`}
      />
    );
  }

  if (mode === 'edit' && loadStatus === 'loading') {
    return (
      <Card className={FORM_WIDTH}>
        <LoadingState label="Loading item…" />
      </Card>
    );
  }

  if (mode === 'edit' && loadStatus === 'error') {
    return (
      <Card className={FORM_WIDTH}>
        <ErrorState
          message={loadError ? describeItemError(loadError) : 'Something went wrong.'}
          onRetry={() => setReloadToken(token => token + 1)}
        />
      </Card>
    );
  }

  async function handleSubmit(values: ItemInput) {
    const token = activeTokenRef.current;
    setSubmitting(true);
    setServerError(undefined);
    setFieldErrors(undefined);
    try {
      const saved = mode === 'create' ? await createItem(values) : await updateItem(item!.id, values);
      // ADR-0021 (E): All items shows the saved row at once (and reads the list again behind it).
      patchItemList(saved);
      // The route may have changed (or the page unmounted) while this request
      // was in flight. A late success must never redirect whatever the user
      // is now looking at.
      if (activeTokenRef.current !== token) return;
      toast.success(
        mode === 'create'
          ? { title: 'Item created', detail: `${saved.item_name} was added as ${saved.item_code}.` }
          : { title: 'Item updated', detail: `${saved.item_name} (${saved.item_code}) was saved.` },
      );
      navigate('/items');
    } catch (err) {
      // Same guard for a late failure: it belongs to a superseded route and
      // must not surface as an error on the page the user has since moved to.
      if (activeTokenRef.current !== token) return;
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.issues) {
        const mapped: ItemFieldErrors = {};
        for (const issue of err.issues) {
          const field = issue.path[0];
          if (typeof field === 'string') mapped[field as Exclude<keyof ItemFieldErrors, 'kitchens'>] = issue.message;
        }
        setFieldErrors(mapped);
        setServerError('Please fix the highlighted fields.');
      } else if (err instanceof ApiError && err.code === 'INVALID_BASE_UOM') {
        setFieldErrors({ base_uom: 'This unit is not an active unit in UOM Master.' });
        setServerError('Please fix the highlighted fields.');
      } else if (err instanceof ApiError && err.code === 'INVALID_ITEM_LEVELS' && typeof err.details?.location_id === 'string') {
        // Mahir 6.9: the levels of one kitchen.
        setFieldErrors({ kitchens: { [err.details.location_id]: { max_qty: ITEM_LEVEL_ERRORS.INVALID_ITEM_LEVELS![1] } } });
        setServerError('Please fix the highlighted fields.');
      } else if (err instanceof ApiError && (err.code === 'LOCATION_INACTIVE' || err.code === 'LOCATION_NOT_FOUND')) {
        // Mahir 6.9: a kitchen was switched off, or left this user's reach, while the form was open.
        setServerError('Is dauran koi kitchen band ho gaya. Item dobara kholen aur levels phir likhein. Kuch save nahi hua.');
      } else if (err instanceof ApiError && ITEM_LEVEL_ERRORS[err.code]) {
        // Mahir 4.1 (contract 5.2): shown on the Qeemat aur levels field.
        const [field, text] = ITEM_LEVEL_ERRORS[err.code]!;
        setFieldErrors({ [field]: text });
        setServerError('Please fix the highlighted fields.');
      } else if (err instanceof ApiError) {
        setServerError(describeItemError(err));
      } else {
        setServerError('Something went wrong.');
      }
    } finally {
      if (activeTokenRef.current === token) setSubmitting(false);
    }
  }

  return (
    <Card title={mode === 'create' ? 'New item' : `Edit ${item?.item_code}`} className={FORM_WIDTH}>
      {mode === 'create' || (mode === 'edit' && loadStatus === 'loaded') ? (
        <ItemForm
          key={mode === 'create' ? 'create' : id}
          mode={mode}
          initialValues={mode === 'create' ? undefined : item}
          submitting={submitting}
          serverError={serverError}
          serverFieldErrors={fieldErrors}
          onSubmit={values => void handleSubmit(values)}
          canSetKitchenApproval={can('item.edit')}
          savedItem={mode === 'edit' ? item : undefined}
          canEditLevels={can('item.edit')}
          canViewCost={can('item.cost.view')}
          canViewRates={can('purchase.view')}
          onCancel={() => navigate('/items')}
        />
      ) : null}
    </Card>
  );
}
