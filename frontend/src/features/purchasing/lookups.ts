import { useEffect, useMemo, useState } from 'react';
import { listUoms } from '../catalog-settings/uom/api';
import type { Uom } from '../catalog-settings/uom/types';
import { getItem, listItems } from '../items/api';
import type { Item } from '../items/types';
import { describeStockError } from '../stock/format';
import { listBrands, listPackVariants, listSuppliers } from './api';
import { packSizeLabel } from './format';
import type { Brand, PackVariant, Supplier } from './types';

/**
 * Purchase records and PO lines carry only ids (item, brand, pack variant,
 * supplier). These hooks read the existing master lists once so the screens
 * can show names. Nothing here is a business rule.
 */

export type LoadState<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; data: T };

/**
 * `GET /suppliers` (supplier.view — required by purchase.view and po.view).
 * `wanted: false` reads nothing yet (e.g. until a dialog that needs it opens).
 */
export function useSuppliers(wanted = true): { state: LoadState<Supplier[]>; retry: () => void } {
  const [state, setState] = useState<LoadState<Supplier[]>>({ status: 'loading' });
  const [token, setToken] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    let ignore = false;
    async function load() {
      setState({ status: 'loading' });
      try {
        const data = await listSuppliers();
        if (!ignore) setState({ status: 'live', data });
      } catch (error) {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [token, wanted]);
  return { state, retry: () => setToken(value => value + 1) };
}

export interface PackCatalog {
  packs: PackVariant[];
  packsById: Map<string, PackVariant>;
  brandsById: Map<string, Brand>;
  uomsById: Map<string, Uom>;
}

export type CatalogState = { status: 'not-allowed' } | LoadState<PackCatalog>;

/**
 * Pack variants + brands + units, needed to name and choose a brand/pack.
 * Only read with `pack_variant.view` (which itself requires brand.view and
 * uom.view, ADR-0015); otherwise `not-allowed` and nothing is requested.
 */
export function usePackCatalog(allowed: boolean): { state: CatalogState; retry: () => void } {
  const [state, setState] = useState<LoadState<PackCatalog>>({ status: 'loading' });
  const [token, setToken] = useState(0);
  useEffect(() => {
    if (!allowed) return;
    let ignore = false;
    async function load() {
      setState({ status: 'loading' });
      try {
        const [packs, brands, uoms] = await Promise.all([listPackVariants(), listBrands(), listUoms()]);
        if (ignore) return;
        setState({
          status: 'live',
          data: {
            packs,
            packsById: new Map(packs.map(pack => [pack.id, pack])),
            brandsById: new Map(brands.map(brand => [brand.id, brand])),
            uomsById: new Map(uoms.map(uom => [uom.id, uom])),
          },
        });
      } catch (error) {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [allowed, token]);
  return { state: allowed ? state : { status: 'not-allowed' }, retry: () => setToken(value => value + 1) };
}

export interface PackOption {
  pack: PackVariant;
  brandName: string;
  sizeLabel: string;
  /** "Guard · BAG of 25 kg" */
  label: string;
}

export function describePackVariant(catalog: PackCatalog, pack: PackVariant, baseUom: string | undefined): PackOption {
  const brandName = catalog.brandsById.get(pack.brand_id)?.name ?? 'Unknown brand';
  const uomName = catalog.uomsById.get(pack.pack_uom_id)?.name ?? 'Pack';
  const sizeLabel = packSizeLabel(uomName, pack.conversion_factor, baseUom);
  return { pack, brandName, sizeLabel, label: `${brandName} · ${sizeLabel}` };
}

/**
 * True when a new record may use this pack variant (ADR-0016 D-02): the pack
 * variant, its brand and its pack unit are all active. A brand or unit missing
 * from the catalog counts as not usable.
 */
export function isPackUsable(catalog: PackCatalog, pack: PackVariant): boolean {
  return (
    pack.active &&
    catalog.brandsById.get(pack.brand_id)?.active === true &&
    catalog.uomsById.get(pack.pack_uom_id)?.active === true
  );
}

/**
 * Brand/pack choices for one item, in the server's order. `activeOnly` offers
 * nothing for an inactive item and drops pack variants whose variant, brand or
 * pack unit is inactive (the server answers 409 PACK_VARIANT_INACTIVE,
 * BRAND_INACTIVE or UOM_INACTIVE, ADR-0016 D-02).
 */
export function packOptionsFor(
  catalog: PackCatalog,
  item: Pick<Item, 'id' | 'base_uom' | 'active'>,
  activeOnly: boolean,
): PackOption[] {
  if (activeOnly && !item.active) return [];
  return catalog.packs
    .filter(pack => pack.item_id === item.id && (!activeOnly || isPackUsable(catalog, pack)))
    .map(pack => describePackVariant(catalog, pack, item.base_uom));
}

/** Server page cap for `GET /items` (INV-ITEM-LIST-001: limit 1–500). */
const ITEM_LOOKUP_LIMIT = 500;

/**
 * Items by id for the ids on screen: one `GET /items?limit=500`, then
 * `GET /items/:id` for any id that page did not include (large catalogs).
 * An id that cannot be read stays missing and the screen shows a fallback.
 */
export function useItemsById(ids: readonly string[]): { items: Map<string, Item>; status: 'loading' | 'error' | 'live' } {
  const key = useMemo(() => [...new Set(ids)].sort().join(','), [ids]);
  const [answer, setAnswer] = useState<{ key: string; items: Map<string, Item>; failed: boolean } | null>(null);

  useEffect(() => {
    if (!key) return;
    let ignore = false;
    const wanted = key.split(',');
    async function load() {
      const items = new Map<string, Item>();
      let failed = false;
      try {
        const page = await listItems({ limit: ITEM_LOOKUP_LIMIT });
        for (const item of page.items) items.set(item.id, item);
      } catch {
        failed = true;
      }
      const missing = wanted.filter(id => !items.has(id));
      if (!failed && missing.length > 0) {
        const found = await Promise.all(missing.map(id => getItem(id).catch(() => null)));
        for (const item of found) if (item) items.set(item.id, item);
      }
      if (!ignore) setAnswer({ key, items, failed });
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [key]);

  if (!key) return { items: new Map(), status: 'live' };
  if (!answer || answer.key !== key) return { items: answer?.items ?? new Map(), status: 'loading' };
  return { items: answer.items, status: answer.failed ? 'error' : 'live' };
}
