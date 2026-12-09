# Identity 1A — API contract

Decision: [ADR-0014](../decisions/ADR-0014-identity-login-sessions.md). Backend and frontend both follow this file; a change to it needs the Master.

All bodies are JSON. Errors use the existing shape `{ "error": CODE, "message": "...", "issues"?: [...] }` (400 validation errors keep `VALIDATION_ERROR` + `issues`).

## Types

```ts
type Role = 'OWNER' | 'MANAGER' | 'STORE_KEEPER' | 'KITCHEN';   // KITCHEN: ADR-0019 D-02 (S1)

interface CurrentUser {
  id: string;            // uuid
  username: string;      // stored lower-case
  display_name: string;
  role: Role;
  branch_id: string;
  kitchen_location: { id: string; name: string } | null;   // ADR-0019 D-02: set exactly for KITCHEN users
  must_change_password: boolean;
}

interface LoginResult {
  access_token: string;  // JWT, send as Authorization: Bearer <token>
  expires_in: number;    // seconds until the access token expires
  user: CurrentUser;
}

interface UserSummary extends CurrentUser {
  active: boolean;
  locked_until: string | null;   // ISO time, null when not locked
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}
```

Field rules: `username` 3–50 characters, letters, digits, `.`, `_`, `-`, compared case-insensitively and stored lower-case; `display_name` 1–100 characters, trimmed; passwords at least `AUTH_PASSWORD_MIN_LENGTH` (default 8) and at most 200 characters.

## Auth endpoints (`/api/auth/*`, no access token needed except where marked)

| Method and path | Body | Success | Errors |
|---|---|---|---|
| `POST /api/auth/login` | `{ username, password }` | 200 `LoginResult`, sets refresh cookie | 401 `INVALID_CREDENTIALS` (unknown user, wrong password or inactive user — same answer), 423 `ACCOUNT_LOCKED` `{ locked_until }` |
| `POST /api/auth/refresh` | none (refresh cookie) | 200 `LoginResult`, sets a new refresh cookie | 401 `SESSION_EXPIRED` (missing, expired, revoked or reused cookie; the cookie is cleared). A cookie already rotated within the last `AUTH_REFRESH_GRACE_SECONDS` (default 30) is accepted once more (parallel tabs); an older rotated cookie revokes the whole session |
| `POST /api/auth/logout` | none (refresh cookie; access token optional) | 204, cookie cleared | never fails |
| `GET /api/auth/me` | access token | 200 `CurrentUser` | 401 `UNAUTHENTICATED` |
| `POST /api/auth/change-password` | access token; `{ current_password, new_password }` | 200 `LoginResult` (fresh tokens; every other session of this user is revoked); `must_change_password` becomes false | 400 `VALIDATION_ERROR`, 400 `PASSWORD_TOO_SHORT`, 400 `PASSWORD_UNCHANGED` (new = current), 401 `INVALID_CREDENTIALS` (wrong current password; counts toward lockout like a failed login), 423 `ACCOUNT_LOCKED` `{ locked_until }` (lockout reached: all the user's sessions are revoked, the client signs out) |

`/api/auth/me`, `/api/auth/change-password` and `/api/auth/logout` work while `must_change_password` is true. Every other API answers **403 `PASSWORD_CHANGE_REQUIRED`** until it is changed. A missing, invalid or expired access token on any protected API answers **401 `UNAUTHENTICATED`** (unchanged code).

Refresh cookie: name `itp_refresh`, `HttpOnly; SameSite=Strict; Path=/api/auth`, `Max-Age` = remaining session time, `Secure` only when `AUTH_COOKIE_SECURE=true`.

## User management (`/api/users/*`, Owner only; others get 403 `FORBIDDEN`)

| Method and path | Body | Success | Errors |
|---|---|---|---|
| `GET /api/users` | — | 200 `UserSummary[]` sorted by display_name | — |
| `POST /api/users` | `{ username, display_name, role, branch_id?, kitchen_location_id?, temporary_password }` (`branch_id` defaults to the Owner's branch; `kitchen_location_id` required for `KITCHEN`, refused for other roles, `null` = not sent) | 201 `UserSummary` (`must_change_password: true`) | 400 `VALIDATION_ERROR` / `PASSWORD_TOO_SHORT`, 409 `USERNAME_TAKEN`; Kitchen link (ADR-0019 D-02): 400 `KITCHEN_LOCATION_REQUIRED`, 400 `KITCHEN_LOCATION_NOT_ALLOWED`, 409 `KITCHEN_LOCATION_INVALID` (not a KITCHEN location of the user's branch), 409 `LOCATION_INACTIVE` |
| `PATCH /api/users/:id` | any of `{ display_name, role, active, kitchen_location_id }` | 200 `UserSummary`; `active: false` revokes all the user's sessions at once; changing the role to `KITCHEN` needs `kitchen_location_id`, changing it away clears the link | 404 `USER_NOT_FOUND`, 409 `LAST_OWNER` (would leave no active Owner), 409 `CANNOT_CHANGE_SELF` (an Owner changing their own role or active flag); the Kitchen link errors as for POST, and 409 `LOCATION_INACTIVE` when a Kitchen user is reactivated while their kitchen is inactive |
| `POST /api/users/:id/reset-password` | `{ temporary_password }` | 200 `UserSummary`: password replaced, `must_change_password: true`, lock cleared, failed count 0, all sessions revoked | 404, 400 `PASSWORD_TOO_SHORT`, 409 `CANNOT_RESET_SELF` (use change-password for your own account) |
| `POST /api/users/:id/revoke-sessions` | — | 204, all sessions of that user revoked | 404 |

Users are never deleted (history). There is no endpoint that returns a password or its hash.

## Frontend behaviour

- On start: `POST /api/auth/refresh`. Success → signed in; failure → login screen.
- Every API call sends `Authorization: Bearer <access_token>`. On 401 `UNAUTHENTICATED` the client tries one refresh and repeats the call once; if the refresh fails it shows the login screen.
- Access token kept in memory only (not localStorage). The refresh cookie is handled by the browser.
- When `must_change_password` is true, only the change-password screen is shown.
- Header: the user's name and role, with "Change password" and "Log out".
- Sidebar section "Administration" → "Users" (Owners only): list, add user, edit name / role / active, reset password (the Owner types the temporary password), sign out everywhere.
- Inventory permission UI keeps its rule: Owner and Manager can edit; Store Keeper sees no edit actions (until 1B).
- The DEV identity switch is removed.
