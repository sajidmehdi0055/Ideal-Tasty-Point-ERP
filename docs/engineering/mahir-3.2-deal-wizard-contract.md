# Mahir slice 3.2 — Deal wizard and choice extra amount: contract

Status: **Approved for build** — owner OK of the Phase 3 design 2026-12-18 (PKQ-109, "Theek hai, aage barho": deal choice option may carry an extra amount, default 0). Design: "Menu setup design (Phase 3)" artboard "3.2 Deal wizard" (https://claude.ai/artifact/8rrYQWkmxmL3CUhu3FSx8G).
Screen list: [docs/requirements/mahir-parity/3-menu.md](../requirements/mahir-parity/3-menu.md) rows "Deal wizard", "Deal choice with extra charge".
Branch: `feat/mahir-3-menu`. Module: POS menu setup + POS cart pricing (one rule). **Money change** (the price of an order line): two separate reviewers (QA, Security), AGENTS.md gate 4.

## 1. What is built

D-1 **Deal wizard** for a NEW deal (menu setup, `menu.manage`): 4 steps — 1 Details (name, Urdu, category, code) → 2 Parts (the existing PartsEditor: fixed / choice, quantity, options; plus the extra amount per choice option, D-3) → 3 Price (deal price; "parts' normal price" = Σ over parts of part quantity × the cheapest active option's size price (fixed: its one option); "customer saves" = normal − deal price and %, shown only when > 0) → 4 Check and save (summary; one POST to the existing create-deal API). Back / Next keep entered data; leaving with unsaved data asks first. Editing an existing deal keeps today's form (with the extra amount column added, D-3). No new tables for the wizard; no duplicate deal-saving code (it calls the same API and reuses PartsEditor / validateParts / partsToInput).
D-2 The normal price / saving are shown only in setup (never on the bill).
D-3 **Choice extra amount**: `menu_deal_part_option.extra_price numeric(14,2) NOT NULL DEFAULT 0 CHECK (extra_price >= 0 AND extra_price <= 999999)`. Only on CHOICE parts (FIXED: always 0, CHECK through the part kind is enforced in the service and by a deferred structure check). Changing it is a price change: recorded in `menu_price_history` (new target column `menu_deal_part_option_id`, source SCREEN / IMPORT as today) and in `menu_audit`, raises the menu version; needs `menu.price` like other prices (plus `menu.manage` for the deal).
D-4 **Price of an order**: a DEAL_PART line's `unit_price` = the chosen option's `extra_price` at the moment of sending (today it must be 0). `line_total = (unit_price + addons_unit_total) × quantity` as today, so the deal's total = deal price × qty + Σ part line totals — the existing summing in `backend/src/pos/domain/cart.ts` stays; only the part's unit_price changes from 0 to the extra. The order keeps the extra of its moment (menu changes later do not change it). Expected-total / MENU_CHANGED checks include it.
D-5 **Counter** (deal choice window): an option with an extra shows "+Rs 100"; the cart line and totals include it. Receipt, kitchen slip / KDS: the part line shows "+Rs 100" on bill / receipt only (kitchen shows no prices, as today).
D-6 **Every reader of DEAL_PART unit_price** must be checked and, where it assumed 0, made correct: bill / receipt, discount base, refund / cancel amounts and spares, approvals snapshot, day-close and sales reports, order history / detail, drafts (1.6 snapshot and resume re-pricing), "Dobara order" (repeat at today's prices), stock-from-sales (no price use expected). The build report lists each reader and what changed (or why nothing).

## 2. Not touched

Deal price itself, add-on pricing, tax rules, payment, credit, rider money, day-close logic (only that it sums line totals correctly), recipes / stock. No change to old orders (their DEAL_PART lines keep unit_price 0). Kitchen never sees prices.

## 3. Migration

`202612300010_deal_option_extra.sql` (number above main's highest at merge time): add `menu_deal_part_option.extra_price` (default 0, so no existing row changes in meaning); widen `menu_price_history` with `menu_deal_part_option_id` (+ same-branch FK, one-target CHECK widened to 3 targets, price-history backstop trigger for option extra changes, only when extra_price changes or a new option has extra > 0); relax `pos_order_line_by_kind` for DEAL_PART from `unit_price = 0` to `unit_price >= 0` (the line total CHECK stays). Runtime grants. Down refuses once any option has extra_price > 0, any option price-history row exists, or any DEAL_PART line has unit_price > 0; otherwise restores every check exactly.

## 4. Tests

Backend: option extra on create / edit (choice only; fixed refused), price history + audit + version, permission `menu.price`; cart pricing with extras (qty > 1, several choices in one part, MENU_CHANGED when the extra changes), receipt / bill totals, discount and refund / cancel amounts on a deal with an extra, approvals, day-close sums, drafts resume, repeat order; Down refusal. Frontend: wizard 4 steps (validation per step, back / next keeps data, saving calls create once, normal price / saving maths, leave-guard), extra column in PartsEditor (choice only), Counter deal window shows "+Rs" and totals, receipt shows the extra. Old: full suites both sides, typecheck, lint, build, migration up → down → up.

## 5. DEFAULTS (Master)

Extra amount is per unit of the chosen option (a part "2 × Drink" with 1.5 L at +100 = +200 per deal); 0 shows nothing; extra ≤ 999,999; the "normal price" uses the cheapest option (stated on screen).
