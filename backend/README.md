# Inventory S-01/S-02/S-03/S-04/S-05/S-06/S-07 backend

Item Master create/edit (S-01), UOM/Brand/Pack Variant Masters (S-02), Supplier Master + Purchase Record + Rate Comparison (S-03), Stock Locations + Opening Stock + balances (S-04, quantity-only, ADR-0008), direct Goods Receiving (S-05, ADR-0009) Purchase Orders with optional receipt link (S-06, ADR-0010) and two-step Stock Transfers between locations (S-07, ADR-0011) are implemented, plus staff login, sessions and user management (Identity 1A, ADR-0014), the permission matrix (ADR-0015) and the CSV import tool with demo data (ADR-0017). Physical stock counts (ADR-0019 D-04, slice S3) are implemented too. No Redis, kitchen demand/consumption, Supplier Ledger/Payments, or costing/valuation.

## Foundation

Node.js 24, strict TypeScript, Fastify, Zod, pg, dotenv; plain SQL migrations executed by node-pg-migrate; Vitest and Fastify inject; ESLint with TypeScript ESLint. Exact resolved versions are in package-lock.json. Dependencies were installed without lifecycle scripts. No ORM, CORS plugin or in-memory database emulator is needed. Node 24 already existed on the workstation.

Dependency rationale: Fastify is the approved HTTP server, Zod validates untrusted data, pg supplies PostgreSQL transactions, dotenv handles local configuration, node-pg-migrate tracks plain SQL changes. Vitest tests behavior and real PostgreSQL; ESLint/TypeScript check code; tsx supplies the development runner. No production frontend/session dependencies are introduced.

## Local development and migrations

Run commands from backend/. Use Node 24 and `npm ci --ignore-scripts`.

1. Supply a local `POSTGRES_PASSWORD`, then `docker compose up -d postgres`. Compose binds PostgreSQL only to loopback and contains no default password. Docker is optional if a compatible local PostgreSQL instance already exists; it is not installed automatically.
2. Provision an empty development database and a dedicated runtime login using your local PostgreSQL administrator. Keep administrator/migration credentials separate from API credentials. Do not use a superuser or table owner for the API.
3. Set `DATABASE_URL` to the migration-owner connection for `npm run migrate:check`, then `npm run migrate`. These commands default to up migrations only. Never apply to a production or existing business database without a separate migration approval.
4. As owner, grant the dedicated runtime login privileges with `psql ... -v runtime_role=YOUR_RUNTIME_ROLE -v schema_name=public -f scripts/runtime-grants.sql`. The login must not inherit elevated memberships, own schema/tables, or have sequence UPDATE privilege. The grant file does not create accounts or passwords. This is the single authoritative grant source: integration tests execute this same file (substituting their own per-run isolated schema for `schema_name`) instead of duplicating grant statements — see `tests/integration/helpers/runtime-grants.ts`.
5. Set API `DATABASE_URL` to the runtime login (see .env.example), then `npm run dev` or `npm run build` and `npm start`.

**Upgrading an existing database** (e.g. applying a new slice): stop the API, run step 3 (`npm run migrate`), re-run step 4 (`runtime-grants.sql`) — every time, because new code may insert into columns the older grants do not cover — and only then start the new build. For S-06 this is required: the S-05 receipt insert now names `purchase_order_id`/`purchase_order_line_id`, so without the re-applied grants even direct receiving fails with a permission error. For S-07 (`202609270003_inventory_s07_stock_transfer`) the same order is required: migrate → re-run `runtime-grants.sql` → start the new build; without the new grants on `stock_transfer*` every transfer call fails with a permission error (existing insert column lists are unchanged).

The standalone server binds to 127.0.0.1. Since Identity 1A (ADR-0014) `server.ts` composes the real AuthContext provider: every API call needs `Authorization: Bearer <access token>` from `/api/auth/login`, and user, role and branch are read from the database on each request (see "Login and users" below). Tests may still inject trusted contexts directly through `buildApp`'s `authProvider` option. There is no X-Auth-Context/header-to-role shortcut.

## Login and users (ADR-0014)

Endpoints, bodies and error codes: [docs/engineering/identity-1a-contract.md](../docs/engineering/identity-1a-contract.md). Code: `src/identity/`. Tables: `app_user`, `user_session`, `user_session_refresh_history`, `identity_audit` (migration `202612090002_identity_users_sessions`, additive).

- Passwords: Node's built-in scrypt (N=32768, r=8, p=1, 16-byte salt), stored as `scrypt$N$r$p$salt$hash`. Plain passwords and refresh tokens are never stored, logged or returned; refresh tokens are stored only as SHA-256.
- Access token: HS256 JWT signed with `AUTH_JWT_SECRET`; every request also checks the session and the user in the database, so a deactivated user or a revoked session loses access at once. Refresh token: `itp_refresh` cookie (`HttpOnly; SameSite=Strict; Path=/api/auth`), rotated on every refresh. Every replaced token is kept (as SHA-256) in `user_session_refresh_history`.
- Reuse and grace: presenting **any** earlier refresh token of a session that was replaced `AUTH_REFRESH_GRACE_SECONDS` (default 30) or more ago is treated as theft: the whole session is revoked and `REFRESH_REUSE_DETECTED` is logged. A token replaced less than that ago (several tabs refreshing at the same moment) is accepted and rotated again, still subject to idle/absolute expiry and revocation; each such refresh is logged as `REFRESH_GRACE_USED`. `0` disables the grace. A token replaced by a security action (password change), or replaced before the user's latest password change, gets no grace: any later use, even immediately, revokes the session.
- A user created or reset by an Owner must change the password first: until then every API except `/api/auth/me`, `/api/auth/change-password` and `/api/auth/logout` answers `403 PASSWORD_CHANGE_REQUIRED`.
- Lockout: after `AUTH_LOCKOUT_THRESHOLD` wrong passwords in a row the account is locked for `AUTH_LOCKOUT_MINUTES` (that login attempt still answers 401; later attempts answer `423 ACCOUNT_LOCKED` without checking the password and without extending the lock). The counter restarts at zero once the lock is set; a correct login, a successful password change or an Owner's password reset clears it.
- A wrong `current_password` on `/api/auth/change-password` counts on the same counter (logged as `LOGIN_FAILED`, reason `WRONG_CURRENT_PASSWORD`). The attempt that reaches the threshold locks the account, revokes all the user's sessions and answers `423 ACCOUNT_LOCKED { locked_until }`; while locked, change-password answers 423 without checking.
- An Owner cannot reset their own password (`409 CANNOT_RESET_SELF`); they use change-password, which checks the current one.
- Login usernames that do not match the username format answer 401 and are not stored in the log (`username_attempted` null, `details.username_format_invalid: true`), so a password typed into the username field is not kept.
- Security log: `identity_audit` is append-only (triggers reject UPDATE/DELETE/TRUNCATE; the API role can only INSERT, and not `occurred_at`, which the database stamps). Each row records the actor with their role and branch at that moment (`actor_role`, `actor_branch_id`; null when there is no actor, e.g. CLI, failed login, refresh reuse). Users and sessions can never be deleted.
- Audited IP: set `TRUST_PROXY=loopback` when a web server on the same machine passes the requests on (the VPS, deploy/vps); the logged IP is then the client's, taken from `X-Forwarded-For`, and only when the request comes from this machine. Without it the logged IP is the proxy's address.

Settings (in `backend/.env`; defaults are ADR-0014 defaults the owner may revise):

| Setting | Default | Meaning |
|---|---|---|
| `AUTH_JWT_SECRET` | none (required) | At least 32 bytes with at least 10 different characters, e.g. `openssl rand -base64 48`. The API refuses to start without it, if it is weaker, or if it is the `.env.example` placeholder. Never commit it. |
| `AUTH_PASSWORD_MIN_LENGTH` | 8 | Minimum password length (maximum is always 200) |
| `AUTH_LOCKOUT_THRESHOLD` / `AUTH_LOCKOUT_MINUTES` | 5 / 15 | Wrong passwords before a lock / lock duration |
| `AUTH_ACCESS_TOKEN_MINUTES` | 15 | Access token lifetime |
| `AUTH_SESSION_IDLE_MINUTES` / `AUTH_SESSION_MAX_HOURS` | 30 / 12 | Session ends after this much inactivity / at the latest after this long |
| `AUTH_REFRESH_GRACE_SECONDS` | 30 | 0–120. How long a just-replaced refresh token is still accepted (several tabs); older ones revoke the session |
| `AUTH_COOKIE_SECURE` | false | Must be `true` when the app is served over HTTPS; the API logs a warning at startup while it is false |

**First Owner:** `npm run user:create-owner` (from `backend/`, with `DATABASE_URL` set to the migration-owner connection, as for `npm run migrate`). It asks in the terminal for username, display name, branch id (default `branch-main`) and the password twice; the password is typed with hidden input (nothing is echoed) and is never accepted as a command-line argument. It creates an active OWNER that does not have to change the password, records `USER_CREATED` (source `cli`) in the security log, and refuses a username that already exists. It must be run in an interactive terminal.

**Upgrading an existing database to Identity 1A:**

1. Stop the API.
2. Run `npm run migrate` with the migration-owner `DATABASE_URL` (needs owner approval for `erp_local` or any database with real data).
3. Re-run `scripts/runtime-grants.sql` for the runtime role (new grants on `app_user`, `user_session`, `user_session_refresh_history`, `identity_audit`).
4. Add `AUTH_JWT_SECRET` (and any other `AUTH_*` setting you want to change) to `backend/.env`.
5. Create the first Owner with `npm run user:create-owner`.
6. Set `DATABASE_URL` back to the runtime login and start the API. Owners then add the other users in the app.

## Permissions (ADR-0015)

Endpoints and error codes: [docs/engineering/identity-1b-contract.md](../docs/engineering/identity-1b-contract.md). Catalog (codes, groups, labels, Owner-only flags): `src/identity/domain/permissions.ts`, the single source of truth.

- Every Inventory action checks one permission code (e.g. `item.view`, `receipt.create`, `stock.adjust`); missing → `403 FORBIDDEN`. Changing a supplier's or location's `active` status additionally needs `supplier.deactivate` / `location.deactivate`, which stay Owner-only, as does `users.manage` (all of `/api/users*` and `/api/permissions*`) and `data.import` (the import tool, ADR-0017).
- Required permissions: each code lists what it `requires` (ADR-0015 table, returned in `GET /api/permissions`). A role list must include everything its codes require (otherwise `400 PERMISSION_REQUIRES { missing }`), and a code is effective only while everything it requires is effective.
- Custom roles (Mahir 7.1, [contract](../docs/engineering/mahir-7.1-custom-roles-contract.md)): `GET /api/permissions` adds `role_list`; `POST /api/permissions/roles` creates, `PUT /api/permissions/roles/:id` saves the complete role with the `revision` it was opened on (`409 ROLE_CHANGED` when stale), `POST /api/permissions/roles/:role/preview` shows the effect per person and writes nothing. Users take `custom_role_id`; `role` stays the base. The database function `identity_role_codes` alone decides whose list applies.
- Effective permissions = (role permissions ∪ per-user Allow) − per-user Block, then codes whose requirements are missing are dropped (repeatedly). Owners always have every code and cannot be edited. They are read from the database with the session on every request, so a change applies to the next request; `CurrentUser.permissions` (login, refresh, change-password, me) lists them.
- Changing a user's role (`PATCH /api/users/:id`) clears that user's personal Allow/Block settings in the same transaction (recorded as `overrides_cleared` in the `USER_UPDATED` row); the user then has exactly the new role's permissions.
- Saving a role or a user's overrides also deletes stored codes that are no longer in the catalog (listed as `removed_unknown` in the audit row).
- Fail closed: a request context without a permission set has no permissions at all, whatever its role. (Tests that inject a context add the role's starting values explicitly with `tests/helpers/role-defaults.ts`.)
- Starting values keep the earlier behaviour: Manager has every grantable code. Store Keeper starts with view demands, send from demands / close remainder (seeded by S2) and view / enter counts (seeded by S3), with what they need (ADR-0019 OQ-5); Kitchen with its D-02 set plus view / create demands. Where the sections below say "Owner/Manager", that describes these starting values; the Owners can now change them.
- Tables (migration `202612090003_identity_permissions`, additive): `role_permission` (MANAGER seeded) and `user_permission_override`. Each change replaces rows in one transaction with a `PERMISSIONS_CHANGED` row in `identity_audit` (added and removed codes); a change that changes nothing writes no row. The migration also widens the Inventory audit tables' `actor_role` check to include `STORE_KEEPER`, so a Store Keeper who is granted an action can be recorded as its actor.
- Runtime grants: SELECT/INSERT/DELETE on the two permission tables only (rows are replaced; every change is audited); no UPDATE, no TRUNCATE (also blocked by triggers).

**Upgrading to 1B:** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql`, start the API. Nothing changes for anyone until an Owner edits the matrix.

## Kitchen login (ADR-0019 D-02, slice S1)

Design: [docs/engineering/phase4-kitchen-demand-count-design.md](../docs/engineering/phase4-kitchen-demand-count-design.md) 1.3, 3.1. Contracts: [identity-1a-contract.md](../docs/engineering/identity-1a-contract.md), [identity-1b-contract.md](../docs/engineering/identity-1b-contract.md).

- New role `KITCHEN` (label "Kitchen") wherever a role is checked: `app_user.role`, `identity_audit.actor_role`, `role_permission.role` and the `actor_role` check of the 11 Inventory audit tables. `KITCHEN` is an editable role on the matrix (`PUT /api/permissions/roles/KITCHEN`).
- Every Kitchen user is linked to exactly one KITCHEN location of their branch: `app_user.kitchen_location_id` (check: set exactly for `KITCHEN`). `POST /api/users` takes `kitchen_location_id` (required for Kitchen: `400 KITCHEN_LOCATION_REQUIRED`; refused for other roles: `400 KITCHEN_LOCATION_NOT_ALLOWED`; not a KITCHEN location of the user's branch or unknown: `409 KITCHEN_LOCATION_INVALID`; inactive: `409 LOCATION_INACTIVE`). `PATCH /api/users/:id` may send it; changing the role to Kitchen needs it, changing the role away clears it, and reactivating a Kitchen user whose kitchen is inactive answers `409 LOCATION_INACTIVE`. The trigger `app_user_kitchen_link` is the database backstop (type, branch, and an active kitchen for an active user). Changes are in `USER_CREATED` / `USER_UPDATED` details.
- `CurrentUser` and `UserSummary` carry `kitchen_location: { id, name } | null`. The link is read with role and branch on every request (`AuthContext.kitchenLocationId`), never from the token, so a change applies to the next request.
- Starting permissions (seeded): `item.view`, `location.view`, `transfer.view`, `transfer.receive`. The demand and count codes come with S2 / S3.
- **Kitchen scoping** (`src/inventory/persistence/kitchen-scope.ts`, `allowedLocationIds`): a Kitchen user's kitchen set is their kitchen plus the freezers under it. Transfers: list / open transfers whose source **or** destination is in the set (S2, S1 review); receive / cancel only transfers **to** the set; send (if ever granted) only **from** the set. Stock balances, movements and `/api/stock/negative-balances` (if granted) only for the set; opening / adjustments (if granted) only in the set. Anything else answers 404 like another branch. A Kitchen context without a link gets an empty set (fail closed); other roles are not limited. Receipts, purchase orders, suppliers and the locations list are not kitchen-scoped.
- A KITCHEN location that an **active** Kitchen user is linked to cannot be deactivated: `409 LOCATION_HAS_KITCHEN_USERS`, trigger `stock_location_kitchen_users` as backstop.
- Migration `202612090020_identity_kitchen_role` (additive). Its Down refuses while a Kitchen user exists, any audit row (security log or Inventory audit tables) has `actor_role = 'KITCHEN'`, or a per-user override of `transfer.receive_excess` exists; otherwise it removes the seeded rows, the column, triggers and index, and restores the previous checks exactly.

**Upgrading to S1 (Kitchen login):** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (user create / edit now write `app_user.kitchen_location_id`; without the new column grants every user create or edit fails with a permission error), then start the new build and the new frontend together.

## Kitchen demand and approval setting (ADR-0019 D-01, D-03, slice S2)

Design: [docs/engineering/phase4-kitchen-demand-count-design.md](../docs/engineering/phase4-kitchen-demand-count-design.md) 1.2, 1.4, 1.4a, 1.6, 2, 3.2–3.4. Owner decisions: ADR-0019 (incl. OQ-1 … OQ-12, Q-037, Q-038). A "demand" on screen is a requisition in the API.

- **Item setting** `needs_kitchen_approval` ("Needs approval before sending to a kitchen", default `false` for every item): on every item response; accepted on `POST` / `PATCH /api/inventory/items`. Changing it needs `item.edit`; a creator with only `item.create` may leave it out or send `false` (`true` → `403 FORBIDDEN`). Audited through `inventory_audit` (full before/after snapshot).
- **Into a kitchen** (SQL `inventory_kitchen_of`, `inventory_is_into_kitchen`, used by the API and the triggers): the destination is a KITCHEN or a FREEZER under a KITCHEN, and the source is not in that same kitchen. Kitchen ↔ its own freezer is internal.
- **Approval guard** — every way an approval item could reach a kitchen beyond what was approved:
  - direct transfer into a kitchen → `409 APPROVAL_REQUIRED` `{ lines: [{ line_no, item_id, item_code, item_name }] }` (after branch/404 and inactive checks, before `NO_STOCK_RECORD` / `STOCK_WILL_GO_NEGATIVE`), for every role; trigger backstop on `stock_transfer_line`;
  - supplier receipt at a kitchen or kitchen freezer (Q-037) → `409 APPROVAL_REQUIRED` with the lines; trigger on `goods_receipt_line`;
  - receive more than was sent, into a kitchen (Q-038, 1.4a) → `409 EXCESS_NOT_ALLOWED_APPROVAL_ITEM` `{ lines: [{ line_id, item_code, item_name, sent_quantity }] }` for everyone, checked after the `transfer.receive_excess` permission; trigger on `stock_transfer_settlement`;
  - a send from a demand → at most `can_send_quantity` per line (service and trigger). Opening stock, adjustments and counts are not limited.
- **Endpoints** (`/api/inventory/requisitions`; permission first → 403, then branch / own kitchen → 404 `REQUISITION_NOT_FOUND`):
  - `POST` (`requisition.create`) `{ kitchen_location_id?, needed_by?, note?, lines: [{ item_id, quantity, note? }] }` → 201. A Kitchen user leaves the kitchen out (another one → `403 NOT_YOUR_KITCHEN`); others must send an active KITCHEN of the branch (`400 KITCHEN_LOCATION_REQUIRED`, `409 KITCHEN_LOCATION_INVALID`, `409 LOCATION_INACTIVE`, `409 ITEM_INACTIVE`). 1–100 lines, each item once; `needed_by` is an ISO time, information only. Number `REQ-000001` by trigger. A demand is never edited.
  - `GET` (`requisition.view`) `?status=OPEN,PARTLY_SENT&kitchen_location_id=&waiting_approval=true&can_send=true` → summaries newest first with `line_count`, `lines_waiting`, `lines_ready`; since ADR-0021 also `search`, paging and `summary=true` (`X-Requisition-Summary`) (see the batch-2 contract); `GET /:id` → the demand with lines (`approval_state`, `approved_quantity`, `decision_reason`, `allowed_quantity`, `sent_quantity`, `closed_quantity`, `close_reason`, `can_send_quantity`, `open_quantity`) and linked `transfers`.
  - `POST /:id/decisions` (`requisition.approve`) `{ lines: [{ line_id, decision: APPROVE|REJECT, approved_quantity?, reason? }] }` — approved defaults to requested, must be > 0, ≥ sent, ≤ requested (`400 APPROVED_QUANTITY_INVALID`); reject needs a reason (`400 REJECT_REASON_REQUIRED`); `409 APPROVAL_NOT_NEEDED`, `409 ALREADY_DECIDED` (final, OQ-11), `409 LINE_ALREADY_CLOSED`, `400 LINE_NOT_ON_REQUISITION`.
  - `POST /:id/send` (`requisition.fulfil`) `{ from_location_id, to_location_id?, confirmNegative?, lines: [{ line_id, quantity }] }` → 201 `{ requisition, transfer }`. `to` defaults to the kitchen and may be one of its own freezers (`409 DESTINATION_NOT_IN_KITCHEN`); `from` must be outside that kitchen (`409 SOURCE_IN_SAME_KITCHEN`); waiting / rejected lines → `409 APPROVAL_REQUIRED` `{ lines: [{ line_id, item_code, item_name, approval_state }] }`; above `can_send_quantity` → `409 QUANTITY_EXCEEDS_OPEN` `{ lines: [{ line_id, can_send_quantity }] }`. Then the unchanged ADR-0011 / ADR-0018 send path (`NO_STOCK_RECORD`, `STOCK_WILL_GO_NEGATIVE`, `confirmNegative`). The transfer carries `stock_requisition_id` and each line `stock_requisition_line_id`.
  - `POST /:id/close-lines` (`requisition.fulfil`) `{ lines: [{ line_id, reason }] }` — closes the open remainder (`closed_quantity` set by trigger); `409 LINE_ALREADY_CLOSED` (line `closed`: something closed and nothing open), `409 NOTHING_OPEN`. A waiting line may be closed too ("not coming"); it can then no longer be decided. Q-047: if a transfer made from the line is cancelled after a close, the cancelled quantity is open again (the closed quantity stays closed) and can be sent or closed with a further closure record; a line's `closed_quantity` is the sum of its closures, `close_reason` the latest one's, and `closed` tells whether anything is still open.
  - `POST /:id/cancel` `{ reason }` — the creator with `requisition.create`, or `requisition.cancel` (else `403 FORBIDDEN`); only while `OPEN` with nothing sent (`409 REQUISITION_STATUS_CONFLICT`). `CANCELLED` is final.
  - Any action on a demand that is not `OPEN` / `PARTLY_SENT` → `409 REQUISITION_STATUS_CONFLICT`.
- **Derived progress and status** (view `stock_requisition_line_progress`, never stored): approval needed = the line's snapshot at creation **or** the item's current setting (OQ-2); sent = linked transfer lines whose transfer is not cancelled (OQ-3: a cancel reopens, also after a close, Q-047; OQ-4: a short receipt does not); open = allowed − sent − closed. Status `OPEN` → `PARTLY_SENT` → `SENT` (everything sent as requested) / `CLOSED` (nothing open, something less than requested). The stored status is refreshed in the same transaction after every change, also by a trigger when a demand transfer is cancelled outside the API; a deferred check refuses a commit whose stored status differs from the derived one, or a demand without lines.
- **Transfers:** `StockTransfer` gains `stock_requisition_id`, `requisition_number`, lines `stock_requisition_line_id`; summaries `requisition_number`; `GET /api/inventory/transfers?requisition_id=`. Cancelling a demand transfer locks the demand first, then the transfer (a `stock_transfer_settlement` trigger named to fire before ADR-0018's validate trigger does the same for any caller), refreshes the demand and writes a `TRANSFER_CANCELLED` row in `stock_requisition_audit`. A receive takes no demand lock; it locks both locations, then the items `FOR SHARE` in id order (as a send does) before the approval excess check, so a concurrent setting change is seen.
- **Locks** (design 1.6): demand `FOR UPDATE` → transfer → locations `FOR SHARE` → items `FOR SHARE` → item+location advisory locks. Approve, send, close and cancel of one demand run one after the other; the send re-checks under the item locks, so a concurrent setting change or decision is always seen.
- A kitchen with an `OPEN` / `PARTLY_SENT` demand cannot be deactivated: `409 LOCATION_HAS_OPEN_REQUISITIONS`, trigger backstop.
- Audit: `stock_requisition_audit` (`CREATE`, `DECIDE`, `SEND`, `CLOSE_LINES`, `CANCEL`, `TRANSFER_CANCELLED`), full before/after snapshots, append-only. Decisions and closures are insert-only and final.
- Migration `202612090050_inventory_kitchen_demand` (numbered after S3's `202612090040_inventory_stock_count`, which reached main first, so a database migrated at main upgrades in order; Down therefore rolls back S2 before S3; additive; replaces three ADR-0011 transfer functions keeping every old check; also lets `import_batch.actor_role` accept `KITCHEN`). Its Down refuses while any demand exists, any item has the setting on, an import-log row by a Kitchen user exists, or a per-user override of a `requisition.*` code exists; otherwise it drops the S2 objects, restores the three functions exactly and removes the `requisition.*` role rows (the other codes it seeded for Kitchen / Store Keeper exist without S2 and are kept).

**Upgrading to S2 (kitchen demand):** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (item create / edit now write `needs_kitchen_approval` and transfers the demand link columns; without the new grants every item save and every transfer send fails with a permission error), then start the new build and the new frontend together.
## Stock count (ADR-0019 D-04, slice S3)

Endpoints, response fields and error codes: [docs/engineering/stock-count-contract.md](../docs/engineering/stock-count-contract.md). Design: [phase4-kitchen-demand-count-design.md](../docs/engineering/phase4-kitchen-demand-count-design.md) 1.5, 1.6, 3.5, 5. Code: `src/inventory/{domain,application,persistence,api}/*stock-count*`.

- A counter (`count.enter`) starts a count for one location — all active items with a stock record there, or chosen items (OQ-10) — enters counted quantities (saved per line) and submits. One open count per location. Nothing in stock changes until a finaliser (`count.finalise`, Manager by default) finalises; then one `ADJUSTMENT` per non-zero difference is written with the reason `Stock count CNT-000123`. Sending, receiving and adjusting stay allowed during a count.
- **Exact cut-off (OQ-7):** `stock_movement.ledger_seq` is drawn by a trigger after the item + location lock; the count line trigger stores `book_at_count` and `ledger_seq_at_count` under the same lock when a quantity is saved. Difference = counted − book at count; "moved since count" = movements with a higher `ledger_seq`; balance after = book now + difference.
- **Blind count (OQ-6):** without `count.finalise` no response contains a book value, in any status (one allow-list serializer, `stock-count-view.ts`). The movements endpoint needs `count.finalise`.
- **Recount:** the finaliser picks the lines (none pre-selected, `400 RECOUNT_LINES_REQUIRED` without), they are emptied, the round goes up; the earlier values stay in `stock_count_audit`. Finalise carries the reviewed `round` (`409 COUNT_CHANGED`).
- **Blocks:** `409 PENDING_TRANSFERS_TO_LOCATION` while a counted item has a transfer to the location not yet received (OQ-8); `409 COUNT_ADJUSTMENT_NEGATIVE` when an adjustment would take the balance below zero (OQ-9, ADR-0018 unchanged: send those lines back). A negative book balance is corrected like any difference. `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY` `{ lines: [{ line_id, item_id, item_name }] }` when a finaliser other than Owner / Manager would write a gain of an approval item at a kitchen or its freezer (Q-046); nothing written.
- Manual adjustments refuse a "Stock count CNT-…" reason (`400 RESERVED_REASON`); a deferred trigger refuses such an adjustment that is not linked to a count result. A location with an open count cannot be deactivated (`409 LOCATION_HAS_OPEN_COUNT`, trigger backstop).
- Permissions `count.view`, `count.enter`, `count.finalise` (group "Stock count"). Seeds: Manager all three; Store Keeper `count.view`, `count.enter` plus `item.view`, `location.view` (OQ-5); Kitchen none (if granted: own kitchen set only).
- Tables (migration `202612090040_inventory_stock_count`, additive): `stock_count`, `stock_count_line`, `stock_count_result`, `stock_count_audit`, sequences `stock_count_no_seq` and `stock_movement_ledger_seq`. No DELETE / TRUNCATE; lines updatable only while COUNTING; results and audit insert-only. Down refuses while any count exists or a per-user override of a count code exists; otherwise it removes the count objects, the `count.*` role rows and `ledger_seq` (the Store Keeper's `item.view` / `location.view` rows stay).

**Upgrading to S3:** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (every ledger insert now draws `stock_movement_ledger_seq`: without the new sequence grant **every stock movement fails** with a permission error), then start the new build and the new frontend together.

## Automatic accounting entries (Mahir 10.3)

Contract: [mahir-10.3-counter-entries-contract.md](../docs/engineering/mahir-10.3-counter-entries-contract.md). Every API process posts the closed business days that have no entry yet: at start, then 60 s after each run ends (`src/accounts/application/counter-posting.ts`); several processes are safe. Setting `ACCOUNTS_WORKER` (`on` / `off`, default `on`): **`off` on every copy of the restaurant server**, where "Run now" is refused too. A day that fails is logged as `ACCOUNTS_DAY_NOT_POSTED` with its id and error code and tried again by the next run; POS and the day close never wait for it. At shutdown the day in progress commits or rolls back. A long write transaction in any database of the same PostgreSQL server delays the posting (the check for unfinished writers is server-wide). The migration needs `scripts/runtime-grants.sql` again.

## Automatic entries from purchase and stock, month close (Mahir 10.4b)

Contract: [mahir-10.4-purchase-stock-entries-contract.md](../docs/engineering/mahir-10.4-purchase-stock-entries-contract.md) sections 3 to 5. After the business days the same worker posts every bill, return, supplier payment part, changed old balance and approved wastage that has no entry yet, by the time it was written, one transaction each (`acc_post_event`). An event that fails is logged as `ACCOUNTS_EVENT_NOT_POSTED` with its kind, id and error code and tried again by the next run. A month of the books is locked only by `POST /api/accounts/months/:id/lock`: it posts the food cost from the month-end count and keeps its figures (`acc_month_close`). It waits up to 3 s for records that are just being saved, then answers `TRY_AGAIN`, and is refused with `ACCOUNTS_WORKER=off` like "Run now".

**Upgrading to 10.4b:** stop the API, take a backup, run `npm run migrate` (migration `202612310830_accounts_purchase_stock_entries`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql`, start the new API and screens together. The migration stops, changes nothing and names table and row when an old amount is not a number (NaN), and when a branch with a chart has no active Owner. A NaN is corrected only with the Owner's decision, in one transaction as superuser: `BEGIN; SET LOCAL session_replication_role = replica; UPDATE ... WHERE id = ...; COMMIT;`, never with `DISABLE TRIGGER`. No audit row is written then: record who, when, table, id, old and new amount by hand, and run the migration again. A chart that exists gets the account "Kharid ka tax, wapas lena hai" (1320 or the next free code). The first run posts everything since the start day. Down is refused once such an entry, a closed month or a tax setting exists; then go forward with a new migration. Once migration 0850 is applied and a chart of accounts exists, this Down cannot be reached at all (next note).

**Upgrading to 0960** (migration `202612310960_accounts_late_opening_stock`, [late-opening-stock-contract.md](../docs/engineering/late-opening-stock-contract.md)): stop the API, take a backup, run `npm run migrate` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without it opening balances, the close preview, the month close and Checks fail), start the new API and screens together. It changes no stored figure: a month closed before with opening stock outside the books is named on Checks, and the Owner reopens it and closes it again. Its Down refuses once a close took or listed such stock; after a Down run the `runtime-grants.sql` of the release before, together with its program: the script of this release names functions that are gone.

**Upgrading to 0850 / 0860 / 0870** (migrations `202612310850_pos_due_orders`, `202612310860_inventory_average_rate_source`, `202612310870_activity_hide_customer_days`; the fifth joint merge, main `e6c30ca7`):

- Stop the API, take a backup, run `npm run migrate` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without it "Due" fails), start the new API and screens together.
- 0850 is forward-only once a chart of accounts exists: its Down refuses when the chart holds the Due account, used or not (a refused Down changes nothing), so the Down of 0830 cannot be reached either. Go forward with a new migration.
- 0850's Down also refuses once any order was put in Due, with or without a chart of accounts.
- 0860's Down refuses once a wastage or production line was priced at the average rate or the default price.
- After the restaurant server is updated, rebuild the VPS live copy (0850 and 0860).

## Live notifications (ADR-0020 D-03, slice P1a)

Endpoints, events, the stream and error codes: [docs/engineering/notifications-p1a-contract.md](../docs/engineering/notifications-p1a-contract.md). Design: [phase-p1-notifications-design.md](../docs/engineering/phase-p1-notifications-design.md) revision 3. Code: `src/platform/outbox/` (the writer), `src/inventory/domain/events.ts` (fact schemas), `src/inventory/persistence/outbox-events.ts` (producer hooks), `src/notifications/{domain,application,persistence,api}`.

- **Transactional outbox.** The six first events (owner NQ-1: approval needed, ready to send, below zero, more received than sent, transfer arriving at a kitchen, count to review) and their resolve events are written by the Inventory repositories with `appendOutboxEvent` in the business transaction, after the business writes and while the record's own lock is held (`entity_seq` drawn there). Hooks: demand create / decide / send / close-lines / cancel; transfer send / receive / cancel (incl. Q-047: a cancel that reopens a closed waiting line raises a new approval need); count submit / send back / finalise / cancel; the item setting "Needs approval" (locks the affected open demands first, in id order, then the item; retried when a demand of the item committed meanwhile or a lock was not free within 1 s (`lock_timeout`); `409 ITEM_BUSY` after three tries, so the answer comes within a few seconds at worst; the affected demands are locked with one query and read in two, about 40 ms with 20 open demands and 70 ms with 50). Facts are validated by a strict zod schema per event type: never balances, book or counted quantities, differences, prices or typed reasons. `dedupe_key` is unique. Imports produce no events.
- **Worker in every API process** (`NOTIFICATION_WORKER=on`): woken by `NOTIFY outbox` at commit and polling every 5 s; claims one event per transaction with `FOR UPDATE SKIP LOCKED` (safe with several processes; a crash rolls back), resolves recipients from the permissions in force now (identity `listUsersWithPermission`, same `effectivePermissions()` as login; Kitchen users only for their kitchen set via `inventory_kitchen_of`; never the actor), collapses per person / type / record, resolves only older needs (`entity_seq`), draws each user's gap-free `change_seq` from `notification_user_cursor`, and `NOTIFY notification_user` (payload = user id only). A failed event is retried with back-off (5 s, 30 s, 2 min, 10 min, then hourly; `NOTIFICATION_EVENT_STUCK` logged after 10 attempts).
- **Stream** `GET /api/notifications/stream`: SSE written to the raw socket (no `onSend` hook, e.g. compression, ever sees it; `Cache-Control: no-cache, no-transform`), Bearer auth like every route, catch-up from `Last-Event-ID` limited to the caller's own rows, `reauth` at access-token expiry, session / user / permissions re-checked every 60 s without touching the session (`revoked`). One LISTEN connection per process fans out to its streams; streams also poll every 30 s.
- **Approve / Reject** from a notification calls the normal decisions route; headers `X-Notification-Id` / `X-Notification-Channel` link the attempt to the notification (`notification_action`, written after the response, never changing it). `409 ALREADY_DECIDED` lists the existing decisions.
- Tables (migration `202612100010_platform_notifications`, additive): `outbox_event`, `notification_user_cursor`, `notification`, `notification_action`, sequence `outbox_entity_seq`. No DELETE / TRUNCATE anywhere (triggers, even for the schema owner); fixed columns and set-once times guarded by triggers; `notification_action` append-only. Down refuses while any of the four tables has a row.
- Settings (technical): `NODE_ID` (default `main`), `NOTIFICATION_WORKER` (`on` / `off`), `NOTIFICATION_MAX_STREAMS` (default 500). Measured locally (integration test): commit → open stream in about 12–25 ms (target under 1 s, ADR-0021 D-03).
- **Shutdown** (SIGTERM / SIGINT, `src/server.ts`): stop accepting connections and end every open stream, stop the worker (an event in flight commits or rolls back), UNLISTEN and release the LISTEN connection, then end the pool; exit 0. If anything still hangs after 10 s the process exits 1.
- Behind a reverse proxy (P3) the stream needs response buffering off for `/api/notifications/stream` (the API already sends `X-Accel-Buffering: no`) and an idle timeout above the 25-second ping.

**Upgrading to P1a (notifications):** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (every demand, transfer and count change now writes `outbox_event` and draws `outbox_entity_seq`: without the new grants **those changes fail** with a permission error), then start the new build and the new frontend together.

## Live data events (ADR-0021 D-02, slice L1)

Contract: [docs/engineering/live-data-events-contract.md](../docs/engineering/live-data-events-contract.md). Design: [live-data-events-design.md](../docs/engineering/live-data-events-design.md). Code: `src/platform/outbox/{data-change-writer,record-locks}.ts`, `src/platform/live/`, `src/inventory/persistence/live-changes.ts`, the hub in `src/notifications/application/stream-hub.ts`.

- Transfers and demands carry `live_version`; every change writes one `data_change` row per record in the business transaction (writer called last, records must be locked by the transaction, `FOR UPDATE NOWAIT` backstop) and `NOTIFY data_change`. The stream sends `data` / `data_reset` only to clients that send `X-Live-Topics`, filtered at send time by branch, view permission and Kitchen set; P1a clients are unchanged.
- Identity changes (`NOTIFY identity_changed`: end session, logout, revoke all, password change or reset, lock, role / permissions / Kitchen link) re-check the affected streams at once: `revoked` within 1 second, data and notifications alike.
- Settings: `LIVE_MAX_EVENTS_PER_SECOND` (50), `LIVE_RESET_THRESHOLD` (200), `LIVE_CATCH_UP_LIMIT` (500), `LIVE_RING_SIZE` (2000).

- **L2:** counts (COUNT, never a figure), stock positions (STOCK_POSITION, the pair's final balance and highest ledger number, `stock.view` only) for every movement writer (opening, adjustment, receipt, transfers, demand send, count finalise), and one BULK row per type for imports. Balance and minus-stock rows carry `live_version`; `GET /api/stock/negative-balances?item_id&location_id` reads one pair. No migration (L1 created everything L2 uses).

**Upgrading to L1 (live data):** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (every transfer and demand change now writes `data_change` and bumps `live_version`: without the new grants **those changes fail** with a permission error), then start the new build and the new frontend together.

## Phone notifications (ADR-0020 D-03, slice P1b)

Contract (endpoints, payload, lock-screen Approve, approval phones, errors, and the list of checks that need real phones): [docs/engineering/notifications-p1b-contract.md](../docs/engineering/notifications-p1b-contract.md). Design: [phase-p1-notifications-design.md](../docs/engineering/phase-p1-notifications-design.md) 3.2, 4.4, 4.5. Session rules: ADR-0014 "approval-phone sessions". Code: `src/notifications/push/` (RFC 8291 encryption and RFC 8292 VAPID with `node:crypto` only — no new dependency), `src/notifications/application/push-{sender,service,actions}.ts`, `src/identity/domain/session-class.ts`; frontend `public/sw.js`, `public/manifest.webmanifest`, `src/features/notifications/push/`.

**Turning push on (once per installation).**

1. `npm run push:keys` prints a new VAPID pair. Put `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a `mailto:` or `https:` contact of the restaurant) into `backend/.env` only. **Never commit the private key**; back it up with the other secrets. A new pair later makes every phone turn notifications on again.
2. Restart the API. Without the keys it starts normally and logs that phone notifications are off; the app then says "Not set up on the server yet".
3. Phones need an **HTTPS** origin (P3 hosting); `localhost` / `127.0.0.1` is the only exception, so real phones cannot be used before P3. iPhones need the Home Screen app (iOS 16.4+).

Other settings (technical, defaults shown in `.env.example`): `PUSH_ENDPOINT_HOSTS` (allow-list of push services; https only, default port, no user name, no IP literal, `*.` = whole-label suffix), `PUSH_ACTION_TOKEN_MINUTES` (15), `PUSH_DELAY_SECONDS` (3), `PUSH_ACTION_RATE_PER_MINUTE` (20), `PUSH_ACTION_INVALID_PER_10_MIN` (10), `AUTH_APPROVAL_PHONE_IDLE_HOURS` (12, may only be lower), `AUTH_APPROVAL_PHONE_MAX_DAYS` (7, may only be lower).

- **Lock-screen Approve** works only on a device whose user ticked "My phone has a screen lock" (an Owner rule the ERP cannot check), while that login is active, for at most 10 waiting lines, never on an iPhone (no buttons there: a tap opens the app, then one tap). The single-use token (hash stored, 15 minutes) approves exactly the lines and quantities that were pushed, through the normal decide code with the approver's own fresh permissions, and is recorded with the device.
- **Approval phones:** an Owner or Manager login with such a device stays logged in for 12 hours without use, at most 7 days; it falls back to the 30-minute rule at once when the device is turned off or unticked, moved, or the role / permission changes. The Owner ends one device's login from Users → Devices.
- Migrations `202612110020_identity_approval_phone_session` and `202612110030_platform_push` (renumbered from the design's 202612100030 / 0040, which would sort before L1's applied `202612110010`; P1c takes `202612110040` or later).

**Upgrading to P1b (phone notifications):** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (logout, Sign out everywhere, password reset, deactivation and End session now disable the login's devices in the same transaction: without the new grants **those fail** with a permission error), add the VAPID settings if wanted, then start the new build and the new frontend together. Both Down migrations refuse while their data exists.

## POS menu and setup (slice POS-1)

Contract (endpoints, shapes, error codes, rules): [docs/engineering/pos-1-contract.md](../docs/engineering/pos-1-contract.md), with its "Build notes". Code: `src/pos/{domain,application,persistence,api}`, registered with `posRepository` in `src/app.ts`.

- Menu categories, items with sizes and prices, deals (one price; FIXED / CHOICE parts whose options are item sizes), paid add-on groups, departments (each item's kitchen screen), POS counters, tables. Nothing is deleted (switch off / on); no stock effect and nothing read from Inventory.
- **Menu version:** every menu write (departments included, counters and tables not) raises `pos_menu_version` FIRST in its transaction (the lock that orders all menu writes of a branch), writes `menu_audit` (and `menu_price_history` for every price set or changed), then one `MENU` live data change. A request that changes nothing writes nothing. Answers carry `X-Menu-Version`.
- **`GET /api/pos/menu`:** the whole selling menu in one answer, built by one statement and kept in process memory per branch and version; `ETag: W/"pos-menu-1-<branch>-<version>"`, `304` on a match. Prices change only with `menu.price` (`PUT /api/pos/menu/prices` with `expected_price`, `409 PRICE_CHANGED` when stale).
- Permissions `menu.view`, `menu.manage`, `menu.price` (group "POS menu"), `pos.setup` (group "POS setup"); Manager starts with all four, Store Keeper and Kitchen with none.
- Tables (migration `202612120010_pos_menu_setup`, additive): `pos_menu_version`, `pos_department`, `pos_counter`, `pos_table`, `menu_category`, `menu_item`, `menu_item_size`, `menu_addon_group`, `menu_addon`, `menu_item_addon_group`, `menu_deal_part`, `menu_deal_part_option`, `menu_price_history`, `menu_audit`; `data_change` gains the type `MENU`. Down refuses once any POS record, history or MENU change exists.

**Upgrading to POS-1:** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the POS-1 grants **every POS write fails** with a permission error), then start the new build and the new frontend together.

## Purchaser module removed (owner decision 2026-12-15)

PUR-1 (purchaser app, PO assignment, purchases with bill photos) and PUR-2 (purchaser cash account) were removed with their routes, permissions and tables. Migration `202612220010_remove_purchaser` drops every `purchaser_*` table, the PO assignment columns and `purchase_order.live_version`, `data_change.user_id`, the two PUR-2 read functions, and the purchaser permission grants and overrides. Kept: the value lists (role `PURCHASER` stays allowed, so existing Purchaser users still load and sign in, with no permission; the role can no longer be given), `item_master.name_ur`, all history (PO audit, outbox, notifications) and the POS cash outs of drawer advances. Its Down recreates the objects empty (no data comes back). `PURCHASER_PHOTO_*` settings are no longer read; photo files on disk are not touched (an old photo folder can be removed by hand).

**Upgrading:** stop the API, run `npm run migrate` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql`, then start the new build and the new frontend together.

## Purchase bill and bill files (Mahir 4.2)

Contract: [mahir-4.2-purchase-bill-contract.md](../docs/engineering/mahir-4.2-purchase-bill-contract.md). Every goods receipt saved from 4.2 on carries one purchase bill (GR number per branch, discount Rs or %, tax, other charges, amount paid and method), computed in PostgreSQL inside the receipt transaction (`src/inventory/persistence/purchase-bill.ts`); discount and other charges go into the item's average cost, tax does not (PKQ-118). Receipts saved before 4.2 have no bill. `GET /api/inventory/purchase-bills` lists the bills (with `X-Purchase-Bill-Summary`); `/api/inventory/purchase-bills/:id/files` stores and serves bill photos / PDFs. The file code (`src/platform/files/`) is the Purchaser photo code restored from git history and generalised: raw request body (no multipart dependency), image metadata stripped, PDFs checked (`%PDF-`, `%%EOF`) and served only as a download, SHA-256 checked on every serve. Files live in `BILL_FILES_DIR` (absolute, outside the project and `FRONTEND_DIST`, checked at start with a real write in `<dir>/_probe`); without it the API starts and only the file routes answer `503 BILL_FILE_STORAGE_UNAVAILABLE`. `GET /api/health/details` (Owner) shows `bill_files`. Limits: `BILL_FILES_*` in `.env.example`. The nightly backup mirrors the folder into `<BackupFolder>\bill-files`; `deploy/local-server/restore-bill-files.ps1` copies files back and checks them against the database.

**Upgrading to 4.2:** stop the API, run `npm run migrate` (migration `202612310300_inventory_purchase_bill`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the 4.2 grants **every goods receipt fails**), set `BILL_FILES_DIR` (the local-server installer does it), then start the new build and the new frontend together. Any script or fixture that inserts `goods_receipt` rows by raw SQL must now add the bill in the same transaction (deferred check).

## Purchase demand and purchase return (Mahir 4.3)

Contract: [mahir-4.3-purchase-demand-return-contract.md](../docs/engineering/mahir-4.3-purchase-demand-return-contract.md). `/api/inventory/purchase-demands` writes demands (DM number per branch; `purchase.demand.create` / `.view`, Store Keeper has both by default), cancels them and rejects lines; a PO line takes `demand_line_ids` to order demand lines (needs `purchase.demand.view`). `/api/inventory/purchase-returns` returns goods of a receipt that has a bill (RT number per branch; `purchase.return`, Owner and Manager only, refused for any other role by the API, the permission matrix and the database). Return values come from the bill line (discount after, tax included, charges not refunded, last return takes the rounding remainder), the stock leaves as a `PURCHASE_RETURN` movement (never below zero) and the average cost is recalculated in `src/inventory/persistence/item-cost.ts`. The bill's `net_balance` = balance − returns. Every 4.3 table is insert-only.

**Upgrading to 4.3:** stop the API, run `npm run migrate` (migration `202612310370_inventory_purchase_demand_return`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the 4.3 grants demands and returns fail), then start the new build and the new frontend together. The Down migration refuses while any demand, return, DM / RT counter or override of the three new codes exists.

## Supplier ledger (Mahir 4.4)

Contract: [mahir-4.4-supplier-ledger-contract.md](../docs/engineering/mahir-4.4-supplier-ledger-contract.md). `/api/inventory/supplier-payments` writes payments to or from a supplier (SP number per branch). A payment counts in the balance when the Owner wrote or approved it (in the list, or with his password on the writer's screen through the Mahir 1.8 approver check, `src/auth/approver-check.ts`); a cheque, also one given at receiving, only when it is marked cleared. A wrong payment gets a reversal, never an edit. `/api/inventory/supplier-balances` gives balances, the statement and the opening balance (Owner only, versioned). Every figure comes from the views `supplier_payment_state` and `supplier_ledger_line` (`src/inventory/persistence/supplier-ledger.ts`); the database writes the audit row itself. Every 4.4 table is insert-only. Every POST needs an `Idempotency-Key`.

The role `ACCOUNTANT` (PKQ-162, PKQ-165) is new. `pos.report.view` no longer needs `pos.order.view`; in exchange `GET /api/pos/orders/export.csv` needs both, and `GET /api/pos/days` and `GET /api/pos/bill-settings` also answer a holder of `pos.report.view`. `X-Purchase-Bill-Summary` has no `balance_total` any more (`we_owe` with `supplier.balance.view`), and a receipt line's `landed_amount` needs `item.cost.view`.

**Upgrading to 4.4:** stop the API, take a backup, run `npm run migrate` (migration `202612310390_inventory_supplier_ledger`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the 4.4 grants the purchase bills, receipts and supplier pages fail), then start the new build and the new frontend together. After the upgrade, `pos.report.view` alone opens the day report (it no longer needs `pos.order.view`): check the roles and per-user overrides that hold it without `pos.order.view`, for example with

```sql
SELECT 'role' AS kind, rp.role AS who FROM role_permission rp WHERE rp.permission_code = 'pos.report.view'
  AND NOT EXISTS (SELECT 1 FROM role_permission o WHERE o.role = rp.role AND o.permission_code = 'pos.order.view')
UNION ALL
SELECT 'user', u.username FROM user_permission_override g JOIN app_user u ON u.id = g.user_id
WHERE g.permission_code = 'pos.report.view' AND g.effect = 'GRANT';
```

(a user listed by the second part still sees the report only if a DENY does not remove it; the Accountant role is listed on purpose). Holders of `pos.report.view`, the Accountant included, also get the "Day closed" notification. Bills paid by cheque before the upgrade show as "cheque to clear" and stay in the balance until an Owner, Manager or Accountant marks each one cleared once. The Down migration refuses once any payment, opening balance, cheque event, SP number, Accountant user or override of the new codes exists: fix forward, or restore the backup.

## Supplier payments in parts (Mahir 10.4a)

Contract: [mahir-10.4-purchase-stock-entries-contract.md](../docs/engineering/mahir-10.4-purchase-stock-entries-contract.md) section 2. A supplier payment, and the money given at receiving, has 1 to 10 `parts` that add up to it: cash from `COUNTER` or `OFFICE`, or a transfer, cheque or card with its account (a payment method of the Settings; a wallet only for a transfer). One approval for the whole payment; each cheque counts when it is cleared. A payment saved before is read as one part.

**Upgrading to 10.4a:** stop the API, take a backup, run `npm run migrate` (migration `202612310770_inventory_supplier_payment_parts`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql`, start the new API and screens together: the API before 10.4a cannot write a payment to the new database. Down is refused once a part exists; then go forward with a new migration.

## Supplier price list (Mahir 4.4 Part B)

Contract: [mahir-4.4b-price-list-contract.md](../docs/engineering/mahir-4.4b-price-list-contract.md). `/api/inventory/supplier-prices` keeps one agreed rate per supplier + pack as insert-only versions with a start date (today or later, at most 366 days ahead; a stop is a version without a rate). Which rate is in force on a day comes only from the view `supplier_price_period` (`AGREED_IN_FORCE` in `src/inventory/persistence/pg-supplier-price-repository.ts`), also for `in-force` (PO and receiving prefill) and the rate comparison; the database writes the audit row. `supplier.price.view` (Owner, Manager, Accountant) sees the list and the agreed rate; `supplier.price.manage` works only for Owner and Manager logins (as `purchase.return`). The rate comparison takes `date_from` / `date_to` (they filter only `supplier_breakdown`), adds `min_rate`, `max_rate`, `last_purchase_date`, orders the breakdown by `latest_rate` (cheapest first, then name) instead of by name, and has `export.csv`; with `supplier.price.view` each entry also has `agreed_rate` and suppliers with an agreed rate but no purchase in the dates are listed (`latest_rate` / `average_rate` null).

**Upgrading to 4.4 Part B:** stop the API, take a backup, run `npm run migrate` (migration `202612310400_inventory_supplier_price_list`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants the price list and **the rate comparison** fail), then start the new build and the new frontend together. The Down migration refuses once any agreed rate or an override of the two new codes exists: fix forward, or restore the backup.

## Repeating order (Mahir 4.4 Part C)

Contract: [mahir-4.4c-repeating-order-contract.md](../docs/engineering/mahir-4.4c-repeating-order-contract.md). `/api/inventory/repeating-orders` keeps one running order per supplier (weekdays + lines) as insert-only versions (a change or a final stop is a new version, `expected_version`, `Idempotency-Key`). There is no timer: every read of the list, a draft or `open-count` first calls `inventory_make_repeat_drafts(branch)`, which makes at most one draft per order and Asia/Karachi day, never for missed days; an undecided draft of an earlier day, or of an order stopped today, is `LAPSED`. Draft line rates, states and every estimate come from the views `repeat_order_draft_line` / `repeat_order_draft_state` (`src/inventory/persistence/pg-repeat-order-repository.ts`); the agreed rate is sent only with `supplier.price.view`, otherwise the typed rate. `po.view` reads, `po.manage` writes and skips; confirm is `POST /api/inventory/purchase-orders` with `repeat_draft_id` (same transaction; a second confirm gets 409 `REPEAT_DRAFT_DECIDED` with the PO id). No permission code was added; the database writes the audit rows.

**Upgrading to 4.4 Part C:** stop the API, take a backup, run `npm run migrate` (migration `202612310420_inventory_repeating_order`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants the repeating-order screens and a PO confirmed from a draft fail), then start the new build and the new frontend together. The Down migration refuses once any repeating order exists: fix forward, or restore the backup.

## Stock adjustment (Mahir 4.6)

Contract: [mahir-4.6-adjustment-contract.md](../docs/engineering/mahir-4.6-adjustment-contract.md). `/api/inventory/stock-adjustments` writes adjustment documents (ADJ number per branch, 1 to 100 lines at one location, each line with a reason from the branch's list and an optional note). An Owner or Manager login holding `stock.adjust` counts at once; everybody else (`stock.adjust.request`: Manager, Store Keeper at a store, Kitchen at its own kitchen and freezers) writes a waiting document that an Owner or Manager approves or rejects (`/:id/approve`, `/:id/reject` with a reason), decided once and never edited. Stock moves only at the approval, as one ledger `ADJUSTMENT` row per line; below-zero and first-stock rules are the ledger's own (ADR-0018 D-01), checked again at approval. `/reasons` is the Owner's setup (`stock.adjust.reason.manage`); lists: documents (`GET /`), lines (`/lines`, with ledger rows from before 4.6 as `document: null`), summary per reason (`/summary`) and `export.csv?view=documents|lines|reasons`. The summary's three cards and rows follow the page's filters (`status`, `location_id`, `reason_id`, `item_id`, `date_from`, `date_to`; without dates the current month, answered as `period`). "Doosri wajah" can never be closed (409 `ADJUSTMENT_REASON_OTHER_FIXED`, row flag `can_close: false`). The approval notification goes only to Owner / Manager logins holding `stock.adjust`. Rs figures need `item.cost.view`, balances `stock.view`. Quantities and Rs are computed and stored by the database only. Code: `src/inventory/{api,application,domain,persistence}/stock-adjustment*`.

The old `POST /api/inventory/stock/adjustments` keeps its body and answer (plus `adjustment_id`, `adjustment_number`): it now writes a one-line document at once with the reason "Doosri wajah" and the free text as note and ledger text. Changes of that endpoint: only an Owner or Manager login may call it (403 `ADJUSTMENT_DECIDER_NOT_MANAGER` for any other login holding `stock.adjust`), `quantity_delta` is at most 100 000 either way, and `reason` refuses the hidden characters an adjustment note refuses (tab, line break, bidi overrides). `GET /api/inventory/stock/movements` rows carry `adjustment: { id, number, reason_name, note } | null`. The notification event types are `stock.adjustment_approval_needed` / `stock.adjustment_approval_resolved`.

**Upgrading to 4.6:** stop the API, take a backup, run `npm run migrate` (migration `202612310450_inventory_stock_adjustment`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the 4.6 grants every stock adjustment fails, also through the old endpoint), then start the new build and the new frontend together. The migration seeds 13 reasons per branch that has users and gives `stock.adjust.request` to Manager, Store Keeper and Kitchen; custom roles get it only when an Owner ticks it. `ADJUSTMENT` ledger rows written before the upgrade are not changed and stay readable with their text. From the upgrade on, the database refuses any `ADJUSTMENT` ledger row that is not the posting of an approved adjustment (or a finalised stock count's): a script or tool that inserted such rows directly must go through the API. The Down migration refuses once any adjustment, ADJ number, reason an Owner added or changed, adjustment notification or grant of the new codes beyond the three seeds exists: fix forward, or restore the backup.

## Complaints and reviews (Mahir 9.1)

Contract: [mahir-9.1-complaints-reviews-contract.md](../docs/engineering/mahir-9.1-complaints-reviews-contract.md). `/api/pos/complaints` writes complaints (SH number per branch, with or without an order) and moves them by `POST /:id/steps` with the `expected_version` they were opened on (`409 COMPLAINT_CHANGED` with the current complaint when stale); every step is one row of `pos_complaint_event`, checked at COMMIT. `/api/pos/reviews` writes ratings of food, delivery and staff; one complaint at most is made from a review. Both lists have a summary and `export.csv`. Nothing here writes money: a refund or discount is made on the order. Permissions `complaint.view`, `complaint.manage`, `review.view`, `review.manage`: Manager and Cashier start with all four.

**Upgrading to 9.1:** stop the API, take a backup, run `npm run migrate` (migration `202612310600_pos_complaints_reviews`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the 9.1 grants every complaint and review call fails), then start the new build and the new frontend together. Custom roles do not get the four codes by themselves: an Owner ticks them. The Down migration refuses once a complaint or review exists, or one of the codes is in a custom role or a per-user setting: fix forward, or restore the backup.

## Halls, floor and bookings (Mahir 9.2)

Contract: [mahir-9.2-halls-bookings-contract.md](../docs/engineering/mahir-9.2-halls-bookings-contract.md). Setup (`pos.setup`): `/api/pos/halls`, hall and seats on `/api/pos/tables`, many tables at once (`/api/pos/tables/bulk`), a waiter's halls (`hall_ids`). `/api/pos/floor` works out one state per table on every read (order, seated, held, free); `/api/pos/bookings` writes bookings and moves them by `POST /:id/steps` with the `expected_version` they were opened on. A booking holds its tables until 15 minutes after its start; after that it is `LAPSED` (computed, no timer), and the next save that wants the table releases it. Two holds of one table at overlapping times are refused by the database (`pos_booking_table_no_double`, no extension needed). Every change is one row of `pos_booking_event`, checked at COMMIT. Nothing here writes an order, a bill or a customer. Permissions `booking.view`, `booking.manage`: Manager and Cashier start with both.

**Upgrading to 9.2:** stop the API, take a backup, run `npm run migrate` (migration `202612310610_pos_halls_bookings`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the 9.2 grants the Counter start, the tables setup, the floor and the bookings fail), then start the new build and the new frontend together. Existing tables keep no hall and no seats until somebody sets them. Custom roles do not get the two codes by themselves: an Owner ticks them. The Down migration refuses once a hall, a booking, a table with hall or seats, or a setting of the two codes exists: fix forward, or restore the backup.

## Closing inventory and reconciliation (Mahir 4.7)

Contract: [mahir-4.7-closing-contract.md](../docs/engineering/mahir-4.7-closing-contract.md). Extends the stock count (`/api/inventory/counts`, section "Stock count" above); nothing is duplicated. A count now has `count_type` (`DAILY` "Roz ki" / `SURPRISE` "Achanak", default `SURPRISE`) and `business_date` (default today, Asia/Karachi), both fixed at start; counts started before 4.7 have both `null`. One `DAILY` count per location per business date (409 `DAILY_COUNT_EXISTS`; a cancelled one frees the day); a `SURPRISE` count is for today, a `DAILY` count for today or, until 12:00 Karachi time, for yesterday (400 `COUNT_DATE_NOT_ALLOWED`; the service and the database both check). `use_daily_list: true` starts from the location's daily count list (scope `LIST`, `skipped` names the items left out); the list is kept at `GET|PUT /daily-list` by Owner / Manager logins holding `count.finalise`. The finaliser chooses a reason per line with a difference while the count is SUBMITTED (`PUT /:id/reasons`, or `reasons` in the finalise body); posting refuses a line without one (409 `COUNT_REASON_REQUIRED` with `line_ids`, also enforced by the database) and the database stores reason, unit cost and the difference in Rs (`round(qty x cost, 2)`) on each result, never changed. `/reasons` lists the branch's count-difference reasons (10 seeded; Owner-only setup with `count.reason.manage`; "Doosri wajah" never closes). `GET /day` and `/day/export.csv` ("Din ka hisaab", `count.finalise`, at most 31 days) read one SQL statement (`readClosingDay` in `persistence/closing-day-read.ts`, kept for 6.6); `GET /export.csv` is the count list as CSV. Kitchen logins now hold `count.view` / `count.enter` for their kitchen and its freezers (blind; posting stays with `count.finalise`). Counters never receive book quantities, differences, reasons or Rs; Rs needs `item.cost.view` as well. Purchase demand notes / reasons and purchase return reasons now refuse hidden characters (the shared `plainText` rule).

**Upgrading to 4.7:** stop the API, take a backup, run `npm run migrate` (migration `202612310620_inventory_closing_reconciliation`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql`, then start the new build and the new frontend together. From the upgrade on, a count that is still open must get a reason on every line with a difference before it can be posted. The Down migration refuses once any 4.7 history exists (a typed count, a chosen reason, a valued result, a daily list row, an Owner's reason change or a grant of `count.reason.manage`): fix forward, or restore the backup.

## Food cost and margin (Mahir 6.5)

Contract: [mahir-6.5-food-cost-contract.md](../docs/engineering/mahir-6.5-food-cost-contract.md). `GET /api/inventory/reports/food-cost` (and `/export.csv`) compares every food size's price with the cost of its recipe in force at today's average rates; `GET` / `PUT /api/inventory/food-cost/targets` holds one target % per department in the insert-only `food_cost_target` (newest row = current; Owner and Manager only, also in the database). Rates come from `readLineRates` (`src/inventory/persistence/recipe-sql.ts`) with the setting `AVERAGE` or `NEWEST`; recipe screens, production and wastage keep the default setting, the last purchase rate.

**Upgrading to 6.5:** stop the API, take a backup, run `npm run migrate` (migration `202612310630_inventory_food_cost_target`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants the food cost report and its targets fail), then start the new build and the new frontend together. The Down migration refuses once any target was entered: fix forward, or restore the backup.
**Upgrading to Mahir 8.5:** stop the API, take a backup, run `npm run migrate` (migration `202612310690_pos_delivery_time_limit`: one column on `pos_setting`, 40 for every branch; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grant every save of the POS settings fails, the Car Service switch included), then start the new build and the new frontend together. Every branch starts with a delivery limit of 40 minutes: an Owner or Manager changes it under POS setup, "Waqt ki hadein". The Down migration drops the column, and with it a changed limit.
**Upgrading to the preparation time per item:** stop the API, take a backup, run `npm run migrate` (migration `202612310710_menu_item_preparation_time`: one column on `menu_item`, two stamped columns and a trigger on `kds_ticket`, no row rewritten; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grant every save of a menu item fails), then start the new build and the new frontend together. Contract: [item-preparation-time-contract.md](../docs/engineering/item-preparation-time-contract.md). The Down migration refuses once an item or a ticket has a time.

## Low stock, demand sheet and levels per kitchen (Mahir 6.9)

Contract: [mahir-6.9-low-stock-demand-sheet-contract.md](../docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md). `item_kitchen_level` holds an optional alert, reorder and max per item and kitchen (the stores keep the one level of 4.1 on the item). `GET /api/inventory/items/:id?kitchen_levels=true` reads them, `PATCH` with `kitchen_levels` changes the kitchens it names (`item.edit` + `stock.view`). A kitchen's stock is the kitchen, its freezers and goods on their way between them: one SQL definition in `src/inventory/persistence/kitchen-levels.ts`. Reports: `GET /api/inventory/reports/low-stock` (`stock.view`) and `/purchase-demand-sheet` (`stock.view` + `po.view`, never a rate or Rs), each with `/export.csv`. When a movement takes a kitchen below its alert level, `applyKitchenLevelAlerts` (in `withTransaction`, after the live-data flush, right before COMMIT; do not move it before the flush) writes one `stock.below_alert` event naming the kitchen; an import and a level edit only set the state.

**Upgrading to 6.9:** stop the API, take a backup, run `npm run migrate` (migration `202612310680_inventory_kitchen_levels`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants **every stock movement fails**, order Ready included), then start the new build and the new frontend together. The Down migration refuses while a kitchen has a level, or once a kitchen "stock low" notification was sent: fix forward, or restore the backup.

## Customer groups and levels (Mahir 9.4)

Contract: [mahir-9.4-groups-levels-contract.md](../docs/engineering/mahir-9.4-groups-levels-contract.md). A group is a label set by hand (`/api/pos/customer-groups`, `POST /api/pos/customers/group`). A level (Gold, Silver) is worked out from the paid bills on every read and never stored; `src/pos/persistence/customer-figures-sql.ts` is the only place of its rules, `/api/pos/customer-levels` holds the limits. Neither changes a price, a bill or a credit rule. What a customer spent is only in the answers for `customer.credit.manage`. `GET /api/pos/customers.csv` needs `customer.export`, which no role starts with; it writes one log line `CUSTOMERS_EXPORTED` (person, filters, row count).

**Upgrading to 9.4:** stop the API, take a backup, run `npm run migrate` (migration `202612310660_pos_customer_groups_levels`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants the Customers page and the Counter's customer search fail), then start the new build and the new frontend together. Gold and Silver are written for every branch with users; on a fresh install `npm run user:create-owner` writes them. The Down migration refuses once a group, a changed level or a setting of `customer.export` exists: fix forward, or restore the backup.

## One customer's page (CRM-1)

Contract: [crm-1-customer-page-contract.md](../docs/engineering/crm-1-customer-page-contract.md). Read only, no migration, no new permission. `GET /api/pos/customers/:id/summary` and `/orders` (calendar days `from` / `to` in Asia/Karachi, both or neither); the lists of complaints, reviews and bookings take `customer_id` (bookings then without days). Each part needs its own present right; `spend` and `average` only with `customer.credit.manage`.

## Customer lists, allergy and preference (CRM-2)

Contract: [crm-2-customer-lists-contract.md](../docs/engineering/crm-2-customer-lists-contract.md). `GET /api/pos/customer-lists` (limits and counts), `GET /api/pos/customers?list=CODE` and its CSV, `GET` / `PATCH /api/pos/customer-list-settings` (`pos.setup`). Seven lists worked out on every read, never stored; who is on a list is only in `src/pos/persistence/customer-figures-sql.ts`. No new permission.

**Upgrading to CRM-2:** stop the API, take a backup, run `npm run migrate` (migration `202612310740_pos_customer_lists`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants a customer cannot be saved and the limits cannot be changed), then start the new build and the new frontend together. The Down migration refuses once a customer has an allergy or a preference.

## Activity and Order trail (Mahir 11.1)

Contract: [mahir-11.1-activity-contract.md](../docs/engineering/mahir-11.1-activity-contract.md). `GET /api/activity`, `/counts`, `/people`, `/export.csv` and `/order-trail`: `activity.view` (no role starts with it) and, per section, the person's own view code. Audit rows are read only through three `SECURITY DEFINER` functions; `src/activity/domain/field-map.ts` names every value that may be shown. Read only.

**Upgrading to 11.1:** stop the API with the shop closed, take a backup, run `npm run migrate` (migration `202612310790_activity_log_read`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants the two pages answer 500; nothing else changes), then start the new build and the new frontend together. The Down migration refuses while anyone holds `activity.view`.

**Follow-up calls in the Activity (PKQ-390):** run `npm run migrate` (migration `202612310930_activity_follow_up_calls`; owner approval needed for `erp_local`) before the new build starts; no new grants. Shown to who holds `crm.followup.view` and `crm.followup.manage`; the answer, note, reason and phone never leave the database through the log.

## Follow-up calls (CRM-3)

Contract: [crm-3-follow-up-calls-contract.md](../docs/engineering/crm-3-follow-up-calls-contract.md). `/api/pos/follow-up-calls` (list, `/summary`, `/history`, `/staff`, one call, make with an `Idempotency-Key`, `/answer`, `/change`, `/cancel`) and `PUT /api/pos/customers/:id/no-contact`. `crm.followup.view`: the calls given to me; `crm.followup.manage` (Owner and Manager only): all of them, making them, "do not contact". A call changes only together with an insert-only step; no message is ever sent.

**Upgrading to CRM-3:** stop the API, take a backup, run `npm run migrate` (migration `202612310760_pos_follow_up_call`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants the customer lists, a customer's page and the calls fail), then start the new build and the new frontend together. Custom roles get neither code by themselves. The Down migration refuses once a call, a mark or a personal setting of the codes exists.

## Special days (CRM-4)

Contract: [crm-4-special-days-contract.md](../docs/engineering/crm-4-special-days-contract.md). `GET /api/pos/special-days` (next 7 or 30 days, `crm.followup.manage`), `birthday` (MM-DD, without a year) and `special_days` on `POST` / `PATCH /api/pos/customers` and on one customer's answer, `special_date` on a follow-up call. The named days are written and read only with `crm.followup.manage`; no message is ever sent.

**Upgrading to CRM-4:** stop the API, take a backup, run `npm run migrate` (migration `202612310800_pos_customer_special_days`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants no customer can be saved and no call made), then start the new build and the new frontend together. The Down migration refuses once a birthday without a year, a named day or a call made for a special day exists.

## CRM reports (CRM-5)

Contract: [crm-5-reports-contract.md](../docs/engineering/crm-5-reports-contract.md). `GET /api/pos/crm-reports/{returning,returning/customers,top,calls,feedback,lists}` with `crm.followup.manage`, and the five reports as `.csv` with `customer.export` too. Reads only: no migration, no grant. The CSV of customers, complaints and reviews now gives the restaurant's time instead of UTC.

## Due orders, average rate, Activity of customer days (0850, 0860, 0870)

Contracts: [ui-counter-7-due-order-contract.md](../docs/engineering/ui-counter-7-due-order-contract.md), [fix-average-cost-and-item-list-contract.md](../docs/engineering/fix-average-cost-and-item-list-contract.md), [mahir-11.1-activity-contract.md](../docs/engineering/mahir-11.1-activity-contract.md) 5.

**Upgrading:** stop the API, take a backup, run `npm run migrate` (migrations `202612310850_pos_due_orders`, `202612310860_inventory_average_rate_source`, `202612310870_activity_hide_customer_days`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without it "Due" fails), then start the new build and the new frontend together. Forward only: the Down of 0850 refuses once a chart of accounts exists, the Down of 0860 once a wastage or production line was priced at the average rate or the default price. Rebuild the VPS live copy afterwards.

## Staff record (Mahir 11.5)

Contract: [mahir-11.5-staff-contract.md](../docs/engineering/mahir-11.5-staff-contract.md). `/api/staff*` (`src/staff`): `staff.view` and `staff.manage`, Owner and Manager only. "Kaam chhor diya" is one transaction with Identity (login off, sessions ended) and POS (rider, waiter); a rider with orders or money out answers 409 `RIDER_NOT_SETTLED`.

**Upgrading to 11.5:** stop the API with the shop closed, take a backup, run `npm run migrate` (migration `202612310900_staff_record`; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants the Staff screens answer 500; nothing else changes), then start the new build and the new frontend together. The Down migration refuses once a staff record, a changed position, a notice or another holder of a staff code exists.

## Daily variance (Mahir 6.6)

Contract: [mahir-6.6-daily-variance-contract.md](../docs/engineering/mahir-6.6-daily-variance-contract.md). `GET /api/inventory/reports/daily-variance` (one day) and `/item-variance` (one item at one place, at most 31 days), each with `/export.csv`: `count.finalise` + `item.cost.view`. From the last posted count to this one; the difference and its Rs are Din ka hisaab's (`src/inventory/persistence/count-difference-sql.ts`). Read only, no migration.

## Import and demo data (ADR-0017 D-01, D-02)

Endpoints, statuses and error codes: [docs/engineering/import-contract.md](../docs/engineering/import-contract.md). File format and columns: [import-templates/README.md](import-templates/README.md). Code: `src/data-import/`.

- `POST /api/admin/imports/preview` and `POST /api/admin/imports/commit`, JSON body `{ kind, file_name, csv, checksum?, confirmed_rows? }`, permission `data.import` (Owner only, group Administration; checked before the body is read). Body limit 6 MB on these two routes only (1 MB elsewhere); the CSV itself at most 5 MB and 20 000 rows.
- Kinds, imported one file at a time in this order: `units`, `brands`, `suppliers`, `locations`, `items`, `pack_variants`, `opening_stock`. Templates (header row only) in `import-templates/<kind>.csv`. References are names or item codes, never ids.
- CSV parser written for this (no new dependency, `src/data-import/domain/csv.ts`): RFC 4180 quoting, CRLF / LF / CR, UTF-8 BOM removed, strict errors with the line number; non-UTF-8 text, unknown / missing / repeated columns and more than 100 columns are refused for the whole file. Records are parsed one at a time, so parsing stops at row 20 001 and blank lines are counted without being kept.
- Row statuses `NEW`, `ALREADY_EXISTS` (skipped, never overwritten), `DUPLICATE_IN_FILE` (skipped), `POSSIBLE_DUPLICATE` (same name apart from case, spaces, punctuation; imported only when confirmed), `ERROR` (field + message). Values are checked with the screens' own Zod schemas; inactive references are errors (ADR-0016); opening stock once per item + location (ADR-0008).
- Preview returns a `checksum` = SHA-256 of (kind, branch, file SHA-256, the database records the kind depends on). Commit tries a database advisory lock (one import commit at a time) and answers `409 IMPORT_BUSY` ("Another import is running; try again in a moment") at once if another commit holds it — it never waits holding a connection; then it recomputes the checksum and answers `409 IMPORT_PREVIEW_STALE` on any difference, `422` while any row is `ERROR` or an unconfirmed `POSSIBLE_DUPLICATE`, then creates every new row **through the screens' services** (same rules, same audit rows, the Owner as actor) and appends one `import_batch` row — all in **one transaction**. A row the service refuses at that point rolls everything back (`422 IMPORT_ROW_FAILED` with the row). Two commits of the same file: the second gets `409 IMPORT_BUSY` (or `IMPORT_PREVIEW_STALE` if it arrives after the first finished); nothing is inserted twice.
- One transaction through the services: `runInSharedTransaction` (`src/inventory/persistence/transaction.ts`) opens a transaction and keeps it in an `AsyncLocalStorage`; every repository `withTransaction` call on the **same pool** inside it joins it instead of opening its own (a repository on another pool is refused, so nothing can commit separately). Repository reads (`findActiveByName`, `get`, lists) go through `readerFor(pool)`, which returns that transaction's client when one is open, so an import uses exactly one connection and its reads see its own uncommitted rows. Outside an import nothing changes. `buildApp`'s `importRepository` must therefore use the pool of the Inventory repositories (as `server.ts` does).
- `import_batch` (migration `202612090004_data_import_batch`, additive): id, branch, kind, file name, file SHA-256, rows total / new / skipped, actor user id and role, `created_at` stamped by the database. Append-only: UPDATE / DELETE / TRUNCATE rejected by triggers, runtime role has SELECT and INSERT (without `created_at`) only. Its Down migration drops the table only while it is empty and stops otherwise.
- Importing into `erp_local` or any database with real data still needs owner approval (AGENTS.md).

**Demo data** (`demo-data/*.csv`, template format): an invented data set for a Pakistani restaurant — 13 units (5 already seeded), 15 brands incl. "Generic / No Brand" (already seeded), 11 suppliers with invented names and placeholder phone numbers `0300-00000xx`, 8 locations (Main Store, Second Store, Upper / Lower Kitchen, 4 freezers / chillers), 65 items, 46 pack variants, 52 opening-stock rows; some names in Urdu. Nothing in it is real business data.

```text
npm run demo:load -- --owner <owner username>
```

- `DATABASE_URL` must point to a database whose name ends in **`_demo` or `_test`** (checked with `current_database()` before anything else); otherwise the script prints `Refused: …`, exits with code 2 and changes nothing — it can never touch `erp_local`.
- It also refuses (exit code 2, nothing changed) unless the database is empty or holds only demo data: every item and location of **every** branch, every supplier, every unit and every brand must have a name (case and surrounding spaces ignored) that is in `demo-data/`; units and brands may also be the ones the migrations seed (`KG` … `BOTTLE`, `Generic / No Brand`; listed in `MIGRATION_SEEDED_UNITS` / `MIGRATION_SEEDED_BRANDS` in `src/data-import/demo-load.ts`, which a unit test compares with the migrations).
- It needs an existing **active Owner** in that database (create one first with `npm run user:create-owner`). That Owner is the actor in every audit row and `import_batch` row — the honest record of who loaded the data; there is no hidden system user.
- It loads the seven files in order through the import service (preview, then commit with the preview's checksum), prints the counts per file, skips files with nothing new and stops at the first file with errors or possible duplicates. Running it again changes nothing (every row `ALREADY_EXISTS`).
- Use the migration-owner connection (as for `npm run migrate`) or the runtime login after `runtime-grants.sql`.

**Upgrading to ADR-0017 import:** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (new grants on `import_batch`; without them every commit fails with a permission error after creating nothing), start the API. The new permission needs no database change: Owner-only codes are never stored.

## API contract

**Speed (ADR-0021, performance batch 1):** paged lists (`limit` / `cursor`, `X-Next-Cursor`), display fields on purchase, PO and pack-variant answers, server filters and search, `ETag` / `304` on master-data lists and gzip / brotli compression above 1 KB. Full contract: [docs/engineering/perf-batch-1-contract.md](../docs/engineering/perf-batch-1-contract.md). Migration `202612090060_perf_list_indexes` adds six indexes only. **Batch 2:** receipts, transfers and demands add server filters / search, paging and tile headers (`X-Receipt-Summary`, `X-Transfer-Summary`, `X-Requisition-Summary`), display fields on receipt and transfer answers, and migration `202612100020_perf_batch2_indexes_demand_progress` (four list indexes and a per-line rewrite of the demand progress view). Contract: [docs/engineering/perf-batch-2-contract.md](../docs/engineering/perf-batch-2-contract.md).

- `POST /api/inventory/items`: returns 201 and the persisted item after item and audit transaction commit.
- `PATCH /api/inventory/items/:id`: returns 200 and the updated item; at least one editable field required. ID is a system-generated UUID.
- `GET /api/inventory/items` (INV-ITEM-LIST-001): 200 and a plain JSON array of items (same shape as create/edit) from the caller's branch only, ordered by `item_name`, then `item_code`. Optional query, strict (unknown parameters → 400): `search` (trimmed, at most 100 characters; case-insensitive substring match on `item_name` OR `item_code`; `%`, `_` and `\` are matched literally; blank = no filter), `active=true|false` (exact lowercase), `limit` (integer 1–500, default 200). If more items match than `limit`, the first `limit` are returned and the response carries the header `X-Result-Truncated: true`; the header is absent otherwise. A repeated parameter is rejected with 400.
- `GET /api/inventory/items/:id`: 200 and the item; 404 `ITEM_NOT_FOUND` for an unknown id or another branch's item (same response); 400 for a malformed id.

Create body (PATCH accepts a nonempty subset):

```json
{
  "item_name": "Example item",
  "primary_item_type": "RAW_MATERIAL",
  "base_uom": "kg",
  "brand": "Generic / No Brand"
}
```

Types: RAW_MATERIAL, WIP_SEMI_FINISHED, FINISHED_SELLING_PRODUCT, DIRECT_PURCHASE_SALE. Exactly one string value, never an array. Name/unit/brand must be nonblank text; units and brand are values, not new catalog-management workflows. Whitespace at edges is trimmed. Null, missing create fields and unknown properties are rejected. Code, ID, branch, timestamps and active state cannot be supplied or edited through this API.

Only OWNER or MANAGER in the trusted AuthContext may mutate or read items (there is no separate read-only role yet). branch_id derives exclusively from its authorized branchId. Update selects by both ID and branch; an absent or different-branch item returns the same 404. Responses include item_code, branch_id, active=true on creation and timestamps. 400 indicates invalid input, 401 missing/invalid context, 403 other roles; 500 reports failure without exposing SQL/credentials. No audit-read permission; create/edit responses return the stored result.

`base_uom` stays a plain name string at this API boundary (e.g. `"kg"`); the server resolves it case-insensitively/trimmed against an existing **active** UOM Master row and stores a foreign key internally. An unresolvable name returns 400 `INVALID_BASE_UOM`. This is the one S-02 behavior change to the S-01 contract: `base_uom` must now name a real UOM, not arbitrary text.

### UOM Master

- `POST /api/inventory/uoms` `{ "name": "KG", "unit_type": "WEIGHT" }` → 201. `unit_type` is one of `WEIGHT`, `VOLUME`, `COUNT`, `PACKAGING`.
- `PATCH /api/inventory/uoms/:id` — nonempty subset of `name`/`unit_type`/`active`.
- `GET /api/inventory/uoms` — list, Owner/Manager only (there is no separate read-only role yet).

Twelve UOMs are seeded by the S-02 migration with fixed UUIDs: KG, GRAM, LITER, ML, PCS, PACKET, BOX, BAG, TIN, CARTON, CRATE, BOTTLE. Name uniqueness is case-insensitive and trimmed (`Kg`, `kg `, `KG` collide), enforced by a database unique index and re-checked on the API for a clean `409 DUPLICATE_UOM_NAME` under a concurrent race. No fuzzy/near-duplicate detection.

### Brand Master

- `POST /api/inventory/brands` `{ "name": "Brand A" }` → 201.
- `PATCH /api/inventory/brands/:id` — nonempty subset of `name`/`active`. **The name is fixed once created (ADR-0016 D-01, every brand including "Generic / No Brand")**: a `name` different from the stored one (also only in letter case) answers `409 BRAND_NAME_LOCKED` and nothing is written; sending the stored name is not a change. `active` can still be changed. Correct a misspelt brand by creating the right one and deactivating the wrong one.
- `GET /api/inventory/brands` — list, Owner/Manager only.

Global, standalone catalog — not nested under Item. The S-02 migration seeds the approved non-branded sentinel `"Generic / No Brand"` (ADR-0003) so Pack Variant's `brand_id` can stay `NOT NULL`. Same case-insensitive/trimmed uniqueness as UOM.

### Pack Variant

- `POST /api/inventory/pack-variants` `{ "item_id": "...", "brand_id": "...", "pack_uom_id": "...", "conversion_factor": "16" }` → 201.
- `PATCH /api/inventory/pack-variants/:id` — nonempty subset of `conversion_factor`/`active` only; `item_id`/`brand_id`/`pack_uom_id` are immutable once created (a different combination is a different variant, not an edit).
- `GET /api/inventory/pack-variants` — list, Owner/Manager only. Every pack variant answer names its item, brand and units; optional `item_id` / `brand_id` / `active` / `search` filters and paging (ADR-0021, see the batch-1 contract).

`conversion_factor` is transported as a **decimal string** end-to-end (e.g. `"16"`, `"16.5"`), never a JSON number, so the `NUMERIC(18,6)` "never float" guarantee holds at the API boundary too. Must be `> 0`; up to 6 fractional digits. Represents "1 of this pack = conversion_factor × the item's Base UOM" — it never redefines the item's Base UOM itself.

A new pack variant needs an active item, brand and pack unit (ADR-0016 D-02): `409 ITEM_INACTIVE`, `409 BRAND_INACTIVE`, `409 UOM_INACTIVE`.

Pack Variant carries no `branch_id` of its own; branch ownership is enforced through the referenced item — for create/update via the same item lookup, and for `GET`/list via a `JOIN` to `item_master` filtered by the caller's `AuthContext.branchId`, so listing only ever returns pack variants belonging to the caller's own branch. Creating or editing a variant for an item that does not belong to the caller's authorized branch returns the same 404 as a missing item (`ITEM_NOT_FOUND` / `PACK_VARIANT_NOT_FOUND`), never leaking cross-branch existence. A bogus `brand_id`/`pack_uom_id` returns `400 INVALID_REFERENCE`. An exact duplicate (same item + brand + pack UOM + conversion factor) returns `409 DUPLICATE_PACK_VARIANT` — including under concurrent duplicate creation attempts, where the database's unique constraint is the final race-safe protection (exactly one attempt succeeds); different conversion factors for the same item/brand/pack UOM are explicitly allowed (different pack sizes).

### Supplier Master

- `POST /api/inventory/suppliers` `{ "name": "Al Barkat Traders", "contact": "0300-1234567", "type": "CASH" }` -> 201. `contact` is optional free text; `null`, `""` or only spaces mean no contact and are stored as NULL (on PATCH this clears it; omitting it leaves it unchanged). `type` is one of `CASH`, `CREDIT`.
- `PATCH /api/inventory/suppliers/:id` -- nonempty subset of `name`/`contact`/`type`/`active`. Editing `name`/`contact`/`type` requires Owner or Manager, same as every other master; changing `active` (deactivate/reactivate) requires **Owner only** -- a Manager attempting to include `active` in the same PATCH, alone or bundled with another field, gets `403 FORBIDDEN` and nothing is written, even the other fields in that request.
- `GET /api/inventory/suppliers` -- list, Owner/Manager only.

Global, standalone catalog -- not nested under a branch or another entity, same shape as Brand Master. Same case-insensitive/trimmed name uniqueness as UOM/Brand (`409 DUPLICATE_SUPPLIER_NAME`, including under a concurrent race). No fuzzy/near-duplicate detection.

### Purchase Record

- `POST /api/inventory/purchases` `{ "supplier_id": "...", "item_id": "...", "brand_id": "...", "pack_variant_id": "...", "quantity": "10", "rate": "12.5", "purchase_date": "2026-09-20" }` -> 201.
- `GET /api/inventory/purchases` -- list, branch-scoped (via the referenced item, see below), Owner/Manager only. Rows and the create answer carry supplier, item, brand and pack names; optional `supplier_id` / `item_id` / `date_from` / `date_to` / `search` filters, paging, and `summary=true` (`X-Purchase-Summary`) (ADR-0021, see the batch-1 contract).

A new purchase record needs an active supplier, item, pack variant, brand and pack unit (ADR-0016 D-02): `409 SUPPLIER_INACTIVE`, `ITEM_INACTIVE`, `PACK_VARIANT_INACTIVE`, `BRAND_INACTIVE`, `UOM_INACTIVE`.

**No PATCH/edit/void endpoint exists at all.** Once created, a purchase record is immutable in full (every field, not only identity columns) -- correcting or reversing a purchase record is an explicitly deferred, undecided business rule for a later slice, not something this API silently allows. This never touches stock/quantity-on-hand; there is no stock engine yet, and no Purchase Order/GRN/Supplier Ledger/Payments workflow in this slice -- it is purely a rate/history record.

`quantity` and `rate` are transported as **decimal strings** end-to-end (never JSON numbers), exactly like Pack Variant's `conversion_factor`, so the `NUMERIC(18,6)` "never float" guarantee holds at the API boundary too. Both must be `> 0`. `purchase_date` is a plain `YYYY-MM-DD` calendar date string; it must be a real calendar date (Postgres/JS Date parsing does not itself validate this -- "2026-02-30" is checked manually against real days-in-month/leap-year rules) and **cannot be in the future** (`400`) — "today" is the **Asia/Karachi** business date, the same rule receiving uses (ADR-0009 A-01; before ERP-REVIEW-FIX-002 this endpoint used UTC). Year `0000` is rejected (PostgreSQL has no year zero), which also applies to `receipt_date` and `order_date`; backdated/historical entries are explicitly allowed, since staff commonly enter historical records.

Purchase Record carries no `branch_id` of its own; branch ownership is enforced through the referenced `item_id`, exactly like Pack Variant -- for create via the item lookup, and for `GET`/list via a `JOIN` to `item_master` filtered by the caller's `AuthContext.branchId`. Creating a purchase record for an item that does not belong to the caller's authorized branch returns the same `404 ITEM_NOT_FOUND` as a missing item, never leaking cross-branch existence.

The referenced `pack_variant_id` must actually belong to the given `item_id` + `brand_id` combination (this is validated in application code, not only as a foreign key) -- a mismatch, or a `pack_variant_id`/`supplier_id` that does not exist at all, returns `400 INVALID_REFERENCE`.

### Rate Comparison

- `GET /api/inventory/purchases/rate-comparison?item_id=...&brand_id=...&pack_variant_id=...` -- read-only, branch-scoped via the same item-based isolation as Purchase Record, Owner/Manager only.

For the given item + brand + pack-variant combination, returns:

```json
{
  "item_id": "...", "brand_id": "...", "pack_variant_id": "...",
  "records_considered": 3,
  "current_rate": "13.000000",
  "previous_rate": "12.000000",
  "average_rate_last_3": "12.333333",
  "current_rate_per_base_uom": "0.812500",
  "percentage_change": "8.333333",
  "supplier_breakdown": [
    { "supplier_id": "...", "supplier_name": "...", "purchase_count": 2, "latest_rate": "13.000000", "average_rate": "12.500000" }
  ]
}
```

`current_rate`/`previous_rate` are the most recent and second-most-recent purchase (by `purchase_date`, then `created_at`, descending). `average_rate_last_3` averages up to the 3 most recent purchases (fewer if fewer exist). `current_rate_per_base_uom` is `current_rate / pack_variant.conversion_factor`. `percentage_change` is `(current - previous) / previous * 100`. All arithmetic is computed in PostgreSQL with `NUMERIC`, never JS floats, rounded to 6 decimal places. `supplier_breakdown` groups the **entire** purchase history for the combination by supplier (not only the last-3 window), so the owner can compare suppliers over time.

**No custom date-range filtering in this slice** -- only the last-3-purchases default view (deferred to a later slice). When fewer than 3 (or 2, or 0) purchase records exist yet, the endpoint degrades gracefully: whatever cannot be computed is `null` (`records_considered: 0` returns nulls for every stat and an empty `supplier_breakdown`, not an error). A `pack_variant_id` that exists but does not belong to the given `item_id`/`brand_id` returns the same `400 INVALID_REFERENCE` as Purchase Record create.

### Inactive masters in new records (ADR-0016 D-02)

No new record may use an inactive item, supplier, brand, pack variant, pack unit or location; the answer is 409 with `ITEM_INACTIVE`, `SUPPLIER_INACTIVE`, `BRAND_INACTIVE`, `PACK_VARIANT_INACTIVE`, `UOM_INACTIVE` or `LOCATION_INACTIVE`, and nothing is written. Covered: purchase records, pack variants, purchase orders (create and edit), goods receipts (direct and against a PO), opening stock, sending a transfer. Brand and pack unit are checked through the pack variant and locked `FOR SHARE` while the record is written. Not changed: history, receiving or cancelling a transfer already in transit, and stock adjustments.

## Data and audit

`item_master`, `uom_master`, `brand_master`, `pack_variant`, `supplier_master`, `purchase_record`, their respective `*_audit` tables, and the global `item_code_seq` are the domain objects. A trigger generates ITM-000001-style codes; padding grows beyond six digits without truncation. UNIQUE(item_code) is global; branch_id is separate. Sequence allocation is concurrent-safe and may leave gaps after rollback. There is no sequence reset/recycling tool. Identity columns (id, code/FK-identity fields, branch, creation time) are immutable; no delete/archive endpoint on any master table — deactivate via `active` instead. `purchase_record` has no `active`/deactivate concept at all: it has no edit path of any kind, so every column (not only identity columns) is immutable once inserted.

`item_master.base_uom_id` is a foreign key into `uom_master` (migrated in S-02 from a free-text `base_uom` column). The original text is preserved, unused, as `base_uom_legacy_text` for one release cycle as a migration safety net — not read or written by the application, not part of any API contract, to be dropped in a later migration once verified against real (non-test) data.

Create and edit append actor, role, branch, action, before/after snapshots and timestamp in the same transaction, for every master table. Edit locks the row before merging changed fields. Audit UPDATE/DELETE/TRUNCATE triggers reject mutation on every audit table; runtime grants exclude destructive actions and sequence reset. Database superusers/owners remain an administrative trust boundary and must never be application credentials. This is application/database immutability, not external tamper-evident archival infrastructure.

The down migration intentionally fails instead of deleting history. Correct deployed schema/data using an independently reviewed forward migration. Test schemas/data are isolated and retained; no existing business data is reset.

### base_uom migration safety and recovery

S-02 ships as **two ordered migrations**, specifically so recovery from an unrecognized legacy value is actually executable, not just documented:

- `202609180001_inventory_s02_uom_brand.sql` ("Migration A"): creates and seeds `uom_master`/`brand_master` only. Commits on its own.
- `202609180002_inventory_s02_item_base_uom_pack_variant.sql` ("Migration B"): backfills `item_master.base_uom_id` from the existing `base_uom` text by a case-insensitive/trimmed match against `uom_master`, then creates `pack_variant`. Depends on Migration A already being applied.

Splitting the files is necessary but not sufficient: node-pg-migrate's `up` command defaults to `--single-transaction` (`true`), which wraps **every pending migration in one invocation into a single outer transaction** — so without an explicit override, a batch run still rolls Migration A back along with Migration B on any failure, exactly as if there had been only one file. Both `migrate` and `migrate:check` in `package.json` therefore pass **`--no-single-transaction`** explicitly; this is the one authoritative place that setting is controlled, and every migration-applying path (normal execution, the dry-run check, and the integration test suite, which spawns this same CLI binary with the same flags rather than using the programmatic API independently — see `tests/integration/helpers/migrate-cli.ts`) goes through it.

If any legacy `base_uom` value has **no** match, Migration B halts with a clear list of the unmatched value(s) and rolls back — but only *its own* transaction. Migration A, already a separate, already-committed migration, is untouched. Recovery is a real, executable procedure using the exact same command you'd normally run:

1. Run `npm run migrate` (Migration A applies and commits; Migration B halts and lists the unmatched value(s); the command exits non-zero).
2. As the migration owner, `INSERT` the missing value into `uom_master` directly, choosing its `unit_type` deliberately — never guessed by anything automated.
3. Run `npm run migrate` again — the same command, unmodified. Migration B was never marked applied, so it retries and this time backfills successfully.

See `tests/integration/uom-brand-pack-postgres.test.ts`'s "base_uom migration safety refinement" describe block for the automated proof, driven entirely through the real CLI binary (not a bespoke runner invocation): successful backfill, Migration A surviving a Migration B halt, and the complete start-from-S-01 → run → halt → verify → classify → rerun-the-same-command → succeed → verify recovery sequence end to end against real PostgreSQL.

## Local server: one port, health check (ADR-0022)

Installation package for the restaurant's Windows server PC: `deploy/local-server/`, owner guide [docs/engineering/LOCAL-SERVER.md](../docs/engineering/LOCAL-SERVER.md). Server settings, all optional (defaults keep the development behaviour):

| Setting | Default | Meaning |
|---|---|---|
| `HOST` | `127.0.0.1` | Address to listen on; `0.0.0.0` on the server PC so the restaurant LAN can connect (the Windows Firewall rule limits it to the Private profile and the local subnet) |
| `FRONTEND_DIST` | not set | Absolute path of the built frontend (`frontend/dist`). When set, the API also serves the web app on the same port: same origin, so no CORS and the refresh cookie works as in development. `/assets/*` cached one year (hashed names), everything else `no-cache`; unknown `/api` paths stay JSON 404; paths outside the folder, dot-files and links leading outside are refused; the page carries a Content-Security-Policy (own origin only, inline scripts by SHA-256). Code: `src/http/static-frontend.ts` (Node's fs only) |
| `STOP_FILE` | not set | Absolute path; when this file appears the API runs the same ordered shutdown as on SIGTERM (Windows gives a background process no SIGTERM). The API refuses to start while it exists |

- `GET /api/health` (no login): `200 {"status":"ok"}` (database answers; notification worker and its LISTEN connection run), `200 {"status":"degraded"}` (worker or listener down), `503 {"status":"down"}` (database does not answer within 3 s). Nothing else, `Cache-Control: no-store`.
- `GET /api/health/details`: Owner only (401 / 403 `FORBIDDEN` otherwise): database latency, worker and listener state, outbox backlog (`pending`, `overdue`, `failing`, `oldest_pending_seconds`), open streams, uptime, Node version. Never settings, connection strings or error texts. Code: `src/platform/health/health-routes.ts`.
- Plain HTTP on the LAN: keep `AUTH_COOKIE_SECURE=false` (ADR-0014); set it to `true` once served over HTTPS.

## Backup and restore (ADR-0017 D-03)

Scripts in `scripts/backup/` (PowerShell for Windows, bash for Linux): `backup` writes a `pg_dump -Fc` file with a SHA-256 and removes old backups after the retention period; `restore-test` restores a backup into a separate check database, compares row counts and drops it. Step-by-step instructions, scheduling and the manual full restore: [docs/engineering/BACKUP-RESTORE.md](../docs/engineering/BACKUP-RESTORE.md). Keep the backup folder outside this repository: backups contain password hashes and business data.

## Reference docs (generated)

`docs/reference/` holds three files generated from the code and the real schema; never edit them by hand.

| File | Generated from |
|---|---|
| [DATABASE.md](../docs/reference/DATABASE.md) | the PostgreSQL catalog of a freshly migrated database: tables, columns (type, null, default), primary / foreign / unique / check constraints, indexes (unique, partial), triggers, comments, sequences, functions, applied migrations |
| [PERMISSIONS.md](../docs/reference/PERMISSIONS.md) | `src/identity/domain/permissions.ts`: code, group, label, requires, Owner-only, starting roles |
| [ERROR-CODES.md](../docs/reference/ERROR-CODES.md) | `new AppError(<status>, '<CODE>'` in `src/` (code, status, files), plus the codes routes send directly |

**Regenerate them in the same change whenever a migration, a permission or an error code is added or changed:**

```text
createdb <name>_test                      # any fresh database whose name ends in _test or _demo
DATABASE_URL=postgres://.../<name>_test npm run migrate
DATABASE_URL=postgres://.../<name>_test npm run db:reference
npm run db:reference -- --no-db           # only PERMISSIONS.md and ERROR-CODES.md, no database needed
npm run db:reference -- --check           # writes nothing; exit 1 if a file is out of date
```

`npm run db:reference` (`scripts/gen-db-reference.ts`) reads schema `public` in a read-only session and refuses (exit 2) unless the database name ends in `_test` or `_demo`, so it never reads `erp_local`. Output is sorted and has no timestamps; the only line that changes with the schema history is "Generated from migrations up to …". `tests/unit/reference-docs.test.ts` fails while PERMISSIONS.md or ERROR-CODES.md is stale; `tests/integration/db-reference-postgres.test.ts` migrates a fresh schema and fails while DATABASE.md is stale.

## Verification

```text
npm run typecheck
npm run lint
npm run migrate:check
npm run test:unit
npm run test:integration
npm run build
```

Integration tests require TEST_DATABASE_URL for an isolated test PostgreSQL database with administrative schema/role creation rights. They create unique schemas and a restricted runtime role, never truncate/drop existing business objects. No mock counts as PostgreSQL verification; missing test database fails visibly. Supply TEST_DATABASE_URL as an environment variable (test scripts do not read .env automatically). See tests/integration for precise checks and CURRENT-HANDOFF for actual results. Do not use a production connection.

### Stock Locations and Opening Stock (S-04, ADR-0008)

- `POST /api/inventory/locations` `{ "name": "Main Store", "location_type": "STORE" }` or `{ "name": "Freezer 3", "location_type": "FREEZER", "parent_id": "<store/kitchen id>" }` -> 201. Types: `STORE`, `KITCHEN` (top-level), `FREEZER` (must have an active STORE/KITCHEN parent in the same branch). Name unique per branch (case-insensitive, trimmed).
- `PATCH /api/inventory/locations/:id` `{ "name"?, "active"? }` -- type and parent are fixed; only Owner may change `active`. Deactivation is refused while the location holds stock (`409 LOCATION_HAS_STOCK`), has active freezers (`409 LOCATION_HAS_ACTIVE_CHILDREN`) or, since S-07, is the source or destination of a pending transfer (`409 LOCATION_HAS_PENDING_TRANSFERS`).
- `GET /api/inventory/locations` -- branch-scoped, includes inactive.
- `POST /api/inventory/stock/opening` `{ "item_id", "location_id", "quantity": "12.5" }` -> 201. Quantity in the item's Base UOM, decimal string, > 0. One opening per item + location (`409 OPENING_ALREADY_EXISTS`).
- `POST /api/inventory/stock/adjustments` `{ "item_id", "location_id", "quantity_delta": "-2.5", "reason": "..." }` -> 201. Corrects opening stock or a receipt without editing it; requires an earlier opening or receipt (`409 OPENING_REQUIRED`); a negative adjustment can never end below zero nor lower a balance that is already below zero (`409 NEGATIVE_BALANCE`); since ADR-0018 a positive adjustment is always allowed, also when the result is still below zero. Since S-05, opening must be the first entry for an item+location (`409 STOCK_HISTORY_EXISTS` if receipts already exist).
- Owner decision Q-046 (ADR-0019 update 3): opening stock, a positive adjustment or a stock-count gain (see Stock count) of an item that needs kitchen approval at a kitchen or a freezer under a kitchen is for Owner / Manager only, even if another role holds `stock.opening` / `stock.adjust` / `count.finalise`: `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`, nothing written. Database backstops: a `BEFORE INSERT` trigger on `stock_movement_audit` (the actor's role is known to the database only there) refuses the audit row of such a movement by another role, and a deferred `SECURITY DEFINER` check on `stock_movement` refuses at commit such a movement without an Owner / Manager audit row. On the ledger, a `RECEIPT` of an approval item at a kitchen is refused and every `RECEIPT` must belong to a goods receipt line (`RECEIPT_NOT_LINKED`, at commit). A forged `actor_role` written with the runtime credential is out of scope (the database catches application bugs, not stolen credentials). Negative adjustments, other items and other locations are unchanged.
- `GET /api/inventory/stock/balances` and `GET /api/inventory/stock/movements` -- optional `item_id` / `location_id` filters, branch-scoped. Since ADR-0021 the movements list is **paged** (100 newest by `ledger_seq` unless `limit` 1–500 is given; `X-Next-Cursor`), takes `movement_type`, `date_from`, `date_to` and `search` too, and names item, unit and location on every row (see the batch-1 contract).

The ledger (`stock_movement`) is append-only: no edit/delete route, no runtime UPDATE/DELETE grant, and database triggers reject changes even from the schema owner. Balances are always `SUM(quantity_delta)`; there is no stored balance. Quantity-only: no value or costing.

### Goods Receiving (S-05, ADR-0009)

- `POST /api/inventory/receipts` `{ "supplier_id", "location_id", "receipt_date": "2026-09-27", "supplier_bill_no"?: "INV-778", "lines": [{ "item_id", "brand_id", "pack_variant_id", "pack_quantity": "2.5", "rate": "1500" }] }` -> 201. One receipt = one supplier delivery with 1–100 lines, saved all-or-nothing. Each line creates a purchase record (rate history, `purchase_date = receipt_date`) and a RECEIPT stock movement of `round(pack_quantity × conversion_factor, 6)` in the item's Base UOM; the factor is snapshotted on the line.
- `GET /api/inventory/receipts` (summaries) and `GET /api/inventory/receipts/:id` (with lines) -- branch-scoped via the location. Since ADR-0021 the list takes `supplier_id` / `location_id` / `purchase_order_id` / `origin` / `date_from` / `date_to` / `search`, paging and `summary=true` (`X-Receipt-Summary`), and the create and detail answers carry supplier, location, PO and line item / brand / pack names (see the [batch-2 contract](../docs/engineering/perf-batch-2-contract.md)).
- `receipt_date`: today or earlier on the Asia/Karachi business date (`400 INVALID_RECEIPT_DATE` for future), and not before the item's opening stock date at that location (`409 RECEIPT_BEFORE_OPENING`). A receipt may be the first stock entry.
- Inactive supplier/location/item/pack variant -> 409; pack variant not matching item+brand or unknown supplier -> `400 INVALID_REFERENCE`; other-branch location or item -> 404 with nothing written.
- Create-only: no edit/delete route, INSERT-only grants, triggers reject changes. Correct a wrong quantity with a stock adjustment. No expiry, rejected quantities, invoices or payments in this slice.
- Since S-06: optional `purchase_order_id` on the receipt; then every line carries `purchase_order_line_id` (see below). Without it the receipt is a direct receipt exactly as before.

### Purchase Orders (S-06, ADR-0010)

- `POST /api/inventory/purchase-orders` `{ "supplier_id", "order_date": "2026-09-27", "lines": [{ "item_id", "brand_id", "pack_variant_id", "ordered_quantity": "10", "rate"?: "1500" }] }` -> 201 with a system `po_number` (`PO-000001`) and status `ISSUED` (no approval step). 1–100 lines, one pack variant at most once; `ordered_quantity` in packs; `rate` optional (estimate). `order_date` today or earlier (Asia/Karachi), backdating allowed.
- `GET /api/inventory/purchase-orders[?status=ISSUED|PARTIALLY_RECEIVED|RECEIVED|CLOSED|CANCELLED]` and `GET /api/inventory/purchase-orders/:id` (current lines with `received_quantity`, `pending_quantity`, `excess_quantity`, plus linked receipts) -- branch-scoped. Since ADR-0021 every detail answer carries `supplier_name` and line item / brand / pack names, and the list takes `supplier_id` / `date_from` / `date_to` / `search`, paging and `summary=true` (`X-Purchase-Order-Summary`) (see the batch-1 contract).
- `PATCH /api/inventory/purchase-orders/:id` -- nonempty subset of `supplier_id`/`order_date`/`lines`, only while the PO has no receipt (`409 PO_NOT_EDITABLE`). `lines` replaces the whole set as a new revision; earlier revisions are kept, never deleted.
- `POST .../:id/cancel` `{ "reason" }` (only without receipts) and `POST .../:id/close` `{ "reason" }` (only after a partial receipt) -- Owner or Manager; otherwise `409 PO_STATUS_CONFLICT`.
- Receiving against a PO: `purchase_order_id` + per-line `purchase_order_line_id` (same item/brand/pack variant; `400 PO_LINE_MISMATCH`), same supplier (`400 PO_SUPPLIER_MISMATCH`), PO open (`409 PO_NOT_OPEN`), receipt date not before the order date (`409 RECEIPT_BEFORE_ORDER`). Partial and excess receipts are allowed; the PO becomes `PARTIALLY_RECEIVED`, or `RECEIVED` automatically once every line is fully received.
- No delete route; lines and audit are immutable; a guard trigger enforces the lifecycle even for the schema owner. Every create/edit/receipt/cancel/close writes a `purchase_order_audit` row with before/after snapshots.

### Stock Transfers (S-07, ADR-0011)

- `POST /api/inventory/transfers` `{ "from_location_id", "to_location_id", "lines": [{ "item_id", "quantity": "10" }] }` -> 201 with a system `transfer_number` (`TRF-000001`) and status `SENT`. Quantities in the item's Base UOM; 1–100 lines, each item once; source ≠ destination, both active and in the caller's branch. The stock leaves the source at once (`TRANSFER_OUT`) and is *in transit* until received. Since ADR-0018 the source may go below zero: see "Negative stock on transfers" below (`409 NO_STOCK_RECORD`, `409 STOCK_WILL_GO_NEGATIVE`, `confirmNegative`); `409 INSUFFICIENT_STOCK` is no longer returned. Inactive item/location -> 409; other-branch location or item -> 404 with nothing written.
- `POST /api/inventory/transfers/:id/receive` `{ "lines": [{ "line_id", "received_quantity": "9.5", "variance_reason"?: "Bag torn" }] }` -- every line exactly once (`400 RECEIVE_LINES_MISMATCH`); `received ≥ 0`; a shortage is stored as `variance_quantity`, an extra (ADR-0018) as `excess_quantity`; either needs `variance_reason` (`400 VARIANCE_REASON_REQUIRED`, and `400 VARIANCE_REASON_NOT_ALLOWED` when received = sent). The destination gets a `TRANSFER_IN` of the full received quantity; a shortage does not return anywhere; an extra is taken out of the source (`TRANSFER_EXCESS_OUT`). `400 RECEIVED_EXCEEDS_SENT` is no longer returned.
- `POST /api/inventory/transfers/:id/cancel` `{ "reason" }` -- only while `SENT`; the full sent quantity returns to the source (`TRANSFER_RETURN`). `RECEIVED` and `CANCELLED` are final (`409 TRANSFER_STATUS_CONFLICT`).
- `GET /api/inventory/transfers[?status=SENT|RECEIVED|CANCELLED]` (`SENT` = in transit) and `GET /api/inventory/transfers/:id` (lines with sent/received/variance and movement links) -- branch-scoped via the source location. Since ADR-0021 the list takes `origin=demand|direct` / `search`, paging and `summary=true` (`X-Transfer-Summary`), and every transfer answer (send, receive, cancel, detail) carries the location names and line item names (see the [batch-2 contract](../docs/engineering/perf-batch-2-contract.md)).
- Owner or Manager for every action. No edit/delete route; lines, settlements and audit are immutable; guard and commit-time triggers enforce the lifecycle and the movement links even for the schema owner. Every send/receive/cancel writes a `stock_transfer_audit` row with before/after snapshots, and every movement its own `stock_movement_audit` row.

### Negative stock on transfers (ADR-0018)

- Only transfers may take a balance below zero: `TRANSFER_OUT` at send, and the new movement type `TRANSFER_EXCESS_OUT` (negative, at the source) when more is received than was sent. Opening stock, adjustments and every other outgoing movement keep the old rule (never below zero, never lower a negative balance); positive movements (receipt, adjustment +, transfer in, transfer return) are always allowed and bring a negative balance back up. The ledger trigger enforces this as the final guard, with the same per item + location advisory lock.
- Send needs an earlier ledger entry for the item at the source: otherwise `409 NO_STOCK_RECORD` ("Enter opening stock for this item at this location first"), with or without confirmation.
- Send and receive answer `409 STOCK_WILL_GO_NEGATIVE` when a line would leave a balance below zero and the body does not carry `"confirmNegative": true` (field name as in the ADR). Nothing is written. Body: `{ "error", "message", "lines": [{ "line_no", "item_id", "item_code", "item_name", "base_uom", "location_id", "location_name", "current_balance", "balance_after" }] }` (`line_no`: position in the request for a send, the transfer line number for a receive). A caller without `stock.view` gets the lines without `current_balance` / `balance_after` and with `"will_go_negative": true` instead (security review 2026-12-09); the audit row always keeps the balances. Resend the same body with `"confirmNegative": true` to save; the transfer's audit row then carries `after_data.negative_stock_confirmation` `{ confirmed_by, confirmed_role, lines }`. Blind count (ADR-0018 update 2): while an open stock count (`COUNTING` / `SUBMITTED`) covers a line's item at the source, a caller without `stock.view` gets this warning for that line whatever the quantity (same body, no numbers), so trying sizes cannot reveal the book quantity; confirming works as always (a confirmation is stored only for lines that really go below zero).
- Receiving more than was sent needs the permission `transfer.receive_excess` ("Receive more than was sent", group Transfers, requires `transfer.receive`; ADR-0018 addition, security review 2026-12-09): Owners always, Manager seeded, Store Keeper seeded only where it already holds `transfer.receive`, Kitchen not. Without it a receive with any line above the sent quantity answers `403 EXCESS_NOT_ALLOWED` ("Receiving more than was sent needs a Manager; enter the quantity sent and report the difference") and nothing is written; a shortage stays allowed.
- Receive more than sent: e.g. sent 4, received 6 → `TRANSFER_IN` 6 at the destination, `TRANSFER_EXCESS_OUT` −2 at the source, settlement `excess_quantity` 2 with the reason, `variance_quantity` 0. Transfer lines now also return `excess_quantity` and `excess_movement_id` (null when nothing extra arrived).
- `GET /api/stock/negative-balances` (permission `stock.negative.view`, path as named in the ADR) → 200 `[{ item_id, item_code, item_name, base_uom, location_id, location_name, quantity, negative_since, last_movement: { id, movement_type, quantity_delta, created_at } }]`, branch-scoped, oldest first. `negative_since` is the time of the movement that started the current run below zero.
- Permission `stock.negative.view` ("See items below zero", group Stock, requires `stock.view`): Owners always; Manager by default (seeded by the migration); Store Keeper only if an Owner ticks it. The permission-code format check now allows more than one dot.
- A negative balance counts as holding stock: the location cannot be deactivated (`409 LOCATION_HAS_STOCK`, as before for any non-zero balance).
- Migration `202612090010_inventory_negative_stock_transfers` (additive): movement type, ledger trigger, settlement columns `excess_quantity` / `excess_movement_id` and checks, commit-time link check for the new type, permission seed. Its Down refuses while `TRANSFER_EXCESS_OUT` rows, negative balances or per-user overrides of `stock.negative.view` exist; otherwise it restores the previous rules.

**Upgrading to ADR-0018:** stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (receive now inserts the two new settlement columns; without the new grant every receive fails with a permission error), then start the new build and the new frontend together (the old frontend does not send `confirmNegative`, so it would only show the warning as an error).

### AI layer removed (AI-REMOVE-001, ADR-0013)

The optional AI layer of ADR-0012 (`/api/ai/*`, `AI_*` settings, `ai_audit_log`) was removed on 2026-12-09 by owner decision. Migration `202612090001_remove_ai_audit_log` drops the `ai_audit_log` table and its guard function; it stops with `ai_audit_log is not empty` if the table still holds rows (see [ADR-0013](../docs/decisions/ADR-0013-remove-ai-layer.md) for the manual step). After migrating, re-run `scripts/runtime-grants.sql` (it no longer grants anything on that table). Any `AI_*` lines left in a local `.env` are ignored and can be deleted.

### Receipt retry protection (ERP-REVIEW-FIX-002)

`POST /api/inventory/receipts` accepts an **optional** `Idempotency-Key` header: 1–128 ASCII letters, digits, `_` or `-` (anything else → 400 `INVALID_IDEMPOTENCY_KEY`, before any database work).

- The key is scoped to the authenticated **branch + user**. Same key + same receipt body → the original receipt is returned (201), with no second receipt, stock movement, purchase record or audit row — also when the PO, supplier or location changed after the first commit.
- Same key + different body → 409 `IDEMPOTENCY_CONFLICT`, nothing written. "Same body" means the same validated values: key order and surrounding spaces in `supplier_bill_no` do not matter, but e.g. `"1.0"` vs `"1"` or an upper-case UUID count as different — a retrying client must re-send exactly what it sent first.
- Concurrent requests with one key are serialized (transaction-scoped advisory lock); exactly one receipt is created.
- A request that fails (validation, inactive supplier, any database error) stores no key, so the same key can be retried after the problem is fixed.
- **Limitation:** without the header (all current clients) every POST is a separate receipt, exactly as before. Protection exists only for a client that generates one key per intended delivery and re-sends that same key and body on retry. This is **not** supplier-bill de-duplication: `supplier_bill_no` stays optional free text (ADR-0009 O-08) and two receipts with the same bill number are still allowed.

Migration `202610030001_inventory_receipt_idempotency` (additive): new table `goods_receipt_request` (branch, actor, key, SHA-256 of the parsed body, unique FK to `goods_receipt`), immutable via the existing `inventory_reject_history_mutation()` triggers; the down migration refuses. Runtime role: `SELECT, INSERT` only — re-run `scripts/runtime-grants.sql` after migrating. No existing table or row is changed.

**Upgrading to 10.2:** stop the API, take a backup, run `npm run migrate` (migration `202612310720_accounts_opening_balances`: two nullable columns, five functions, no row changed; owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (without the new grants the accounts set-up, a new or changed account and the opening balances fail), then start the new build. Where the accounts are already set up, the Owner marks his bank and wallet accounts himself.
