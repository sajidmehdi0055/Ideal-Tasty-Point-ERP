# ADR-0023: Department screen login and all-day session

Date: 2026-12-10
Status: **ACCEPTED (owner decisions, 2026-12-10)**. Points marked DEFAULT are the Master's proposal; the owner may change them.
Scope: Identity (roles, sessions) for the POS module's department screens (kitchen ticket screens). Slice POS-2 of [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md).
Narrows: [ADR-0005](ADR-0005-identity-security-baseline.md) ("Shared staff logins are not allowed") for the `STATION` role only. Adds a session class to [ADR-0014](ADR-0014-identity-login-sessions.md). Everything else in both ADRs stays in force.

## Source

The owner approved the plan on 2026-12-10: "Paln k mtabiq Kam shoro kr do agr Kuch pochna Howa to poch lena". The same day he answered two questions in a question form (the question, the picked option and that option's description, exact words):

| Question | Asked (question form) | Owner's answer |
|---|---|---|
| PKQ-03 | "Kitchen ke har department ki screen ka apna 'screen login' ho (sirf apne orders dekhe aur Tayyar dabaye; paise/manzoori ka koi kaam nahi)? Pehle faisla tha ke har bande ka apna login ho; yeh sirf in screens ke liye chhoot hogi." | "Haan, screen login (Recommended)" — option description: "Har Tayyar par screen ka naam record." |
| PKQ-04 | "Kitchen ki department screens poora din login rahen? (Abhi 30 minute bekaar rehne par logout hota hai, jo in screens ko band kar dega.)" | "Haan, sirf in screens ke liye (Recommended)" — option description: "Din band hone par ya Owner ke 'End session' se logout." |

## Context

- ADR-0005 (owner, 2026-09-17): every staff user has a separate account, and shared staff logins are not allowed.
- ADR-0014 and NQ-7 (owner, 2026-12-09): logout after 30 minutes without activity on every device, kitchen tablets included. Only approval phones have a longer session (ADR-0014, update Q-044).
- Each kitchen department (Pizza, Biryani, Cold drinks, Juice …) has its own screen (owner, 2026-12-10, plan R-21). Several cooks use one screen. A screen that logs out after 30 minutes stops showing orders in the middle of service.

## D-01 The `STATION` role (department screen login)

- A new role `STATION`. A `STATION` user is the login of **one department screen**, not of a person. ADR-0005's "Shared staff logins are not allowed" does not apply to this role. It still applies to every other role: each cashier, manager, store keeper, kitchen user and purchaser keeps his own login.
- A `STATION` user is linked to **exactly one** POS department (`app_user.pos_department_id`, required for this role and empty for every other role; the same pattern as the Kitchen link in ADR-0019 D-02). An Owner sets the link on the user form.
- DEFAULT (Master): one `STATION` user per screen. A department with two screens gets two `STATION` users.
- **Only `kds.*` codes.** The server refuses every permission code that does not start with `kds.` for this role, whatever the permission matrix or a per-user override says (ADR-0015). The matrix shows the other codes locked for this role. The Owners may still remove a `kds.*` code from the role.
- What it can do: see the tickets of its own department and mark them Ready, take a Ready back (DEFAULT, Master: plan A.4.3, marked [assumed]), and acknowledge a cancellation ("Seen"; DEFAULT, Master: requirements POS-25, PROPOSED). Another department's ticket answers `404`. It sees no money and no approvals (owner's form: "paise/manzoori ka koi kaam nahi"). DEFAULT (Master): it also sees no prices and no stock. DEFAULT (Master): its tickets show no customer phone number or address.
- What else it may call: its own login routes (login, refresh, logout, change password only at the first-login must-change step, who am I) and the live stream, which offers it only `KDS_TICKET` events of its own department. Every other route answers `403`, and the attempt is written to the security log.
- **Every action is stamped with the screen** (every Ready: CONFIRMED, option text "Har Tayyar par screen ka naam record"; every other action: DEFAULT, Master): the audit row records the `STATION` user (that is, the screen), the role `STATION` and the session. Accepted limit: the audit names the screen, not the cook who pressed Ready.
- **Password.** DEFAULT (Master / Security): a `STATION` user changes its password only at the first-login must-change step. After that only an Owner (`users.manage`) resets it; the screen itself cannot change it.
- **Stock effect without stock access.** From POS-6, Ready and taking a Ready back cause stock movements (sale deduction and its reversal, PKQ-20, done by Inventory's stock-from-sales contract). DEFAULT (Master): the screen still never sees stock; the movement is recorded with the screen as actor.
- The existing Kitchen role (ADR-0019: demands, transfers) does not change and is not a station login.

## D-02 Session class `STATION_SCREEN` (all-day session)

- A session of a `STATION` user gets the class `STATION_SCREEN` at login. The server sets it; the client cannot ask for it. Only a user with the role `STATION` can have it.
- **No 30-minute idle logout** for this class only.
- The session ends at the first of:
  1. **Day close**: when the POS business day is closed (built in POS-5), every `STATION_SCREEN` session of that branch ends in the same transaction (reason `DAY_CLOSED`). Until POS-5 is built, points 2 and 3 apply.
  2. **Owner "End session"**: from Users, with the existing per-session end action of the ADR-0014 update (`users.manage`), or "Revoke all sessions".
  3. **Hard maximum: 16 hours after login.** DEFAULT (Master): the owner did not give a number; he may change it. 16 hours is longer than the 12-hour standard maximum (`AUTH_SESSION_MAX_HOURS`, ADR-0014) and than Q-013's recommended "one working day at most for any login"; it is an exception for this session class only. It is a setting (`AUTH_STATION_MAX_HOURS`) that may be set lower, never higher; the database enforces the maximum.
  4. As for every login: the user is deactivated, the password is reset or changed, the role or the department link changes.
- Unchanged from ADR-0014: 15-minute access token, refresh-token rotation, 30-second grace, reuse detection, failed-login lockout, minimum password length, must-change-password.
- **Cashiers keep the 30-minute rule.** So do all other roles and devices, except approval phones (ADR-0014 update).

## D-03 Security notes

- Risk accepted with this decision: a department screen stays logged in all day on a shared device. Its reach is small: one department's tickets, Ready, take-back and Seen. No money, prices or approvals, and it sees no stock (though from POS-6 its Ready and take-back cause stock movements, D-01).
- Plain HTTP on the restaurant network (ADR-0022, owner acceptance still pending): the long session makes a captured token useful for longer. The same limit applies. Master's reading: customers are not given the WiFi password, so normally only staff devices join (ADR-0022, update 2026-12-10).
- DEFAULT (Master / Security): when the ERP moves to the VPS (ADR-0022 D-02), `STATION` logins must be limited to the restaurant network or to known devices, because an all-day login reachable from the internet is a larger risk. To be designed with the move.
- The screen device should be set never to sleep, and to show a clear "not connected" state (plan D.5).
- A Security / Review design check of the role guard and the session class is required before POS-2 is merged.

## Database (outline; the Architect designs it in POS-2)

- `app_user`: role `STATION` added to the role check; `pos_department_id` with a check "set if and only if the role is `STATION`".
- `user_session.session_class` gains `STATION_SCREEN`. Guards like the approval-phone guard: only a `STATION` user's session may have this class; `absolute_expires_at` never later than login + 16 hours.
- `identity_audit` events: session ended by day close; a refused non-`kds.*` request by a `STATION` user.
- Additive migration. Running it on `erp_local` or the restaurant server needs the owner's approval.

## Relation to other records

- ADR-0005: narrowed for `STATION` only (note added there).
- ADR-0014: new session class (note added there).
- ADR-0015: the matrix cannot give a `STATION` user a non-`kds.*` code.
- Plan [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md) R-24, R-25, C.0.3; requirements [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) POS-53.
