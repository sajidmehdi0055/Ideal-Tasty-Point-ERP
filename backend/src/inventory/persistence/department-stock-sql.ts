import { DEPARTMENT_STOCK_COLUMN_TYPES, DEPARTMENT_STOCK_COLUMNS } from '../domain/issuance.js';

/**
 * Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 2): the one SQL builder of "Department ka stock" (4.3) and
 * "Mera stock" (4.4). Over stock_movement of ONE location, in the item's base unit, signed sums of quantity_delta; period
 * [date_from 00:00, date_to + 1 00:00) Asia/Karachi on created_at. The parameters are SQL placeholders (`$2`): a location
 * uuid and two calendar dates.
 *
 * Yields item_id and the numeric columns opening, received, sold, production_used, wastage, sent_on, adjusted, closing,
 * only for items with a non-zero figure. closing = every movement before the period end = the ledger balance, so
 * opening + received − sold − production_used − wastage − sent_on + adjusted = closing (every type in one column).
 */
export function departmentStockSql(p: { location: string; dateFrom: string; dateTo: string }): string {
  const list = (types: readonly string[]) => types.map(type => `'${type}'`).join(', ');
  const column = (name: keyof typeof DEPARTMENT_STOCK_COLUMN_TYPES) => {
    const { sign, types } = DEPARTMENT_STOCK_COLUMN_TYPES[name];
    const inPeriod = `sm.created_at >= b.start AND sm.movement_type IN (${list(types)})`;
    const filter = name === 'opening' ? `sm.created_at < b.start OR (${inPeriod})` : inPeriod;
    return `COALESCE(${sign < 0 ? '-' : ''}sum(sm.quantity_delta) FILTER (WHERE ${filter}), 0) AS ${name}`;
  };
  const figures = [...DEPARTMENT_STOCK_COLUMNS, 'closing'];
  return `SELECT f.* FROM (
      SELECT sm.item_id,
             ${DEPARTMENT_STOCK_COLUMNS.map(column).join(',\n             ')},
             sum(sm.quantity_delta) AS closing
      FROM stock_movement sm
      CROSS JOIN (SELECT (${p.dateFrom}::date::timestamp AT TIME ZONE 'Asia/Karachi') AS start,
                         ((${p.dateTo}::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi') AS stop) b
      WHERE sm.location_id = ${p.location}::uuid AND sm.created_at < b.stop
      GROUP BY sm.item_id
    ) f
    WHERE ${figures.map(name => `f.${name} <> 0`).join(' OR ')}`;
}
