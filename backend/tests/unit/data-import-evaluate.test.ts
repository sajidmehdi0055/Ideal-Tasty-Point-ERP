import { describe, expect, it } from 'vitest';
import { readCsvTable } from '../../src/data-import/domain/csv.js';
import { canonicalDecimal, evaluateRows, exactKey, looseKey, summarise } from '../../src/data-import/domain/evaluate.js';
import { KIND_COLUMNS, type ImportKind, type ImportSnapshot } from '../../src/data-import/domain/kinds.js';
import { importChecksum } from '../../src/data-import/application/import-service.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const snapshot: ImportSnapshot = {
  units: [
    { id: id(1), name: 'KG', unit_type: 'WEIGHT', active: true },
    { id: id(2), name: 'BAG', unit_type: 'PACKAGING', active: true },
    { id: id(3), name: 'Old Tin', unit_type: 'PACKAGING', active: false },
  ],
  brands: [
    { id: id(10), name: 'Generic / No Brand', active: true },
    { id: id(11), name: 'Zaiqa Masala', active: true },
    { id: id(12), name: 'Closed Brand', active: false },
  ],
  suppliers: [{ id: id(20), name: 'Akbari Traders', active: true }],
  locations: [
    { id: id(30), name: 'Main Store', location_type: 'STORE', parent_id: null, active: true },
    { id: id(31), name: 'Main Store Freezer', location_type: 'FREEZER', parent_id: id(30), active: true },
    { id: id(32), name: 'Old Store', location_type: 'STORE', parent_id: null, active: false },
  ],
  items: [
    { id: id(40), item_code: 'ITM-000001', item_name: 'Basmati Rice', active: true },
    { id: id(41), item_code: 'ITM-000002', item_name: 'Sugar', active: true },
    { id: id(42), item_code: 'ITM-000003', item_name: 'Sugar', active: true },
    { id: id(43), item_code: 'ITM-000004', item_name: 'Old Item', active: false },
  ],
  packVariants: [{ id: id(50), item_id: id(40), brand_id: id(10), pack_uom_id: id(2), conversion_factor: '25.000000' }],
  stockPairs: [
    { item_id: id(40), location_id: id(30), has_opening: true },
    { item_id: id(40), location_id: id(31), has_opening: false },
  ],
};

function run(kind: ImportKind, csv: string, state: ImportSnapshot = snapshot) {
  return evaluateRows(kind, readCsvTable(csv, KIND_COLUMNS[kind]), state);
}
const statuses = (kind: ImportKind, csv: string) => run(kind, csv).map(row => row.status);

describe('name keys', () => {
  it('exact key matches the database unique indexes (trim, lower case)', () => {
    expect(exactKey('  Basmati Rice ')).toBe('basmati rice');
    expect(exactKey('ہرا دھنیا')).toBe('ہرا دھنیا');
  });
  it('loose key ignores case, spaces and punctuation, and folds Unicode forms', () => {
    expect(looseKey('Basmati  Rice')).toBe(looseKey('basmati-rice.'));
    expect(looseKey('K.G.')).toBe(looseKey('kg'));
    expect(looseKey('ہرا دھنیا')).toBe(looseKey('ہرادھنیا'));
    // Arabic presentation form (U+FEFB) folds to the plain letters under NFKC.
    expect(looseKey('\uFEFB')).toBe(looseKey('\u0644\u0627'));
    expect(looseKey('Rice')).not.toBe(looseKey('چاول'));
  });
  it('canonical decimals compare NUMERIC values as text', () => {
    expect(canonicalDecimal('25.000000')).toBe('25');
    expect(canonicalDecimal('025.50')).toBe('25.5');
    expect(canonicalDecimal('0.050')).toBe('0.05');
    expect(canonicalDecimal('0')).toBe('0');
  });
});

describe('row statuses', () => {
  it('units: NEW, ALREADY_EXISTS (any case), DUPLICATE_IN_FILE, POSSIBLE_DUPLICATE, ERROR', () => {
    const rows = run('units', 'name,unit_type\nDOZEN,count\nkg,WEIGHT\ndozen,COUNT\nK.G.,WEIGHT\nTRAY,BOX\nDo-zen,COUNT\n');
    expect(rows.map(r => [r.row, r.status])).toEqual([
      [2, 'NEW'], [3, 'ALREADY_EXISTS'], [4, 'DUPLICATE_IN_FILE'], [5, 'POSSIBLE_DUPLICATE'], [6, 'ERROR'], [7, 'POSSIBLE_DUPLICATE'],
    ]);
    expect(rows[0]!.command).toEqual({ kind: 'units', body: { name: 'DOZEN', unit_type: 'COUNT' } });
    expect(rows[1]!.issues).toEqual([{ field: 'name', message: 'Already exists: "KG"' }]);
    expect(rows[2]!.issues).toEqual([{ field: 'name', message: 'Same as row 2' }]);
    expect(rows[3]!.issues[0]!.message).toMatch(/Looks like the existing "KG"/);
    expect(rows[4]!.issues[0]!.field).toBe('unit_type');
    expect(rows[5]!.issues[0]!.message).toMatch(/Looks like row 2/);
    expect(rows[4]!.command).toBeUndefined();
  });

  it('an existing or duplicate row is skipped even if its other values are wrong (never overwritten)', () => {
    expect(statuses('units', 'name,unit_type\nKG,NOT_A_TYPE\nX,COUNT\nx,NOPE\n')).toEqual(['ALREADY_EXISTS', 'NEW', 'DUPLICATE_IN_FILE']);
  });

  it('reports missing required values and a wrong number of values as ERROR', () => {
    const rows = run('suppliers', 'name,contact,type\n,0300,CASH\nA,,\nB,x\n');
    expect(rows.map(r => r.status)).toEqual(['ERROR', 'ERROR', 'ERROR']);
    expect(rows[0]!.issues).toEqual([{ field: 'name', message: 'A value is required' }]);
    expect(rows[1]!.issues).toEqual([{ field: 'type', message: 'A value is required' }]);
    expect(rows[2]!.issues[0]).toMatchObject({ field: null });
  });

  it('suppliers: optional contact, type in any case, POSSIBLE_DUPLICATE against the database', () => {
    const rows = run('suppliers', 'name,contact,type\nNew Supplier,,credit\nAkbari-Traders,0300-0000001,CASH\n');
    expect(rows.map(r => r.status)).toEqual(['NEW', 'POSSIBLE_DUPLICATE']);
    expect(rows[0]!.command).toEqual({ kind: 'suppliers', body: { name: 'New Supplier', type: 'CREDIT' } });
  });

  it('brands: Urdu names, existing Generic / No Brand', () => {
    const rows = run('brands', 'name\nمہک مصالحہ\nGeneric / No Brand\nمہک  مصالحہ\n');
    expect(rows.map(r => r.status)).toEqual(['NEW', 'ALREADY_EXISTS', 'POSSIBLE_DUPLICATE']);
  });

  it('locations: parent in the database or on an earlier row; freezer rules from the screen schema', () => {
    const rows = run('locations', [
      'name,location_type,parent',
      'Second Store,STORE,',
      'Second Store Freezer,FREEZER,Second Store',
      'Main Freezer 2,freezer,main store',
      'Lonely Freezer,FREEZER,',
      'Kitchen,KITCHEN,Main Store',
      'Bad Parent,FREEZER,Main Store Freezer',
      'Ghost,FREEZER,Nowhere',
      'Under Old,FREEZER,Old Store',
      'Too Early,FREEZER,Later Store',
      'Later Store,STORE,',
    ].join('\n'));
    expect(rows.map(r => [r.row, r.status])).toEqual([
      [2, 'NEW'], [3, 'NEW'], [4, 'NEW'], [5, 'ERROR'], [6, 'ERROR'], [7, 'ERROR'], [8, 'ERROR'], [9, 'ERROR'], [10, 'ERROR'], [11, 'NEW'],
    ]);
    expect(rows[1]!.command).toEqual({ kind: 'locations', body: { name: 'Second Store Freezer', location_type: 'FREEZER' }, parent: { row: 2 } });
    expect(rows[2]!.command).toMatchObject({ parent: { id: id(30) } });
    expect(rows[3]!.issues[0]!.field).toBe('parent');
    expect(rows[4]!.issues[0]!.field).toBe('parent');
    expect(rows[5]!.issues[0]!.message).toMatch(/is a freezer/);
    expect(rows[6]!.issues[0]!.message).toMatch(/Unknown location "Nowhere"/);
    expect(rows[7]!.issues[0]!.message).toBe('Location "Old Store" is inactive');
    expect(rows[8]!.issues[0]!.message).toMatch(/earlier row/);
  });

  it('locations: a freezer under a parent row that has errors is an error', () => {
    const rows = run('locations', 'name,location_type,parent\nBad,SHED,\nF,FREEZER,Bad\n');
    expect(rows.map(r => r.status)).toEqual(['ERROR', 'ERROR']);
    expect(rows[1]!.issues[0]!.message).toMatch(/row 2\) has errors/);
  });

  it('items: unit must exist and be active; duplicate names in the database count as existing', () => {
    const rows = run('items', [
      'item_name,primary_item_type,base_uom,brand',
      'Mutton,raw_material,kg,Generic / No Brand',
      'sugar,RAW_MATERIAL,KG,Generic / No Brand',
      'Daal,RAW_MATERIAL,LITRE,Generic / No Brand',
      'Old,RAW_MATERIAL,Old Tin,Generic / No Brand',
      'Thing,SNACK,KG,Generic / No Brand',
      'Basmati-Rice,RAW_MATERIAL,KG,Generic / No Brand',
    ].join('\n'));
    expect(rows.map(r => r.status)).toEqual(['NEW', 'ALREADY_EXISTS', 'ERROR', 'ERROR', 'ERROR', 'POSSIBLE_DUPLICATE']);
    expect(rows[0]!.command).toEqual({ kind: 'items', body: { item_name: 'Mutton', primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' } });
    expect(rows[1]!.issues[0]!.message).toBe('Already exists: ITM-000002 "Sugar", ITM-000003 "Sugar"');
    expect(rows[2]!.issues).toEqual([{ field: 'base_uom', message: 'Unknown unit "LITRE"' }]);
    expect(rows[3]!.issues).toEqual([{ field: 'base_uom', message: 'Unit "Old Tin" is inactive' }]);
    expect(rows[4]!.issues[0]!.field).toBe('primary_item_type');
  });

  it('pack variants: references by item name or code, brand and unit name; existing combination; inactive references', () => {
    const rows = run('pack_variants', [
      'item,brand,pack_unit,conversion_factor',
      'Basmati Rice,Generic / No Brand,BAG,25.0',
      'itm-000001,Zaiqa Masala,bag,0.5',
      'ITM-000001,zaiqa masala,BAG,0.50',
      'Sugar,Generic / No Brand,BAG,50',
      'ITM-000002,Generic / No Brand,BAG,50',
      'Basmati Rice,Closed Brand,BAG,10',
      'Old Item,Generic / No Brand,Old Tin,10',
      'Basmati Rice,Zaiqa-Masala,BAG,10',
      'Basmati Rice,Generic / No Brand,BAG,-1',
      'ITM-999999,Generic / No Brand,BAG,1',
    ].join('\n'));
    expect(rows.map(r => r.status)).toEqual([
      'ALREADY_EXISTS', 'NEW', 'DUPLICATE_IN_FILE', 'ERROR', 'NEW', 'ERROR', 'ERROR', 'ERROR', 'ERROR', 'ERROR',
    ]);
    expect(rows[1]!.command).toEqual({ kind: 'pack_variants', body: { item_id: id(40), brand_id: id(11), pack_uom_id: id(2), conversion_factor: '0.5' } });
    expect(rows[3]!.issues[0]!.message).toMatch(/Several items are named "Sugar" \(ITM-000002, ITM-000003\); use the item code/);
    expect(rows[5]!.issues).toEqual([{ field: 'brand', message: 'Brand "Closed Brand" is inactive' }]);
    expect(rows[6]!.issues.map(i => i.field)).toEqual(['item', 'pack_unit']);
    expect(rows[7]!.issues[0]!.message).toBe('Unknown brand "Zaiqa-Masala" (did you mean "Zaiqa Masala"?)');
    expect(rows[8]!.issues[0]!.field).toBe('conversion_factor');
    expect(rows[9]!.issues[0]!.message).toBe('Unknown item code "ITM-999999"');
  });

  it('opening stock: once per item + location (ADR-0008), first entry only, active references', () => {
    const rows = run('opening_stock', [
      'item,location,quantity',
      'Basmati Rice,Main Store,10',
      'Basmati Rice,Main Store Freezer,5',
      'ITM-000002,Main Store,12.5',
      'ITM-000002,main store,3',
      'ITM-000004,Main Store,1',
      'ITM-000002,Old Store,1',
      'ITM-000003,Main Store,0',
      'ITM-000003,Main Store Freezer,1.1234567',
    ].join('\n'));
    expect(rows.map(r => r.status)).toEqual(['ALREADY_EXISTS', 'ERROR', 'NEW', 'DUPLICATE_IN_FILE', 'ERROR', 'ERROR', 'ERROR', 'ERROR']);
    expect(rows[1]!.issues[0]!.message).toMatch(/opening stock must be the first entry/);
    expect(rows[2]!.command).toEqual({ kind: 'opening_stock', body: { item_id: id(41), location_id: id(30), quantity: '12.5' } });
    expect(rows[4]!.issues[0]!.message).toMatch(/is inactive/);
    expect(rows[5]!.issues[0]!.message).toBe('Location "Old Store" is inactive');
    expect(rows[6]!.issues[0]!.field).toBe('quantity');
    expect(rows[7]!.issues[0]!.field).toBe('quantity');
  });

  it('summarises counts per status', () => {
    const rows = run('units', 'name,unit_type\nA,COUNT\nkg,WEIGHT\na,COUNT\nK G,WEIGHT\nB,X\n');
    expect(summarise(rows)).toEqual({ total: 5, new: 1, already_exists: 1, duplicate_in_file: 1, possible_duplicate: 1, error: 1, update: 0, unchanged: 0 });
  });
});

describe('preview checksum', () => {
  const base = importChecksum('brands', 'branch-a', 'f'.repeat(64), snapshot);

  it('is stable for the same file and the same state', () => {
    expect(importChecksum('brands', 'branch-a', 'f'.repeat(64), structuredClone(snapshot))).toBe(base);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes with the file, the kind, the branch or the relevant state', () => {
    expect(importChecksum('brands', 'branch-a', 'e'.repeat(64), snapshot)).not.toBe(base);
    expect(importChecksum('units', 'branch-a', 'f'.repeat(64), snapshot)).not.toBe(base);
    expect(importChecksum('brands', 'branch-b', 'f'.repeat(64), snapshot)).not.toBe(base);
    const deactivated = { ...snapshot, brands: snapshot.brands!.map(b => (b.id === id(11) ? { ...b, active: false } : b)) };
    expect(importChecksum('brands', 'branch-a', 'f'.repeat(64), deactivated)).not.toBe(base);
  });

  it('ignores state the kind does not depend on', () => {
    expect(importChecksum('brands', 'branch-a', 'f'.repeat(64), { ...snapshot, items: [] })).toBe(base);
  });
});
