-- Up Migration
-- Mahir parity slice 3.6a, bulk edit and menu check
-- (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md B-4, 4; owner
-- OK PKQ-109). Additive: no existing row changes.
-- menu_audit takes BULK_EDIT rows: one row per bulk save of the grid (or a
-- menu check fix), with the menu version it raised, no single entity id
-- (like PRICES, SIZE_LINK and CATEGORY_ORDER), action UPDATE. The table stays
-- insert-only and immutable (its trigger is unchanged); no new grant.
ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE', 'CATEGORY',
    'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT', 'VARIANT', 'SIZE_LINK', 'CATEGORY_ORDER', 'BULK_EDIT')),
  DROP CONSTRAINT menu_audit_entity,
  ADD CONSTRAINT menu_audit_entity CHECK ((entity_type IN ('PRICES', 'IMPORT', 'SIZE_LINK', 'CATEGORY_ORDER', 'BULK_EDIT')) = (entity_id IS NULL)),
  DROP CONSTRAINT menu_audit_action,
  ADD CONSTRAINT menu_audit_action CHECK (
    (entity_type = 'PRICES') = (action = 'PRICE_CHANGE') AND (entity_type = 'IMPORT') = (action = 'IMPORT')
    AND (entity_type NOT IN ('SIZE_LINK', 'CATEGORY_ORDER', 'BULK_EDIT') OR action = 'UPDATE'));

-- Down Migration
-- Refuses (and changes nothing) once any BULK_EDIT audit row exists (audit is
-- never deleted, so the narrower checks could not come back). Otherwise it
-- restores the three menu_audit checks exactly as in 202612280010 Up.
LOCK TABLE menu_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_audit WHERE entity_type = 'BULK_EDIT') THEN
    RAISE EXCEPTION 'Rollback of slice 3.6a refused: bulk edit audit rows exist';
  END IF;
END $$;
ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_action,
  ADD CONSTRAINT menu_audit_action CHECK (
    (entity_type = 'PRICES') = (action = 'PRICE_CHANGE') AND (entity_type = 'IMPORT') = (action = 'IMPORT')
    AND (entity_type NOT IN ('SIZE_LINK', 'CATEGORY_ORDER') OR action = 'UPDATE')),
  DROP CONSTRAINT menu_audit_entity,
  ADD CONSTRAINT menu_audit_entity CHECK ((entity_type IN ('PRICES', 'IMPORT', 'SIZE_LINK', 'CATEGORY_ORDER')) = (entity_id IS NULL)),
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE', 'CATEGORY',
    'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT', 'VARIANT', 'SIZE_LINK', 'CATEGORY_ORDER'));
