/**
 * The `posOrder` chunk (docs/engineering/pos-2-contract.md 11.1): the Counter
 * (`/pos`) and the business days list (`/pos/days`); POS-3 (pos-3-contract
 * 13.1) adds My shift (`/pos/shift`), the pay dialog and the receipts. Loaded lazily by
 * app/routes.ts; nothing in the shell imports it statically.
 */
export { PosPage } from './PosPage';
export { DaysPage } from './DaysPage';
export { MyShiftPage } from '../pay/MyShiftPage';
