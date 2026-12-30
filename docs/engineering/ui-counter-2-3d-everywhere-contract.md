# UI Counter 2: raised ("3D") buttons and tabs on every screen (frontend only)

Authority: owner, chat "UI Counter", 2026-12-30 12:29 "sab ko 3D effect do"; he saw three built screens and answered 12:36: as built is fine, and both the text-only buttons and the tabs get the effect on all screens; smaller buttons and phone layouts come later, screen by screen (PKQ-332). Follows UI Counter 1 (`ui-counter-1-cart-layout-contract.md`).
Module: frontend, look only. Reviewer: QA and Security separately (the shared button is on money screens too).

## Scope (allowed files)
`frontend/src/design-system/components/Button.tsx`, `frontend/src/styles/index.css`, the three tab links that are not `role="tab"` (`features/pos/setup/shared.tsx`, `features/stock/reports/shared.tsx`, `features/stock/reports/DailyMovementPage.tsx`), tests that assert the old classes, this file, one row in OWNER-QUESTIONS.md.

## Built
1. Every shared `Button` (about 825 uses) carries `pos-3d`. The text-only variants (`ghost`, `danger-text`) sit on a surface (`bg-canvas`) so the raised edge reads as a button.
2. Every `[role="tab"]` and the three link tab bars (`tab-3d`) are raised: the shadow, and in the CSS base layer a surface, round corners and side padding that a tab's own classes still override.

## Must not
No handler, permission, API, text, order or size change; no dependency. Hand-written `<button>` elements that are neither a shared Button nor a tab stay as they are (later, screen by screen).

## Done when
Frontend typecheck, lint, full test suite and build pass on Node 24; screenshots of several screens checked; QA PASS and Security PASS on the exact commit. Backend untouched.
