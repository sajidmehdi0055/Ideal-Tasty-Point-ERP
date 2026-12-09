# Identity 1B — permission matrix API contract

Decision: [ADR-0015](../decisions/ADR-0015-permission-matrix.md). Builds on [identity-1a-contract.md](identity-1a-contract.md); error shape unchanged. Backend and frontend both follow this file; changes need the Master.

## Types

```ts
type PermissionCode = string;          // one of the catalog codes in ADR-0015
type EditableRole = 'MANAGER' | 'STORE_KEEPER' | 'KITCHEN';   // KITCHEN: ADR-0019 D-02 (S1)

interface PermissionInfo {
  code: PermissionCode;
  group: string;                       // 'Items', 'Catalog', 'Suppliers', ... (ADR-0015 order)
  label: string;                       // English, e.g. 'Create items'
  owner_only: boolean;                 // true → never grantable
  requires: PermissionCode[];          // ADR-0015 "Required permissions"
}

interface PermissionMatrix {
  catalog: PermissionInfo[];           // in ADR-0015 order
  roles: { OWNER: PermissionCode[]; MANAGER: PermissionCode[]; STORE_KEEPER: PermissionCode[]; KITCHEN: PermissionCode[] };
}

interface UserPermissions {
  user_id: string;
  role: 'OWNER' | 'MANAGER' | 'STORE_KEEPER' | 'KITCHEN';
  role_permissions: PermissionCode[];
  overrides: { code: PermissionCode; effect: 'GRANT' | 'DENY' }[];
  effective: PermissionCode[];
}
```

`CurrentUser` (1A) gains `permissions: PermissionCode[]` — the caller's effective permissions — in `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/change-password` and `GET /api/auth/me`. For an Owner it is the full catalog.

## Endpoints (Owner only; others 403 `FORBIDDEN`)

| Method and path | Body | Success | Errors |
|---|---|---|---|
| `GET /api/permissions` | — | 200 `PermissionMatrix` | — |
| `PUT /api/permissions/roles/:role` | `{ permissions: PermissionCode[] }` (the complete new list for that role) | 200 `PermissionMatrix` | 400 `VALIDATION_ERROR`, 400 `UNKNOWN_PERMISSION` `{ codes }`, 400 `OWNER_ONLY_PERMISSION` `{ codes }`, 400 `PERMISSION_REQUIRES` `{ missing: { code, requires }[] }` (the list must include everything its codes require), 409 `ROLE_NOT_EDITABLE` (`:role` = OWNER or unknown) |
| `GET /api/users/:id/permissions` | — | 200 `UserPermissions` | 404 `USER_NOT_FOUND` |
| `PUT /api/users/:id/permissions` | `{ overrides: { code, effect }[] }` (the complete new list; empty clears all) | 200 `UserPermissions` | 400 `VALIDATION_ERROR` (duplicate code), 400 `UNKNOWN_PERMISSION`, 400 `OWNER_ONLY_PERMISSION` (GRANT of an owner-only code; DENY of it is also refused), 404, 409 `OWNER_PERMISSIONS_FIXED` (target is an Owner) |

A PUT that changes nothing answers 200 and writes no audit row. Every change writes one `PERMISSIONS_CHANGED` row (details: `scope` 'ROLE' or 'USER', role or target user, `added`, `removed`).

## Enforcement

- Every Inventory route checks one code (ADR-0015 catalog; e.g. `GET /api/inventory/items` → `item.view`, `POST` → `item.create`, `PATCH /items/:id` → `item.edit`; `PATCH /suppliers/:id` with `active` also needs `supplier.deactivate`, likewise locations with `location.deactivate`). Missing → 403 `FORBIDDEN` (unchanged code and shape).
- `/api/users*` and `/api/permissions*` need `users.manage` (Owner only).
- Kitchen (ADR-0019 D-02, S1): starting permissions `item.view`, `location.view`, `transfer.view`, `transfer.receive` (seeded), plus `requisition.view`, `requisition.create` from S2. A Kitchen user is limited to their kitchen set (their kitchen and the freezers under it) in demands (own kitchen only), transfers (list / open: source or destination in the set; receive / cancel: destination in the set; send: from the set) and stock views; anything outside answers 404. Other screens granted to a Kitchen user show the whole branch.
- Kitchen demands (ADR-0019 D-03, S2), group "Kitchen demands": `requisition.view` (requires `location.view`, `item.view`), `requisition.create`, `requisition.approve`, `requisition.cancel` (each requires `requisition.view`), `requisition.fulfil` (requires `requisition.view`, `transfer.send`). Seeded: Manager all five; Kitchen view + create; Store Keeper (OQ-5) `item.view`, `location.view`, `transfer.view`, `transfer.send`, `requisition.view`, `requisition.fulfil` (S3 adds `count.view`, `count.enter`). A seed row is written only when the codes it requires are present for that role, so seeded roles stay closed under `requires`. Cancel of a demand: the creator with `requisition.create`, or anyone with `requisition.cancel`.
- Roles & permissions screen (S2, S1 QA): ticking `transfer.receive` for the Manager or Store Keeper also pre-ticks `transfer.receive_excess` (not for Kitchen; the Owner can untick it before saving); the `transfer.receive_excess` row says it is not meant for Kitchen users (still an Owner choice).
- `transfer.receive_excess` ("Receive more than was sent", requires `transfer.receive`; ADR-0018 addition): a receive with any line above the sent quantity without it answers 403 `EXCESS_NOT_ALLOWED`. `409 STOCK_WILL_GO_NEGATIVE` lines carry `current_balance` / `balance_after` only for a caller with `stock.view`; otherwise `will_go_negative: true`.
- Request-time: effective permissions are read with the session check; a change applies to the next request.
- Effective permissions = (role ∪ GRANT) − DENY, then repeatedly drop any code whose `requires` are not all effective. Overrides themselves are not rejected for missing requirements; the closure rule handles them, and `UserPermissions.effective` shows the result.

## Frontend behaviour

- Use `CurrentUser.permissions` for every show / hide decision (no role checks for Inventory any more).
- Sidebar items appear only when the user has that screen's view permission; Administration only for Owners.
- Screens hide create / edit / action buttons the user lacks; a page opened without its view permission shows the existing no-access state.
- New screen Administration → **Roles & permissions** (`/admin/permissions`): permissions grouped as in the catalog; columns Owner (all ticked, locked), Manager, Store Keeper, Kitchen (tick boxes); owner-only rows locked with "Owner only"; ticking a permission also ticks what it requires, and unticking a permission also unticks the permissions that require it (say so in a short note); one Save that sends a PUT for each changed role; unsaved-changes guard; toast on success.
- Users screen: a **Permissions** action for non-Owner users opens a dialog listing every grantable permission with its role default (✓ / –) and a choice *Role default* / *Allow* / *Block*; shows the resulting effective value; Save sends the PUT.
- After an Owner saves, the Owner's own view does not change (Owner has everything); other users see the change after their next request or page reload.
