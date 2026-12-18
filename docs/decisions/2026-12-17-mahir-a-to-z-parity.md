# Mahir RMS A-to-Z feature parity

- Date: 2026-12-17
- Status: **Accepted** (owner's answers of 2026-12-17, 19:06 Asia/Karachi). Governance-file changes (AGENTS.md, project instructions) are **not** part of this record; they wait for a separate explicit approval.
- Source: thread "Redesign cashier POS screen". Messages typed by the member Anas on the owner's behalf, the same way as PKQ-86 / PKQ-87.
- Plan: Claude Doc "Mahir A to Z: mukammal plan" (https://claude.ai/artifact/AHB38JXBbtA28H62rpcVDX, rev 14).
- Analysis: Claude Doc "Mahir RMS ka screen-by-screen analysis" (https://claude.ai/artifact/8eCyjD8BbgrMgob1enXbzT).
- Questions: PKQ-88 to PKQ-101 in [OWNER-QUESTIONS.md](../engineering/OWNER-QUESTIONS.md).

## Owner's words (verbatim)

1. After reviewing the restaurant's own Mahir RMS account (read-only), he asked to look deeper and to make a plan. Summary of his long message: copy all of Mahir's features A to Z, then he edits them as he likes; his existing features that work differently are changed to work like Mahir; the first software must not break; plan only for now. He also asked: "mahir ko a to z copy kr do".
2. "kam krnay ka plan bnao" / "kam krny ka plan bnao aor dobar dekha k".
3. Answers to the plan's 11 questions: "1a,2a,3a,4a,5a,6a,7a,8fbr invoice setting ma on off ho saky,9 abhi food panda wagher ni ha filhal is jaga markeet delivery jo credit customers k liay ha woh use ho gi, stock order tyar hotay he km ho".
4. "ok abhi coding ni krna aor ik waqt ma kitnay kam kro gay", then "ni ik he theik ha zayda sy zyada 2 krna shoro kro".
5. 19:14 Asia/Karachi: "yeh bhe dhyan rakhna code duplectae na krna".

## Decision

1. **Goal.** The ERP gets every feature of Mahir RMS (POS, KDS, menu, ingredients, purchase, recipe / packing / production, wastage, inventory reports, user rights, sales reports, customers, tables, riders, expenses, accounting, staff, settings, dashboard, apps). The owner customises them afterwards. Existing features that differ are changed to work like Mahir, except where an answer below keeps ours.
2. **Features only.** Mahir's way of working is copied. Mahir's code, name, logo, help text and images are not. Our own design and colours stay; only layout and behaviour follow Mahir.
3. **The present software keeps working.** Every change goes through its own branch, the full existing test suite and independent review before main. DEFAULT (Master): screens that change behaviour (Counter, KDS, roles) go behind a switch first and replace the old screen only after the owner's "theek hai".
4. **No duplicate code** (CONFIRMED, owner's words item 5). Each slice first looks for existing code that does the job and reuses or extends it; the review checks for duplicated logic (AGENTS.md guardrail 5).
5. **Data safety.** Only new tables or columns; no deletion or rewrite of existing data without a separate approval (AGENTS.md guardrail 7).
6. **Phases.** Phase 0 (preparation, no code) then Phases 1 to 12, about 90 slices. Listed in [ERP-ROADMAP.md](../engineering/ERP-ROADMAP.md) section 4a.
7. **Parallel work.** One chat at a time, at most two, on separate parts (CONFIRMED, PKQ-101). **Update 2026-12-18:** replaced by PKQ-106: no fixed limit; as many parts at once as do not collide on files or duplicate code.
8. **Answers** (details in OWNER-QUESTIONS.md):
   - Trial after Phases 1, 2, 4 and 5 (PKQ-88).
   - Recipe owner approval is kept; Mahir's other recipe features are added (PKQ-89).
   - Our refund rules are kept (PKQ-90).
   - Discount becomes a Mahir-style popup with a manager password and a record (PKQ-91).
   - Mahir's layout with our colours and light / dark themes (PKQ-92).
   - Branch is added in the database from now on; branch screens later (PKQ-93).
   - Apps come last (PKQ-94).
   - Accounting in full in Phase 10 (PKQ-95, DEFAULT (Master); no answer).
   - FBR invoice can be switched on / off in settings (PKQ-96).
   - WhatsApp bill: not answered; asked again in Phase 11 (PKQ-97, open).
   - No Foodpanda or other third party for now; "Market Delivery" for credit customers is used in that place (PKQ-98).
   - Car Service becomes an order type with an on / off setting (PKQ-99, DEFAULT (Master)).
   - Stock is reduced when the order is Ready, as now (PKQ-100).

## Effect on earlier decisions

- **Order of work.** The order in [pos-kds-purchaser-plan.md](../engineering/pos-kds-purchaser-plan.md) Part C and R-08a (POS-6, PUR-2, installation, trial, then UX-1 / POS-7 ...) is superseded by the parity phases. Part C stays as history; its slices are mapped in ERP-ROADMAP section 4a.
- **PKQ-57 ("Trial ke baad")** is superseded by PKQ-88: the new Counter (Phase 1) and KDS (Phase 2) now come before the trial.
- **ADR-0024** (POS screen v2 and themes, Proposed): its themes and the Counter v2 work continue inside Phase 1.
- **PKQ-10** (counter discount by a Manager with a reason): replaced by the popup of PKQ-91 when slice 1.8 is built; until then the present rules hold.
- **Purchaser module** stays removed (PKQ-86). Mahir's purchase screens are built inside Phase 4 as part of the store, not as the old Purchaser app.
- No earlier record is deleted. PKQ-57, PKQ-10, R-08a and ADR-0024 carry a "superseded" note pointing here.

## Not decided here

- Changes to AGENTS.md, CLAUDE.md and the project instructions (proposed text in the thread; owner approval needed each time).
- Any migration or run on `erp_local`, and any installation. Pushing main follows the owner's standing permission in the project instructions ("push main to GitHub (owner allowed this)").
