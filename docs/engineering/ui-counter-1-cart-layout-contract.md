# UI Counter 1: New order screen, cart layout (frontend only)

Authority: owner, chat "UI Counter", 2026-12-29 / 30: he asked for each change on the design one at a time and approved it for building with "is screen ko code ma add kro, baqi bad ma dekhtay han" (PKQ-330). Design: https://claude.ai/artifact/4BEukU63g8r364fkWX4Z8V, boards "Naya design v1" and "Jab customer chuna ho"; copies in `docs/design/ui-counter-1/`. Builds on Mahir 1.1 to 1.11 (`mahir-1.1-counter-layout-contract.md`).
Module: POS frontend. Reviewer: QA and Security separately (the cart and its pay buttons are a money screen).

## Scope (allowed files)
`frontend/src/features/pos/order/*` (PosPage, CartPanel, SellPanel, CustomerQuickAdd, shared), `frontend/src/features/pos/pay/RegisterBar.tsx` (button size only), `frontend/src/styles/index.css` (the `.pos-3d` look and the thin header while the Counter's tabs are in it), their tests, `docs/design/ui-counter-1/`, this file, one block in OWNER-QUESTIONS.md.

## Built (look and order only)
1. Wide screens (xl): New order has two columns. Left: Register bar, notices, menu, status bar. Right: the cart, from under the header to the bottom of the window. Below xl one column as before (status bar last).
2. App header 46 px while the Counter's tabs sit in it (CSS only, no shell code change); tabs 30 px.
3. Cart line on one row: name, then size, add-ons and instruction on the same line (cut with "…", full text as tooltip), small − qty +, amount, remove.
4. Top row of the cart: customer field with "+" (Naya customer) inside it, History only while a customer is picked, Reference, Order type. The Reference box left the scrolling details.
5. Buttons smaller and raised ("3D", class `pos-3d`): header tabs, Register bar, categories, item tiles, cart buttons, quantity buttons, status bar buttons. Labels on one line.
6. Totals bars thinner.

## Must not
No API, DB, migration, permission, dependency or money-rule change. No change to prices, discount, tax, bill, payment, send, shift or approval rules or their handlers; no button added, removed or merged. Every `data-testid`, label and keyboard shortcut stays.

## Master's defaults (owner may change; PKQ-331)
- While a customer is picked, the field shows the clear button in place of "+" (clear first, then "+").
- History is a word button; with it the picked name can be cut ("Khalid Meh…") on a 1366 px screen; the full name and phone are the tooltip.

## Done when
Frontend typecheck, lint, POS and shell tests, build pass on Node 24; screenshots 1366 x 768 and 1920 x 1080 on test data compared with the design; QA PASS and Security PASS on the exact commit. Full suites: the Master runs them at the merge, after main is brought in.
