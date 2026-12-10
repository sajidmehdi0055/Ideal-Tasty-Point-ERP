import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { hashPassword } from '../../../src/identity/crypto/password.js';

/**
 * Test-only, for the Down tests that migrate a schema only up to an older
 * slice: inserts an active Owner with plain SQL (the columns every slice has).
 * The application's identity repository always targets the latest schema
 * (POS-2 added app_user.pos_department_id), so it is not used there.
 */
export async function insertOwnerOnOldSchema(pool: Pool, branchId: string, password: string): Promise<{ id: string }> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
     VALUES ($1, 'down.owner', 'Owner', 'OWNER', $2, $3, false)`,
    [id, branchId, await hashPassword(password)],
  );
  return { id };
}
