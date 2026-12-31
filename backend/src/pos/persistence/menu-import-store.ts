import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError } from '../../errors.js';
import type { AuthContext } from '../../auth/context.js';
import { MenuImportRowFailure, type MenuImportApply, type MenuImportPriceChange } from '../domain/menu-import.js';
import { writeSizeUpdate } from './item-store.js';
import { appendMenuAudit } from './menu-audit.js';
import { menuWrite } from './menu-write.js';
import { writePriceChanges } from './price-store.js';

/**
 * Mahir 3.7 menu import (contract I-1): ONE menu write (the menu version raised once) inside the import transaction.
 * Sizes switched on are written before sizes switched off, so a file that moves an item's one active size to another
 * size passes the "last active size" rule of writeSizeUpdate. Then every price change in one writePriceChanges
 * (expected_price = what the preview read; history source IMPORT + batch id), then one IMPORT audit row.
 */
export async function applyMenuImport(pool: Pool, input: MenuImportApply, auth: AuthContext): Promise<void> {
  await menuWrite(pool, auth, async (client, menuVersion) => {
    const sizes = [...input.sizes].sort((a, b) => Number(b.patch.active === true) - Number(a.patch.active === true) || a.row - b.row);
    for (const change of sizes) {
      try {
        await writeSizeUpdate(client, auth, menuVersion, change.item_id, change.size_id, change.patch, null, true, input.batch_id);
      } catch (error) {
        throw new MenuImportRowFailure(change.row, error);
      }
    }
    if (input.prices.length > 0) {
      try {
        await writePriceChanges(client, auth, menuVersion, {
          changes: input.prices.map(change => ({ target: change.target, id: change.id, price: change.price, expected_price: change.expected_price })),
        }, null, input.batch_id);
      } catch (error) {
        throw new MenuImportRowFailure(refusedPriceRow(input.prices, error), error);
      }
    }
    await appendMenuAudit(client, auth, {
      entityType: 'IMPORT', entityId: null, action: 'IMPORT', menuVersion, before: null, importBatchId: input.batch_id,
      after: { import_batch_id: input.batch_id, kind: input.kind, file_name: input.file_name, sizes: input.sizes.length, prices: input.prices.length },
    });
    return null;
  }, { prices: input.prices.length > 0 });
}

/**
 * The file row of the price change writePriceChanges refused (3.7 review): its 404 / 409 name the refused targets
 * (details.targets, first one used) and its 400 names the index into the changes it was given (path ['changes', i]).
 * Only when the error names neither is the first price row reported.
 */
export function refusedPriceRow(prices: readonly MenuImportPriceChange[], error: unknown): number {
  if (error instanceof AppError && Array.isArray(error.details?.targets)) {
    const first = (error.details.targets as unknown[])[0] as { target?: unknown; id?: unknown } | undefined;
    const match = prices.find(change => change.target === first?.target && change.id === first?.id);
    if (match) return match.row;
  }
  if (error instanceof z.ZodError) {
    const [key, index] = error.issues[0]?.path ?? [];
    if (key === 'changes' && typeof index === 'number' && prices[index]) return prices[index].row;
  }
  return prices[0]!.row;
}
