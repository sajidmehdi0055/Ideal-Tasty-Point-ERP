import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatQuantity } from '../../../lib/format';
import { listUoms } from '../../catalog-settings/uom/api';
import type { Uom } from '../../catalog-settings/uom/types';
import type { Item } from '../../items/types';
import { describeStockError } from '../format';
import { listBrands, listPackVariants } from './api';
import type { Brand, PackVariant } from './types';

export type PackLookupState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  /** No pack_variant.view (ADR-0015): nothing is requested. */
  | { status: 'not-allowed' }
  | { status: 'live'; packs: PackVariant[]; brands: Map<string, Brand>; uoms: Map<string, Uom> };

/**
 * Pack variants with their brand and pack unit names, for the receive-goods
 * lines and the receipt detail. `pack_variant.view` requires `brand.view` and
 * `uom.view` (ADR-0015), so one permission decides all three reads.
 */
export function usePackLookup(allowed: boolean) {
  const [loaded, setState] = useState<PackLookupState>({ status: 'loading' });
  // `allowed` may turn true later (read only when the receive form first opens, ADR-0021 batch 2).
  const state = useMemo<PackLookupState>(() => (allowed ? loaded : { status: 'not-allowed' }), [allowed, loaded]);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!allowed) return;
    let ignore = false;
    Promise.all([listPackVariants(), listBrands(), listUoms()])
      .then(([packs, brands, uoms]) => {
        if (ignore) return;
        setState({
          status: 'live',
          packs,
          brands: new Map(brands.map(brand => [brand.id, brand])),
          uoms: new Map(uoms.map(uom => [uom.id, uom])),
        });
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [allowed, retry]);

  const byId = useMemo(
    () => new Map(state.status === 'live' ? state.packs.map(pack => [pack.id, pack]) : []),
    [state],
  );

  /**
   * Pack variants of one active item that can be received: the variant, its
   * brand and its pack unit are all active (otherwise 409
   * PACK_VARIANT_INACTIVE / BRAND_INACTIVE / UOM_INACTIVE, ADR-0016 D-02).
   */
  const activePacksFor = useCallback(
    (item: Pick<Item, 'id' | 'active'>) => {
      if (state.status !== 'live' || !item.active) return [];
      return state.packs.filter(
        pack =>
          pack.item_id === item.id &&
          pack.active &&
          state.brands.get(pack.brand_id)?.active === true &&
          state.uoms.get(pack.pack_uom_id)?.active === true,
      );
    },
    [state],
  );

  const brandName = useCallback(
    (brandId: string) => (state.status === 'live' ? state.brands.get(brandId)?.name : undefined),
    [state],
  );

  /**
   * "Dalda · Tin of 16 kg" — brand, pack unit and conversion factor in the
   * item's base unit (`unit`, e.g. "kg"; left out while unknown).
   */
  const packLabel = useCallback(
    (packId: string, unit = ''): string => {
      if (state.status !== 'live') return '—';
      const pack = byId.get(packId);
      if (!pack) return 'Pack variant unavailable';
      const brand = state.brands.get(pack.brand_id)?.name ?? 'Unknown brand';
      const packUnit = state.uoms.get(pack.pack_uom_id)?.name ?? 'Pack';
      return `${brand} · ${packUnit} of ${formatQuantity(pack.conversion_factor).text}${unit ? ` ${unit}` : ''}`;
    },
    [state, byId],
  );

  const retryLoad = useCallback(() => {
    setState({ status: 'loading' });
    setRetry(token => token + 1);
  }, []);

  return { state, activePacksFor, brandName, packLabel, retry: retryLoad };
}

export type PackLookup = ReturnType<typeof usePackLookup>;
