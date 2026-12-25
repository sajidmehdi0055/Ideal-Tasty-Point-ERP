import { AppError } from '../../errors.js';
import { idSchema } from '../domain/schemas.js';

/** A malformed id is just an unknown record (404, like another branch's). */
function parsed(id: unknown): string | null {
  const result = idSchema.safeParse(id);
  return result.success ? result.data : null;
}

export const orderId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found'); })();
export const billId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'POS_BILL_NOT_FOUND', 'Bill not found'); })();
export const shiftId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'POS_SHIFT_NOT_FOUND', 'Shift not found'); })();
export const customerId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found'); })();
export const addressId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found'); })();
export const customerLevelId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'CUSTOMER_LEVEL_NOT_FOUND', 'Customer level not found'); })();
export const methodId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'PAYMENT_METHOD_NOT_FOUND', 'Payment method not found'); })();
export const creditRequestId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'CREDIT_REQUEST_NOT_FOUND', 'Credit request not found'); })();
export const expenseHeadId = (id: unknown) => parsed(id) ?? (() => { throw new AppError(404, 'EXPENSE_HEAD_NOT_FOUND', 'Expense head not found'); })();
