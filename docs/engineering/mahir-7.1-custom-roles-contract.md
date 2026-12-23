# Mahir slice 7.1 — Custom roles: contract

Status: CONTRACT for the build. Date 2026-12-22. Branch `feat/mahir-7-user-rights`. Module: Identity, plus one Inventory database function (section 3, row 8). No code before slice 4.4 is on main; read at 4.4 head `6af72de5`.

Authority: ERP-ROADMAP 4a Phase 7; [7-user-rights.md](../requirements/mahir-parity/7-user-rights.md) (design OK 2026-12-22; Q-1 to Q-7 **CONFIRMED** 2026-12-22, recommended options). Extends [ADR-0015](../decisions/ADR-0015-permission-matrix.md); keeps ADR-0005, 0014, 0019, 0023. **Review: two separate reviewers** (QA, Security): it controls who may do money and stock actions.

Paths are relative to `backend/` unless they start with `frontend/`.

## 1. Approach

A custom role = a name, a note, a **base** built-in role and its own permission list. `app_user.role` keeps the base; the new `app_user.custom_role_id` (null for everyone at installation) chooses whose list applies.

| # | Rule |
|---|---|
| R-1 | Effective rights = (custom list, or the built-in list when `custom_role_id` is null) ∪ Allow − Block, then the existing filters with the **base** role (`effectivePermissions`, unchanged). The two lists are never added together. |
| R-2 | A new role starts from its base's or source's current ticks and is then independent: a later edit of the base does not change it. |
| R-3 | The base decides everything that is not a tick: kitchen scope, approval phone, "works only for Owner and Manager" actions. **It also brings the base's role-tied powers**, each still behind its own code: a Manager-based role that holds the code writes a first recipe without approval (`src/inventory/domain/recipe.ts:366`), adds approval-item stock at a kitchen (`domain/stock.ts:45`), decides wastage (`domain/wastage.ts:28`), records production of an approval item at a kitchen and takes back a production of an earlier day or one finalized by an Owner or Manager (`persistence/pg-production-repository.ts:634, 713, 723`). |
| R-4 | A change of role, also between two roles of the same base, clears the person's Allow / Block, as today (`user-service.ts:222`). |
| R-5 | Never deleted; switched off only when no **active** user has it. An inactive user may keep it, but cannot be reactivated on a switched-off role (same pattern as the kitchen link, migration 202612090020). [CONFIRMED, Q-B] |
| R-6 | Only `users.manage` (Owner only). |

**Allowed bases: MANAGER, STORE_KEEPER, KITCHEN, CASHIER, ACCOUNTANT.** Not OWNER (always has every code, not editable), not PURCHASER (retired, `domain/user.ts:12`), not STATION [CONFIRMED, Q-A]: only two `kds.*` codes exist, Block already covers "view only", and leaving it out keeps the station session rules untouched.

**What the base caps:** the same checks as the built-in list, reused: unknown → `UNKNOWN_PERMISSION`; owner-only (9 codes) → `OWNER_ONLY_PERMISSION`; `OWNER_MANAGER_ONLY_CODES` (`purchase.return`, `supplier.price.manage`) unless the base is MANAGER → `MANAGER_ONLY_PERMISSION`; list not closed → `PERMISSION_REQUIRES`. The cap is **not** "only what the base holds now": the Owner can already tick any grantable code for a built-in role.

## 2. Database (additive; migration number above main's highest at merge time)

`custom_role`: `id uuid PK`; `name text` (trimmed, 1–60); `description text NULL` (≤ 300); `base_role text CHECK (IN the five bases)`; `active boolean DEFAULT true`; `created_at/by`, `updated_at/by` (users: FK `app_user`, RESTRICT). `UNIQUE (id, base_role)`; unique index on `lower(name)`, switched-off roles included. Guards: `id`, `base_role`, `created_*` never change; DELETE and TRUNCATE rejected.

`custom_role_permission`: `(custom_role_id, permission_code) PK`, `granted_at`, `granted_by`; code format CHECK as `role_permission`; TRUNCATE rejected. Rows are replaced as in `role_permission`, always with an audit row.

`role_permission_change`: `role PK`, `changed_at`, `changed_by` — only for "last changed" of the built-in roles. Needed because `max(granted_at)` misses removals and the runtime role may not read `identity_audit`. The migration seeds it from the last `PERMISSIONS_CHANGED` / scope `ROLE` row per role; no row = "Never changed".

`app_user.custom_role_id uuid NULL`, plus:
- **composite FK `(custom_role_id, role) → custom_role (id, base_role)`** ON DELETE RESTRICT: the kind of login and the custom role can never disagree; any writer that forgets fails instead of mixing them;
- index on `custom_role_id` where not null;
- trigger on INSERT or UPDATE OF `custom_role_id`, `active`: an active user needs an active role (role row read FOR SHARE); trigger on `custom_role`: no switch-off while an active user has it.

Function `identity_role_codes(p_role text, p_custom_role_id uuid) RETURNS text[]` (STABLE, invoker): the custom list when the id is given, else the `role_permission` list. **The only definition of "which list applies"**, used by rows 1 and 8 below.

**branch_id:** none on the three tables; named exception under ADR-0026 D-01. They are the same kind of company-wide configuration as `role_permission`, which has no branch, and branch-specific permissions are out of scope (ADR-0015). They hold no branch data. Record it in an ADR-0015 update.

**Runtime grants:** SELECT on the three tables; `custom_role` INSERT (id, name, description, base_role, created_by, updated_by), UPDATE (name, description, active, updated_at, updated_by); `custom_role_permission` INSERT, DELETE; `role_permission_change` INSERT, UPDATE (changed_at, changed_by); `app_user` INSERT and UPDATE (custom_role_id). No other DELETE, no TRUNCATE, still no read of `identity_audit`.

**Migration order:** tables and guards → function → `app_user` column, FK, triggers → `CREATE OR REPLACE inventory_sale_actor_role` → seed. No existing row is changed. **Down:** refused while any `custom_role` row exists; otherwise restores the previous function body exactly and drops the additions.

## 3. Every place that reads the role list

Found by searching `src/`, `migrations/`, `scripts/` and `deploy/` for `role_permission`, `permission_code`, `effectivePermissions`, `findPermissionGrants`, `listUsersWithPermission` and role comparisons.

| # | Place | Change |
|---|---|---|
| 1 | `GRANTS_SELECT` (`pg-identity-repository.ts:27`) | `identity_role_codes(u.role, u.custom_role_id)` |
| 2 | `findSessionWithUser` (:380): every request, stream re-check, lock-screen action | `USER_COLUMNS` and `reviveUser` gain `custom_role_id` and the role's name |
| 3 | `findPermissionGrants(userId, role)` (:395) builds its own `u` row, so it would **silently use the base list**. Callers: `auth-service.ts:159, 394, 511, 656` (login answer, approver check on another screen, refresh, approval phone), `permission-service.ts:139, 190` | Takes the user record (`id`, `role`, `custom_role_id` all required by its type), so a missed caller fails typecheck |
| 4 | `endIneligibleApprovalPhones` (:291) | Through row 1. A custom list change calls it with `{ role: base }`: it re-checks each person, so the wider set is correct |
| 5 | `listUsersWithPermission` (:459): notification recipients (`notification-worker.ts:142`), push re-check (`push-sender.ts:166`) | Through row 1; the callers do not change (they use the base for kitchen scope) |
| 6 | `listRolePermissions`, `lockRolePermissions`, `setRolePermissions` (:404, :313, :322) | Unchanged for built-in; custom counterparts; `setRolePermissions` also writes `role_permission_change` |
| 7 | `identity_changed` → open streams (`stream-hub.ts:272`) | A custom list change sends `role:<base>`, so the hub does not change; `custom_role_id` joins `STREAM_RELEVANT` (:64) |
| 8 | **Database: `inventory_sale_actor_role`** (migration 202612210010:116; used at :219 and :293) computes effective rights itself from `role_permission` | Replaced to use `identity_role_codes`. Without this, Ready, spare, take-back or hand-over by a custom-role user **fails**, or passes against his ticks. Nothing else in it changes |
| 9 | `tests/unit/helpers/in-memory-identity-repository.ts` | Same rule |

**Checked, no change:** `inventory_actor_role` (202612160030:101), `actor-row.ts`, `kitchen-scope.ts`, `visibility.ts`, `station-guard.ts`, `session-class.ts`, the approval-phone trigger, audit `actor_role` CHECKs, shift and wastage triggers, `demo-load.ts`, `deploy/*.ps1`: they read the login kind, which stays the base. Later seeds write `role_permission` only.

History keeps the base in `actor_role` (e.g. CASHIER). The custom role a person had on a day is found in the security log.

## 4. Locks, approval phones, sessions

- **Lock order everywhere: `app_user` → `custom_role` → `user_session`.** A role write locks the acting Owner's user row first. Otherwise its `granted_by` foreign key waits on the Owner rows that `UserService.update` locks (`lockActiveOwnerIds`), while that update waits for the role: a deadlock.
- Role edit or switch-off: role row FOR UPDATE. Assigning a role or reactivating a user: role row FOR SHARE. So an assignment racing an edit sees the new list, and one racing a switch-off is refused.
- Built-in roles keep their advisory lock.
- An approver code removed from a list: `endIneligibleApprovalPhones` in the same transaction (`PERMISSION_CHANGED`). A person's role change, also with the same base: the same (`ROLE_CHANGED`). The approval phone still needs an OWNER or MANAGER kind plus an approver code.
- Nobody is signed out. Rights are read on every request, so a change applies from the next action; a request already running finishes with its old rights. A change to or from STATION still ends sessions, as today.
- `user-service.ts:222–233` tests `changes.role !== undefined` in four places; all must become "role **or** custom role changed". `planUserUpdate` includes the custom role in its "own account" check.

## 5. API (existing routes extended; errors in the existing shape)

1. `GET /api/permissions`: `catalog` and `roles` unchanged. New `role_list[]`, built-in first: `{ key ('CASHIER' or uuid), kind ('BUILT_IN' | 'CUSTOM'), name, description, base_role, active, editable, permissions[], permission_count, staff_active, staff_inactive, last_changed_at, last_changed_by_name, revision }`. `permission_count` counts what is effective after the filters; `n of` = catalog length. OWNER has `editable: false`.
2. `POST /api/permissions/roles` `{ name, description?, base_role, permissions[] }` → 201 + the full answer of 1. Copy is this call, pre-filled by the screen.
3. `PUT /api/permissions/roles/:role`: `:role` is a built-in code or a custom id. Custom body: `{ name, description, active, permissions[], revision }`, complete, `revision` required; a `base_role` in the body is refused. Built-in body as today plus optional `revision`; the new UI always sends it.
4. `POST /api/permissions/roles/:role/preview` `{ permissions[] }` → `{ added[], removed[], staff[]: { id, display_name, active, gains[], loses[], keeps_by_allow[] }, revision }`. Writes nothing. Uses `effectivePermissions` before and after per person, so it also shows a personal Allow that stops working because the role no longer gives what it needs. "Fell because its requirement was removed" is marked by the screen with the existing `requires.ts`.
5. `GET /api/users` and `/api/auth/me`: new `custom_role: { id, name } | null`. `GET /api/users/:id/permissions`: `role_permissions` is the list that applies, plus `custom_role`.
6. `POST /api/users` and `PATCH /api/users/:id`: new `custom_role_id`; the server sets `role` to the base. A `role` sent with it must equal the base (400). PATCH: `null` = back to the built-in role; `role` changed without `custom_role_id` clears it; **the same `role` sent without `custom_role_id` changes nothing** (an old screen must not silently widen a person).

**Stale editor:** `revision` = hash of the stored state (name, description, active, stored codes), compared under the role lock → 409 `ROLE_CHANGED`, nothing saved. It also catches codes seeded by an update while the editor was open. A name-only edit counts as a change.

**New errors:** 404 `ROLE_NOT_FOUND`; 409 `ROLE_NAME_TAKEN` (also a built-in label, ignoring case and extra spaces); 409 `ROLE_CHANGED`; 409 `ROLE_IN_USE` with the active users' names; 409 `ROLE_INACTIVE` (assign or reactivate on a switched-off role). Existing codes are reused; `ROLE_NOT_EDITABLE` stays for OWNER, PURCHASER and unknown role names.

**Security log:** event `PERMISSIONS_CHANGED`, so its database list does not change. Custom: `{ scope: 'CUSTOM_ROLE', action: CREATED | UPDATED | SWITCHED_OFF | SWITCHED_ON, role_id, base_role, before, after, added, removed }`, `before` / `after` holding name, description, active and the full code list. Built-in: details unchanged (exact added / removed). `USER_UPDATED` / `USER_CREATED`: custom role id and name. No change → no row.

## 6. New catalog codes in later slices

- A migration seeds `role_permission` only. A new code reaches a custom role **only when an Owner ticks it**; the count "n of catalog" shows that there is something new.
- A slice that renames, splits or removes a code, or adds a `requires` to an existing one, must state in its contract what happens to `custom_role_permission`; otherwise a custom role silently loses the right.
- A slice that puts a new action behind an existing code widens every role that holds it, built-in and custom, as today. Its contract must say so.
- A unit test fails if a later migration inserts into `custom_role_permission` without being on a named allow-list.

## 7. Frontend

`frontend/src/features/permissions`: `/admin/permissions` becomes the roles list; the existing matrix moves to `/admin/permissions/compare`, still editable for built-in roles, custom roles as read-only columns; the editor and review step reuse `requires.ts`, `groupCatalog`, `ownerManagerOnlyBlocks` and `LeaveDialog`. User dialog, users list, user menu and the per-user dialog show the custom name; the role choice lists built-in roles, then active custom roles; the kitchen field follows the base. Places that compare `user.role` stay (they mean the login kind).

## 8. Rollback and recovery

- `deploy/local-server/update.ps1` returns to the previous program only while **no migration was applied**; after that the way back is the pre-update backup (owner approval). The previous version on the new database is not a supported path.
- If it were run anyway: with no custom role assigned it behaves exactly as before. With custom roles assigned it reads the **base** list, so those people silently get the base role's rights, possibly **more**. Emergency rule: first move everyone to built-in roles. Its own role change on such a person fails on the composite FK, so the data stays consistent.
- No existing data is rewritten.

## 9. Acceptance criteria

1. Upgrade on a copy with users of every role and overrides: effective codes of every user identical before and after; re-run is a no-op; fresh run works; grants apply; Down restores the old state and is refused with a custom role present.
2. Create, copy (built-in and custom), rename, edit, switch off and on work; OWNER, STATION and PURCHASER are refused as base; the base cannot be changed by API or SQL.
3. A custom-role user has exactly his list ± Allow / Block at: login answer, `/me`, a normal request, refresh, an open stream, the lock-screen action, the approver check on another screen, notification recipients and push re-check.
4. Kitchen-based: only the own kitchen, kitchen link required. Cashier-based: shift and payment follow the ticks.
5. Database actor check: a custom role **with** `pos.order.done` or `kds.ticket.ready` whose base lacks it can do the action and stock is taken; **without** it, while the base has it, a direct SQL insert is refused.
6. Caps: owner-only refused everywhere; Manager-only codes only on a MANAGER base; unknown code and open list refused; nothing saved after a refusal.
7. Editing the base changes no custom role; a seeded new code changes no custom role.
8. Removing the last approver code, or moving a person to a role without one, ends his approval phone in the same transaction; nobody else is signed out; the next request uses the new list.
9. A role change clears overrides, also within the same base; PATCH with the same `role` keeps the custom role; changing `role` alone clears it.
10. Two editors: the second gets 409 `ROLE_CHANGED` and nothing is lost. Parallel tests: assign against switch-off, assign against edit, role edit against user edit (no deadlock).
11. Preview equals the real result for a role with overrides, including a kept Allow and an Allow that stops working; it writes nothing.
12. Security log rows with before / after for each action; none for a save without change; the runtime role still cannot read the log.
13. Every new or changed route: 403 for a non-Owner, 401 without a login.
14. Speed: the session query on the test database, before and after; no measurable loss (QA states the figures).
15. Screenshots of list, editor and review against the approved design.

**Existing tests that must pass:** all suites. Closest: `unit/permissions`, `unit/identity-*`, `unit/quick-login`, and integration `permissions`, `kitchen-s1`, `kitchen-s2`, `pos-station`, `push-p1b`, `live-data-l1/l2`, `notifications-p1a`, `mahir-4.3`, `mahir-4.4`, POS-6 stock from sales; frontend `RolesPermissionsPage`, `UsersPage`, `UserPermissionsDialog`, `KitchenUser`, `StationUser`, `Sidebar`, `auth-flow`. Expected edits only: exact-shape checks of a user answer gain `custom_role`; page tests follow the matrix to its new address. Any other changed expectation is a finding. `docs/reference/` files are updated.

## 10. Not touched

Role checks of other modules, the permission catalog and its codes, built-in lists, Owner rules, station sessions, `effectivePermissions` itself, quick login's four fields, several roles per person, per-person limits, 7.2 and 7.3. "Menu Admin" and "Delivery Cashier" are made by the Owner in the screen, never by the migration.

## 11. Owner questions (all CONFIRMED 2026-12-22 as recommended)

| # | Question | Recommended default |
|---|---|---|
| Q-1 to Q-5 | In the requirements file | As written there |
| Q-A | Custom role based on "Department screen"? | No |
| Q-B | May a role be switched off when only inactive people still have it? | Yes; they need another role when they come back |

**Unverified:** nothing was run, neither migration nor speed. Checked by the chat "7": the design's "Based on" list offers the five bases only, without Department screen (Q-A as recommended). Counts in the design are samples; the screen shows the live catalog length.
