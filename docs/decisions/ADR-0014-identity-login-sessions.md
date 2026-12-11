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
| Q-012 Forgotten password | Yes: an Owner sets a temporary password, which must be changed at the next login. The owner named a fixed temporary password he wants to use (deliberately not written here) | The Owner types the temporary password in the reset dialog. It is **not** stored in code or in this public repository, because a fixed password everyone can read would let anyone log into a reset account before its user does |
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

## Update 2026-12-09 (Q-044 / NQ-8): approval-phone sessions

Status: **APPROVED (owner Q-044, 2026-12-09)**. Design: [phase-p1-notifications-design.md](../engineering/phase-p1-notifications-design.md) §4.5 (this text is its §16). Built in slice P1b (branch feat/notifications-p1b; migrations renumbered to 202612110020 / 202612110030 because L1 already applied 202612110010). Everything in this ADR above stays in force; this section adds one session class.

- **Owner's decision (2026-12-09, ~19:00, recorded in phase-p1-notifications-design.md §15.1):** Owner / Manager phones with notifications switched on ("approval phones") keep the session for up to 12 hours of inactivity and at most 7 days. The Owner can end any phone's session at once from Users. All other devices keep the 30-minute idle / 12-hour rule (Q-013 defaults, kept by NQ-7). The refresh-token rules of this ADR apply unchanged.
- **Session class.** `user_session.session_class` is `STANDARD` (default) or `APPROVAL_PHONE`, set only by the server. A session is `APPROVAL_PHONE` only while **all** of these hold:
  - the user is active, needs no password change, and has the role `OWNER` or `MANAGER`;
  - the user's effective permissions include `requisition.approve`;
  - an active push subscription bound to **this** session has the screen-lock acknowledgement.

  The class is granted by `POST /api/auth/session/approval-phone`, which needs the access token and the same session's refresh cookie, and rotates the refresh token so that the cookie gets the longer `Max-Age`.
- **Lifetimes.** `APPROVAL_PHONE`: idle 12 hours (`AUTH_APPROVAL_PHONE_IDLE_HOURS`), absolute 7 days from login (`AUTH_APPROVAL_PHONE_MAX_DAYS`). Both may be set lower, never higher; the database enforces the maximums. Access token 15 minutes, rotation on every refresh, 30-second grace, reuse detection (revokes the whole session), and rotation without grace on password change are **unchanged**.
- **Fallback.** When any condition stops holding (subscription disabled or moved to another login, acknowledgement removed, role or permission changed), the session returns to `STANDARD` in the same transaction: idle becomes at most last use + 30 minutes and absolute at most login + 12 hours, so it ends at once if the standard rule would already have ended it. Every refresh, touch and lock-screen action re-checks eligibility as a backstop.
- **Owner control.** `GET /api/users/:id/sessions` and `POST /api/users/:id/sessions/:sessionId/revoke` (`users.manage`) list a user's logins and end one device's session (`REVOKED_BY_OWNER`; its push subscription is disabled). "Revoke all sessions" stays.
- **Security log.** New `identity_audit` event types: `APPROVAL_PHONE_STARTED`, `APPROVAL_PHONE_ENDED` (with the reason), `SESSION_REVOKED` (a single session ended by an Owner). No token or hash is ever logged.
- **Database.** Migration `202612110020_identity_approval_phone_session` adds the class columns. It changes the session guard as follows:
  - `absolute_expires_at` may only go down, except when a session enters `APPROVAL_PHONE`, and then never beyond login + 7 days;
  - an `APPROVAL_PHONE` session's idle expiry may never be later than last use + 12 hours;
  - only an Owner or Manager may enter the class.

  The runtime role gets `UPDATE (session_class, class_changed_at, absolute_expires_at)` on `user_session`. The down migration refuses while any session has ever been an approval phone.
- **Accepted risk.** A web app cannot check that the phone has a screen lock, so the acknowledgement is a promise (Owner policy, NQ-5). A lost approval phone stays logged in until it has been unused for 12 hours, until 7 days after login, or until an Owner ends it from Users.
- **Errors.** `403 APPROVAL_PHONE_NOT_ELIGIBLE` (a condition above does not hold), `403 SESSION_MISMATCH` (refresh cookie and access token of different sessions), `404 SESSION_NOT_FOUND` (Owner "end session" with an unknown, foreign or ended session).

## Updated by ADR-0023 (2026-12-10): department screen sessions

The owner accepted that department screens stay logged in all day (PKQ-04: "Haan, sirf in screens ke liye (Recommended)"). A new session class `STATION_SCREEN`, for the `STATION` role only: no 30-minute idle logout; it ends at day close, when an Owner ends it from Users, or 16 hours after login. The 16 hours are longer than the 12-hour standard maximum (`AUTH_SESSION_MAX_HOURS` above) and than Q-013's recommended "one working day at most for any login": an exception for this class only, DEFAULT (Master); the owner can change it. All other roles and devices, cashiers included, keep the rules above. See [ADR-0023](ADR-0023-department-screen-login-and-session.md).

## Updated by ADR-0023 (2026-12-11): department screen sessions never expire by themselves

The owner changed the rule above (PKQ-29): "Log out khod kren khobakhod na ho"; follow-up, picked "Haan, login rahen (Recommended)" — option description: "Sirf screen khud logout kare ya Owner 'End session' kare. Password badalne ya user band karne par logout hoga." A `STATION_SCREEN` session now has **no automatic logout**: no idle limit, no maximum time (the 16 hours and `AUTH_STATION_MAX_HOURS` are removed), and no logout at day close. It ends on the screen's own logout, an Owner's "End session", a password reset or change, or deactivation (CONFIRMED); and on a role or department change, or a new login of the same `STATION` user (DEFAULT, Master / Security). Trade-off (follows from PKQ-29; not shown to the owner in that form; acceptance was pending until 2026-12-11): a stolen station login stays valid until someone ends it, limited to that department's tickets. **Accepted by the owner 2026-12-11** (question form, picked "Haan, qubool hai" — option description: "POS-2 main mein ja sakega."; ADR-0023 "Update 2026-12-11 (2)"). All other roles and devices, cashiers included, keep the rules above. See [ADR-0023](ADR-0023-department-screen-login-and-session.md), "Update 2026-12-11".

## Update 2026-12-11 (POS-3): credit approvers also get approval phones

Status: **DECIDED for the POS-3 build** (Security design review of the POS-3 contract, MINOR-4 and M-2; [pos-3-contract.md](../engineering/pos-3-contract.md) 4.1, 9.2, 17). Takes effect when POS-3 is built and merged. Everything in the 2026-12-09 update above stays in force except the permission condition below.

- **Why.** The owner decided that a credit bill over the customer's limit can be made with an Owner's or Manager's approval, asked by an Approve notification on the phone (PKQ-32, 2026-12-11: "Owner/Manager ijazat se ban sake" — "Phone par Approve wali notification jayegi."). The approver of a credit request holds `pos.credit.approve`, which is not `requisition.approve`.
- **Change.** "Approver" now means a user whose effective permissions include **any** of `APPROVER_CODES = ['requisition.approve', 'pos.credit.approve']`, defined once in `backend/src/identity/domain/` with one helper. The approval-phone condition "the user's effective permissions include `requisition.approve`" becomes "include an approver code". The same helper decides the lock-screen acknowledgement tick (`canApprove`), `approval_phone_eligible`, the re-checks at use, and the fall-back: an approval phone returns to `STANDARD` when the user no longer holds **any** approver code (removing one code keeps the phone if he still holds the other). Roles are unchanged (Owner and Manager only).
- **No lock-screen Approve for money.** The lock-screen Approve token (P1b) stays for requisitions only; no token is minted for a credit approval. On the phone, Approve opens the request in the app, read fresh with its figures, and the approver confirms there.
- **Accepted risk, widened.** A lost or stolen approval phone stays logged in as described above (12 hours idle, 7 days at most, or until an Owner ends it from Users). It can now also **approve credit** over a customer's limit — but only after **opening the app** on that phone (not from the lock screen), and every approval is recorded with the user, the device, the session and the time. The Owner's remedy is unchanged: end that phone's session from Users.
- **Owner approval of this widening (2026-12-11, question form, exact words).** Asked: "Abhi sirf woh log 'Approval phone' (7 din login, notification se Approve) bana sakte hain jinhein Store requisition approve karne ki ijazat hai. Udhaar had se zyada ki manzoori ke liye kya un Managers ko bhi Approval phone ki ijazat ho jinhein udhaar approve karne ka ikhtiyar diya gaya ho? (Phone chori ho jaye to woh udhaar bhi approve kar sakega, lekin sirf ERP khol kar, figures dekh kar.)" Options: "Haan, unhein bhi (Recommended)" (description: "Owner jis Manager se ikhtiyar hataye, us ka approval phone khud band ho jaye."); "Nahi, sirf Owner" (description: "Udhaar manzoori sirf Owner ke phone/PC se."). Picked: **"Haan, unhein bhi (Recommended)"**. The widening and its accepted risk are CONFIRMED; the approval phone ending when the code is removed is CONFIRMED by the option's description.
