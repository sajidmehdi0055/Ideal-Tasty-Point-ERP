# Current Handoff — IDENTITY-1B (Owner-editable permission matrix) — fast-forwarded to main f13f105, NOT pushed

Date: 2026-12-09. Branch: `feat/identity-1b` (from main 6c2afc6). Authority: roadmap Phase 1B; owner answer to Q-016 ("the Owners assign permissions themselves") — [ADR-0015](../decisions/ADR-0015-permission-matrix.md). Merge under AGENTS.md "Standing merge authority" (no governance file changed; no new dependency; additive migration not run on any real database).

## What

- Permission catalog (29 codes, 3 Owner-only) with required permissions; Owner always all; Manager starts with every grantable code (unchanged behaviour); Store Keeper starts with none.
- Backend: every Inventory service method checks its code; `/api/permissions`, `/api/users/:id/permissions`; effective = (role ∪ Allow) − Block, closed under requirements; fail closed without a permission set; retired codes removed on save; role change clears personal overrides; all changes in `identity_audit` (`PERMISSIONS_CHANGED`). Migration `202612090003_identity_permissions` (also widens Inventory audit `actor_role` checks to `STORE_KEEPER`).
- Frontend: Administration → Roles & permissions; Users → Permissions dialog; every button, page and sidebar entry by permission; home = first allowed screen; data router.
- Open owner question Q-027 (make the two Owner-only deactivations grantable?).

## Verification (cloud workspace, Node 24.23, PostgreSQL 16)

Backend unit 16 files / 665, integration 10 / 145; frontend 37 / 512; typecheck, lint, build clean (baseline 6c2afc6: 15 / 622, 9 / 137, 32 / 441). Browser run against the real backend: Owner grants Store Keeper "Balances and movements" (requirements ticked automatically, saved, persists), Store Keeper sees only Items, Locations, Ledger without action buttons; per-user Block of "List and open items" removes the Ledger too; audit rows correct.

## Independent review

QA and Security on 8367d2b: both **PASS** (QA: ~120 live checks, 46-route sweep for every grantable code, browser, 21 mutations; Security: no BLOCKER/MAJOR, 2 MINOR + 3 NOTE). Fixed: fail closed without permissions; retired codes deleted and audited; overrides cleared on role change; first-allowed home screen. Final: QA **PASS** and Security **PASS** on f13f105.

## Owner setup (not run)

Upgrading `erp_local` (owner approval needed): stop API → `npm run migrate` → re-run `scripts/runtime-grants.sql` → start API. backend/README.md "Permissions (ADR-0015)".

## Next recommended action

1. Phase 2 Inventory screens (2A–2F), several in parallel; each checks its ADR-0015 permission codes.
2. Owner: answer Q-027 when convenient; approve running the migrations on `erp_local` to start using login and permissions.

---

## Previous handoff — IDENTITY-1A (login, sessions, user management) — fast-forwarded to main 614b6fd; on the owner's computer since 2026-12-09, NOT pushed

Date: 2026-12-09. Branch: `feat/identity-1a` (from main d715bac). Tracks: DEV + PARALLEL (backend and frontend in parallel worktrees).
Authority: roadmap Phase 1A (ERP-ROADMAP.md) and owner answers 2026-12-09 recorded in [ADR-0014](../decisions/ADR-0014-identity-login-sessions.md). Merge under AGENTS.md "Standing merge authority" (no governance file changed; no new dependency; additive migration not run on any real database).

## What

- Backend `backend/src/identity/`: users, scrypt passwords, HS256 access token, rotating refresh cookie with full history, 30 s grace for parallel tabs, lockout (login and change-password), must-change-password gate, Owner-only user management, append-only security log `identity_audit`, real AuthContext provider in `server.ts`, `npm run user:create-owner`. Migration `202612090002_identity_users_sessions` (additive).
- Frontend: Login, forced and voluntary change password, user menu, Administration → Users (Owner only), 401 → refresh → retry with Web Locks, dev identity removed. Inventory permission rule unchanged (Owner / Manager; Store Keeper gets no access until 1B).
- Contract: [identity-1a-contract.md](identity-1a-contract.md).

## Verification (cloud workspace, Node 24.23, PostgreSQL 16)

| Check | Backend | Frontend |
|---|---|---|
| typecheck / lint / build | PASS | PASS |
| tests | unit 15 files / 622; integration 9 / 137 | 32 files / 441 |

Baseline d715bac: backend unit 12 / 502, integration 8 / 120; frontend 28 / 353. End-to-end on a throwaway database with the real backend and the Vite frontend in Chromium: first Owner created through the real CLI (password not echoed), wrong-password message, login, reload keeps the session, add user, logout, Store Keeper forced password change, Store Keeper no-access screens, three tabs opened at once stay signed in.

## Independent review

- QA (own clone, live server, Playwright, mutations) on f942906: FAIL, 2 MAJOR (refresh theft detection covered one rotation only; parallel tabs over plain HTTP logged users out). Security on f942906: FAIL, 1 MAJOR (wrong current password on change-password not counted toward lockout) + 6 MINOR.
- All fixed (full refresh history, 30 s grace, change-password lockout, NUL usernames, audit grant without `occurred_at`, actor role/branch in the log, no stored invalid usernames, `CANNOT_RESET_SELF`, secret checked in bytes, Secure-cookie warning). Security found two more MINOR edges in the grace window around password changes; both fixed.
- Final: QA **PASS** on 614b6fd (all checks + live probes); Security **PASS** on 614b6fd. Deferred NOTEs in ADR-0014: Owner re-authentication before resetting another Owner, `__Host-` cookie prefix and mandatory Secure (with Q-020), per-IP rate limiting / `trustProxy`, retention of the refresh history.

## Owner setup (not run)

`erp_local` was not touched. To use login there (owner approval needed for the migration): stop the API → `npm run migrate` → re-run `scripts/runtime-grants.sql` → add `AUTH_JWT_SECRET` to `backend/.env` → `npm run user:create-owner` → start the API. Details: backend/README.md "Login and users (ADR-0014)".

## Next recommended action

1. Bring main 614b6fd onto the owner's computer (fast-forward from the bundle) when it is online.
2. Phase 1B: Owner-editable permission matrix (ADR-0014, Q-016 answer).
3. Phase 2 screens can start in parallel (Q-004 answered: no Figma).

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
