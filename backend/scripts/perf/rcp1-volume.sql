-- RCP-1 / PRD-0 speed volume (docs/engineering/rcp-1-prd-0-contract.md 13.4):
-- 300 stock items with packs, 20 000 purchase records, 200 menu items x 3
-- sizes, 100 add-ons, 580 recipes x 3 versions x 8 lines, 40 waiting changes.
--
-- Test or demo databases only (never erp_local or a database with real data).
-- Run as the schema owner on a freshly migrated schema that already has an
-- active OWNER and an active MANAGER of one branch, with search_path set to
-- that schema, e.g.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c 'SET search_path = <schema>' -f scripts/perf/rcp1-volume.sql
-- Every trigger of the migration still applies (roles are stamped from the
-- users, versions numbered, lines checked). Part 1 is one transaction; part 2
-- (the recipes) commits every 50 recipes (each version takes the recipe's
-- advisory lock; one transaction for all would exhaust the lock table). The
-- parts are separated by "-- @@" lines; send each part on its own (psql -f does).
BEGIN;
CREATE TEMP TABLE perf_ctx AS
  SELECT o.branch_id, o.id AS owner_id,
         (SELECT m.id FROM app_user m WHERE m.role = 'MANAGER' AND m.active AND m.branch_id = o.branch_id ORDER BY m.created_at LIMIT 1) AS manager_id,
         gen_random_uuid() AS kg, gen_random_uuid() AS box, gen_random_uuid() AS brand, gen_random_uuid() AS supplier
  FROM app_user o WHERE o.role = 'OWNER' AND o.active ORDER BY o.created_at LIMIT 1;

INSERT INTO uom_master (id, name, unit_type) SELECT kg, 'perf-kg-' || left(kg::text, 8), 'WEIGHT' FROM perf_ctx;
INSERT INTO uom_master (id, name, unit_type) SELECT box, 'perf-box-' || left(box::text, 8), 'PACKAGING' FROM perf_ctx;
INSERT INTO brand_master (id, name) SELECT brand, 'perf-brand-' || left(brand::text, 8) FROM perf_ctx;
INSERT INTO supplier_master (id, name, type) SELECT supplier, 'perf-supplier-' || left(supplier::text, 8), 'CASH' FROM perf_ctx;

-- 300 stock items (240 raw, 60 WIP), one pack each.
CREATE TEMP TABLE perf_item AS
  SELECT n, gen_random_uuid() AS id, gen_random_uuid() AS pack FROM generate_series(1, 300) n;
INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand)
  SELECT i.id, c.branch_id, 'Perf item ' || i.n, CASE WHEN i.n <= 240 THEN 'RAW_MATERIAL' ELSE 'WIP_SEMI_FINISHED' END, c.kg, 'Perf'
  FROM perf_item i, perf_ctx c;
INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor)
  SELECT i.pack, i.id, c.brand, c.box, 2 + i.n % 9 FROM perf_item i, perf_ctx c;
-- 20 000 purchase records of the raw items.
INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
  SELECT gen_random_uuid(), c.supplier, i.id, c.brand, i.pack, 1 + k % 5, 100 + (k * 37) % 900, DATE '2026-01-01' + (k % 340)
  FROM perf_ctx c, generate_series(1, 20000) k JOIN perf_item i ON i.n = 1 + k % 240;

-- The menu: one menu transaction (the version first), 10 departments, 20 categories,
-- 200 items x 3 sizes, 10 groups x 10 add-ons, with their price history.
INSERT INTO pos_menu_version AS v (branch_id, version) SELECT branch_id, 1 FROM perf_ctx
  ON CONFLICT (branch_id) DO UPDATE SET version = v.version + 1 WHERE v.raised_tx <> pg_current_xact_id();
CREATE TEMP TABLE perf_menu AS
  SELECT n, gen_random_uuid() AS item, gen_random_uuid() AS s1, gen_random_uuid() AS s2, gen_random_uuid() AS s3 FROM generate_series(1, 200) n;
CREATE TEMP TABLE perf_dept AS SELECT n, gen_random_uuid() AS id, gen_random_uuid() AS cat FROM generate_series(1, 20) n;
INSERT INTO pos_department (id, branch_id, name, sort_order) SELECT d.id, c.branch_id, 'Perf dept ' || d.n || ' ' || left(d.id::text, 6), d.n
  FROM perf_dept d, perf_ctx c WHERE d.n <= 10;
INSERT INTO menu_category (id, branch_id, name, sort_order) SELECT d.cat, c.branch_id, 'Perf category ' || d.n || ' ' || left(d.cat::text, 6), d.n
  FROM perf_dept d, perf_ctx c;
INSERT INTO menu_item (id, branch_id, category_id, name, kind, department_id, sort_order)
  SELECT m.item, c.branch_id, (SELECT cat FROM perf_dept WHERE n = 1 + m.n % 20), 'Perf pizza ' || m.n || ' ' || left(m.item::text, 6), 'ITEM',
         (SELECT id FROM perf_dept WHERE n = 1 + m.n % 10), m.n % 50
  FROM perf_menu m, perf_ctx c;
INSERT INTO menu_item_size (id, branch_id, menu_item_id, name, price, sort_order)
  SELECT s.id, c.branch_id, m.item, s.name, 500 * s.k + m.n, s.k
  FROM perf_menu m, perf_ctx c, LATERAL (VALUES (m.s1, 'Small', 1), (m.s2, 'Medium', 2), (m.s3, 'Large', 3)) AS s(id, name, k);
CREATE TEMP TABLE perf_group AS SELECT n, gen_random_uuid() AS id FROM generate_series(1, 10) n;
INSERT INTO menu_addon_group (id, branch_id, name, sort_order) SELECT g.id, c.branch_id, 'Perf group ' || g.n || ' ' || left(g.id::text, 6), g.n
  FROM perf_group g, perf_ctx c;
INSERT INTO menu_addon (id, branch_id, addon_group_id, name, price, sort_order)
  SELECT gen_random_uuid(), c.branch_id, g.id, 'Add-on ' || k, 10 * k, k FROM perf_group g, perf_ctx c, generate_series(1, 10) k;
INSERT INTO menu_price_history (id, branch_id, menu_item_size_id, new_price, source, actor_id, actor_role)
  SELECT gen_random_uuid(), s.branch_id, s.id, s.price, 'SCREEN', c.owner_id, 'OWNER'
  FROM menu_item_size s JOIN perf_menu m ON m.item = s.menu_item_id, perf_ctx c;
INSERT INTO menu_price_history (id, branch_id, menu_addon_id, new_price, source, actor_id, actor_role)
  SELECT gen_random_uuid(), a.branch_id, a.id, a.price, 'SCREEN', c.owner_id, 'OWNER'
  FROM menu_addon a JOIN perf_group g ON g.id = a.addon_group_id, perf_ctx c;

COMMIT;
-- @@
-- 580 recipes x 3 versions (each by the Owner, in force at once, the last ACTIVE) x 8 lines; 40 waiting changes by the Manager.
DO $$
DECLARE c record; t record; r uuid; v uuid; base uuid; k int; i int := 0;
BEGIN
  SELECT * INTO c FROM perf_ctx;
  FOR t IN SELECT s.id, row_number() OVER (ORDER BY m.n, s.sort_order) AS n
           FROM perf_menu m JOIN menu_item_size s ON s.menu_item_id = m.item ORDER BY m.n, s.sort_order LIMIT 580 LOOP
    i := i + 1;
    r := gen_random_uuid();
    INSERT INTO menu_recipe (id, branch_id, target_kind, menu_item_size_id) VALUES (r, c.branch_id, 'SIZE', t.id);
    base := NULL;
    FOR k IN 1 .. 3 + CASE WHEN i <= 40 THEN 1 ELSE 0 END LOOP
      v := gen_random_uuid();
      IF k <= 3 THEN
        IF base IS NOT NULL THEN
          UPDATE menu_recipe_version SET status = 'REPLACED' WHERE id = base;
        END IF;
        INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval)
          VALUES (v, c.branch_id, r, 'ACTIVE', base, 8, CASE WHEN base IS NULL THEN NULL ELSE 'Perf change ' || k END, c.owner_id, false);
      ELSE
        INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval)
          VALUES (v, c.branch_id, r, 'PENDING', base, 8, 'Perf waiting change', c.manager_id, true);
      END IF;
      INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, pack_variant_id, quantity)
        SELECT gen_random_uuid(), c.branch_id, v, j, pi.id, CASE WHEN j % 3 = 0 THEN pi.pack END, 0.05 * (j + k)
        FROM generate_series(1, 8) j JOIN perf_item pi ON pi.n = 1 + (t.n * 7 + j * 31) % 300;
      base := v;
    END LOOP;
    IF i % 50 = 0 THEN
      COMMIT;
    END IF;
  END LOOP;
END $$;
-- @@
DROP TABLE perf_ctx, perf_item, perf_menu, perf_dept, perf_group;
-- @@
ANALYZE;
