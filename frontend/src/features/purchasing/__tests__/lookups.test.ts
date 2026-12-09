import { describe, expect, it } from 'vitest';
import { packOptionsFor, type PackCatalog } from '../lookups';
import {
  BRANDS,
  OLD_BRAND,
  OLD_UOM,
  PACKS,
  RICE,
  RICE_GENERIC_BAG,
  RICE_GUARD_BAG,
  RICE_GUARD_OLD_UNIT,
  RICE_OLD_BRAND_TIN,
  UOMS,
} from './fixtures';

function catalog(): PackCatalog {
  const packs = [...PACKS, RICE_OLD_BRAND_TIN, RICE_GUARD_OLD_UNIT];
  return {
    packs,
    packsById: new Map(packs.map(pack => [pack.id, pack])),
    brandsById: new Map([...BRANDS, OLD_BRAND].map(brand => [brand.id, brand])),
    uomsById: new Map([...UOMS, OLD_UOM].map(uom => [uom.id, uom])),
  };
}

const ids = (options: ReturnType<typeof packOptionsFor>) => options.map(option => option.pack.id);

describe('packOptionsFor (ADR-0016 D-02)', () => {
  it('for new records offers only packs whose variant, brand and pack unit are active', () => {
    expect(ids(packOptionsFor(catalog(), RICE, true))).toEqual([RICE_GUARD_BAG.id]);
  });

  it('offers nothing for an inactive item', () => {
    expect(packOptionsFor(catalog(), { ...RICE, active: false }, true)).toEqual([]);
  });

  it('offers every pack of the item when activeOnly is off (history views)', () => {
    expect(ids(packOptionsFor(catalog(), { ...RICE, active: false }, false))).toEqual([
      RICE_GUARD_BAG.id,
      RICE_GENERIC_BAG.id,
      RICE_OLD_BRAND_TIN.id,
      RICE_GUARD_OLD_UNIT.id,
    ]);
  });
});
