# POS Counter v2 — Part 1 (new layout, existing functions)

Authority: owner PKQ-87 "Abhi, hisson mein" (2026-12-16), approved design `docs/design/pos-counter-v2-design.dc.html`.
Module: POS frontend only. Reviewer: QA and Security separately (money screens: Pay & Send, shift, day close sit on this screen; treated as money-related).

## Scope (allowed files)
frontend/src/features/pos/order/* (PosPage, CartPanel, SellPanel, OrderBoard, new OrderHistory view), frontend/src/features/pos/riders/RidersPanel.tsx / RidersPage.tsx, frontend/src/app/shell/Header.tsx and AppShell.tsx (a slot for the Counter tabs only), their tests.

## Must
1. Counter tabs in the header row: New order · Orders (n in kitchen · m ready) · Order history · Riders (k out). Bell, theme toggle and user menu stay.
2. Day chip, shift chip (with the cashier's own cash if the current shift API gives it), Close day, Business days move to a bottom status bar. Same handlers and permissions.
3. Sell area: categories column, search across all items, 4-column item grid; item and deal sheets unchanged.
4. Cart wider; order type buttons; dine-in table as a select; delivery address + area with the existing charge logic; each cart line on one row (label, − qty +, amount); action buttons small, in one row (Pay & Send, Send without payment / Send to kitchen) with the existing handlers.
5. Orders view: existing board tabs as pill filters; resizable columns; same row actions.
6. Order history view: today's orders from the existing orders API, tabs All / Delivery / Takeaway (client filter); per row icons View (OrderDetail), Bill print (existing bill/reprint), Kitchen slip print (existing slip), Receive bill (existing pay later); a "Rider chunein" action on a delivery row without a rider opens the existing HandoverDialog.
7. Riders view: rider cards only; hand-over starts from Order history (dialog and rules unchanged).
8. Light and dark themes both readable; existing design tokens only; no new dependency.

## Must not
No API, DB, migration, permission or money-rule change. No Hold order, Pay in Bank, waiter, rider change, cart "+ Naya customer" or removal of the Customers link (later parts / owner questions).

## Done when
Frontend typecheck, lint, unit tests and build pass on Node 24; existing POS tests updated only where the layout moved; new tests for the history view filter and icon actions; independent QA PASS and Security PASS on the exact commit.
