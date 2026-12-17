# Mahir parity slice 1.1 — Counter layout (frontend only)

Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.1); approved Counter design artifact (PKQ-87, https://claude.ai/artifact/EETs8edFVSShANteTYwFgJ, latest version 1797513234-9472, copied to `docs/design/pos-counter-v2-design.dc.html` in this slice); PKQ-92 (Mahir layout, our colours, light / dark); owner "code duplectae na krna"; owner "abhi coding ni krna" lifted by "kam shoror kro" (2026-12-17 19:19).
Module: POS frontend. Builds on POS Counter v2 Part 1 (cd3bae7, contract pos-counter-v2-part1-contract.md).
Reviewer: QA and Security separately (the cart and pay buttons sit on a money screen; treated as money-related).

## Scope (allowed files)
frontend/src/features/pos/order/* (PosPage, SellPanel, CartPanel and their helpers), frontend/src/app/shell theme default only if needed, frontend design tokens / CSS for the POS light palette, their tests; docs/design/pos-counter-v2-design.dc.html (refresh copy).

## Must (only what the present backend already supports)
1. Light theme palette of the design (`--app #f4f6f9`, ink `#212529`, accent `#2f6fed`, discount colours) for the POS; dark stays readable. The user's own theme choice keeps working (PKQ-52).
2. Sell area toolbar: "ALL" label, a **Categories** on / off switch (hides / shows the categories column; item grid widens), search box. Categories column 190px with larger buttons. Remember the switch per device (localStorage), no server setting.
3. Item buttons larger (design sizes); show the item's Urdu name under the English one **only if** the POS menu item already has one in the API; otherwise English only. No images in 1.1 (no image field yet; images come with the Menu phase).
4. Cart top: compact row = customer search (name or phone, existing customer lookup if present, else the existing name / phone fields) + order type as a coloured select (the 3 existing types). Dine-in: table select in the top row. Delivery: address + area select + read-only delivery charge (existing charge logic).
5. Cart lines one row, design sizes (label, − qty +, amount). Empty text: "Abhi koi item nahi: item search kar ke add karein".
6. Totals: discount row (shows the discount already on the order, if any) and a **GRAND TOTAL** bar.
7. Buttons in two rows as in the design, but only those that work today: row 1 Discount (opens the existing POS-5 discount flow with its approvals unchanged) and Clear (existing clear cart); row 2 Send without payment / Send to kitchen (existing) and **Pay & Send** (existing). Remarks, Hold order, Pay in Bank, waiter, reference, first / last order stats and "+ Naya customer" are **not** shown until their slices (1.3–1.9, 1.2).
8. Reuse existing components, hooks, API clients and helpers; no copied logic. If two places need the same thing, extract once.

## Must not
No API, DB, migration, permission, money-rule or dependency change. No change to the discount, payment, send or shift rules or their handlers. No new order type.

## Done when
Frontend typecheck, lint, all unit tests and build pass on Node 24 (baseline: main b0098f2); existing POS tests updated only where the layout moved; new tests for the Categories switch, the Urdu name (shown / not shown) and the hidden-button list; screenshots 1366×768 and 1440×900 light and dark checked by the Master; QA PASS and Security PASS on the exact commit.
