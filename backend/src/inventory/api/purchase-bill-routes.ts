import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import { registerFileRoutes, type FileRouteOptions } from '../../platform/files/file-routes.js';
import {
  requireBillFileAdd, requireBillView, requiredRequestKey, type PurchaseBillService,
} from '../application/purchase-bill-service.js';
import { PURCHASE_BILL_SUMMARY_HEADER } from '../domain/purchase-bill.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';

/**
 * Mahir 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.3, 5.4): the bills list and the bill files.
 * The file routes (upload and download, their limits, checks and error shape) are the shared ones of
 * platform/files/file-routes.ts, moved there unchanged by Mahir 10.1 so that Accounts uses the same code.
 */
export type BillFileRouteOptions = FileRouteOptions;

export function registerPurchaseBillRoutes(
  app: FastifyInstance, service: PurchaseBillService, authProvider: AuthContextProvider, files: BillFileRouteOptions,
): void {
  app.get('/api/inventory/purchase-bills', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { page, summary } = await service.list(request.query, context);
    if (summary) setSummaryHeader(reply, PURCHASE_BILL_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });

  app.get('/api/inventory/purchase-bills/payment-accounts', async request => service.paymentAccounts(requireAuthenticated(await authProvider(request))));

  registerFileRoutes(app, authProvider, files, {
    uploadPath: '/api/inventory/purchase-bills/:id/files',
    downloadPath: '/api/inventory/purchase-bills/:id/files/:fileId',
    requireAdd: requireBillFileAdd,
    requireView: requireBillView,
    requestKey: requiredRequestKey,
    add: (id, upload, context, onOrphan) => service.addFile(id, upload, context, files.storage, files.minFreeBytes, onOrphan),
    find: (id, fileId, context) => service.file(id, fileId, context),
    documentNumber: file => file.gr_number,
  });
}
