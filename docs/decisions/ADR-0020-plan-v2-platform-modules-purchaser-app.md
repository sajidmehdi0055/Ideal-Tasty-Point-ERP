# ADR-0020: Plan v2 — hosting with offline work, fast notifications, module order, Purchaser app

Date: 2026-12-09
Status: **APPROVED (owner decisions)**. The local server + hosted design (D-02) was confirmed by the owner (Q-040, update below). In D-03, live and push notifications with approval buttons follow the owner's words; escalation, the WhatsApp / SMS fallback and the first-event list are the Master's **proposals**, to be confirmed with the notifications design (Phase P1).
Source: owner messages in the Claude chat, 2026-12-09, Asia/Karachi 15:04–15:25:
- "hamne isko hosting leke us par rakhna hai, to ye offline bhi chalega, online bhi chalega" and fast notifications: "kisi cheez ki approval leni hai to fauran wo authorize person ke paas uska notification jayega … fastest tareeqe se".
- Restaurant flow overview: "ye theek ho gaya" (the end-to-end flow — store → Upper Kitchen preparation → Lower Kitchen live cooking → orders by waiter / counter / online → rider → closing — matches the restaurant).
- Module order: "5 number pe tumhari raye theek hai" — POS + Waiter app + Kitchen screen first.
- Purchaser app (below), with three answers in the question form.

## D-01 One backend, one database, many apps

All apps (ERP web, Waiter, Kitchen screen, POS counter, Purchaser, Rider, Customer app, Website, Recovery) talk only to the one backend API; none connects to the database directly. Code stays in one repository (`backend/`, `apps/*`, `shared/`). Staff apps use the existing login and permissions (new roles per app, like Kitchen); customer-facing apps get a separate login (e.g. mobile OTP) and a separate, narrow API.

## D-02 Hosting, and the restaurant keeps working without internet

- The ERP runs on a **hosted (cloud) server**: Customer app, Website, Rider app and the Owner's phone reach it from anywhere; off-site backup from there.
- Work inside the restaurant must continue when the internet is down. Master's proposal (to confirm, Q-040): a **local server in the restaurant** with its own copy; in-restaurant apps (Waiter, POS, Kitchen screen, Store) use it over WiFi; it syncs with the cloud both ways; every record has one "home" (restaurant operations and stock: local server; online orders: cloud); online ordering pauses automatically while the restaurant is offline.

## D-03 Notifications, fastest possible

- In-app live notifications (under a second) while an app is open, with action buttons (Approve / Reject) for approvals.
- Phone push notifications when the app is closed.
- PROPOSED: optional WhatsApp / SMS fallback for critical events (cost).
- PROPOSED: escalation — if the authorised person does not act within a set time, the next authorised person is notified.
- Inside the restaurant, notifications keep working over WiFi through the local server when the internet is down.
- PROPOSED first events: demand approval, minus stock, excess receipt, new order, order ready, rider assigned.

## D-04 Module order

After Inventory (kitchen demand, stock count, then the platform pieces needed for the store pilot): **POS + Waiter app + Kitchen screen** first, then the **Purchaser app**, then Delivery + Rider (with the `restaurant-cash-control` decision, Q-024), Customer app + Website, Recovery app, Accounts, HR, CRM. The owner may reorder later.

## D-05 Purchaser app

A phone app for the purchaser (new role **Purchaser**), built **after POS / Waiter** (owner's choice):
- Shows only the **purchase orders sent to him** (assigned purchaser on the PO) and their lines ("demand"). He buys against them easily.
- **No stock** is ever shown. *(Changed 2026-12-10: he sees the stock of the items on his POs — see the update at the end.)*
- **Prices**: the **last two purchase prices** of each item are shown; showing prices at all is a **permission** the Owner gives (without it, only the PO lines).
- When he buys, he records on the PO line: **actual rate, quantity, shop / supplier, and a photo of the bill**. The goods are then received at the store by the Store Keeper as today, who counts and matches against what the purchaser recorded (differences visible).
- **Cash**: the purchaser gets an **advance** recorded in the app; each purchase is taken from it; at day end the balance is returned or the shortfall settled — a running purchaser cash account.

## Still open (asked later, recorded in OWNER-QUESTIONS.md)

- Q-040 Offline approach: local server + cloud sync (recommended) or cloud only.
- Q-041 Phone apps as installable web apps first (recommended) or store apps.
- Q-042 Notifications before the store pilot (recommended: right after kitchen demand).
- Q-043 What the Recovery app does (credit customers or rider cash).
- Q-020 is partly answered: hosted server; the local-server part is Q-040.

## Update 2026-12-09 (Asia/Karachi ~15:40): owner answers Q-040 to Q-043

| Q | Decision |
|---|---|
| Q-040 | **Local server in the restaurant + hosted server, with two-way sync** (D-02 proposal approved). |
| Q-041 | Phone apps start as **installable web apps**; a store app for customers later if needed. |
| Q-042 | **Notifications right after kitchen demand**, before the store pilot (Phase P1 next after ADR-0019 S2). |
| Q-043 | The **Recovery app collects money from credit (udhaar) customers**. Rider cash is collected by the **POS / counter person**, not by the Recovery app ("Rider say cash POS wala wasool kray ga") — part of the POS + Delivery modules. |

## Update 2026-12-10: the Purchaser sees stock and prices; a purchase is complete at the store receipt

Source: the owner's answer in the question form, 2026-12-10, to the question "POS aur Purchaser app Store ka data sirf parhen, aur stock sirf Store Keeper ki receiving (aur transfer/ginti) se badle — bikri se abhi stock kam na ho (recipes aane tak). Manzoor?" He did not pick the recommendation. His words: "Pos say jab order punch ho jay aor kitchen say serve ho jay to woh product Kam ho jay aor pucher app ma purchaser stock dekh saky aor price dekh saky ga aor ao Jo Jo purchers khreday gay woh app ma add kr day ga phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga". The part about sales is recorded in [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md) (R-80, R-83 to R-89).

**Owner's words → decision (CONFIRMED):**

- "purchaser stock dekh saky": the Purchaser **sees stock**. This **replaces** D-05 "**No stock** is ever shown."
- "price dekh saky ga": the Purchaser **sees prices** (the last two purchase prices of D-05).
- "Jo Jo purchers khreday gay woh app ma add kr day ga phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga": he records what he buys in the app; the purchase is **complete only when the Store Keeper receives the goods**. This confirms D-05: his entry never changes stock and never creates a purchase record; only the goods receipt does (plan R-82, R-94).

**The Master's reading (DEFAULT; the owner may change it):**

- Which stock: only for the items on the purchase orders assigned to him; each STORE location's balance (freezers under a store included) and the total, in the item's base unit, at the moment he reads. No kitchen or department balance, no movements, no values.
- Which prices: the last two receipt rates of the item + pack, with dates, and the PO's estimated rate.
- Both stay **permissions**, so an Owner can switch either off for one person (ADR-0015 per-user Block): `purchaser.stock.view` and `purchaser.price.view`. Both are in the Purchaser role's starting set, because the owner said he can see them. (D-05 said prices are shown only with a permission the Owner gives; the permission stays, it is now given by default.)
- Notifications and live events still carry no stock figure or price (P1a privacy rule). A live stock update for the purchaser, if built, follows the STOCK_POSITION rule: only for a holder of `purchaser.stock.view`.

D-05 otherwise stays as written. The trial order (Purchaser app before the Waiter app, owner 2026-12-10) is recorded in the plan, R-02.
