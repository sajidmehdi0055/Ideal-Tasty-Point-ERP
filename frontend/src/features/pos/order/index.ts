/**
 * The `posOrder` chunk (docs/engineering/pos-2-contract.md 11.1): the Counter
 * (`/pos`) and the business days list (`/pos/days`). Loaded lazily by
 * app/routes.ts; nothing in the shell imports it statically.
 */
export { PosPage } from './PosPage';
export { DaysPage } from './DaysPage';
