import type { Pool } from 'pg';
import { hashPassword } from '../../../src/identity/crypto/password.js';

/**
 * Mahir 4.6 (docs/engineering/mahir-4.6-adjustment-contract.md 8): every stock adjustment, also one written through
 * the old POST /stock/adjustments, is a document whose writer and decider are real user rows of the branch. A test
 * that adjusts stock with an injected context inserts that context's user here (as the schema owner) and uses its id.
 */
export async function insertUserRow(admin: Pool, id: string, role: string, branchId: string, kitchenLocationId: string | null = null): Promise<void> {
  await admin.query(
    `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, password_hash, must_change_password)
     VALUES ($1, $2, $3, $4, $5, $6, $7, false)`,
    [id, `u.${id.replaceAll('-', '').slice(0, 20)}`, `${role} ${id.slice(0, 4)}`, role, branchId, kitchenLocationId, await hashPassword('user-row-password-1')],
  );
}
