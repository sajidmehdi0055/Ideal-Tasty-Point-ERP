import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';

/** identity_role_codes exactly as migration 202612310410 creates it. */
const ROLE_CODES = /CREATE FUNCTION identity_role_codes[\s\S]*?END \$\$;/.exec(
  readFileSync('migrations/202612310410_identity_custom_roles.sql', 'utf8'))![0];

/**
 * Tests of older migrations step the schema below 202612310410 (custom roles) and then use today's API, whose user queries
 * name app_user.custom_role_id (and since Mahir 11.3 the shift's entries pos_bill.bill_mark). Adds only what those queries read, runs `work`, and always takes it away again, so the
 * schema checks and the next Up / Down see the old schema unchanged. Never needed outside such tests: an update applies
 * every migration before today's program starts.
 */
export async function withCustomRoleColumns<T>(admin: Pool, work: () => Promise<T>): Promise<T> {
  await admin.query(`BEGIN;
    ALTER TABLE app_user ADD COLUMN custom_role_id uuid;
    ALTER TABLE IF EXISTS pos_bill ADD COLUMN bill_mark text;
    CREATE TABLE custom_role (id uuid PRIMARY KEY, name text NOT NULL, base_role text NOT NULL, active boolean NOT NULL);
    CREATE TABLE custom_role_permission (custom_role_id uuid NOT NULL, permission_code text NOT NULL);
    GRANT SELECT ON custom_role, custom_role_permission TO PUBLIC;
    ${ROLE_CODES}
    COMMIT;`);
  try {
    return await work();
  } finally {
    await admin.query(`BEGIN;
      DROP FUNCTION identity_role_codes(text, uuid);
      DROP TABLE custom_role_permission;
      DROP TABLE custom_role;
      ALTER TABLE app_user DROP COLUMN custom_role_id;
      ALTER TABLE IF EXISTS pos_bill DROP COLUMN bill_mark;
      COMMIT;`);
  }
}
