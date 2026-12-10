# POS counter + Kitchen department screens + Purchaser app — plan for the owner's approval

Version: 0.1 | Date: 2026-12-10 | Authors: Requirements Analyst + Architect (for the Master)
Status: **PLAN, waiting for the owner's approval.** Nothing here is built. The owner said on 2026-12-10: "pehlay plan bnna phir kam krna" — no POS, Kitchen screen or Purchaser code, and no migration, before he has seen and approved this plan.

## 0. How to read this

| Mark | Meaning |
|---|---|
| **CONFIRMED** | The owner said it. His words (or the record) and the date are given. |
| **DEFAULT** | The Master's or the team's assumption so that work can be planned. The owner may change it at any time. It is not an owner decision. |
| **OPEN** | Must be answered before the slice that needs it. Each has a recommendation; a recommendation is not a rule. |

Parts: **A** the plan in plain words (for the owner) · **B** every rule with its status, and the open questions · **C** the build plan in slices (for the team) · **D** risks, approvals, and the local server.

Sources: [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (all "Owner answers" sections, 2026-12-09 and 2026-12-10); ADR-0020 (D-01 to D-05), ADR-0021 (speed), ADR-0022 (local server first), ADR-0019 (Kitchen role), ADR-0015 (permissions), ADR-0014 and ADR-0005 (login rules), ADR-0010 and ADR-0009 (purchase orders, goods receiving), ADR-0016, ADR-0018; [notifications-p1a-contract.md](notifications-p1a-contract.md); [live-data-events-contract.md](live-data-events-contract.md); [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md); generated [DATABASE.md](../reference/DATABASE.md) and [PERMISSIONS.md](../reference/PERMISSIONS.md).

Note for the Master: ADR-0022 exists only on branch `feat/local-server-install` (commit 106cb37), not on main, and it does not contain the "trial scope" update that the requirements file says was recorded in it.

---

## Part A — The plan in plain words

Marks at the end of a line: **[said]** = the owner said this · **[assumed]** = our assumption, you can change it · **[ask n]** = we need your answer (question PKQ-n in Part B).

### A.1 What is built before the store trial

1. Three things: the POS at the counters (order, bill, payment, shift cash); one screen for every kitchen department; the Purchaser app. **[said, 10 Dec]**
2. The Waiter app comes later. Until then the cashier enters dine-in orders at the counter. **[said / assumed]**
3. Everything runs on the server PC inside the restaurant. It works without internet. For now it can be used only on the restaurant network. **[said, 10 Dec]**
4. Selling does not change store stock yet. Stock from sales starts when recipes are in the system. **[assumed; ask 17]**

### A.2 Setup, done once by an Owner or Manager

1. Menu: categories and items. An item can have sizes; each size has its own price. An item can have paid add-ons (extra cheese). **[said]**
2. Deals: one fixed price. Inside a deal the customer chooses only from the choices written in the deal (for example the drink flavour). **[said]**
3. One price for dine-in, takeaway and delivery. Only an Owner or Manager changes a price. **[said]** Every change is saved with name and time. Old bills keep their old price. **[assumed]**
4. Departments: Pizza, Biryani, Cold drinks, Juice and so on. You add or rename them yourself. Each menu item belongs to one department. **[said]**
5. POS counters: 3 today. You can add more (5 or more) yourself. **[said]**
6. Users: each cashier has his own login. Each department screen has its own login; it can only see its orders and press Ready. **[assumed; ask 3]**
7. The menu is loaded from the list exported from today's software. Nobody types it again. **[said: export is possible; ask 2]**

### A.3 The cashier's work, step by step

1. The cashier logs in with his own name and password at a POS.
2. **Open shift.** He chooses the POS (POS 1, POS 2 …) and types the opening cash (float) in the drawer. **[assumed; ask 6]**
3. **New order.** He chooses the type: Dine-in (and the table), Takeaway, or Delivery (customer name, phone, address). **[said: the types; table list assumed]**
4. He taps the items. He chooses the size, adds add-ons, and types an instruction such as "no onion". For a deal he picks the choices. The system calculates the price. The cashier cannot type a price.
5. **Send.** Each department gets its part at once. A takeaway order gets today's token number (it starts from 1 every day). Every order also has a permanent number. **[assumed]**
6. **Payment:** cash, card or online. **[said]** For cash he types the amount given; the screen shows the change. One bill can be paid part cash, part card. **[assumed]**
7. When payment is taken: takeaway pays first and then the order goes to the kitchen; dine-in pays at the end; a delivery order is paid by the rider later. **[ask 5]**
8. The receipt and the token slip print on that POS's printer. A second print says "Duplicate". **[assumed]**
9. Forgot an item? He adds it to the same order. Only the new item goes to the kitchen.
10. A discount, or a cancellation after sending, needs approval from a Manager or Owner. The cashier types the reason and sends the request. The Manager sees it at once on his screen and presses Approve or Reject. **[assumed; ask 10]**

### A.4 The department screen in the kitchen

1. Each department's screen shows only its own items of every order: item, size, add-ons, instruction, token or table, and the minutes it has waited. It never shows prices. **[said: own screen, own items]**
2. A new order appears in under one second, with a sound.
3. The cook presses Ready on one item or on the whole ticket. A wrong press can be taken back. **[assumed]**
4. A ticket that waits more than 15 minutes changes colour. You can change the 15. **[assumed]**
5. If an item is cancelled (after approval), it stays on the screen with a line through it until the cook presses "Seen".
6. The Upper Kitchen gets no orders; it prepares in batches. **[assumed]**
7. No printers in the kitchen. If a screen breaks, the cashier prints that department's slip from the POS. **[assumed]**

### A.5 How the counter learns that an order is ready

1. Every POS shows three lists: "In kitchen", "Ready", "Done".
2. When one department is ready, the order shows "1 of 2 ready". When the last department presses Ready, the order moves to "Ready" on every POS within one second, with a sound. **[assumed: every POS]**
3. The cashier calls the token (or table, or rider), hands the order over, and presses "Done".

### A.6 Delivery orders and the rider

1. When the delivery order is ready, the cashier presses "Hand over" and chooses the rider's name. A rider slip prints. **[said]**
2. From that moment the bill amount is in the rider's name ("rider outstanding"). It is in no cashier's cash yet. **[said]**
3. When the rider comes back, he pays at any POS. That cashier opens "Riders", taps his name, ticks the orders he is paying, and presses "Payment received". **[said]**
4. The money goes into the account of the cashier who received it, not the POS that made the bill. **[said]** The sale itself still counts for the POS that made the bill. **[assumed]**
5. Orders he has not paid stay in his name. Owner and Manager can see every rider's outstanding at any time, and in the day report. **[assumed]**

### A.7 Shift close and day close

1. Each POS closes its own shift. The cashier counts the drawer and types the amount. He does not see what the system expects. **[ask 6]**
2. A Manager or Owner then sees: float + cash sales + rider payments + cash in − cash out − refunds = expected cash, next to the counted cash, with the short or excess. He closes the shift. A cashier cannot close his own shift. **[ask 6]**
3. **Day close** (Manager or Owner), after all POS shifts are closed. The system refuses if a shift is open or an order is unpaid, and shows the list. Rider outstanding does not stop the day close; it is carried to the next day and shown in red. **[assumed]**
4. Day report: sales by order type, payment method, department and item; per POS and cashier; discounts and cancellations with who approved; short / excess per shift; rider outstanding. **[assumed; ask 11]**
5. The business day ends at day close, even if that is after midnight. The next day's tokens start from 1. **[assumed]**

### A.8 The Purchaser's day

1. A Manager or Owner gives him an advance and records it. He sees it in his app. **[said: advance is recorded; ask 15]**
2. A Manager assigns purchase orders to him. He sees only his own orders: item, pack and quantity to buy. He never sees stock. **[said]**
3. He sees the last two purchase prices only if an Owner gave him that permission. **[said]**
4. He buys. For each shop bill he records the shop, each item's quantity and actual rate, and a photo of the bill. **[said]**
5. Each cash purchase is taken from his advance. His app shows advance, spent and balance. **[said]**
6. He brings the goods to the store. The Store Keeper receives them as today and counts them. The screen shows what the purchaser wrote next to what was counted. Differences are shown to Manager and Owner. **[said]**
7. Stock goes up only when the Store Keeper receives. The purchaser's entry alone never changes stock. **[assumed; today's rule]**
8. At day end the Manager settles with him: he returns the balance, or he is paid the shortfall. What is not settled stays on his account. **[said]**
9. Until the system goes online, his app works only on the restaurant WiFi. In the market he takes the bill photos with the phone camera and enters the purchase when he is back. **[ask 12]**

---

## Part B — Decisions

### B.1 Scope, order and platform

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-01 | Plan first; no build before the owner approves this plan. | CONFIRMED | "pehlay plan bnna phir kam krna" — 2026-12-10 ~11:35 |
| R-02 | Before the store trial: POS counter billing, Kitchen screen, Purchaser app. Waiter app later. | CONFIRMED | "pehlay basic bnat han phir trail karen gay" — 2026-12-10 ~11:25. This moves the Purchaser app ahead of the Waiter app (ADR-0020 D-05 said "after POS / Waiter"). |
| R-03 | The ERP runs on one restaurant PC as server, used on the restaurant network; online (VPS) later. | CONFIRMED | "filhal ham is ko local pc pr chalen gy bd ma online vps pr shift kr den gay mukammal hony pr" — 2026-12-10 (ADR-0022) |
| R-04 | Fastest data and notifications; a screen updates only what changed. | CONFIRMED | Owner 2026-12-09 18:48 (ADR-0021); targets in ADR-0021 D-03 are the Master's |
| R-05 | Individual accounts; the Owners assign permissions themselves; every new action gets a permission code. | CONFIRMED | ADR-0005 (2026-09-17); "akhtiyarat ham khod assign karenge" (2026-12-09, ADR-0015) |
| R-06 | Nothing is deleted: orders, bills, payments, cash entries, purchases, photos, audit. Corrections are new linked records. | CONFIRMED | AGENTS.md guardrail 7 |
| R-07 | POS, department screens and Purchaser screens are sections of the existing web app, each with its own start page per role and its own code bundle. The `apps/*` split (P2) waits. | DEFAULT (technical) | Same API either way (ADR-0020 D-01) |
| R-08 | Slice order: POS-1 → POS-2 → POS-3 → POS-4 → POS-5; PUR-1 → PUR-2 (may run beside the POS slices: different module, different files). | DEFAULT | Master's brief 2026-12-10 |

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
| R-19 | A menu item is a POS record, separate from Inventory items. No link between them in these slices. | DEFAULT (technical) | A link comes with the stock slice (R-81) |
| R-20 | The menu comes from an export of the current software. | CONFIRMED (export possible) · **OPEN PKQ-02** (which software, who, the file) | 2026-12-09 (PQ-01) |

### B.3 Departments and kitchen screens (POS-1, POS-2)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-21 | Every Lower-kitchen department has its own screen; each menu item's order goes to its department. The Owner / Manager keep the department list. | CONFIRMED | "pizza, biryani, cold drinks, juice, etc. … har ik ki alag screen bnay gi or hr cheez k order usi k deprtment ko jay ga" — 2026-12-10 ~11:25 |
| R-22 | The Upper Kitchen receives no order tickets. | DEFAULT | POS-23 proposal |
| R-23 | Each part of a deal goes to the department of that item. | DEFAULT | Follows R-21 |
| R-24 | A department screen uses a "station login": it sees and marks only its department's tickets; no money, no approvals; every action stamped with the screen. | DEFAULT (Master, PQ-13) · **OPEN PKQ-03**: ADR-0005 ("Shared staff logins are not allowed") is an approved owner rule, so this needs his explicit yes and a new ADR | — |
| R-25 | A department screen stays logged in through the working day. | **OPEN PKQ-04** | The owner kept the 30-minute logout "including store and kitchen tablets" (NQ-7, 2026-12-09); a ticket screen that logs out stops showing orders |
| R-26 | The department's cook presses Ready; a ticket is late after 15 minutes (a setting). | DEFAULT (Master, PQ-11) | — |
| R-27 | No kitchen printers; if a screen fails the counter prints the department slip. | DEFAULT (Master, PQ-10) | — |
| R-28 | The existing Kitchen login (demands, transfers; ADR-0019) does not change and is not the station login. | DEFAULT (technical) | — |
| R-29 | "Not available today" switch on a menu item: permission `menu.availability`, starting roles Owner, Manager. | DEFAULT | POS-11 proposal |

### B.4 POS counters and orders (POS-1, POS-2)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-30 | 3 POS today, sometimes 5; the number is a setting. | CONFIRMED | "3 pos han filhal kbhi 5 bhe hotay han" — 2026-12-10 ~11:35 |
| R-31 | Every POS does the full cash work. | CONFIRMED | "har pos pr cash ka mokaml kam hota" — same |
| R-32 | Order types: dine-in, takeaway, delivery. A phone order is a takeaway or delivery order with the customer's name and phone. | CONFIRMED (types, FLOW 2026-12-09) · DEFAULT (phone order mapping) | — |
| R-33 | New role Cashier; each cashier has his own login. | DEFAULT (Master, PQ-12) | ADR-0005 |
| R-34 | Dine-in at the counter: the cashier picks a table from a simple list (name only). Halls and a table map come with the Waiter app. | DEFAULT | PQ-06 not answered |
| R-35 | Takeaway gets a daily token starting at 1; every order keeps a permanent number. | DEFAULT (Master, PQ-08) | — |
| R-36 | The business day runs from day start to day close and may pass midnight. | DEFAULT | PQ-24 not answered |
| R-37 | Items added to a sent order go as a new ticket with only the new items. Removing before sending is free; after sending it needs approval (R-70). | DEFAULT | POS-20 proposal |
| R-38 | "Ready" shows on the order board of every open POS, live, with a sound. | DEFAULT | Any POS may hand over (R-61) |
| R-39 | Handing an order over while a ticket is not marked Ready asks for a confirmation and then closes that ticket. | DEFAULT | A forgotten Ready must not stop the counter |

### B.5 Bill, payment, receipt, shift (POS-3)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-40 | Payment by cash, card, online. Credit (udhaar) customers exist. | CONFIRMED | FLOW, 2026-12-09 ("ye theek ho gaya") |
| R-41 | Payment methods are a list the Owner / Manager keep (Cash, Card, named online methods); "reference number required" is set per method. | DEFAULT | PQ-18 not answered |
| R-42 | One bill may be paid with more than one method; cash shows the change. | DEFAULT | PQ-17 not answered |
| R-43 | When payment is taken for each order type. | **OPEN PKQ-05** | — |
| R-44 | A bill printer at each POS; printing through the browser with a receipt layout. | DEFAULT (Master, PQ-10; method technical) | — |
| R-45 | A normal bill with a tax line that can be set; no connection to a tax authority. | DEFAULT (Master, PQ-15) · **OPEN PKQ-07** (rate, in the price or on top) | — |
| R-46 | A reprint says "Duplicate" and is recorded. A paid bill is never edited. | DEFAULT | POS-28, POS-29 proposals |
| R-47 | Credit bills during the trial. | **OPEN PKQ-08** | PQ-27 not answered |
| R-48 | No service charge. No splitting a bill between guests. | DEFAULT (out of these slices) | PQ-16, PQ-17 |
| R-50 | The cash account ("khata") is the cashier's shift at a POS: one open shift per POS and per cashier at a time. | DEFAULT | Built from "payment usi pos walay k khaty m chali jti h" (R-61) |
| R-51 | Shift opens with a float; cash in / out with a reason; the cashier counts without seeing the expected amount; a Manager / Owner closes with short / excess recorded. | DEFAULT (float: Master's brief) · **OPEN PKQ-06** | PQ-23, PQ-26 not answered |

### B.6 Delivery and rider (POS-4)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-60 | A delivery order is handed over in the rider's name; it stays on him until he pays. | CONFIRMED | "delivery boy ko jab delivery wli cheez di jti ha tab us k name pr handover ki jati ha" — 2026-12-10 ~11:35 |
| R-61 | He pays at any POS; that cashier records "payment received"; the money goes into that cashier's account. | CONFIRMED | "jis pos pr payment krta woh pos wala larka us say payment lay kr pc ma us say payment received krta ha aor payment usi pos walay k khaty m chali jti h" — same |
| R-62 | Rider cash is collected by the POS person, not the Recovery app. | CONFIRMED | "Rider say cash POS wala wasool kray ga" — 2026-12-09 (Q-043) |
| R-63 | Riders are a list (name, phone) kept by Owner / Manager. No rider login yet. | DEFAULT | Rider app is the Delivery module |
| R-64 | The sale counts for the POS that made the bill; the cash counts for the cashier who received it. | DEFAULT | Follows R-61 |
| R-65 | A rider pays whole orders (one or many at once). An unpaid order stays in his name. A difference needs a discount or cancellation approval. | DEFAULT | Stricter option; can be relaxed |
| R-66 | Rider outstanding is carried over the day close and shown to Owner / Manager. | DEFAULT | — |
| R-67 | Change given to a rider; delivery charge. | **OPEN PKQ-09** | PQ-16, PQ-25 not answered |
| R-68 | Rider assignment, trips, rider app, `restaurant-cash-control`. | Out of scope (Delivery module; Q-024 open) | — |

### B.7 Discounts, cancellations, day close (POS-5)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-70 | A cashier's discount or cancellation needs a Manager's (or Owner's) approval, with a reason. | DEFAULT (Master, PQ-12) | — |
| R-71 | An approval request reaches every authorised person at once, inside the app, with Approve / Reject. Escalation stays off. | CONFIRMED | ADR-0020 D-03; NQ-2, NQ-3 (2026-12-09) |
| R-72 | On the local server an approval shows only in an ERP that is open on the restaurant network. Phone push needs the online server. | CONFIRMED (consequence) | ADR-0022 D-02 |
| R-73 | Nobody approves his own request. Whether a Manager at the counter may give a discount alone. | DEFAULT (first sentence) · **OPEN PKQ-10** | ADR-0005 (separation of duties) |
| R-74 | Cancelled food that was already made is recorded as wastage with a reason; no stock change. | DEFAULT | POS-31 proposal |
| R-75 | Day close by Manager / Owner; refused while a shift is open, an order is unpaid or a request is waiting (rider outstanding excepted, R-66). | DEFAULT | PQ-24 not answered |
| R-76 | First reports (list in A.7). | DEFAULT · **OPEN PKQ-11** (does not block) | PQ-34 not answered |

### B.8 Stock

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-80 | In the end a sale reduces stock by recipe, without double counting. | CONFIRMED | FLOW, 2026-12-09 |
| R-81 | Until recipes exist the POS only records sales. **No slice in this plan moves stock.** | DEFAULT · **OPEN PKQ-17** (before any stock-from-sales slice) | PQ-29 not answered |
| R-82 | A purchaser's entry never changes stock and never creates rate history; only the Store Keeper's goods receipt does. | DEFAULT (keeps ADR-0010 O-04: "only receipts create purchase records") | — |

Why R-81 (the double-counting risk): the store already sends stock to the kitchen by transfer (not consumption, INV-22) and the Lower Kitchen is counted almost daily (INV-32). If sales also reduced stock before recipes and the count rules are agreed, the same material would be taken out twice: once by the sale and once by the count difference. Direct-sale items (cold drinks) have the same risk if the store "issues" them and the sale deducts them too. The same idea protects purchases: if the purchaser's entry and the store receipt both counted, every purchase would appear twice.

### B.9 Purchaser (PUR-1, PUR-2)

| ID | Rule | Status | Source / note |
|---|---|---|---|
| R-90 | New role Purchaser; he sees only the purchase orders assigned to him and their lines. | CONFIRMED | ADR-0020 D-05, 2026-12-09 |
| R-91 | No stock is ever shown to him. | CONFIRMED | Same |
| R-92 | The last two purchase prices show only with a permission the Owner gives. | CONFIRMED | Same |
| R-93 | He records actual rate, quantity, shop / supplier and a photo of the bill. | CONFIRMED | Same |
| R-94 | The Store Keeper receives as today, counts and matches; differences are visible. | CONFIRMED | Same |
| R-95 | An advance is recorded; each purchase is taken from it; at day end the balance is returned or the shortfall settled; a running account. | CONFIRMED | Same |
| R-96 | Without that permission he also does not see the PO's estimated rate. | DEFAULT | Stricter reading of R-92 |
| R-97 | Who assigns: permission `po.assign`, starting roles Owner, Manager; only while the PO is open. | DEFAULT | — |
| R-98 | Several purchases per PO line are allowed (two shops). Quantity is in the PO line's pack. Only PO lines can be bought. Buying more than ordered is allowed and marked. | DEFAULT | ADR-0010 O-03 allows excess receiving |
| R-99 | A different brand or pack than the PO line: he writes a note; the store receives it by a direct receipt as today. | DEFAULT | ADR-0010 A-03 |
| R-100 | A purchase "on credit at the shop" does not reduce the advance. | DEFAULT | Supplier types CASH / CREDIT exist |
| R-101 | Used on the restaurant WiFi only, until hosting. | **OPEN PKQ-12** | ADR-0022 D-01 |
| R-102 | Shop chosen from the list or typed; the receipt stays under the PO's supplier. | **OPEN PKQ-13** | ADR-0010 A-04 |
| R-103 | Bill photo required; the "no bill" case. | **OPEN PKQ-14** | — |
| R-104 | Who gives the advance and from where; other expenses from it. | **OPEN PKQ-15** | — |
| R-105 | What a difference between purchaser and store does. | **OPEN PKQ-16** | — |

### B.10 Open questions, grouped by the slice they block

The question text is in Roman Urdu for the owner; the Master may reword it. Only PKQ-01 to PKQ-04 are needed before POS-1 and POS-2.

| ID | Blocks | Question for the owner | Recommendation |
|---|---|---|---|
| **PKQ-01** | POS-1, PUR-1 | POS aur Purchaser app apna data alag rakhenge; Store (Inventory) ka data sirf parhenge, badlenge nahi — stock sirf Store Keeper ki receiving se badlega. Kya ye taqseem (Part C.0.1) aur Store module ki hadd (Q-025) manzoor hai? | Haan. MODULE-BOUNDARIES.md requires an approved boundary before a second module starts. |
| **PKQ-02** | POS-1 (menu import only; the setup screens can be built without it) | Menu ki list kis software se niklegi (Candela ya Mahir), kaun nikalega, aur file kab milegi? | Jis software pe aaj bill bante hain usi se Excel / CSV; file Master ko den. Menu import hoga, haath se type nahi. The file also shows which items have sizes, add-ons and deals. |
| **PKQ-03** | POS-2 | Pehle faisla tha ke har banda apna login rakhe, shared login nahi. Kitchen ke har department ki screen ke liye aik "screen login" theek hai jo sirf apne department ke order dekhe aur Ready dabaye — paise, discount, approval, stock kuch nahi? | Haan. Har screen ka apna login; POS pe har cashier ka apna login. Recorded as a new ADR that narrows ADR-0005 for department screens only. |
| **PKQ-04** | POS-2 | Aap ne kaha tha 30 minute baad khud logout ho (kitchen tablets samet). Department ki screen 30 minute khali rahe to logout ho kar order dikhana band kar degi. Kya sirf ye screens poora din login rahen? Owner Users se kisi bhi waqt band kar sake. | Haan, sirf department screens (they can do no money work). POS cashiers keep the 30-minute rule. The exact hours are the owner's; recorded as an ADR-0014 update. |
| PKQ-05 | POS-3 | Takeaway order kitchen ko payment se pehle jaye ya baad mein? Dine-in aur delivery mein? | Takeaway: pehle payment phir kitchen (aik button "Pay & Send"). Dine-in: pehle kitchen, payment aakhir mein. Delivery: rider baad mein payment kare. |
| PKQ-06 | POS-3 | Shift: (a) shuru mein drawer mein khula cash (float) hota hai? (b) drawer se kharcha / cash nikalta hai — kis ki ijazat se? (c) shift band karte waqt cashier system ka hisaab dekhe ya bina dekhe gine, aur farq dekh kar kaun band kare? | (a) Float cashier likhe. (b) Cash in / out wajah ke saath record ho. (c) Cashier bina dekhe gine; Manager / Owner farq dekh kar band kare. |
| PKQ-07 | POS-3 (tax line only) | Aaj ke bill pe tax likha hota hai? Qeemat mein shamil ya upar se, kitne percent, card aur cash pe alag? | Trial mein aaj ke bill jaisa (setting; default: no tax line). Tax idaray se connection baad mein; consultant se pooch kar go-live se pehle. |
| PKQ-08 | POS-3 (before the trial) | Trial ke dauran udhaar wala bill kaise bane? | Payment ka tareeqa "Udhaar": customer ka naam aur number lazmi, sirf Manager / Owner ki ijazat se, din ki report mein list. Baqaya aur wasooli baad mein Recovery app mein. |
| PKQ-09 | POS-4 | (a) Rider ko jate waqt khula (change) diya jata hai — kis POS se? (b) Delivery charge lagta hai — kitna? | (a) Diya jata hai to us cashier ke khate se rider ke naam likha jaye aur uske baqaye mein shamil ho. (b) Aik fixed raqam setting mein (shuru mein 0). |
| PKQ-10 | POS-5 | Manager khud counter pe ho to discount / cancel bina kisi doosre ki approval ke kar sake? | Haan, wajah likh kar, record ke saath. Cashier hamesha approval le. Koi apni request khud approve na kar sake. |
| PKQ-11 | — (POS-5 uses the default list) | Din band hone par kaun si reports chahiyen? | A.7 point 4 wali list. |
| PKQ-12 | PUR-1 | Server abhi sirf restaurant ke andar chalta hai, is liye Purchaser app bazaar mein nahi chalegi jab tak system online (VPS) na ho. Filhal purchaser nikalne se pehle list dekhe, bazaar mein bill ki photo phone se le, aur wapas aa kar WiFi pe entry kare — theek hai? | Haan, filhal. Bazaar se live entry VPS ke saath (the same app, no rebuild). |
| PKQ-13 | PUR-1 | Purchaser jis dukaan se khareede woh PO ke supplier se alag ho sakti hai? Dukaan list se chune ya naam likhe? | Dono: list se chune; list mein na ho to naam likhe (Manager baad mein list mein daal de). Store ki receiving PO ke supplier ke naam pe hi rahe (ADR-0010 A-04 unchanged). |
| PKQ-14 | PUR-1 | Bill ki photo lazmi ho? Dukaandar bill na de to? | Lazmi. Bill na mile to "bill nahi mila" tick + wajah; aisi entry Manager ko alag nazar aaye. |
| PKQ-15 | PUR-2 | (a) Purchaser ko advance kaun deta hai aur kahan se (Owner, Manager, ya POS ka drawer)? (b) Kiraya / mazdoori jaise kharche advance se hote hain? | (a) Owner / Manager app mein likhe, purchaser ko nazar aaye; POS drawer se ho to us shift ka cash-out bhi bane. (b) Haan: "doosra kharcha" raqam aur wajah ke saath. |
| PKQ-16 | PUR-2 | Store ki ginti purchaser ki entry se kam / zyada ho to kya ho? | Farq Manager / Owner ko dikhe; woh qabool kare ya purchaser ke khate mein wajah ke saath adjustment likhe. Khud ba khud kuch na kate. |
| PKQ-17 | No slice here; any later "stock from sales" slice | Sale se stock kab kam ho? | Abhi nahi: pehle sirf sale record. Recipes aane par shuru; sab se pehle seedhi bikne wali cheezen (cold drink). Details: PQ-29 to PQ-32 in the requirements file. |

Already-open questions this plan depends on, not repeated here: Q-025 (Inventory boundary, inside PKQ-01), Q-024 (`restaurant-cash-control`), Q-023 (Candela in parallel during a trial), Q-013 (session times), Q-022 (backups).
