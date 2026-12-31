/**
 * The `posPay` chunk (docs/engineering/pos-3-contract.md 13.1): Shifts,
 * Customers, Credit approvals and Billing setup. Loaded lazily by
 * app/routes.ts; nothing in the shell imports it statically. The pay dialog,
 * receipts and My shift live in the `posOrder` chunk with the Counter.
 */
export { ShiftsPage } from './ShiftsPage';
export { CustomerPage } from './CustomerPage';
export { FollowUpCallsPage } from './FollowUpCallsPage';
export { SpecialDaysPage } from './SpecialDaysPage';
export { CrmReportsPage } from './CrmReportsPage';
export { CustomerListsPage } from './CustomerListsPage';
export { CustomersPage } from './CustomersPage';
export { CreditApprovalsPage } from './CreditApprovalsPage';
export { BillingSetupPage } from './BillingSetupPage';
// POS-4 (pos-4-contract 14.1): Riders and Delivery setup share this chunk.
export { RidersPage, DeliverySetupPage } from '../riders';
// The credit approval of a notification (row and page) loads from this chunk too (pos-3-contract 13.8).
export { CreditNotificationActions, FreshCreditRequest } from './CreditDecision';
// POS-5 (pos-5-contract 14.1): Approvals (the decision dialog) and the approval notifications' buttons share this chunk.
export { ApprovalsPage } from '../approvals/ApprovalsPage';
export { ApprovalNotificationActions, FreshApprovalRequest } from '../approvals/NotificationActions';
