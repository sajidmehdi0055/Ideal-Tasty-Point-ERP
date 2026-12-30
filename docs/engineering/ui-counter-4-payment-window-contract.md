# UI Counter 4: the payment window takes less height (frontend only)

Authority: owner, chat "UI Counter", 2026-12-30 15:37 "agli screen payment ki window hai"; design board "Payment ki window: naya design" in https://claude.ai/artifact/4BEukU63g8r364fkWX4Z8V (copy: `docs/design/ui-counter-1/payment-window.dc.html`); owner 15:44 "ok" (PKQ-334). Follows UI Counter 1.
Module: POS frontend, look and order only. Reviewer: QA and Security separately (payment screen). The Master merges.

## Scope (allowed files)
`frontend/src/features/pos/pay/PayDialog.tsx` (only `Figures`, `PlanForm`, `PartRow` and the three footer buttons' size), its tests, the design copy, this file, one row in OWNER-QUESTIONS.md.

## Built
1. The total and, beside it, the change due (`change-due`); with no change due that box shows what remains or is over (`pay-remaining`). With change due, `pay-remaining` stays on the Add method row. Exactly one of each exists at a time.
2. The pay-by buttons are smaller and raised (`pos-3d`) and fit one row for up to five methods.
3. A payment part is tighter (40 px fields); a cash part's own "Change Rs …" sits on its quick amounts' row.
4. Smaller Add method, quick amount and footer buttons.

## Must not
No change to amounts, the plan check, rounding, change or remaining figures, methods offered, credit and approval paths, shortcuts, focus order, texts, `data-testid`s, API or dependencies. The window keeps the shared Modal's medium width (the design drew it 20 px narrower; not built).

## Done when
Frontend typecheck, lint, tests and build pass on Node 24; screenshots at 1366 x 768 (cash, change due, two methods, short, over) compared with the design; QA PASS and Security PASS on the exact commit. Backend untouched.
