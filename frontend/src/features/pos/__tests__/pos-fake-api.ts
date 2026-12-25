import { stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import {
  CAT_DEALS,
  CAT_DRINKS,
  CAT_PIZZA,
  COUNTER_1,
  DEAL,
  DEAL_ROW,
  DEPT_DRINKS,
  DEPT_OFF,
  DEPT_PIZZA,
  EXTRAS,
  PEPSI_ROW,
  PIZZA,
  PIZZA_ROW,
  PRICE_CHEESE,
  PRICE_LARGE,
  PRICE_MEDIUM,
  SAUCES,
  SELLING_MENU,
  TABLE_1,
} from './fixtures';

/**
 * Small in-memory fake of the POS-1 API for tests (contract section 11): the
 * list and record routes answer the typed fixtures with `X-Menu-Version`;
 * `GET /api/pos/menu` answers `ETag` and `304` for a matching If-None-Match.
 * Built on `stubApi`; a test passes `routes` to add or replace handlers.
 * Nothing here is shipped in the app bundle.
 */
export const fake = { version: '58' };

export function posJson(
  body: unknown,
  { status = 200, menuVersion = fake.version, headers = {} }: { status?: number; menuVersion?: string | null; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(menuVersion ? { 'X-Menu-Version': menuVersion } : {}), ...headers },
  });
}

/** An error body in the API's shape, with `X-Menu-Version` like every menu answer. */
export function posError(status: number, error: string, extra: Record<string, unknown> = {}): Response {
  return posJson({ error, message: `${error} message`, ...extra }, { status });
}

export const menuEtag = (version: string) => `W/"pos-menu-1-branch-main-${version}"`;

export function posRoutes(routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/pos/departments': () => posJson([DEPT_PIZZA, DEPT_DRINKS, DEPT_OFF]),
    'GET /api/pos/counters': () => posJson([COUNTER_1], { menuVersion: null }),
    'GET /api/pos/tables': () => posJson([TABLE_1], { menuVersion: null }),
    // Mahir 9.2: the tables page also reads the halls and the waiters' halls.
    'GET /api/pos/halls': () => posJson([], { menuVersion: null }),
    'GET /api/pos/waiters': () => posJson([], { menuVersion: null }),
    'GET /api/pos/menu/categories': () => posJson([CAT_PIZZA, CAT_DEALS, CAT_DRINKS]),
    'GET /api/pos/menu/items': ({ url }) =>
      posJson([PIZZA_ROW, PEPSI_ROW, DEAL_ROW].filter(row => !url.searchParams.get('kind') || row.kind === url.searchParams.get('kind'))),
    'GET /api/pos/menu/items/a1': () => posJson(PIZZA),
    'GET /api/pos/menu/items/de1': () => posJson(DEAL),
    'GET /api/pos/menu/addon-groups': () => posJson([EXTRAS, SAUCES]),
    'GET /api/pos/menu/prices': ({ url }) =>
      posJson(url.searchParams.get('target') === 'ADDON' ? [PRICE_CHEESE] : [PRICE_MEDIUM, PRICE_LARGE]),
    'GET /api/pos/menu': ({ init }) => {
      const etag = menuEtag(fake.version);
      const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
      const sent = (init?.headers as Record<string, string> | undefined)?.['If-None-Match'];
      if (sent === etag) return new Response(null, { status: 304, headers: { ...headers, 'X-Menu-Version': fake.version } });
      return posJson({ ...SELLING_MENU, menu_version: fake.version }, { headers });
    },
    ...routes,
  };
}

/** `stubApi` with the fake POS routes (plus `routes`). */
export function stubPosApi(routes: Record<string, RouteHandler> = {}) {
  return stubApi(posRoutes(routes));
}
