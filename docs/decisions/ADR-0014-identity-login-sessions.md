# ADR-0014: Identity slice 1A — users, login, sessions, user management

Date: 2026-12-09
Status: **APPROVED** — owner answers 2026-12-09 (below) within the approved baseline ADR-0004 / ADR-0005. Technical design by the Master.
Scope: Phase 1A of docs/engineering/ERP-ROADMAP.md. Shared identity module (`backend/src/identity/`), frontend login. No Inventory business rule changes.

## Owner answers (Claude chat, 2026-12-09)

| Question | Answer | Effect |
|---|---|---|
| Q-004 Figma | "Seedha banao" — build screens directly from the design system; the owner approves from screenshots or the live screen | Figma is optional from now on |
| Q-015 Roles | Owner, Manager, Store Keeper are enough for the first release | Roles `OWNER`, `MANAGER`, `STORE_KEEPER` |
| Q-016 Store Keeper rights | "Akhtiyarat ham khud assign karenge" — the Owners will assign permissions themselves | Phase 1B builds an Owner-editable permission matrix instead of fixed rights. Until 1B, the existing code rules stay (Owner/Manager for Inventory; Store Keeper gets 403) |
| Q-012 Forgotten password | Yes: an Owner sets a temporary password, which must be changed at the next login. The owner wants to use `asdf1234` as that temporary password | The Owner types the temporary password in the reset dialog. It is **not** stored in code or in this public repository, because a fixed password everyone can read would let anyone log into a reset account before its user does |
| Q-010 Password length | Not asked directly; the owner's own example has 8 characters | Minimum 8 characters (setting) |

## Defaults (DEFAULT / ASSUMED, owner may revise; all are settings in `backend/.env`)

| Setting | Default | Open question |
|---|---|---|
| `AUTH_PASSWORD_MIN_LENGTH` | 8 | Q-010 |
| `AUTH_LOCKOUT_THRESHOLD` / `AUTH_LOCKOUT_MINUTES` | 5 wrong passwords → locked 15 minutes; an Owner reset unlocks at once | Q-011 |
| `AUTH_ACCESS_TOKEN_MINUTES` | 15 | — (technical) |
| `AUTH_SESSION_IDLE_MINUTES` / `AUTH_SESSION_MAX_HOURS` | 30 minutes without activity / 12 hours at most | Q-013 |
| Two-step login | not built | Q-014 (later) |
| Who manages users | Owners only | part of 1B |
| Branch | each user has one branch; switching branches is not built | ERP-ROADMAP §5 |

## Design

- **Passwords**: Node's built-in `crypto.scrypt` (memory-hard, adaptive), 16-byte random salt, stored as `scrypt$N$r$p$salt$hash`. No new dependency. Plain passwords are never stored, logged or returned.
- **Access token**: JWT, HS256, signed with `AUTH_JWT_SECRET` (required, ≥ 32 bytes, from `.env`), written with `node:crypto` (no new dependency). Claims: `sub` (user id), `sid` (session id), `iat`, `exp`. Sent as `Authorization: Bearer`. Every request also checks in the database that the session and the user are still active, so a deactivated user or a revoked session loses access immediately (ADR-0005). Role and branch are read from the database on each request, not trusted from the token.
- **Refresh token**: 32 random bytes, stored only as SHA-256, sent in an `HttpOnly; SameSite=Strict; Path=/api/auth` cookie (`Secure` when `AUTH_COOKIE_SECURE=true`; the server warns at startup when it is off). Rotated on every refresh; every rotated hash is kept. Presenting a token rotated more than `AUTH_REFRESH_GRACE_SECONDS` (default 30) ago revokes the whole session (theft detection); within the grace it is accepted once more, because several browser tabs can refresh at the same moment on plain HTTP, where the browser offers no cross-tab lock.
- **Change password**: a wrong current password counts toward lockout like a failed login; reaching the limit locks the account and revokes all its sessions. An Owner cannot use reset-password on their own account (`CANNOT_RESET_SELF`).
- **Must change password**: a user created or reset by an Owner has `must_change_password = true`; until changed, every non-auth endpoint answers `403 PASSWORD_CHANGE_REQUIRED`.
- **Security log**: a separate append-only `identity_audit` table (ADR-0005 "security logs retained separately"), protected by triggers like the inventory audit tables. Records login success / failure, lockout, logout, refresh reuse, password change / reset, user create / update / deactivate, session revoke. Never stores passwords or tokens.
- **First Owner**: created on the owner's computer with `npm run user:create-owner`, which asks for the username, name, branch and password in the terminal. No account or password is created by a migration.
- **AuthContext**: a real provider replaces "no provider" in `server.ts`. The `AuthContext` shape (`userId`, `role`, `branchId`) and every Inventory permission check stay unchanged.

## Database change

New migration `202612090002_identity_users_sessions` (additive): `app_user`, `user_session`, `identity_audit`. No existing table changes. Running it on `erp_local` needs owner approval (AGENTS.md).

## Review follow-ups not built in 1A (NOTE)

- Re-authentication before an Owner resets another Owner's password (ADR-0005 allows it for critical actions).
- `__Host-` cookie prefix and a mandatory `Secure` cookie: decided with the installation (Q-020).
- Per-IP rate limiting and `trustProxy` behind a reverse proxy.

## Not in 1A

Permission matrix and per-user overrides (1B); user names on stock movements (1C); 2FA; branch switching; per-IP rate limiting.
