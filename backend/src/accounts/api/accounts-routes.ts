import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import { sendCsv } from '../../http/send-csv.js';
import { sendPage } from '../../platform/http/paging-reply.js';
import { registerFileRoutes, type FileRouteOptions } from '../../platform/files/file-routes.js';
import { idempotencyKeyOf } from '../../platform/idempotency/idempotency.js';
import type { AccountsService } from '../application/accounts-service.js';

/**
 * Mahir 10.1 to 10.3 (docs/engineering/mahir-10.1-ledger-core-contract.md 7, mahir-10.2-opening-balances-contract.md 9,
 * mahir-10.3-counter-entries-contract.md 8, mahir-10.4-purchase-stock-entries-contract.md 5): /api/accounts. No DELETE anywhere and no PATCH
 * of an entry: an entry is decided or reversed by its own record, never edited. `files` absent (an app without the
 * bill file store): the two file routes are not registered.
 */
export function registerAccountsRoutes(app: FastifyInstance, service: AccountsService, authProvider: AuthContextProvider, files?: FileRouteOptions): void {
  const caller = async (request: FastifyRequest) => requireAuthenticated(await authProvider(request));
  const key = (request: FastifyRequest) => request.headers['idempotency-key'];
  type WithId = { Params: { id: string } };

  app.get('/api/accounts/accounts', async request => service.listAccounts(request.query, await caller(request)));
  app.get('/api/accounts/accounts/export.csv', async (request, reply) => sendCsv(reply, await service.accountsCsv(request.query, await caller(request))));
  app.post('/api/accounts/accounts', async (request, reply) =>
    reply.code(201).send(await service.createAccount(request.body, await caller(request), key(request))));
  app.patch<WithId>('/api/accounts/accounts/:id', async request => service.updateAccount(request.params.id, request.body, await caller(request)));

  app.post('/api/accounts/setup', async (request, reply) => reply.code(201).send(await service.setup(request.body, await caller(request), key(request))));
  app.get('/api/accounts/years', async request => service.years(await caller(request)));
  app.post('/api/accounts/years', async (request, reply) => reply.code(201).send(await service.createYear(request.body, await caller(request), key(request))));
  app.get<WithId>('/api/accounts/months/:id/close-preview', async request => service.closePreview(request.params.id, await caller(request)));
  app.post<WithId>('/api/accounts/months/:id/lock', async request => service.lockMonth(request.params.id, request.body, await caller(request), key(request)));
  app.post<WithId>('/api/accounts/months/:id/reopen', async request => service.reopenMonth(request.params.id, request.body, await caller(request), key(request)));

  app.get('/api/accounts/opening-balances', async request => service.openingBalances(await caller(request)));
  app.get('/api/accounts/opening-balances/preview', async request => service.openingPreview(await caller(request)));
  app.post('/api/accounts/opening-balances', async (request, reply) =>
    reply.code(201).send(await service.saveOpening(request.body, await caller(request), key(request))));

  app.get('/api/accounts/entries', async (request, reply) => sendPage(reply, await service.listEntries(request.query, await caller(request))));
  app.get('/api/accounts/entries/export.csv', async (request, reply) => sendCsv(reply, await service.entriesCsv(request.query, await caller(request))));
  app.get<WithId>('/api/accounts/entries/:id', async request => service.getEntry(request.params.id, await caller(request)));
  app.post('/api/accounts/entries', async (request, reply) => reply.code(201).send(await service.createEntry(request.body, await caller(request), key(request))));
  app.post<WithId>('/api/accounts/entries/:id/decision', async request => service.decide(request.params.id, request.body, await caller(request), key(request)));
  app.post<WithId>('/api/accounts/entries/:id/reversal', async (request, reply) =>
    reply.code(201).send(await service.reverse(request.params.id, request.body, await caller(request), key(request))));

  app.get('/api/accounts/ledger', async request => service.ledger(request.query, await caller(request)));
  app.get('/api/accounts/ledger/export.csv', async (request, reply) => sendCsv(reply, await service.ledgerCsv(request.query, await caller(request))));
  app.get('/api/accounts/trial-balance', async request => service.trialBalance(request.query, await caller(request)));
  app.get('/api/accounts/trial-balance/export.csv', async (request, reply) =>
    sendCsv(reply, await service.trialBalanceCsv(request.query, await caller(request))));

  app.get('/api/accounts/purchase-tax', async request => service.purchaseTax(await caller(request)));
  app.put('/api/accounts/purchase-tax', async request => service.setPurchaseTax(request.body, await caller(request)));
  app.get('/api/accounts/links', async request => service.links(await caller(request)));
  app.put<WithId>('/api/accounts/links/heads/:id', async request => service.setLink('HEAD', request.params.id, request.body, await caller(request)));
  app.put<WithId>('/api/accounts/links/methods/:id', async request => service.setLink('METHOD', request.params.id, request.body, await caller(request)));
  app.get('/api/accounts/to-sort', async request => service.toSort(request.query, await caller(request)));
  app.get('/api/accounts/to-sort/pairs', async request => service.sortPairs(await caller(request)));
  app.get('/api/accounts/to-sort/export.csv', async (request, reply) => sendCsv(reply, await service.toSortCsv(request.query, await caller(request))));
  app.post('/api/accounts/to-sort/entries', async (request, reply) =>
    reply.code(201).send(await service.sortEntry(request.body, await caller(request), key(request))));
  app.get('/api/accounts/checks', async request => service.checks(request.query, await caller(request)));
  app.get('/api/accounts/checks/export.csv', async (request, reply) => sendCsv(reply, await service.checksCsv(request.query, await caller(request))));
  app.post('/api/accounts/posting/run', async request => service.runPosting(request.body, await caller(request), key(request)));

  if (files) {
    registerFileRoutes(app, authProvider, files, {
      uploadPath: '/api/accounts/entries/:id/files',
      downloadPath: '/api/accounts/entries/:id/files/:fileId',
      requireAdd: context => service.requireFileAdd(context),
      requireView: context => service.requireFileView(context),
      requestKey: header => idempotencyKeyOf(header as string | string[] | undefined),
      add: (id, upload, context, onOrphan) => service.addFile(id, upload, context, files.storage, files.minFreeBytes, onOrphan),
      find: (id, fileId, context) => service.file(id, fileId, context),
      documentNumber: file => file.entry_number,
    });
  }
}
