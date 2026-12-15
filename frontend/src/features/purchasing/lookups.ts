import { useEffect, useState } from 'react';
import { listUoms } from '../catalog-settings/uom/api';
import type { Uom } from '../catalog-settings/uom/types';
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
