# ADR-0015: Identity slice 1B — Owner-editable permission matrix

Date: 2026-12-09
Status: **APPROVED** — owner answer to Q-016 (2026-12-09): "akhtiyarat ham khod assign karenge" — the Owners assign permissions themselves. Technical design by the Master.
Scope: Phase 1B of docs/engineering/ERP-ROADMAP.md. Identity module and the permission checks of every existing Inventory action. No Inventory business rule changes other than who may do an action.

## Decision

- Every Inventory action has a permission code (catalog below). Each request is allowed only if the caller's **effective permissions** contain the code.
- **Owner**: always has every permission. The Owner row cannot be edited (three equal Super Admins, ADR-0005).
- **Manager** and **Store Keeper**: the Owners tick their permissions on a matrix screen.
- **Per-user overrides** (ADR-0005): for a non-Owner user an Owner can set a permission to *Allow* or *Block*, on top of the role. Effective = (role permissions ∪ Allow) − Block.
- **Owner-only actions** stay Owner-only and cannot be granted, because earlier owner decisions say so: deactivating / reactivating a **supplier** (S-03) and a **stock location** (ADR-0008 D-01); managing users and permissions (ADR-0014). Whether the Owners want to make the first two grantable is asked as Q-027.
- **Starting values** keep today's behaviour exactly: Manager has every grantable permission; Store Keeper has none. Nothing changes for anyone until an Owner edits the matrix.
- Changing UOM, Brand or Pack variant active status is part of "manage" for that master, as the code allows today. ADR-0008 D-01's remark that this is Owner-only was never built; the matrix now lets the Owners decide (closes the mismatch noted under Q-016).
- Every matrix or override change is written to the security log `identity_audit` (`PERMISSIONS_CHANGED`) with the before and after lists.
- A removed permission takes effect on the next request (permissions are read from the database on each request, like role and branch in ADR-0014).

## Permission catalog

| Group | Code | Allows | Grantable |
|---|---|---|---|
| Items | `item.view` | List and open items | yes |
| | `item.create` | Create items | yes |
| | `item.edit` | Edit items | yes |
| Catalog | `uom.view` / `uom.manage` | List units / create, edit, activate, deactivate units | yes |
| | `brand.view` / `brand.manage` | Same for brands | yes |
| | `pack_variant.view` / `pack_variant.manage` | Same for pack variants | yes |
| Suppliers | `supplier.view` | List suppliers | yes |
| | `supplier.manage` | Create and edit suppliers (not active status) | yes |
| | `supplier.deactivate` | Change a supplier's active status | **Owner only** |
| Purchases | `purchase.view` | List purchase records and rate comparison | yes |
| | `purchase.record` | Create a purchase record | yes |
| Purchase orders | `po.view` | List and open purchase orders | yes |
| | `po.manage` | Create, edit, cancel, close purchase orders | yes |
| Receiving | `receipt.view` | List and open goods receipts | yes |
| | `receipt.create` | Receive goods (direct or against a PO) | yes |
| Locations | `location.view` | List stock locations | yes |
| | `location.manage` | Create and edit locations (not active status) | yes |
| | `location.deactivate` | Change a location's active status | **Owner only** |
| Stock | `stock.view` | Balances and movements | yes |
| | `stock.opening` | Enter opening stock | yes |
| | `stock.adjust` | Stock adjustments | yes |
| Transfers | `transfer.view` | List and open transfers | yes |
| | `transfer.send` | Send a transfer | yes |
| | `transfer.receive` | Receive a transfer | yes |
| | `transfer.cancel` | Cancel a transfer before receipt | yes |
| Administration | `users.manage` | Users, password resets, permissions | **Owner only** |
| | `data.import` | Import master data and opening stock from CSV files (added by ADR-0017 D-01) | **Owner only** |

New Inventory actions added later must get a code in this catalog in the same change.

## Required permissions

Some permissions only work together with others (a screen needs the lists it shows). Each code lists what it **requires**; ticking it in the matrix ticks those too, and a code counts as effective only when everything it requires is effective (a per-user *Block* of `item.view` therefore also removes `item.create`).

| Code | Requires |
|---|---|
| `item.create`, `item.edit` | `item.view` |
| `uom.manage` | `uom.view` |
| `brand.manage` | `brand.view` |
| `pack_variant.view` | `item.view`, `brand.view`, `uom.view` |
| `pack_variant.manage` | `pack_variant.view` |
| `supplier.manage` | `supplier.view` |
| `purchase.view` | `supplier.view`, `item.view`, `pack_variant.view` |
| `purchase.record` | `purchase.view` |
| `po.view` | `supplier.view`, `item.view`, `pack_variant.view` |
| `po.manage` | `po.view` |
| `receipt.view` | `supplier.view`, `item.view`, `location.view`, `pack_variant.view` |
| `receipt.create` | `receipt.view`, `po.view` |
| `location.manage` | `location.view` |
| `stock.view` | `location.view`, `item.view` |
| `stock.opening`, `stock.adjust` | `stock.view` |
| `transfer.view` | `location.view`, `item.view` |
| `transfer.send`, `transfer.receive`, `transfer.cancel` | `transfer.view` |

Update 2026-12-09 (Phase 2): purchases, purchase orders and receipts show and choose brand / pack, so their view permissions also require `pack_variant.view` (which brings `brand.view` and `uom.view`).

## Database change

New migration `202612090003_identity_permissions` (additive): `role_permission` (role, permission_code; MANAGER seeded with every grantable code) and `user_permission_override` (user_id, permission_code, effect `GRANT` / `DENY`). Rows are replaced, not deleted silently: every change is audited. Running it on `erp_local` needs owner approval. The same migration widens the `actor_role` check of the 11 Inventory audit tables to accept `STORE_KEEPER`; without it, a Store Keeper given a write permission would fail when the audit row is written. It only allows a new value; no existing row changes.

## Not in 1B

Branch-specific permissions; approval workflows (who approves an adjustment, B-06 / B-09); permissions for modules not built yet.

## Update 2026-12-22: custom roles (Mahir slice 7.1)

Source: owner answers Q-1 to Q-7 (CONFIRMED 2026-12-22, [7-user-rights.md](../requirements/mahir-parity/7-user-rights.md)); contract [mahir-7.1-custom-roles-contract.md](../engineering/mahir-7.1-custom-roles-contract.md). Migration `202612310410_identity_custom_roles`. No existing user's rights change.

- Besides the built-in roles an Owner can make **custom roles**: a name, a note, a **base** (Manager, Store Keeper, Kitchen, Cashier or Accountant) and an own permission list. Never Owner, Department screen or the retired Purchaser as base.
- One role per person: `app_user.role` holds the base (the kind of login), `app_user.custom_role_id` the custom role or null. Effective = (the custom role's list, or the built-in role's list without one) ∪ Allow − Block, then the same filters as before with the base role. The two lists are never added together.
- "Which list applies" is defined once, in the database function `identity_role_codes`; every request, notifications and `inventory_sale_actor_role` use it. New code must not read `role_permission` directly to decide about a person.
- A custom role starts from a copy and is then independent: editing the base, or a permission code added by a later migration to the built-in roles, does not reach it. An Owner ticks the new code. A slice that renames, splits or removes a code, or adds a requirement to one, must say in its contract what happens to `custom_role_permission`.
- The caps are those of the built-in lists: Owner-only codes never; `purchase.return` and `supplier.price.manage` only on a Manager base; the list must hold what its codes require.
- Custom roles are never deleted. A role can be switched off only when no active user has it; an inactive user who still has it needs another role to come back.
- Any change of a person's role, also between two custom roles of the same base, clears his Allow / Block settings.
- Lock order for role and user writes: `app_user`, then `custom_role`, then `user_session`.
- **No `branch_id` (named exception under ADR-0026 D-01):** `custom_role`, `custom_role_permission` and `role_permission_change` have none. Like `role_permission` they are company-wide configuration and hold no branch data; branch-specific permissions stay out of scope.

## Update 2026-12-24: complaints and reviews (Mahir slice 9.1)

Source: PKQ-193 (CONFIRMED 2026-12-24: Cashier, Manager and Owner use complaints; staff type reviews in); contract [mahir-9.1-complaints-reviews-contract.md](../engineering/mahir-9.1-complaints-reviews-contract.md) section 4. Migration `202612310600_pos_complaints_reviews` seeds all four codes for MANAGER and CASHIER; no other role list changes and custom roles do not get them by themselves. New group "Complaints and reviews", after "Customers and credit":

| Code | Allows | Requires | Grantable |
|---|---|---|---|
| `complaint.view` | See customer complaints, with CSV | `pos.order.view`, `customer.view` | yes |
| `complaint.manage` | Write, assign, work on, close and reopen complaints | `complaint.view` | yes |
| `review.view` | See customer reviews, with CSV | `pos.order.view`, `customer.view` | yes |
| `review.manage` | Write customer reviews | `review.view` | yes |

## Update 2026-12-25: tables and bookings (Mahir slice 9.2)

Source: PKQ-236 (Cashier, Manager and Owner write bookings); contract [mahir-9.2-halls-bookings-contract.md](../engineering/mahir-9.2-halls-bookings-contract.md) section 6. Migration `202612310610_pos_halls_bookings` seeds both codes for MANAGER and CASHIER; no other role list changes and custom roles do not get them by themselves. Halls, a table's hall and seats and a waiter's halls use the present `pos.setup`. New group "Tables and bookings", after "POS orders":

| Code | Allows | Requires | Grantable |
|---|---|---|---|
| `booking.view` | See the hall now and the bookings | `pos.order.view` | yes |
| `booking.manage` | Write, change, seat and cancel bookings | `booking.view` | yes |

## Update 2026-12-25: customer list as a file (Mahir slice 9.4)

Source: contract [mahir-9.4-groups-levels-contract.md](../engineering/mahir-9.4-groups-levels-contract.md) section 5 (DEFAULT, the owner may change it). One new code in "Customers and credit", after `customer.credit.collect`. It is the first grantable code that **no** role starts with, also not the Manager (it is in `MANAGER_NOT_STARTING_CODES`): the file holds every phone number at once. Migration `202612310660_pos_customer_groups_levels` seeds nothing; an Owner ticks it. Groups, levels and figures use the present `customer.view`, `customer.credit.manage` and `pos.setup`.

| Code | Allows | Requires | Grantable |
|---|---|---|---|
| `customer.export` | Take out the customer list as a file, with every phone number | `customer.credit.manage` | yes |

## Update 2026-12-30: the activity log (Mahir slice 11.1)

Source: PKQ-274 (Owner only); contract [mahir-11.1-activity-contract.md](../engineering/mahir-11.1-activity-contract.md) section 6. One new code in "Administration", after `data.import`. No role starts with it, also not the Manager (it is in `MANAGER_NOT_STARTING_CODES`), and no migration seeds it; the Owner may tick it. It opens the screen only: every section of the log also needs the person's own view code (Orders `pos.order.view`, Shifts `pos.shift.manage`, Menu `menu.view` and one of `menu.manage`, `menu.price`, `pos.setup`, Stock `stock.view`, Purchases `purchase.view` and `supplier.payment.view`, Customers `customer.view`, Accounting `accounts.ledger.view`, Users and logins `users.manage`); inside a section, rows that the module's own screen guards with a further code are left out without that code (contract section 6, for example count differences without `count.finalise`), and the roles KITCHEN and STATION are always refused. The Down of migration `202612310790_activity_log_read` refuses while a person, a role or a custom role holds the code.

| Code | Allows | Requires | Grantable |
|---|---|---|---|
| `activity.view` | See the activity log (who did what) and the order trail | none | yes |

## Update 2026-12-30: follow-up calls (CRM-3)

Source: PKQ-366 (CONFIRMED 2026-12-30: a Cashier sees only the calls given to him; Owner and Manager see all, make them, and alone remove "do not contact"); contract [crm-3-follow-up-calls-contract.md](../engineering/crm-3-follow-up-calls-contract.md) section 2. Migration `202612310760_pos_follow_up_call` seeds both codes for MANAGER and the first for CASHIER; custom roles do not get them by themselves. In the group "Customers and credit", after `customer.export`:

| Code | Label | Requires |
|---|---|---|
| `crm.followup.view` | See and answer the follow-up calls given to me | `customer.view` |
| `crm.followup.manage` | See all follow-up calls, make, change and cancel them, and set or remove "do not contact" | `crm.followup.view` |

`crm.followup.manage` is an Owner-and-Manager code (`OWNER_MANAGER_ONLY_CODES`): no tick gives it to another role.
