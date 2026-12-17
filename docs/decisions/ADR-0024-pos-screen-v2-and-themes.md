# ADR-0024: POS screen v2 and themes

Date: 2026-12-12
Status: **PROPOSED.** The features come from the owner's picks (CONFIRMED, PKQ-44 to PKQ-51); the design choices and slices below are the Master's / Architect's proposal and are not approved. Update 2026-12-13: the owner approved the visual direction of the prototype ([docs/design/](../design/pos-v2-prototype.html)) and decided the timing: **after the store trial** (PKQ-57, "Trial ke baad"); each user may change his own theme and language (PKQ-52). The ADR stays Proposed until its details are approved, before UX-1, after the trial.
Scope: Frontend design system (whole app; POS and department screens first); POS module (customers, order screen, menu setup). Plan: [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md) A.9, B.10 ("Answered 2026-12-12, POS screen v2", "Answered 2026-12-13"), B.11 (R-120 to R-142), Part C (UX-1, POS-7, later items, order of work), D.
Related: ADR-0021 (speed), ADR-0022 (local server, no internet needed), ADR-0015 (permission matrix), ADR-0023 (department screens), POS-3 contract (customers), POS-4 contract (delivery areas, outbox `notBefore`, on `feat/pos-4`).

Update 2026-12-17: the order of work here (after the trial, PKQ-57) is superseded by the Mahir parity decision ([2026-12-17-mahir-a-to-z-parity.md](2026-12-17-mahir-a-to-z-parity.md)); the themes and Counter v2 continue in parity Phase 1.

## Source

- Owner's message, 2026-12-12, 17:10 Asia/Karachi, written in Hindi script (meaning as relayed by the Master; the original text is not in this repository): order types need their own fields (delivery: search and pick the customer, address in the address bar, a button for the last 2–3 orders; takeaway: search the customer, his phone comes; dine-in: table and waiter optional); research about ten big POS screens and let him choose; "UI bilkul alag kar do" with themes he can switch; 3–4 menu views (category-wise, item-wise, grid, list).
- Research: [pos-screen-research-2026-12-12.md](../research/pos-screen-research-2026-12-12.md) (11 products).
- Prototype ([docs/design/pos-v2-prototype.html](../design/pos-v2-prototype.html) and six screenshots at 1366 × 768 in [docs/design/](../design/)): light, dark and maroon themes; delivery customer with the previous-orders popup; quick-add customer popup; list view; Urdu right to left; short code "CTP". The owner's reply to the screenshots, 2026-12-13 15:31: "han ntheik ha kafi acha ha ag agla kam shoro kro" (CONFIRMED: the direction shown is approved; every detail stays DEFAULT; open details PKQ-58 to PKQ-65). The prototype loads fonts from the internet; the real build self-hosts them (D-03).
- Question form 2026-12-13, about 15:40 (exact words in the plan, B.10): PKQ-57 picked "Trial ke baad" (description: "Pehle purani shakal mein trial."), not the recommended "Trial se pehle"; PKQ-52 picked "Owner default, user apna badle (Recommended)" (description: "Har user apne liye light/dark, rang, Urdu/English; button size har device ka alag.").
- Two question forms the same day, PKQ-44 to PKQ-51 (exact words in the plan, B.10, and in [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md)). Picked: all four options of PKQ-44 (with the typed "Agar customer add na ho to foran add ka popup windo kholy jay aor new customer add kia ja saky"), PKQ-48, PKQ-49, PKQ-50, PKQ-51; three of PKQ-45 (not the token display); one of PKQ-46 ("Table + waiter chunna"); PKQ-47 typed "Yeh sab dalna ha magr bad ma".

## Context

- The frontend is React 19 with Tailwind CSS 4. Colours are `--itp-*` CSS variables for Light and Dark (`data-theme`), mapped to Tailwind names with `@theme inline`; screens never use raw colours. Light / dark is per device today. All texts are English inside the components; there is no i18n library. About 273 source files, 48,000 lines, roughly 2,000 texts and 145 left / right-specific classes (measured on ab573cf).
- POS-1 to POS-3 are on main; POS-4 is being integrated. The selling screen, the customer record (POS-3, credit customers) and the delivery areas (POS-4) exist or are about to.
- The store trial waits for POS-4 to POS-6, RCP-1, PRD-0, PUR-1, PUR-2, the installation and the recipes of every menu item (R-84). Since 2026-12-13 (PKQ-57) UX-1 and POS-7 are not among them: they come after the trial.

## Decisions (proposed)

- **D-01 New design system, POS first.** A new token set from the visual direction the owner approved on 2026-12-13 from the prototype screenshots ([docs/design/](../design/pos-v2-prototype.html)). UX-1 (after the trial, PKQ-57) converts the shell, login, POS and department screens; the other screens take the new colours through the tokens but stay as they are until UX-2. Reason: the counter is where the change matters most; converting all 273 files at once would take much longer.
- **D-02 Themes.** Light and dark (CONFIRMED) plus several colour accents (CONFIRMED, PKQ-51: "Owner chune"; 4 to 6 of them DEFAULT), as `data-accent` beside `data-theme`; the Owner's choice is the branch default; each user may change light / dark, the colour and the language for himself (CONFIRMED, PKQ-52, 2026-12-13). Button size S / M / L (CONFIRMED) per device (CONFIRMED, PKQ-52). Every combination meets WCAG 2.2 AA contrast, checked by an automated test (R-125).
- **D-03 Urdu, right to left.** CONFIRMED "Poori screen Urdu (RTL)". `lang` / `dir` on `<html>`, Tailwind 4 logical utilities and the `rtl:` variant, numbers / money / phones kept left to right, a self-hosted OFL Urdu font loaded only when Urdu is on, a small in-house typed text catalogue and the browser's `Intl`. **No new dependency** (no i18n library, no UI kit). Urdu wording checked by an Urdu reader the owner chooses.
- **D-04 One customer directory.** The POS-3 customer record becomes the directory for every order type: several addresses with landmark and delivery area, note, blacklist with reason (warning only, DEFAULT), quick add by the cashier (new `customer.create`), editing and blacklist by `customer.manage` (new; Owner, Manager). POS keeps owning customers until a CRM / Recovery module exists. Department screens never see customer data (R-112, R-142).
- **D-05 Order screen v2 (POS-7).** Delivery autofill from the address and its area; last 3 orders and repeat at today's prices with change marks; takeaway pickup time on the ticket; dine-in optional table (a token when there is none — changes R-35) and optional waiter (a name list until the Waiter app, PKQ-53); four menu views remembered per user and device; item / category colours from a fixed palette; item pictures stored like bill photos (PKQ-54); short code = the existing POS-1 item code; search; a keyboard map; park / resume per counter; quick notes; timed send through the POS-4 outbox `notBefore`.
- **D-06 Later.** UX-2 (rest of the ERP), POS-8 (stock count on buttons; needs a boundary change because POS reads no stock today), CID-1 (caller ID; needs a device and a helper program, PKQ-55), CRM-1 (loyalty, allergy note, history), all after the trial and after UX-1 and POS-7 (PKQ-57, CONFIRMED that the new design comes after the trial; their order DEFAULT).

## Options considered

1. **Whole ERP redesign and Urdu before the trial.** One look everywhere, but about 48,000 lines touched and roughly 2,000 texts translated and checked; the trial moves by weeks and every module's screens change while POS-5 and POS-6 are being built.
2. **Themes and POS screen first, the rest later, before the trial (recommended; not chosen).** The counter and kitchen screens get the new look and Urdu before the trial; the back office keeps working in the new colours and changes after the trial.
3. **POS screen v2 without the new design, themes after the trial.** Fastest, but the cashiers would learn the screen twice and the owner asked for a completely new look.
4. **Themes and POS screen first, the rest later, all after the trial (chosen by the owner, PKQ-57, 2026-12-13: "Trial ke baad").** Option 2's split, moved after the trial: the trial is not delayed by the new design and runs on the present screens; the cashiers learn the screen twice.

## Risk

A big UI change: new bugs on the screen the cashiers use all day, the cashiers learning a second screen after the trial, Urdu wording and right-to-left layouts that break, and more personal data. Handling (plan D.5): only the POS, department screen, shell and login change first; the visual direction is approved before building; tokens change under the old screens so they keep working; QA measures ADR-0021 speed and checks screenshots in both directions; an Urdu reader checks the texts; customer data only with `customer.view` and never on department screens. The recommendation was themes + POS screen (UX-1, POS-7) before the trial; **the owner chose "Trial ke baad" (PKQ-57, 2026-12-13)**: the trial runs on the present screens, so it is not delayed by the new design, and the cashiers learn the new screen after it. Order of work: before the trial POS-4, POS-5, RCP-1, PRD-0, POS-6, PUR-1, PUR-2 and the installation; after the trial UX-1, POS-7, then UX-2, POS-8, CID-1, CRM-1 (plan R-08a, Part C).

## Consequences

- POS-2's rule "DINE_IN needs a table" and R-35 change in POS-7 (a dine-in order without a table gets a token).
- `customer.credit.manage` narrows to credit, limit and opening balance; adding and editing customers move to the new codes.
- New platform use: the outbox `notBefore` (from POS-4) for timed tickets; the upload folder (from PUR-1 or POS-7, whichever is first) for item pictures; both in the backup.
- The POS-3 question O-24 (keeping / erasing customer data) now covers all customers.

## Approvals needed

- ~~The visual direction (plan D.1 row 9)~~ given 2026-12-13; timing (PKQ-57: after the trial) and theme scope (PKQ-52) given 2026-12-13. Still needed before UX-1: the slices' details and every DEFAULT, PKQ-53 to PKQ-56 and PKQ-58 to PKQ-65 (D.1 row 10). Later: POS-8's boundary change, CID-1's device and helper program, an allergy note on department screens (D.1 row 11).
- Supersedes: nothing. Changes, once approved: plan R-34 / R-35 (dine-in without a table), the POS-3 customer permissions.
