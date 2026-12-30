-- Up Migration

-- Owner 2026-12-30 (PKQ-325): the Store Keeper may add a new stock item, but not change one. item.create needs only
-- item.view, which the role starts with. An Owner can take it back in Roles & permissions, like every starting value.
INSERT INTO role_permission (role, permission_code) VALUES ('STORE_KEEPER', 'item.create')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration

DELETE FROM role_permission WHERE role = 'STORE_KEEPER' AND permission_code = 'item.create';
