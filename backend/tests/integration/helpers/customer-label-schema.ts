import type { Pool } from 'pg';

/**
 * As withCustomRoleColumns, for tests that step the schema below 202612310660 (Mahir 9.4, customer groups and levels),
 * so also below 202612310740 (CRM-2, allergy and preference), and then use today's customer routes: adds only what those
 * name (no group, no level), runs `work`, and always takes it away again. Never needed outside such tests.
 */
export async function withCustomerLabels<T>(admin: Pool, work: () => Promise<T>): Promise<T> {
  await admin.query(`BEGIN;
    ALTER TABLE pos_customer ADD COLUMN group_id uuid, ADD COLUMN allergy text, ADD COLUMN preference text;
    CREATE TABLE pos_customer_group (id uuid PRIMARY KEY, name text NOT NULL, active boolean NOT NULL);
    CREATE TABLE pos_customer_level (id uuid PRIMARY KEY, branch_id text NOT NULL, name text NOT NULL, colour text NOT NULL, rank smallint NOT NULL,
      min_spend numeric(14,2) NOT NULL, min_orders integer NOT NULL, window_days smallint NOT NULL, hold_days smallint NOT NULL, active boolean NOT NULL);
    GRANT SELECT ON pos_customer_group, pos_customer_level TO PUBLIC;
    GRANT INSERT (allergy, preference) ON pos_customer TO PUBLIC;
    COMMIT;`);
  try {
    return await work();
  } finally {
    await admin.query(`BEGIN;
      DROP TABLE pos_customer_level;
      DROP TABLE pos_customer_group;
      ALTER TABLE pos_customer DROP COLUMN group_id, DROP COLUMN allergy, DROP COLUMN preference;
      COMMIT;`);
  }
}
