import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import {
  bulkGrid, bulkSave, codeFillPreview, createPriceGroup, menuCheck, MenuService, priceGroupGrid, priceGroups, savePriceGroupPrices, updatePriceGroup,
} from '../application/menu-service.js';
import type { PosRepository } from '../application/pos-repository.js';
import { SetupService } from '../application/setup-service.js';
import type { SetupKind } from '../domain/schemas.js';
import type { Versioned } from '../domain/types.js';

/** The menu version an answer reflects (contract 5.1); on /api/pos/menu/** and the department routes. */
export const MENU_VERSION_HEADER = 'x-menu-version';

type IdParams = { Params: { id: string } };

function versioned<T>(reply: FastifyReply, result: Versioned<T>): T {
  reply.header(MENU_VERSION_HEADER, result.menuVersion);
  return result.value;
}

/**
 * POS-1 routes (docs/engineering/pos-1-contract.md 5.3 – 5.6). No DELETE
 * route: POS records are switched off, never deleted.
 */
export function registerPosRoutes(app: FastifyInstance, repository: PosRepository, authProvider: AuthContextProvider) {
  const setup = new SetupService(repository);
  // One per app: it holds each branch's selling menu in memory (contract 5.3).
  const menu = new MenuService(repository);
  const auth = async (request: FastifyRequest) => requireAuthenticated(await authProvider(request));

  /* Selling menu: own ETag (version), 304, in-memory body; not in ETAG_ROUTES. */
  app.get('/api/pos/menu', async (request, reply) => {
    const answer = await menu.sellingMenu(await auth(request), request.headers['if-none-match']);
    reply.header('etag', answer.etag).header(MENU_VERSION_HEADER, answer.version).header('cache-control', 'private, no-cache');
    if (answer.notModified) return reply.code(304).send();
    return reply.type('application/json; charset=utf-8').send(answer.body);
  });

  /* Departments (menu version), counters, tables, waiters (Mahir 1.4), halls (Mahir 9.2), customer groups (Mahir 9.4) and ready notes (Mahir 1.5) (none). */
  const setupRoutes: [string, SetupKind][] = [
    ['departments', 'DEPARTMENT'], ['counters', 'COUNTER'], ['tables', 'TABLE'], ['waiters', 'WAITER'], ['ready-notes', 'READY_NOTE'],
    ['variants', 'VARIANT'], ['halls', 'HALL'], ['customer-groups', 'CUSTOMER_GROUP'],
  ];
  for (const [path, kind] of setupRoutes) {
    app.get(`/api/pos/${path}`, async (request, reply) => {
      const { page, menuVersion } = await setup.list(kind, request.query, await auth(request));
      if (menuVersion !== null) reply.header(MENU_VERSION_HEADER, menuVersion);
      return sendPage(reply, page);
    });
    app.post(`/api/pos/${path}`, async (request, reply) => {
      const { value, menuVersion } = await setup.create(kind, request.body, await auth(request));
      if (menuVersion !== null) reply.header(MENU_VERSION_HEADER, menuVersion);
      return reply.code(201).send(value);
    });
    app.patch<IdParams>(`/api/pos/${path}/:id`, async (request, reply) => {
      const { value, menuVersion } = await setup.update(kind, request.params.id, request.body, await auth(request));
      if (menuVersion !== null) reply.header(MENU_VERSION_HEADER, menuVersion);
      return value;
    });
  }

  /* Mahir 9.2 (mahir-9.2-halls-bookings-contract.md H-3, H-4): many tables in one save. */
  app.post('/api/pos/tables/bulk', async (request, reply) => reply.code(201).send(await setup.addTables(request.body, await auth(request))));
  app.patch('/api/pos/tables/bulk', async request => setup.changeTables(request.body, await auth(request)));

  /* Mahir 3.1 (D-4): "Link sizes by name" on the Variants page: the count (GET), then the apply (POST). */
  app.get('/api/pos/variants/link-by-name', async request => setup.previewLinkSizes(await auth(request)));
  app.post('/api/pos/variants/link-by-name', async (request, reply) =>
    versioned(reply, await setup.linkSizes(request.body, await auth(request))));

  /* Categories. */
  app.get('/api/pos/menu/categories', async (request, reply) => {
    const { page, menuVersion } = await menu.listCategories(request.query, await auth(request));
    reply.header(MENU_VERSION_HEADER, menuVersion);
    return sendPage(reply, page);
  });
  app.post('/api/pos/menu/categories', async (request, reply) =>
    reply.code(201).send(versioned(reply, await menu.createCategory(request.body, await auth(request)))));
  /* Mahir 3.1 (D-7): the drag order of the Categories list. */
  app.put('/api/pos/menu/categories/order', async (request, reply) =>
    versioned(reply, await menu.reorderCategories(request.body, await auth(request))));
  app.patch<IdParams>('/api/pos/menu/categories/:id', async (request, reply) =>
    versioned(reply, await menu.updateCategory(request.params.id, request.body, await auth(request))));

  /* Items and deals. */
  app.get('/api/pos/menu/items', async (request, reply) => {
    const { page, menuVersion } = await menu.listItems(request.query, await auth(request));
    reply.header(MENU_VERSION_HEADER, menuVersion);
    return sendPage(reply, page);
  });
  app.get<IdParams>('/api/pos/menu/items/:id', async (request, reply) =>
    versioned(reply, await menu.getItem(request.params.id, await auth(request))));
  app.post('/api/pos/menu/items', async (request, reply) =>
    reply.code(201).send(versioned(reply, await menu.createItem(request.body, await auth(request)))));
  app.patch<IdParams>('/api/pos/menu/items/:id', async (request, reply) =>
    versioned(reply, await menu.updateItem(request.params.id, request.body, await auth(request))));
  app.post<IdParams>('/api/pos/menu/items/:id/sizes', async (request, reply) =>
    reply.code(201).send(versioned(reply, await menu.addSize(request.params.id, request.body, await auth(request)))));
  app.patch<{ Params: { id: string; sizeId: string } }>('/api/pos/menu/items/:id/sizes/:sizeId', async (request, reply) =>
    versioned(reply, await menu.updateSize(request.params.id, request.params.sizeId, request.body, await auth(request))));
  app.put<IdParams>('/api/pos/menu/items/:id/addon-groups', async (request, reply) =>
    versioned(reply, await menu.setAddonGroups(request.params.id, request.body, await auth(request))));
  app.put<IdParams>('/api/pos/menu/items/:id/deal-parts', async (request, reply) =>
    versioned(reply, await menu.setDealParts(request.params.id, request.body, await auth(request))));

  /* Add-on groups and add-ons. */
  app.get('/api/pos/menu/addon-groups', async (request, reply) => {
    const { page, menuVersion } = await menu.listAddonGroups(request.query, await auth(request));
    reply.header(MENU_VERSION_HEADER, menuVersion);
    return sendPage(reply, page);
  });
  app.post('/api/pos/menu/addon-groups', async (request, reply) =>
    reply.code(201).send(versioned(reply, await menu.createAddonGroup(request.body, await auth(request)))));
  app.patch<IdParams>('/api/pos/menu/addon-groups/:id', async (request, reply) =>
    versioned(reply, await menu.updateAddonGroup(request.params.id, request.body, await auth(request))));
  app.put<IdParams>('/api/pos/menu/addon-groups/:id/studio', async (request, reply) =>
    versioned(reply, await menu.saveAddonGroupStudio(request.params.id, request.body, await auth(request))));
  app.post<IdParams>('/api/pos/menu/addon-groups/:id/addons', async (request, reply) =>
    reply.code(201).send(versioned(reply, await menu.addAddon(request.params.id, request.body, await auth(request)))));
  app.patch<{ Params: { id: string; addonId: string } }>('/api/pos/menu/addon-groups/:id/addons/:addonId', async (request, reply) =>
    versioned(reply, await menu.updateAddon(request.params.id, request.params.addonId, request.body, await auth(request))));

  /* Prices and price history. */
  app.get('/api/pos/menu/prices', async (request, reply) => {
    const { page, menuVersion } = await menu.listPrices(request.query, await auth(request));
    reply.header(MENU_VERSION_HEADER, menuVersion);
    return sendPage(reply, page);
  });
  app.put('/api/pos/menu/prices', async (request, reply) => {
    const result = await menu.changePrices(request.body, await auth(request));
    reply.header(MENU_VERSION_HEADER, result.menu_version);
    return result;
  });
  app.get('/api/pos/menu/price-history', async (request, reply) => {
    const { page, menuVersion } = await menu.priceHistory(request.query, await auth(request));
    reply.header(MENU_VERSION_HEADER, menuVersion);
    return sendPage(reply, page);
  });

  /* Mahir 3.7: menu export, one CSV file per part (docs/engineering/mahir-3.7-menu-export-import-contract.md E-1). */
  app.get('/api/pos/menu/export.csv', async (request, reply) => {
    const csv = await menu.exportMenu(request.query, await auth(request));
    return reply.header(MENU_VERSION_HEADER, csv.menuVersion).header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${csv.filename}"`).send(csv.body);
  });

  /* Mahir 3.5: menu changes and undo (docs/engineering/mahir-3.5-menu-changes-undo-contract.md). */
  app.get('/api/pos/menu/changes', async (request, reply) => {
    const { page, menuVersion } = await menu.listChanges(request.query, await auth(request));
    reply.header(MENU_VERSION_HEADER, menuVersion);
    return sendPage(reply, page);
  });
  app.post<{ Params: { source: string; id: string } }>('/api/pos/menu/changes/:source/:id/undo', async (request, reply) =>
    versioned(reply, await menu.undoChange(request.params.source, request.params.id, request.body, await auth(request))));

  /* Mahir 3.6a: bulk edit and menu check (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md). */
  app.get('/api/pos/menu/bulk', async (request, reply) => versioned(reply, await bulkGrid(repository, request.query, await auth(request))));
  app.post('/api/pos/menu/bulk', async (request, reply) => versioned(reply, await bulkSave(repository, request.body, await auth(request))));
  app.get('/api/pos/menu/check', async (request, reply) => versioned(reply, await menuCheck(repository, await auth(request))));
  app.get('/api/pos/menu/check/codes', async (request, reply) => versioned(reply, await codeFillPreview(repository, await auth(request))));

  /* Mahir 3.6b: selling price groups (docs/engineering/mahir-3.6b-price-groups-contract.md 3). */
  app.get('/api/pos/menu/price-groups', async (request, reply) => versioned(reply, await priceGroups(repository, await auth(request))));
  app.post('/api/pos/menu/price-groups', async (request, reply) =>
    reply.code(201).send(versioned(reply, await createPriceGroup(repository, request.body, await auth(request)))));
  app.get('/api/pos/menu/price-groups/grid', async (request, reply) =>
    versioned(reply, await priceGroupGrid(repository, request.query, await auth(request))));
  app.put('/api/pos/menu/price-groups/prices', async (request, reply) =>
    versioned(reply, await savePriceGroupPrices(repository, request.body, await auth(request))));
  app.patch<IdParams>('/api/pos/menu/price-groups/:id', async (request, reply) =>
    versioned(reply, await updatePriceGroup(repository, request.params.id, request.body, await auth(request))));
}
