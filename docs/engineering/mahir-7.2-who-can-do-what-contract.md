# Mahir 7.2 — Who can do what: contract

Module: Identity. Source: [7-user-rights.md](../requirements/mahir-parity/7-user-rights.md) (design board 4 `Who.dc.html`, owner OK 2026-12-22; PKQ-178). Built on 7.1. Display-only (Lean slice rule 1): no table, no migration, no write, no new permission code, no other module's data. One builder, one combined QA + Security reviewer.

## 1. API

`GET /api/permissions/who`, needs `users.manage` (as every `/api/permissions*` route; 403 otherwise, 401 without a session).

```
{ people: [ { id, display_name, role, custom_role: {id, name} | null,
              role_permissions: code[], overrides: [{code, effect}], effective: code[] } ] }
```

- Active users only (someone switched off can do nothing), sorted by `display_name`, then `id`. Same reach as `GET /api/users`.
- `role_permissions`, `overrides` and `effective` are exactly those of `GET /api/users/:id/permissions`: reuse `describe()` and the grants SQL; one query for all people, never one per person.
- No username, password state, session or login data. Not cached (rights change at any time).

## 2. Screen `/admin/permissions/who`

Title "Who can do what", crumbs Administration / Roles & permissions / Who can do what. Opened by the button "Who can do what" on the roles list (left out in 7.1; placed as in the design). Same guard as the roles list. It changes nothing.

- **One person:** choose a person ("name (role name)"). Summary line: how many permissions, how many from the role, how many allowed personally, how many blocked personally. Table grouped as in the role editor: Permission, Can do it (Yes / No), Where it comes from.
- **One permission:** choose a permission (grouped). "n people can do this", then each person with where it comes from.
- Search in both choosers. The choice is kept in the address (`?person=…&permission=…`), so back and reload keep it.
- "Where it comes from", one rule for both views, checked in this order:

| Case | Text |
|---|---|
| Owner | Owner, always |
| Has it, a personal Allow exists | Allowed for this person (also when the role has it too) |
| Has it | Role: <custom role name, or built-in name> |
| Not, a personal Block exists | Blocked for this person |
| Not, and this kind of login can never hold it | Not possible for this role |
| Not, in the role or allowed, but a needed code is missing | Off: needs "<label>" |
| Not | Not in the role |

- The counts in the summary use the same rule: "from the role" + "allowed personally" = permissions he has; "blocked personally" = Block rows of codes the role has or an Allow gives.
- Loading, empty, error and "no such person / permission in the address" states as on the roles list.

## 3. Reuse, no duplicates

`groupCatalog`, `blockedFor`, `requires.ts`, role names and parts of the 7.1 screens; the catalog from `getPermissionMatrix()`.

## 4. Not touched

Rights and how they are computed, the role editor, the user dialogs, any other module, 7.3 (devices and logins), governance files.

## 5. Acceptance criteria

1. For every active user of a mixed set (all roles, custom roles, Allow, Block, a code whose needed code is missing, a stored code outside the catalog), the entry equals `GET /api/users/:id/permissions`. Real PostgreSQL.
2. Switched-off users are not in the answer; Manager, Cashier and others get 403; nothing is written.
3. The number of queries does not grow with the number of users.
4. Each row of the table in section 2 has a component test, in both views.
5. The people under a permission are exactly those whose `effective` holds it.
6. Address, search, light and dark, 1366 px and 768 px; picture against the design.
7. Existing identity, permission and 7.1 tests stay green unchanged, except the 7.1 test that says the button is missing, if there is one.
