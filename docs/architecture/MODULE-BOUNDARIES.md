# Module Boundaries Framework

Status: Framework, with the first approved records below (2026-12-10: POS, Purchaser, and the parts of Inventory they use). Before that date no boundaries or interfaces were approved here. Update 2026-12-08: Inventory is the only module built so far; what was built is recorded in ADR-0002, ADR-0006 to ADR-0011 and the S-01 to S-07 implementation notes, and its boundary proposal (inventory-module-boundary.md) is still a DRAFT. Under the enforcement rule below, a boundary must be approved before work on a second module starts.

Apart from the records under "Approved boundary records", Inventory, Purchasing, Production, Accounts, HR, and other names from discussion are candidate labels only. This document assigns none of their other entities, responsibilities, data, services, or business rules. Fill actual boundaries only from approved architecture and traceable decisions.

## Boundary record template

- Module name and status:
- Approved architecture/decision references:
- Requirement IDs and purpose:
- Owned responsibilities and business rules:
- Owned data and authority for changes:
- Explicit exclusions:
- Public interfaces/events/APIs and versioned contract references:
- Permitted dependencies and consumers:
- Validation, permissions, transaction/error semantics:
- Historical record and audit obligations:
- Contract, integration, and regression tests:
- Independent reviewer and approval evidence:
- Open decisions:

## Contract record template

- Contract owner and consumers:
- Approved purpose and requirement references:
- Inputs/outputs, error behavior, and compatibility:
- Authorization and validation responsibilities:
- Retry/duplicate handling and consistency requirements where relevant:
- Test evidence and change approval:

## Approved boundary records

Approval evidence for all three records: the owner approved the plan [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md) on 2026-12-10 ("Paln k mtabiq Kam shoro kr do agr Kuch pochna Howa to poch lena") and answered PKQ-01 the same day with changes (sales reduce stock; the purchaser sees stock and prices; a purchase is complete at the Store Keeper's receipt). The Master's reading: he changed those two points and did not object to separate POS / Purchaser data or to Inventory owning stock. Exact words: plan B.8 and B.10; [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) update 2026-12-10. Details of tables and routes are in the plan, Part C; they may change in each slice's design, the boundaries may not.

### POS (module)

- Module name and status: POS — counter, department screens (kitchen tickets). Approved 2026-12-10. Not built.
- Approved architecture/decision references: ADR-0020 D-01, D-04; ADR-0021; ADR-0022; [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md); plan C.0.1.
- Requirement IDs and purpose: plan R-10 to R-89, R-107 to R-111; requirements pos-waiter-kitchen-module.md. Take orders, send them to departments, bill and take payment, shifts and cash, riders, approvals, day close.
- Owned responsibilities and business rules: menu, prices, deals; departments and each department's link to one Inventory location (R-83); POS counters, tables; orders, order lines, department tickets, Ready; bills, payments, payment methods; shifts and cashier cash accounts; credit customers, their credit limits and credit accounts (plan R-47: CONFIRMED on 2026-12-11 that credit goes only to allowed customers within their limit, above it only with Owner / Manager approval (PKQ-08, PKQ-32), that Owner and Manager set credit and limits (PKQ-33), and that collection is taken at the POS and old balances are entered once before the trial (PKQ-34); that POS owns these accounts is DEFAULT, Master, until a Recovery / Finance module exists, which then takes them over through a contract); riders and rider outstanding; POS approvals; business day; POS reports.
- Owned data and authority for changes: `pos_*`, `menu_*` (except recipes), `kds_*` tables (`backend/src/pos/`); changed only through POS routes and permissions (`menu.*`, `pos.*`, `kds.*`, `customer.credit.manage`).
- Explicit exclusions: never writes an Inventory table; never reads a stock balance; does not own recipes, stock, locations, costing; no rider ledger (Delivery); no customer balances other than the credit accounts above (collection belongs to the Recovery app, Q-043; until it exists it is taken at the POS, PKQ-34).
- Public interfaces/events/APIs: `/api/pos/*`, `/api/kds/*`; live types `MENU`, `KDS_TICKET`, `POS_ORDER`, `POS_SHIFT`, `POS_RIDER`; notification events `pos.*`. Offers to Inventory a **menu read contract** (menu item sizes and add-ons: ids, names, active) for the recipe screen (RCP-1).
- Permitted dependencies and consumers: Identity, Platform (outbox, live data, notifications). From POS-6 only: Inventory's location read contract and Inventory's stock-from-sales write contract.
- Validation, permissions, transaction/error semantics: server takes prices from the menu, never from a request; `Idempotency-Key` on every create a retry could repeat; `STATION` role limited to `kds.*` (ADR-0023).
- Historical record and audit obligations: orders, bills, payments, cash entries never deleted; corrections are linked records; audit tables per area.
- Contract, integration, and regression tests: per slice (plan Part C acceptance).
- Independent reviewer and approval evidence: owner approval above; per-slice QA and Security / Review.
- Open decisions: PKQ-02 (plan B.10); POS screen v2 PKQ-53 to PKQ-56 and PKQ-58 to PKQ-65 (after the trial). PKQ-09 and PKQ-39 to PKQ-43 answered 2026-12-12 (POS-4: change to riders, delivery charge by area, riders list, return time per area, delivery charge change, change counted back on the rider receipt, day close with riders out). PKQ-10 and PKQ-11 answered 2026-12-13 (plan R-73 Manager's direct discount / cancellation, R-76 day-close reports). PKQ-22 to PKQ-24 answered 2026-12-10 (plan R-107 to R-109); PKQ-05 to PKQ-08 and PKQ-32 to PKQ-38 answered 2026-12-11 (plan R-43 Pay & Send, R-51 shift, R-45 tax, R-47 credit; PKQ-38: a credit customer's overpayment is kept as an advance in the POS credit account).

### Purchaser (module)

- Module name and status: Purchaser — phone screens of the purchaser, purchaser cash account. Approved 2026-12-10. Not built.
- Approved architecture/decision references: ADR-0020 D-05 and its update 2026-12-10; ADR-0010; ADR-0009; plan C.0.1.
- Requirement IDs and purpose: plan R-90 to R-106. Buy against assigned POs, record what was bought, keep the advance account.
- Owned responsibilities and business rules: purchaser purchases and bill photos; purchaser cash account and settlements; match reviews.
- Owned data and authority for changes: `purchaser_*` tables (`backend/src/purchaser/`); `purchaser.*` permissions.
- Explicit exclusions: never writes an Inventory table; a purchaser entry never changes stock and never creates a purchase record — the purchase is complete only at the Store Keeper's goods receipt (owner 2026-12-10). Reads no stock except read contract 4 below.
- Public interfaces/events/APIs: `/api/purchaser/*`; live types `PURCHASER_PURCHASE` (written by Purchaser; no prices, no amounts, no stock) and `PURCHASER_PO` (consumed; written by Inventory, below); notification events `purchaser.*`.
- Permitted dependencies and consumers: Identity, Platform, and four Inventory **read** contracts: (1) open POs assigned to a user, with lines and received quantities; (2) the last two receipt rates of an item + pack (only for `purchaser.price.view`); (3) active supplier names; (4) the current store stock of the items on the POs assigned to that user (only for `purchaser.stock.view`; store balances and their total, no movements, no values; which figure: DEFAULT, R-91). **Added 2026-12-13 (PUR-1, Master decision M-1 on the review of the PUR-1 contract, MINOR-7; [pur-1-contract.md](../engineering/pur-1-contract.md) 5):** (1c) the lines of any PO of the branch without the assignee filter (header with status and assignee name; for `purchaser.purchase.view_all` and `receipt.create` holders only, the Purchaser service checks the code first); (5) a goods receipt of the branch for linking and matching (PO id or none, date, supplier, location, lines). Contracts (1) and (1c) return the item's Urdu name (`item_name_ur`, owner 2026-12-13, PKQ-78 / PUR-1 O-2). Purchaser code also uses the shared transaction helper of `inventory/persistence/transaction.ts`, as POS does, and the text rules in Platform.
- **Implements an Inventory-defined port (added 2026-12-13, M-1):** the **receipt link port** `PoReceiptLinkPort` (`inventory/application/po-receipt-link-port.ts`). Inventory's goods receipt calls it **inside its own transaction** with the ticked purchaser purchase ids, so the receipt and the purchases' RECEIVED status commit together or not at all (no non-atomic fallback). The Purchaser implementation writes only Purchaser tables; Inventory never imports Purchaser code (the implementation is passed in by `server.ts`). The same port has a second method, `hasSubmittedPurchases` (added 2026-12-13, PUR-1 re-check N-7; **confirmed by the Master 2026-12-13**, pur-1-contract.md 16.2 M-13): Inventory's PO edit asks it, in its transaction, whether a SUBMITTED or RECEIVED purchaser purchase exists before changing the order date (`409 PO_DATE_LOCKED`); a Purchaser-owned trigger on `purchase_order` is the backstop. These are the only calls from Inventory into Purchaser.
- Validation, permissions, transaction/error semantics: a PO not assigned to the caller answers `404`; `Idempotency-Key` on purchases; photos checked by type and size.
- Historical record and audit obligations: purchases, photos, cash entries never deleted; corrections are linked records.
- Contract, integration, and regression tests: a contract test over every purchaser route for stock and price fields (plan PUR-1 acceptance 2).
- Independent reviewer and approval evidence: owner approval above; per-slice QA and Security / Review.
- Open decisions: PKQ-15, PKQ-16. PKQ-12 to PKQ-14 answered 2026-12-11 (plan R-101 to R-103); PKQ-77 to PKQ-79 (PUR-1 O-1 to O-3) answered 2026-12-13 (the Store Keeper sees the bill photos of the PO he receives; English screens with the item's Urdu name; purchases up to 2 days back; plan B.10).

### Inventory — the parts POS and Purchaser use (partial record)

- Module name and status: Inventory (built). Only the points below are approved here; the rest of [inventory-module-boundary.md](inventory-module-boundary.md) is still DRAFT (Q-025).
- Owned responsibilities: **Inventory owns stock**: locations (including the department locations, R-83), the stock ledger, goods receipts, purchase orders (gains the assigned purchaser and the assign action), purchase records, transfers, counts, adjustments; the item's optional Urdu name (`item_master.name_ur`, added 2026-12-13 for PKQ-78 / PUR-1 O-2). **Menu recipes** (RCP-1): DEFAULT, the Master's architecture choice, because a recipe is a list of stock items; the Production module will own Upper Kitchen batch recipes later. **Upper Kitchen batch entry** (plan PRD-0; CONFIRMED in principle by the PKQ-25 option text; DEFAULT: owned by Inventory as a stock operation until the Production module takes batches over; permissions `production.batch.*` (Inventory-owned until the Production module)): WIP stock up at the Upper Kitchen location, no raw-material deduction (DEFAULT).
- Stock changes only through Inventory's own operations. From POS-6 also through one **stock-from-sales write contract** — owner: Inventory; consumer: POS. PKQ-22 to PKQ-25 answered 2026-12-10 in the question form (plan B.10, R-107 to R-111). Exact texts (question → picked option — its description); only these are CONFIRMED, the rest of R-107 to R-111 is DEFAULT (Master, from the recommendation):
  - PKQ-22: "Har department ki apni stock jagah hogi. Store se maal kaise pohanche?" → "Store se seedha department (Recommended)" — "Store → Pizza. Ek hi entry; tel/piyaz jaise saanjhi cheezen har department ko uske hisse ke mutabiq."
  - PKQ-23: "Kya har department ki jagah ki ginti bhi roz ho, jaise aaj Lower Kitchen ki hoti hai?" → "Haan, roz din band par (Recommended)" — "Bina system ka stock dekhe ginti; Manager/Owner farq final kare. Yehi farq wastage."
  - PKQ-24: "Jis din department ki jagahen shuru hon, us din Lower Kitchen mein jo maal para hai uska kya karen?" → "Gin kar departments ko transfer (Recommended)" — "Lower Kitchen ki ginti, phir har cheez us department ko jo use istemal karta hai. Purana record rahega."
  - PKQ-25: "Upper Kitchen jo cheezen pehle tayyar karta hai (dough, gravy, marinated chicken): recipe mein kya likha jaye?" → "Tayyar cheez (Recommended)" — "Jaise '1 dough ball'. Upper Kitchen batch banane par saada entry kare ('20 dough ball bane') aur department ko bheje."
- **Design still open (Architect, POS-6):** call inside POS's Ready transaction or through the outbox; department locations as `KITCHEN`-type locations and how demands and Kitchen-user links (ADR-0019 D-02, one location per Kitchen user today) work for several department locations (plan B.8, design point). Fixed now: idempotent per order line and Ready; a linked reversal for take-back and cancellation after Ready; never refuses for missing stock (minus list, new ADR extending ADR-0018); writes `SALE` / `SALE_REVERSAL` movements at the department's location by the recipe in force.
- Read contracts offered: to Purchaser, contracts 1 to 4 above and, added 2026-12-13 (M-1), contracts 1c and 5 (Purchaser record above); to POS (from POS-6), active locations for the department link.
- Calls into Purchaser (added 2026-12-13, M-1): only the **receipt link port**, defined by Inventory and implemented by Purchaser — `linkPurchases` inside the goods receipt transaction, and `hasSubmittedPurchases` inside the PO edit (re-check N-7; confirmed by the Master 2026-12-13) — (Purchaser record above). A Purchaser-owned trigger on `purchase_order` (`purchaser_lock_po_order_date`) refuses an order-date change once a purchase is submitted.
- Writes for Purchaser screens (added 2026-12-13, M-1): Inventory's PO transactions (create with an assignee, assign / unassign, edit, receipt, cancel, close) write the user-scoped `PURCHASER_PO` live row — a projection of PO data only, no Purchaser data — through the Platform writer, queued and written at commit.
- Events (added 2026-12-13, M-1): `po.assigned` is an **Inventory** event (the plan called it `purchaser.po_assigned`), notifying only the named purchaser.
- Consumes: POS's menu read contract (RCP-1).
- Open decisions: PKQ-26 (recipe changes after the first entry); Q-025 (the rest of the Inventory boundary).

## Enforcement

Every task names its module scope and exclusions. No opportunistic cross-module refactors or changes. Do not duplicate business rules across modules. Do not directly access or mutate another module's internals; use approved contracts. A missing or ambiguous boundary is a blocker, not permission to invent one. Escalate to the Manager and obtain an approved decision before dependent work resumes.
