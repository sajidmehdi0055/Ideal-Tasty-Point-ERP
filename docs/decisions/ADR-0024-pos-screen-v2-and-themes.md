# ADR-0024: POS screen v2 and themes

Date: 2026-12-12
Status: **PROPOSED.** The features come from the owner's picks (CONFIRMED, PKQ-44 to PKQ-51); the design choices, slices and order of work below are the Master's / Architect's proposal and are not approved. Nothing is built before the owner chooses a visual direction and answers PKQ-57.
Scope: Frontend design system (whole app; POS and department screens first); POS module (customers, order screen, menu setup). Plan: [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md) A.9, B.10 ("Answered 2026-12-12, POS screen v2"), B.11 (R-120 to R-142), Part C (UX-1, POS-7, later items, order of work), D.
Related: ADR-0021 (speed), ADR-0022 (local server, no internet needed), ADR-0015 (permission matrix), ADR-0023 (department screens), POS-3 contract (customers), POS-4 contract (delivery areas, outbox `notBefore`, on `feat/pos-4`).

## Source

- Owner's message, 2026-12-12, 17:10 Asia/Karachi, written in Hindi script (meaning as relayed by the Master; the original text is not in this repository): order types need their own fields (delivery: search and pick the customer, address in the address bar, a button for the last 2–3 orders; takeaway: search the customer, his phone comes; dine-in: table and waiter optional); research about ten big POS screens and let him choose; "UI bilkul alag kar do" with themes he can switch; 3–4 menu views (category-wise, item-wise, grid, list).
- Research: [pos-screen-research-2026-12-12.md](../research/pos-screen-research-2026-12-12.md) (11 products).
- Two question forms the same day, PKQ-44 to PKQ-51 (exact words in the plan, B.10, and in [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md)). Picked: all four options of PKQ-44 (with the typed "Agar customer add na ho to foran add ka popup windo kholy jay aor new customer add kia ja saky"), PKQ-48, PKQ-49, PKQ-50, PKQ-51; three of PKQ-45 (not the token display); one of PKQ-46 ("Table + waiter chunna"); PKQ-47 typed "Yeh sab dalna ha magr bad ma".

## Context

- The frontend is React 19 with Tailwind CSS 4. Colours are `--itp-*` CSS variables for Light and Dark (`data-theme`), mapped to Tailwind names with `@theme inline`; screens never use raw colours. Light / dark is per device today. All texts are English inside the components; there is no i18n library. About 273 source files, 48,000 lines, roughly 2,000 texts and 145 left / right-specific classes (measured on ab573cf).
- POS-1 to POS-3 are on main; POS-4 is being integrated. The selling screen, the customer record (POS-3, credit customers) and the delivery areas (POS-4) exist or are about to.
- The store trial waits for POS-4 to POS-6, RCP-1, PRD-0 and the recipes of every menu item (R-84).

## Decisions (proposed)

- **D-01 New design system, POS first.** A new token set from the visual direction the owner chooses from mockups. UX-1 converts the shell, login, POS and department screens; the other screens take the new colours through the tokens but stay as they are until UX-2. Reason: the counter is where the change matters most and where the trial is judged; converting all 273 files at once would delay the trial.
- **D-02 Themes.** Light and dark (CONFIRMED) plus 4 to 6 colour accents (CONFIRMED "Owner chune"), as `data-accent` beside `data-theme`; the Owner's choice is the branch default; a per-user override waits for PKQ-52. Button size S / M / L (CONFIRMED) per device. Every combination meets WCAG 2.2 AA contrast, checked by an automated test (R-125).
- **D-03 Urdu, right to left.** CONFIRMED "Poori screen Urdu (RTL)". `lang` / `dir` on `<html>`, Tailwind 4 logical utilities and the `rtl:` variant, numbers / money / phones kept left to right, a self-hosted OFL Urdu font loaded only when Urdu is on, a small in-house typed text catalogue and the browser's `Intl`. **No new dependency** (no i18n library, no UI kit). Urdu wording checked by an Urdu reader the owner chooses.
- **D-04 One customer directory.** The POS-3 customer record becomes the directory for every order type: several addresses with landmark and delivery area, note, blacklist with reason (warning only, DEFAULT), quick add by the cashier (new `customer.create`), editing and blacklist by `customer.manage` (new; Owner, Manager). POS keeps owning customers until a CRM / Recovery module exists. Department screens never see customer data (R-112, R-142).
- **D-05 Order screen v2 (POS-7).** Delivery autofill from the address and its area; last 3 orders and repeat at today's prices with change marks; takeaway pickup time on the ticket; dine-in optional table (a token when there is none — changes R-35) and optional waiter (a name list until the Waiter app, PKQ-53); four menu views remembered per user and device; item / category colours from a fixed palette; item pictures stored like bill photos (PKQ-54); short code = the existing POS-1 item code; search; a keyboard map; park / resume per counter; quick notes; timed send through the POS-4 outbox `notBefore`.
- **D-06 Later.** UX-2 (rest of the ERP), POS-8 (stock count on buttons; needs a boundary change because POS reads no stock today), CID-1 (caller ID; needs a device and a helper program, PKQ-55), CRM-1 (loyalty, allergy note, history), all after the trial (DEFAULT).

## Options considered

1. **Whole ERP redesign and Urdu before the trial.** One look everywhere, but about 48,000 lines touched and roughly 2,000 texts translated and checked; the trial moves by weeks and every module's screens change while POS-5 and POS-6 are being built.
2. **Themes and POS screen first, the rest later (recommended).** The counter and kitchen screens get the new look and Urdu before the trial; the back office keeps working in the new colours and changes after the trial.
3. **POS screen v2 without the new design, themes after the trial.** Fastest, but the cashiers would learn the screen twice and the owner asked for a completely new look.

## Risk

A big UI change while the trial approaches: new bugs on the screen the cashiers use all day, a later trial, Urdu wording and right-to-left layouts that break, and more personal data. Handling (plan D.5): only the POS, department screen, shell and login change first; the visual direction is approved before building; tokens change under the old screens so they keep working; QA measures ADR-0021 speed and checks screenshots in both directions; an Urdu reader checks the texts; customer data only with `customer.view` and never on department screens. **Recommendation: themes + POS screen first (UX-1, POS-7) during the recipe entry, before the trial; the rest of the ERP (UX-2) after the trial** — PKQ-57.

## Consequences

- POS-2's rule "DINE_IN needs a table" and R-35 change in POS-7 (a dine-in order without a table gets a token).
- `customer.credit.manage` narrows to credit, limit and opening balance; adding and editing customers move to the new codes.
- New platform use: the outbox `notBefore` (from POS-4) for timed tickets; the upload folder (from PUR-1 or POS-7, whichever is first) for item pictures; both in the backup.
- The POS-3 question O-24 (keeping / erasing customer data) now covers all customers.

## Approvals needed

- The visual direction (plan D.1 row 9); the slices and their order, PKQ-52 to PKQ-57 (D.1 row 10). Later: POS-8's boundary change, CID-1's device and helper program, an allergy note on department screens (D.1 row 11).
- Supersedes: nothing. Changes, once approved: plan R-34 / R-35 (dine-in without a table), the POS-3 customer permissions.
