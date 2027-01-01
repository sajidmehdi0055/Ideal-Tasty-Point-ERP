import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import type { PosOrderFull, PosOrderRow } from '../domain/order-types.js';
import type { Receipt } from '../domain/pay-types.js';
import type {
  AreaCreateInput, AreaPatchInput, ChargeChangeInput, DeliveryCorrectionInput, DispatcherQuery, HandoverInput, HandoversQuery, PlannedRiderInput, ReceiptInput,
  ReceiptsQuery, RiderCreateInput, RiderPatchInput,
} from '../domain/rider-schemas.js';
import type { RiderHubQuery, RiderPerformanceReport, RiderReturnedReport } from '../domain/rider-hub.js';
import type { DeliveryArea, DeliveryCorrection, Dispatcher, HandoverCandidate, RiderHandover, RiderHandoverBrief, RiderOutstanding, RiderReceipt, RiderRow, RiderSlip } from '../domain/rider-types.js';

export interface RetryKey { key: string; hash: string }
export interface HandoverResult { slip: RiderSlip; rider: RiderRow; orders: PosOrderRow[]; customer_bills: Receipt[]; replay: boolean }
export interface ReceiptResult { receipt: RiderReceipt; rider: RiderRow; orders: PosOrderRow[]; replay: boolean }
export interface DeliveredResult { handover: RiderHandover; replay: boolean }
/** Mahir 1.11 (B4): the order, the correction (the newest one on a no-write retry) and the charge now. */
export interface CorrectionResult { order: PosOrderFull; correction: DeliveryCorrection | null; delivery_charge: string }

/**
 * Persistence of POS-4 (docs/engineering/pos-4-contract.md 2.4, 6). Every
 * method is scoped to auth.branchId (another branch's id is "not found").
 * Permissions and request shapes are checked by the service first.
 */
export interface PosRiderRepository {
  areas(active: boolean | undefined, auth: AuthContext): Promise<DeliveryArea[]>;
  createArea(input: AreaCreateInput, auth: AuthContext): Promise<DeliveryArea>;
  patchArea(id: string, patch: AreaPatchInput, auth: AuthContext): Promise<DeliveryArea>;
  riders(active: boolean | undefined, auth: AuthContext): Promise<RiderRow[]>;
  createRider(input: RiderCreateInput, auth: AuthContext): Promise<RiderRow>;
  /** Mahir 11.5 (contract 3): `settledOnly` refuses with 409 RIDER_NOT_SETTLED while he has orders or money out (also when he is already off). */
  patchRider(id: string, patch: RiderPatchInput, auth: AuthContext, options?: { settledOnly?: boolean }): Promise<RiderRow>;
  handOver(riderId: string, input: HandoverInput, retry: RetryKey, auth: AuthContext): Promise<HandoverResult>;
  receive(riderId: string, input: ReceiptInput, retry: RetryKey, auth: AuthContext): Promise<ReceiptResult>;
  changeDeliveryCharge(orderId: string, input: ChargeChangeInput, auth: AuthContext): Promise<PosOrderFull>;
  handoverCandidates(auth: AuthContext): Promise<HandoverCandidate[]>;
  /* Mahir parity 1.11 (mahir-1.11-customer-delivery-contract.md 5 B3, B4): the planned rider and the area / address correction. */
  setPlannedRider(orderId: string, input: PlannedRiderInput, auth: AuthContext): Promise<PosOrderRow>;
  correctDelivery(orderId: string, input: DeliveryCorrectionInput, auth: AuthContext): Promise<CorrectionResult>;
  outstandingList(auth: AuthContext): Promise<{ riders: RiderRow[]; server_time: string }>;
  outstanding(riderId: string, auth: AuthContext): Promise<RiderOutstanding>;
  handovers(query: HandoversQuery, auth: AuthContext): Promise<Page<RiderHandoverBrief>>;
  slip(id: string, auth: AuthContext): Promise<RiderSlip>;
  receipts(query: ReceiptsQuery, auth: AuthContext): Promise<Page<RiderReceipt>>;
  receipt(id: string, auth: AuthContext): Promise<RiderReceipt>;
  /* Mahir parity 2.8 (mahir-2-order-lists-contract.md 5, owner answer 4): "Delivered" and the Dispatcher read. */
  markDelivered(handoverId: string, retry: RetryKey, auth: AuthContext): Promise<DeliveredResult>;
  /* UI Counter 8: the rider's return without his money. */
  returnRider(riderId: string, handoverIds: readonly string[], auth: AuthContext): Promise<RiderRow>;
  dispatcher(query: DispatcherQuery, auth: AuthContext): Promise<Dispatcher>;
  /* Mahir parity 9.3 (mahir-9.3-rider-hub-contract.md 3): the rider hub's reads. */
  riderPerformance(query: RiderHubQuery, auth: AuthContext): Promise<RiderPerformanceReport>;
  riderReturned(query: RiderHubQuery, auth: AuthContext): Promise<RiderReturnedReport>;
}
