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
- **No stock** is ever shown.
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
