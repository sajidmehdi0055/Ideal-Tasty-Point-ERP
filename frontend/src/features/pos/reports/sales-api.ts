import { apiClient, downloadCsv } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';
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
