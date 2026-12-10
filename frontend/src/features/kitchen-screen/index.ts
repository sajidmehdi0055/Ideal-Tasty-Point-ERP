/**
 * The `kds` chunk (pos-2-contract 11.1): the STATION app and the `/kds` page
 * load from this one entry, so both share one lazy chunk.
 * App.tsx loads StationApp from here (features/kitchen-screen/station-gate.tsx);
 * the `/kds` route (added by Frontend-POS with the nav) should use the same
 * entry: `kds: () => import('../features/kitchen-screen')`, `KdsPage: screen('kds', 'KdsPage')`.
 */
export { StationApp } from './StationApp';
export { KdsPage } from './KdsPage';
