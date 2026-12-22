# Phase 7 — User rights: Mahir screen list

Source: read-only look at Mahir RMS on 2026-12-22 (Users, Add user form, Roles, Add role, Who can do what, Assign role, Devices & sessions). Nothing was saved there. Features only; no staff data here. Brief: Project doc `claude/PHASE-7-USER-RIGHTS-BRIEF.md`.

Status: screen list (step 1) and design (step 2, Design artifact "User rights design (Phase 7)", https://claude.ai/artifact/6EGSBoLRhGfEiTNGWdCmkE). Owner 2026-12-22 15:10 PKT, after the design and the five questions with recommendations were shown: "ab strt kro". Taken as OK for the design. Q-1..Q-7: owner 2026-12-22 15:21 PKT, "sab theik" to all recommended options: **CONFIRMED**. No code before slice 4.4 (Accountant role) is on main.

## Screens

| Mahir screen | What it does | Ours today | Proposal |
|---|---|---|---|
| Roles list | Name, description, number of staff; edit, copy | Matrix of the fixed roles (ADR-0015) | 7.1: list with staff count, copy, edit; the matrix stays as "Compare all roles" |
| Add / edit role | Name, description, start from a template (Manager, Cashier, Waiter, Kitchen, Accountant, Store Keeper, Rider) or blank; 453 rights in 4 groups and 37 modules; none / view / all per module; filters allowed / changed; review before save | Tick boxes per role; no new roles | 7.1: custom roles, each based on one built-in role; groups with counts; review step |
| Who can do what | Pick a person: every right and the role that gives it. Search a right: who has it | Per-user permissions dialog only | 7.2: both views, read-only |
| Assign role | One user may hold several roles, rights add up | One role per user, plus personal allow / block | Keep one role plus personal allow / block (Q-2) |
| Devices & sessions | User, channel, device, platform, push, last active; log out one device or all | Per-user dialog, end one session; the API can end all | 7.3: one screen for all users, on the existing API where possible |
| Users list | Print rights, last login / logout, IP, status, date locks; filters status, limited access | Name, username, role, status, last login | No change proposed |
| Add user: limits | Allowed order types, third-party companies, departments, table categories, transfer statuses, payment types, roles; only own orders | Kitchen location, screen department | Not in 7.1–7.3 (Q-5) |
| Add user: other | PIN and RFID card approval, date locks, HR details, printers, POS defaults | Approval by password | Not Phase 7: HR and printers Phase 11; PIN / card and date locks need their own owner decision |

## Mahir rights by group

| Group | Modules | Rights |
|---|---|---|
| Front of house | 11 | 167 |
| Back office | 18 | 113 |
| Reports and screens | 4 | 124 |
| Apps | 4 | 49 |

We do not copy the 453 names. Our catalog (92 codes in 26 groups on main `95196a66`, 102 in 28 with slice 4.4, `backend/src/identity/domain/permissions.ts`) stays the single source: a code exists only where our software has the action. Rights of features not built yet (reports, accounting, apps, reservations, vouchers) come with their own phases, added to the catalog there.

## The owner's roles in Mahir today, and ours (proposal, he confirms)

| Mahir role | Rights on | Ours |
|---|---|---|
| Cashier Role | 68 | Cashier |
| Cashier Role for Delivery Orders | 10 | Custom role "Delivery Cashier", based on Cashier |
| Menu Admin | 110 | Custom role, based on Manager; its list is shown to the owner before it is made |
| Rider Role | 3 | None: riders have no login until the rider app (Phase 12) |

Most cashiers hold the first two roles together in Mahir; our Cashier already covers both.

## Proposed slices

| Slice | Scope | Notes |
|---|---|---|
| 7.1 | Custom roles: list, create, copy, edit, review, switch off | Migration; Architect; two reviewers (controls money and stock rights) |
| 7.2 | Who can do what | Reads only |
| 7.3 | Devices and logins of all users | Two reviewers if it changes who may end a session |

Why a custom role is based on a built-in one: many existing checks depend on the kind of login (a Kitchen user sees only his kitchen, a Department screen never expires, approvals work only for Owner and Manager). The base keeps these checks working; the ticks decide the rest. No existing user's access changes when 7.1 is installed.

## Owner answers (CONFIRMED 2026-12-22: the recommended option of each; PKQ numbers are added from the latest main at merge)

- Q-1 New roles: **keep the built-in roles and add custom ones (Recommended)** / replace all with custom roles.
- Q-2 Roles per person: **one role plus personal allow / block, as now (Recommended)** / several roles as in Mahir.
- Q-3 Who makes roles and changes rights: **only the Owner, as now (Recommended)** / Manager too.
- Q-4 Cashier logins: **no limit; the Owner sees all logins and can sign anyone out (Recommended)** / one device at a time.
- Q-5 Per-person limits (for example a cashier who takes only delivery orders): **later, if the trial shows the need (Recommended)** / now, as slice 7.4.
- Q-6 Custom role based on "Department screen": **no (Recommended)** / yes. (Contract Q-A.)
- Q-7 Switching a role off when only inactive people still have it: **allowed; they get another role when they come back (Recommended)** / not allowed. (Contract Q-B.)

Contract of slice 7.1: [mahir-7.1-custom-roles-contract.md](../../engineering/mahir-7.1-custom-roles-contract.md).
