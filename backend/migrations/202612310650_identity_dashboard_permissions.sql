-- Up Migration
-- DASH-1 (docs/engineering/dash-1-contract.md 6; owner PKQ-280, PKQ-284): the starting holders of the two
-- dashboard permissions. Seeds only: no table, column, index or grant. The Owner holds every code by rule and
-- switches them on or off for anyone else in the Roles and Users screens. A second run changes nothing.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'dashboard.view'),
  ('ACCOUNTANT', 'dashboard.supplier.view')
ON CONFLICT DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once a person's override or a custom role holds either code.
LOCK TABLE user_permission_override, custom_role_permission IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('dashboard.view', 'dashboard.supplier.view'))
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code IN ('dashboard.view', 'dashboard.supplier.view')) THEN
    RAISE EXCEPTION 'Rollback of DASH-1 refused: a user override or a custom role holds a dashboard permission; an Owner must remove it first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('dashboard.view', 'dashboard.supplier.view');
