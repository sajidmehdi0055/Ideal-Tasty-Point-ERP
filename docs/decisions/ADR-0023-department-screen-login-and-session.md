# ADR-0023: Department screen login and all-day session

Date: 2026-12-10
Status: **ACCEPTED (owner decisions, 2026-12-10)**; **updated 2026-12-11** (owner: no automatic logout of department screens, see "Update 2026-12-11" at the end; it replaces D-02 points 1 and 3); **risk accepted 2026-12-11** (owner, see "Update 2026-12-11 (2)"). Points marked DEFAULT are the Master's proposal; the owner may change them.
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

> Changed 2026-12-11: points 1 (day close) and 3 (16-hour maximum) no longer apply; see "Update 2026-12-11" below. The text is kept as decided on 2026-12-10.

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

> Extended 2026-12-11: see 'Security trade-off' in the update below.

- Risk accepted with this decision: a department screen stays logged in all day on a shared device. Its reach is small: one department's tickets, Ready, take-back and Seen. No money, prices or approvals, and it sees no stock (though from POS-6 its Ready and take-back cause stock movements, D-01).
- Plain HTTP on the restaurant network (ADR-0022, owner acceptance still pending): the long session makes a captured token useful for longer. The same limit applies. Master's reading: customers are not given the WiFi password, so normally only staff devices join (ADR-0022, update 2026-12-10).
- DEFAULT (Master / Security): when the ERP moves to the VPS (ADR-0022 D-02), `STATION` logins must be limited to the restaurant network or to known devices, because an all-day login reachable from the internet is a larger risk. To be designed with the move.
- The screen device should be set never to sleep, and to show a clear "not connected" state (plan D.5).
- A Security / Review design check of the role guard and the session class is required before POS-2 is merged.

## Database (outline; the Architect designs it in POS-2)

> Changed 2026-12-11: no 16-hour guard and no "session ended by day close" event; see "Update 2026-12-11" below.

- `app_user`: role `STATION` added to the role check; `pos_department_id` with a check "set if and only if the role is `STATION`".
- `user_session.session_class` gains `STATION_SCREEN`. Guards like the approval-phone guard: only a `STATION` user's session may have this class; `absolute_expires_at` never later than login + 16 hours.
- `identity_audit` events: session ended by day close; a refused non-`kds.*` request by a `STATION` user.
- Additive migration. Running it on `erp_local` or the restaurant server needs the owner's approval.

## Relation to other records

- ADR-0005: narrowed for `STATION` only (note added there).
- ADR-0014: new session class (note added there).
- ADR-0015: the matrix cannot give a `STATION` user a non-`kds.*` code.
- Plan [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md) R-24, R-25, C.0.3; requirements [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) POS-53.

## Update 2026-12-11: no automatic logout (owner, PKQ-29); ticket header (PKQ-30); Ready at the counter (PKQ-31)

### Source (question form, exact words)

| Question | Asked | Owner's answer |
|---|---|---|
| PKQ-29 | "Kitchen screens khud kisi waqt (maslan raat 4 baje) logout hon, ya sirf din band karne par?" Options: "Sirf din band par (Recommended)" — description: "Ya Owner 'End session' kare. Phir bhi 16 ghante baad khud logout."; "Mukarrar waqt par bhi" — description: "Aap waqt batayen." | He typed: "Log out khod kren khobakhod na ho" |
| PKQ-29 (follow-up) | "Aap ne kaha kitchen screens khud logout karein, khud ba khud na ho. To kya din band (Day close) karne par bhi screens login hi rahen?" | "Haan, login rahen (Recommended)" — option description: "Sirf screen khud logout kare ya Owner 'End session' kare. Password badalne ya user band karne par logout hoga." |
| PKQ-30 | "Kitchen ki screen par delivery/takeaway customer ka naam dikhe?" Options: "Nahi, sirf token/table (Recommended)" — description: "Phone aur address kabhi nahi."; "Haan, naam dikhe" — description: "Phone aur address phir bhi nahi." | He typed: "Token number aor delivery/takeaway/tlab jis trha ka order ho woh dikhy die in dikhy" |
| PKQ-31 | "Agar kitchen ne 'Tayyar' nahi dabaya aur cashier order customer ko de de, to kya ho?" | "Cashier confirm kar ke de sake (Recommended)" — option description: "Woh cheezen tab 'Tayyar' maani jayengi; record mein cashier ka naam. Stock bhi tab kam hoga." |

### D-02 as changed

- **No automatic logout for `STATION_SCREEN`:** no idle limit (as before), **no maximum time** (the 16-hour hard maximum and the setting `AUTH_STATION_MAX_HOURS` are removed), and **no logout at day close** (the `DAY_CLOSED` end reason is not built). CONFIRMED (PKQ-29).
- The session ends only on:
  1. the screen's own logout (CONFIRMED: "Sirf screen khud logout kare");
  2. an Owner's "End session" from Users (CONFIRMED), or "Revoke all sessions" (DEFAULT, existing ADR-0014 action);
  3. a password reset or change (CONFIRMED: "Password badalne … par logout hoga"; after the first login only an Owner resets a `STATION` password, D-01);
  4. deactivation of the user (CONFIRMED: "user band karne par");
  5. a change of its role or of its department link (DEFAULT, Master: the existing rule for every login, D-02 point 4);
  6. a new login of the same `STATION` user, which ends that user's other open sessions (DEFAULT, Master / Security), so that a second use of the password logs the real screen out and becomes visible.
- Unchanged: the 15-minute access token with refresh-token rotation, 30-second grace and reuse detection; failed-login lockout; must-change-password. Refresh continues for as long as the session is open.
- Database (outline, Architect in POS-2): a `STATION_SCREEN` session has no absolute expiry; the guard "never later than login + 16 hours" is dropped; the guard "only a `STATION` user's session may have this class" stays; the one-open-session rule of point 6 is enforced at login in the same transaction. `identity_audit` records each end with its reason (own logout, Owner end, password, deactivation, role / department change, replaced by a new login).
- Cashiers and every other role keep the 30-minute rule and the ADR-0014 maximum; approval phones keep their own class.

### Security trade-off (follows from the owner's answer; the risk was not shown in the PKQ-29 form — explained to him in chat 2026-12-10, acceptance pending at the time; **ACCEPTED by the owner 2026-12-11**: "Haan, qubool hai", see "Update 2026-12-11 (2)")

A stolen or copied station password or session **stays valid until someone ends it**; there is no time limit that ends it by itself. This also goes beyond Q-013's recommended 'one working day at most for any login' (still open), for this session class only. Its reach stays limited to that department's tickets (see, Ready, take-back, Seen): no money, prices or approvals, and no customer details (below); it sees no stock, though from POS-6 its Ready and take-back cause stock movements (D-01). Handling: an Owner's "End session" or a password reset ends it at once; point 6 makes a second login visible on the real screen; DEFAULT (Master / Security): Users shows every open station session with its device and last use. D-03 stays: before the VPS move, `STATION` logins must be limited to the restaurant network or known devices; with no expiry this is now required, not optional. The plain-HTTP risk of D-03 is larger for a session that never expires; the owner's acceptance of the plain-HTTP risk (ADR-0022) is still pending.

### D-01 additions

- **Ticket header (PKQ-30):** a ticket shows the token number and the order type (CONFIRMED). Master's reading: Delivery / Takeaway / Dine-in, dine-in with its table; no customer name. DEFAULT (Master, as before): no customer phone or address. No answer or live event to a `STATION` session carries a customer name, phone or address.
- **Ready at the counter (PKQ-31):** when the cashier confirms a handover before the department pressed Ready, those lines count as Ready, recorded with the cashier's name, and stock goes down then (CONFIRMED). This Ready is stamped with the cashier, not the screen; the screen shows the ticket as handed over (DEFAULT, Master). Plan R-39, R-85.

## Update 2026-12-11 (review fixes, Master): ticket header and hand-over wording

Recorded after the independent QA review of POS-2 found the documents disagreeing (pos-2-contract.md 20, MINOR-6). The decisions above are kept as written; these two readings apply:

- **Ticket header:** a dine-in ticket shows its **table and no token**; takeaway and delivery tickets show the token (DEFAULT, Master; owner's words "Token number aor delivery/takeaway/tlab jis trha ka order ho woh dikhy die in dikhy"; plan R-35, R-112; contract 7.3).
- **Ready at the counter:** "the screen shows the ticket as handed over" (D-01 additions) is read as: the department screen **removes the card** when the order is Done; the "handed over" record (Ready by the cashier, HANDOVER_READY) is in the audit and on the POS order (DEFAULT, Master; plan R-39 update, acceptance 12).

## Update 2026-12-11 (2): the owner accepted the station-login risk

### Source (question form, 2026-12-11 13:55 Asia/Karachi, exact words)

| Asked | Options shown | Owner's answer |
|---|---|---|
| "Kitchen screens khud logout nahi hoti. Agar kisi screen ka password chori ho jaye to woh login tab tak chalega jab tak koi band na kare (sirf us department ke orders dekhna aur Tayyar dabana; paise/qeemat/customer nahi). Naya login hote hi purana band ho jata hai. Yeh khatra qubool hai?" | "Haan, qubool hai" — description: "POS-2 main mein ja sakega."; "Nahi, roz raat logout ho" — description: "Mukarrar waqt par khud logout; agle din Manager login kare." | "Haan, qubool hai" — option description: "POS-2 main mein ja sakega." |

### Effect

- The "Security trade-off" above is **ACCEPTED** by the owner (2026-12-11). The `STATION_SCREEN` session stays without automatic logout (D-02 as changed on 2026-12-11); no nightly logout is built.
- This acceptance no longer blocks the POS-2 merge. The POS-2 merge still needs QA and Security / Review on its final commit (the design review of the revised contract was PASS WITH NOTES) (AGENTS.md).
- The question told him that a new login ends the old one ("Naya login hote hi purana band ho jata hai"). That is D-02 point 6, still a DEFAULT rule (Master / Security) that he has now seen in the question he accepted; it must be built as described.
- Unchanged and still DEFAULT (Master / Security): Users lists every open station session with its device and last use; D-03 (before the VPS move, `STATION` logins limited to the restaurant network or known devices).
- **Not changed:** the owner's acceptance of the plain-HTTP risk ([ADR-0022](ADR-0022-local-server-first.md)) is still **pending**; this answer does not cover it.
- Records: plan [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md) D.1 row 4a, D.5; [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md) (Answered); ADR-0014 note.
