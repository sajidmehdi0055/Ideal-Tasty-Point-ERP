import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { fieldOf, UNIQUE_VIOLATION } from '../../platform/pg-errors.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import { readBillContext, settingsFor } from './bill-write.js';
import { brief, readHandoversOfOrders } from './rider-sql.js';

/**
 * mapRiderRace (docs/engineering/pos-4-contract.md 2.2 notes [technical]):
 * the service checks every rule first under its locks; a guard message
 * reaching here is a race the service's reads could not see (the tax setting
 * changed between the read and the FOR SHARE, a rider switched off, the day
 * closing, the drawer emptied by a concurrent cash out) -> the clean 409.
 * A lost unique race -> its 409; a lost Idempotency-Key race -> one retry,
 * which then replays the stored row. Anything else stays a 500.
 */
const RAISED = 'P0001';

export const riderInactive = (name: string) => new AppError(409, 'RIDER_INACTIVE', `${name} is switched off; choose another rider`);
/** The rider guards' refusal (a rider switched off between the read and the row) -> 409 RIDER_INACTIVE. */
export const RIDER_SWITCHED_OFF = /only to an active rider|A planned rider is an active rider/;
export const riderSwitchedOff = () => new AppError(409, 'RIDER_INACTIVE', 'This rider was switched off; choose another rider');


export async function mapRiderRace<T>(pool: Pool, auth: AuthContext, work: () => Promise<T>, context: { orderIds?: string[] } = {}): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      const code = fieldOf(error, 'code');
      if (code === UNIQUE_VIOLATION) {
        const constraint = fieldOf(error, 'constraint');
        if ((constraint === 'pos_rider_slip_request_unique' || constraint === 'pos_rider_settlement_request_unique') && attempt === 0) continue;
        if (constraint === 'pos_rider_handover_one_per_order') {
          const handovers = context.orderIds ? (await readHandoversOfOrders(readerFor(pool), context.orderIds)).map(brief) : [];
          throw new AppError(409, 'ALREADY_HANDED_OVER', 'An order was handed to a rider meanwhile', { handovers });
        }
        if (constraint === 'pos_bill_one_per_order') {
          throw new AppError(409, 'HANDOVER_NOT_OUT', 'An order was received meanwhile at another POS; read the rider again', { handovers: [] });
        }
        throw error;
      }
      if (code !== RAISED) throw error;
      const message = fieldOf(error, 'message') ?? '';
      if (/The tax setting cannot change|records its order's bill of this moment|takes the tax setting of the moment/.test(message)) {
        const settings = (await readBillContext(readerFor(pool), auth.branchId)).settings;
        throw new AppError(409, 'BILL_TOTAL_CHANGED', 'The bill settings changed; check the new total', { bill_settings: settingsFor(settings, auth) });
      }
      if (RIDER_SWITCHED_OFF.test(message)) throw riderSwitchedOff();
      if (/only in the OPEN business day/.test(message)) throw new AppError(409, 'NO_OPEN_DAY', 'The business day was closed; start the day first');
      if (/Change for a rider cannot be more than the cash in the drawer/.test(message)) {
        const drawer = /\(([0-9.-]+)\)/.exec(message)?.[1] ?? null;
        throw new AppError(409, 'CHANGE_EXCEEDS_DRAWER', 'The cash in your drawer changed; the change is more than the drawer', { expected_cash: drawer });
      }
      if (/received by the cashier of an open shift|is paid only in an open shift/.test(message)) {
        throw new AppError(409, 'NO_OPEN_SHIFT', 'Your shift was closed; open your shift to receive');
      }
      throw error;
    }
  }
}
