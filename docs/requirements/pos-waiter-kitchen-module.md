# POS + Waiter App + Kitchen Screen — Requirements Draft

Version: 0.1 | Date: 2026-12-09 | Author: Requirements Analyst (for the Master)
Status: **DRAFT for the owner interview.** Nothing here is approved unless marked CONFIRMED with a source. Update 2026-12-10: the owner approved the build plan [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md); his answers of that day are in "Owner answers 2026-12-10 (question form after the plan)" at the end, and those of 2026-12-11 in "Owner answers 2026-12-11 (question form)" and "Owner answers 2026-12-11, 13:55 (question form)" (with the credit answers of about 14:10), and those of 2026-12-12 (POS-4: change for the rider, delivery charge by area, riders list, return time per area) in "Owner answers 2026-12-12, about 14:30 (question form)" and "Owner answers 2026-12-12, second question form", and those of 2026-12-13 in "Owner answers 2026-12-13 (visual direction, order of work, POS-5)" (visual direction, order of work, themes, and POS-5's PKQ-10 Manager discount / cancel and PKQ-11 day reports) and "Owner answers 2026-12-13, POS-5 open points (question form)" (refunds in cash, refund age, cancelled food, rider write-off). Application coding is not authorised by this document; slices start only after the owner answers the questions that block them (section 3) and the POS module boundary is approved (section 1.6).

## 0. Reading rules and sources

- **CONFIRMED**: the owner said it; the source is given.
- **CURRENT**: how the restaurant works today, as already documented; it does not by itself approve a new software rule.
- **PROPOSED**: the analyst's or Master's proposal. Not a rule until the owner answers the linked question (`PQ-xx`, section 3).

Do not promote a PROPOSED item to CONFIRMED because the owner did not object. Example numbers are not settings.

Source keys:

| Key | Source |
|---|---|
| FLOW | Owner confirmation of the end-to-end flow, 2026-12-09: "ye theek ho gaya" (ADR-0020, Source). Steps as relayed in the Master's brief of 2026-12-09: supplier → store → demand/transfer to Upper Kitchen (batch preparation) → transfer to Lower Kitchen (live cooking, frying, assembly) → orders from Waiter app (dine-in), POS counter (takeaway, phone orders), later online → Kitchen screen → ready → serve / rider → payment (cash, card, online; credit customers; rider cash collected at the POS counter) → sale reduces stock by recipe without double counting → daily closing, wastage, counts → owner reports and approvals by notification. Only the **flow** is confirmed; the rules inside each step are not. |
| ADR-0020 | D-01 one backend/many apps, D-02 hosting + offline, D-03 notifications, D-04 module order; answers Q-040 to Q-043 |
| INV-xx | docs/requirements/inventory-module.md (with its own status) |
| ADR-0005 / 0014 / 0015 / 0018 / 0019 | Identity baseline, login and roles, permission matrix, negative stock, Kitchen role and demand |
| NOTES | Owner's master notes (`00-PROJECT-MASTER.md`, POS/KDS planning list). A **scope reference only**, not business rules. |

## 1. Scope and boundaries

### 1.1 Purpose

Take every in-restaurant order in one system, send it to the right kitchen station at once, bill and collect payment correctly, control discounts and cancellations through approvals, and give the owners a reliable daily sales and cash picture. CONFIRMED as the first module after Inventory and the platform pieces (ADR-0020 D-04).

### 1.2 In scope of this module (proposed boundary)

| Part | Users | What it does |
|---|---|---|
| POS counter | Cashier, Manager | Takeaway and phone orders; dine-in orders and bills for tables; payments; shift and cash drawer; rider cash collection (ADR-0020 Q-043) |
| Waiter app | Waiter | Dine-in orders at the table on a phone (installable web app, ADR-0020 Q-041); "order ready" notifications; bill request |
| Kitchen screen | Lower Kitchen stations | Shows tickets per station, marks items ready, shows cancellations |
| Menu and settings | Owner, Manager | Categories, menu items, variants, add-ons, deals, prices, halls and tables, stations, counters, printers |
| Approvals | Manager, Owner | Void, discount, refund, credit sale approvals through the notification system (ADR-0020 D-03, Phase P1) |
| Reports | Owner, Manager | Daily sales, payments, discounts, voids, cash short/excess |

### 1.3 Later modules (out of scope here)

| Module | Owns | Touch point with this module |
|---|---|---|
| Delivery + Rider app (D-04 #3) | Rider assignment, trips, rider app, rider ledger, live board; decision on `restaurant-cash-control` (Q-024) | This module records delivery orders and the cash a rider hands in at the counter (Q-043). How much delivery detail comes first: PQ-07. |
| Customer app + Website (#4) | Online ordering, customer login | Online orders arrive in this module's order flow; their "home" is the cloud server and online ordering pauses while the restaurant is offline (ADR-0020 D-02). |
| Recovery app (#5) | Collecting money from credit customers (Q-043) | This module records the credit sale. **Changed 2026-12-11** (PKQ-08; DEFAULT, Master): until a Recovery / Finance module exists, POS keeps the credit customers, their limits and their credit accounts (balance); collection at the POS and old balances entered before the trial: CONFIRMED (PKQ-34, 2026-12-11). |
| Production / recipes (#6) | Batch recipes, Upper Kitchen production, WIP output, recipe approval (INV §9). **Changed 2026-12-10:** menu recipes come earlier, in plan slice RCP-1, owned by Inventory (DEFAULT, Master), because the owner wants recipes for all items now | Stock deduction by recipe uses the menu recipes of RCP-1 (section 2.13). |
| Accounts (#6) | Cash book, bank, expenses, P&L, owner cash handover ledger | Receives the day's sales and cash totals. |
| CRM | Customer history, addresses, complaints | Phone order customer name/number only, here. |

### 1.4 What this module needs from Inventory

Through approved contracts only (MODULE-BOUNDARIES.md enforcement; inventory-module-boundary.md, POS/KDS row):

1. Read item references for direct-sale items (e.g. cold drinks) and for recipe lines, with units.
2. Read location references (Lower Kitchen, its freezers, counter/fridge locations).
3. A **stock-effect request**: "consume these quantities from this location for sale document X", idempotent (same order cannot deduct twice), with a reversal request linked to the original. **Needed** (owner 2026-12-10): built in plan slice POS-6, owned by Inventory, after the recipes (RCP-1).
4. Optionally, availability information later (not required for the first slices; "item finished" is marked manually, POS-09).

### 1.5 What this module must not do

- Write Inventory tables, change balances, post adjustments, run counts, or decide costing (inventory-module-boundary.md), except through Inventory's stock-from-sales contract (POS-6).
- Treat a transfer to a kitchen as consumption (INV-22 CONFIRMED).
- Deduct the same material twice (FLOW; INV §8 note; section 2.13).
- Own recipes (menu recipes: Inventory, RCP-1; batch recipes: Production) or batch production (Production module; the simple Upper Kitchen batch entry, plan PRD-0, is Inventory's until then), rider ledgers (Delivery), customer balances (Recovery/Accounts) — except the credit customers' accounts, which POS keeps until a Recovery / Finance module exists (PKQ-08, 2026-12-11; DEFAULT, Master; plan R-47).
- Hard-delete any order, bill, payment or audit record (AGENTS.md guardrail 7; INV-11 principle).

### 1.6 Preconditions before slice 1

- POS module boundary approved in docs/architecture/MODULE-BOUNDARIES.md, and the Inventory boundary (Q-025), as the roadmap requires before a second module starts (ERP-ROADMAP Phase 5). **Done 2026-12-10** for POS, Purchaser and the parts of Inventory they use (PKQ-01); the rest of the Inventory draft stays open (Q-025).
- Phase P2 (apps structure). Phase P1 (notifications) for approvals in slice 2. Phase P4 (local server + sync) before go-live, not before development.

## 2. Draft requirements

### 2.1 Flow and channels

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-01 | CONFIRMED | The system follows the end-to-end flow in FLOW; this module covers order → kitchen → ready → serve/hand over → payment, and records rider cash at the counter. | FLOW; ADR-0020 D-04 |
| POS-02 | CONFIRMED | Order sources: Waiter app (dine-in), POS counter (takeaway, phone orders), online later. | FLOW |
| POS-03 | CURRENT | Upper Kitchen prepares items by batch recipes; Lower Kitchen finishes, fries, assembles and serves. Pizza pans are prepared upstairs by size; toppings are added downstairs on order. | INV-02, INV-21, INV §9 (pizza example CONFIRMED) |
| POS-04 | CURRENT | Sales are made today in existing software (Candela; Mahir online software also used); software sales are reconciled manually with production at closing. | INV-04, INV-33 |
| POS-05 | PROPOSED | Keep daily entry minimal: one entry per order, no re-typing between waiter, counter and kitchen. | INV-05 (CONFIRMED principle) |

### 2.2 Menu, prices, variants, add-ons, deals

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-06 | PROPOSED | Menu categories and menu items with English and Urdu names, photo optional, active/inactive. A menu item with any sale is never hard-deleted, only made inactive (the INV-11 principle for products with sales history, CONFIRMED there). | INV-11; PQ-01 |
| POS-07 | CONFIRMED | A menu item may have sizes (e.g. pizza Medium / Large / XL), each with its own price. | Owner, PQ-02 (2026-12-09) |
| POS-08 | CONFIRMED | Add-ons with a price (e.g. extra cheese) and kitchen instructions (e.g. "no onion") that reach the kitchen ticket. | Owner, PQ-02 (2026-12-09) |
| POS-09 | CONFIRMED / PROPOSED | CONFIRMED: deals / combos have one fixed price, and the customer may choose only among options defined in the deal (e.g. drink flavour). PROPOSED: each component goes to its own kitchen station (not asked yet; PQ-09). | Owner, PQ-03 (2026-12-09); PQ-09 |
| POS-10 | CONFIRMED / PROPOSED | CONFIRMED: one price for dine-in, takeaway and delivery; Owner and Manager may change prices. PROPOSED: a permission code for price changes (default Owner + Manager), every change audited, a bill keeps the price at which it was made. | Owner, PQ-04 (2026-12-09) |
| POS-11 | PROPOSED | Kitchen or Manager can mark an item "finished for today"; POS and Waiter app then cannot order it until it is switched back. | PQ-11 |

### 2.3 Counters, halls and tables

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-12 | CURRENT (unclear) | "Five counters and connected sections" were mentioned in earlier discussion; what they are is not documented. | INV §9; PQ-05 |
| POS-13 | PROPOSED | Owner/Manager set up counters (each cash counter has its own drawer and receipt printer), halls/areas and tables. | PQ-05, PQ-06 |
| POS-14 | PROPOSED | Table status: free → occupied → bill requested → paid/free. Move an order to another table and merge tables, both audited. Guest count optional. | PQ-06 |

### 2.4 Order types and numbering

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-15 | CONFIRMED | Order types: dine-in, takeaway, phone order; online later. | FLOW |
| POS-16 | PROPOSED | A phone order is either pickup or delivery. Delivery orders record customer name, phone, address and (manually) rider name; assignment, trips and the rider app wait for the Delivery module. | PQ-07; Q-024 |
| POS-17 | CURRENT / PROPOSED | Tokens are used today (a replacement gets another token, CURRENT). PROPOSED: every order gets a number unique per branch; takeaway and phone orders also get a daily token starting at 1 after day close. Numbers must stay unique when the local and cloud servers sync (Architect). | INV §9; PQ-08, PQ-24 |

### 2.5 Order lifecycle and statuses

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-18 | CONFIRMED | Steps: order → Kitchen screen → ready → serve or rider → payment. | FLOW |
| POS-19 | PROPOSED | Order status: Open (being taken) → Sent to kitchen → Ready (all items) → Served / Handed over / With rider → Billed → Paid → Closed; or Cancelled. Item status on the kitchen side: New → Preparing (optional) → Ready; or Cancelled. | PQ-11 |
| POS-20 | PROPOSED | Adding items to an open order sends only the new items as a new ticket. Items already sent change only through POS-31 (void). | PQ-20 |
| POS-21 | CURRENT / PROPOSED | Today a burnt or unusable item is wastage; a correct item of the wrong variant may be used for a matching order; a replacement gets a new token (CURRENT). PROPOSED: a remake is linked to the original order with a reason, is not charged again, and is recorded so wastage can be counted later. | INV §9; PQ-20 |

### 2.6 Kitchen routing and kitchen screen

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-22 | CONFIRMED | Orders go to a Kitchen screen; "new order" and "order ready" are among the first notification events. | FLOW; ADR-0020 D-03 |
| POS-23 | PROPOSED | Each menu item (and deal component) is linked to one Lower Kitchen station; an order is split into one ticket per station. Upper Kitchen receives no order tickets (it prepares by batch). | INV-02, INV-21; PQ-09 |
| POS-24 | PROPOSED · header CONFIRMED (PKQ-30, 2026-12-11) | Screen: a new ticket appears within about a second with a sound; shows the token and order type (table for dine-in; no customer name, phone or address: PKQ-30, plan R-112), waiter, items with variant, add-ons and notes, and the minutes since it arrived (colour changes when late; time limit is a setting the owner sets). Touch an item or ticket to mark Ready; recall the last ticket marked by mistake. | ADR-0020 D-03; PQ-11 |
| POS-25 | PROPOSED | A cancelled item stays on screen struck through, with an alert, until the station acknowledges it. | PQ-20 |
| POS-26 | CURRENT / PROPOSED | The current system supports "Ready to Serve" and delivery handover (CURRENT). PROPOSED: when every item of an order is ready, the waiter (dine-in) or counter (takeaway/delivery) is notified at once. Whether a pass/expo screen is needed: PQ-11. | INV §9; ADR-0020 D-03 |
| POS-27 | PROPOSED | A ticket printer per station is optional (backup when a screen fails). | PQ-10 |

### 2.7 Bills, receipts and printing

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-28 | PROPOSED · total not rounded **CONFIRMED** (PKQ-37, 2026-12-11) | The bill shows: restaurant name, address, tax number if any; bill number, date/time, order type, table/token, waiter and cashier; items with variants/add-ons, quantity, price; subtotal, discount, tax lines, service or delivery charge if any, total; payment method(s), change; tax-authority invoice number/QR if integrated. Reprints are marked "Duplicate" and audited. The total is not rounded to whole rupees (PKQ-37: "Nahi, jaisa bane"). | PQ-15, PQ-16, PQ-35 |
| POS-29 | PROPOSED | A paid bill is never edited; a correction is a void (and new bill) or refund under POS-31/32. | NOTES ("bill correction permissions"); PQ-21 |
| POS-30 | PROPOSED | Thermal receipt printer per cash counter; takeaway token slip; printing keeps working through the local server without internet. | ADR-0020 D-02; PQ-10 |

### 2.8 Discounts, voids, refunds and approvals

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-31 | PROPOSED · a Manager at the counter cancels himself with a reason, without another approval, CONFIRMED (PKQ-10, 2026-12-13); the same for the Owner DEFAULT (plan R-73) | Void / cancel: before an item is sent to the kitchen, the person taking the order may remove it. After it is sent, a reason is required and a Manager or Owner approves through a notification with Approve / Reject; the kitchen screen shows the cancellation; food already made is recorded as wastage (reason). **Changed 2026-12-13 (PKQ-68, PKQ-69):** no cancellation is wastage by itself; food already made is kept as a spare for another customer, and a spare is wasted only when a Manager marks it Wasted (with a reason) or the day close closes it unused (plan R-74). | ADR-0020 D-03 (mechanism CONFIRMED); PQ-20 |
| POS-32 | PROPOSED | Refund after payment: only with a permission (proposed: Manager/Owner), reason required, linked to the original bill. | PQ-21 |
| POS-33 | PROPOSED · a Manager at the counter gives a discount himself with a reason, without another approval; a cashier always asks; nobody approves his own request: CONFIRMED (PKQ-10, 2026-12-13); the same for the Owner DEFAULT (plan R-73) | Discounts: percent or amount, on an item or the bill; complimentary (free) orders; a reason is always required. Who may give how much is set by the Owners per role on the permission matrix; above the limit an approval request goes to a Manager/Owner. **No limits are set until the owner answers.** | ADR-0015; NOTES; PQ-19 |
| POS-34 | CONFIRMED | Approvals reach the authorised person immediately (in-app with Approve/Reject, phone push when the app is closed); if no action within a set time, the next authorised person is notified. | ADR-0020 D-03 |
| POS-35 | PROPOSED | Escalation time for POS approvals is a setting; its value comes from the owner. | PQ-22 |
| POS-36 | PROPOSED | Every void, discount, complimentary order, refund, reprint, price change and approval is audited (who, when, what, reason, approver) and listed in an owner report. | AGENTS.md audit principle; PQ-34 |

### 2.9 Taxes (do not assume)

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-37 | PROPOSED · **no tax now, tax later CONFIRMED** (PKQ-07, 2026-12-11: "Tax abhi ni ha magr bad ma lagna ga"; plan R-45: a tax setting built off, DEFAULT) | No tax rule is built until the owner (with the restaurant's tax advisor) answers PQ-15: which authority the restaurant is registered with (a provincial authority such as PRA, SRB, KPRA, BRA, or FBR in Islamabad), whether each bill must be reported to it in real time with an invoice number/QR on the bill, whether prices include tax, and whether the rate differs by payment method. Real-time reporting, if required, works with the local-server offline design (queued and sent when the internet returns; the Architect checks the authority's rules). | PQ-15 |

### 2.10 Payments and split bills

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-38 | CONFIRMED | Payment by cash, card, online; credit customers exist. | FLOW |
| POS-39 | PROPOSED | One bill can be paid with more than one method (part cash, part card); cash shows change due; card and online payments record a reference number. No card-machine connection in this module. | PQ-17, PQ-18 |
| POS-40 | PROPOSED | A dine-in bill can be split by items or into equal parts. | PQ-17 |
| POS-41 | PROPOSED | Whether a waiter may collect payment, or only the cashier. | PQ-14 |

### 2.11 Shifts, cash drawer, day close, rider cash, credit customers

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-42 | **Changed 2026-12-11** · cashier closes his own shift seeing the figures, Manager looks later: **CONFIRMED** (PKQ-06) · a reason for a cash difference is required: **CONFIRMED** (PKQ-36) · the rest PROPOSED / DEFAULT | A cashier opens a shift on a counter with the opening cash (float); cash in/out during the shift with a reason; ~~at the end the cashier counts the cash without seeing the expected amount; a Manager/Owner sees expected vs counted and closes it with short/excess recorded~~ (not chosen: the owner picked "Cashier khud shift band kare" — "Hisaab dekh kar; Manager baad mein dekhe."). Now: the cashier counts, sees expected cash and the short/excess, and closes his own shift; the short/excess is recorded (DEFAULT) and, when there is one, he writes the reason (CONFIRMED, PKQ-36: "Haan, lazmi" — "Manager baad mein dekhe."); a Manager/Owner reviews closed shifts later (plan R-51). | PQ-23, PQ-26; PKQ-06, PKQ-36 |
| POS-43 | PROPOSED · who CONFIRMED (PKQ-28, 2026-12-11: Owner, Manager or Cashier; department screens stay logged in, PKQ-29; since cashiers close their own shifts, PKQ-06, a cashier can close the night alone) · a rider still out **CONFIRMED** (PKQ-43, 2026-12-12: a Manager / Owner can close the day; what the rider owes carries to the next day) | Day close: all shifts closed and every open order paid, moved or cancelled; the business day may run past midnight; the day report goes to the owners' phones. **2026-12-12:** orders out with a rider (or his change) do not block it for a Manager / Owner, who confirms the list; they carry to the next day and are received on the day he pays (PKQ-43); a Cashier cannot close the day then (DEFAULT, Master) ([pos-4-contract.md](../engineering/pos-4-contract.md) 10.2). | PQ-24, PQ-34 |
| POS-44 | CONFIRMED | Rider cash is collected by the POS / counter person (not by the Recovery app). | ADR-0020 Q-043 |
| POS-45 | PROPOSED · change for the rider, the delivery charge by area, the riders list, the area return time, the late alert, changing the delivery charge of one order, the change on the same receipt and the day close with a rider out **CONFIRMED** (2026-12-12: PKQ-09a, PKQ-09b, PKQ-39, PKQ-40, PKQ-41, PKQ-42, PKQ-43) · the rest DEFAULT | At the counter, the cashier records cash received from a rider against each delivery order; delivery orders not yet settled are listed per rider for the Manager/Owner. The full rider ledger and trips belong to the Delivery module. **2026-12-12:** the riders list (name, phone) is kept by Owner / Manager and the cashier picks the rider at hand-over, no rider login (PKQ-39); change given to a rider comes out of the giving cashier's drawer, is added to what the rider owes and is settled when he returns (PKQ-09a); a delivery charge is added and depends on the delivery area (PKQ-09b); every area has its own expected return time and the late alert uses it (PKQ-40). DEFAULT (Master): areas (name, Urdu name, charge, return minutes, active) kept by Owner / Manager; the charge is a separate "Delivery charge" bill line in the tax base; the alert is an INFO notification to Owner / Manager. **Later on 2026-12-12:** the cashier may change or remove the delivery charge on one order, with a reason, recorded (PKQ-41; DEFAULT: only unpaid and not handed over, 0 … the area's charge, `pos.delivery.charge.edit`); the change is counted back on the same rider receipt (PKQ-42); a Manager / Owner can close the day while a rider is out, his outstanding carries to the next day and is received on the day he pays (PKQ-43; DEFAULT: not a Cashier, a confirmation listing the riders) (plan R-63, R-66, R-67, R-69; [pos-4-contract.md](../engineering/pos-4-contract.md)) | PQ-16, PQ-25 (answered by PKQ-09); Q-024 |
| POS-46 | CONFIRMED | Credit (udhaar) customers exist; the Recovery app collects from them later. | FLOW; ADR-0020 Q-043 |
| POS-47 | **CONFIRMED** (2026-12-11: PKQ-08 only allowed customers, within each one's limit; PKQ-32 over the limit with Owner / Manager approval by an Approve notification; PKQ-33 Owner and Manager set credit and limits, every change recorded, an Owner can take the right from a Manager; PKQ-34 collection at the POS, old balances entered once before the trial; PKQ-35 the kitchen starts while an approval waits, without approval the cashier takes cash or card; PKQ-38 a payment above the outstanding becomes an advance taken off the next credit) · the rest DEFAULT | A bill can be settled "on credit" only to a customer who is allowed credit, within that customer's limit; above the limit only with an Owner's or Manager's approval (CONFIRMED). DEFAULT (Master): `customer.credit.manage`, `pos.credit.approve`, `pos.credit.collect`; the cashier picks the customer and sees his outstanding; an over-limit bill waits and is not paid as credit until approved (the cashier may take cash or card instead); one approval does not raise the limit; no per-bill approval inside the limit; listed in the day report; collection and opening balances built in POS-3; an advance is shown as outstanding 0 with "advance Rs X", counts in the limit check, appears in the reports and is kept only for an active customer allowed credit (DEFAULT, PKQ-38). ~~The customer balance is owned by Accounts/Recovery, not this module.~~ Changed: POS keeps the credit accounts until a Recovery / Finance module exists (DEFAULT). Plan R-47. | PQ-27, PQ-28; PKQ-08, PKQ-32 to PKQ-35, PKQ-38 |

### 2.12 Offline, devices, roles and permissions

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-48 | CONFIRMED | Work inside the restaurant continues without internet: local server in the restaurant + hosted server, two-way sync; online ordering pauses while offline. | ADR-0020 D-02, Q-040 |
| POS-49 | PROPOSED | POS, Waiter app and Kitchen screens talk only to the local server over WiFi; orders, bills, payments and shifts have their "home" on the local server; online orders' home is the cloud. | ADR-0020 D-01, D-02 |
| POS-50 | PROPOSED | If the local server or WiFi itself fails: a paper bill book fallback and later entry by a Manager. | PQ-33 |
| POS-51 | CONFIRMED | All apps use the existing login and permissions with new roles per app; the Owners assign permissions themselves; individual accounts, no shared logins — except the department screen login (POS-53, ADR-0023). | ADR-0020 D-01; ADR-0015; ADR-0005; ADR-0023 |
| POS-52 | PROPOSED · kitchen screens CONFIRMED (PKQ-03) | New roles **Cashier** and **Waiter**. Kitchen screens use the `STATION` role (ADR-0023); the existing **Kitchen** role (ADR-0019 D-02) stays for demands and transfers. Every POS action gets a permission code in the catalog, as ADR-0015 requires for new actions. | PQ-12, PQ-13; PKQ-03; ADR-0023 |
| POS-53 | **CONFIRMED** (2026-12-10) | Kitchen station screens are shared by several cooks. A "screen login" per department screen can only view and mark tickets of its department (no money, no approvals), every action stamped with the screen; it stays logged in with no automatic logout, also not at day close (changed 2026-12-11, PKQ-29: it ends on its own logout, the Owner's "End session", a password change or deactivation; was: ends at day close or by the Owner's "End session"). The owner accepted the risk of a login that never expires on 2026-12-11 ("Haan, qubool hai"). Security review before POS-2 is merged. | PKQ-03, PKQ-04, PKQ-29; [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md) |
| POS-54 | PROPOSED | Starting permissions (Owners can change on the matrix): Cashier — take orders, bills, payments, own shift, rider cash, reprint; Waiter — take dine-in orders for tables, see own orders, request bill; Kitchen station — see and mark own station tickets; Manager — everything above plus approvals, menu (prices only if granted), reports; Owner — all. | ADR-0015; PQ-12 |

### 2.13 How a sale reduces stock (design with the owner)

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-55 | CONFIRMED | A sale reduces stock by recipe without double counting. Owner 2026-12-10: when the order is punched and served from the kitchen (the department presses Ready), that product's stock goes down, from the department's own location, by recipe, for all items. | FLOW; ERP-ROADMAP Phase 5; owner answers 2026-12-10 |
| POS-56 | CONFIRMED / CURRENT | Store → kitchen is a transfer of responsibility, not consumption (INV-22, CONFIRMED). Partial batches and leftovers carry forward (INV-34, CONFIRMED). Lower Kitchen is counted/weighed almost daily (INV-32, CURRENT); closing reconciles production, software sales, leftovers and wastage (INV-33, CURRENT). | INV-22, 32, 33, 34 |
| POS-57 | PROPOSED · location, supply route, daily count, first-day count and transfer, prepared item in recipes and batch entry CONFIRMED | One deduction per material, at one point in the chain: (1) Upper Kitchen production (Production module) converts raw materials into WIP by actual output; (2) WIP moves by transfer (no consumption); (3) a sale deducts only its **menu recipe** — WIP items plus materials used downstairs (oil, toppings, packaging). **CONFIRMED 2026-12-10 (PKQ-18):** from the **department's own location**, not from Lower Kitchen; direct-sale items too (e.g. the Cold drinks department's location); (4) the daily count shows the difference between recipe deduction and what is physically there, corrected by the approved count flow (ADR-0019 D-04); **CONFIRMED (PKQ-21, PKQ-23):** that difference shows wastage; each department location is counted daily at day close, blind, and a Manager / Owner finalises it (who counts: DEFAULT). **CONFIRMED 2026-12-10:** goods go Store → department location directly, shared items by each department's share (PKQ-22); on the first day the Lower Kitchen is counted and each item transferred to the department that uses it, old records staying (PKQ-24; the Lower Kitchen location staying open and sales deducting from that day are DEFAULT); the menu recipe names the Upper Kitchen's prepared item and the Upper Kitchen makes a simple entry per batch and sends it to the department (PKQ-25), so step (1) starts as that batch entry (plan PRD-0, details DEFAULT); raw-material use upstairs shows in the Upper Kitchen count until batch recipes (DEFAULT). | PQ-29 to PQ-32; PKQ-18, PKQ-21 to PKQ-25 |
| POS-58 | ~~PROPOSED~~ **Not chosen 2026-12-10** | ~~Until menu recipes exist, POS records sales only and deducts nothing.~~ The owner chose recipes for all items now (PKQ-19); stock from sales starts with plan slice POS-6, before the trial. Kept for history. | PQ-29; PKQ-19 |
| POS-59 | Ready CONFIRMED · rest PROPOSED / DEFAULT | **CONFIRMED 2026-12-10 (PKQ-20):** deduct at "Ready". **CONFIRMED 2026-12-11 (PKQ-31):** a handover the cashier confirms before Ready counts as Ready, with the cashier's name, and deducts then. A void before Ready deducts nothing. **Changed 2026-12-13 (PKQ-69; DEFAULT, plan R-88):** a cancellation after Ready does not reverse the deduction; the food is kept as a spare, a Ready from a spare is not deducted again, and only a spare marked Wasted is wastage (plan R-74). A remake deducts again at its own Ready. A sale is never blocked because the system shows no stock; it goes to the minus list (DEFAULT, R-89; ADR-0018 is extended by a new ADR). | PQ-30, PQ-32; PKQ-20, PKQ-21 |

**Double-counting risks the design must close:**

1. A raw material deducted at Upper Kitchen production **and** again by the menu recipe at sale (the menu recipe must use the WIP item, not its raw ingredients).
2. A transfer to a kitchen treated as consumption **and** the sale deducting too (INV-22 forbids the first).
3. A direct-sale item (cold drink) issued to the counter as "used" **and** deducted at sale.
4. Recipe deduction at sale **plus** a count adjustment that writes the same consumption again (the count must post only the difference).
5. A deal deducting both the deal and its components.
6. A void or replacement deducting twice, or reversing food that was actually made.
7. An order synced twice between the local and cloud servers (idempotent stock-effect request, section 1.4).

**Decisions needed:** ~~PQ-29~~, ~~PQ-30~~, ~~PQ-31~~ answered 2026-12-10 (PKQ-19, PKQ-20, PKQ-18); PQ-32 (never block a sale?) is DEFAULT R-89; menu recipes are kept in Inventory (RCP-1, DEFAULT) and the approval of cost-changing changes is PKQ-26 (INV §9 says cost-changing recipe changes need owner approval). PKQ-22 to PKQ-25 answered 2026-12-10 (plan R-107 to R-111); still open: PKQ-26 in the plan.

### 2.14 Reports

| ID | Status | Requirement | Source / decide |
|---|---|---|---|
| POS-60 | CONFIRMED | Owner reports and approvals by notification. | FLOW; ADR-0020 D-03 |
| POS-61 | PROPOSED · day-close reports CONFIRMED (PKQ-11, 2026-12-13: sales per POS, cashier and order type; payment methods and each shift's cash and difference; discounts, cancellations and delivery-charge changes with who, when and why; item sales, rider and credit outstanding) | First reports: daily sales by order type, payment method, category and item; per cashier and waiter; discounts, complimentary, voids and refunds with approver; cash short/excess per shift; rider cash pending; credit sales; kitchen preparation times. Owner sees them on the phone. | PQ-34 |

### 2.15 Open technical points for the Architect (not owner questions)

- Is a menu item the same record as Inventory's "finished/selling product" (INV-12) or a separate POS record linked to it?
- Order and bill numbering that stays unique across local and cloud servers; idempotent order submission from phones on flaky WiFi.
- Print service on the local server; ~~station device login vs ADR-0005~~ (resolved by [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md)); notification delivery over local WiFi (ADR-0020 D-03).
- Tax-authority integration and offline queueing, once PQ-15 is answered.

## 3. Owner interview guide (Roman Urdu)

Order: groups A–D block slice 1 and are asked first; E–F block slice 2; G–H block slice 4; I–J block later work or go-live only. **[S1]** = jawab ke baghair slice 1 shuru nahi ho sakta.

### A. Menu aur qeemat

**PQ-01** — Aaj bill kis software pe bante hain, Candela ya Mahir? Kya us se menu ki list (cheez, category, qeemat) Excel mein nikal sakti hai, aur kaun nikalega?
Mashwara: haan, wahi list import karein. Kyun: menu dobara haath se nahi likhna parega, ghalti kam hogi. *(S1 ko tez karta hai, rokta nahi)*

**PQ-02** — Pizza ke Medium / Large / XL ki tarah aur kin cheezon ke size hain? Extra cheese jaisi paise wali add-on cheezen hain? "Piyaz ke baghair" jaisi hidayat kitchen tak jani chahiye?
Mashwara: har size ki alag qeemat; add-on apni qeemat ke saath; muft hidayat ticket pe note. Kyun: bill aur kitchen dono ko sahi cheez pata chale. **[S1]**

**PQ-03** — Deals / combo (kai cheezen aik qeemat mein) bechte hain? Customer deal ke andar cheez badal sakta hai (maslan drink ka flavour)?
Mashwara: deal aik fixed qeemat; har cheez apne station pe jaye; badal sirf deal mein likhe options tak. Kyun: qeemat aur kitchen dono control mein rahen. **[S1]**

**PQ-04** — Dine-in, takeaway aur delivery ki qeemat aik hai ya alag? Qeemat kaun badal sakta hai?
Mashwara: aik qeemat se shuru; badalna sirf Owner (ya jisay Owner permission de), har tabdeeli ka record, purana bill purani qeemat pe. Kyun: qeemat sab se hassas cheez hai. **[S1]**

### B. Counter, table aur order ki qisam

**PQ-05** — Pehle "paanch counters" ka zikr hua tha. Ye kaun kaun se hain (billing, takeaway, delivery, drinks…)? Kin counters pe cash drawer hai?
Mashwara: har cash counter = aik POS + apna drawer + receipt printer. Kyun: har counter ke cash ki zimmedari alag rahe. **[S1]**

**PQ-06** — Kitne hall / hisse hain (family, gents, upar wala hall…) aur kitni tables? Table numbers fix hain?
Mashwara: Owner/Manager khud hall aur tables bana saken; table move aur merge record ke saath. Kyun: tables badalti rehti hain, har dafa developer ki zaroorat na ho. **[S1]**

**PQ-07** — Phone order zyada delivery hota hai ya customer khud le jata hai? Delivery ka hisaab abhi "restaurant-cash-control" (delivery counter, live board, rider app) pe chalta hai — kya woh Delivery module aane tak chalta rahe?
Mashwara: is module mein phone order pe customer ka naam, number, pata aur rider ka naam; rider assign aur trips Delivery module mein. Kyun: pehla module jaldi chale, delivery ka poora kaam baad mein theek se. **[S1 jazvi: delivery order ki shakal]**

**PQ-08** — Takeaway pe token number diya jata hai? Har din 1 se shuru ho?
Mashwara: haan, har day close ke baad 1 se. Kyun: kitchen aur customer dono ke liye aasaan. **[S1]**

### C. Kitchen screen

**PQ-09** — Neeche (Lower) kitchen mein kaun kaun se stations hain jahan alag screen chahiye (fryer, pizza, BBQ/tandoor, drinks, assembly/pass…)? Har menu cheez kis station pe banti hai? Upar (Upper) kitchen ko order jana chahiye ya nahi?
Mashwara: har station ki aik screen, har menu cheez aik station se juri; Upper kitchen ko order nahi jayega kyun ke woh batch mein tayyari karta hai. **[S1]**

**PQ-10** — Screen ke saath kitchen mein slip print bhi chahiye? Counters pe kaun se printer hain?
Mashwara: screen asal; har station pe aik printer backup ke liye jab screen band ho. Kyun: pilot ke dauran order kabhi gum na ho. **[S1, hardware]**

**PQ-11** — "Ready" kaun dabaye — station ka cook ya pass pe khara banda? Ready hone par waiter ko phone pe notification jaye? Kitne minute baad ticket late (laal) dikhe? "Cheez khatam" kaun mark kare?
Mashwara: station cook apni cheez ready kare; poora order ready hone par waiter/counter ko fauran notification; late time aap batayen (setting); khatam Kitchen ya Manager mark kare. **[S1]**

### D. Login, roles aur devices

**PQ-12** — Naye roles Cashier aur Waiter banayen? Kya "Hall Manager / Captain" bhi chahiye jo tables aur cancellations dekhe?
Mashwara: abhi sirf Cashier aur Waiter; baqi kaam Manager kare; permissions aap matrix pe khud den. Kyun: kam roles, kam uljhan. **[S1]**

**PQ-13** — Kitchen screen pe kai cook kaam karte hain. Pehle faisla hai ke har banda apna login (shared login nahi). Kitchen screen ke liye "station login" theek hai jo sirf us station ke ticket dekh aur ready kar sake (paise ya approval ka koi kaam nahi)?
Mashwara: haan, station login; POS pe har cashier apna login. Kyun: kitchen mein waqt kam hota hai, aur paise wala har kaam naam se ho. **[S1, security faisla]**

**PQ-14** — Waiter apne phone istemal karenge ya restaurant ke phone? Kya waiter paise wasool kar sakta hai ya sirf cashier?
Mashwara: restaurant ke phone; paise sirf cashier wasool kare. Kyun: WiFi aur data control mein, aur cash ki zimmedari aik jagah. *(S3; paise wala hissa S2)*

### E. Bill, payment aur tax

**PQ-15** — Restaurant kis tax idaray ke saath registered hai — PRA, SRB, KPRA, BRA ya FBR? Kya aaj bill pe tax invoice number / QR aata hai? Qeemat mein tax shamil hai ya upar se? Card aur cash pe tax alag hai?
Mashwara: apne tax consultant se tasdeeq karke batayen; zaroori ho to live tax integration bill wale slice ke saath. Kyun: kai idaray restaurant ke POS ko apne system se jorna lazmi karte hain, ghalat bill pe jurmana ho sakta hai. **[S2 aur go-live]**

**PQ-16** — Service charge ya delivery charge lagta hai? Kitna aur kin orders pe?
Mashwara: setting, shuru mein band. Kyun: aap jab chahen on karen. **[S2]**

**PQ-17** — Aik bill do tareeqon se (kuch cash, kuch card) ada ho sakta hai? Aik table ka bill alag alag logon mein (cheezon ke hisaab se ya barabar) taqseem hota hai?
Mashwara: dono haan. Kyun: dono aam hain aur baad mein jorna mushkil hota hai. **[S2]**

**PQ-18** — "Online payment" se kya murad hai — bank transfer, JazzCash, Easypaisa, Raast QR? Reference number likhna zaroori ho?
Mashwara: har tareeqa alag naam se, reference number lazmi; card machine se direct connection baad mein. Kyun: din ke aakhir mein bank se milana aasaan. **[S2]**

### F. Discount, cancel aur approval

**PQ-19** — Discount kaun de sakta hai aur kitna? Muft (complimentary) khana kaun de sakta hai? Had se zyada ho to notification kisko jaye?
Mashwara: shuru mein Cashier ko koi discount nahi; har discount aur complimentary Manager/Owner ki approval se, wajah lazmi; baad mein aap har role ki had khud set karen. Kyun: discount sab se zyada nuqsan wali jagah hai. **[S2]**

**PQ-20** — Order kitchen jaane ke baad cancel ya kam karna ho to approval kis ki? Bana hua khana wastage likha jaye? Remake (dobara banana) ka record kaise ho?
Mashwara: kitchen se pehle order lene wala khud hata sake; baad mein Manager/Owner phone pe Approve/Reject kare; bana hua khana wastage; remake asal order se jura, dobara charge nahi. **[S2]**

**PQ-21** — Paid bill mein ghalti (ghalat cheez, ghalat payment method) ho to kaun theek kare?
Mashwara: paid bill kabhi edit nahi; void + naya bill, sirf Manager/Owner, wajah ke saath. Kyun: bill ki tabdeeli chori ka sab se aam rasta hai. **[S2]**

**PQ-22** — Manager kitne minute tak approval na de to request Owner ko chali jaye?
Mashwara: 2 minute (setting, aap badal saken). Kyun: customer counter pe intezar kar raha hota hai. **[S2]**

### G. Cash, shift, day close aur rider

**PQ-23** — Cashier ki shift kaise chalti hai — shuru mein khula cash (float) diya jata hai? Shift ke aakhir mein cash kaun ginta hai aur kisko deta hai?
Mashwara: float record ho; cashier bina expected amount dekhe gine; Manager/Owner farq dekh kar band kare (stock count ki tarah). Kyun: short/excess ka saaf record. **[S4]**

**PQ-24** — Restaurant raat 12 baje ke baad bhi khula rehta hai? Din kab band hota hai aur day close kaun karta hai?
Mashwara: kaarobari din day close tak chale (raat 12 ke baad ki sale usi din mein); Manager day close kare, report Owners ke phone pe. Kyun: tareekh badalne se sale do din mein na bate. **[S4; token reset S1 mein isi se]**

**PQ-25** — Rider wapas aa kar counter pe cash har order ka alag deta hai ya shift ke aakhir mein ikattha? Rider ko pehle khula (change) diya jata hai?
Mashwara: har delivery order pe counter "cash wasool" kare; jis rider ka baqaya ho uski list Manager/Owner ko dikhe. Kyun: rider cash aaj ki sab se bari risk wali jagah ho sakti hai. **[S4]**

**PQ-26** — Counter ke drawer se koi kharcha diya jata hai (chhoti khareed, rider ka petrol waghera)?
Mashwara: haan to "cash out" wajah ke saath record ho aur Manager/Owner approve kare; kharche ka poora hisaab Accounts module mein. Kyun: drawer ka farq samajh aaye. **[S4]**

### H. Udhaar (credit) customers

**PQ-27** — Udhaar kin customers ko milta hai? List kaun banata hai? Har customer ki had (limit) hai?
Mashwara: list mein sirf Owner shamil kare; har customer ki had; had se upar Owner ki approval. Kyun: udhaar wapas na aaye to seedha nuqsan. **[S4]**

**PQ-28** — Purana udhaar abhi kahan likha hai (Candela ya register)? Kya woh ERP mein laana hai? *(Answered 2026-12-11 through plan PKQ-34: purana baqaya trial se pehle aik dafa likha jaye.)*
Mashwara: Recovery app ke saath purane baqaye import karein. Kyun: do jagah hisaab na rahe. *(S4 ko nahi rokta)*

### I. Sale se stock kam hona

**PQ-29** — Pehle module mein sale se stock kam ho, ya sirf sale record ho aur closing aaj ki tarah ho?
Mashwara: pehle sirf record; recipe se stock kam karna recipes (Production) ke saath. Kyun: recipe ke baghair stock ghalat dikhega aur dohri kami ka khatra hai. *(S1–S4 ko nahi rokta)*

**PQ-30** — Jab shuru ho: stock kab kam ho — kitchen ko order jaane par, Ready par, ya payment par?
Mashwara: Ready par, neeche (Lower) kitchen se; Ready se pehle cancel = kuch kam nahi, baad mein = wastage. Kyun: tab cheez waqai ban chuki hoti hai.

**PQ-31** — Seedhi bikne wali cheezen (cold drink, pani…) kahan rakhi jati hain aur kahan se kam hon?
Mashwara: inse shuru karein, us counter/fridge location se jahan se bikti hain. Kyun: recipe ki zaroorat nahi, faida fauran.

**PQ-32** — System mein stock na ho (minus) to sale rok di jaye?
Mashwara: kabhi na roken; sale ho aur cheez minus list mein aaye (transfer ki tarah, ADR-0018). Kyun: customer ko inkaar nahi, aur system ka stock ghalat bhi ho sakta hai.

### J. Offline, bill ki shakal aur reports

**PQ-33** — Agar restaurant ka local server ya WiFi hi band ho jaye to kaghaz ki bill book backup rakhein aur baad mein Manager ERP mein entry kare?
Mashwara: haan. Kyun: restaurant kabhi na ruke. *(go-live)*

**PQ-34** — Roz Owner ko phone pe kaun si 3–5 reports chahiyen?
Mashwara: din ki sale (order type aur payment ke hisaab se); discount/void/complimentary list approver ke naam ke saath; cash short/excess; rider ka baqaya; sab se zyada bikne wali cheezen. *(nahi rokta)*

**PQ-35** — Bill pe English ho ya Urdu bhi? Logo, pata, phone, tax number?
Mashwara: English, menu cheez ka Urdu naam optional. *(S2)*
## 4. Proposed first slices

Each slice: Architect first (data model, contracts, screens), then Backend and Frontend, then independent QA and Review (ERP-ROADMAP section 3). The POS can pilot after slices 1, 2 and 4 (and P4 offline); slice 3 can pilot alongside.

### Slice 1 — Menu → order → Kitchen screen

Needs: PQ-02 to PQ-06, PQ-08, PQ-09, PQ-11, PQ-12, PQ-13 (PQ-07 for the delivery order shape); boundary approval (1.6); P2.
In: menu setup (categories, items, variants, add-ons, deals, prices with history); counters, halls, tables, stations; roles Cashier and Kitchen station login; POS counter order entry for dine-in, takeaway and phone orders; tickets split by station; Kitchen screen with live tickets, Ready, recall, "item finished"; "order ready" notification to the counter. Out: payment, discount, void after sending (blocked in the UI), waiter app, stock.

1. Given a menu item with variants and add-ons, when a cashier adds it to an order, then the price comes from the chosen variant and add-ons and the ticket shows the variant, add-ons and note.
2. Given an order with items of two stations, when it is sent, then each station's screen shows only its own items within about a second, and the Upper Kitchen gets nothing.
3. Given a deal, when it is sent, then each component appears on its own station and the order shows one deal price.
4. Given a sent order, when the cashier adds an item, then only the new item is sent as a new ticket.
5. Given every item is marked Ready, then the order becomes Ready and the counter is notified; a ticket marked by mistake can be recalled.
6. Given a station login, when it tries any action other than viewing and marking its own tickets, then the server refuses (403) and audits it.
7. Given a price change by an authorised user, then the change is audited and orders already taken keep their price; a user without the permission is refused.
8. Given an item marked "finished", then POS cannot add it until it is switched back.

### Slice 2 — Bill, payment, discounts, voids with approvals

Changed 2026-12-11 (owner, PKQ-07: "Tax abhi ni ha magr bad ma lagna ga"): no tax now; plan POS-3 builds a tax setting switched off (DEFAULT, plan R-45), so acceptance 6 applies only once tax is switched on with the PQ-15 answers. Kept as the original proposal for history.

Needs: PQ-15 to PQ-22; P1 notifications.
In: bill and receipt printing (reprint marked Duplicate), payments cash/card/online with split payment and split bill, change due, service/delivery charge if answered, discounts and complimentary with role limits and approval requests, void after sending with approval and kitchen alert, refund, tax lines per PQ-15 (live tax integration as its own slice if required).

1. Given a bill of 2 methods, when the parts equal the total, then it is Paid; otherwise it cannot be closed.
2. Given a cashier above their discount limit, when they apply a discount, then an approval request reaches a Manager/Owner with Approve/Reject, escalates after the set time, and the bill waits.
3. Given an item already sent, when a void is requested, then it needs reason + approval; on approval the station screen shows it struck through until acknowledged; the record is kept, not deleted.
4. Given a paid bill, then it cannot be edited; a correction is a void + new bill or a refund by a permitted user, linked to the original.
5. Given a reprint, then it says "Duplicate" and is audited.
6. Given tax settings from PQ-15, then each bill shows the tax lines exactly as the owner and tax advisor specified (no tax logic before that answer).

### Slice 3 — Waiter app

Needs: PQ-14; slice 1.
In: installable web app on phones; table map with status; take and send orders for tables; add items; "order ready" push; request bill; move/merge tables (audited).

1. Given a waiter logged in on a phone, when they open a free table and send items, then the tickets reach the stations as in slice 1 and the table becomes occupied.
2. Given the order is Ready, then the waiter who took it gets a notification within about a second (push when the app is closed).
3. Given a waiter, then they cannot take payment, give discounts or void sent items unless the Owners granted that permission.
4. Given WiFi drops briefly while sending, then the order is not created twice when the phone retries.

### Slice 4 — Shift, cash drawer, day close, rider cash, credit sale

Changed 2026-12-11 (owner, PKQ-06 and PKQ-08; plan POS-3): no blind cash count — the cashier closes his own shift seeing the expected cash, and the Manager reviews later (acceptance 1 below no longer applies); credit only to allowed customers within their limit, above it only with Owner / Manager approval (PKQ-32; acceptance 3 holds). Kept as the original proposal for history.

Needs: PQ-23 to PQ-27; slice 2.
In: shift open with float, cash in/out with reason, blind cash count, Manager/Owner close with short/excess; rider cash collection per delivery order with pending list per rider; credit sale to listed customers with limit/approval; day close with checks; owner day report on phone.

1. Given an open shift, when the cashier counts cash, then they do not see the expected amount; the Manager/Owner sees expected vs counted and the short/excess is recorded.
2. Given a delivery order with a rider, when the cashier records the cash received, then it leaves the rider's pending list and is counted in that shift's cash.
3. Given a customer not on the credit list, then a credit settlement is refused; above the limit it needs approval.
4. Given open orders or open shifts, then day close is refused with the list of what is open.
5. Given day close, then the owners receive the day report (PQ-34 contents) and tokens restart.

### After these slices

- ~~Stock deduction from sales, starting with direct-sale items; menu recipes with the Production module.~~ Changed 2026-12-10: recipes for all items (plan RCP-1), the Upper Kitchen batch entry (plan PRD-0) and stock from sales (plan POS-6) come before the trial.
- Live tax integration if PQ-15 requires it (may need to come before go-live).
- Delivery + Rider module (Q-024), Customer app and online orders (cloud home, paused offline).

## Owner answers, 2026-12-09 (Asia/Karachi ~15:50, question form)

| PQ | Answer | Effect |
|---|---|---|
| PQ-01 | The current software can export the products list. | Menu import from the export (ADR-0017 import tool pattern); which software and who exports: ask when slice 1 starts. |
| PQ-02 | Sizes with their own prices: **yes**. Paid add-ons: **yes**. Kitchen instructions ("no onion") reach the kitchen: **yes**. | POS-07, POS-08 → CONFIRMED. |
| PQ-03 | Deals: **fixed price + a few predefined choices** (e.g. drink flavour). | POS-09 price and choices → CONFIRMED; station routing of components stays PROPOSED (PQ-09). |
| PQ-04 | **One price** for dine-in, takeaway and delivery; **Manager may also change prices**. | POS-10: one price and Owner + Manager CONFIRMED; permission code, audit and bill keeping its price stay PROPOSED. |

## Owner answers, 2026-12-10 (Asia/Karachi ~11:25)

- **Trial scope (owner):** "pehlay basic bnat han phir trail karen gay" — the store trial starts after these are built: **POS (counter billing), Kitchen screen, Purchaser app** (Waiter app later). Recorded in ADR-0022 (update).
- **PQ-09 (owner):** the Lower kitchen has many departments — "pizza, biryani, cold drinks, juice, etc. … har ik ki alag screen bnay gi or hr cheez k order usi k deprtment ko jay ga": **every department has its own screen, and each menu item's order goes to its department.** The full department list is configured by the Owner / Manager (not fixed in code). Upper Kitchen receives no order tickets (unchanged proposal, POS-23).
- Not answered, **DEFAULT / ASSUMED by the Master** (owner may change any time):
  - PQ-13: station (department) screens use a **station login** that can only see and mark its own department's tickets (no money, no approvals); every action stamped with the screen.
  - PQ-12: new role **Cashier** for counter billing (discounts / cancellations need Manager approval); Waiter role comes with the Waiter app.
  - PQ-08: takeaway gets a **daily token starting at 1**; every order also keeps a permanent number.

### Owner answers, 2026-12-10 (~11:35): POS counters and rider cash

Owner's words: "3 pos han filhal kbhi 5 bhe hotay han. har pos pr cash ka mokaml kam hota, delivery boy ko jab delivery wli cheez di jti ha tab us k name pr handover ki jati ha, jab woh wapis aa kr payment krta ha to jis pos pr payment krta woh pos wala larka us say payment lay kr pc ma us say payment received krta ha aor payment usi pos walay k khaty m chali jti h. **pehlay plan bnna phir kam krna.**"

- **PQ-05 → CONFIRMED:** 3 POS counters today, sometimes 5; **every POS does the full cash work** (its own cash account / drawer). The number of POS is configurable.
- **Rider handover → CONFIRMED (extends Q-043):** when a delivery order is given to the delivery boy it is **handed over in his name** (the order is on the rider until he pays). When he returns he pays at **any POS**; that POS's cashier records "payment received" and the money goes into **that cashier's account** (not the POS that made the bill). So: a rider-outstanding list per rider, and the receiving cashier's shift cash increases.
- **Process instruction → binding:** **plan first, then build.** No POS code before the owner has seen and approved the POS plan.
- Not answered, **DEFAULT / ASSUMED by the Master** (owner may change): PQ-10 bill printer at each POS, kitchen screens without printers (slip from the counter if a screen fails); PQ-11 the department's cook presses Ready, counter notified at once, a ticket turns late after 15 minutes (a setting); PQ-15 tax authority unknown — the first POS slice prints a normal (non-tax-integrated) bill with a configurable tax line; tax authority integration is asked again before go-live.

## Owner answers 2026-12-10 (question form after the plan)

The owner approved the plan [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md): "Paln k mtabiq Kam shoro kr do agr Kuch pochna Howa to poch lena". Then he answered in a question form. Exact words; the question IDs are the plan's (B.10).

| Question | Answer | Effect |
|---|---|---|
| PKQ-01 (with PKQ-17): "POS aur Purchaser app Store ka data sirf parhen, aur stock sirf Store Keeper ki receiving (aur transfer/ginti) se badle — bikri se abhi stock kam na ho (recipes aane tak). Manzoor?" | Not the recommendation: "Pos say jab order punch ho jay aor kitchen say serve ho jay to woh product Kam ho jay aor pucher app ma purchaser stock dekh saky aor price dekh saky ga aor ao Jo Jo purchers khreday gay woh app ma add kr day ga phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga" | A sale reduces stock: POS-55 → CONFIRMED (details below). The Purchaser sees stock and prices: ADR-0020 D-05 changed (ADR-0020 update 2026-12-10). The purchaser enters what he buys; the purchase is complete only at the Store Keeper's receipt (plan R-82, R-94). Boundary: separate POS / Purchaser data and Inventory owning stock are approved with these changes (MODULE-BOUNDARIES.md); POS-58 not chosen |
| PKQ-03 (= PQ-13): "Kitchen ke har department ki screen ka apna 'screen login' ho (sirf apne orders dekhe aur Tayyar dabaye; paise/manzoori ka koi kaam nahi)? Pehle faisla tha ke har bande ka apna login ho; yeh sirf in screens ke liye chhoot hogi." | "Haan, screen login (Recommended)" — option description: "Har Tayyar par screen ka naam record." | POS-53 → CONFIRMED; ADR-0023 |
| PKQ-04: "Kitchen ki department screens poora din login rahen? (Abhi 30 minute bekaar rehne par logout hota hai, jo in screens ko band kar dega.)" | "Haan, sirf in screens ke liye (Recommended)" — option description: "Din band hone par ya Owner ke 'End session' se logout." | ADR-0023 (no idle logout for these screens only; 16-hour maximum DEFAULT). Cashiers keep 30 minutes. Changed 2026-12-11 by PKQ-29: no maximum, no logout at day close. |
| PKQ-18 (= PQ-31, location): "Order serve hone par kis jagah ka stock kam ho?" | "Har department ki apni jagah" — option description: "Pizza, biryani, juice wagera ki alag alag stock jagah." Not picked: "Lower Kitchen ka (Recommended)" ("Store maal Lower Kitchen ko transfer karta hai; wahin se bikta hai."), "Seedha Store ka" | POS-57 location CONFIRMED: each department (pizza, biryani, juice …) has its own stock location |
| PKQ-19 (= PQ-29): "Recipes abhi nahi bani. Shuru mein kin cheezon ka stock bikri se kam ho?" | "Sab items, recipe abhi banayen" — option description: "Har menu item ke saamaan ki miqdar pehle likhni hogi; trial der se." Not picked: "Pehle seedhi bikne wali (Recommended)" | Recipes for every menu item now; the trial may start later. POS-58 not chosen |
| PKQ-20 (= PQ-30): "System mein 'serve ho gaya' kab mana jaye?" | "Department 'Tayyar' dabaye (Recommended)" — option description: "Kitchen screen par Ready dabate hi stock kam." | POS-59: deduct when the department marks Ready |
| PKQ-21: "Jab bikri se stock kam hoga, to Lower Kitchen ki rozana ginti ka farq sirf zaya/kami (wastage) dikhayega. Theek hai?" | "Haan, theek (Recommended)" — option description: "Ek cheez do dafa nahi katay gi." | POS-57 (4): the count difference shows wastage / shortage |
| WiFi: "customers aur staff ka WiFi alag hai ya ek hi?" | "Customers ko WiFi nahi dete" | ADR-0022 update (Master's reading: customers are not given the WiFi password, so normally only staff devices join; the owner's acceptance of the plain-HTTP risk is still pending) |

- New questions from these answers (plan B.10): PKQ-22 to PKQ-25, answered later the same day (below); PKQ-26 (recipe changes and owner approval, INV §9) is still **open**.
- Answered 2026-12-10 (question form; the question, the picked option and its description, exact words). Only those texts are CONFIRMED; the rest is marked DEFAULT:

| Question | Answer | Effect |
|---|---|---|
| PKQ-22: "Har department ki apni stock jagah hogi. Store se maal kaise pohanche?" | "Store se seedha department (Recommended)" — option description: "Store → Pizza. Ek hi entry; tel/piyaz jaise saanjhi cheezen har department ko uske hisse ke mutabiq." | CONFIRMED: Store → department location directly, one entry; shared items (oil, onion) go to each department by its share. DEFAULT (Master, from the recommendation): demands for the department location (plan R-107) |
| PKQ-23: "Kya har department ki jagah ki ginti bhi roz ho, jaise aaj Lower Kitchen ki hoti hai?" | "Haan, roz din band par (Recommended)" — option description: "Bina system ka stock dekhe ginti; Manager/Owner farq final kare. Yehi farq wastage." | CONFIRMED: counted daily at day close, blind; Manager / Owner finalise the difference; the difference is wastage. DEFAULT (Master, from the recommendation): who counts; the ADR-0019 D-04 count flow (plan R-108, R-86; POS-57) |
| PKQ-24: "Jis din department ki jagahen shuru hon, us din Lower Kitchen mein jo maal para hai uska kya karen?" | "Gin kar departments ko transfer (Recommended)" — option description: "Lower Kitchen ki ginti, phir har cheez us department ko jo use istemal karta hai. Purana record rahega." | CONFIRMED: the Lower Kitchen is counted, then each item is transferred to the department that uses it; old records stay. DEFAULT (Master, from the recommendation): the Lower Kitchen location is not closed; sales reduce stock from that day (plan R-109) |
| PKQ-25: "Upper Kitchen jo cheezen pehle tayyar karta hai (dough, gravy, marinated chicken): recipe mein kya likha jaye?" | "Tayyar cheez (Recommended)" — option description: "Jaise '1 dough ball'. Upper Kitchen batch banane par saada entry kare ('20 dough ball bane') aur department ko bheje." | CONFIRMED: the recipe names the prepared item, e.g. "1 dough ball"; the Upper Kitchen makes a simple entry per batch ("20 dough ball bane") and sends it to the department (plan slice PRD-0 before POS-6; R-111 CONFIRMED in principle, details DEFAULT). DEFAULT (Master, from the recommendation): the prepared item is a WIP stock item; departments list raw items only for what they add themselves (plan R-110) |

- **DEFAULT / ASSUMED by the Master** (owner may change): menu recipes per item size, add-ons may have their own recipe lines, a deal uses its parts' recipes, `recipe.manage` for Owner and Manager, recipes kept with history, owned by Inventory (plan RCP-1, R-87); a cancellation after Ready reverses the deduction (R-88); a sale is never refused for missing stock (R-89); the Purchaser sees the store balances of the items on his POs, and both stock and price are permissions in his starting set that an Owner can block per person (plan R-91, R-92).

## Owner answers 2026-12-11 (question form)

Exact words; the question IDs are the plan's (B.10). For PKQ-12 to PKQ-14: the question, the picked option and its description. For PKQ-05 he typed his own answer, so the options shown are given too. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master).

| Question | Answer | Effect |
|---|---|---|
| PKQ-05: "Payment kab li jaye?" Options shown: (1) "Takeaway pehle, dine-in aakhir mein (Recommended)" — description: "Takeaway: pehle payment phir kitchen. Dine-in: pehle kitchen, payment aakhir mein. Delivery: rider baad mein payment kare."; (2) "Har order: pehle payment"; (3) "Har order: kitchen pehle, payment baad" | He typed his own answer: "1 aor 2 both . Single button pr payment bhe ho jay aor order bhe" | CONFIRMED: one button takes the payment and sends the order to the kitchen together ("Pay & Send"); option 1 and 2 both, so dine-in and delivery may still be sent first and paid later. Master's reading: both ways are available on every order. DEFAULT (Master): takeaway uses Pay & Send by default; "Send without payment" for takeaway is allowed and shows on the unpaid list; a delivery paid before handover adds nothing to the rider's outstanding (plan R-43, slice POS-3) |
| PKQ-12: "Server abhi sirf restaurant ke andar chalta hai, is liye Purchaser app bazaar mein nahi chalegi jab tak system online (VPS) na ho. Filhal purchaser jane se pehle list dekhe, bazaar mein bill ki photo phone se le, aur wapas aa kar WiFi par entry kare. Theek hai?" | "Haan, filhal yehi (Recommended)" — option description: "VPS aane par wahi app bazaar se live chalegi." | CONFIRMED: Purchaser app on the restaurant WiFi only until the VPS; the same app live from the market after it (plan R-101) |
| PKQ-13: "Purchaser jis dukaan se khareede woh PO ke supplier se alag ho sakti hai? Dukaan kaise likhe?" | "List se chune ya naam likhe (Recommended)" — option description: "List mein na ho to naam likhe; Manager baad mein list mein daal de. Store ki receiving PO ke supplier par hi rahe." | CONFIRMED: shop from the list or typed; a Manager adds it to the list later; the Store's receipt stays under the PO's supplier. DEFAULT (Master): the list is the active supplier names; the typed name is kept on the purchase (plan R-102) |
| PKQ-14: "Bill ki photo lazmi ho? Dukaandar bill na de to?" | "Lazmi; na ho to wajah (Recommended)" — option description: "'Bill nahi mila' tick aur wajah; aisi entry Manager ko alag nazar aaye." | CONFIRMED: bill photo required; "Bill nahi mila" tick with a reason; such entries shown separately to the Manager. DEFAULT (Master): a "No bill" mark and filter for Owner / Manager (plan R-103) |

Later the same day (2026-12-11) he answered five new POS questions (plan B.10, PKQ-27 to PKQ-31), recorded the same way:

| Question | Answer | Effect |
|---|---|---|
| PKQ-27: "Takeaway ka bill pehle hi pay ho chuka hai aur customer ek cheez aur mangta hai. Kya karein?" | "Naya chhota order banayein (Recommended)" — option description: "Paid bill kabhi nahi badalta; naya token, naya bill." | CONFIRMED: a paid bill never changes; a further item is a new order with a new token and a new bill (POS-29 holds). DEFAULT (Master): the same for every paid order type (plan R-49) |
| PKQ-28: "Din band (Day close) kaun kar sake? Din band par saari kitchen screens logout hongi, phir agle din Manager har screen dobara login karega." Options: "Owner aur Manager (Recommended)" — description: "Owner chahe to Cashier ko bhi ijazat de sake. Jab tak koi order khula ho, din band na ho."; "Cashier bhi" | "Cashier bhi" | CONFIRMED: Owner, Manager and Cashier may close the day (POS-43, plan R-75). The screen logout in the question no longer applies (PKQ-29). DEFAULT (Master): the day close checks; `pos.day.manage` in the Cashier's starting set |
| PKQ-29: "Kitchen screens khud kisi waqt (maslan raat 4 baje) logout hon, ya sirf din band karne par?" Options: "Sirf din band par (Recommended)" — description: "Ya Owner 'End session' kare. Phir bhi 16 ghante baad khud logout."; "Mukarrar waqt par bhi" — description: "Aap waqt batayen." Follow-up: "Aap ne kaha kitchen screens khud logout karein, khud ba khud na ho. To kya din band (Day close) karne par bhi screens login hi rahen?" | He typed: "Log out khod kren khobakhod na ho". Follow-up: "Haan, login rahen (Recommended)" — option description: "Sirf screen khud logout kare ya Owner 'End session' kare. Password badalne ya user band karne par logout hoga." | CONFIRMED: no automatic logout of department screens (no idle limit, no maximum, not at day close); ends on the screen's own logout, the Owner's "End session", a password change or deactivation (POS-53, plan R-25). DEFAULT (Master / Security): a role or department change and a new login of the same screen user also end it. Trade-off: a stolen station login stays valid until someone ends it, limited to that department's tickets (accepted by the owner later the same day, below). ADR-0023 and ADR-0014 updates 2026-12-11 |
| PKQ-30: "Kitchen ki screen par delivery/takeaway customer ka naam dikhe?" Options: "Nahi, sirf token/table (Recommended)" — description: "Phone aur address kabhi nahi."; "Haan, naam dikhe" — description: "Phone aur address phir bhi nahi." | He typed: "Token number aor delivery/takeaway/tlab jis trha ka order ho woh dikhy die in dikhy" | CONFIRMED: the ticket shows the token number and the order type. Master's reading: dine-in with its table; no customer name, phone or address (POS-24 narrowed, plan R-112). DEFAULT (Master): every order type gets a token (plan R-35) |
| PKQ-31: "Agar kitchen ne 'Tayyar' nahi dabaya aur cashier order customer ko de de, to kya ho?" | "Cashier confirm kar ke de sake (Recommended)" — option description: "Woh cheezen tab 'Tayyar' maani jayengi; record mein cashier ka naam. Stock bhi tab kam hoga." | CONFIRMED: the cashier may hand over after confirming; those items count as Ready with the cashier's name; stock goes down then (plan R-39, R-85; POS-59) |

## Owner answers 2026-12-11, 13:55 (question form)

Asia/Karachi 13:55. Exact words: the question, every option shown with its description, and the option he picked or the words he typed. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master). Question IDs are the plan's (B.10).

| Question | Answer | Effect |
|---|---|---|
| Station login risk (follows PKQ-29): "Kitchen screens khud logout nahi hoti. Agar kisi screen ka password chori ho jaye to woh login tab tak chalega jab tak koi band na kare (sirf us department ke orders dekhna aur Tayyar dabana; paise/qeemat/customer nahi). Naya login hote hi purana band ho jata hai. Yeh khatra qubool hai?" Options: "Haan, qubool hai" — description: "POS-2 main mein ja sakega."; "Nahi, roz raat logout ho" — description: "Mukarrar waqt par khud logout; agle din Manager login kare." | "Haan, qubool hai" | ACCEPTED: a station login stays valid until someone ends it (POS-53; ADR-0023 "Update 2026-12-11 (2)"; plan D.1 row 4a). The plain-HTTP acceptance (ADR-0022) is still pending |
| PKQ-06: "Cashier ki shift: (a) shuru mein drawer mein khula cash (float) cashier likhe; (b) drawer se kharcha/cash nikle to wajah ke saath record ho; (c) shift band par cashier bina system ka hisaab dekhe cash gine, aur Manager/Owner farq dekh kar shift band kare. Theek hai?" Options: "Haan, aisa hi (Recommended)" — description: "Farq (kam/zyada) record mein rahega."; "Cashier khud shift band kare" — description: "Hisaab dekh kar; Manager baad mein dekhe." | "Cashier khud shift band kare" (not the recommendation) | CONFIRMED: the cashier closes his own shift, seeing the system's figures (not blind); the Manager looks later (POS-42 changed, plan R-51). DEFAULT (Master): (a) float typed by the cashier and (b) cash in/out with a reason (in the question, not answered separately); short/excess recorded; a "Reviewed" mark. A cashier can now close the night alone (POS-43, plan R-75) |
| PKQ-07: "Aaj ke bill par tax (GST) likha hota hai?" Options: "Nahi, tax line nahi (Recommended)" — description: "Setting rahegi; baad mein consultant se pooch kar laga sakte hain."; "Haan, qeemat mein shamil"; "Haan, upar se lagta hai" — description: "Percent batayen." | He typed: "Tax abhi ni ha magr bad ma lagna ga" | CONFIRMED: no tax now; tax will be added later (POS-37). DEFAULT (Master): POS-3 builds a tax setting, off, with both modes, so it can be switched on later without a rebuild. Open later, before tax is switched on: rate, inside the price or on top, authority (PQ-15) (plan R-45) |
| PKQ-08: "Udhaar (credit) wala bill kaise bane?" Options: "Manager/Owner ki ijazat se (Recommended)" — description: "Payment 'Udhaar': customer ka naam aur number lazmi; din ki report mein list; wasooli baad mein Recovery app se."; "Cashier khud de sake" — description: "Naam aur number phir bhi lazmi."; "Abhi udhaar nahi" | He typed: "Jis customer ko allow ho ga Sirf usi ko udhar dia ja saky ga us ki limit k mutabiq" | CONFIRMED: credit only to customers who are allowed credit, and only within each customer's limit (POS-47). DEFAULT (Master): customer list with "credit allowed" and a limit set by Owner/Manager (`customer.credit.manage`); the cashier picks an allowed customer; refused when outstanding + bill > limit (replaced by PKQ-32 below: with Owner / Manager approval); no per-bill Manager approval inside the limit; outstanding shown; listed in the day report; collection later in the Recovery app (until then at the POS, PKQ-34 below); POS keeps the credit accounts until a Recovery / Finance module exists (sections 1.3, 1.5; plan R-47, C.0.1) |

- PQ-23, PQ-26 (shift) and PQ-27 (credit list and limit) of section 3 are answered in part by PKQ-06, PKQ-08 and PKQ-33; PQ-28 (old credit) by PKQ-34; PQ-15 (tax authority, rate, mode) stays open until tax is to be added.

Later the same day (about 14:10) he answered the three credit questions that followed PKQ-08 (plan B.10), recorded the same way:

| Question | Answer | Effect |
|---|---|---|
| PKQ-32: "Udhaar customer ka baqaya + naya bill us ki had (limit) se zyada ho jaye to kya ho?" Options: "Bill na bane (Recommended)" — description: "Cashier ko baqaya aur had nazar aaye; pehle wasooli ho ya Owner had barhaye."; "Owner/Manager ijazat se ban sake" — description: "Phone par Approve wali notification jayegi." | "Owner/Manager ijazat se ban sake" (not the recommendation) | CONFIRMED: an over-limit credit bill can be made with an Owner's or Manager's approval, asked by an Approve notification (ADR-0020 D-03, P1; on the restaurant PC server in an open ERP, phone push after the move online). DEFAULT (Master): the bill waits and is not paid as credit until approved; the cashier may take cash or card instead; one approval does not raise the limit; audited (POS-47, plan R-47) |
| PKQ-33: "Kis customer ko udhaar milega aur us ki had kitni ho, yeh kaun set kare?" Options: "Owner aur Manager (Recommended)" — description: "Har tabdeeli ka record; Owner kisi Manager se yeh ikhtiyar hata sake."; "Sirf Owner" | "Owner aur Manager (Recommended)" | CONFIRMED: Owner and Manager set who gets credit and the limits; every change is recorded; an Owner can take the right from a Manager. DEFAULT (Master): permission `customer.credit.manage` (POS-47) |
| PKQ-34: "Jab tak Recovery app nahi banti, udhaar wala customer paise wapas de to kahan likha jaye? Aur purana udhaar (register/Candela) ERP mein shuru ka baqaya ban kar aaye?" Options: "POS par wasooli + purana baqaya (Recommended)" — description: "Jis cashier ne paise liye us ke khate mein; trial se pehle Owner/Manager har customer ka purana baqaya aik dafa likhen."; "POS par wasooli, purana nahi" — description: "Udhaar ERP mein naye sire se shuru."; "Recovery app ka intezar" | "POS par wasooli + purana baqaya (Recommended)" | CONFIRMED: collection at the POS into the account of the cashier who took the money; before the trial an Owner / Manager enters each customer's old balance once. PQ-28 answered. DEFAULT (Master): recorded with who and when; built in plan POS-3 next to the customer ledger (section 1.3; POS-47) |

## Owner answers 2026-12-11, about 14:30 (question form)

Four POS-3 details the detailed design ([pos-3-contract.md](../engineering/pos-3-contract.md)) had left as DEFAULT (its open points O-3, O-4, O-6, O-8). Exact words: the question, every option shown with its description, and the option he picked. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master). Question IDs are the plan's (B.10).

| Question | Answer | Effect |
|---|---|---|
| PKQ-35 (contract O-3): "Udhaar had se zyada ho aur manzoori ka intezar ho, to kya kitchen order banana shuru kar de?" Options: "Haan, kitchen shuru kare (Recommended)" — description: "Customer intezar na kare; manzoori na mile to cashier cash/card le."; "Nahi, manzoori ke baad" — description: "Order kitchen ko tab jaye jab Owner/Manager Approve kare." | "Haan, kitchen shuru kare (Recommended)" | CONFIRMED: while an over-limit credit approval waits, the order goes to the kitchen at once; if it is not approved, the cashier takes cash or card (POS-47). DEFAULT (Master): the order shows "Waiting for approval"; a cash part is kept aside and given back on Reject |
| PKQ-36 (contract O-4): "Shift band karte waqt cash mein farq (kam/zyada) ho to cashier ko wajah likhna lazmi ho?" Options: "Haan, lazmi (Recommended)" — description: "Manager baad mein dekhe."; "Nahi" | "Haan, lazmi (Recommended)" | CONFIRMED: a shift closed with a cash difference needs the cashier's reason; the Manager looks at it later (POS-42). DEFAULT (Master): no notification of a difference |
| PKQ-37 (contract O-6): "Bill ka total poore rupay mein gol (round) ho? Maslan 1,234.50 → 1,235" Options: "Nahi, jaisa bane (Recommended)" — description: "Abhi tax nahi, qeematein poore rupay mein hain."; "Haan, poore rupay" | "Nahi, jaisa bane (Recommended)" | CONFIRMED: the bill total is not rounded to whole rupees (POS-28) |
| PKQ-38 (contract O-8): "Udhaar wala customer apne baqaye se zyada paise de de (advance) to?" Options: "Qabool na ho (Recommended)" — description: "Sirf baqaya tak wasooli; advance ka hisaab baad mein."; "Advance ban jaye" — description: "Agle udhaar se kat jaye." | "Advance ban jaye" (not the recommendation) | CONFIRMED: a collection above the outstanding is accepted; the customer's balance goes below zero (an advance) and his next credit bills use it first (POS-47). Replaces the DEFAULT "refused". DEFAULT (Master): outstanding shown 0 with "advance Rs X"; the limit check uses the balance, so an advance adds headroom; the advance appears in the reports; an advance only for an active customer allowed credit (a collection needs a credit customer) |

- Still open from the Security design review of the POS-3 contract (MINOR-7): how long a credit customer's name and phone are kept and whether an Owner may erase them ([OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md), "POS-3 O-24"; DEFAULT: kept, never deleted, the customer can be switched off).

## Owner answers 2026-12-12, about 14:30 (question form)

POS-4 (delivery and riders): PKQ-09 in two parts and the new questions PKQ-39 and PKQ-40. Exact words: the question, every option shown with its description, and the option he picked or the words he typed. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master). Question IDs are the plan's (B.10).

| Question | Answer | Effect |
|---|---|---|
| PKQ-09a: "Rider ko delivery par jate waqt khula (change) diya jata hai?" Options: "Haan, cashier ke khate se (Recommended)" — description: "Jis cashier ne diya us ke drawer se cash-out; rider ke baqaye mein jur jaye; wapsi par hisaab."; "Nahi, rider apna khula rakhta hai" | "Haan, cashier ke khate se (Recommended)" | CONFIRMED: change given to a rider leaves the giving cashier's drawer as a cash out, is added to what the rider owes and is settled when he comes back (POS-45; PQ-25 answered). DEFAULT (Master): given with the hand-over, never more than the drawer; counted back on the same rider receipt as his bills, into the receiving cashier's shift (PKQ-42 asked; answered later the same day: confirmed) |
| PKQ-09b: "Delivery charge lagta hai?" Options: "Abhi nahi, setting rahe (Recommended)" — description: "Setting mein raqam 0; baad mein laga sakte hain."; "Haan, fixed raqam" — description: "Raqam batayen."; "Haan, area ke hisaab se" | "Haan, area ke hisaab se" (not the recommendation) | CONFIRMED: a delivery charge is taken and depends on the delivery area (POS-28, POS-45; PQ-16 answered for delivery; a service charge stays unasked). DEFAULT (Master): delivery areas with a charge each (Owner / Manager); the cashier picks the area on a delivery order; a separate "Delivery charge" line on the bill, not a menu item, no kitchen ticket, in the tax base when tax is on; the order keeps the charge of its moment; the cashier cannot change it on one order (PKQ-41 asked; answered later the same day: he may, with a reason) |
| PKQ-39: "Rider ki list (naam, phone) kaun banaye aur rider kaun assign kare?" Options: "List Owner/Manager, assign cashier (Recommended)" — description: "Rider login nahi karta; cashier handover par rider chune."; "Sab cashier list bhi bana sakein" | "List Owner/Manager, assign cashier (Recommended)" | CONFIRMED: Owner / Manager keep the riders list (name, phone); the cashier picks the rider at hand-over; the rider does not log in (POS-16, POS-45). DEFAULT (Master): permissions `pos.rider.manage` (Owner, Manager), `pos.delivery.handover` and `pos.rider.receive` (Owner, Manager, Cashier); a rider is never deleted, only switched off |
| PKQ-40: "Rider kitni der tak paise wapas na laye to Manager ko notification jaye?" Options: "1 ghante baad (Recommended)" — description: "Setting se badal saken."; "2 ghante baad"; "Notification nahi, sirf list" | He typed: "har erea ka time alag hota ha to usi hissab say wapisi ka time setup ho ga" | CONFIRMED: every delivery area has its own expected return time and the late alert uses that area's time (POS-45). DEFAULT (Master): the alert is an INFO notification (not an approval) to Owner / Manager (`pos.rider.alert`) when a hand-over is still out after its area's time, once per hand-over; the areas (name, Urdu name, delivery charge, return minutes, active) are kept by Owner / Manager; the hand-over keeps the time of its moment |

- The questions the POS-4 contract raised, PKQ-41 and PKQ-42, and the new PKQ-43 were answered later the same day (next section).

## Owner answers 2026-12-12, second question form

POS-4 (delivery and riders): PKQ-41 and PKQ-42 (raised by the POS-4 contract) and the new PKQ-43. Exact words: the question, every option shown with its description, and the option he picked. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master). Question IDs are the plan's (B.10).

| Question | Answer | Effect |
|---|---|---|
| PKQ-41: "Delivery charge area se khud lag jata hai. Kya cashier kisi aik order par delivery charge badal ya hata sake (maslan qareeb ka ghar ya purana customer)?" Options: "Nahi, cashier na badle (Recommended)" — description: "Ghalat area ho to order cancel/naya; kam karna ho to Manager discount de (record ke saath)."; "Haan, cashier badal sake" — description: "Wajah likh kar, record ke saath." | "Haan, cashier badal sake" (not the recommendation) | CONFIRMED: the cashier may change or remove the delivery charge on one order, with a reason, recorded (POS-28, POS-45). DEFAULT (Master): only while the order is unpaid and not handed over; the new charge between 0 and the area's charge (no raising); reason required, 3 – 200 characters; audited (old, new, by, reason); the bill / receipt shows "Delivery charge (changed)"; new permission `pos.delivery.charge.edit` in the Cashier's starting set so the Owner can take it away per person; POS-5 reports list the changes |
| PKQ-42: "Rider wapas aa kar paise de to jo khula (change) us ko diya tha, woh usi raseed mein bills ke saath hisaab ho, ya alag se?" Options: "Aik hi raseed mein (Recommended)" — description: "Cashier chahe to rider ke paas rehne de (agle trip ke liye), lekin din band se pehle wapas ho."; "Alag se wapas" | "Aik hi raseed mein (Recommended)" | CONFIRMED as designed: the change is counted back on the same rider receipt as his bills; the cashier may leave it with the rider for his next trip (POS-45). "Din band se pehle wapas ho" is changed by PKQ-43 |
| PKQ-43: "Agar koi rider raat ko wapas na aaye (ya apne paas khula rakh le), to din band kaise ho?" Options: "Manager din band kar sake (Recommended)" — description: "Rider ka baqaya agle din chala jaye aur list mein nazar aaye; rider jis din paise laye usi din wasool."; "Jab tak rider na aaye, din band na ho" | "Manager din band kar sake (Recommended)" | CONFIRMED: a Manager / Owner can close the day while orders are out with a rider or his change is not back; the rider's outstanding carries to the next day and shows in the list; money he brings later is received on that day, into that day's receiving shift (POS-43, POS-45). Replaces the Master's default of the same morning (no day close while a rider is out; plan R-66). DEFAULT (Master): a Cashier cannot close the day in that case — Manager / Owner only (`pos.day.close.override`), with a confirmation listing the riders; audited; carried hand-overs keep their original order and day; the overdue alert still fires; the bill is written in the receiving day's shift; an order of a closed day is paid only through the rider receipt of an order out with a rider, ordinary pay later stays refused |

## Owner answers 2026-12-12, POS screen v2 (owner's message and two question forms)

**The request (2026-12-12, 17:10 Asia/Karachi, written in Hindi script; meaning as relayed by the Master, the original text is not in this repository):** order types need their own fields. On **Delivery** the cashier searches and selects the customer, his address shows in the address bar when he is selected, and a small button shows his previous last 2–3 orders in a popup. On **Takeaway** the cashier searches the customer and his phone number comes. On **Dine-in** the table number and the waiter are optional. Research about ten big POS screens and let him choose. "UI bilkul alag kar do" (a completely new UI), with themes he can switch, and 3–4 menu views on the POS screen (category-wise, item-wise, grid view, list view). This is a request; the forms below record his choices.

The research is [pos-screen-research-2026-12-12.md](../research/pos-screen-research-2026-12-12.md) (Toast, Square, Lightspeed, Clover, TouchBistro, Revel, Simphony, Petpooja, Foodics, Loyverse, Odoo). Then he answered two question forms. Every question allowed several picks. Exact words: the question, every option shown with its description, and the options he picked or the words he typed. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master). Question IDs are the plan's (B.10); the rules are plan B.11 (R-120 to R-142), the slices UX-1, POS-7 and the later items in plan Part C, the decision record [ADR-0024](../decisions/ADR-0024-pos-screen-v2-and-themes.md) (Proposed). Slice POS-7 is not requirement POS-07 of this file.

**Form 1**

| Question | Answer | Effect |
|---|---|---|
| PKQ-44: "Delivery order par kya kya ho?" Options: "Phone se search + address khud" — description: "Phone/naam likhte hi customer; chunte hi address bar bhar jaye."; "Aik customer ke kai address" — description: "Ghar/daftar; har address ke saath nishani (landmark) aur area."; "Pichle 2-3 order + 'Dobara order'" — description: "Popup mein pichle order; aik tap se wahi order cart mein (qeemat badli ho to nishan)."; "Customer note / blacklist" — description: "Maslan 'gate number 2' ya 'pichli dafa paise nahi diye' — laal nishan." | Picked **all four**, and typed: "Agar customer add na ho to foran add ka popup windo kholy jay aor new customer add kia ja saky" | CONFIRMED: search by phone or name while typing; picking fills the address bar; several addresses (home / office), each with a landmark and an area; a popup of the previous 2–3 orders and a one-tap repeat into the cart, marking changed prices; a customer note and a blacklist with a red mark; a customer not found opens an "add customer" popup at once. Master's reading: "area" = the POS-4 delivery area. DEFAULT (Master): every delivery order linked to a customer; the last 3 orders; the repeat at today's prices as a new order; the blacklist warns and does not block (plan R-126 to R-130) |
| PKQ-45: "Takeaway par kya kya ho?" Options: "Customer search, phone khud" — description: "Optional; naya customer aik tap mein add."; "Pickup ka waqt" — description: "'20 minute baad aayega' — kitchen ko bhi dikhe."; "Token display screen" — description: "Customers ke liye TV/screen: 'Token 15 tayyar hai'."; "Phone call par customer khud khule" — description: "Caller ID — baad mein (phone line ka device chahiye)." | Picked "Customer search, phone khud", "Pickup ka waqt", "Phone call par customer khud khule". Not picked: "Token display screen" | CONFIRMED: customer optional on takeaway, searching him brings his phone, a new customer in one tap; a pickup time that the kitchen also sees; caller ID wanted, later, with a device on the phone line (which device: PKQ-55). Token display screen: not planned (plan R-131 to R-134) |
| PKQ-46: "Dine-in par kya kya ho (sab optional)?" Options: "Table + waiter chunna" — description: "Dono optional."; "Tables ka naqsha (floor plan)" — description: "Khali/bhari tables rang se; tap kar ke order."; "Mehmanon ki tadaad (guests)" — description: "Report mein per head bikri."; "Table badalna / jorna" — description: "Order aik table se doosri par, ya do tables aik bill." | Picked only "Table + waiter chunna" | CONFIRMED: table and waiter on dine-in, both optional. Floor plan, guest count, moving / joining tables: not picked, not planned (the moves, merges and guest count of POS-14 stay unplanned). DEFAULT (Master): a dine-in order without a table gets the daily token (changes POS-17 / plan R-35); the waiter is a name list until the Waiter app (PKQ-53) (plan R-134 to R-136) |
| PKQ-47: "Customer ke baare mein aur kya?" Options: "Loyalty points" — description: "Har khareed par points, baad mein discount."; "Allergy / pasand ka note" — description: "Kitchen ticket par bhi aaye."; "Customer ki poori history" — description: "Kitna khareeda, kab, kya pasand."; "Abhi zaroorat nahi" | He typed: "Yeh sab dalna ha magr bad ma" | CONFIRMED: loyalty points, an allergy / preference note (on the kitchen ticket too) and the full customer history are all wanted, later. DEFAULT (Master): after the trial, slice CRM-1 (plan R-140) |

**Form 2**

| Question | Answer | Effect |
|---|---|---|
| PKQ-48: "Menu ke kaun se views chahiyen? (cashier khud badal sake)" Options: "Category tabs + tasveer wala grid" — description: "Items ki tasveer ke saath bare button."; "Sirf naam wala grid" — description: "Tasveer nahi, zyada items aik screen par."; "List view" — description: "Line mein naam, size aur qeemat."; "Favourites / zyada bikne wale" — description: "Top items ka alag page." | Picked **all four** | CONFIRMED: four menu views that the cashier switches himself. DEFAULT (Master): category tabs and "All" in every view; remembered per user on that device; pictures: PKQ-54; favourites: PKQ-56 (plan R-137) |
| PKQ-49: "Tez entry ke liye kya chahiye?" Options: "Short code se item" — description: "Maslan 'CTP' likho → Chicken Tikka Pizza (Petpooja jaisa)."; "Search box" — description: "Naam ka hissa likh kar item."; "Keyboard shortcuts" — description: "Mouse ke baghair poora order aur payment."; "Button par stock count" — description: "Kitne bache hain; 0 par laal aur band (stock module ke baad)." | Picked **all four** | CONFIRMED: short codes, a search box, the whole order and payment by keyboard; after the stock module, the count on each button, red and blocked at 0. DEFAULT (Master): the short code is the POS-1 item code; the stock count is the later slice POS-8 (plan R-138, R-141) |
| PKQ-50: "Cart / order mein aur kya?" Options: "Order hold / park" — description: "Aadha order rok kar naya shuru; baad mein wapas."; "Tayyar notes (quick notes)" — description: "'Kam mirch', 'No onion' aik tap se; kitchen screen par jaye."; "Baad mein kitchen ko (timed)" — description: "Order abhi likho, kitchen ko mukarrar waqt par jaye."; "Item ka rang (colour)" — description: "Har category/item ka apna rang button par." | Picked **all four** | CONFIRMED: park and resume orders; quick notes in one tap that reach the kitchen screen; an order sent to the kitchen at a set time; a colour per category and item. DEFAULT (Master): the details in plan R-139 |
| PKQ-51: "Design / themes mein kya chahiye?" Options: "Light + Dark theme"; "Rangon wali kai themes" — description: "Maslan neela, sabz, maroon — Owner chune."; "Button ka size chunna" — description: "Chhota/darmiyana/bara (touch ke liye)."; "Poori screen Urdu (RTL)" — description: "Menu/buttons Urdu mein, daayen se baayen." | Picked **all four** | CONFIRMED: light and dark; several colour themes chosen by the Owner; button size small / medium / large for touch; the whole screen in Urdu, right to left. DEFAULT (Master): the Owner's choice is the branch default, a per-user override is PKQ-52; size per device; contrast rules (plan R-121 to R-125) |

- New open questions from these answers (plan B.10, [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md)): PKQ-52 (theme and language: Owner for all, or each user too), PKQ-53 (waiter: name list or login), PKQ-54 (item pictures now or later), PKQ-55 (phone line and caller-ID device), PKQ-56 (favourites by hand or from sales), PKQ-57 (new design and POS screen before or after the trial). The owner must also choose a visual direction from mockups before the new design is built.
- The POS-3 question O-24 (how long a customer's name and phone are kept, and erasing them) now covers every customer, because delivery and takeaway customers are kept too.
- Update 2026-12-13: PKQ-52 and PKQ-57 were answered and the visual direction approved (next section); PKQ-53 to PKQ-56 stay open.

## Owner answers 2026-12-13 (visual direction, order of work, POS-5)

**Visual direction.** The Master showed the owner screenshots of the prototype of the new POS screen ([docs/design/](../design/pos-v2-prototype.html), with six screenshots at 1366 × 768): light, dark and maroon themes; a delivery customer with the previous-orders popup; the quick-add customer popup; the list view; Urdu right to left; the short code "CTP". He replied at 15:31: "han ntheik ha kafi acha ha ag agla kam shoro kro". CONFIRMED: he approves the visual direction shown. DEFAULT (Master): every individual detail of the prototype stays DEFAULT; the designer's open details are the new questions PKQ-58 to PKQ-65 (below). Plan D.1 row 9 is given.

Then (about 15:40) he answered one question form. Exact words: the question, every option shown with its description, and the option or options he picked. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master). Question IDs are the plan's (B.10).

| Question | Answer | Effect |
|---|---|---|
| PKQ-57: "Naya design (themes) aur nayi POS screen store trial se pehle banayen ya baad mein?" Options: "Trial se pehle (Recommended)" — description: "Cashier aik dafa hi seekhen; baqi ERP ki nayi shakal aur poori Urdu trial ke baad."; "Trial ke baad" — description: "Pehle purani shakal mein trial." | Picked **"Trial ke baad"** | CONFIRMED: the new design and the new POS screen come after the store trial; the trial runs in the present look. DEFAULT (Master): before the trial plan slices POS-4, POS-5, RCP-1, PRD-0, POS-6, PUR-1, PUR-2 and the installation; after the trial UX-1, POS-7, then UX-2, POS-8, CID-1, CRM-1 (plan R-08a, Part C "Order of work"). ADR-0024 stays Proposed. During the trial the present rules of POS-17 and plan R-35 (a dine-in order has a table) hold |
| PKQ-52: "Theme ka rang aur zabaan: Owner sab ke liye aik chune, ya har user apne liye bhi badal sake?" Options: "Owner default, user apna badle (Recommended)" — description: "Har user apne liye light/dark, rang, Urdu/English; button size har device ka alag."; "Sirf Owner sab ke liye" | Picked "Owner default, user apna badle (Recommended)" | CONFIRMED: the Owner sets the default; each user may change light / dark, the colour and Urdu / English for himself; the button size is per device. DEFAULT (Master): the default per branch; the user's choice follows his login to every counter (plan R-122 to R-124) |
| PKQ-10: "Discount / cancel: Manager khud counter par ho to bina kisi doosre ki manzoori ke kar sake?" Options: "Haan, wajah ke saath (Recommended)" — description: "Record ke saath. Cashier hamesha manzoori le. Koi apni request khud approve na kare."; "Manager ko bhi Owner ki manzoori" | Picked "Haan, wajah ke saath (Recommended)" | CONFIRMED: a Manager at the counter gives a discount or a cancellation himself, without anyone else's approval, with a reason, on record; a cashier always asks for approval; nobody approves his own request (POS-31, POS-33). DEFAULT (Master): the Owner the same; a direct action, not a request; every kind of discount and cancellation; in the day report (plan R-73, POS-5) |
| PKQ-11: "Din band par kaun si reports chahiyen?" (several picks allowed) Options: "Bikri: POS, cashier, order type" — description: "Takeaway/dine-in/delivery, har POS aur cashier ki bikri."; "Payment ke tareeqe + cash" — description: "Cash, card, JazzCash, udhaar; har shift ka cash aur farq."; "Discount, cancel, delivery charge badle" — description: "Kis ne, kab, kyun."; "Items ki bikri + riders/udhaar baqaya" — description: "Kaun sa item kitna bika; rider aur udhaar ka baqaya." | Picked **all four** | CONFIRMED: at day close, sales per POS, per cashier and per order type; payment methods and each shift's cash and difference; discounts, cancellations and delivery-charge changes with who, when and why; item sales and rider and credit outstanding (POS-61, POS-36 for discounts and cancellations). DEFAULT (Master): also credit by customer; the layout; sales by department and date-range reports later (plan R-76, POS-5). Kitchen preparation times, complimentary orders and phone delivery of POS-61 stay PROPOSED |

- New open questions (plan B.10, [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md)), from the designer's list of open product decisions, for UX-1 / POS-7 after the trial: PKQ-58 (quick notes free, paid extras only as add-ons), PKQ-59 (English-mode wording), PKQ-60 (short code with a size letter, "CTP L"), PKQ-61 ("Dobara order" at today's prices only), PKQ-62 (blacklisted customer: warning, cash / advance only), PKQ-63 (parked orders per counter, Manager sees all, end at day close), PKQ-64 (payment of a timed order), PKQ-65 (size L on a 1366 × 768 screen).
- The prototype's sample tax line is not a decision: no tax now (PKQ-07, plan R-45).

## Owner answers 2026-12-13 (question form, Purchaser app)

Three PUR-1 details the detailed design ([pur-1-contract.md](../engineering/pur-1-contract.md)) had left as DEFAULT (its open points O-1, O-2, O-3, numbered PKQ-77, PKQ-78, PKQ-79). Exact words: the question, every option shown with its description, and the option he picked. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master) or a Master decision. Plan B.10 ("Answered 2026-12-13").

| Question | Answer | Effect |
|---|---|---|
| PKQ-77 (PUR-1 O-1): "Store Keeper maal receive karte waqt purchaser ke bill ki photo dekh sake?" Options: "Haan, sirf us PO ki (Recommended)" — description: "Maal ginte waqt bill se milana aasaan."; "Nahi, sirf Manager/Owner" | "Haan, sirf us PO ki (Recommended)" | CONFIRMED: while receiving, the Store Keeper sees the purchaser's bill photos of that PO. Master decision: only the current version of a submitted purchase on an open PO of his branch, not after it is received or cancelled; never a kitchen or department-screen login |
| PKQ-78 (PUR-1 O-2): "Purchaser ki phone screens kis zabaan mein hon?" Options: "English, item ke Urdu naam ke saath (Recommended)" — description: "Poori Urdu screen naye design (UX-1) ke saath."; "Roman Urdu" — description: "Maslan 'Meri khareedari', 'Bill ki photo'." | "English, item ke Urdu naam ke saath (Recommended)" | CONFIRMED: English screens with each item's Urdu name; the full Urdu screen comes with the new design (UX-1). Master decision: an optional Urdu name on each stock item, edited on the item screen. DEFAULT (Master): an import column later |
| PKQ-79 (PUR-1 O-3): "Purchaser pichle din ki khareedari aaj darj kar sake (agar kal entry bhool gaya)?" Options: "Haan, sirf 1-2 din purani (Recommended)" — description: "Asal date likhe; record mein dono dates."; "Nahi, sirf aaj ki" | "Haan, sirf 1-2 din purani (Recommended)" | CONFIRMED: a purchase may be entered up to 1 – 2 days late with its real date; the record keeps both dates. Master decisions: today − 2 to today (Asia/Karachi), checked when he submits, never before the PO date; a "Back-dated" mark for Owner / Manager; a draft that has become older is discarded and entered again |

## Owner answers 2026-12-13, POS-5 open points (question form)

POS-5 (discounts, cancellations, refunds, approvals, rider write-off, day report): PKQ-10 and PKQ-11 are in "Owner answers 2026-12-13 (visual direction, order of work, POS-5)" above; this is the owner's question form of 2026-12-13 on the POS-5 contract's open points — PKQ-66 (O-2), PKQ-67 (O-3), PKQ-68 (O-6), PKQ-69 (O-6 follow-up), PKQ-70 (O-16). Exact words: the question, every option shown with its description, and the option he picked or the words he typed. Only these texts are CONFIRMED; the rest is marked DEFAULT (Master). Question IDs are the plan's (B.10).

| Question | Answer | Effect |
|---|---|---|
| PKQ-66: "Card ya JazzCash se diye gaye paise refund par cash mein wapas diye ja sakte hain?" Options: "Nahi, usi tareeqe se wapas (Recommended)" — description: "Card ka refund card/JazzCash par; drawer se cash nahi nikalta, chori ka rasta band."; "Haan, Manager ijazat se cash" — description: "Manager/Owner manzoor kare to cash drawer se wapas." | "Haan, Manager ijazat se cash" (not the recommendation) — option description: "Manager/Owner manzoor kare to cash drawer se wapas." | CONFIRMED: money paid by card or JazzCash may be given back in cash from the drawer when a Manager / Owner allows it. DEFAULT (Master): only with an approver holding `pos.refund.approve`, never self-approved, reason required — a Cashier asks, an approver acts directly with a reason; the cash comes from the refunding cashier's own open shift, never above the drawer; the original method and the paid-out method are both recorded; the day report shows "Card/JazzCash refunded as cash" separately; a credit (udhaar) part is never paid out in cash (POS-32) |
| PKQ-67: "Kitne purane bill ka refund ho sakta hai?" Options: "Koi had nahi, har refund manzoori aur record ke saath (Recommended)"; "Sirf aaj ke bill" — description: "Din band hone ke baad refund nahi."; "Sirf 7 din tak" — description: "Hafte se purane bill ka refund nahi." | "Sirf 7 din tak" (not the recommendation) — option description: "Hafte se purane bill ka refund nahi." | CONFIRMED: a bill older than a week is not refunded. DEFAULT (Master): counted in business days, inclusive — a bill of business date D is refunded only while the refund's business day (the OPEN day, Karachi date) is ≤ D + 7 (bill of 1 Nov: last refund day 8 Nov); API error `REFUND_TOO_OLD` and a database refusal; for everyone, the Owner included; no override (POS-32) |
| PKQ-68: "Kitchen ne Ready dabane se pehle order cancel ho jaye (khana shayad ban raha tha), to kya use zaya (wastage) likha jaye?" Options: "Nahi, sirf Ready ke baad wala zaya (Recommended)"; "Haan, kitchen ko bheja hua har cancel zaya" | He typed: "ni zaya ni wo dosry kisi ko serve o sakta ha" | CONFIRMED: food cancelled before the kitchen pressed Ready is not wastage; it can be served to another customer (POS-31) |
| PKQ-69: "Aap ne kaha Ready se pehle cancel hua khana zaya nahi, kisi aur ko serve ho sakta hai. Agar kitchen Ready daba chuka ho (khana tayyar pada hai) aur phir order cancel ho, to?" Options: "Kisi aur ko serve ho sake, zaya na likho (Recommended)" — description: "Department screen par 'Cancel — dobara istemal' dikhe; agle order mein lag jaye, zaya nahi."; "Ready ke baad wala zaya"; "Kitchen/Manager har dafa chune" | He typed: "yar agar tyr ni howa to koi masla ni agr tayar ho gya to kisi aor customer ko dia ja sakta ha" | CONFIRMED: food cancelled after it was made (Ready) is not wastage either; it can be given to another customer. DEFAULT (Master): no cancellation is wastage by itself; a cancel after Ready (and after hand-over when the food came back) creates a spare record (department, item, size, quantity; no stock reversal); the department screen shows "Spare: 2 × Chicken Biryani (cancelled #45)"; "Use spare" marks a new line of the same item Ready and links it (POS-6 deducts nothing for it); unused spares are marked Wasted by a Manager with a reason; spares left at day close are listed, do not block it and are closed as wasted; the report shows them as "Unused spare (counted as wastage)"; a rider-out whole cancel follows the same rule unless the food stayed with the rider. Replaces the earlier rule "food cancelled after Ready is wastage" (R-74) and the R-88 reversal (POS-31) |
| PKQ-70: "Rider jo paise ya khula wapas na laye aur Manager write-off kare, us ka kya ho?" Options: "Sirf record ho, report mein nazar aaye (Recommended)" — description: "Rider ke naam record aur din ki report mein; tankhwah se katoti baad mein HR mein."; "Rider ke khate mein qarz ban jaye" — description: "Rider par baqaya chalta rahe jab tak woh ada na kare." | He typed: "a aorb dono" | CONFIRMED: both — the write-off is recorded and shown in the report, and it becomes the rider's debt until he pays it. DEFAULT (Master): debt = his write-offs − his debt payments; he pays at any POS in cash into the receiving cashier's shift (a numbered debt payment, not a bare cash in), idempotent, receipt printed, never more than he owes; the Riders page shows "Owes from write-off Rs …"; switching off a rider who owes warns but is allowed; salary deduction is HR's, later (note only); written-off orders stay sold-but-unpaid in the order's day; a debt payment is cash of the day it is received (POS-43, POS-45) |
