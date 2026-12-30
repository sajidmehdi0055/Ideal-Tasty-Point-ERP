# UI Counter 3: delivery details take less of the cart (frontend only)

Authority: owner, chat "UI Counter", 2026-12-30 14:14 "delivery ki tafseel cart mein kam jagah le"; design board "Delivery: tafseel kam jagah mein" in https://claude.ai/artifact/4BEukU63g8r364fkWX4Z8V (copy: `docs/design/ui-counter-1/delivery-compact.dc.html`); owner 14:20 "Delivery wali cart ka design OK hai. Code banao" (PKQ-333). Follows UI Counter 1.
Module: POS frontend, look and order only. Reviewer: QA and Security separately (the cart is a money screen). The Master merges.

## Scope (allowed files)
`frontend/src/features/pos/order/CartPanel.tsx`, `CustomerHistory.tsx` (the stats row's one-line form), `frontend/src/styles/index.css` (`.pos-inline-field`), their tests, the design copy, this file, one row in OWNER-QUESTIONS.md.

## Built
1. Delivery and Market Delivery: the details are two rows: "+" (Naya address) and Address; then Area, Charge and Rider side by side. Each field's short name (ADDRESS, AREA, CHARGE, RIDER, FIND) sits inside its box; the field's full label stays its accessible name. Errors show under the box.
2. The chosen area shows its name only (its charge is in the box beside it); the open list still shows name, charge and Urdu name.
3. The rider plan's empty choice reads "Tay nahi" in the cart (the box is named RIDER).
4. The customer's stats (FIRST ORDER, LAST ORDER, NO OF ORDERS, level, group) are one line in the cart.

## Must not
No change to the delivery charge, its "Change delivery charge" line, totals, validation, required fields, permissions, handlers, API or dependencies. No field removed.

## Done when
Frontend typecheck, lint, tests and build pass on Node 24; screenshots at 1366 x 768 (empty, with errors, filled) and 1920 x 1080 compared with the design; QA PASS and Security PASS on the exact commit. Backend untouched.
