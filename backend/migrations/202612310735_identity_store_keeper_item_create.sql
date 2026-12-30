-- Up Migration

-- Owner 2026-12-30 (PKQ-325): the Store Keeper may add a new stock item, but not change one. item.create needs only
-- item.view, which the role starts with. An Owner can take it back in Roles & permissions, like every starting value.
INSERT INTO role_permission (role, permission_code)
SELECT 'STORE_KEEPER', 'item.create'
-- item.create needs item.view: a role that the Owner took it from stays as he left it.
WHERE EXISTS (SELECT 1 FROM role_permission WHERE role = 'STORE_KEEPER' AND permission_code = 'item.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration

DELETE FROM role_permission WHERE role = 'STORE_KEEPER' AND permission_code = 'item.create';
