import { apiClient, downloadCsv } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';
import type { CancellationsFilters, CancellationsReport, DiscountsFilters, DiscountsReport } from './cancel-discount-types';
import type { HoursFilters, HoursReport } from './hour-sales-types';
import type { CategoriesFilters, CategoriesReport, ItemsFilters, ItemsReport } from './item-sales-types';
import type { MenuEngineeringFilters, MenuEngineeringReport } from './menu-engineering-types';
import type { BillsFilters, BillsReport, SaleFilters, SaleReport } from './sales-list-types';
import type { TimingFilters, TimingReport, WaitersReport } from './timing-types';
import type { PackReport, RegistersFilters, RegistersReport, ZReport, ZReportFilters } from './sales-types';

/** Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md 3): the sales reports, `pos.report.view`. */
const BASE = '/api/pos/reports';

export const getZReport = (filters: ZReportFilters) => apiClient.get<ZReport>(`${BASE}/z${queryString({ ...filters })}`);
export const downloadZCsv = (filters: ZReportFilters) => downloadCsv(`${BASE}/z.csv${queryString({ ...filters })}`, 'z-report.csv');
export const getRegisters = (filters: RegistersFilters) => apiClient.get<RegistersReport>(`${BASE}/registers${queryString({ ...filters })}`);
export const downloadRegistersCsv = (filters: RegistersFilters) => downloadCsv(`${BASE}/registers.csv${queryString({ ...filters })}`, 'registers.csv');
/** Without a date: the open day's, else the newest day's. */
export const getPack = (date?: string) => apiClient.get<PackReport>(`${BASE}/pack${queryString({ date })}`);
export const downloadPackCsv = (date: string) => downloadCsv(`${BASE}/pack.csv${queryString({ date })}`, 'day-pack.csv');
/** Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md 3). */
export const getSaleReport = (filters: SaleFilters) => apiClient.get<SaleReport>(`${BASE}/sales${queryString({ ...filters })}`);
export const downloadSaleCsv = (filters: SaleFilters) => downloadCsv(`${BASE}/sales.csv${queryString({ ...filters })}`, 'sale-report.csv');
/** One page of 50, with the total of every page. */
export const getBills = (filters: BillsFilters, cursor: string | null) => apiClient.get<BillsReport>(`${BASE}/bills${queryString({ ...filters, cursor })}`);
export const downloadBillsCsv = (filters: BillsFilters) => downloadCsv(`${BASE}/bills.csv${queryString({ ...filters })}`, 'bills.csv');
/** Mahir 8.3 (docs/engineering/mahir-8.3-item-sale-contract.md 3). */
export const getItems = (filters: ItemsFilters) => apiClient.get<ItemsReport>(`${BASE}/items${queryString({ ...filters })}`);
export const downloadItemsCsv = (filters: ItemsFilters) => downloadCsv(`${BASE}/items.csv${queryString({ ...filters })}`, 'items.csv');
export const getCategories = (filters: CategoriesFilters) => apiClient.get<CategoriesReport>(`${BASE}/categories${queryString({ ...filters })}`);
export const downloadCategoriesCsv = (filters: CategoriesFilters) => downloadCsv(`${BASE}/categories.csv${queryString({ ...filters })}`, 'categories.csv');
/** Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md 3). */
export const getHours = (filters: HoursFilters) => apiClient.get<HoursReport>(`${BASE}/hours${queryString({ ...filters })}`);
export const downloadHoursCsv = (filters: HoursFilters) => downloadCsv(`${BASE}/hours.csv${queryString({ ...filters })}`, 'hours.csv');
/** Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md 3). The list comes fifty a page; its CSV is the whole list. */
export const getTiming = (filters: TimingFilters, cursor: string | null = null) => apiClient.get<TimingReport>(`${BASE}/timing${queryString({ ...filters, cursor })}`);
export const downloadTimingCsv = (filters: TimingFilters) => downloadCsv(`${BASE}/timing.csv${queryString({ ...filters })}`, 'timing.csv');
export const getWaiters = (days: { from: string; to: string }) => apiClient.get<WaitersReport>(`${BASE}/waiters${queryString(days)}`);
export const downloadWaitersCsv = (days: { from: string; to: string }) => downloadCsv(`${BASE}/waiters.csv${queryString(days)}`, 'waiters.csv');
/** Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md 3). The lists come fifty a page; their CSV is the whole list. */
export const getCancellations = (filters: CancellationsFilters, cursor: string | null = null) => apiClient.get<CancellationsReport>(`${BASE}/cancellations${queryString({ ...filters, cursor })}`);
export const downloadCancellationsCsv = (filters: CancellationsFilters) => downloadCsv(`${BASE}/cancellations.csv${queryString({ ...filters })}`, 'cancellations.csv');
export const getDiscounts = (filters: DiscountsFilters, cursor: string | null = null) => apiClient.get<DiscountsReport>(`${BASE}/discounts${queryString({ ...filters, cursor })}`);
export const downloadDiscountsCsv = (filters: DiscountsFilters) => downloadCsv(`${BASE}/discounts.csv${queryString({ ...filters })}`, 'discounts.csv');
/** Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md 4): `pos.report.view` and `item.cost.view`. The CSV is the whole list of the filters. */
export const getMenuEngineering = (filters: MenuEngineeringFilters) => apiClient.get<MenuEngineeringReport>(`${BASE}/menu-engineering${queryString({ ...filters })}`);
export const downloadMenuEngineeringCsv = (filters: MenuEngineeringFilters) => downloadCsv(`${BASE}/menu-engineering.csv${queryString({ ...filters })}`, 'menu-engineering.csv');
