# POS counter + Kitchen department screens + Purchaser app — plan for the owner's approval

Version: 0.2 | Date: 2026-12-10 | Authors: Requirements Analyst + Architect (for the Master)
Status: **APPROVED by the owner, 2026-12-10:** "Paln k mtabiq Kam shoro kr do agr Kuch pochna Howa to poch lena". The same day he answered PKQ-01, PKQ-03, PKQ-04 and the stock-from-sales questions PKQ-18 to PKQ-21 (B.10), and the WiFi question (D.4); later the same day PKQ-22 to PKQ-25 (department locations, Upper Kitchen items in recipes). On 2026-12-11 he answered PKQ-05 (when payment is taken) and PKQ-12 to PKQ-14 (Purchaser app on WiFi, shop, bill photo), and the same day PKQ-27 to PKQ-31 (item after a paid bill, who closes the day, department screen logout, ticket header, handover without Ready) (B.10). Later on 2026-12-11 (13:55) he accepted the station-login risk (D.1 row 4a) and answered PKQ-06 (cashier closes his own shift), PKQ-07 (no tax now, later) and PKQ-08 (credit only to allowed customers, within their limit), and at about 14:10 PKQ-32 to PKQ-34 (credit over the limit with Owner / Manager approval, who sets credit and limits, collection at the POS and old balances), and at about 14:30 PKQ-35 to PKQ-38 (kitchen starts while a credit approval waits, reason required for a cash difference, no rounding, a credit customer's overpayment becomes an advance) (B.10). Version 0.1 said: "pehlay plan bnna phir kam krna" — no code and no migration before approval. Approval lets the team build with the DEFAULT rows; they stay DEFAULT (D.5, last row). Nothing here is built yet.

## 0. How to read this

| Mark | Meaning |
|---|---|
| **CONFIRMED** | The owner said it. His words (or the record) and the date are given. |
| **DEFAULT** | The Master's or the team's assumption so that work can be planned. The owner may change it at any time. It is not an owner decision. |
| **OPEN** | Must be answered before the slice that needs it. Each has a recommendation; a recommendation is not a rule. |

Parts: **A** the plan in plain words (for the owner) · **B** every rule with its status, and the open questions · **C** the build plan in slices (for the team) · **D** risks, approvals, and the local server.

Sources: [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (all "Owner answers" sections, 2026-12-09 and 2026-12-10); ADR-0020 (D-01 to D-05), ADR-0021 (speed), ADR-0022 (local server first), ADR-0019 (Kitchen role), ADR-0015 (permissions), ADR-0014 and ADR-0005 (login rules), ADR-0010 and ADR-0009 (purchase orders, goods receiving), ADR-0016, ADR-0018; [notifications-p1a-contract.md](notifications-p1a-contract.md); [live-data-events-contract.md](live-data-events-contract.md); [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md); generated [DATABASE.md](../reference/DATABASE.md) and [PERMISSIONS.md](../reference/PERMISSIONS.md).

Also (v0.2): ADR-0023 (department screen login and session), the 2026-12-10 updates of ADR-0020 and ADR-0022.

Note for the Master: ADR-0022 is on main now, but it still does not contain the "trial scope" update that the requirements file says was recorded in it.

---

## Part A — The plan in plain words

Marks at the end of a line: **[said]** = the owner said this · **[assumed]** = our assumption, you can change it · **[ask n]** = we need your answer (question PKQ-n in Part B).

### A.1 What is built before the store trial

1. Three things: the POS at the counters (order, bill, payment, shift cash); one screen for every kitchen department; the Purchaser app. **[said, 10 Dec]**
2. The Waiter app comes later. Until then the cashier enters dine-in orders at the counter. **[said / assumed]**
3. Everything runs on the server PC inside the restaurant. It works without internet. For now it can be used only on the restaurant network. **[said, 10 Dec]**
4. When an order is punched at the POS and the department presses Ready, the stock goes down. **[said, 10 Dec]** It goes down at that department's own stock place (Pizza, Biryani, Juice, Cold drinks …), by the recipe of each item. **[said, 10 Dec]** Every menu item gets a recipe now, before the trial, so the trial may start later. **[said, 10 Dec]** The daily count difference then shows only wastage and shortage. **[said, 10 Dec]** The store sends goods straight to each department's place, in one entry; things several departments use (oil, onion) go to each by its share. **[said, 10 Dec]** Each department's place is counted every day at day close, without seeing the system's figure; a Manager or Owner finalises the difference, and that difference is wastage. **[said, 10 Dec]** Who counts is our choice. **[assumed]** On the first day the Lower Kitchen is counted and each item goes to the department that uses it; old records stay. **[said, 10 Dec]** The Lower Kitchen place stays open, and sales reduce stock from that day. **[assumed]** A recipe names the Upper Kitchen's prepared item ("1 dough ball"); when the Upper Kitchen makes a batch it makes a simple entry ("20 dough balls made") and sends it to the department. **[said, 10 Dec]** How that entry works in detail, and that a department's recipe lists raw items only for what it adds itself, are our choices. **[assumed]** Still to answer: recipe changes after the first entry. **[ask 26]**

### A.2 Setup, done once by an Owner or Manager

1. Menu: categories and items. An item can have sizes; each size has its own price. An item can have paid add-ons (extra cheese). **[said]**
2. Deals: one fixed price. Inside a deal the customer chooses only from the choices written in the deal (for example the drink flavour). **[said]**
3. One price for dine-in, takeaway and delivery. Only an Owner or Manager changes a price. **[said]** Every change is saved with name and time. Old bills keep their old price. **[assumed]**
4. Departments: Pizza, Biryani, Cold drinks, Juice and so on. You add or rename them yourself. Each menu item belongs to one department. **[said]**
5. POS counters: 3 today, sometimes 5. **[said]** You add or switch off a POS yourself. **[assumed]**
6. Users: each cashier has his own login. Each department screen has its own login; it can only see its orders and press Ready. It never logs out by itself, not after a time and not at day close: it ends only when the screen itself logs out or an Owner ends it, and when its password is changed or the user is switched off. **[said, 11 Dec; ADR-0023 update 2026-12-11]** (Changed from 10 Dec: "logged out at day close".) Also when its role or department changes, or the same screen login is used again. **[assumed]**
7. Recipes: for every menu item size, the stock items and quantities it uses (add-ons and deal parts use their own recipe). An Owner or Manager enters them. **[said: recipes for all items now; who and how assumed; ask 26]**
8. The menu is loaded from the list exported from today's software. Nobody types it again. **[said: export is possible; ask 2]**
9. Each department is linked to its own stock place. An Owner or Manager creates these places. **[said: own place; who assumed]**
10. Credit (udhaar) customers: a list of the customers who may take credit, each with his own limit. **[said, 11 Dec]** An Owner or Manager keeps this list and sets the limits; every change is recorded, and an Owner can take this right away from a Manager. **[said, 11 Dec]** Each customer's old credit (from the register or Candela) is entered once before the trial. **[assumed]** Each entry is recorded with who and when. **[said, 11 Dec]**

### A.3 The cashier's work, step by step

1. The cashier logs in with his own name and password at a POS.
2. **Open shift.** He chooses the POS (POS 1, POS 2 …) and types the opening cash (float) in the drawer. **[assumed]** (It was part of the shift question of 11 Dec, but not answered separately.)
3. **New order.** He chooses the type: Dine-in (and the table), Takeaway, or Delivery (customer name, phone, address). **[said: the types; table list assumed]**
4. He taps the items. He chooses the size, adds add-ons, and types an instruction such as "no onion". For a deal he picks the choices. The system calculates the price. The cashier cannot type a price.
5. **Send.** Each department gets its part at once. Every order gets today's token number (it starts from 1 every day). Every order also has a permanent number. **[assumed]**
6. **Payment:** cash, card or online. **[said]** For cash he types the amount given; the screen shows the change. One bill can be paid part cash, part card. **[assumed]** Credit (udhaar) only for a customer who is allowed credit, and only within his limit. **[said, 11 Dec]** The cashier picks the customer; the screen shows what he already owes; inside the limit no Manager approval is needed. **[assumed]** A bill that takes him over his limit can still be made with the approval of an Owner or Manager, who gets an Approve notification. **[said, 11 Dec]** Until it is approved the bill is not on credit and the cashier can take cash or card instead; one approval does not raise the limit; it is all recorded. **[assumed]** (On the restaurant PC server the notification reaches an ERP that is open on the restaurant network, a phone on the WiFi included; a locked phone gets it only after the move online, R-72.) When a credit customer pays back, the cashier records it at the POS and the money goes into that cashier's account. **[said, 11 Dec]**
7. When payment is taken: both ways are allowed on every order. **[said, 11 Dec: "1 aor 2 both"; our reading]** One button, **Pay & Send**, takes the payment and sends the order to the kitchen together. **[said, 11 Dec]** The cashier can also send first and take the payment later: dine-in pays at the end, a delivery order is paid by the rider later. **[said, 11 Dec: "both"]** Takeaway uses Pay & Send normally; a takeaway sent without payment is allowed and shows in the unpaid list. **[assumed]**
8. The receipt and the token slip print on that POS's printer. For dine-in the bill can be printed first (marked "Unpaid") and paid afterwards. A second print of a receipt says "Duplicate". **[assumed]** No tax line on the bill now; tax will be added later. **[said, 11 Dec]** The tax setting is built now and kept switched off, so it can be switched on later without new software; the rate and whether it is inside the price or on top are decided then. **[assumed]**
9. Forgot an item? If the order is not paid yet, he adds it to the same order; only the new item goes to the kitchen. **[assumed]** If the bill is already paid (for example a takeaway sent with Pay & Send), he makes a new small order: new token, new bill. A paid bill never changes. **[said, 11 Dec]** The same for every order type whose bill is paid. **[assumed]**
10. A discount, or a cancellation after sending, needs approval from a Manager or Owner. The cashier types the reason and sends the request. The Manager sees it at once on his screen and presses Approve or Reject. **[assumed; ask 10]**

### A.4 The department screen in the kitchen

1. Each department's screen shows only its own items of every order: item, size, add-ons, instruction, and the minutes it has waited. It never shows prices. **[said: own screen, own items]** Each ticket shows the token number and the kind of order: Delivery, Takeaway or Dine-in. **[said, 11 Dec]** Dine-in also shows the table; no customer name, phone or address is ever shown. **[our reading, 11 Dec]**
2. A new order appears in under one second, with a sound.
3. The cook presses Ready on one item or on the whole ticket. A wrong press can be taken back. **[assumed]** Ready is the moment the stock goes down. **[said, 10 Dec]** Taking Ready back, or cancelling the item later, puts the stock back. **[assumed]**
4. A ticket that waits more than 15 minutes changes colour. You can change the 15. **[assumed]**
5. If an item is cancelled (after approval), it stays on the screen with a line through it until the cook presses "Seen".
6. The Upper Kitchen gets no orders; it prepares in batches. **[assumed]**
7. No printers in the kitchen. If a screen breaks, the cashier prints that department's slip from the POS. **[assumed]**

### A.5 How the counter learns that an order is ready

1. Every POS shows three lists: "In kitchen", "Ready", "Done".
2. When one department is ready, the order shows "1 of 2 ready". When the last department presses Ready, the order moves to "Ready" on every POS within one second, with a sound. **[assumed: every POS]**
3. The cashier calls the token (or table, or rider), hands the order over, and presses "Done".
4. If a department has not pressed Ready, the cashier can still hand the order over after confirming. Those items then count as Ready, the record shows the cashier's name, and the stock goes down then. **[said, 11 Dec]**

### A.6 Delivery orders and the rider

0. When the cashier takes a delivery order he picks its **delivery area**; the area's delivery charge is added to the bill. **[said, 12 Dec: "Haan, area ke hisaab se"]** Owner / Manager keep the list of areas, each with its charge and its return time. **[assumed]** The cashier may change or remove the delivery charge of one order, writing the reason; it is recorded. **[said, 12 Dec (PKQ-41): "Haan, cashier badal sake" — "Wajah likh kar, record ke saath."]** Only before the order is paid or handed to the rider, never above the area's charge; the bill shows "Delivery charge (changed)". **[assumed]**
1. When the delivery order is ready, the cashier presses "Hand over" and chooses the rider's name. **[said]** The riders list (name, phone) is kept by Owner / Manager; the cashier picks the rider at hand-over; the rider does not log in. **[said, 12 Dec: "List Owner/Manager, assign cashier"]** A rider slip prints. **[assumed]**
1a. If the rider takes change (khula), the cashier who gives it takes it out of his own drawer and it is added to what the rider owes; it is settled when he comes back. **[said, 12 Dec: "Haan, cashier ke khate se"]** At "Payment received" the change is counted back together with his bills on one receipt; the cashier may leave it with the rider for his next trip. **[said, 12 Dec (PKQ-42): "Aik hi raseed mein (Recommended)"]**
2. From that moment the bill amount is in the rider's name ("rider outstanding") until he pays. **[said]**
2a. Each area has its own time for the rider to come back; if he has not paid by then, Owner / Manager get a notification. **[said, 12 Dec: "har erea ka time alag hota ha to usi hissab say wapisi ka time setup ho ga"; who gets the notification assumed]**
3. When the rider comes back, he pays at any POS. That cashier opens "Riders", taps his name, ticks the orders he is paying, and presses "Payment received". **[said]**
4. The money goes into the account of the cashier who received it, not the POS that made the bill. **[said]** The sale itself still counts for the POS that made the bill. **[assumed]**
5. Orders he has not paid stay in his name. Owner and Manager can see every rider's outstanding at any time, and in the day report. **[assumed]** If a rider has not come back (or keeps his change) at night, a Manager / Owner can still close the day: what the rider owes goes to the next day and shows in the list; when he brings the money it is received on that day. **[said, 12 Dec (PKQ-43): "Manager din band kar sake (Recommended)" — "Rider ka baqaya agle din chala jaye aur list mein nazar aaye; rider jis din paise laye usi din wasool."]** A Cashier cannot close the day in that case; the Manager confirms the list of riders out. **[assumed]**

### A.7 Shift close and day close

1. The cashier closes his own shift himself, seeing the system's figures (not a blind count). **[said, 11 Dec]** He counts the drawer and types the amount; the screen shows the expected cash and the short or excess, which stay on record. **[assumed]**
2. A Manager or Owner looks at the closed shifts later: float + cash sales + cash credit collections + rider payments + cash in − cash out − refunds = expected cash, next to the counted cash, with the short or excess. **[said, 11 Dec: "Manager baad mein dekhe"; what he sees and that he marks it "Reviewed" assumed]** Cash in / out during the shift is recorded with a reason. **[assumed]**
3. **Day close** by an Owner, a Manager or a Cashier. **[said, 11 Dec: "Cashier bhi"]** Only after all POS shifts are closed. Since cashiers close their own shifts, a cashier can close the night alone. **[assumed: follows from the two answers of 11 Dec]** The department screens stay logged in. **[said, 11 Dec]** The system refuses if a shift is open or an order is unpaid, and shows the list. **[assumed]** A rider still out (with an order or with change) does not stop it: a Manager / Owner closes the day after confirming the list, and what the rider owes carries to the next day. **[said, 12 Dec (PKQ-43); a Cashier cannot close it then: assumed]**
4. Day report: sales by order type, payment method, department and item; per POS and cashier; discounts and cancellations with who approved; short / excess per shift; credit (udhaar) bills and collections by customer; rider outstanding. **[assumed; ask 11]**
5. The business day ends at day close, even if that is after midnight. The next day's tokens start from 1. **[assumed]**

### A.8 The Purchaser's day

1. A Manager or Owner gives him an advance and records it. He sees it in his app. **[said: advance is recorded; ask 15]**
2. A Manager or Owner assigns purchase orders to him. **[assumed]** He sees only his own orders: item, pack and quantity to buy. **[said]** He also sees the current stock of the items on his orders. **[said, 10 Dec]** Which stock figure: the stores' balance. **[assumed]**
3. He sees the prices: the last two purchase prices. **[said, 10 Dec]** Both stock and prices are permissions that the Purchaser has from the start; an Owner can switch either off for one person. **[assumed]**
4. He buys. For each shop bill he records the shop, each item's quantity and actual rate, and a photo of the bill. **[said]** The shop may be another than the PO's supplier: he picks it from the list, or types its name if it is not there; a Manager adds it to the list later. The store's receipt stays under the PO's supplier. **[said, 11 Dec]** The bill photo is required. If the shop gives no bill, he ticks "Bill nahi mila" and writes why; a Manager sees such entries separately. **[said, 11 Dec]**
5. Each cash purchase is taken from his advance. His app shows advance, spent and balance. **[said]**
6. He brings the goods to the store. The Store Keeper receives them as today and counts them. The screen shows what the purchaser wrote next to what was counted, so differences are visible. **[said]** Manager and Owner are told about a difference. **[assumed; ask 16]**
7. Stock goes up only when the Store Keeper receives. The purchaser's entry alone never changes stock; the purchase is complete only when the Store Keeper receives the goods. **[said, 10 Dec]**
8. At day end he returns the balance, or he is paid the shortfall. What is not settled stays on his account. **[said]** A Manager or Owner records the settlement. **[assumed]**
9. Until the system goes online, his app works only on the restaurant WiFi. He looks at his list before he leaves, takes the bill photos with the phone in the market, and enters the purchase on the WiFi when he is back. When the VPS comes, the same app works live from the market. **[said, 11 Dec]**

---

## Part B — Decisions

### B.1 Scope, order and platform

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-01 | Plan first; no build before the owner approves this plan. | CONFIRMED; **plan approved 2026-12-10** | "pehlay plan bnna phir kam krna" — 2026-12-10 ~11:35. Approval: "Paln k mtabiq Kam shoro kr do agr Kuch pochna Howa to poch lena" — 2026-12-10 |
| R-02 | Before the store trial: POS counter billing, Kitchen screen, Purchaser app. Waiter app later. | CONFIRMED | "pehlay basic bnat han phir trail karen gay" — 2026-12-10 ~11:25. This moves the Purchaser app ahead of the Waiter app (ADR-0020 D-05 said "after POS / Waiter"). |
| R-03 | The ERP runs on one restaurant PC as server, used on the restaurant network; online (VPS) later. | CONFIRMED | "filhal ham is ko local pc pr chalen gy bd ma online vps pr shift kr den gay mukammal hony pr" — 2026-12-10 (ADR-0022) |
| R-04 | Fastest data and notifications; a screen updates only what changed. | CONFIRMED | Owner 2026-12-09 18:48 (ADR-0021); targets in ADR-0021 D-03 are the Master's |
| R-05 | Individual accounts; the Owners assign permissions themselves; every new action gets a permission code. | CONFIRMED | ADR-0005 (2026-09-17); "akhtiyarat ham khod assign karenge" (2026-12-09, ADR-0015) |
| R-06 | Nothing is deleted: orders, bills, payments, cash entries, purchases, audit. Corrections are new linked records. Bill photos are kept the same way. | CONFIRMED (accounting and audit records) · DEFAULT (photos) | AGENTS.md guardrail 7 |
| R-07 | POS, department screens and Purchaser screens are sections of the existing web app, each with its own start page per role and its own code bundle. The `apps/*` split (P2) waits. | DEFAULT (technical) | Same API either way (ADR-0020 D-01) |
| R-08 | Slice order: POS-1 → POS-2 → POS-3 → POS-4 → POS-5; RCP-1 (recipes) after POS-1; PRD-0 (Upper Kitchen batch entry, needs only Inventory) before POS-6; POS-6 (stock from sales) after POS-2, RCP-1 and PRD-0, before the trial; PUR-1 → PUR-2 (may run beside the POS slices: different module, different files). | DEFAULT | Master's brief 2026-12-10; RCP-1 and POS-6 added after the owner's answers to PKQ-18 to PKQ-21; PRD-0 after PKQ-25 |

### B.2 Menu (POS-1)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-10 | An item may have sizes, each with its own price. | CONFIRMED | Question form 2026-12-09 ~15:50 (PQ-02: "yes") |
| R-11 | Paid add-ons (e.g. extra cheese). | CONFIRMED | Same (PQ-02) |
| R-12 | Kitchen instructions ("no onion") reach the kitchen. | CONFIRMED | Same (PQ-02) |
| R-13 | A deal has one fixed price and a few predefined choices. | CONFIRMED | 2026-12-09 (PQ-03) |
| R-14 | One price for dine-in, takeaway and delivery. | CONFIRMED | 2026-12-09 (PQ-04) |
| R-15 | An Owner or Manager changes prices. Built as permission `menu.price` (starting roles Owner, Manager). | CONFIRMED (who) | 2026-12-09 (PQ-04) |
| R-16 | Every price change is saved (who, when, old, new); an order keeps the price it was taken at. | DEFAULT | POS-10 proposal |
| R-17 | A deal choice never changes the deal price. A paid add-on on an item inside a deal adds its own price. | DEFAULT | — |
| R-18 | English name required, Urdu name optional. A menu record that was used is switched off, never deleted. | DEFAULT | INV-11 principle |
| R-19 | A menu item is a POS record, separate from Inventory items. POS-1 to POS-5 make no link between them. The link is the recipe (RCP-1), used by POS-6. | DEFAULT (technical) | R-80, R-84 |
| R-20 | The menu comes from an export of the current software. | CONFIRMED (export possible) · **OPEN PKQ-02** (which software, who, the file) | 2026-12-09 (PQ-01) |

### B.3 Departments and kitchen screens (POS-1, POS-2)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-21 | Every Lower-kitchen department has its own screen; each menu item's order goes to its department. The Owner / Manager keep the department list. | CONFIRMED | "pizza, biryani, cold drinks, juice, etc. … har ik ki alag screen bnay gi or hr cheez k order usi k deprtment ko jay ga" — 2026-12-10 ~11:25 |
| R-22 | The Upper Kitchen receives no order tickets. | DEFAULT | POS-23 proposal |
| R-23 | Each part of a deal goes to the department of that item. | DEFAULT | Follows R-21 |
| R-24 | A department screen uses a "station login": it sees and marks only its department's tickets; no money, no approvals; every Ready stamped with the screen (CONFIRMED); a Ready given at the counter by a handover confirmation is stamped with the cashier instead (R-39, CONFIRMED PKQ-31); every other action stamped too, and no prices or stock shown (DEFAULT, Master). | **CONFIRMED** (PKQ-03, 2026-12-10) | Owner: "Haan, screen login (Recommended)". Narrows ADR-0005 ("Shared staff logins are not allowed") for the `STATION` role only: [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md) D-01 |
| R-25 | A department screen stays logged in with **no automatic logout**: no idle limit, no maximum time, **no logout at day close**. Its session ends only when the screen itself logs out, an Owner ends it ("End session"), its password is reset or changed, or the user is deactivated. DEFAULT (Master / Security): also when its role or department link changes (as for every login), and when the same `STATION` user logs in again (the new login ends its other sessions, so a second use of a stolen password is noticed). Only these screens; cashiers keep the 30-minute rule. | **CONFIRMED** (PKQ-29, 2026-12-11; replaces the PKQ-04 option text "Din band hone par … logout" and the 16-hour DEFAULT) · DEFAULT (role / department change; new login ends the other sessions) | PKQ-04 (2026-12-10): "Haan, sirf in screens ke liye (Recommended)". PKQ-29 (2026-12-11): he typed "Log out khod kren khobakhod na ho"; then picked "Haan, login rahen (Recommended)" — option description: "Sirf screen khud logout kare ya Owner 'End session' kare. Password badalne ya user band karne par logout hoga." [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md) update 2026-12-11. Security trade-off: D.5 |
| R-26 | The department's cook presses Ready; a ticket is late after 15 minutes (a setting). | DEFAULT (Master, PQ-11) | — |
| R-27 | No kitchen printers; if a screen fails the counter prints the department slip. | DEFAULT (Master, PQ-10) | — |
| R-28 | The existing Kitchen login (demands, transfers; ADR-0019) does not change and is not the station login. | DEFAULT (technical) | — |
| R-29 | "Not available today" switch on a menu item: permission `menu.availability`, starting roles Owner, Manager. | DEFAULT | POS-11 proposal |
| R-112 | A ticket shows the order type (Delivery / Takeaway / Dine-in) and, for takeaway and delivery, the token number; a dine-in ticket shows its **table instead of a token**. No customer name, phone or address on a department screen or in its live events. *(Changed 2026-12-11, review fix MINOR-6: the earlier text gave dine-in a token too; see pos-2-contract.md 7.3 and 20.)* | **CONFIRMED** (token and order type: PKQ-30, 2026-12-11) · Master's reading (table for dine-in; no customer name) · DEFAULT (Master: no phone or address, as in ADR-0023 D-01) · DEFAULT (Master, 2026-12-11: dine-in shows the table and gets no token, R-35; reading of the owner's "…jis trha ka order ho woh dikhy die in dikhy") | Owner typed: "Token number aor delivery/takeaway/tlab jis trha ka order ho woh dikhy die in dikhy" (question and options in B.10) |

### B.4 POS counters and orders (POS-1, POS-2)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-30 | 3 POS today, sometimes 5; the number is a setting. | CONFIRMED | "3 pos han filhal kbhi 5 bhe hotay han" — 2026-12-10 ~11:35 |
| R-31 | Every POS does the full cash work. | CONFIRMED | "har pos pr cash ka mokaml kam hota" — same |
| R-32 | Order types: dine-in, takeaway, delivery. A phone order is a takeaway or delivery order with the customer's name and phone. | CONFIRMED (FLOW 2026-12-09: dine-in, takeaway, phone orders, hand-over to a rider) · DEFAULT (phone order mapping) | — |
| R-33 | New role Cashier; each cashier has his own login. | DEFAULT (Master, PQ-12) | ADR-0005 |
| R-34 | Dine-in at the counter: the cashier picks a table from a simple list (name only). Halls and a table map come with the Waiter app. | DEFAULT | PQ-06 not answered |
| R-35 | Takeaway and delivery orders get a daily token starting at 1; a dine-in order is identified by its table and gets **no token**; every order keeps a permanent number. *(Changed 2026-12-11, review fix MINOR-6: an earlier edit the same day gave every order type a token; the contract (7.3) and the build give dine-in none.)* | DEFAULT (Master, PQ-08; dine-in without token: DEFAULT, Master, 2026-12-11, R-112) | — |
| R-36 | The business day runs from day start to day close and may pass midnight. | DEFAULT | PQ-24 not answered |
| R-37 | Items added to a sent, **unpaid** order go as a new ticket with only the new items (after payment see R-49). Removing before sending is free; after sending it needs approval (R-70). | DEFAULT | POS-20 proposal |
| R-38 | "Ready" shows on the order board of every open POS, live, with a sound. | DEFAULT | Any POS may hand over (R-61) |
| R-39 | Handing an order over while a ticket is not marked Ready: the cashier confirms and hands it over. Those lines then count as Ready ("Tayyar"), the record names the cashier, and stock goes down then (POS-6). DEFAULT (Master): the confirmation lists the departments not ready; the ticket leaves the department screen marked "handed over at counter"; any user who may press Done may confirm; a department's later Ready on those lines changes nothing. **Update 2026-12-11 (Master, review fix MINOR-6):** as built, the department screen simply removes the card (the order is Done); the "handed over at counter" record is in the audit (HANDOVER_READY, the cashier's name) and on the POS order, not a mark on the department screen. | **CONFIRMED** (PKQ-31, 2026-12-11) · DEFAULT (details) | Owner picked "Cashier confirm kar ke de sake (Recommended)" — option description: "Woh cheezen tab 'Tayyar' maani jayengi; record mein cashier ka naam. Stock bhi tab kam hoga." |

### B.5 Bill, payment, receipt, shift (POS-3)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-40 | Payment by cash, card, online. Credit (udhaar) customers exist. | CONFIRMED | FLOW, 2026-12-09 ("ye theek ho gaya") |
| R-41 | Payment methods are a list the Owner / Manager keep (Cash, Card, named online methods); "reference number required" is set per method. | DEFAULT | PQ-18 not answered |
| R-42 | One bill may be paid with more than one method; cash shows the change. | DEFAULT | PQ-17 not answered |
| R-43 | When payment is taken. Master's reading of the owner's answer: both ways are allowed on every order (option 1 and option 2 of the form). **Pay & Send:** one button takes the payment and sends the order to the kitchen together; one request creates the order, takes the payment and sends the tickets (POS-3). **Send first, pay later** stays: dine-in pays at the end; a delivery order is paid by the rider later (R-60, R-61). Takeaway: Pay & Send is the normal button; "Send without payment" is also allowed for takeaway, and such an order shows on the unpaid orders list (like every unpaid order it stops the day close, R-75). A delivery order paid before handover adds nothing to the rider's outstanding. | **CONFIRMED** (PKQ-05, 2026-12-11: the single Pay & Send button; option 1 and option 2 both, so dine-in and delivery may be sent first and paid later) · DEFAULT (Master: takeaway uses Pay & Send by default; takeaway "Send without payment" allowed and shown on the unpaid list; a delivery paid before handover adds nothing to the rider's outstanding) | Owner typed his own answer, no option picked: "1 aor 2 both . Single button pr payment bhe ho jay aor order bhe" (question and options in B.10) |
| R-44 | A bill printer at each POS; printing through the browser with a receipt layout. | DEFAULT (Master, PQ-10; method technical) | — |
| R-45 | **No tax now; tax will be added later.** DEFAULT (Master): POS-3 builds a tax setting, switched **off** at the start (no tax line on any bill); when an Owner / Manager with `pos.settings` switches it on with a label, a rate and a mode (inside the price or on top), new bills carry the tax line and old bills keep theirs; both modes are built and tested now, so switching on needs no rebuild. No connection to a tax authority. The rate, the mode and the authority are decided when tax is to be added (PQ-15, with his tax consultant; before tax is switched on). | **CONFIRMED** (PKQ-07, 2026-12-11: no tax now; later · PKQ-37, 2026-12-11 about 14:30: the bill total is not rounded to whole rupees) · DEFAULT (Master: the setting, off; both modes; no authority link) · open later: rate, mode, authority (PQ-15) | Owner typed: "Tax abhi ni ha magr bad ma lagna ga" (question and options in B.10) |
| R-46 | A reprint says "Duplicate" and is recorded. A paid bill is never edited. | DEFAULT | POS-28, POS-29 proposals |
| R-47 | **Credit (udhaar) only to a customer who is allowed credit, and only within that customer's limit; over the limit only with an Owner's or Manager's approval, asked by an Approve notification. Owner and Manager decide who gets credit and set the limits; every change is recorded and an Owner can take this right from a Manager. Collection (wasooli) at the POS into the receiving cashier's account; each customer's old balance entered once before the trial.** DEFAULT (Master): recorded with who and when; POS keeps a customer list (name, phone) with "credit allowed" and a credit limit (permission `customer.credit.manage`, starting roles Owner, Manager; audit with old and new value); at billing the cashier (`pos.payment.credit`, in the Cashier's starting set) picks an allowed customer and sees his outstanding and limit; inside the limit no per-bill approval; when outstanding + bill > limit the bill is not paid as credit until a holder of `pos.credit.approve` (Owner, Manager) approves the request (approval notification `pos.credit_approval_needed`, P1); meanwhile the cashier may withdraw it and take cash or card; an approval covers that bill only and does not raise the limit; nobody approves his own request (R-73); a waiting request stops the day close (R-75); every step audited. The credit part of a bill is a payment of method kind CREDIT that raises the customer's outstanding (a running account of append-only entries), does not enter the cashier's cash, settles the bill (not on the unpaid list) and is listed in the day report; a collection (`pos.credit.collect`, Cashier's starting set, open shift) lowers the outstanding and a cash collection enters the receiving cashier's account; a collection above the outstanding becomes the customer's **advance**, which his next credit bills use first (PKQ-38; DEFAULT: shown as outstanding 0 with "advance Rs X", the limit check counts it, only for an active customer allowed credit, in the reports); while an approval waits the order already goes to the kitchen, and without approval the cashier takes cash or card (PKQ-35); the opening balance is one OPENING entry per customer by a `customer.credit.manage` holder; a void or refund of a credit bill (POS-5) lowers the outstanding by a linked entry. Built in POS-3, next to the customer ledger. POS owns these customer credit accounts until a Recovery / Finance module exists, which then takes them over (C.0.1). | **CONFIRMED** (PKQ-08, 2026-12-11: only allowed customers, within each one's limit · PKQ-32: over the limit with Owner / Manager approval by an Approve notification · PKQ-33: Owner and Manager set them, every change recorded, an Owner can take the right from a Manager · PKQ-34: collection at the POS into the receiving cashier's account; old balance entered once before the trial · PKQ-35, about 14:30: the kitchen starts while the approval waits; no approval → cash / card · PKQ-38: an overpayment becomes an advance taken off the next credit) · DEFAULT (Master: everything else in this row, including placing collection in POS-3) | Owner typed for PKQ-08: "Jis customer ko allow ho ga Sirf usi ko udhar dia ja saky ga us ki limit k mutabiq"; picked for PKQ-32 "Owner/Manager ijazat se ban sake", PKQ-33 "Owner aur Manager (Recommended)", PKQ-34 "POS par wasooli + purana baqaya (Recommended)" (questions, options and descriptions in B.10). PQ-27 answered by PKQ-08 and PKQ-33; PQ-28 by PKQ-34. The earlier DEFAULT "refused over the limit" is replaced |
| R-48 | No service charge. No splitting a bill between guests. | DEFAULT (out of these slices) | PQ-16, PQ-17 |
| R-49 | A paid bill never changes. When a customer wants one more thing after his takeaway bill is paid, the cashier makes a new small order: new token, new bill. | **CONFIRMED** (PKQ-27, 2026-12-11) · DEFAULT (Master: the same for every order type whose bill is paid; the new order is not linked to the first one) | Owner picked "Naya chhota order banayein (Recommended)" — option description: "Paid bill kabhi nahi badalta; naya token, naya bill." |
| R-50 | The cash account ("khata") is the cashier's shift at a POS: one open shift per POS and per cashier at a time. | DEFAULT | Built from "payment usi pos walay k khaty m chali jti h" (R-61) |
| R-51 | **The cashier closes his own shift, seeing the system's figures (not a blind count); the Manager reviews it later.** DEFAULT (Master): the shift opens with a float the cashier types; cash in / out is recorded with a reason by the cashier (`pos.cash.inout`, no approval); at close the cashier types the counted cash, the screen shows expected cash (float + cash sales + cash credit collections + rider payments + cash in − cash out − refunds) and the short / excess, and he confirms, writing the reason when there is a difference (PKQ-36); expected, counted and difference are stored and the shift can no longer change; holders of `pos.shift.close` (Owner, Manager) see every closed shift and mark it "Reviewed" (with a note), which does not block the day close; a shift its cashier left open can be closed by a `pos.shift.close` holder the same way, recorded with his name. | **CONFIRMED** (PKQ-06, 2026-12-11: cashier closes his own shift seeing the figures; Manager looks later · PKQ-36, about 14:30: the reason for a cash difference is required) · DEFAULT (Master: float, cash in / out with a reason, short / excess recorded, the review — these were in the question or in the option he did not pick, not answered separately) | Owner picked "Cashier khud shift band kare" (not the recommendation "Haan, aisa hi (Recommended)") — option description: "Hisaab dekh kar; Manager baad mein dekhe." (question and options in B.10). Replaces the earlier DEFAULT "counts without seeing the expected amount; a Manager / Owner closes". PQ-23, PQ-26: answered in part by this |

### B.6 Delivery and rider (POS-4)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-60 | A delivery order is handed over in the rider's name; it stays on him until he pays. | CONFIRMED | "delivery boy ko jab delivery wli cheez di jti ha tab us k name pr handover ki jati ha" — 2026-12-10 ~11:35 |
| R-61 | He pays at any POS; that cashier records "payment received"; the money goes into that cashier's account. | CONFIRMED | "jis pos pr payment krta woh pos wala larka us say payment lay kr pc ma us say payment received krta ha aor payment usi pos walay k khaty m chali jti h" — same |
| R-62 | Rider cash is collected by the POS person, not the Recovery app. | CONFIRMED | "Rider say cash POS wala wasool kray ga" — 2026-12-09 (Q-043) |
| R-63 | Riders are a list (name, phone) kept by Owner / Manager; the cashier picks the rider at hand-over. No rider login yet. | **CONFIRMED** (PKQ-39, 2026-12-12: "List Owner/Manager, assign cashier" — "Rider login nahi karta; cashier handover par rider chune.") · DEFAULT (Master: permissions `pos.rider.manage` Owner / Manager, `pos.delivery.handover` with Cashier; riders never deleted, switched off) | Rider app is the Delivery module. Question and options in B.10 |
| R-64 | The sale counts for the POS that made the bill; the cash counts for the cashier who received it. | DEFAULT | Follows R-61 |
| R-65 | A rider pays whole orders (one or many at once). An unpaid order stays in his name. A difference needs a discount or cancellation approval. | DEFAULT | Stricter option; can be relaxed |
| R-66 | Rider outstanding is shown to Owner / Manager on every POS. **Decided 2026-12-12 (PKQ-43):** a Manager / Owner can close the day while orders are out with a rider or his change is not back; what he owes carries to the next day and shows in the list; money he brings later is received on that day, into that day's receiving shift. | **CONFIRMED** (PKQ-43, 2026-12-12: "Manager din band kar sake (Recommended)" — "Rider ka baqaya agle din chala jaye aur list mein nazar aaye; rider jis din paise laye usi din wasool.") · DEFAULT (Master: a Cashier cannot close the day then — permission `pos.day.close.override`, Owner / Manager, with a confirmation listing the riders, audited; carried hand-overs keep their order and day; the late alert still fires; the bill is written in the receiving day's shift; only the rider receipt pays an order of a closed day, ordinary pay later stays refused) | Replaces the Master's DEFAULT of the same morning ("no day close while a rider is out") and the older "carried over the day close". Question and options in B.10; contract [pos-4-contract.md](pos-4-contract.md) 10.2 |
| R-67 | (a) Change (khula) given to a rider when he leaves is taken from the giving cashier's drawer (a cash out of the kind RIDER_CHANGE), added to what the rider owes and settled when he comes back. (b) A delivery charge is added to delivery bills; it depends on the delivery area (R-69). | **CONFIRMED** (PKQ-09a, 2026-12-12: "Haan, cashier ke khate se (Recommended)" — "Jis cashier ne diya us ke drawer se cash-out; rider ke baqaye mein jur jaye; wapsi par hisaab." · PKQ-09b: "Haan, area ke hisaab se") · **CONFIRMED** (PKQ-42, 2026-12-12: "Aik hi raseed mein (Recommended)": the change is counted back on the same rider receipt as his bills · PKQ-41: "Haan, cashier badal sake" — "Wajah likh kar, record ke saath.": the cashier may change or remove the delivery charge of one order with a reason, recorded) · DEFAULT (Master: the charge is a separate "Delivery charge" line, not a menu item, no kitchen ticket, in the tax base; the change of the charge only while the order is unpaid and not handed over, between 0 and the area's charge, reason 3 – 200 characters, audited (old, new, by, reason), "Delivery charge (changed)" on the bill, permission `pos.delivery.charge.edit` in the Cashier's starting set, listed in the POS-5 reports) | PQ-16, PQ-25 answered by these. Questions and options in B.10 |
| R-69 | Delivery areas: each has a name (and Urdu name), its delivery charge (R-67 b) and its own expected return time; the cashier picks the area on every delivery order; the area's charge of that moment goes on the bill and its return time of that moment on the hand-over (a later change of the area changes neither); when a hand-over is still OUT after its area's time, Owner / Manager get a notification. | **CONFIRMED** (PKQ-09b: charge by area; PKQ-40, 2026-12-12, typed: "har erea ka time alag hota ha to usi hissab say wapisi ka time setup ho ga": each area has its own return time, the late alert uses it) · DEFAULT (Master: areas kept by Owner / Manager (`pos.rider.manage`); the alert is an INFO notification (not an approval) to holders of `pos.rider.alert` (Owner, Manager), once per hand-over; areas never deleted, switched off) | Contract [pos-4-contract.md](pos-4-contract.md) |
| R-68 | Rider assignment, trips, rider app, `restaurant-cash-control`. | Out of scope (Delivery module; Q-024 open) | — |

### B.7 Discounts, cancellations, day close (POS-5)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-70 | A cashier's discount or cancellation needs a Manager's (or Owner's) approval, with a reason. | DEFAULT (Master, PQ-12) | — |
| R-71 | An approval request reaches every authorised person at once, inside the app, with Approve / Reject. Escalation stays off. | CONFIRMED | ADR-0020 D-03; NQ-2, NQ-3 (2026-12-09) |
| R-72 | On the local server an approval shows only in an ERP that is open on the restaurant network. Phone push needs the online server. | CONFIRMED (consequence) | ADR-0022 D-02 |
| R-73 | Nobody approves his own request. Whether a Manager at the counter may give a discount alone. | DEFAULT (first sentence) · **OPEN PKQ-10** | ADR-0005 (separation of duties) |
| R-74 | Cancelled food that was already made is recorded as wastage with a reason. POS-5 itself writes no stock. Once POS-6 is built, a line cancelled after Ready gets its stock back (R-88); food that was thrown away then shows in the department's count difference as wastage (R-86), and this record explains it. | DEFAULT | POS-31 proposal; R-86, R-88 |
| R-75 | Day close by an Owner, a Manager **or a Cashier**; refused while a shift is open, an order is unpaid or a request is waiting; **a rider still out with an order or his change does not stop it, but then only a Manager / Owner closes it, confirming the list (PKQ-43, 2026-12-12; R-66)**. Day close does not log out the department screens (R-25). | **CONFIRMED** (who: PKQ-28, 2026-12-11; screens stay logged in: PKQ-29) · DEFAULT (the refusal checks; permission `pos.day.manage`, which also starts the day, in the Cashier's starting set; an Owner can block it per person; a cashier closing the day sees the list of what blocks it but not the day report, `pos.report.view`) | Owner picked "Cashier bhi" (not the recommendation "Owner aur Manager (Recommended)"; question and options in B.10). Since PKQ-06 (2026-12-11, R-51) a cashier closes his own shift, so after every cashier has closed his shift a cashier can close the day alone, without an Owner or Manager present (the shift review comes later and does not block it) |
| R-76 | First reports (list in A.7). | DEFAULT · **OPEN PKQ-11** (does not block) | PQ-34 not answered |

### B.8 Stock

Owner's answer to the PKQ-01 form question, 2026-12-10 (he did **not** pick the recommendation "bikri se abhi stock kam na ho"): "Pos say jab order punch ho jay aor kitchen say serve ho jay to woh product Kam ho jay aor pucher app ma purchaser stock dekh saky aor price dekh saky ga aor ao Jo Jo purchers khreday gay woh app ma add kr day ga phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga". His answers to PKQ-18 to PKQ-25 (B.10) the same day say how.

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-80 | A sale reduces stock: when the order is punched at the POS and served from the kitchen, that product's stock goes down, without double counting. | **CONFIRMED** | FLOW, 2026-12-09; owner 2026-12-10 (quote above). Replaces the R-81 recommendation |
| R-81 | ~~Until recipes exist the POS only records sales. No slice in this plan moves stock.~~ **Replaced 2026-12-10** by R-80 and R-83 to R-89. What stays: POS-1 to POS-5 write no stock; only POS-6 does, through the one Inventory-owned contract (C.0.1). | Replaced (was DEFAULT; PKQ-17 answered) | Kept for history |
| R-82 | A purchaser's entry never changes stock and never creates rate history; only the Store Keeper's goods receipt does. The purchase is complete only when the Store Keeper receives the goods. | **CONFIRMED** (2026-12-10) | Owner: "ao Jo Jo purchers khreday gay woh app ma add kr day ga phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga". Keeps ADR-0010 O-04 ("only receipts create purchase records") |
| R-83 | The sale reduces the stock of **the department's own stock location** (Pizza, Biryani, Juice, Cold drinks …). Each POS department is linked to one Inventory location; an Owner or Manager creates these locations. Goods reach them as in R-107. | **CONFIRMED** (PKQ-18, 2026-12-10) · DEFAULT (who creates; one location per department) | Owner picked "Har department ki apni jagah" — option description: "Pizza, biryani, juice wagera ki alag alag stock jagah." Not picked: "Lower Kitchen ka (Recommended)" ("Store maal Lower Kitchen ko transfer karta hai; wahin se bikta hai."), "Seedha Store ka" |
| R-84 | Every menu item gets a recipe now; stock from sales covers all items, not only direct-sale items. The recipes are entered before stock from sales starts, so the trial may start later. | **CONFIRMED** (PKQ-19, 2026-12-10) | Owner picked "Sab items, recipe abhi banayen" — option description: "Har menu item ke saamaan ki miqdar pehle likhni hogi; trial der se." Not picked: "Pehle seedhi bikne wali (Recommended)" |
| R-85 | "Served" means: the department presses **Ready** (Tayyar) on the ticket, or the cashier confirms a handover before Ready (R-39, PKQ-31, 2026-12-11). Stock goes down then, once per ticket line (once per line: DEFAULT, R-88). | **CONFIRMED** (PKQ-20, 2026-12-10) | Owner picked "Department 'Tayyar' dabaye (Recommended)" — option description: "Kitchen screen par Ready dabate hi stock kam." |
| R-86 | The daily count difference of a department / Lower Kitchen location then shows only wastage and shortage. | **CONFIRMED for Lower Kitchen** (PKQ-21, 2026-12-10) · **CONFIRMED for department locations** (PKQ-23, 2026-12-10, R-108) | PKQ-21: question "Jab bikri se stock kam hoga, to Lower Kitchen ki rozana ginti ka farq sirf zaya/kami (wastage) dikhayega. Theek hai?"; picked "Haan, theek (Recommended)" — option description: "Ek cheez do dafa nahi katay gi." PKQ-23: picked "Haan, roz din band par (Recommended)" — option description: "Bina system ka stock dekhe ginti; Manager/Owner farq final kare. Yehi farq wastage." Until batch recipes exist, the Upper Kitchen's count difference also contains the raw materials used in batches (R-111) |
| R-87 | Recipe = per menu item size: lines of stock item + pack / unit + quantity. A deal has no recipe of its own; each deal part uses its item size's recipe. An add-on may have its own recipe lines. Recipes are kept with history; a sale uses the recipe in force at Ready. Permission `recipe.manage` (starting roles Owner, Manager). Owned by Inventory. | DEFAULT (Master) · what a recipe names for Upper Kitchen items: **CONFIRMED** (PKQ-25, R-110) · **OPEN PKQ-26** (recipe changes and owner approval, INV §9) | Add-on recipes: DEFAULT (Master). Ownership: C.0.1 |
| R-88 | Each Ready line is deducted exactly once (idempotent per order line). Taking a Ready back, or cancelling a line after Ready, reverses its deduction with a linked reversal; nothing is edited or deleted. Cancelling before Ready deducts nothing. | DEFAULT (Master) | — |
| R-89 | A sale is never refused for missing stock: the department location may go below zero and appears on the minus list (ADR-0018 idea, extended to sales by a new ADR in POS-6's design). A menu item without a recipe is still sold, deducts nothing, and is listed for Owner / Manager. | DEFAULT (Master) | ADR-0018 today covers transfers only; PQ-32 not answered |
| R-107 | Goods reach a department location **straight from the Store** (Store → Pizza), in one entry. An item several departments use (oil, onion) goes to each department by its share. | **CONFIRMED** (PKQ-22, 2026-12-10: the picked option and its description) · DEFAULT (Master, from the recommendation): demands are raised for the department location (ADR-0019); how is the Architect's design point below | Owner picked "Store se seedha department (Recommended)" — option description: "Store → Pizza. Ek hi entry; tel/piyaz jaise saanjhi cheezen har department ko uske hisse ke mutabiq." |
| R-108 | Each department location is **counted every day at day close**, blind (the counter does not see the system's figure); a Manager or Owner finalises the difference; the difference is wastage (R-86). | **CONFIRMED** (PKQ-23, 2026-12-10: the picked option and its description) · DEFAULT (Master, from the recommendation): who counts (the department's person or the Store Keeper); finalising through the ADR-0019 D-04 count flow | Owner picked "Haan, roz din band par (Recommended)" — option description: "Bina system ka stock dekhe ginti; Manager/Owner farq final kare. Yehi farq wastage." |
| R-109 | First day of the department locations: the Lower Kitchen is counted, then each item is transferred to the department location that uses it; old records stay. The Lower Kitchen location is not closed. Sales reduce stock from that day. | **CONFIRMED** (PKQ-24, 2026-12-10: count, transfer to the department that uses it, old records stay) · DEFAULT (Master, from the recommendation): the Lower Kitchen location is not closed; sales reduce stock from that day | Owner picked "Gin kar departments ko transfer (Recommended)" — option description: "Lower Kitchen ki ginti, phir har cheez us department ko jo use istemal karta hai. Purana record rahega." |
| R-110 | A recipe names the **prepared item** that the Upper Kitchen makes (for example "1 dough ball"), not its raw materials; it is a WIP stock item. A department's recipe lists raw items only for what the department adds itself (toppings, oil, packing). | **CONFIRMED** (PKQ-25, 2026-12-10: the recipe names the prepared item) · DEFAULT (Master, from the recommendation): a WIP stock item (INV §9); raw items only for what the department adds itself | Owner picked "Tayyar cheez (Recommended)" — option description: "Jaise '1 dough ball'. Upper Kitchen batch banane par saada entry kare ('20 dough ball bane') aur department ko bheje." |
| R-111 | The Upper Kitchen records each batch it makes ("20 dough balls made") with a simple entry and sends it to the department. DEFAULT details: the WIP stock goes up at the Upper Kitchen location, then goes to the department location by an ordinary transfer; raw materials used in batches are not deducted by this entry and, until the Production module's batch recipes, show in the Upper Kitchen's count difference. Slice PRD-0. | **CONFIRMED** (PKQ-25 option text, 2026-12-10) · DEFAULT (Master: every detail of PRD-0) | PKQ-25 option description: "Jaise '1 dough ball'. Upper Kitchen batch banane par saada entry kare ('20 dough ball bane') aur department ko bheje." |

R-107 to R-111 are numbered after R-106 because they were added after B.9 was written.

**Design point for the Architect (not an owner question):** DEFAULT (Master): the department locations are new `KITCHEN`-type locations, which the Architect confirms (ADR-0019's kitchen rules then apply to them: approval items, kitchen freezers, the Owner / Manager rule for stock gains). Today a Kitchen user is linked to exactly one kitchen location (ADR-0019 D-02) and raises demands only for it. With several department locations the Architect decides, in POS-6's design (and PRD-0's for the Upper Kitchen → department transfer), who raises demands for a department location (one Kitchen user per department, or a Kitchen user linked to several locations), whether a `STATION` user ever needs a location link (DEFAULT: no, ADR-0023), and that Kitchen → Kitchen transfers (Upper Kitchen → department, Lower Kitchen → department on the first day) work under ADR-0016 / ADR-0019.

Why the double-counting risk is closed (R-80): the store sends stock by transfer, which is not consumption (INV-22), so the transfer only moves it. The sale deducts at the department location by recipe. The count finalised by a Manager or Owner (ADR-0019 D-04) writes only the difference, which is then wastage or shortage (R-86). A deal deducts only through its parts. PKQ-22 to PKQ-25 were answered on 2026-12-10 (R-107 to R-111); PKQ-26 (recipe changes after the first entry) is still open. The same idea protects purchases: if the purchaser's entry and the store receipt both counted, every purchase would appear twice (R-82).

### B.9 Purchaser (PUR-1, PUR-2)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-90 | New role Purchaser; he sees only the purchase orders assigned to him and their lines. | CONFIRMED | ADR-0020 D-05, 2026-12-09 |
| R-91 | ~~No stock is ever shown to him.~~ **Changed 2026-12-10:** he sees the current stock of the items on his assigned purchase orders. Permission `purchaser.stock.view` (requires `purchaser.po.view`), in the Purchaser role's starting set; an Owner can block it for one person (ADR-0015 per-user Block). Which figure: each STORE location's balance of that item (freezers under a store included) and their total, in the item's base unit, at the moment he reads; no kitchen or department balance, no movements, no values. | **CONFIRMED** (sees stock) · DEFAULT (Master: which figure, the permission and its default) | Owner 2026-12-10: "pucher app ma purchaser stock dekh saky". Changes ADR-0020 D-05 ("No stock is ever shown"); ADR-0020 update 2026-12-10 |
| R-92 | He sees prices: the last two purchase (receipt) prices of the item + pack with their dates. Permission `purchaser.price.view` (requires `purchaser.po.view`; ADR-0020 D-05 made prices a permission), now **in the Purchaser role's starting set**; an Owner can block it for one person. | **CONFIRMED** (sees price; it is a permission) · DEFAULT (Master: in the starting set) | Owner 2026-12-10: "price dekh saky ga"; ADR-0020 D-05 (2026-12-09) |
| R-93 | He records actual rate, quantity, shop / supplier and a photo of the bill. | CONFIRMED | Same |
| R-94 | The Store Keeper receives as today, counts and matches; differences are visible. The purchase is complete only at that receipt. | CONFIRMED | ADR-0020 D-05; confirmed again 2026-12-10: "phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga" |
| R-95 | An advance is recorded; each purchase is taken from it; at day end the balance is returned or the shortfall settled; a running account. | CONFIRMED | Same |
| R-96 | With `purchaser.price.view` he also sees the PO's estimated rate; without it, no rate or price of any kind. Without `purchaser.stock.view`, no stock figure of any kind. | DEFAULT | Reading of R-91, R-92 |
| R-97 | Who assigns: permission `po.assign`, starting roles Owner, Manager; only while the PO is open. | DEFAULT | — |
| R-98 | Several purchases per PO line are allowed (two shops). Quantity is in the PO line's pack. Only PO lines can be bought. Buying more than ordered is allowed and marked. | DEFAULT | ADR-0010 O-03 allows excess receiving |
| R-99 | A different brand or pack than the PO line: he writes a note; the store receives it by a direct receipt as today. | DEFAULT | ADR-0010 A-03 |
| R-100 | A purchase "on credit at the shop" does not reduce the advance. | DEFAULT | Supplier types CASH / CREDIT exist |
| R-101 | Used on the restaurant WiFi only, until the system is online (VPS). Until then the purchaser looks at his list before he leaves, takes the bill photo with the phone in the market, and enters the purchase on the WiFi when he is back. When the VPS comes, the same app works live from the market (no rebuild). | **CONFIRMED** (PKQ-12, 2026-12-11) · DEFAULT (Master: "no rebuild", ADR-0022 D-02) | Owner picked "Haan, filhal yehi (Recommended)" — option description: "VPS aane par wahi app bazaar se live chalegi." ADR-0022 D-01 |
| R-102 | The shop may differ from the PO's supplier. He chooses it from the list, or types its name if it is not in the list; a Manager adds it to the list later. The Store's receipt stays under the PO's supplier. | **CONFIRMED** (PKQ-13, 2026-12-11) · DEFAULT (Master: the list is the active supplier names, Inventory read contract (3); a typed name is kept on the purchase as `shop_name`; the Manager adds a supplier through the existing supplier screen and permission, not from the phone; an Owner may do the same) | Owner picked "List se chune ya naam likhe (Recommended)" — option description: "List mein na ho to naam likhe; Manager baad mein list mein daal de. Store ki receiving PO ke supplier par hi rahe." ADR-0010 A-04 unchanged |
| R-103 | The bill photo is required. If the shop gives no bill: he ticks "Bill nahi mila" and writes the reason; such an entry shows separately to the Manager. | **CONFIRMED** (PKQ-14, 2026-12-11) · DEFAULT (Master: without a photo and without the tick the purchase is refused; the reason is required with the tick; "separately" = a "No bill" mark and filter on the purchases that `purchaser.purchase.view_all` holders see (Owner, Manager)) | Owner picked "Lazmi; na ho to wajah (Recommended)" — option description: "'Bill nahi mila' tick aur wajah; aisi entry Manager ko alag nazar aaye." |
| R-104 | Who gives the advance and from where; other expenses from it. | **OPEN PKQ-15** | — |
| R-105 | What a difference between purchaser and store does. | **OPEN PKQ-16** | — |
| R-106 | The store's receipt form starts filled with the purchaser's quantity and rate; the Store Keeper changes what he counts. | DEFAULT | Same idea as the transfer receive form the owner chose (ADR-0016 D-03). The stricter choice is a blind receipt (the Store Keeper does not see the purchaser's figures); the owner may pick it. |

### B.10 Open questions, grouped by the slice they block

The question text is in Roman Urdu for the owner; the Master may reword it. PKQ-01, PKQ-03 and PKQ-04 (needed before POS-1 and POS-2) were answered on 2026-12-10, and so were PKQ-17 to PKQ-25 (stock from sales, department locations, Upper Kitchen items). PKQ-05, PKQ-12 to PKQ-14 and the new POS questions PKQ-27 to PKQ-31 were answered on 2026-12-11, and later the same day PKQ-06 to PKQ-08 and the station-login risk. Open: PKQ-02 (still needed for the menu import only), PKQ-10, PKQ-11, PKQ-15, PKQ-16, PKQ-26. The credit questions PKQ-32 to PKQ-34, asked after PKQ-08, were answered the same day at about 14:10. PKQ-35 to PKQ-38 (four POS-3 details the contract had left as DEFAULT) were answered the same day at about 14:30. PKQ-09 (a, b) and the new POS-4 questions PKQ-39 and PKQ-40 were answered on 2026-12-12 at about 14:30; the POS-4 contract raised PKQ-41 and PKQ-42, which the owner answered later the same day in a second question form together with the new PKQ-43 (table below).

**Answered 2026-12-10** (exact words; the question, the option he picked and that option's description line, as the question form showed them; PKQ-01 was a question with a typed answer). Only the question, the picked option and its description are CONFIRMED; everything else in the Effect column is marked DEFAULT:

| ID | Asked | Owner's answer | Effect |
|---|---|---|---|
| **PKQ-01** (with PKQ-17 and the R-81 recommendation) | "POS aur Purchaser app Store ka data sirf parhen, aur stock sirf Store Keeper ki receiving (aur transfer/ginti) se badle — bikri se abhi stock kam na ho (recipes aane tak). Manzoor?" | He did **not** pick the recommendation: "Pos say jab order punch ho jay aor kitchen say serve ho jay to woh product Kam ho jay aor pucher app ma purchaser stock dekh saky aor price dekh saky ga aor ao Jo Jo purchers khreday gay woh app ma add kr day ga phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga" | (a) A sale reduces stock: R-80, R-83 to R-89, slices RCP-1 and POS-6. (b) The purchaser sees stock and prices: R-91, R-92, R-96; ADR-0020 update. (c) The purchase is complete only at the Store Keeper's receipt: R-82, R-94 CONFIRMED. (d) Boundary: approved with these changes (Master's reading: he objected only to "no stock from sales" and "no stock for the purchaser", not to separate POS / Purchaser data or to Inventory owning stock); recorded in MODULE-BOUNDARIES.md (C.0.1) |
| **PKQ-03** | "Kitchen ke har department ki screen ka apna 'screen login' ho (sirf apne orders dekhe aur Tayyar dabaye; paise/manzoori ka koi kaam nahi)? Pehle faisla tha ke har bande ka apna login ho; yeh sirf in screens ke liye chhoot hogi." | "Haan, screen login (Recommended)" — option description: "Har Tayyar par screen ka naam record." | R-24 CONFIRMED (the screen name recorded on every Ready: from the option description); [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md) D-01 |
| **PKQ-04** | "Kitchen ki department screens poora din login rahen? (Abhi 30 minute bekaar rehne par logout hota hai, jo in screens ko band kar dega.)" | "Haan, sirf in screens ke liye (Recommended)" — option description: "Din band hone par ya Owner ke 'End session' se logout." | R-25 CONFIRMED (logout at day close or by the Owner's "End session": from the option description); ADR-0023 D-02 (the 16-hour maximum is DEFAULT). **Changed 2026-12-11 by PKQ-29:** no logout at day close and no 16-hour maximum |
| **PKQ-17** | (text below, kept) | Answered through PKQ-01 above and PKQ-18 to PKQ-21: stock from sales starts with recipes for all items, before the trial | R-81 replaced |
| **PKQ-18** | "Order serve hone par kis jagah ka stock kam ho?" | "Har department ki apni jagah" — option description: "Pizza, biryani, juice wagera ki alag alag stock jagah." Not picked: "Lower Kitchen ka (Recommended)" ("Store maal Lower Kitchen ko transfer karta hai; wahin se bikta hai."), "Seedha Store ka" | R-83 |
| **PKQ-19** | "Recipes abhi nahi bani. Shuru mein kin cheezon ka stock bikri se kam ho?" | "Sab items, recipe abhi banayen" — option description: "Har menu item ke saamaan ki miqdar pehle likhni hogi; trial der se." Not picked: "Pehle seedhi bikne wali (Recommended)" | R-84; slice RCP-1 |
| **PKQ-20** | "System mein 'serve ho gaya' kab mana jaye?" | "Department 'Tayyar' dabaye (Recommended)" — option description: "Kitchen screen par Ready dabate hi stock kam." | R-85 |
| **PKQ-21** | "Jab bikri se stock kam hoga, to Lower Kitchen ki rozana ginti ka farq sirf zaya/kami (wastage) dikhayega. Theek hai?" | "Haan, theek (Recommended)" — option description: "Ek cheez do dafa nahi katay gi." | R-86 |
| **PKQ-22** | "Har department ki apni stock jagah hogi. Store se maal kaise pohanche?" | "Store se seedha department (Recommended)" — option description: "Store → Pizza. Ek hi entry; tel/piyaz jaise saanjhi cheezen har department ko uske hisse ke mutabiq." | R-107. CONFIRMED: Store → department location directly, one entry; shared items such as oil / onion go to each department by its share. DEFAULT (Master, from the recommendation): demands are raised for the department location (ADR-0019) |
| **PKQ-23** | "Kya har department ki jagah ki ginti bhi roz ho, jaise aaj Lower Kitchen ki hoti hai?" | "Haan, roz din band par (Recommended)" — option description: "Bina system ka stock dekhe ginti; Manager/Owner farq final kare. Yehi farq wastage." | R-108, R-86. CONFIRMED: counted every day at day close, blind; Manager / Owner finalise the difference; that difference is wastage. DEFAULT (Master, from the recommendation): who counts (the department's person or the Store Keeper); the finalising uses the ADR-0019 D-04 count flow |
| **PKQ-24** | "Jis din department ki jagahen shuru hon, us din Lower Kitchen mein jo maal para hai uska kya karen?" | "Gin kar departments ko transfer (Recommended)" — option description: "Lower Kitchen ki ginti, phir har cheez us department ko jo use istemal karta hai. Purana record rahega." | R-109. CONFIRMED: count the Lower Kitchen, then transfer each item to the department that uses it; old records stay. DEFAULT (Master, from the recommendation): the Lower Kitchen location is not closed; sales reduce stock from that day |
| **PKQ-25** | "Upper Kitchen jo cheezen pehle tayyar karta hai (dough, gravy, marinated chicken): recipe mein kya likha jaye?" | "Tayyar cheez (Recommended)" — option description: "Jaise '1 dough ball'. Upper Kitchen batch banane par saada entry kare ('20 dough ball bane') aur department ko bheje." | R-110, R-111. CONFIRMED: the recipe names the prepared item (e.g. "1 dough ball"); the Upper Kitchen makes a simple entry for each batch ("20 dough ball bane") and sends it to the department (slice PRD-0; its details DEFAULT). DEFAULT (Master, from the recommendation): the prepared item is a WIP stock item (INV §9); a department's recipe lists raw items only for what it adds itself |
| WiFi (no number) | "customers aur staff ka WiFi alag hai ya ek hi?" | "Customers ko WiFi nahi dete" | D.3, D.4; ADR-0022 update. The owner's acceptance of the plain-HTTP risk is still pending |

**Answered 2026-12-11** (question form; exact words, recorded the same way: the question, the option he picked and that option's description line; where he typed his own answer (PKQ-05, PKQ-29, PKQ-30) or did not pick the recommendation (PKQ-28), the options shown are given too). PKQ-27 to PKQ-31 were asked for the first time in this form (POS-2, POS-3 and POS-5 decisions). Only these texts are CONFIRMED; everything else in the Effect column is DEFAULT (Master):

| ID | Asked | Owner's answer | Effect |
|---|---|---|---|
| **PKQ-05** | "Payment kab li jaye?" Options shown: (1) "Takeaway pehle, dine-in aakhir mein (Recommended)" — description: "Takeaway: pehle payment phir kitchen. Dine-in: pehle kitchen, payment aakhir mein. Delivery: rider baad mein payment kare."; (2) "Har order: pehle payment"; (3) "Har order: kitchen pehle, payment baad" | He typed his own answer: "1 aor 2 both . Single button pr payment bhe ho jay aor order bhe" | R-43, POS-3. CONFIRMED: one button takes the payment and sends the order together ("Pay & Send"); option 1 and option 2 both, so dine-in and delivery may still be sent first and paid later. Master's reading: both ways are available on every order. DEFAULT (Master, beyond his words): takeaway uses Pay & Send by default; "Send without payment" for takeaway is allowed and shows on the unpaid list; a delivery paid before handover adds nothing to the rider's outstanding |
| **PKQ-12** | "Server abhi sirf restaurant ke andar chalta hai, is liye Purchaser app bazaar mein nahi chalegi jab tak system online (VPS) na ho. Filhal purchaser jane se pehle list dekhe, bazaar mein bill ki photo phone se le, aur wapas aa kar WiFi par entry kare. Theek hai?" | "Haan, filhal yehi (Recommended)" — option description: "VPS aane par wahi app bazaar se live chalegi." | R-101 CONFIRMED. PUR-1 unchanged (use in the market without the restaurant WiFi stays out of scope until hosting) |
| **PKQ-13** | "Purchaser jis dukaan se khareede woh PO ke supplier se alag ho sakti hai? Dukaan kaise likhe?" | "List se chune ya naam likhe (Recommended)" — option description: "List mein na ho to naam likhe; Manager baad mein list mein daal de. Store ki receiving PO ke supplier par hi rahe." | R-102 CONFIRMED (shop from the list or typed; Manager adds it to the list later; the Store's receipt stays under the PO's supplier, ADR-0010 A-04 unchanged). DEFAULT (Master): the list and the typed name as in R-102 |
| **PKQ-14** | "Bill ki photo lazmi ho? Dukaandar bill na de to?" | "Lazmi; na ho to wajah (Recommended)" — option description: "'Bill nahi mila' tick aur wajah; aisi entry Manager ko alag nazar aaye." | R-103 CONFIRMED (photo required; "Bill nahi mila" tick with a reason; shown separately to the Manager). DEFAULT (Master): how "separately" is shown, as in R-103 |
| **PKQ-27** (POS-3) | "Takeaway ka bill pehle hi pay ho chuka hai aur customer ek cheez aur mangta hai. Kya karein?" | "Naya chhota order banayein (Recommended)" — option description: "Paid bill kabhi nahi badalta; naya token, naya bill." | R-49 CONFIRMED; R-37 limited to unpaid orders; A.3 point 9. POS-3 acceptance 6 (no item added to a paid order) stands. DEFAULT (Master): the same for every order type whose bill is paid |
| **PKQ-28** (POS-2 permission, POS-5 day close) | "Din band (Day close) kaun kar sake? Din band par saari kitchen screens logout hongi, phir agle din Manager har screen dobara login karega." Options: "Owner aur Manager (Recommended)" — description: "Owner chahe to Cashier ko bhi ijazat de sake. Jab tak koi order khula ho, din band na ho."; "Cashier bhi" | "Cashier bhi" (not the recommendation) | R-75: Owner, Manager and Cashier may close the day (CONFIRMED). The question's "saari kitchen screens logout hongi" no longer applies: PKQ-29. DEFAULT (Master): `pos.day.manage` (start and close) in the Cashier's starting set; the refusal checks of R-75 stay DEFAULT (the "jab tak koi order khula ho" text belonged to the option he did not pick) |
| **PKQ-29** (POS-2, ADR-0023) | "Kitchen screens khud kisi waqt (maslan raat 4 baje) logout hon, ya sirf din band karne par?" Options: "Sirf din band par (Recommended)" — description: "Ya Owner 'End session' kare. Phir bhi 16 ghante baad khud logout."; "Mukarrar waqt par bhi" — description: "Aap waqt batayen." Follow-up question: "Aap ne kaha kitchen screens khud logout karein, khud ba khud na ho. To kya din band (Day close) karne par bhi screens login hi rahen?" | He typed: "Log out khod kren khobakhod na ho". Follow-up: picked "Haan, login rahen (Recommended)" — option description: "Sirf screen khud logout kare ya Owner 'End session' kare. Password badalne ya user band karne par logout hoga." | R-25 CONFIRMED: no automatic logout (no idle limit, no maximum time, not at day close); ends on the screen's own logout, an Owner's "End session", a password change or reset, or deactivation. Replaces the PKQ-04 option text "Din band hone par … logout" and the 16-hour DEFAULT. DEFAULT (Master / Security): a role or department change also ends it; a new login of the same `STATION` user ends its other sessions. ADR-0023 and ADR-0014 updates 2026-12-11; risk in D.5 |
| **PKQ-30** (POS-2) | "Kitchen ki screen par delivery/takeaway customer ka naam dikhe?" Options: "Nahi, sirf token/table (Recommended)" — description: "Phone aur address kabhi nahi."; "Haan, naam dikhe" — description: "Phone aur address phir bhi nahi." | He typed: "Token number aor delivery/takeaway/tlab jis trha ka order ho woh dikhy die in dikhy" | R-112. CONFIRMED: the ticket shows the token number and the order type. Master's reading: Delivery / Takeaway / Dine-in, dine-in with its table; no customer name, phone or address. DEFAULT (Master, 2026-12-11, replacing "every order type gets a token"): dine-in shows the table and gets no token (R-35) |
| **PKQ-31** (POS-2, POS-6) | "Agar kitchen ne 'Tayyar' nahi dabaya aur cashier order customer ko de de, to kya ho?" | "Cashier confirm kar ke de sake (Recommended)" — option description: "Woh cheezen tab 'Tayyar' maani jayengi; record mein cashier ka naam. Stock bhi tab kam hoga." | R-39 CONFIRMED, R-85, R-24. DEFAULT (Master): the details in R-39 |

**Answered 2026-12-11, 13:55 Asia/Karachi** (second question form of the day; exact words: the question, every option shown with its description, and the option he picked or the words he typed). Only these texts are CONFIRMED; everything else in the Effect column is DEFAULT (Master):

| ID | Asked | Owner's answer | Effect |
|---|---|---|---|
| **Station login risk** (follows PKQ-29; POS-2 merge, ADR-0023) | "Kitchen screens khud logout nahi hoti. Agar kisi screen ka password chori ho jaye to woh login tab tak chalega jab tak koi band na kare (sirf us department ke orders dekhna aur Tayyar dabana; paise/qeemat/customer nahi). Naya login hote hi purana band ho jata hai. Yeh khatra qubool hai?" Options: "Haan, qubool hai" — description: "POS-2 main mein ja sakega."; "Nahi, roz raat logout ho" — description: "Mukarrar waqt par khud logout; agle din Manager login kare." | "Haan, qubool hai" — option description: "POS-2 main mein ja sakega." | ACCEPTED: the risk that a station login never expires (R-25). D.1 row 4a given; D.5; ADR-0023 "Update 2026-12-11 (2)"; ADR-0014 note. The POS-2 merge still needs QA and Security / Review on its final commit (the design review of the revised contract was PASS WITH NOTES) (AGENTS.md). DEFAULT (Master / Security, unchanged): a new login of the same station user ends its other sessions (stated in the question he accepted). **Not covered:** the plain-HTTP acceptance (ADR-0022) stays pending |
| **PKQ-06** (POS-3) | "Cashier ki shift: (a) shuru mein drawer mein khula cash (float) cashier likhe; (b) drawer se kharcha/cash nikle to wajah ke saath record ho; (c) shift band par cashier bina system ka hisaab dekhe cash gine, aur Manager/Owner farq dekh kar shift band kare. Theek hai?" Options: "Haan, aisa hi (Recommended)" — description: "Farq (kam/zyada) record mein rahega."; "Cashier khud shift band kare" — description: "Hisaab dekh kar; Manager baad mein dekhe." | "Cashier khud shift band kare" (not the recommendation) — option description: "Hisaab dekh kar; Manager baad mein dekhe." | R-51. CONFIRMED: the cashier closes his own shift, seeing the system's figures (not blind); the Manager looks at it later. DEFAULT (Master): (a) float typed by the cashier and (b) cash in / out with a reason were in the question but not answered separately; the short / excess is recorded (that text belonged to the option he did not pick); the review mark and closing a shift left open (R-51). R-75: a cashier can now close the night alone. POS-3 changed (no blind count, no "cannot close own shift") |
| **PKQ-07** (POS-3) | "Aaj ke bill par tax (GST) likha hota hai?" Options: "Nahi, tax line nahi (Recommended)" — description: "Setting rahegi; baad mein consultant se pooch kar laga sakte hain."; "Haan, qeemat mein shamil"; "Haan, upar se lagta hai" — description: "Percent batayen." | He typed: "Tax abhi ni ha magr bad ma lagna ga" | R-45. CONFIRMED: no tax now; tax will be added later. DEFAULT (Master): POS-3 builds the tax setting, off, with both modes, so it can be switched on later without a rebuild. Open later (before tax is switched on): rate, inside the price or on top, and the authority (PQ-15) |
| **PKQ-08** (POS-3) | "Udhaar (credit) wala bill kaise bane?" Options: "Manager/Owner ki ijazat se (Recommended)" — description: "Payment 'Udhaar': customer ka naam aur number lazmi; din ki report mein list; wasooli baad mein Recovery app se."; "Cashier khud de sake" — description: "Naam aur number phir bhi lazmi."; "Abhi udhaar nahi" | He typed: "Jis customer ko allow ho ga Sirf usi ko udhar dia ja saky ga us ki limit k mutabiq" | R-47. CONFIRMED: credit only to customers who are allowed credit, and only within each customer's limit. DEFAULT (Master): customer list with "credit allowed" and a limit set by Owner / Manager (`customer.credit.manage`); the cashier picks an allowed customer; refused when outstanding + bill > limit (replaced by PKQ-32 below: allowed with Owner / Manager approval); no per-bill approval inside the limit; outstanding shown; listed in the day report; collection later (Recovery app; until then at the POS, PKQ-34 below); POS owns the credit accounts until a Recovery / Finance module exists (C.0.1, MODULE-BOUNDARIES). New questions PKQ-32 to PKQ-34 |

**Answered 2026-12-11, about 14:10 Asia/Karachi** (question form; the credit questions that followed PKQ-08; exact words: the question, every option shown with its description, and the option he picked). Only these texts are CONFIRMED; everything else in the Effect column is DEFAULT (Master):

| ID | Asked | Owner's answer | Effect |
|---|---|---|---|
| **PKQ-32** (POS-3) | "Udhaar customer ka baqaya + naya bill us ki had (limit) se zyada ho jaye to kya ho?" Options: "Bill na bane (Recommended)" — description: "Cashier ko baqaya aur had nazar aaye; pehle wasooli ho ya Owner had barhaye."; "Owner/Manager ijazat se ban sake" — description: "Phone par Approve wali notification jayegi." | "Owner/Manager ijazat se ban sake" (not the recommendation) — option description: "Phone par Approve wali notification jayegi." | R-47. CONFIRMED: an over-limit credit bill can be made with an Owner's or Manager's approval; the request reaches them as an Approve notification (the approval notifications of ADR-0020 D-03 / P1). Replaces the DEFAULT "refused over the limit". DEFAULT (Master): the bill waits and is not paid as credit until approved; the cashier may withdraw and take cash or card; one approval does not raise the limit; audited; new event `pos.credit_approval_needed` and permission `pos.credit.approve` (Owner, Manager). On the restaurant PC server the notification reaches an open ERP on the network; push to a locked phone after the move online (R-72) |
| **PKQ-33** (POS-3) | "Kis customer ko udhaar milega aur us ki had kitni ho, yeh kaun set kare?" Options: "Owner aur Manager (Recommended)" — description: "Har tabdeeli ka record; Owner kisi Manager se yeh ikhtiyar hata sake."; "Sirf Owner" | "Owner aur Manager (Recommended)" — option description: "Har tabdeeli ka record; Owner kisi Manager se yeh ikhtiyar hata sake." | R-47. CONFIRMED: Owner and Manager decide who gets credit and set the limits; every change is recorded; an Owner can take this right from a Manager. DEFAULT (Master): permission `customer.credit.manage` (starting roles Owner, Manager; blocked per person on the matrix, ADR-0015) |
| **PKQ-34** (POS-3, before the trial) | "Jab tak Recovery app nahi banti, udhaar wala customer paise wapas de to kahan likha jaye? Aur purana udhaar (register/Candela) ERP mein shuru ka baqaya ban kar aaye?" Options: "POS par wasooli + purana baqaya (Recommended)" — description: "Jis cashier ne paise liye us ke khate mein; trial se pehle Owner/Manager har customer ka purana baqaya aik dafa likhen."; "POS par wasooli, purana nahi" — description: "Udhaar ERP mein naye sire se shuru."; "Recovery app ka intezar" | "POS par wasooli + purana baqaya (Recommended)" — option description: "Jis cashier ne paise liye us ke khate mein; trial se pehle Owner/Manager har customer ka purana baqaya aik dafa likhen." | R-47. CONFIRMED: credit collection at the POS, into the account of the cashier who took the money; before the trial an Owner / Manager enters each customer's old balance once. PQ-28 answered. DEFAULT (Master): built in POS-3 next to the customer ledger (not POS-4); `pos.credit.collect` in the Cashier's starting set; one OPENING entry per customer, a correction is a linked entry with a reason; the Recovery app takes these accounts over later |

**Answered 2026-12-11, about 14:30 Asia/Karachi** (question form; four POS-3 points the detailed design had left as DEFAULT: contract [pos-3-contract.md](pos-3-contract.md) O-3, O-4, O-6, O-8; exact words: the question, every option shown with its description, and the option he picked). Only these texts are CONFIRMED; everything else in the Effect column is DEFAULT (Master):

| ID | Asked | Owner's answer | Effect |
|---|---|---|---|
| **PKQ-35** (POS-3; contract O-3) | "Udhaar had se zyada ho aur manzoori ka intezar ho, to kya kitchen order banana shuru kar de?" Options: "Haan, kitchen shuru kare (Recommended)" — description: "Customer intezar na kare; manzoori na mile to cashier cash/card le."; "Nahi, manzoori ke baad" — description: "Order kitchen ko tab jaye jab Owner/Manager Approve kare." | "Haan, kitchen shuru kare (Recommended)" — option description: "Customer intezar na kare; manzoori na mile to cashier cash/card le." | R-47. CONFIRMED: while an over-limit credit approval waits, the order goes to the kitchen at once (Pay & Send with "Ask for approval" sends the tickets); if the approval is not given, the cashier takes cash or card. DEFAULT (Master): the order shows "Waiting for approval" until decided; a cash part of the plan is kept aside by the cashier and given back on Reject |
| **PKQ-36** (POS-3; contract O-4) | "Shift band karte waqt cash mein farq (kam/zyada) ho to cashier ko wajah likhna lazmi ho?" Options: "Haan, lazmi (Recommended)" — description: "Manager baad mein dekhe."; "Nahi" | "Haan, lazmi (Recommended)" — option description: "Manager baad mein dekhe." | R-51. CONFIRMED: closing a shift with a cash difference (short or excess) needs the cashier's reason; the Manager looks at it later. DEFAULT (Master): no notification of a difference; the "Not reviewed" list shows the difference, the reason and the shift's cash-out total |
| **PKQ-37** (POS-3; contract O-6) | "Bill ka total poore rupay mein gol (round) ho? Maslan 1,234.50 → 1,235" Options: "Nahi, jaisa bane (Recommended)" — description: "Abhi tax nahi, qeematein poore rupay mein hain."; "Haan, poore rupay" | "Nahi, jaisa bane (Recommended)" — option description: "Abhi tax nahi, qeematein poore rupay mein hain." | R-45. CONFIRMED: the bill total is not rounded to whole rupees |
| **PKQ-38** (POS-3; contract O-8) | "Udhaar wala customer apne baqaye se zyada paise de de (advance) to?" Options: "Qabool na ho (Recommended)" — description: "Sirf baqaya tak wasooli; advance ka hisaab baad mein."; "Advance ban jaye" — description: "Agle udhaar se kat jaye." | "Advance ban jaye" (not the recommendation) — option description: "Agle udhaar se kat jaye." | R-47. CONFIRMED: a collection above the outstanding is accepted; the customer's balance goes below zero (an advance), and his next credit bills use the advance first. Replaces the DEFAULT "a collection above the outstanding is refused". DEFAULT (Master): the outstanding shows 0 with "advance Rs X"; the limit check uses the balance, so an advance adds to what he can take on credit; the advance appears in the reports; an advance only for an active customer allowed credit (a collection needs a credit customer); paying an advance back in cash is not built in POS-3 |

**Answered 2026-12-12, about 14:30 Asia/Karachi** (question form; POS-4: PKQ-09 in two parts and the new questions PKQ-39 and PKQ-40; exact words: the question, every option shown with its description, and the option he picked or the words he typed). Only these texts are CONFIRMED; everything else in the Effect column is DEFAULT (Master):

| ID | Asked | Owner's answer | Effect |
|---|---|---|---|
| **PKQ-09a** (POS-4) | "Rider ko delivery par jate waqt khula (change) diya jata hai?" Options: "Haan, cashier ke khate se (Recommended)" — description: "Jis cashier ne diya us ke drawer se cash-out; rider ke baqaye mein jur jaye; wapsi par hisaab."; "Nahi, rider apna khula rakhta hai" | "Haan, cashier ke khate se (Recommended)" — option description: "Jis cashier ne diya us ke drawer se cash-out; rider ke baqaye mein jur jaye; wapsi par hisaab." | R-67 (a). CONFIRMED: change given to a rider leaves the giving cashier's drawer as a cash out, is added to what the rider owes, and is settled when he comes back. DEFAULT (Master): given only with a hand-over (the change amount on the rider slip), never more than the drawer; a cash-entry kind RIDER_CHANGE in the giver's shift; settled on the rider receipt together with his bills (netted; PKQ-42 asked; answered later the same day: confirmed), into the receiving cashier's shift (RIDER_CHANGE_BACK) |
| **PKQ-09b** (POS-4) | "Delivery charge lagta hai?" Options: "Abhi nahi, setting rahe (Recommended)" — description: "Setting mein raqam 0; baad mein laga sakte hain."; "Haan, fixed raqam" — description: "Raqam batayen."; "Haan, area ke hisaab se" | "Haan, area ke hisaab se" (not the recommendation) | R-67 (b), R-69. CONFIRMED: a delivery charge is taken, and it depends on the delivery area. DEFAULT (Master): delivery areas with a charge each (Owner / Manager); the cashier picks the area on every delivery order; the charge is a separate "Delivery charge" line on the bill (not a menu item, no kitchen ticket), in the tax base when tax is on; the order keeps the charge of the moment it was taken (a later change of the area's charge does not change it); the cashier cannot change it on one order (PKQ-41 asked; answered later the same day: he may, with a reason) |
| **PKQ-39** (POS-4) | "Rider ki list (naam, phone) kaun banaye aur rider kaun assign kare?" Options: "List Owner/Manager, assign cashier (Recommended)" — description: "Rider login nahi karta; cashier handover par rider chune."; "Sab cashier list bhi bana sakein" | "List Owner/Manager, assign cashier (Recommended)" — option description: "Rider login nahi karta; cashier handover par rider chune." | R-63. CONFIRMED: Owner / Manager keep the riders list (name, phone); the cashier picks the rider at hand-over; the rider does not log in. DEFAULT (Master): permissions `pos.rider.manage` (Owner, Manager; also the delivery areas), `pos.delivery.handover` and `pos.rider.receive` (Owner, Manager, Cashier); a rider is never deleted, only switched off |
| **PKQ-40** (POS-4) | "Rider kitni der tak paise wapas na laye to Manager ko notification jaye?" Options: "1 ghante baad (Recommended)" — description: "Setting se badal saken."; "2 ghante baad"; "Notification nahi, sirf list" | He typed: "har erea ka time alag hota ha to usi hissab say wapisi ka time setup ho ga" | R-69. CONFIRMED: each delivery area has its own expected return time, and the late alert uses that area's time. DEFAULT (Master): the alert goes to Owner / Manager (holders of `pos.rider.alert`) as an INFO notification (not an approval) when a hand-over is still OUT after its area's time, once per hand-over; the time is set per area by Owner / Manager (5 … 720 minutes) and the hand-over keeps the time of its moment; the late riders also show in red on every POS and in the outstanding list |

**Answered 2026-12-12, second question form** (POS-4: PKQ-41 and PKQ-42, raised by the POS-4 contract, and the new PKQ-43; exact words: the question, every option shown with its description, and the option he picked). Only these texts are CONFIRMED; everything else in the Effect column is DEFAULT (Master):

| ID | Asked | Owner's answer | Effect |
|---|---|---|---|
| **PKQ-41** (POS-4) | "Delivery charge area se khud lag jata hai. Kya cashier kisi aik order par delivery charge badal ya hata sake (maslan qareeb ka ghar ya purana customer)?" Options: "Nahi, cashier na badle (Recommended)" — description: "Ghalat area ho to order cancel/naya; kam karna ho to Manager discount de (record ke saath)."; "Haan, cashier badal sake" — description: "Wajah likh kar, record ke saath." | "Haan, cashier badal sake" (not the recommendation) — option description: "Wajah likh kar, record ke saath." | R-67 (b). CONFIRMED: the cashier may change or remove the delivery charge on one order, with a reason, recorded. Replaces the DEFAULT "the cashier cannot change it". DEFAULT (Master): only while the order is unpaid and not handed over; the new charge is between 0 and the area's charge (no raising); reason required, 3 – 200 characters; audited (old, new, by, reason); the bill / receipt shows "Delivery charge (changed)"; new permission `pos.delivery.charge.edit` in the Cashier's starting set, so the Owner can take it away per person; the POS-5 reports list the changes ([pos-4-contract.md](pos-4-contract.md) 5.6, 6.4.1) |
| **PKQ-42** (POS-4) | "Rider wapas aa kar paise de to jo khula (change) us ko diya tha, woh usi raseed mein bills ke saath hisaab ho, ya alag se?" Options: "Aik hi raseed mein (Recommended)" — description: "Cashier chahe to rider ke paas rehne de (agle trip ke liye), lekin din band se pehle wapas ho."; "Alag se wapas" | "Aik hi raseed mein (Recommended)" — option description: "Cashier chahe to rider ke paas rehne de (agle trip ke liye), lekin din band se pehle wapas ho." | R-67 (a). CONFIRMED as designed: the change is counted back on the same rider receipt as his bills; the cashier may leave it with the rider for his next trip. The description's "din band se pehle wapas ho" is changed by PKQ-43 (the change may carry over a day close that a Manager / Owner confirms) |
| **PKQ-43** (POS-4, new) | "Agar koi rider raat ko wapas na aaye (ya apne paas khula rakh le), to din band kaise ho?" Options: "Manager din band kar sake (Recommended)" — description: "Rider ka baqaya agle din chala jaye aur list mein nazar aaye; rider jis din paise laye usi din wasool."; "Jab tak rider na aaye, din band na ho" | "Manager din band kar sake (Recommended)" — option description: "Rider ka baqaya agle din chala jaye aur list mein nazar aaye; rider jis din paise laye usi din wasool." | R-66, R-75. CONFIRMED: a Manager / Owner can close the day while orders are out with a rider or his change is not back; the rider's outstanding carries to the next day and shows in the list; money the rider brings later is received on that day, into that day's receiving shift. Replaces the Master's DEFAULT "no day close while a rider is out". DEFAULT (Master): a Cashier cannot close the day in that case — it needs Manager / Owner (`pos.day.close.override`) with a confirmation listing the riders; audited; carried hand-overs keep their original order and day; the overdue alert still fires; the bill is written in the receiving day's shift; an order of a closed day is paid only through the rider receipt of an order out with a rider — ordinary pay later of a closed-day order stays refused (POS-3 `ORDER_DAY_CLOSED`) ([pos-4-contract.md](pos-4-contract.md) 10.2, 6.10) |

**All questions** (answered ones struck through; the others are open). Struck-through rows keep the plan's draft wording and recommendation; what the owner was actually shown is in the Answered table above.

| ID | Blocks | Question for the owner | Recommendation |
|---|---|---|---|
| ~~PKQ-01~~ | — | Answered 2026-12-10 (above). Asked before as: POS aur Purchaser app apna data alag rakhenge; Store (Inventory) ka data sirf parhenge, badlenge nahi — stock sirf Store Keeper ki receiving se badlega. Kya ye taqseem (Part C.0.1) aur Store module ki hadd (Q-025) manzoor hai? | — |
| **PKQ-02** | POS-1 (menu import only; the setup screens can be built without it) | Menu ki list kis software se niklegi (Candela ya Mahir), kaun nikalega, aur file kab milegi? | Jis software pe aaj bill bante hain usi se Excel / CSV; file Master ko den. Menu import hoga, haath se type nahi. The file also shows which items have sizes, add-ons and deals. |
| ~~PKQ-03~~ | — (answered 2026-12-10) | Pehle faisla tha ke har banda apna login rakhe, shared login nahi. Kitchen ke har department ki screen ke liye aik "screen login" theek hai jo sirf apne department ke order dekhe aur Ready dabaye — paise, discount, approval, stock kuch nahi? | Haan. Har screen ka apna login; POS pe har cashier ka apna login. Recorded as a new ADR that narrows ADR-0005 for department screens only. |
| ~~PKQ-04~~ | — (answered 2026-12-10) | Aap ne kaha tha 30 minute baad khud logout ho (kitchen tablets samet). Department ki screen 30 minute khali rahe to logout ho kar order dikhana band kar degi. Kya sirf ye screens poora din login rahen? Owner Users se kisi bhi waqt band kar sake. | Haan, sirf department screens (they can do no money work). POS cashiers keep the 30-minute rule. The exact hours are the owner's; recorded as an ADR-0014 update. |
| ~~PKQ-05~~ | — (answered 2026-12-11, table above) | Takeaway order kitchen ko payment se pehle jaye ya baad mein? Dine-in aur delivery mein? | Takeaway: pehle payment phir kitchen (aik button "Pay & Send"). Dine-in: pehle kitchen, payment aakhir mein. Delivery: rider baad mein payment kare. |
| ~~PKQ-06~~ | — (answered 2026-12-11, table above) | Shift: (a) shuru mein drawer mein khula cash (float) hota hai? (b) drawer se kharcha / cash nikalta hai — kis ki ijazat se? (c) shift band karte waqt cashier system ka hisaab dekhe ya bina dekhe gine, aur farq dekh kar kaun band kare? | (a) Float cashier likhe. (b) Cash in / out wajah ke saath record ho. (c) Cashier bina dekhe gine; Manager / Owner farq dekh kar band kare. |
| ~~PKQ-07~~ | — (answered 2026-12-11, table above) | Aaj ke bill pe tax likha hota hai? Qeemat mein shamil ya upar se, kitne percent, card aur cash pe alag? | Trial mein aaj ke bill jaisa (setting; default: no tax line). Tax idaray se connection baad mein; consultant se pooch kar go-live se pehle. |
| ~~PKQ-08~~ | — (answered 2026-12-11, table above) | Trial ke dauran udhaar wala bill kaise bane? | Payment ka tareeqa "Udhaar": customer ka naam aur number lazmi, sirf Manager / Owner ki ijazat se, din ki report mein list. Baqaya aur wasooli baad mein Recovery app mein. |
| ~~PKQ-09~~ | — (answered 2026-12-12, about 14:30, table above) | (a) Rider ko jate waqt khula (change) diya jata hai — kis POS se? (b) Delivery charge lagta hai — kitna? | (a) Diya jata hai to us cashier ke khate se rider ke naam likha jaye aur uske baqaye mein shamil ho. (b) Aik fixed raqam setting mein (shuru mein 0). The owner picked (a) "Haan, cashier ke khate se" and (b) "Haan, area ke hisaab se" |
| PKQ-10 | POS-5 | Manager khud counter pe ho to discount / cancel bina kisi doosre ki approval ke kar sake? | Haan, wajah likh kar, record ke saath. Cashier hamesha approval le. Koi apni request khud approve na kar sake. |
| PKQ-11 | — (POS-5 uses the default list) | Din band hone par kaun si reports chahiyen? | A.7 point 4 wali list. |
| ~~PKQ-12~~ | — (answered 2026-12-11, table above) | Server abhi sirf restaurant ke andar chalta hai, is liye Purchaser app bazaar mein nahi chalegi jab tak system online (VPS) na ho. Filhal purchaser nikalne se pehle list dekhe, bazaar mein bill ki photo phone se le, aur wapas aa kar WiFi pe entry kare — theek hai? | Haan, filhal. Bazaar se live entry VPS ke saath (the same app, no rebuild). |
| ~~PKQ-13~~ | — (answered 2026-12-11, table above) | Purchaser jis dukaan se khareede woh PO ke supplier se alag ho sakti hai? Dukaan list se chune ya naam likhe? | Dono: list se chune; list mein na ho to naam likhe (Manager baad mein list mein daal de). Store ki receiving PO ke supplier ke naam pe hi rahe (ADR-0010 A-04 unchanged). |
| ~~PKQ-14~~ | — (answered 2026-12-11, table above) | Bill ki photo lazmi ho? Dukaandar bill na de to? | Lazmi. Bill na mile to "bill nahi mila" tick + wajah; aisi entry Manager ko alag nazar aaye. |
| PKQ-15 | PUR-2 | (a) Purchaser ko advance kaun deta hai aur kahan se (Owner, Manager, ya POS ka drawer)? (b) Kiraya / mazdoori jaise kharche advance se hote hain? | (a) Owner / Manager app mein likhe, purchaser ko nazar aaye; POS drawer se ho to us shift ka cash-out bhi bane. (b) Haan: "doosra kharcha" raqam aur wajah ke saath. |
| PKQ-16 | PUR-2 | Store ki ginti purchaser ki entry se kam / zyada ho to kya ho? | Farq Manager / Owner ko dikhe; woh qabool kare ya purchaser ke khate mein wajah ke saath adjustment likhe. Khud ba khud kuch na kate. |
| ~~PKQ-17~~ | — (answered 2026-12-10, through PKQ-01 and PKQ-18 to PKQ-21) | Sale se stock kab kam ho? | (Was: abhi nahi, pehle sirf sale record — the owner chose otherwise.) |
| ~~PKQ-18~~ to ~~PKQ-21~~ | — (answered 2026-12-10, table above) | Stock location, which items, when "served", count difference | — |
| ~~PKQ-22~~ | — (answered 2026-12-10, table above) | Har department ki apni stock jagah hogi. Store se maal kaise pohanche: (a) Store se seedha department ki jagah (Store → Pizza), ya (b) pehle Lower Kitchen, phir Lower Kitchen se department ko? | (a) Seedha. Demand bhi department ki jagah ke liye bane (ADR-0019). Do qadam mein har cheez ki do dafa entry hogi. Jo cheez kai department istemal karte hain (tel, piyaz) woh har department ko uske hisse ke mutabiq jaye. |
| ~~PKQ-23~~ | — (answered 2026-12-10, table above) | Kya har department ki jagah ki ginti bhi roz ho, jaise aaj Lower Kitchen ki hoti hai? Kaun gine? | Haan, roz din band hone par. Department ka banda ya Store Keeper bina system ka stock dekhe gine; Manager / Owner farq final kare (ADR-0019 D-04). Yehi farq wastage / kami hai (PKQ-21). |
| ~~PKQ-24~~ | — (answered 2026-12-10, table above) | Jis din department ki jagahen shuru hon, us din Lower Kitchen mein jo maal para hai uska kya karen? | Us din Lower Kitchen ki ginti, phir har cheez us department ki jagah transfer jo use istemal karta hai. Lower Kitchen ki jagah band nahi hogi; purana record rahega. Sale se stock usi din se kam ho. |
| ~~PKQ-25~~ | — (answered 2026-12-10, table above) | Upper Kitchen jo cheezen pehle tayyar karta hai (dough, gravy, marinated chicken): recipe mein kya likha jaye — tayyar cheez (jaise "1 pizza dough ball") ya kachi cheezen (maida, tel)? | Tayyar cheez (store mein WIP item; INV §9: WIP stock hai). Kachi cheezen sirf woh jo department khud lagata hai (toppings, tel, packing). Tayyar cheez stock mein aaye, is ke liye Upper Kitchen batch banane par aik saada entry kare ("20 dough ball bane") aur department ko transfer kare; Upper Kitchen ki kachi cheezon ki kami abhi us ki ginti se, batch recipes Production module ke saath. |
| PKQ-26 | RCP-1 (changes after the first entry) | Pehle faisla hai: kitchen head recipe badal sakta hai, lekin jis tabdeeli se cost badle us pe Owner ki manzoori chahiye (INV §9). Shuru ki saari recipes Owner / Manager daalenge. Us ke baad recipe badle to kya Owner ki manzoori ke baghair lagu na ho? | Trial se pehle ki pehli entry Owner / Manager bina manzoori. Us ke baad Owner ke ilawa kisi ki bhi tabdeeli Owner ki manzoori (notification, Approve / Reject) ke baad lagu ho. Har tabdeeli ka record; purani sale purani recipe pe rahe. |
| ~~PKQ-27~~ to ~~PKQ-31~~ | — (asked and answered 2026-12-11, table above) | Item after a paid bill; who closes the day; department screen logout; ticket header; handover without Ready | — |
| ~~PKQ-32~~ | — (answered 2026-12-11, table above) | Udhaar customer ka baqaya + naya bill us ki had (limit) se zyada ho jaye to kya ho: bill na bane, ya Owner/Manager ki ijazat se ban sake? | Bill na bane (Recommended): cashier ko baqaya aur had nazar aaye; pehle wasooli ho ya Owner had barhaye. Kyun: had ka matlab hi yeh hai ke us se upar udhaar na jaye. |
| ~~PKQ-33~~ | — (answered 2026-12-11, table above) | Kis customer ko udhaar milega aur us ki had kitni ho — yeh kaun set kare: Owner aur Manager, ya sirf Owner? | Owner aur Manager (Recommended): naya ikhtiyar `customer.credit.manage`; har tabdeeli ka record (purani aur nayi had, kis ne, kab); Owner kisi Manager se yeh ikhtiyar hata sake. |
| ~~PKQ-34~~ | — (answered 2026-12-11, table above) | (a) Jab tak Recovery app nahi banti, udhaar wala customer paise wapas de to kahan likha jaye? (b) Purana udhaar (aaj register ya Candela mein) ERP mein shuru ka baqaya ban kar aaye? | (a) POS par "Udhaar wasooli" (Recommended): jis cashier ne paise liye us ke khate mein, customer ka baqaya kam; Recovery app baad mein yehi hisaab le. (b) Haan: trial se pehle Owner/Manager har customer ka purana baqaya aik dafa likhen, record ke saath; warna had ka hisaab ghalat hoga. (Same as PQ-28.) |
| ~~PKQ-35~~ | — (answered 2026-12-11, about 14:30, table above) | Udhaar had se zyada ho aur manzoori ka intezar ho, to kya kitchen order banana shuru kar de? | Haan, kitchen shuru kare (Recommended) |
| ~~PKQ-36~~ | — (answered 2026-12-11, about 14:30, table above) | Shift band karte waqt cash mein farq ho to cashier ko wajah likhna lazmi ho? | Haan, lazmi (Recommended) |
| ~~PKQ-37~~ | — (answered 2026-12-11, about 14:30, table above) | Bill ka total poore rupay mein gol (round) ho? | Nahi, jaisa bane (Recommended) |
| ~~PKQ-38~~ | — (answered 2026-12-11, about 14:30, table above) | Udhaar wala customer apne baqaye se zyada paise de de (advance) to? | Qabool na ho (Recommended); the owner picked "Advance ban jaye" |
| ~~PKQ-39~~ | — (answered 2026-12-12, about 14:30, table above) | Rider ki list (naam, phone) kaun banaye aur rider kaun assign kare? | List Owner/Manager, assign cashier (Recommended) |
| ~~PKQ-40~~ | — (answered 2026-12-12, about 14:30, table above) | Rider kitni der tak paise wapas na laye to Manager ko notification jaye? | 1 ghante baad (Recommended); the owner typed: every area its own time |
| ~~PKQ-41~~ | — (answered 2026-12-12, second form, table above) | Delivery charge area se khud lag jata hai. Kya cashier kisi aik order par delivery charge badal ya hata sake (maslan qareeb ka ghar ya pura customer)? (pre-form draft wording; the form as asked says "purana customer", pos-4-contract.md 0) | Nahi, cashier na badle (Recommended); the owner picked "Haan, cashier badal sake" |
| ~~PKQ-42~~ | — (answered 2026-12-12, second form, table above) | Rider wapas aa kar paise de to jo khula (change) us ko diya tha woh usi raseed mein bills ke saath hisaab ho (aik total), ya alag se wapas liya jaye? | Aik hi raseed mein (Recommended) |
| ~~PKQ-43~~ | — (asked and answered 2026-12-12, second form, table above) | Agar koi rider raat ko wapas na aaye (ya apne paas khula rakh le), to din band kaise ho? | Manager din band kar sake (Recommended) |

Already-open questions this plan depends on, not repeated here: Q-025 (Inventory boundary; the part about stock, POS and Purchaser is settled by PKQ-01, the rest of the Inventory draft is still open), Q-024 (`restaurant-cash-control`), Q-023 (Candela in parallel during a trial), Q-013 (session times), Q-022 (backups).

---

## Part C — Build plan

Each slice runs as usual (ERP-ROADMAP section 3): Architect's detailed design and contract → Backend and Frontend on their own branches → independent QA and Security / Review → fast-forward merge by the Master. Everything in Part C is a design **outline**; names and columns may change in the detailed design, rules may not.

### C.0 Common design

#### C.0.1 Modules and boundaries (approved 2026-12-10 through PKQ-01, with the owner's changes; recorded in MODULE-BOUNDARIES.md)

| Module | Code | Owns | May use |
|---|---|---|---|
| **POS** | `backend/src/pos/`; frontend `features/pos`, `features/kitchen-screen` | Menu, departments (and each department's link to its stock location, R-83), POS counters, tables; orders and department tickets; bills, payments, payment methods; shifts and cashier cash accounts; **credit customers and their credit accounts** (R-47; DEFAULT, Master: owned by POS until a Recovery / Finance module exists, which then takes them over through a contract); riders list and rider outstanding; POS approvals; business day; POS reports | Identity (login, permissions); Platform (outbox, live data, notifications). **Nothing from Inventory in POS-1 to POS-5.** From POS-6: Inventory's read contract of active locations (to link a department) and Inventory's **stock-from-sales write contract** (below) |
| **Purchaser** | `backend/src/purchaser/`; frontend `features/purchaser` | Purchaser purchases and bill photos; purchaser cash account, settlements; match reviews | Identity, Platform, and Inventory through four **read** contracts: (1) open POs assigned to a user, with lines and received quantities; (2) the last two receipt rates of an item + pack; (3) active supplier names; (4) the current stock of the items on the POs assigned to that user (R-91; only for a caller holding `purchaser.stock.view`) |
| **Inventory** (existing) | `backend/src/inventory/` | Purchase orders (gains the "assigned purchaser" field and the assign action), goods receipts, purchase records, locations (gains the department locations, R-83), stock; **menu recipes** (RCP-1, DEFAULT: they are lists of stock items; the Production module later owns Upper Kitchen batch recipes); the **Upper Kitchen batch entry** (PRD-0, DEFAULT: a stock operation, so Inventory owns it until the Production module takes batches over); the stock-from-sales contract (POS-6) | POS's read contract of menu item sizes and add-ons (names, active), for the recipe screen (RCP-1) |

Rules:

- POS and Purchaser never write an Inventory table. Stock changes only inside Inventory: its own goods receipt, transfers, counts and adjustments, and — from POS-6 — the **one Inventory-owned stock-from-sales contract** that POS calls (requirements file, section 1.4). The Architect decides in POS-6's design whether POS calls it inside its own Ready transaction or through the outbox. It is idempotent per order line and has a linked reversal; PKQ-22 to PKQ-25, which decide its details, were answered on 2026-12-10 (R-107 to R-111).
- POS never reads a stock balance.
- The Purchaser reads stock only through read contract (4): only the items on his assigned POs, only with `purchaser.stock.view`. He never reads any other balance, movement or value.

#### C.0.2 Rules for every new table

Same patterns as Inventory (architect-database.md): `uuid` ids, `branch_id`, timestamps; money, order, ticket, payment and cash tables are **append-only or guarded** (UPDATE / DELETE / TRUNCATE refused by triggers, also for the schema owner; a correction is a new linked row); masters have `active`, never deleted; one append-only audit table per area, written in the same transaction (actor, role, action, before / after); money `numeric(14,2)`; additive migrations `YYYYMMDDNNNN_pos_*.sql` / `_purchaser_*.sql` whose down migration refuses once data exists; runtime grants added to `runtime-grants.sql`; `docs/reference/` regenerated. No migration on `erp_local` without the owner's approval.

#### C.0.3 New roles

| Role | Slice | Link | Starting permissions (Owners can change them on the matrix; Owner always has all; Manager starts with every grantable new code, as in ADR-0015) |
|---|---|---|---|
| `CASHIER` | POS-2 | — | POS-2: see menu, take orders, start and close the business day (`pos.day.manage`, PKQ-28). POS-3: own shift (open, close his own, R-51), payments (credit to allowed customers within the limit, over it with approval, R-47), credit collection (PKQ-34), reprint. POS-4: rider handover, receive rider payment. POS-5: request discount / cancellation |
| `STATION` (department screen; PKQ-03, [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md)) | POS-2 | `app_user.pos_department_id`, required exactly for this role (the Kitchen-link pattern of ADR-0019 D-02) | See and mark Ready the tickets of its own department. The server refuses every non-`kds.*` code for this role, whatever the matrix says. Every action stamped with the screen. Session class `STATION_SCREEN`: no automatic logout (no idle limit, no maximum, not at day close); ends on its own logout, an Owner's "End session", password reset, deactivation, role or department change, or a new login of the same user (R-25; ADR-0023 update 2026-12-11) |
| `PURCHASER` | PUR-1 | — | PUR-1: own assigned POs, record purchases, see the stock and prices of their items (`purchaser.stock.view`, `purchaser.price.view`, R-91, R-92). PUR-2: own account, record own expenses. No Inventory code at all |

Each role widens `app_user_role_check` and the `actor_role` check of the audit tables it can write.

#### C.0.4 Live updates and notifications (reuse, no new channel)

All live updates use the existing stream `GET /api/notifications/stream` with `X-Live-Topics` and the rules of [live-data-events-contract.md](live-data-events-contract.md): the change is written by the data-change writer inside the business transaction, under the record's lock; the event is exactly the list row, with `live_version`, checked by a strict schema; catch-up after reconnect; `data_reset` when too much was missed.

| New type | Row | Who receives | Slice |
|---|---|---|---|
| `MENU` | none (a reset: screens read the menu again) | `menu.view` | POS-1 |
| `KDS_TICKET` | ticket card: token (takeaway, delivery) or table (dine-in), order type, lines with size, add-ons, instruction, status, times; "handed over at counter" mark (R-39; update 2026-12-11: the card is removed, the mark is in the audit and on the POS). **No prices; no customer name, phone or address** (R-112) | `kds.ticket.view`; a station login only its own department | POS-2 |
| `POS_ORDER` | order board row: number, token, type, table / customer / rider, "n of m ready", payment status, total | `pos.order.view` | POS-2 … POS-5 |
| `POS_SHIFT` | shift row for reviewers: POS, cashier, status, reviewed. **No cash figures** (those come from the API) | `pos.shift.close` | POS-3 |
| `POS_RIDER` (named `RIDER_OUTSTANDING` in the first plan) | one row per rider: orders out, amount, change out, next due time (pos-4-contract.md 11) | `pos.rider.view` | POS-4 |
| `PURCHASER_PO` | assigned PO row, no prices, no stock (the screen reads them through the API, which checks `purchaser.price.view` / `purchaser.stock.view`) | only the assigned purchaser | PUR-1 |
| `PURCHASER_PURCHASE` | purchase row without amounts | `purchaser.purchase.view_all` | PUR-1 |

Stock on the Purchaser's screen (R-91): events stay without quantities and prices. If the Architect wants his stock figures to update live, they travel only in a separate type offered as a topic only to a user who holds `purchaser.stock.view`, and only for the items of his assigned open POs — the same send-time rule as STOCK_POSITION and `stock.view` (live-data-events-contract.md). Otherwise the screen reads the PO again. Decided in PUR-1's design.

Platform changes for the Architect: (1) two new scopes in `data_change` and `canSeeChange`, both failing closed like the Kitchen scope — **department** (station login) and **user** (purchaser), and a notification recipient that is one named user (`purchaser.po_assigned`, `purchaser.advance_given`); (2) `fields` is limited to 1 KB today: either raise it for `KDS_TICKET` or let the screen read the one ticket after the event (as the transfer detail does) — the Architect measures; the 1-second target holds either way; (3) the new types join `LIVE_TOPICS` with their view permissions.

**Kitchen tickets and "order ready" are live data events plus a sound, not stored notifications.** Reason: every order sent to every cashier would bury the notification bell. A stored "order ready" notification comes with the Waiter app, for the waiter who took the order.

Stored notifications (P1a rules: written in the same transaction, recipients read at processing time, the person who caused it is not told, collapse, resolve order):

| Event | Kind | Recipients | Resolved by | Slice |
|---|---|---|---|---|
| `pos.shift_closed` (to review; R-51) | ACTION, no buttons | `pos.shift.close` | shift marked Reviewed | POS-3 |
| `pos.discount_approval_needed` | ACTION, Approve / Reject | `pos.discount.approve` | decided or withdrawn | POS-5 |
| `pos.cancel_approval_needed` | ACTION, Approve / Reject | `pos.cancel.approve` | decided or withdrawn | POS-5 |
| `pos.credit_approval_needed` (credit over the limit; PKQ-32, R-47) | ACTION, Approve / Reject | `pos.credit.approve` | decided or withdrawn | POS-3 |
| `pos.rider_overdue` (a hand-over still out after its area's return time; PKQ-40, R-69) | INFO, scheduled at the hand-over's due time | `pos.rider.alert` | the rider's money received (`pos.rider_overdue_resolved`) | POS-4 |
| `pos.day_closed` | INFO | `pos.report.view` | — | POS-5 |
| `purchaser.po_assigned` | ACTION, no buttons | the assigned purchaser (new: one named user) | PO closed or unassigned | PUR-1 |
| `purchaser.purchase_recorded` | ACTION, no buttons | `receipt.create` | PO received / closed | PUR-1 |
| `purchaser.advance_given` | INFO | that purchaser | — | PUR-2 |
| `purchaser.match_difference` | INFO | `purchaser.match.review` | — | PUR-2 |

Privacy: titles and bodies stay short and carry no amount, price or typed reason (P1a design 2.3). The POS approval events are the exception inside the app only: the logged-in approver's payload carries the bill total, the discount and the reason (for credit over the limit: the customer's name, the bill's credit amount, his outstanding and limit), because he cannot decide without them. This widens the P1a allow-list for these types and needs a Security review before POS-3 (credit) and POS-5.

#### C.0.5 Safe saves

Every create that a retry could repeat (order, added lines, payment, rider receipt, purchaser purchase) takes an `Idempotency-Key`, as goods receiving does (`goods_receipt_request`): a retry gets the first answer; the same key with a different body is `409`. The existing key helper already works on plain HTTP.

#### C.0.6 Speed (ADR-0021 D-03) — checked by QA on every slice

| What | Target |
|---|---|
| Live update reaching an open screen on the restaurant network | under 1 second |
| API answer for a normal screen | under 200 ms (95% of requests) |
| A save showing on screen | under 300 ms after the tap |
| First screen after login, warm cache | under 2 seconds |

For these screens that means: the menu is cached in the browser and re-read only when its version changes; building the cart makes no request; one request opens a screen; no polling anywhere; lists are paged and searched on the server; QA states the test data volume it measured with.

---

### POS-1 — Menu, departments, POS counters (setup)

**Needs:** plan approved and PKQ-01 (both 2026-12-10). PKQ-02 for the import part only.

**Scope:** categories; items with sizes and prices; add-on groups; deals (fixed parts and choice parts); price changes with history; departments and each item's department; POS counters; table list; menu import from the export file (ADR-0017 pattern: preview → check → import, Owner only), built last.

**Data model**

| Table | Key columns |
|---|---|
| `pos_department`, `pos_counter`, `pos_table` | `name`, `sort_order`, `active` (unique name per branch) |
| `menu_category` | `name`, `name_ur`, `sort_order`, `active` |
| `menu_item` | `code`, `category_id`, `name`, `name_ur`, `kind` ITEM / DEAL, `department_id` (required for ITEM, empty for DEAL), `active`, `available` |
| `menu_item_size` | `menu_item_id`, `name`, `price`, `sort_order`, `active` — every item has at least one ("Regular"); a deal exactly one |
| `menu_addon_group`, `menu_addon`, `menu_item_addon_group` | group `name`; add-on `name`, `name_ur`, `price`, `active`; which groups an item offers |
| `menu_deal_part`, `menu_deal_part_option` | part: `deal_item_id`, `label`, `quantity`, `kind` FIXED / CHOICE; option: `menu_item_size_id` (FIXED has one option) |
| `menu_price_history`, `menu_audit` | append-only: what, old, new, who, when |
| `pos_menu_version` | one counter per branch, raised by every menu change |

A per-size add-on price is added only if the export file shows the restaurant uses one.

**Permissions** (starting roles Owner, Manager): `menu.view`; `menu.manage` — categories, items, sizes, add-ons, deals, department (requires `menu.view`); `menu.price` — set and change any price (requires `menu.view`; R-15); `pos.setup` — departments, POS counters, tables.

**API outline:** `GET /api/pos/menu` (the whole selling menu in one answer; `ETag` = menu version, `304` when unchanged) · `GET / POST / PATCH /api/pos/menu/categories | items | addon-groups` (lists paged and searched on the server; an item answer carries its sizes, add-on groups and deal parts) · `PUT /api/pos/menu/prices` (a list of size or add-on prices; `menu.price`) · `GET /api/pos/menu/items/:id/price-history` · `GET / POST / PATCH /api/pos/departments | counters | tables`.

**Screens:** "POS setup" in the ERP: Menu (categories, item form with sizes, add-ons, department), Deals (parts and choices), Prices (one grid, history per row), Departments, POS counters, Tables.

**Live:** `MENU` reset. **Stock effect: none.**

**Acceptance**

1. Given an item with sizes Medium and Large, when it is saved, then each size has its own price; an item without sizes has one "Regular" price.
2. Given a user without `menu.price`, when a request sets or changes any price, then it is refused (403) and nothing is saved; with it, the change is saved with who, when, old and new.
3. Given an item saved without a department, then it is refused; a deal needs none.
4. Given a deal with one fixed part and one choice part of three options, when the selling menu is read, then it shows one price and exactly those options.
5. Given a department, counter, table, category, item, size or add-on, then it can be switched off but never deleted, and a switched-off record is not offered for new use.
6. Given the export file, when it is imported, then a preview shows rows, errors and duplicates first, nothing is saved before confirmation, and the import is audited.
7. Speed: `GET /api/pos/menu` answers under 200 ms (95%) with the full imported menu and `304` when unchanged; setup lists are paged; a save updates only its row; an open selling menu refreshes within 1 second of a change with one request.

**Out of scope:** taking orders; the Cashier role; "not available today" (POS-2); tax; item photos; prices per order type (R-14) or per time of day; recipes and any stock link.

---

### POS-2 — Order → department tickets → department screens → Ready (no payment yet)

**Needs:** POS-1. (PKQ-03 and PKQ-04 were answered on 2026-12-10: [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md). PKQ-28 to PKQ-31 were answered on 2026-12-11: Cashier may close the day, no automatic logout of department screens (ADR-0023 update 2026-12-11), ticket header, handover without Ready: R-75, R-25, R-112, R-39.) The largest slice; backend, POS screens and the department screen can be built in parallel.

**Scope:** roles Cashier and Station; start of the business day; POS selling screen (order type, table or customer, items with size, add-ons, instruction, deals with choices, Send); daily token; adding items to a sent order; removing lines before sending; order board (In kitchen / Ready / Done); department screens with Ready, take-back, late colour and sound; ticket header with token and order type, table for dine-in, no customer details (R-112); "Done" at handover, with a confirmation when a ticket is not Ready, which then counts as Ready by the cashier (R-39); the `STATION_SCREEN` session without automatic logout (R-25); "not available today"; department slip printed from the POS as the fallback.

**Data model**

| Table | Key columns |
|---|---|
| `app_user` (identity) | roles `CASHIER`, `STATION`; `pos_department_id` |
| `pos_business_day` | `business_date`, `status` OPEN / CLOSED, `opened_by / at`, `closed_by / at`, `last_token`; one OPEN per branch |
| `pos_order` | `order_number` (per-branch sequence, never restarts), `business_day_id`, `token_no`, `order_type` DINE_IN / TAKEAWAY / DELIVERY, `pos_table_id`, `customer_name`, `customer_phone`, `delivery_address`, `pos_counter_id`, `taken_by`, `kitchen_status` IN_KITCHEN / READY / DONE, `live_version` |
| `pos_order_line` | `order_id`, `batch_no`, `menu_item_id`, `menu_item_size_id`, `department_id`, `deal_line_id` (parent line of a deal part), name and size as sold, `quantity`, `unit_price` as sold, `instruction`, `status` NEW / READY / CANCELLED, `ready_at / by`, `ready_source` STATION / COUNTER (R-39) |
| `pos_order_line_addon` | `line_id`, `addon_id`, name and price as sold |
| `kds_ticket` | `order_id`, `department_id`, `batch_no` (unique together), `status` NEW / READY, `ready_at / by`, `ready_source` STATION / COUNTER, `live_version` |
| `pos_order_request`, `pos_order_audit`, `kds_ticket_audit`, `pos_setting` | idempotency; audit; settings (late minutes, default 15) |

The cart lives in the browser until Send; the server takes prices from the menu, never from the request.

**Permissions:** `pos.order.view`; `pos.order.create` (requires `menu.view`, `pos.order.view`); `kds.ticket.view`; `kds.ticket.ready` (requires `kds.ticket.view`); `menu.availability` (requires `menu.view`); `pos.day.manage` — start and close the business day. Cashier starts with `menu.view`, `pos.order.view`, `pos.order.create`, `pos.day.manage` (closing: CONFIRMED PKQ-28; starting the day with the same code: DEFAULT); Station with the two `kds.*` codes; `menu.availability` starts with Owner, Manager; `pos.day.manage` also with Owner, Manager. Confirming a handover before Ready needs the same code as Done (DEFAULT: `pos.order.create`).

**API outline:** `POST /api/pos/orders` (one request creates order, lines, tickets and token; `Idempotency-Key`) · `POST /api/pos/orders/:id/lines` (new batch) · `POST /api/pos/orders/:id/done` (if a line is not Ready, answers `409 NOT_READY_CONFIRM_REQUIRED` with the departments not ready, unless the body confirms; with the confirmation, in one transaction those lines and tickets become READY with `ready_source` COUNTER and the cashier as `ready_by`, then the order is Done; R-39) · `GET /api/pos/orders?state=` (board rows, paged) · `GET /api/pos/orders/:id` · `GET /api/kds/tickets` (a station: its department; others `?department_id=`) · `POST /api/kds/tickets/:id/ready` (whole ticket or chosen lines) · `POST /api/kds/tickets/:id/recall` · `PATCH /api/pos/menu/items/:id/availability` · `POST /api/pos/days/start`. Main errors: `409 ITEM_NOT_AVAILABLE`, `409 MENU_CHANGED`, `409 DEAL_CHOICE_INVALID`, `409 NO_OPEN_DAY`; another department's ticket answers `404`.

**Screens:** POS selling screen (touch and keyboard); order board; department screen (full screen, large cards, oldest first, timer, late colour, sound, Ready, take back the last one; one tap after login switches the sound on — a browser rule); "All departments" view for Manager / Owner; department picker on the user form.

**Live:** `KDS_TICKET`, `POS_ORDER`, `MENU` reset on availability. **Stock effect: none in POS-2.** POS-6 adds the stock effect of Ready (R-85).

**Acceptance**

1. Given an order with items of two departments, when it is sent, then each department screen shows only its own lines within 1 second, and no other screen (and no Upper Kitchen login) receives them.
2. Given a line with a size, add-ons and an instruction, then the ticket shows exactly those and never a price. The ticket header shows the order type and the token (takeaway, delivery) or the table (dine-in, no token; changed 2026-12-11, R-112); no answer or live event to a department screen contains a customer name, phone or address (R-112).
3. Given a deal, when it is sent, then each part appears on its own department's ticket and the order shows one deal price; a choice outside the deal is refused.
4. Given a sent order, when items are added, then only the new lines go out as a new ticket and earlier tickets do not change.
5. Given every line is Ready, then the order is Ready on every open POS board within 1 second with a sound; before that the board shows "n of m ready"; a take-back returns it.
6. Given a station login, when it calls anything except its own department's tickets, then the server refuses (403 / 404) and the attempt is audited; the matrix cannot give it a non-`kds.*` code.
7. Given the same `Idempotency-Key` twice, then one order exists. Given five POS sending at once, then tokens of a day have no gap and no duplicate.
8. Given "start new day", then tokens restart at 1 and order numbers do not.
9. Given an item marked not available, then no POS can add it within 1 second, until it is switched back.
10. Given a price change after an order was sent, then the order keeps its price.
11. Speed: adding to the cart makes no request; Send answers under 200 ms (95%) for a 10-line order; the POS opens under 2 seconds warm; a department screen opens with one request and then only receives events; after the stream was cut for 30 seconds while orders were sent, no ticket is missing.
12. Given an order with a line not marked Ready, when the cashier presses Done without confirming, then it is refused with the list of departments not ready; when he confirms, then those lines count as Ready with his name and time (`ready_source` COUNTER), the department screen shows the ticket as handed over and removes it within 1 second, the order is Done, and the audit names the cashier. A later Ready from the department on those lines changes nothing (R-39).
    *Update 2026-12-11 (Master, review fix MINOR-6):* the department screen removes the card within 1 second without a "handed over" mark; the hand-over is shown in the audit and on the POS order (R-39 update).
13. Given a `STATION_SCREEN` session, then it is not ended by idle time, by any maximum age, or by day close; it ends only on its own logout, an Owner's "End session", a password reset, deactivation, a role or department change, or a new login of the same `STATION` user (which ends the other sessions of that user); each end is audited with its reason (R-25; ADR-0023 update 2026-12-11).

**Out of scope:** payment, bill, receipt; discounts; cancelling after sending (POS-5); riders; Waiter app; halls and table map; customer display; kitchen printers; stock (POS-6).

---

### POS-3 — Bill, payments, token slip, receipt printing, cashier shift and cash account

**Needs:** POS-2; PKQ-05 (answered 2026-12-11: R-43, Pay & Send); PKQ-06, PKQ-07, PKQ-08 (answered 2026-12-11: R-51 cashier closes his own shift, R-45 no tax now, R-47 credit to allowed customers within their limit); PKQ-32 to PKQ-34 (answered 2026-12-11, about 14:10: over the limit with Owner / Manager approval by an Approve notification; Owner and Manager set credit and limits; collection at the POS and old balances entered once before the trial; R-47); PKQ-35 to PKQ-38 (answered 2026-12-11, about 14:30: kitchen starts while an approval waits; reason for a cash difference required; no rounding; an overpayment becomes an advance; R-45, R-47, R-51). The over-limit approval uses the P1 approval notifications (Approve / Reject).

**Scope:** open shift with float at a POS; **Pay & Send** (R-43, CONFIRMED by PKQ-05: one button takes the payment and sends the order to the kitchen together; one request creates the order, takes the payment and sends the tickets; idempotent); POS-2's Send stays as "Send without payment" for every order type, payment later (dine-in, delivery; takeaway too, then on the unpaid list: DEFAULT); payment (cash with amount given and change; card; online methods; more than one method); bill number; bill printed before payment for dine-in (marked "Unpaid"); receipt and token slip; reprint "Duplicate"; cash in / out with a reason; the cashier closes his own shift seeing the expected cash and the difference (R-51); Manager / Owner review of closed shifts, and closing a shift left open; settings for payment methods, receipt text and the tax setting (switched off at the start, R-45); unpaid orders list; **credit customers** (list with "credit allowed" and a limit) and **credit (udhaar) bills** within the limit, and over it with an Owner / Manager approval by notification; **credit collection** (wasooli) at the POS into the receiving cashier's account; each customer's **opening balance** entered once (R-47; PKQ-32 to PKQ-34).

**Data model**

| Table | Key columns |
|---|---|
| `pos_payment_method` | `name`, `kind` CASH / CARD / ONLINE / CREDIT, `reference_required`, `active` |
| `pos_shift` | `business_day_id`, `pos_counter_id`, `cashier_id`, `opened_at`, `opening_float`, `status` OPEN / CLOSED, `counted_cash`, `expected_cash` and `difference` (stored at close), `closed_by / at` (normally the cashier himself), `reviewed_by / at`, `review_note`; one open shift per counter and per cashier |
| `pos_bill` | `bill_number` (per-branch sequence), `order_id` (one bill per order), `subtotal`, `tax_label / rate / mode / amount`, `total`, `status` UNPAID / PAID, `printed_count` |
| `pos_payment` | `bill_id`, `shift_id`, `method_id`, `amount`, `reference`, `tendered`, `change`, `received_by`, `customer_id` (required exactly for a CREDIT method); append-only |
| `pos_customer` | `name`, `phone` (unique per branch: DEFAULT), `credit_allowed`, `credit_limit`, `active`; never deleted |
| `pos_customer_credit_entry` | `customer_id`, `kind` OPENING / CREDIT_BILL / COLLECTION / CORRECTION / REVERSAL (POS-5), signed `amount`, `bill_id`, `payment_id`, `approval_request_id` (an over-limit bill), for a collection `method_id`, `reference`, `shift_id` and `received_by`, `reason` (correction), `created_by`; append-only; at most one OPENING per customer. **The customer's credit account**; outstanding is its sum |
| `pos_approval_request` (created here, POS-5 adds its other kinds) | `kind` CREDIT_OVER_LIMIT, `bill_id`, `customer_id`, `amount`, outstanding and limit at the request, `requested_by`, `status` PENDING / APPROVED / REJECTED / WITHDRAWN, `decided_by / at`, `live_version`; one PENDING per bill |
| `pos_customer_audit` | credit allowed and limit changes: old, new, who, when; append-only |
| `pos_cash_entry` | `shift_id`, `kind` FLOAT / SALE / CREDIT_COLLECTION / CASH_IN / CASH_OUT, signed `amount`, `payment_id`, `reason`, `created_by`; append-only. **This is the cashier's account**; expected cash is its sum |
| `pos_payment_request`, `pos_shift_audit`, `pos_bill_audit` | idempotency; audit |
| `pos_setting` (from POS-2) | gains the tax setting: `tax_enabled` (false at the start, R-45), `tax_label`, `tax_rate`, `tax_mode` IN_PRICE / ON_TOP; a bill copies the values in force when it is made |

**Permissions:** `pos.shift.own` — open own shift, see its expected cash, count and close it (R-51, CONFIRMED PKQ-06); `pos.payment.take` (requires `pos.order.view`; needs an open shift of the caller); `pos.payment.credit` — a credit bill for an allowed customer within the limit, seeing his outstanding and limit (requires `pos.payment.take`; R-47); `pos.bill.reprint`; `pos.cash.inout`; `pos.shift.close` — see every shift with expected against counted, mark a closed shift Reviewed, and close a shift its cashier left open; `customer.credit.manage` — add customers, allow credit, set limits, enter the opening balance (R-47; CONFIRMED PKQ-33: Owner and Manager, every change recorded, an Owner can block it for a Manager); `pos.credit.approve` — approve or reject an over-limit credit request, not his own (PKQ-32); `pos.credit.collect` — record a collection (requires `pos.payment.take`; open shift; PKQ-34); `pos.settings` — payment methods, receipt text, tax setting. Cashier starts with `pos.shift.own`, `pos.payment.take`, `pos.payment.credit`, `pos.credit.collect`, `pos.bill.reprint`, `pos.cash.inout` (DEFAULT, Master; PKQ-06 (b) was not answered separately); `pos.shift.close`, `customer.credit.manage`, `pos.credit.approve` and `pos.settings` start with Owner, Manager. Pay & Send needs both `pos.order.create` (POS-2) and `pos.payment.take`.

**API outline:** `POST /api/pos/shifts` · `GET /api/pos/shifts/current` · `POST /api/pos/shifts/:id/cash-entries` · `POST /api/pos/shifts/:id/close` (the shift's own cashier, or a `pos.shift.close` holder for a shift left open; body: counted cash; answer: expected, counted, difference) · `POST /api/pos/shifts/:id/review` (`pos.shift.close`; note) · `GET /api/pos/shifts?day=` (reviewers) · `POST /api/pos/orders/:id/payments` (`Idempotency-Key`; answer = paid bill and receipt data) · **Pay & Send:** POS-2's `POST /api/pos/orders` with the payments in the same body (`Idempotency-Key`): one transaction creates the order, lines and token, takes the payments (the same checks as a payment: open shift, `pos.payment.take`, parts equal the total, reference) and creates the department tickets; the tickets are published only after the commit; answer = order, paid bill, receipt and token data; if any check fails nothing is saved and nothing reaches a department · `GET /api/pos/bills/:id` · `POST /api/pos/bills/:id/reprint` · `GET / PUT /api/pos/settings` · `GET / POST / PATCH /api/pos/payment-methods` · `GET / POST / PATCH /api/pos/customers` (paged, searched by name or phone on the server; outstanding and limit only for `pos.payment.credit` or `customer.credit.manage`) · `PUT /api/pos/customers/:id/credit` (credit allowed, limit; `customer.credit.manage`) · `POST /api/pos/customers/:id/opening-balance` (`customer.credit.manage`; once) · `POST /api/pos/customers/:id/collections` (`pos.credit.collect`; open shift; method, amount, reference; `Idempotency-Key`) · `POST /api/pos/bills/:id/credit-approval-requests` (customer, amount) · `POST /api/pos/approval-requests/:id/decision` (with the P1a headers `X-Notification-Id` / `X-Notification-Channel`) · `POST /api/pos/approval-requests/:id/withdraw`. A credit part is an ordinary payment line with the CREDIT method and `customer_id`, in the payment and the Pay & Send request; the limit check takes the customer's row lock in the same transaction; above the limit it answers `409 CREDIT_APPROVAL_REQUIRED` unless an approved request for that bill, customer and amount exists. Pay & Send with an over-limit credit part is refused the same way (nothing saved, nothing sent); the cashier sends without payment and asks for approval, or takes another method (DEFAULT). Main errors: `409 NO_OPEN_SHIFT`, `409 SHIFT_ALREADY_OPEN`, `409 SHIFT_CLOSED`, `409 PAYMENT_TOTAL_MISMATCH`, `409 BILL_ALREADY_PAID`, `409 REFERENCE_REQUIRED`, `409 CUSTOMER_REQUIRED`, `409 CREDIT_NOT_ALLOWED`, `409 CREDIT_APPROVAL_REQUIRED` (with outstanding and limit), `409 APPROVAL_PENDING`, `409 ALREADY_DECIDED`, `409 OPENING_BALANCE_EXISTS`, `409 COLLECTION_ABOVE_OUTSTANDING`.

**Printing (no new software):** the browser draws the receipt from the payment's answer and prints it with a receipt stylesheet (80 mm; a 58 mm layout if the printers need it) to that PC's default printer. Chrome is started with its kiosk-printing switch so no print window appears. The cash drawer opens through the printer's own driver setting. Nothing goes through the server, so printing works without internet.

**Screens:** selling screen buttons "Pay & Send" and "Send without payment" (for takeaway Pay & Send is the main button: DEFAULT); open-shift dialog; payment sheet (quick cash buttons, change due; "Udhaar": pick the customer, see outstanding and limit); receipt and token slip; unpaid orders; "My shift" (entries and expected cash); close shift (type the counted cash, see expected and difference, confirm); shifts of the day for reviewers (expected, counted, difference, Reviewed); credit customers (list, credit allowed, limit, outstanding, opening balance); over the limit: "Ask approval" with a waiting state (withdraw, then cash or card); approver's notification and request; "Udhaar wasooli" (customer, amount, method, receipt); settings.

**Live / notifications:** `POS_ORDER`, `POS_SHIFT`; `pos.shift_closed` (to review), `pos.credit_approval_needed`. **Stock effect: none.**

**Acceptance**

1. Given no open shift, when a cashier takes a payment, then it is refused; a POS and a cashier each have at most one open shift.
2. Given a bill of 850 and 1 000 cash given, then the change is 150 and the cashier's account rises by 850.
3. Given two methods, then the parts must equal the total exactly, otherwise nothing is saved.
4. Given a method that requires a reference, then a payment without one is refused.
5. Given a payment, then the bill gets its number and the receipt prints without another request; a reprint says "Duplicate", is counted and audited.
6. Given a paid bill, then no request can change it and no item can be added to its order; a further item is taken as a new order with a new token and a new bill (R-49, PKQ-27).
7. Given a cashier with an open shift, when he closes it, then he types the counted cash, sees the expected cash (float + cash sales + cash credit collections + cash in − cash out; rider payments from POS-4, refunds from POS-5) and the difference, and confirms; expected, counted and difference are stored with who closed and when; a closed shift cannot change and takes no payment; every `pos.shift.close` holder is told and sees the shift with its figures, and can mark it Reviewed with a note; a shift left open can be closed the same way by a `pos.shift.close` holder, recorded with his name; a user without `pos.shift.close` cannot close or see another cashier's shift (R-51).
8. Given the tax setting off (the starting value, PKQ-07), then no bill and no receipt carries a tax line and the total equals the prices. Given it switched on by a `pos.settings` holder with a label, a rate and a mode, then new bills carry the tax line: inside the price (the total does not change, the tax part is shown) or on top (added to the total); bills made before the change keep their values; both modes are tested now, so tax can be switched on later without a rebuild (R-45).
9. Given a retry with the same key, then one payment exists.
10. Speed: the payment answers under 200 ms (95%); "Paid" shows under 300 ms after the tap; the shift screen opens with one request; Pay & Send answers under 200 ms (95%) for a 10-line order and the tickets reach the departments within 1 second.
11. Given a new order with payments equal to its total, when the cashier presses Pay & Send, then in one transaction the order is created, the bill is paid (cashier's account and receipt as in 2 and 5) and each department receives its ticket; given a failing payment check (no open shift, total mismatch, missing reference, no `pos.payment.take`), then no order, no payment and no ticket exist and no department screen shows anything.
12. Given a Pay & Send retried with the same `Idempotency-Key` (also after a lost answer), then exactly one order, one payment, one token and one set of tickets exist, and the answer is the first one.
13. Given "Send without payment", then an order of any type is sent; a dine-in, takeaway or delivery order paid later is paid through the payment request; an unpaid takeaway order appears on the unpaid orders list and stops the day close like any unpaid order (R-75).
14. Given a customer not allowed credit (or no customer), then a credit payment is refused; given an allowed customer whose outstanding plus the credit part is above his limit, then it is not saved as credit: the answer shows outstanding and limit, and the cashier asks for approval (16) or takes another method; inside the limit the bill is settled without anyone's approval, the customer's outstanding rises by the credit part, the cashier's cash account does not change, the bill is not on the unpaid list, and the day report lists it with the customer. Two credit bills for the same customer at the same moment cannot together pass the limit without an approval (R-47).
15. Given a user without `customer.credit.manage`, then he cannot add a customer to credit or change a limit; every change is audited with old and new value; a customer is switched off, never deleted, and a switched-off customer gets no new credit.
16. Given an over-limit credit request, then every holder of `pos.credit.approve` gets it with Approve / Reject within 1 second (in an open ERP on the restaurant network; push to a locked phone after the move online, R-72); the bill stays unpaid while it waits; Approve settles exactly that bill and amount as credit, the outstanding may then pass the limit and the limit does not change; Reject or withdraw leaves the bill unpaid for another method; nobody decides his own request; a second decision answers `ALREADY_DECIDED` and is shown as the outcome; a waiting request stops the day close (R-75); every step is audited (PKQ-32).
17. Given a credit customer paying back at a POS with an open shift, then his outstanding falls by the amount, a cash collection raises the receiving cashier's expected cash (a card or online collection does not), a receipt prints, a retry with the same key makes one collection, and a collection above the outstanding is accepted as an advance that the next credit bills use first (PKQ-38; for a customer not allowed credit it is refused: DEFAULT) (PKQ-34).
18. Given a customer, then a `customer.credit.manage` holder enters his opening balance once, recorded with who and when; a second opening entry is refused; a correction is a linked entry with a reason, audited (PKQ-34).

**Out of scope:** discounts; cancellation and refund; riders; split between guests; card-machine connection; tax authority; service charge; the Recovery app's own work (collection visits, reminders); importing old credit balances from a file (they are entered once by hand, acceptance 18).

---

### POS-4 — Delivery areas, hand-over to a rider, rider outstanding, payment at any POS

**Needs:** POS-3; PKQ-09, PKQ-39 to PKQ-43 (answered 2026-12-12). Detailed design and contract: [pos-4-contract.md](pos-4-contract.md). (Credit collection at the POS, PKQ-34, is built in POS-3 next to the customer ledger: DEFAULT, Master.)

**Scope:** delivery areas (name, Urdu name, delivery charge, return time; Owner / Manager; R-69); the cashier picks the area on every delivery order and the area's charge is a separate "Delivery charge" line on the bill (R-67 b; DEFAULT: in the tax base, not a menu item, no kitchen ticket); the cashier may lower or remove the charge of one unpaid order not yet handed over, with a reason, recorded (PKQ-41); riders list (name, phone; Owner / Manager; R-63, PKQ-39); handing one or more delivery orders to a rider with a rider slip (paid or unpaid bills; the hand-over marks the order Done); change given to the rider out of the giving cashier's drawer (cash-entry kind RIDER_CHANGE), added to his outstanding (R-67 a); rider outstanding per rider live on every POS (derived, never stored); "payment received" for one or many of a rider's orders at ANY POS with an open shift, the money in the receiving cashier's account (R-61), his change counted back on the same rider receipt (PKQ-42); the "rider late" notification to Owner / Manager when a hand-over is still out after its area's return time (PKQ-40); the outstanding list for Owner / Manager; rider slip and rider receipt on 80 mm; a Manager / Owner may close the day while a rider is still out, after confirming the list; what he owes carries to the next day and is received on the day he pays (PKQ-43, R-66).

**Data model** (exact SQL in the contract, 2.2)

| Table | Key columns |
|---|---|
| `pos_delivery_area` | `name`, `name_ur`, `delivery_charge`, `return_minutes`, `active` (never deleted) |
| `pos_rider` | `name`, `phone`, `active`, `live_version` (not a login; never deleted) |
| `pos_order` (changed) | + `delivery_area_id`, `area_delivery_charge` (DELIVERY only; the area's charge when the order is taken; never changes) |
| `pos_delivery_charge_change` | one row per change of an order's delivery charge (PKQ-41): old, new, reason, by, when; the newest is the order's charge |
| `pos_day_riders_carry` | one row per day closed with riders out (PKQ-43): what carried over, confirmed by whom |
| `pos_bill` (changed) | + `delivery_charge` (in the tax base and the total), `rider_settlement_id` (the rider receipt that wrote it) |
| `pos_rider_slip` | one hand-over action: `slip_number`, `rider_id`, `handed_by`, `shift_id` (the giver's, with change), `change_amount`, `change_settlement_id` (when the change came back) |
| `pos_rider_handover` | one per delivery order: `slip_id`, `rider_id`, `order_id` (unique), `delivery_area_id`, `return_minutes`, `due_at`, the bill of that moment (`subtotal`, `delivery_charge`, tax, `amount_due`; 0 and `paid_before` when paid before), `status` OUT / SETTLED, `settlement_id` |
| `pos_rider_settlement` (rider receipt) | `receipt_number`, `rider_id`, `shift_id` and `received_by` (the **receiving** cashier's own open shift), `orders_total`, `change_total`, `cash_total`; the bills it writes are ordinary POS-3 bills and payments in that shift (cash parts are SALE entries), the change comes back as a RIDER_CHANGE_BACK cash entry |
| `pos_cash_entry` (changed) | kinds + RIDER_CHANGE (minus, giver's shift), RIDER_CHANGE_BACK (plus, receiving shift) |
| rules | rider outstanding is derived (Σ OUT hand-overs' amounts + change not back), never stored; one hand-over per order, settled once; an order OUT with a rider is paid only through a rider receipt; the tax setting does not change while unpaid bills are out; the day is closed while a hand-over is OUT or change is not back only by a Manager / Owner confirming what carries over; an order of a closed day is paid only through its rider's receipt; nothing deleted |

**Permissions:** `pos.rider.view` (Owner, Manager, Cashier); `pos.rider.manage` (riders and delivery areas; Owner, Manager; PKQ-39); `pos.delivery.handover` (requires `pos.order.done`; Owner, Manager, Cashier; PKQ-39); `pos.rider.receive` (requires `pos.payment.take`; Owner, Manager, Cashier); `pos.rider.alert` (receives the "rider late" notification; Owner, Manager); `pos.delivery.charge.edit` (change the delivery charge of one order; Owner, Manager, Cashier; PKQ-41); `pos.day.close.override` (close the day while riders are out; Owner, Manager; PKQ-43).

**API outline:** `GET / POST / PATCH /api/pos/delivery-areas` · `GET / POST / PATCH /api/pos/riders` · `POST /api/pos/orders` and Pay & Send take `delivery_area_id` for a delivery order · `POST /api/pos/riders/:id/handovers` (orders, change; `Idempotency-Key`) · `GET /api/pos/riders/outstanding` · `GET /api/pos/riders/:id/outstanding` · `POST /api/pos/riders/:id/receipts` (hand-overs with method, slips whose change comes back, expected total; `Idempotency-Key`) · `GET /api/pos/rider-handovers` (list for Owner / Manager) · slip and receipt reprint reads. Main errors: `409 NOT_A_DELIVERY_ORDER`, `409 ALREADY_HANDED_OVER`, `409 HANDOVER_NOT_OUT`, `409 ORDER_WITH_RIDER`, `409 NO_OPEN_SHIFT`, `409 CHANGE_EXCEEDS_DRAWER`, `409 RIDER_TOTAL_CHANGED`, `409 DAY_HAS_RIDERS_OUT`, `409 TAX_LOCKED_RIDERS_OUT`.

**Screens:** area picker and delivery-charge line in the cart; hand-over dialog on a delivery order (pick the rider, add other ready delivery orders, change from my drawer, print the slip and the customer's bill); "Riders" panel on every POS with each rider's outstanding (late in red); receive dialog (tick orders and the change, method per order, one total, print the rider receipt); riders and delivery areas setup; outstanding list for Owner / Manager; the day close lists riders still out.

**Live:** `POS_ORDER` (+ `payment_state` WITH_RIDER, `rider_id`), `POS_RIDER` (one row per rider: orders out, amount, change out, next due time; `pos.rider.view`). **Notifications:** `pos.rider_overdue` (INFO) scheduled at the hand-over's due time through the outbox, resolved when he pays. **Stock effect: none.**

**Acceptance**

1. Given a ready delivery order, when it is handed to rider A, then it shows under A with the bill amount (items + the area's delivery charge), is in no cashier's cash, and the board shows "With rider A".
2. Given a bill made at POS 1, when rider A pays three orders at POS 2, then the three bills are Paid with POS 2's cashier as receiver, POS 2's expected cash rises by their total, POS 1's shift does not change, and the sales report still counts the orders for POS 1.
3. Given orders he did not pay, then they stay under his name with their age.
4. Given two POS receiving the same order at the same moment, or a retry, then one payment exists and the other request gets `HANDOVER_NOT_OUT` (a retry with the same key gets the first answer).
5. Given a cashier without an open shift, then he cannot receive a rider payment and cannot give change.
6. Given an order that is not a delivery order, then it cannot be handed to a rider; a delivery order already paid is handed over with nothing due.
7. Given a delivery order in area Gulberg (charge 150), then its bill shows "Delivery charge 150" and the total includes it; a later change of Gulberg's charge does not change that order (PKQ-09b).
8. Given change of 1 000 given to rider A by cashier 1, then cashier 1's expected cash falls by 1 000 and A's outstanding rises by 1 000; when A pays at POS 2 with the change, POS 2's expected cash rises by the bills in cash + 1 000 (PKQ-09a).
9. Given area Gulberg with return time 45 minutes, when a hand-over to Gulberg is still out 45 minutes later, then every Owner / Manager holding `pos.rider.alert` gets a "rider late" notification within a minute; a hand-over paid before its time gives no notification (PKQ-40).
10. Given a rider still out with an order or with change, then a Cashier's day close is refused and lists him; a Manager / Owner closes the day after confirming the list, the rider's outstanding shows the next day, and when he pays the next day the bills go into that day's receiving shift; an ordinary payment of a closed day's order stays refused (PKQ-43).
11. Speed: every POS shows the changed rider list within 1 second; the outstanding list answers under 200 ms (95%) with one request; receiving ten orders is one request under 200 ms.
12. Given an unpaid delivery order not handed over, when the cashier changes its delivery charge from 150 to 100 with a reason, then the bill shows "Delivery charge (changed) 100" and the change is recorded with old, new, who and why; a paid or handed-over order, a charge above the area's, or no reason is refused (PKQ-41).

**Out of scope:** rider login or app; trips, map, assignment by distance; rider ledger or commission; `restaurant-cash-control` (Q-024); orders refused by the customer, cancelling an order with a rider, a rider who never comes back (POS-5).

---

### POS-5 — Discounts, cancellations, approvals by notification, day close, basic reports

**Needs:** POS-4; PKQ-10. PKQ-11 only changes the report list. PKQ-28 (answered 2026-12-11): a Cashier may also close the day (R-75); day close does not log out the department screens (PKQ-29, R-25).

**Scope:** discount request (percent or amount on the bill, with a reason); cancellation request for sent lines, a whole order, a paid bill (refund) or a delivery order that came back; Approve / Reject from the notification or the request list; the department screen shows a cancellation until "Seen"; "food was already made" recorded; day close with checks; day report and sales reports.

**Data model**

| Table | Key columns |
|---|---|
| `pos_approval_request` (from POS-3, kind CREDIT_OVER_LIMIT) | adds `kind` DISCOUNT / CANCEL_LINES / CANCEL_ORDER / VOID_PAID_BILL, `order_id`, `bill_id`, lines, discount kind and value, `amount`, `reason`, `requested_by`, `status` PENDING / APPROVED / REJECTED / WITHDRAWN, `decided_by / at`, `live_version`; one PENDING per order |
| `pos_bill_discount` | `bill_id`, `request_id`, kind, value, `amount`, `reason`, `approved_by` |
| `pos_cancellation` | `order_id`, `line_id`, `quantity`, `reason`, `food_made`, `request_id`, `approved_by` — the wastage record; no stock row |
| refunds | `pos_payment` rows with a negative amount, linked to the payment they reverse; cash refunds are a `pos_cash_entry` of kind REFUND in the refunding cashier's shift |
| `pos_business_day` (close), `pos_day_summary` | close fields; totals stored at close |
| changes | `pos_bill.status` gains VOID; `pos_order_line.status` CANCELLED is used; `pos_delivery_handover.status` gains RETURNED |

**Permissions:** `pos.discount.request`, `pos.cancel.request` (Cashier); `pos.discount.approve`, `pos.cancel.approve`, `pos.report.view` (Owner, Manager); `pos.day.manage` from POS-2.

**API outline:** `POST /api/pos/orders/:id/approval-requests` · `POST /api/pos/approval-requests/:id/decision` (with the P1a headers `X-Notification-Id` / `X-Notification-Channel`) · `POST /api/pos/approval-requests/:id/withdraw` · `POST /api/kds/tickets/:id/ack-cancel` · `POST /api/pos/days/:id/close` · `GET /api/pos/reports/day` · `GET /api/pos/reports/sales?from&to&group=` (paged). A second decision answers `409 ALREADY_DECIDED` and is shown as the outcome, not as an error (P1a).

**Screens:** request dialog on the order; "Waiting for approval" state on the POS; approver's notification and request list; cancellation mark and "Seen" on the department screen; day close (list of what is still open); day report; sales reports.

**Notifications / live:** the two approval events, `pos.day_closed`; `POS_ORDER`, `KDS_TICKET`. **Stock effect: none in POS-5** (wastage is a record with a reason, not a stock movement). When POS-6 exists, a line cancelled after Ready reverses its deduction (R-88); whichever of POS-5 and POS-6 is built second wires the cancellation to the reversal.

**Acceptance**

1. Given a cashier's discount request with a reason, then every holder of `pos.discount.approve` gets it within 1 second with Approve / Reject, the bill cannot be paid while it waits, an approval changes the total on the POS within 1 second, and a rejection leaves it unchanged.
2. Given a requester who also holds the approve code, when he decides his own request, then it is refused (PKQ-10 decides whether a Manager's own discount needs a request at all).
3. Given a cancellation of a sent line, when it is approved, then the line is struck through on the department screen with an alert until "Seen", "food made" is recorded, the total is recalculated and nothing is deleted.
4. Given a paid bill, when its cancellation is approved, then negative payments are written per method, a cash refund leaves the refunding cashier's account, a credit part lowers the customer's outstanding by a linked REVERSAL entry (R-47), and the original bill stays, marked void and linked.
5. Given a delivery order with a rider, when its cancellation is approved, then it leaves his outstanding.
6. Given two approvers deciding at once, then one decision is saved and the other sees "Already approved by …".
7. Given open shifts, unpaid orders or waiting requests, then day close is refused with the list; a rider still out with an order or his change does not block it, but then only a Manager / Owner closes it after confirming the list (PKQ-43, R-66); after the close the day cannot change, the report is stored, and the next day's tokens restart. A Cashier holding `pos.day.manage` can close the day under the same checks and is not shown the day report without `pos.report.view`. Department screen sessions stay open after the close (R-25).
8. Given the day report, then sales by method equal the payments, expected cash per shift equals the cash account, counted cash and difference per shift show who closed and who reviewed (R-51), credit bills and collections are listed by customer (R-47), and every discount and cancellation shows requester, approver and reason.
9. Speed: request → approver and decision → POS each within 1 second; the day report answers under 200 ms (95%) from the stored summary (before close it is measured and reported).

**Out of scope:** discount limits per role without approval (the Owners set those later); promo codes; loyalty; escalation timers (built off, NQ-3); phone push and reports outside the restaurant (need hosting); stock movements (POS-6) and wastage quantities; Accounts entries.

---

### RCP-1 — Menu recipes (Inventory)

**Needs:** POS-1 (menu item sizes and add-ons exist). PKQ-25 answered 2026-12-10: a recipe names the Upper Kitchen's prepared item (CONFIRMED); it lists raw items only for what the department adds itself (DEFAULT, Master, from the recommendation) (R-110). PKQ-26 (still open) only for changes after the first entry. Added 2026-12-10 because the owner chose recipes for all items now (R-84).

**Scope:** a recipe for every menu item size, and optionally for an add-on (R-87); lines of stock item (raw or WIP, R-110), pack / unit and quantity; every change is a new version and old versions stay readable; a list of active menu sizes without a recipe; optional recipe import from a spreadsheet (ADR-0017 pattern: preview → check → import), because the owner must enter recipes for the whole menu.

**Data model** (Inventory; outline)

| Table | Key columns |
|---|---|
| `menu_recipe` | `branch_id`, `sale_ref_kind` SIZE / ADDON, `sale_ref_id` (a POS menu size or add-on id, read through POS's menu read contract), `version`, `status` ACTIVE / REPLACED, `valid_from`, `created_by`; one ACTIVE per sale reference; insert-only |
| `menu_recipe_line` | `recipe_id`, `item_id`, `pack_variant_id` (optional), `quantity`, `quantity_base` (in the item's base unit, through the pack factor; never guessed, ADR-0007) |
| `menu_recipe_audit` | append-only: who, when, before / after |

**Permissions:** `recipe.view`; `recipe.manage` (requires `recipe.view`; starting roles Owner, Manager). DEFAULT (Master); see PKQ-26 for the owner-approval rule of INV §9.

**API outline:** `GET /api/inventory/recipes?search=&missing=` (menu sizes and add-ons with their recipe state, paged) · `GET / PUT /api/inventory/recipes/:kind/:refId` (PUT writes a new version) · `GET /api/inventory/recipes/:kind/:refId/history`.

**Screens:** Recipes list ("recipe / no recipe"), recipe form, history.

**Stock effect: none.**

**Acceptance**

1. Given a menu size, when a recipe is saved, then it is version 1; a change writes version 2 and version 1 stays readable with who and when.
2. Given a line with a quantity of 0 or less, an inactive item, or a pack that is not of that item, then it is refused and nothing is saved.
3. Given a user without `recipe.manage`, then saving is refused (403).
4. Given a deal, then it cannot have a recipe of its own; its parts use their sizes' recipes.
5. Given the "no recipe" list, then it shows every active menu size without a recipe.
6. Speed: the list answers under 200 ms (95%) with the full menu, paged.

**Out of scope:** costing and valuation; Upper Kitchen batch recipes and production (Production module; the simple batch entry is PRD-0); yields; the approval flow for changes, until PKQ-26 is answered.

---

### PRD-0 — Upper Kitchen batch entry (outline)

**Needs:** PKQ-25 (answered 2026-12-10, R-110, R-111). The option he picked says: "Upper Kitchen batch banane par saada entry kare ('20 dough ball bane') aur department ko bheje", so the entry is **CONFIRMED in principle**. The WIP items the Upper Kitchen makes (dough ball, gravy, marinated chicken …) exist as Inventory items of type `WIP_SEMI_FINISHED`. Needs only Inventory, so it may be built beside the POS slices; it comes before POS-6 (R-08). Added 2026-12-10. Everything below is DEFAULT (Master).

**Scope (kept simple):** the Upper Kitchen records "a batch of a WIP item was made": item, quantity (in a pack or the base unit), optional note. The WIP stock goes up at the Upper Kitchen location. The batch then goes to a department location by an ordinary transfer (ADR-0016; Kitchen → Kitchen, see the design point in B.8). **No raw material is deducted by this entry**: until the Production module's batch recipes, the raw materials used show in the Upper Kitchen's daily count difference (R-111). A wrong entry is corrected by a linked reversal entry with a reason; nothing is edited or deleted.

**Who:** a Kitchen user linked to the Upper Kitchen location (ADR-0019 D-02) records batches for that location only. Owner and Manager can see every batch. Permissions (DEFAULT, names may change in the design): `production.batch.record` (Kitchen role of the Upper Kitchen; Owner, Manager) and `production.batch.view` (Owner, Manager; the Kitchen user sees his own location's batches). Owners change these on the matrix (ADR-0015).

**Data model (outline; Inventory):** ledger type `PRODUCTION_OUTPUT` (and its linked reversal) at the Upper Kitchen location; `production_batch` (`branch_id`, `request_id` (the `Idempotency-Key`, unique per branch), `location_id`, `item_id`, `pack_variant_id` optional, `quantity`, `quantity_base`, `note`, `recorded_by`, `reversal_of`), insert-only; append-only audit in the same transaction (actor, role, before / after).

**Rules:** only `WIP_SEMI_FINISHED` items; quantity above 0; only at the Kitchen user's own location; an approval item (ADR-0019 D-01) at a kitchen follows the Owner / Manager stock-gain rule of ADR-0019 unless the Architect proposes otherwise (to be checked in the design).

**Live:** the existing STOCK_POSITION (only `stock.view`). **Stock effect:** WIP up at the Upper Kitchen location only.

**Acceptance (outline)**

1. Given a Kitchen user of the Upper Kitchen, when he records "20 dough balls made", then the Upper Kitchen's dough ball stock goes up by 20 once (a retry with the same key writes once), with who and when in the audit.
2. Given a Kitchen user of another kitchen, or a non-WIP item, or a quantity of 0, then it is refused and nothing is written.
3. Given a wrong entry, when it is reversed with a reason, then a linked reversal is written and the original stays.
4. Given a transfer of 20 dough balls to the Pizza location, then Upper Kitchen goes down and Pizza goes up by 20; no raw material moves.
5. Given an Owner or Manager, then the batch list shows every batch, paged; a Kitchen user sees only his location's batches.
6. Speed: the entry answers under 200 ms (95%).

**Out of scope:** batch recipes and raw-material deduction (Production module); yields and costing; planning batches.

---

### POS-6 — Stock from sales (outline)

**Needs:** POS-2, RCP-1 and PRD-0; PKQ-22, PKQ-23, PKQ-24 answered 2026-12-10 (R-107 to R-109); the Architect's design point on department locations (B.8); a new ADR that extends ADR-0018 to sale movements (R-89); the department locations created and stocked on the first day (R-109). Added 2026-12-10 (R-80, R-83 to R-89, R-107 to R-111). Before the trial (R-84).

**Scope:** department locations (DEFAULT `KITCHEN`-type, design point in B.8), supplied straight from the Store (R-107); link each POS department to one Inventory location (R-83; POS setup, `pos.setup`); Inventory's **stock-from-sales contract**; Ready deducts, take-back and cancel after Ready reverse; a list of sales without a recipe; department locations on the minus list and in the daily day-close count (R-108); the first-day steps (R-109: count the Lower Kitchen, transfer each item to its department; the Lower Kitchen location stays open, DEFAULT).

**The contract (Inventory owns it; POS calls it; POS never writes an Inventory table):**

- Deduct: order line reference, Ready sequence, department location, menu size, add-ons, quantity, actor (the screen, or the cashier when the Ready came from a handover confirmation, R-39 / PKQ-31). Inventory reads the recipe in force, multiplies by the quantity, and writes `SALE` stock movements (a new ledger type) at that location, linked to the order line and the recipe version.
- Idempotent per order line and Ready sequence: the same call twice writes once and answers the first result.
- Reverse: order line reference, reason, actor. Writes a linked `SALE_REVERSAL` once for the last open deduction (take-back of Ready; cancel after Ready). Cancel before Ready calls nothing.
- Never refuses for missing stock (R-89): the balance may go below zero and shows on the minus list. A size without a recipe writes nothing and is recorded on the "sold without recipe" list.
- A deal deducts only through its parts; an add-on's recipe is deducted at the line's department location.
- Inside POS's Ready transaction or through the outbox: **the Architect decides** in the detailed design (consistency against the Ready speed target).

**Data model (outline):** POS: `pos_department.stock_location_id`. Inventory: ledger types `SALE` / `SALE_REVERSAL`; `sale_consumption` (order line reference, Ready sequence, location, recipe version, status, reversal link), insert-only.

**Live:** the existing STOCK_POSITION (only `stock.view`). A station login never receives a stock figure; the Ready answer carries none.

**Acceptance (outline)**

1. Given "Pizza Large" with the recipe 1 dough ball + 0.15 kg cheese and the Pizza department linked to the "Pizza" location, when the cook presses Ready on a line of quantity 2, then that location goes down by 2 dough balls and 0.3 kg cheese, once.
2. Given a retried or double Ready, then one deduction exists. Given a take-back, then it is reversed; Ready again deducts again. Given a handover confirmed at the counter before Ready (R-39), then the lines deduct once at that moment with the cashier as actor; a later Ready from the department deducts nothing more.
3. Given a cancellation approved after Ready, then the deduction is reversed and linked; before Ready, nothing is written.
4. Given a deal, then only its parts' recipes are deducted.
5. Given too little stock, then Ready still succeeds, the balance goes below zero and shows on the minus list.
6. Given a size without a recipe, then Ready succeeds, nothing is deducted, and the sale is listed.
7. Given transfers and a count after sales, then transfers stay moves and the finalised count writes only the difference (R-86, R-108).
8. Given a recipe line of 1 dough ball (WIP, R-110), then Ready deducts the dough ball at the department location, not maida or oil.
9. Speed: Ready of a 10-line ticket answers under 200 ms (95%).

**Out of scope:** costing and valuation; Upper Kitchen production (the batch entry is PRD-0); a wastage stock-out (the count shows wastage, R-86); reorder.

---

### PUR-1 — Purchaser role, assigned POs, record a purchase with the bill photo

**Needs:** plan approved and PKQ-01 (both 2026-12-10); PKQ-12, PKQ-13, PKQ-14 (answered 2026-12-11: R-101 to R-103). Does not depend on the POS slices.

**Scope:** role Purchaser; assign a PO to a purchaser (PO form, PO list); phone screens: My orders, the order's lines (with current stock and the last two prices, each by permission: R-91, R-92), record a purchase (shop, lines with quantity and rate, bill number, photos), My purchases; cancel own purchase while the store has received nothing against it; the PO page shows the purchaser's purchases with photos.

**Data model**

| Table | Key columns |
|---|---|
| `purchase_order` (Inventory, additive) | `assigned_purchaser_id`, `assigned_at`, `assigned_by`; changeable only while the PO is ISSUED or PARTIALLY_RECEIVED; audit action ASSIGN |
| `purchaser_purchase` | `purchase_number`, `purchase_order_id`, `purchaser_id`, `supplier_id` **or** `shop_name` (PKQ-13), `bill_no`, `purchased_on`, `total`, `payment` CASH / CREDIT, `no_bill` + note (PKQ-14), `status` RECORDED / CANCELLED, `cancel_reason`, `live_version` |
| `purchaser_purchase_line` | `purchase_id`, `purchase_order_line_id`, `quantity` (the PO line's pack), `rate`, `amount` |
| `purchaser_photo` | `purchase_id`, stored file name, type, `size_bytes`, `sha256`, `uploaded_by`; the file is on the server disk |
| `purchaser_purchase_request`, `purchaser_purchase_audit` | idempotency; audit |

**Permissions:** `po.assign` (requires `po.view`; Owner, Manager); `purchaser.po.view` — see purchase orders assigned to me; `purchaser.purchase.record` (requires `purchaser.po.view`); `purchaser.price.view` — the last two purchase prices and the PO rate (requires `purchaser.po.view`; R-92); `purchaser.stock.view` — the current store stock of the items on my assigned POs (requires `purchaser.po.view`; R-91); `purchaser.purchase.view_all` — purchasers' purchases with photos (Owner, Manager). Purchaser starts with the four codes `purchaser.po.view`, `purchaser.purchase.record`, `purchaser.price.view`, `purchaser.stock.view` (owner 2026-12-10); an Owner can block the price or stock code for one purchaser (ADR-0015 per-user Block).

**API outline** (a narrow set; answers carry display names, so the Purchaser needs no Inventory permission; a stock figure appears only as below): `GET /api/purchaser/orders` and `/:id` (lines: item, brand, pack, ordered, bought so far, still to buy; with `purchaser.price.view` also the last two receipt rates with dates and the PO rate; with `purchaser.stock.view` also each store location's balance of the item and the total, through Inventory read contract (4)) · `GET /api/purchaser/shops?search=` (names only) · `POST /api/purchaser/photos` (the body is the image; answer `{ photo_id }`) · `POST /api/purchaser/purchases` (`Idempotency-Key`) · `GET /api/purchaser/purchases` (own; with `view_all`: `?purchase_order_id=`) · `POST /api/purchaser/purchases/:id/cancel` · `GET /api/purchaser/photos/:id` · `POST /api/inventory/purchase-orders/:id/assign` and `GET /api/purchaser/users` (names of active purchasers, for `po.assign`); PO answers gain `assigned_purchaser_name`. Main errors: a PO not assigned to the caller answers `404`; `409 PO_NOT_OPEN`, `409 PHOTO_REQUIRED`, `413 PHOTO_TOO_LARGE`, `415 PHOTO_TYPE_NOT_ALLOWED`, `409 PURCHASE_ALREADY_RECEIVED`.

**Photos (no new dependency):** the phone's camera or gallery through the normal file picker (works on plain HTTP); the browser shrinks the picture before upload (long side about 1 600 px, about 500 KB); the server accepts only JPEG / PNG / WebP up to a fixed size (2 MB, technical), checks the real type from the file's first bytes, checks the permission before reading the body (as the import route does), stores the file under a random name in an upload folder outside the website and outside the project, and serves it only to its uploader and to `purchaser.purchase.view_all` holders. Photos are never deleted. The nightly backup must include the folder.

**Screens:** phone: My orders → order → "Bought" form → photo → Save; My purchases. ERP: "Purchaser" picker on the PO form, filter on the PO list, "Purchases" tab with photos on the PO page.

**Live / notifications:** `PURCHASER_PO`, `PURCHASER_PURCHASE`; `purchaser.po_assigned`, `purchaser.purchase_recorded`. **Stock effect: none**, and no purchase record (R-82).

**Acceptance**

1. Given two purchasers, then each sees only the POs assigned to him; another PO's id answers `404`; an unassigned PO leaves his list within 1 second.
2. Given any purchaser route, then a stock figure appears only for a caller holding `purchaser.stock.view`, only for items on his assigned POs, and only as store balances and their total (a contract test over every route); without the code no answer or live event contains a stock quantity or balance. Without `purchaser.price.view` no answer contains a rate or price of any kind; with it, exactly the last two receipt rates of that item + pack with their dates and the PO rate. An Owner's Block of either code for one purchaser takes effect on his next request.
3. Given a purchase with shop, lines (quantity > 0, rate > 0) and a photo (or the PKQ-14 "Bill nahi mila" tick with a reason, R-103), then it is saved with a number and shows on the PO page with the photo; stock and purchase records are unchanged. Without a photo and without the tick, or with the tick and no reason, it is refused. A "Bill nahi mila" purchase is marked and can be filtered for `purchaser.purchase.view_all` holders (R-103, DEFAULT form).
4. Given one PO line bought at two shops, then both purchases are saved and "bought so far" is their sum; more than ordered is saved and marked.
5. Given a file that is not an image or is too large, then it is refused; a stored file equals what was uploaded (`sha256`); only its uploader and `view_all` holders can open it.
6. Given his own purchase with nothing received against it, when he cancels it with a reason, then it stays, marked cancelled; once the store has received against that PO line the cancel is refused.
7. Given a retry with the same key, then one purchase exists.
8. Speed: My orders opens with one request under 200 ms (95%) and under 2 seconds on a mid-range phone, warm; the photo starts uploading as soon as it is chosen, so Save itself shows under 300 ms.
9. Given a shop that is not in the list, when he types its name, then the purchase keeps the typed name and no supplier is created; given a shop from the list that is not the PO's supplier, then it is saved; in both cases the Store's receipt stays under the PO's supplier (R-102).

**Out of scope:** advance and account (PUR-2); matching screen (PUR-2); items that are not on a PO; stock of items not on his POs, stock movements or history, kitchen or department balances; creating suppliers from the phone; use in the market without the restaurant WiFi (hosting); reading the bill automatically; supplier payments and ledger.

---

### PUR-2 — Advance cash account, settlement, store matching

**Needs:** PUR-1; PKQ-15, PKQ-16.

**Scope:** advance to a purchaser; his account (advance, cash purchases, other expenses, balance); settlement (cash returned, shortfall paid, rest carried forward); the goods receipt form starts from the purchaser's entries; matching list with differences; review of a difference.

**Data model**

| Table | Key columns |
|---|---|
| `purchaser_cash_entry` | `purchaser_id`, `kind` ADVANCE / PURCHASE / PURCHASE_CANCELLED / EXPENSE / RETURNED / PAID_TO_PURCHASER / ADJUSTMENT, signed `amount`, `purchase_id`, `settlement_id`, `reason`, `recorded_by`; append-only; the balance is its sum, never stored. The migration adds PURCHASE rows for cash purchases already recorded in PUR-1 |
| `purchaser_settlement` | `settlement_number`, `purchaser_id`, `balance_before`, `returned_amount`, `paid_amount`, `balance_after`, `settled_by`, note |
| `purchaser_match_review` | `purchase_order_line_id`, `outcome` ACCEPTED / ADJUSTED, note, `cash_entry_id`, `reviewed_by / at` |
| matching | derived per PO line — ordered, bought (purchaser), received (store) — never stored (the ADR-0010 D-04 pattern) |

**Permissions:** `purchaser.account.own`, `purchaser.expense.record` (Purchaser; the second per PKQ-15); `purchaser.advance.give`, `purchaser.account.view_all`, `purchaser.account.settle`, `purchaser.match.view`, `purchaser.match.review` (Owner, Manager). Server rule: a purchaser can never record his own advance, settlement or adjustment.

**API outline:** `GET /api/purchaser/account` (own entries, paged, and balance) · `POST /api/purchaser/expenses` · `GET /api/purchaser/accounts` and `/:userId` · `POST /api/purchaser/accounts/:userId/advances | settlements | adjustments` · `GET /api/purchaser/matching?status=` (paged; rates only for callers with `purchase.view`) · `POST /api/purchaser/matching/:poLineId/review` · the PO detail answer gains, per line, the purchaser's bought quantity and rate for callers with `receipt.create`.

**Screens:** phone: My account, add expense. ERP: Purchasers (balances, give advance, settle); Matching list; the goods receipt form against a PO shows "Purchaser recorded: quantity / rate" beside each line and starts filled with them — the Store Keeper changes what he counts (the same idea as the transfer receive form, ADR-0016 D-03). All existing receipt rules stay.

**Notifications:** `purchaser.advance_given`, `purchaser.match_difference` (no figures in the text). **Stock effect:** only the existing goods receipt, unchanged: one stock movement and one purchase record per receipt line. Purchaser entries create neither, so no purchase is counted twice.

**Acceptance**

1. Given an advance of 20 000 recorded by a Manager, then the purchaser's account shows it within 1 second; a purchaser's own request to record an advance is refused.
2. Given a cash purchase of 3 500, then the balance is 16 500; cancelling the purchase brings it back; a credit purchase leaves the balance unchanged.
3. Given a balance of 4 200, when 4 200 is returned at settlement, then the balance is 0 with who and when; given a balance of −300, when 300 is paid to him, then it is 0; a part settlement carries the rest forward; no entry is ever edited.
4. Given purchaser entries on a PO, when the Store Keeper opens the receipt, then quantities and rates start from them; when he receives 9 of 10, then matching shows −1 on that line, reviewers are told, and the purchaser's account changes only if a reviewer posts an adjustment with a reason (PKQ-16).
5. Given a receipt, then it writes the stock movement and the purchase record exactly as today (the S-05 / S-06 tests pass unchanged) and the purchaser's entries write neither.
6. Given a caller without `purchase.view`, then the matching answer has no rates.
7. Speed: the account and the matching list each open with one request under 200 ms (95%), paged.

**Out of scope:** supplier ledger and payments (Accounts); linking advances to an Accounts cash book; automatic deductions from a purchaser; approval of purchases above a price; price alerts.

---

### After the slices, before the trial

Local server installed on the restaurant PC (ADR-0022 D-03, with the owner's approval) · migrations run there (owner's approval) · menu imported · **recipes entered for every menu item** (R-84: a large data entry by the Owners / Managers; the trial may start later because of it, as the owner accepted) · department stock locations created and stocked on the first day: count the Lower Kitchen, then transfer each item to its department (R-107, R-109) · Upper Kitchen batch entry (PRD-0) in use, so WIP items are in stock before sales deduct them (R-111) · users, departments, POS counters and riders set up · receipt printers checked on every POS (D.3) · staff shown the screens · the "before the trial" questions in D.5 answered.

---

## Part D — Risks, approvals, and the local server

### D.1 What needs the owner's approval before building

| # | Approval | Blocks | Note |
|---|---|---|---|
| 1 | This plan (R-01) | Everything | **Given 2026-12-10** |
| 2 | Module boundaries: POS and Purchaser (C.0.1) and the Inventory boundary (Q-025) — PKQ-01 | POS-1, PUR-1 | **Given 2026-12-10 with changes** (stock from sales, purchaser sees stock and prices); recorded in MODULE-BOUNDARIES.md. The rest of the Inventory draft (Q-025) stays open |
| 3 | Station login for department screens (PKQ-03) — changes ADR-0005 for these screens only | POS-2 | **Given 2026-12-10**; ADR-0023; Security design review still required |
| 4 | Department screens stay logged in (PKQ-04) — changes the ADR-0014 session rule for one role | POS-2 | **Given 2026-12-10**; ADR-0023. **Changed 2026-12-11 (PKQ-29):** no automatic logout at all (no 16-hour maximum, not at day close); ADR-0023 update 2026-12-11; Security design review still required |
| 4a | Acceptance of the risk that a department screen login never expires (PKQ-29, R-25): a stolen station login stays valid until someone ends it, limited to that department's tickets | POS-2 merge | **Given 2026-12-11** (question form, 13:55): picked "Haan, qubool hai" — option description: "POS-2 main mein ja sakega." (question in B.10). ADR-0023 "Update 2026-12-11 (2)"; D.5. The POS-2 merge still needs QA and Security / Review on its final commit (the design review of the revised contract was PASS WITH NOTES). The plain-HTTP acceptance (ADR-0022) is a separate item and still pending |
| 5 | New roles (Cashier, Station, Purchaser) and the starting permissions in Part C | The slice that adds each | Starting values only; the Owners change them on the matrix (ADR-0015) |
| 6 | The remaining business answers PKQ-02, PKQ-10, PKQ-11, PKQ-15, PKQ-16, PKQ-26 (PKQ-22 to PKQ-25 answered 2026-12-10; PKQ-05 to PKQ-08, PKQ-12 to PKQ-14, PKQ-27 to PKQ-38 answered 2026-12-11; PKQ-09, PKQ-39 to PKQ-43 answered 2026-12-12) | The slice named in B.10 | Asked a few at a time, before each slice |
| 6a | Stock from sales: sale movements may take a department location below zero (R-89) — extends ADR-0018 | POS-6 | New ADR; DEFAULT until the owner says otherwise |
| 6b | Upper Kitchen batch entry (PRD-0) — CONFIRMED in principle by the PKQ-25 option text (R-111) | POS-6 | **Given 2026-12-10** in principle; its details are DEFAULT (Master) and shown to him with the slice |
| 7 | Running migrations on `erp_local` / the restaurant server; installing or updating the server PC | Trial | AGENTS.md; ADR-0022 D-03 |
| 8 | Any new dependency | — | **None is proposed** (D.2) |

### D.2 New dependencies: none proposed

| Need | Chosen way (nothing new to install) | Not chosen, and why | Come back to the owner if |
|---|---|---|---|
| Receipt and token printing | Browser print with a receipt stylesheet to the PC's default printer; Chrome's kiosk-printing switch; drawer opened by the printer driver | A print server, a browser print helper program or a printer-language library: each is new software on the server or on every POS, to maintain and secure | Printing is too slow, the layout is wrong on the restaurant's printers, or the drawer cannot be opened by the driver |
| Bill photo upload | The image as the request body (the way the import route already takes a file body), shrunk in the browser first | A multipart upload library; an image-processing library on the server | Phones cannot shrink the photos, or photos must be changed on the server |
| Photo storage | A folder on the server disk, outside the website and the project, with a size limit per photo; a database row per file with its checksum | Cloud storage (needs internet and an account); photos inside the database (large backups) | Disk space or backup time becomes a problem |
| Sound on a new ticket | The browser's own audio | — | — |
| Tax authority connection | **Deferred.** No tax now (PKQ-07, 2026-12-11); a tax setting built and switched off (R-45) | Building an integration before the authority and its rules are known (PQ-15) | When tax is to be added (owner: "bad ma lagna ga"): rate, mode and authority from his tax consultant (PQ-15); if a live connection is required it becomes its own slice |

### D.3 What the owner arranges (hardware and setup)

1. One screen per kitchen department, on the restaurant network, with a speaker: a tablet, or one of the restaurant's PCs with a monitor. Touch is best; a mouse works.
2. A receipt printer on every POS PC, installed in Windows as the default printer. **Before POS-3 is built, a test receipt page is printed from Chrome on each POS PC** to learn the paper width and whether the drawer opens; the layout is fixed from that.
3. The server PC on the UPS with a fixed network address (ADR-0022 D-01); the upload folder and the backup folder on a disk with free space.
4. The Purchaser's phone on the restaurant WiFi.
5. Staff devices on a network whose password guests are not given (D.4). Owner, 2026-12-10: "Customers ko WiFi nahi dete" — customers are not given WiFi. Master's reading: customers are not given the WiFi password, so normally only staff devices join.
6. The recipes of every menu item (R-84), entered by the Owners / Managers before the trial.

### D.4 How this fits "local server first" (ADR-0022)

| Works now, on the restaurant network | Waits for the online server (HTTPS) |
|---|---|
| POS, department screens, live tickets and "ready" under 1 second, in-app approvals with Approve / Reject, receipt printing, rider and shift work, day close, the Purchaser screens on WiFi, taking a photo through the file picker | Phone push and lock-screen approval (an approver must have the ERP open inside the restaurant); installing the app on a phone and any offline use (browsers allow these only on HTTPS); the Purchaser app in the market; owner reports outside the restaurant; online orders |

- Nothing in this plan needs the internet. Everything is the same stack and the same database, so moving to a VPS later is copy and restore (ADR-0022 D-02); the Purchaser app then works in the market without a rebuild. Until then he enters purchases on the WiFi when back (PKQ-12, CONFIRMED 2026-12-11, R-101).
- Order, bill and token numbers are made on the one local server, so they stay unique; records carry the server's node id for the later sync (P4).
- Plain HTTP on the network: logins and data are not encrypted on the wire. Until HTTPS exists, guests must not be given the staff WiFi password. Owner, 2026-12-10: "Customers ko WiFi nahi dete". Master's reading: customers are not given the WiFi password, so normally only staff devices join. The risk is smaller, not gone; his formal acceptance of the plain-HTTP risk is still pending (ADR-0022).
- One server PC is one point of failure. UPS: present (owner, 2026-12-10). Recommended fallback if the server or network is down: a paper bill book, entered later by a Manager (PQ-33, not answered).

### D.5 Risks

| Risk | Effect | Handling |
|---|---|---|
| Sales reduce stock (R-80) and the same material leaves stock twice | Wrong stock; count differences that are not real | POS-1 to POS-5 move no stock. Only POS-6 does, through the one Inventory contract, idempotent per order line, with linked reversals. Transfers stay moves (INV-22); the count writes only the difference (R-86); a deal deducts only through its parts. PKQ-22 to PKQ-24 answered 2026-12-10 (R-107 to R-109). WIP items go up only through the batch entry (PRD-0), so a dough ball is not counted both as raw materials and as WIP |
| Recipes for every menu item before the trial (R-84) | Much data entry by the Owners / Managers; the trial starts later; a wrong recipe gives wrong stock | The owner accepted the later trial. "No recipe" list; optional spreadsheet import (RCP-1); recipe history; the first days' counts show wrong recipes as large differences |
| Upper Kitchen raw materials not deducted per batch (R-111) | The Upper Kitchen's count difference mixes batch use with wastage | Accepted until the Production module's batch recipes; the Manager reads the Upper Kitchen difference knowing this |
| The Purchaser sees stock and prices (R-91, R-92) | Prices or stock seen by someone who should not | Only items on his assigned POs, only store balances, no values; two permissions an Owner can block per person; no prices or stock in notifications or live events (C.0.4) |
| Purchaser entry and store receipt both counted | Purchases and rates doubled | Only the receipt writes stock and rate history (R-82); reports use receipts |
| A department screen logs out, sleeps or loses the network | Orders not seen in the kitchen | ADR-0023 (no idle logout for these screens); the screen shows a clear "not connected" state and catches up on reconnect; the counter can print the slip (R-27); device set never to sleep |
| Shared station screen (no personal login) | Nobody is named for a "Ready" | Limited to its department and to Ready; no money or approvals; server-side refusal of other codes; stamped with the screen (ADR-0023, accepted by the owner, PKQ-03) |
| A department screen login never expires (PKQ-29, R-25) | A stolen or copied station password or session keeps working until someone ends it | Follows from the owner's answer (the risk was not in the PKQ-29 form; the Master explained it to him 2026-12-10); **accepted by the owner 2026-12-11** ("Haan, qubool hai", B.10; ADR-0023 update (2)); the reach is only that department's tickets (Ready, take-back, Seen), no money, prices or approvals; it sees no stock, though from POS-6 its Ready and take-back cause stock movements (D-01). An Owner's "End session" or a password reset ends it at once. DEFAULT (Master / Security): a new login of the same `STATION` user ends its other sessions, so a second use shows on the real screen as a logout; Users lists every open station session with its last use; before the VPS move, station logins limited to the restaurant network or known devices (ADR-0023 D-03) |
| Approver not at an open ERP | A discount or cancellation waits at the counter | Every authorised person is told at once (R-71); a Manager keeps the ERP open on a PC or phone on the network; phone push after hosting |
| Cash differences nobody owns | Short cash cannot be traced | Cash account per cashier shift; rider money to the receiving cashier (R-61). The owner chose that the cashier closes his own shift seeing the expected cash (PKQ-06, R-51), so there is no blind count and no second person at the close: a cashier can type the expected figure while the drawer is short, and the shortage then shows only when the cash is handed over. Handling: counted, expected and difference stored with who closed, never changed; every closed shift goes to the Manager / Owner for review ("Manager baad mein dekhe"); the day report shows each shift's difference |
| Credit (udhaar) not paid back | Loss | Only customers allowed credit, within each one's limit (PKQ-08, R-47); credit and limits set by Owner / Manager, every change recorded (PKQ-33); over the limit only with an Owner / Manager approval, which does not raise the limit (PKQ-32); outstanding per customer shown at billing and in the day report; collection at the POS and old balances entered before the trial (PKQ-34) |
| An over-limit approval waits with nobody at an open ERP | The customer waits at the counter | Same as other approvals: every holder of `pos.credit.approve` is told at once; the cashier can withdraw and take cash or card; phone push after hosting (R-72) |
| A rider keeps cash for days | Loss | Outstanding per rider with age, on every POS and in the day report (R-66) |
| Amounts and reasons inside approval notifications | Data seen by the wrong person | In-app payload only, for the logged-in approver; short titles; Security review (C.0.4) |
| Uploaded files | A harmful file, a full disk | Type checked from the bytes, size limit, random names, stored outside the website, never run, served only to authorised users; disk space watched |
| Photos not in the backup | Bill proof lost with the disk | Backup scripts and BACKUP-RESTORE.md extended to the upload folder in PUR-1 |
| Receipt printers differ | Wrong width, no drawer kick | Test print before POS-3 (D.3) |
| Tax rules unknown (PQ-15) | A bill without tax may become wrong once tax applies | Owner: no tax now, tax later (PKQ-07, 2026-12-11). The tax setting is built off, with both modes, so it can be switched on without a rebuild; rate, mode and authority from his consultant before it is switched on |
| `restaurant-cash-control` already handles delivery cash (Q-024) | Two systems for rider cash | POS-4 covers only handover, outstanding and payment; Q-024 decided with the Delivery module |
| Busy hour: many orders, 3–5 POS and all department screens | Slow screens | One request per action, cached menu, indexes for every list, events instead of reloads; QA measures the ADR-0021 targets on every slice |
| The plan's DEFAULT rules are treated as owner decisions | A wrong rule gets built and is hard to change | Part B marks each. Approving the plan lets the team build with the DEFAULT rows; they stay DEFAULT and the owner may change them. Only what he says himself is recorded as CONFIRMED, with his words |

**Before the trial (not before building):** whether today's software keeps running beside the ERP during the trial (Q-023; recommended: yes, starting with one POS); the paper fallback (PQ-33); each credit customer's old balance entered once (PKQ-34, answered 2026-12-11); backups of the restaurant server (Q-022). Tax: none now (PKQ-07, answered 2026-12-11); rate, mode and authority (PQ-15) before tax is switched on.
