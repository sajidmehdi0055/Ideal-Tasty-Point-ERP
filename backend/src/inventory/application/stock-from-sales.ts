import type { PoolClient } from 'pg';
import { z } from 'zod';
import { RECIPE_ORDER_TYPES, type RecipeOrderType } from '../domain/recipe.js';
import { PgStockFromSales } from '../persistence/pg-stock-from-sales.js';

/**
 * The stock-from-sales write contract (docs/engineering/pos-6-contract.md 5,
 * rcp-1-prd-0-contract.md 9): the only way a sale changes stock. Owner:
 * Inventory; caller: POS, always inside its own Ready / take-back
 * transaction (`tx`), after POS locked its order, tickets and lines and
 * before it publishes live rows (2.4). Never refuses for missing stock
 * (ADR-0025). No figure goes back to POS (C.0.4): POS never puts a result in
 * an HTTP answer or a live row.
 */

/** Who caused the movement: the department screen, or the cashier confirming a hand-over before Ready (R-39). */
export interface SaleActor { userId: string; sessionId: string | null }

/** Which action caused the Ready (rule 8): READY / SPARE on a department screen, HANDOVER at Done or a rider hand-over. */
export type SaleCause = 'READY' | 'SPARE' | 'HANDOVER';

export interface SaleConsumeInput {
  branchId: string;
  /** pos_order_line.id (an ITEM line or a deal PART line; a deal parent line is never passed). */
  orderLineId: string;
  /** The line's ready_seq after this Ready. */
  readySeq: number;
  /** The stock link of the line's department now (pos_department.stock_location_id). */
  locationId: string | null;
  menuItemSizeId: string;
  /** Mahir 5.1: the order's order_type; only recipe lines for all types or naming this one are deducted (size and add-ons). */
  orderType: RecipeOrderType;
  /** Per one unit of the line. */
  addons: { addonId: string; quantity: number }[];
  /** The line's quantity left at this Ready (quantity − cancelled), 1 … 999. */
  quantity: number;
  /** Set exactly when cause is SPARE: the spare and the cancelled line it came from. */
  fromSpare?: { spareId: string; sourceOrderLineId: string };
  actor: SaleActor;
  cause: SaleCause;
}

export type SaleConsumeResult =
  | { status: 'DEDUCTED'; consumptionId: string; recipeVersionIds: string[]; movementCount: number; missing: { kind: 'ADDON'; id: string }[] }
  | { status: 'FROM_SPARE'; consumptionId: string; sourceConsumptionId: string }
  | { status: 'NO_RECIPE'; consumptionId: string; missing: { kind: 'SIZE' | 'ADDON'; id: string }[] }
  | { status: 'NO_LOCATION'; consumptionId: string }
  | { status: 'ALREADY_DONE'; consumptionId: string };

export interface SaleTakeBackInput {
  branchId: string;
  orderLineId: string;
  /** The Ready being taken back (a recall keeps ready_seq). */
  readySeq: number;
  actor: SaleActor;
}

export type SaleTakeBackResult =
  | { status: 'REVERSED'; consumptionId: string; movementCount: number }
  | { status: 'ALREADY_REVERSED' | 'NOTHING_TO_REVERSE'; consumptionId: string | null };

export interface StockFromSales {
  consumeOnReady(tx: PoolClient, input: SaleConsumeInput): Promise<SaleConsumeResult>;
  reverseOnTakeBack(tx: PoolClient, input: SaleTakeBackInput): Promise<SaleTakeBackResult>;
  /** The same for every Ready line of one transaction: results in input order, one sorted set of locks (2.4). */
  consumeOnReadyBatch(tx: PoolClient, inputs: SaleConsumeInput[]): Promise<SaleConsumeResult[]>;
  reverseOnTakeBackBatch(tx: PoolClient, inputs: SaleTakeBackInput[]): Promise<SaleTakeBackResult[]>;
}

/** Contract 17.1 (MAJOR-1): above POS's real maximum (200 lines a request, rider hand-over of up to 10 orders). */
export const SALE_BATCH_MAX = 2000;

const uuid = z.uuid();
const actorSchema = z.object({ userId: uuid, sessionId: uuid.nullable() }).strict();
const consumeSchema = z.object({
  branchId: z.string().trim().min(1),
  orderLineId: uuid,
  readySeq: z.number().int().min(1),
  locationId: uuid.nullable(),
  menuItemSizeId: uuid,
  orderType: z.enum(RECIPE_ORDER_TYPES),
  addons: z.array(z.object({ addonId: uuid, quantity: z.number().int().min(1).max(99) }).strict()).max(49),
  quantity: z.number().int().min(1).max(999),
  fromSpare: z.object({ spareId: uuid, sourceOrderLineId: uuid }).strict().optional(),
  actor: actorSchema,
  cause: z.enum(['READY', 'SPARE', 'HANDOVER']),
}).strict().refine(input => (input.cause === 'SPARE') === (input.fromSpare !== undefined), 'fromSpare is set exactly for cause SPARE')
  .refine(input => new Set(input.addons.map(addon => addon.addonId)).size === input.addons.length, 'an add-on is named once');
const takeBackSchema = z.object({ branchId: z.string().trim().min(1), orderLineId: uuid, readySeq: z.number().int().min(1), actor: actorSchema }).strict();

/** One batch: 1 … 2 000 inputs of one branch and one actor, each line once (an invalid batch is a programming error: 500). */
function checkBatch<T extends { branchId: string; orderLineId: string; actor: SaleActor }>(schema: z.ZodType<T>, inputs: T[]): T[] {
  if (inputs.length > SALE_BATCH_MAX) throw new Error(`StockFromSales: at most ${SALE_BATCH_MAX} inputs per call (${inputs.length})`);
  const parsed = inputs.map(input => schema.parse(input));
  const first = parsed[0];
  if (first && parsed.some(input => input.branchId !== first.branchId || input.actor.userId !== first.actor.userId
    || input.actor.sessionId !== first.actor.sessionId)) {
    throw new Error('StockFromSales: every input of one call has the same branch and actor');
  }
  if (new Set(parsed.map(input => input.orderLineId)).size !== parsed.length) throw new Error('StockFromSales: an order line is named once per call');
  return parsed;
}

export const validateConsumeBatch = (inputs: SaleConsumeInput[]): SaleConsumeInput[] =>
  checkBatch(consumeSchema as unknown as z.ZodType<SaleConsumeInput>, inputs);
export const validateTakeBackBatch = (inputs: SaleTakeBackInput[]): SaleTakeBackInput[] =>
  checkBatch(takeBackSchema as unknown as z.ZodType<SaleTakeBackInput>, inputs);

/** Stateless; no pool (always the caller's transaction). */
export function createStockFromSales(): StockFromSales {
  return new PgStockFromSales();
}
