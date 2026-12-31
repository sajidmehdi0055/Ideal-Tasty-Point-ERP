/**
 * The `posReport` chunk (docs/engineering/pos-5-contract.md 14.1): the day-close report (`/pos/reports/day`).
 * Loaded lazily by app/routes.ts; nothing in the shell imports it statically.
 */
export { DayReportPage } from './DayReportPage';
// Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md): the sales reports.
export { ZReportPage } from './ZReportPage';
export { RegistersPage } from './RegistersPage';
export { DayPackPage } from './DayPackPage';
// Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md).
export { SaleReportPage } from './SaleReportPage';
export { BillWisePage } from './BillWisePage';
// Mahir 8.3 (docs/engineering/mahir-8.3-item-sale-contract.md).
export { ItemSalePage } from './ItemSalePage';
export { CategorySalePage } from './CategorySalePage';
// Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md).
export { HourSalePage } from './HourSalePage';
export { TimingPage } from './TimingPage';
export { WaiterSalePage } from './WaiterSalePage';
// Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md).
export { CancellationsPage } from './CancellationsPage';
export { DiscountsPage } from './DiscountsPage';
// Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md).
export { MenuEngineeringPage } from './MenuEngineeringPage';
