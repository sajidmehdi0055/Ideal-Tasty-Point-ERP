import { AppError } from '../../errors.js';
import { inCatalogOrder, isKnownPermission, isOwnerManagerOnly, isOwnerOnly, isStationCode, missingRequirements } from '../domain/permissions.js';

/** What a role list or a personal Allow / Block may hold (moved unchanged from permission-service.ts; shared with custom roles). */

/** 400 UNKNOWN_PERMISSION / OWNER_ONLY_PERMISSION with the offending `codes`. */
export function checkCodes(codes: string[]): void {
  const unknown = codes.filter(code => !isKnownPermission(code));
  if (unknown.length > 0) throw new AppError(400, 'UNKNOWN_PERMISSION', 'Unknown permission code', { codes: unknown });
  const ownerOnly = codes.filter(isOwnerOnly);
  if (ownerOnly.length > 0) {
    throw new AppError(400, 'OWNER_ONLY_PERMISSION', 'Owner-only permissions cannot be granted or blocked', { codes: inCatalogOrder(ownerOnly) });
  }
}

/** 400 STATION_KDS_ONLY (pos-2-contract.md 4.3): a department screen can only hold kds.* codes; nothing is saved. */
export function checkStationCodes(codes: string[]): void {
  const refused = inCatalogOrder(codes.filter(code => !isStationCode(code)));
  if (refused.length > 0) {
    throw new AppError(400, 'STATION_KDS_ONLY', 'Department screens can only have Kitchen screen permissions', { codes: refused });
  }
}

/** 400 MANAGER_ONLY_PERMISSION (Mahir 4.3 O-14, PKQ-145): only a Manager (and the Owner) may hold these codes; nothing is saved. */
export function checkOwnerManagerOnly(codes: string[]): void {
  const refused = inCatalogOrder(codes.filter(isOwnerManagerOnly));
  if (refused.length > 0) {
    throw new AppError(400, 'MANAGER_ONLY_PERMISSION', 'Only the Owner and the Manager can have these permissions', { codes: refused });
  }
}

/** Every rule of a role's complete list: `role` is a built-in role or the base of a custom one. */
export function checkRoleList(role: string, codes: string[]): void {
  checkCodes(codes);
  if (role === 'STATION') checkStationCodes(codes);
  if (role !== 'MANAGER') checkOwnerManagerOnly(codes);
  const missing = missingRequirements(codes);
  if (missing.length > 0) {
    throw new AppError(400, 'PERMISSION_REQUIRES', 'Some permissions need others that are not in the list', { missing });
  }
}
