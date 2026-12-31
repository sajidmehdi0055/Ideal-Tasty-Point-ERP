import type { Pool } from 'pg';

/**
 * As withCustomRoleColumns, for tests that step the schema below 202612310660 (Mahir 9.4, customer groups and levels),
 * so also below 202612310740 (CRM-2, allergy and preference), 202612310800 (CRM-4, special days) and 202612310880 (CRM-6, the allergy kept on an
 * order), and then use today's customer and order routes: adds only what those name (no group, no level; the order's allergy as a plain
 * column, no guard), runs `work`, and always takes it away again. Never needed outside such tests.
 */
export async function withCustomerLabels<T>(admin: Pool, work: () => Promise<T>): Promise<T> {
  await admin.query(`BEGIN;
    ALTER TABLE pos_customer ADD COLUMN group_id uuid, ADD COLUMN allergy text, ADD COLUMN preference text,
      ADD COLUMN birthday text, ADD COLUMN special_day_1 text, ADD COLUMN special_day_1_name text, ADD COLUMN special_day_2 text, ADD COLUMN special_day_2_name text;
    CREATE TABLE pos_customer_group (id uuid PRIMARY KEY, name text NOT NULL, active boolean NOT NULL);
    CREATE TABLE pos_customer_level (id uuid PRIMARY KEY, branch_id text NOT NULL, name text NOT NULL, colour text NOT NULL, rank smallint NOT NULL,
      min_spend numeric(14,2) NOT NULL, min_orders integer NOT NULL, window_days smallint NOT NULL, hold_days smallint NOT NULL, active boolean NOT NULL);
    GRANT SELECT ON pos_customer_group, pos_customer_level TO PUBLIC;
    GRANT INSERT (allergy, preference, birthday, special_day_1, special_day_1_name, special_day_2, special_day_2_name) ON pos_customer TO PUBLIC;
    ALTER TABLE pos_order ADD COLUMN customer_allergy text;
    COMMIT;`);
  try {
    return await work();
  } finally {
    await admin.query(`BEGIN;
      ALTER TABLE pos_order DROP COLUMN customer_allergy;
      DROP TABLE pos_customer_level;
      DROP TABLE pos_customer_group;
      ALTER TABLE pos_customer DROP COLUMN group_id, DROP COLUMN allergy, DROP COLUMN preference,
        DROP COLUMN birthday, DROP COLUMN special_day_1, DROP COLUMN special_day_1_name, DROP COLUMN special_day_2, DROP COLUMN special_day_2_name;
      COMMIT;`);
  }
}
