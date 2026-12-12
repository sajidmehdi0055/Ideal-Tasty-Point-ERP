# Owner Questions

The Master keeps this list. Every business decision the work needs is recorded here before it is asked, so a stopped task can resume once it is answered. The Master asks the owner in Roman Urdu, a few questions at a time, with a recommendation. Answers are recorded in docs/decisions/ and the question moves to "Answered".

A recommendation is the Master's proposal, not an approved rule.

## Open

### Q-001 — GitHub account
- Blocks: pushing main to GitHub (Phase 0); running the team in a Claude Code project.
- Question: Claude's GitHub connection uses a different GitHub account, but the ERP repository belongs to `sajidmehdi0055`. Reconnect GitHub in Claude (claude.ai/customize/connectors) with `sajidmehdi0055` and give the Claude GitHub App access to `Ideal-Tasty-Point-ERP`?
- Also: the repository is public; make it private?
- Recommendation: reconnect with `sajidmehdi0055`, then make the repository private.

### Q-002 — Old branches and worktree folders
- Blocks: nothing; housekeeping.
- Question: delete branches already merged into main, the obsolete `feat/ai-s03-transfer-tools`, the old `codex/*` and `cursor/*` branches, and the stale worktree folders in Documents?
- Note: `codex/docs-roman-urdu-figma-brief` is not merged (two documents only).
- Recommendation: delete all merged and obsolete branches and folders; keep `codex/docs-roman-urdu-figma-brief` until its two documents are checked.

### Q-003 — Claude Code permission rules branch
- Status: not asked yet. The Master first reviews `chore/claude-code-permission-guardrails` against the new merge authority and then asks.

### Q-011 — Failed logins
- Blocks: Phase 1A.
- Question: after how many wrong passwords is an account locked, and how is it unlocked?
- Options: (a) 5 tries, locked 15 minutes, then automatic; (b) 5 tries, locked until an Owner unlocks; (c) other.
- Recommendation: (a) for staff; Owners can also unlock at once.

### Q-013 — Staying logged in
- Blocks: Phase 1A.
- Question: how long does a login last, and is there an automatic logout after inactivity on shared computers?
- Recommendation: logout after 30 minutes without activity on store and kitchen computers; one working day at most for any login.
- Note 2026-12-10: the 30-minute rule was kept (NQ-7); exceptions so far: approval phones (ADR-0014 update) and department screens (ADR-0023).

### Q-014 — Two-step login for Owners
- Blocks: nothing if postponed.
- Question: add two-step login (an authenticator app code) for the three Owners now, or later?
- Recommendation: later, after the Store pilot.

### Q-020 — Where the ERP runs
- Blocks: Phase 3D.
- Question: for go-live, should the ERP run on one computer inside the restaurant (works without internet, needs a backup routine) or on a rented cloud server (needs internet, reachable from anywhere)?
- Recommendation: decide after Phase 2; the Master will prepare a short comparison with costs.

### Q-021 — Data from Candela
- Blocks: Phase 3A.
- Question: can items, units, brands and suppliers be exported from Candela (and Mahir) to Excel or CSV? Who can do the export?

### Q-022 — Backups
- Blocks: Phase 3C.
- Question: how often to back up, how long to keep backups, and where to keep a copy outside the restaurant (for example a USB drive taken home, or Google Drive)?

### Q-023 — Candela during the pilot
- Blocks: go-live planning.
- Question: keep Candela running in parallel during the Store pilot, or switch the store to the ERP from day one?

### Q-024 — The `restaurant-cash-control` repository
- Blocks: Phase 5 planning only.
- Question: is this (delivery counter, live board, rider app) a separate system that keeps running, or should it later become part of the ERP?

### Q-025 — Inventory module boundary
- Blocks: Phase 5 (a second module must not start before boundaries are approved, docs/architecture/MODULE-BOUNDARIES.md).
- Question: approve the Inventory module boundary (draft: docs/architecture/inventory-module-boundary.md, to be updated by the Architect to match what S-01 to S-07 built)?
- Recommendation: the Architect updates the draft during Phase 4; the owner approves it before Phase 5.
- Partly answered 2026-12-10 through PKQ-01: Inventory owns stock, and POS and Purchaser use only its contracts (recorded in MODULE-BOUNDARIES.md). The rest of the Inventory draft is still to be updated and approved.

### Q-026 — Next module after Inventory
- Blocks: Phase 5.
- Question: after the Store pilot, which module comes next: POS, Kitchen display, Production, Accounts, HR, Delivery or CRM?
- Recommendation: ask after the pilot, together with Q-024.

### Q-027 — Owner-only actions in the permission matrix
- Blocks: nothing (defaults keep today's rule).
- Question: deactivating a supplier and deactivating a stock location are Owner-only by earlier decisions, so the permission matrix keeps them locked. Should the Owners be able to give these two to a Manager or Store Keeper too?
- Recommendation: keep them Owner-only for now.

### Q-028 (remainder) — Deactivating "Generic / No Brand"
- Question: brand names can no longer be changed (answered). May "Generic / No Brand" still be deactivated?
- Recommendation: no, keep it always active, because items without a brand use it.

### PKQ-02, PKQ-10, PKQ-11, PKQ-15, PKQ-16 — POS and Purchaser plan questions
- Blocks: the slice named for each in [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) B.10.
- The questions and recommendations are kept in the plan, B.10 (not repeated here). Asked a few at a time, before each slice.

PKQ-22 to PKQ-25 were answered on 2026-12-10, PKQ-05 to PKQ-08, PKQ-12, PKQ-13, PKQ-14, the new PKQ-27 to PKQ-38 and the station-login risk on 2026-12-11, and PKQ-09 (a, b) with the new PKQ-39 and PKQ-40 on 2026-12-12 (see Answered below; questions and recommendations kept in the plan, B.10).

### PKQ-41 — Changing the delivery charge on one order
- Blocks: nothing (the default below is built in POS-4); raised by the POS-4 contract ([pos-4-contract.md](pos-4-contract.md) O-1).
- Question: Delivery charge area se khud lag jata hai. Kya cashier kisi aik order par delivery charge badal ya hata sake (maslan qareeb ka ghar ya pura customer)?
- Recommendation (DEFAULT used now): **Nahi, cashier na badle.** Area ka charge khud lage; galat area ho to order cancel / naya order (POS-5); charge kam karna ho to Manager POS-5 ke discount se kare, record ke saath. Kyun: cashier ke haath mein charge badalna paise ki chhoti chhoti kami ka rasta hai.

### PKQ-42 — Rider's change: on the same receipt as his bills, or separately
- Blocks: nothing (the default below is built in POS-4); raised by the POS-4 contract (O-2).
- Question: Rider wapas aa kar paise de to jo khula (change) us ko diya tha woh usi raseed mein bills ke saath hisaab ho (aik total), ya alag se wapas liya jaye?
- Recommendation (DEFAULT used now): **Aik hi raseed mein:** "Rider se lein: bills Rs 2,900 + khula Rs 1,000 = Rs 3,900". Cashier chahe to khula ka tick hata kar baad mein alag le sake (rider agle chakkar ke liye rakhe), lekin din band hone se pehle wapas lazmi. Kyun: aik raseed, aik ginti, kam ghalti.

### PKQ-26 — Recipe changes and owner approval
- Blocks: RCP-1 (changes after the first entry only).
- Question: Pehle faisla hai: kitchen head recipe badal sakta hai, lekin jis tabdeeli se cost badle us pe Owner ki manzoori chahiye (INV §9). Shuru ki saari recipes Owner / Manager daalenge. Us ke baad recipe badle to kya Owner ki manzoori ke baghair lagu na ho?
- Recommendation: Trial se pehle ki pehli entry Owner / Manager bina manzoori. Us ke baad Owner ke ilawa kisi ki bhi tabdeeli Owner ki manzoori (notification, Approve / Reject) ke baad lagu ho. Har tabdeeli ka record; purani sale purani recipe pe rahe.

### POS-3 O-24 — Keeping or erasing a credit customer's name and phone
- Blocks: nothing in the POS-3 build (the default below is built); needed before the trial. Raised by the Security design review of the POS-3 contract (MINOR-7). The Master gives it a PKQ number when he asks it.
- Question: Udhaar wale customers ka naam aur phone number ERP mein kab tak rahe? Agar koi customer kahe ke mera number hata do, ya jis ka koi hisaab baqi na ho, to kya Owner us ka naam/number mita sake?
- Recommendation (DEFAULT used now, [pos-3-contract.md](pos-3-contract.md) O-24): naam aur number hamesha rahen, kyun ke bill, raseed aur udhaar ka hisaab in se jure hain; customer sirf band (inactive) ho sakta hai. Mitana baad mein sirf Owner kare, sirf us customer ka jis ka baqaya aur advance zero ho, aur record mein "naam hataya gaya" rahe.

## Answered

| ID | Decision | Date | Record |
|---|---|---|---|
| PKQ-09a | Asked (question form, about 14:30 Asia/Karachi) "Rider ko delivery par jate waqt khula (change) diya jata hai?" Options: "Haan, cashier ke khate se (Recommended)" — description: "Jis cashier ne diya us ke drawer se cash-out; rider ke baqaye mein jur jaye; wapsi par hisaab."; "Nahi, rider apna khula rakhta hai". Picked "Haan, cashier ke khate se (Recommended)". CONFIRMED: change given to a rider leaves the giving cashier's drawer as a cash out, is added to what the rider owes and is settled when he comes back. DEFAULT (Master): given with the hand-over, never more than the drawer (cash-entry kind RIDER_CHANGE); counted back on the rider receipt with his bills into the receiving cashier's shift (PKQ-42 asks). | 2026-12-12 | Plan R-67, B.10, POS-4; [pos-4-contract.md](pos-4-contract.md) 0 |
| PKQ-09b | Asked (same form) "Delivery charge lagta hai?" Options: "Abhi nahi, setting rahe (Recommended)" — description: "Setting mein raqam 0; baad mein laga sakte hain."; "Haan, fixed raqam" — description: "Raqam batayen."; "Haan, area ke hisaab se". Picked "Haan, area ke hisaab se" (not the recommendation). CONFIRMED: a delivery charge is taken and depends on the delivery area. DEFAULT (Master): delivery areas with a charge each, kept by Owner / Manager; the cashier picks the area on a delivery order; a separate "Delivery charge" line on the bill (not a menu item, no kitchen ticket, in the tax base); the order keeps the charge of its moment; the cashier cannot change it on one order (PKQ-41 asks). | 2026-12-12 | Plan R-67, R-69, B.10; pos-4-contract.md 0, 5 |
| PKQ-39 | Asked (same form) "Rider ki list (naam, phone) kaun banaye aur rider kaun assign kare?" Options: "List Owner/Manager, assign cashier (Recommended)" — description: "Rider login nahi karta; cashier handover par rider chune."; "Sab cashier list bhi bana sakein". Picked "List Owner/Manager, assign cashier (Recommended)". CONFIRMED: Owner / Manager keep the riders list; the cashier picks the rider at hand-over; no rider login. DEFAULT (Master): `pos.rider.manage` (Owner, Manager), `pos.delivery.handover` and `pos.rider.receive` (Owner, Manager, Cashier); riders never deleted, switched off. | 2026-12-12 | Plan R-63, B.10; pos-4-contract.md 0, 4 |
| PKQ-40 | Asked (same form) "Rider kitni der tak paise wapas na laye to Manager ko notification jaye?" Options: "1 ghante baad (Recommended)" — description: "Setting se badal saken."; "2 ghante baad"; "Notification nahi, sirf list". He typed: "har erea ka time alag hota ha to usi hissab say wapisi ka time setup ho ga". CONFIRMED: every delivery area has its own expected return time and the late alert uses it. DEFAULT (Master): an INFO notification (not an approval) to Owner / Manager (`pos.rider.alert`) when a hand-over is still out after its area's time, once per hand-over; areas (name, Urdu name, charge, return minutes, active) kept by Owner / Manager; the hand-over keeps the time of its moment. | 2026-12-12 | Plan R-69, B.10; pos-4-contract.md 0, 9 |
| PKQ-35 | Asked (question form, about 14:30 Asia/Karachi) "Udhaar had se zyada ho aur manzoori ka intezar ho, to kya kitchen order banana shuru kar de?" Options: "Haan, kitchen shuru kare (Recommended)" — description: "Customer intezar na kare; manzoori na mile to cashier cash/card le."; "Nahi, manzoori ke baad" — description: "Order kitchen ko tab jaye jab Owner/Manager Approve kare." Picked "Haan, kitchen shuru kare (Recommended)". CONFIRMED: while an over-limit credit approval waits, the order goes to the kitchen at once; without approval the cashier takes cash or card. DEFAULT (Master): the order shows "Waiting for approval"; a cash part is kept aside and given back on Reject. | 2026-12-11 | Plan R-47, B.10; [pos-3-contract.md](pos-3-contract.md) O-3 (resolved), 7.2, 9.2 |
| PKQ-36 | Asked (same form) "Shift band karte waqt cash mein farq (kam/zyada) ho to cashier ko wajah likhna lazmi ho?" Options: "Haan, lazmi (Recommended)" — description: "Manager baad mein dekhe."; "Nahi". Picked "Haan, lazmi (Recommended)". CONFIRMED: closing a shift with a cash difference needs the cashier's reason; the Manager looks later. DEFAULT (Master): no notification of a difference; the "Not reviewed" list shows it. | 2026-12-11 | Plan R-51, B.10; pos-3-contract.md O-4 (resolved), 8.4 |
| PKQ-37 | Asked (same form) "Bill ka total poore rupay mein gol (round) ho? Maslan 1,234.50 → 1,235" Options: "Nahi, jaisa bane (Recommended)" — description: "Abhi tax nahi, qeematein poore rupay mein hain."; "Haan, poore rupay". Picked "Nahi, jaisa bane (Recommended)". CONFIRMED: the bill total is not rounded to whole rupees. | 2026-12-11 | Plan R-45, B.10; pos-3-contract.md O-6 (resolved), 5.1 |
| PKQ-38 | Asked (same form) "Udhaar wala customer apne baqaye se zyada paise de de (advance) to?" Options: "Qabool na ho (Recommended)" — description: "Sirf baqaya tak wasooli; advance ka hisaab baad mein."; "Advance ban jaye" — description: "Agle udhaar se kat jaye." Picked "Advance ban jaye" (not the recommendation). CONFIRMED: a collection above the outstanding is accepted; the customer's balance goes below zero (advance) and the next credit bills use it first. Replaces the DEFAULT "refused". DEFAULT (Master): outstanding shown 0 with "advance Rs X"; the limit check uses the balance, so an advance adds headroom; the advance appears in the reports; an advance only for an active customer allowed credit (a collection needs a credit customer). | 2026-12-11 | Plan R-47, B.10; pos-3-contract.md O-8 (resolved), 9.3 |
| PKQ-32 | Asked (question form, about 14:10 Asia/Karachi) "Udhaar customer ka baqaya + naya bill us ki had (limit) se zyada ho jaye to kya ho?" Options: "Bill na bane (Recommended)" — description: "Cashier ko baqaya aur had nazar aaye; pehle wasooli ho ya Owner had barhaye."; "Owner/Manager ijazat se ban sake" — description: "Phone par Approve wali notification jayegi." Picked "Owner/Manager ijazat se ban sake" (not the recommendation). CONFIRMED: an over-limit credit bill can be made with an Owner's or Manager's approval, asked by an Approve notification (ADR-0020 D-03 / P1). DEFAULT (Master): the bill waits and is not paid as credit until approved; the cashier can withdraw and take cash or card; one approval does not raise the limit; audited; event `pos.credit_approval_needed`, permission `pos.credit.approve`. Replaces the DEFAULT "refused over the limit". | 2026-12-11 | Plan R-47, POS-3, C.0.4 |
| PKQ-33 | Asked (same form) "Kis customer ko udhaar milega aur us ki had kitni ho, yeh kaun set kare?" Options: "Owner aur Manager (Recommended)" — description: "Har tabdeeli ka record; Owner kisi Manager se yeh ikhtiyar hata sake."; "Sirf Owner". Picked "Owner aur Manager (Recommended)". CONFIRMED: Owner and Manager set who gets credit and the limits; every change recorded; an Owner can take the right from a Manager. DEFAULT (Master): permission `customer.credit.manage`. | 2026-12-11 | Plan R-47, POS-3 |
| PKQ-34 | Asked (same form) "Jab tak Recovery app nahi banti, udhaar wala customer paise wapas de to kahan likha jaye? Aur purana udhaar (register/Candela) ERP mein shuru ka baqaya ban kar aaye?" Options: "POS par wasooli + purana baqaya (Recommended)" — description: "Jis cashier ne paise liye us ke khate mein; trial se pehle Owner/Manager har customer ka purana baqaya aik dafa likhen."; "POS par wasooli, purana nahi" — description: "Udhaar ERP mein naye sire se shuru."; "Recovery app ka intezar". Picked "POS par wasooli + purana baqaya (Recommended)". CONFIRMED: collection at the POS into the receiving cashier's account; each customer's old balance entered once before the trial (PQ-28 answered). DEFAULT (Master): recorded with who and when; built in POS-3 next to the customer ledger. | 2026-12-11 | Plan R-47, POS-3; requirements PQ-28 |
| Station login risk (PKQ-29) | Asked (question form, 13:55 Asia/Karachi) "Kitchen screens khud logout nahi hoti. Agar kisi screen ka password chori ho jaye to woh login tab tak chalega jab tak koi band na kare (sirf us department ke orders dekhna aur Tayyar dabana; paise/qeemat/customer nahi). Naya login hote hi purana band ho jata hai. Yeh khatra qubool hai?" Options: "Haan, qubool hai" — description: "POS-2 main mein ja sakega."; "Nahi, roz raat logout ho" — description: "Mukarrar waqt par khud logout; agle din Manager login kare." Picked "Haan, qubool hai". ACCEPTED: a station login stays valid until someone ends it. The POS-2 merge still needs QA and Security / Review on its final commit (the design review of the revised contract was PASS WITH NOTES). The plain-HTTP acceptance (ADR-0022) is still pending. | 2026-12-11 | [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md) "Update 2026-12-11 (2)"; plan D.1 row 4a, D.5 |
| PKQ-06 | Asked (same form) "Cashier ki shift: (a) shuru mein drawer mein khula cash (float) cashier likhe; (b) drawer se kharcha/cash nikle to wajah ke saath record ho; (c) shift band par cashier bina system ka hisaab dekhe cash gine, aur Manager/Owner farq dekh kar shift band kare. Theek hai?" Options: "Haan, aisa hi (Recommended)" — description: "Farq (kam/zyada) record mein rahega."; "Cashier khud shift band kare" — description: "Hisaab dekh kar; Manager baad mein dekhe." Picked "Cashier khud shift band kare" (not the recommendation). CONFIRMED: the cashier closes his own shift seeing the system's figures (not blind); the Manager looks later. DEFAULT (Master): float typed by the cashier, cash in / out with a reason, short / excess recorded, a "Reviewed" mark; a cashier can now close the night alone (R-75). | 2026-12-11 | Plan R-51, R-75, A.7, POS-3 |
| PKQ-07 | Asked (same form) "Aaj ke bill par tax (GST) likha hota hai?" Options: "Nahi, tax line nahi (Recommended)" — description: "Setting rahegi; baad mein consultant se pooch kar laga sakte hain."; "Haan, qeemat mein shamil"; "Haan, upar se lagta hai" — description: "Percent batayen." He typed: "Tax abhi ni ha magr bad ma lagna ga". CONFIRMED: no tax now; tax later. DEFAULT (Master): the tax setting is built off (both modes) so it can be switched on without a rebuild; rate, mode and authority (PQ-15) before it is switched on. | 2026-12-11 | Plan R-45, POS-3 acceptance 8, D.2 |
| PKQ-08 | Asked (same form) "Udhaar (credit) wala bill kaise bane?" Options: "Manager/Owner ki ijazat se (Recommended)" — description: "Payment 'Udhaar': customer ka naam aur number lazmi; din ki report mein list; wasooli baad mein Recovery app se."; "Cashier khud de sake" — description: "Naam aur number phir bhi lazmi."; "Abhi udhaar nahi". He typed: "Jis customer ko allow ho ga Sirf usi ko udhar dia ja saky ga us ki limit k mutabiq". CONFIRMED: credit only to customers allowed credit, within each one's limit. DEFAULT (Master): customer list with "credit allowed" and limit set by Owner / Manager (`customer.credit.manage`); refused over the limit (replaced by PKQ-32: with Owner / Manager approval); no per-bill approval inside the limit; outstanding shown; day report list; POS owns the credit accounts until a Recovery / Finance module exists. Follow-up questions PKQ-32 to PKQ-34 (answered, rows above). | 2026-12-11 | Plan R-47, POS-3; MODULE-BOUNDARIES (POS) |
| PKQ-27 | Asked "Takeaway ka bill pehle hi pay ho chuka hai aur customer ek cheez aur mangta hai. Kya karein?" Picked "Naya chhota order banayein (Recommended)" — option description: "Paid bill kabhi nahi badalta; naya token, naya bill." DEFAULT (Master): the same for every paid order type. | 2026-12-11 | Plan R-49, A.3 point 9 |
| PKQ-28 | Asked "Din band (Day close) kaun kar sake? Din band par saari kitchen screens logout hongi, phir agle din Manager har screen dobara login karega." Options: "Owner aur Manager (Recommended)" — description: "Owner chahe to Cashier ko bhi ijazat de sake. Jab tak koi order khula ho, din band na ho."; "Cashier bhi". Picked "Cashier bhi": Owner, Manager and Cashier may close the day. The screen logout in the question no longer applies (PKQ-29). DEFAULT (Master): `pos.day.manage` in the Cashier's starting set; the day close checks stay DEFAULT. | 2026-12-11 | Plan R-75, POS-2, POS-5 |
| PKQ-29 | Asked "Kitchen screens khud kisi waqt (maslan raat 4 baje) logout hon, ya sirf din band karne par?" Options: "Sirf din band par (Recommended)" — description: "Ya Owner 'End session' kare. Phir bhi 16 ghante baad khud logout."; "Mukarrar waqt par bhi" — description: "Aap waqt batayen." He typed: "Log out khod kren khobakhod na ho". Follow-up "Aap ne kaha kitchen screens khud logout karein, khud ba khud na ho. To kya din band (Day close) karne par bhi screens login hi rahen?" Picked "Haan, login rahen (Recommended)" — option description: "Sirf screen khud logout kare ya Owner 'End session' kare. Password badalne ya user band karne par logout hoga." No automatic logout (no idle limit, no maximum, not at day close). DEFAULT (Master / Security): role or department change and a new login of the same screen user also end it. Trade-off: a stolen station login stays valid until someone ends it (accepted 2026-12-11, row "Station login risk" above). | 2026-12-11 | Plan R-25; ADR-0023 and ADR-0014 updates 2026-12-11 |
| PKQ-30 | Asked "Kitchen ki screen par delivery/takeaway customer ka naam dikhe?" Options: "Nahi, sirf token/table (Recommended)" — description: "Phone aur address kabhi nahi."; "Haan, naam dikhe" — description: "Phone aur address phir bhi nahi." He typed: "Token number aor delivery/takeaway/tlab jis trha ka order ho woh dikhy die in dikhy". Master's reading: the ticket shows the token and the order type (dine-in with table); no customer name, phone or address. | 2026-12-11 | Plan R-112, R-35 |
| PKQ-31 | Asked "Agar kitchen ne 'Tayyar' nahi dabaya aur cashier order customer ko de de, to kya ho?" Picked "Cashier confirm kar ke de sake (Recommended)" — option description: "Woh cheezen tab 'Tayyar' maani jayengi; record mein cashier ka naam. Stock bhi tab kam hoga." | 2026-12-11 | Plan R-39, R-85 |
| PKQ-05 | Asked "Payment kab li jaye?" Options shown: (1) "Takeaway pehle, dine-in aakhir mein (Recommended)" — description: "Takeaway: pehle payment phir kitchen. Dine-in: pehle kitchen, payment aakhir mein. Delivery: rider baad mein payment kare."; (2) "Har order: pehle payment"; (3) "Har order: kitchen pehle, payment baad". He typed his own answer: "1 aor 2 both . Single button pr payment bhe ho jay aor order bhe". CONFIRMED: one "Pay & Send" button takes the payment and sends the order together; option 1 and 2 both, so dine-in and delivery may still be sent first and paid later. Master's reading: both ways on every order. DEFAULT (Master): takeaway uses Pay & Send by default; "Send without payment" for takeaway is allowed and shows on the unpaid list. | 2026-12-11 | Plan R-43, slice POS-3 |
| PKQ-12 | Asked "Server abhi sirf restaurant ke andar chalta hai, is liye Purchaser app bazaar mein nahi chalegi jab tak system online (VPS) na ho. Filhal purchaser jane se pehle list dekhe, bazaar mein bill ki photo phone se le, aur wapas aa kar WiFi par entry kare. Theek hai?" Picked "Haan, filhal yehi (Recommended)" — option description: "VPS aane par wahi app bazaar se live chalegi." | 2026-12-11 | Plan R-101 |
| PKQ-13 | Asked "Purchaser jis dukaan se khareede woh PO ke supplier se alag ho sakti hai? Dukaan kaise likhe?" Picked "List se chune ya naam likhe (Recommended)" — option description: "List mein na ho to naam likhe; Manager baad mein list mein daal de. Store ki receiving PO ke supplier par hi rahe." | 2026-12-11 | Plan R-102 |
| PKQ-14 | Asked "Bill ki photo lazmi ho? Dukaandar bill na de to?" Picked "Lazmi; na ho to wajah (Recommended)" — option description: "'Bill nahi mila' tick aur wajah; aisi entry Manager ko alag nazar aaye." | 2026-12-11 | Plan R-103 |
| — | POS + Kitchen screens + Purchaser plan approved: "Paln k mtabiq Kam shoro kr do agr Kuch pochna Howa to poch lena" | 2026-12-10 | [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) |
| PKQ-01 (+ PKQ-17) | Not the recommendation: "Pos say jab order punch ho jay aor kitchen say serve ho jay to woh product Kam ho jay aor pucher app ma purchaser stock dekh saky aor price dekh saky ga aor ao Jo Jo purchers khreday gay woh app ma add kr day ga phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga" — a sale reduces stock; the purchaser sees stock and prices; a purchase is complete at the Store Keeper's receipt; boundary approved with these changes | 2026-12-10 | Plan B.8, B.9, B.10; ADR-0020 (update 2026-12-10); [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md) |
| PKQ-03 | Asked "Kitchen ke har department ki screen ka apna 'screen login' ho (sirf apne orders dekhe aur Tayyar dabaye; paise/manzoori ka koi kaam nahi)? Pehle faisla tha ke har bande ka apna login ho; yeh sirf in screens ke liye chhoot hogi." Picked "Haan, screen login (Recommended)" — option description: "Har Tayyar par screen ka naam record." One login per department screen, only its tickets and Ready. | 2026-12-10 | [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md) |
| PKQ-04 | Asked "Kitchen ki department screens poora din login rahen? (Abhi 30 minute bekaar rehne par logout hota hai, jo in screens ko band kar dega.)" Picked "Haan, sirf in screens ke liye (Recommended)" — option description: "Din band hone par ya Owner ke 'End session' se logout." Department screens stay logged in all day; end at day close or by the Owner's "End session". Changed 2026-12-11 by PKQ-29: no logout at day close (ADR-0023 update). | 2026-12-10 | ADR-0023 |
| PKQ-18 | Asked "Order serve hone par kis jagah ka stock kam ho?" Picked "Har department ki apni jagah" — option description: "Pizza, biryani, juice wagera ki alag alag stock jagah." Not picked: "Lower Kitchen ka (Recommended)" ("Store maal Lower Kitchen ko transfer karta hai; wahin se bikta hai."), "Seedha Store ka". The sale reduces the department's own stock location. | 2026-12-10 | Plan R-83 |
| PKQ-19 | Asked "Recipes abhi nahi bani. Shuru mein kin cheezon ka stock bikri se kam ho?" Picked "Sab items, recipe abhi banayen" — option description: "Har menu item ke saamaan ki miqdar pehle likhni hogi; trial der se." Not picked: "Pehle seedhi bikne wali (Recommended)". Recipes for every menu item now; the trial may start later. | 2026-12-10 | Plan R-84, slice RCP-1 |
| PKQ-20 | Asked "System mein 'serve ho gaya' kab mana jaye?" Picked "Department 'Tayyar' dabaye (Recommended)" — option description: "Kitchen screen par Ready dabate hi stock kam." Stock goes down when the department marks Ready. | 2026-12-10 | Plan R-85 |
| PKQ-21 | Asked "Jab bikri se stock kam hoga, to Lower Kitchen ki rozana ginti ka farq sirf zaya/kami (wastage) dikhayega. Theek hai?" Picked "Haan, theek (Recommended)" — option description: "Ek cheez do dafa nahi katay gi." The Lower Kitchen's daily count difference shows only wastage / shortage. | 2026-12-10 | Plan R-86 |
| PKQ-22 | Asked "Har department ki apni stock jagah hogi. Store se maal kaise pohanche?" Picked "Store se seedha department (Recommended)" — option description: "Store → Pizza. Ek hi entry; tel/piyaz jaise saanjhi cheezen har department ko uske hisse ke mutabiq." CONFIRMED: Store → department location directly, one entry; shared items (oil, onion) to each department by its share. DEFAULT (Master, from the recommendation): demands for the department location. | 2026-12-10 | Plan R-107 |
| PKQ-23 | Asked "Kya har department ki jagah ki ginti bhi roz ho, jaise aaj Lower Kitchen ki hoti hai?" Picked "Haan, roz din band par (Recommended)" — option description: "Bina system ka stock dekhe ginti; Manager/Owner farq final kare. Yehi farq wastage." CONFIRMED: counted daily at day close, blind; Manager / Owner finalise the difference; the difference is wastage. DEFAULT (Master, from the recommendation): who counts. | 2026-12-10 | Plan R-108, R-86 |
| PKQ-24 | Asked "Jis din department ki jagahen shuru hon, us din Lower Kitchen mein jo maal para hai uska kya karen?" Picked "Gin kar departments ko transfer (Recommended)" — option description: "Lower Kitchen ki ginti, phir har cheez us department ko jo use istemal karta hai. Purana record rahega." CONFIRMED: count the Lower Kitchen, then transfer each item to the department that uses it; old records stay. DEFAULT (Master, from the recommendation): the Lower Kitchen location is not closed; sales reduce stock from that day. | 2026-12-10 | Plan R-109 |
| PKQ-25 | Asked "Upper Kitchen jo cheezen pehle tayyar karta hai (dough, gravy, marinated chicken): recipe mein kya likha jaye?" Picked "Tayyar cheez (Recommended)" — option description: "Jaise '1 dough ball'. Upper Kitchen batch banane par saada entry kare ('20 dough ball bane') aur department ko bheje." CONFIRMED: the recipe names the prepared item (e.g. "1 dough ball"); the Upper Kitchen makes a simple entry per batch and sends it to the department (plan slice PRD-0, CONFIRMED in principle, details DEFAULT). DEFAULT (Master, from the recommendation): the prepared item is a WIP stock item; departments list raw items only for what they add themselves. | 2026-12-10 | Plan R-110, R-111, PRD-0 |
| — (WiFi) | "Customers ko WiFi nahi dete". Master's reading: customers are not given the WiFi password, so normally only staff devices join. The plain-HTTP risk acceptance is still pending | 2026-12-10 | ADR-0022 (update 2026-12-10) |
| Q-048 | Run the ERP now on one restaurant PC as server (10 PCs, one becomes server; UPS present); move to an online VPS when complete; Hostinger website hosting kept for the website | 2026-12-10 | [ADR-0022](../decisions/ADR-0022-local-server-first.md) |
| Q-047 | A transfer from a demand line is cancelled after the line's remainder was closed: "4 kg dobara khula ho" — the cancelled quantity is open again (send or close it again with a reason); the closed remainder stays closed | 2026-12-09 | ADR-0019 (update 4) |
| Q-046 | Opening stock, a plus adjustment or a stock-count gain of an approval item at a kitchen or kitchen freezer: "Sirf Owner/Manager" (other roles refused even with the permissions) | 2026-12-09 | ADR-0019 (update 3) |
| Q-044 | Notifications (P1): six first events; approvals to every authorised person at once; escalation built but off by default; short lock-screen text; approve directly from the lock screen (approver's own login on that phone, phone lock as Owner policy, audited "from notification"); WhatsApp / SMS after the pilot; 30-minute logout kept except approval phones (12 h idle, 7 days max, Owner can end) | 2026-12-09 | docs/engineering/phase-p1-notifications-design.md §15 |
| Q-043 | Recovery app collects from credit customers; rider cash is collected at the POS counter | 2026-12-09 | ADR-0020 (update) |
| Q-042 | Notifications right after kitchen demand, before the store pilot | 2026-12-09 | ADR-0020 (update) |
| Q-041 | Phone apps start as installable web apps | 2026-12-09 | ADR-0020 (update) |
| Q-040 | Local server in the restaurant + hosted server with two-way sync | 2026-12-09 | ADR-0020 (update) |
| Q-039 | Plan v2: hosted server with offline work, fastest notifications with approvals, POS + Waiter + Kitchen screen first, Purchaser app (assigned POs, no stock — changed 2026-12-10 by PKQ-01, last two prices by permission, rate / qty / shop / bill photo, advance cash), built after POS / Waiter | 2026-12-09 | [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) |
| Q-038 | No upper limit on receiving more than was sent on a transfer (permission, reason, confirmation, audit) | 2026-12-09 | ADR-0019 (update 2) |
| Q-037 | Approval items cannot be received from a supplier directly at a kitchen; received at a store, then demand | 2026-12-09 | ADR-0019 (update 2) |
| Q-036 | Kitchen demand and count details OQ-1 to OQ-11 (kitchen freezers count as kitchen, blind count, partial counts, approvals final, Store Keeper starting permissions, etc.) — all as recommended | 2026-12-09 | ADR-0019 (update) |
| Q-032 | Kitchen demand: items carry a yes/no "needs approval" setting; approval items go to a kitchen only through an approved demand, others can be sent directly | 2026-12-09 | [ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md) |
| Q-033 | Demands are created by a new Kitchen login; Manager or Owner approves | 2026-12-09 | ADR-0019 |
| Q-034 | Store sends what is available; the rest of a demand stays open | 2026-12-09 | ADR-0019 |
| Q-035 | Stock count: Store Keeper counts, Manager / Owner finalises the difference | 2026-12-09 | ADR-0019 |
| Q-031 | Stock may go below zero on transfer send and when more is received than sent; warning before saving; minus list for Owner/Manager | 2026-12-09 | [ADR-0018](../decisions/ADR-0018-negative-stock-transfers.md) |
| Q-028 | Brand names can never be changed after creation (all brands) | 2026-12-09 | [ADR-0016](../decisions/ADR-0016-owner-rules-brand-inactive-transfer-receive.md) |
| Q-029 | Inactive items and suppliers (and other inactive masters) cannot be chosen in new records | 2026-12-09 | ADR-0016 |
| Q-030 | Transfer receive: received quantity filled in automatically, plus a field the Store Keeper changes; reason when different | 2026-12-09 | ADR-0016 |
| Q-004 | Figma optional: build screens from the design system; owner approves from screenshots or the live screen | 2026-12-09 | [ADR-0014](../decisions/ADR-0014-identity-login-sessions.md) |
| Q-010 | Minimum password length 8 (owner's example); a setting | 2026-12-09 | ADR-0014 |
| Q-012 | Owner sets a temporary password, changed at next login; the Owner types it (not stored in code) | 2026-12-09 | ADR-0014 |
| Q-015 | Roles: Owner, Manager, Store Keeper | 2026-12-09 | ADR-0014 |
| Q-016 | The Owners assign permissions themselves → Phase 1B builds an Owner-editable permission matrix. The ADR-0008 vs code mismatch on UOM / Brand deactivation is settled by that matrix | 2026-12-09 | ADR-0014 |
| — | Development uses Claude only | 2026-12-08 | [2026-12-08-claude-only-development.md](../decisions/2026-12-08-claude-only-development.md) |
| — | AI Assistant removed from the ERP; `ai_audit_log` dropped | 2026-12-09 | [ADR-0013](../decisions/ADR-0013-remove-ai-layer.md) |
| — | Store (Inventory) first; Master merges after QA and review pass; team and roadmap files committed | 2026-12-09 | [2026-12-09-team-roadmap-merge-authority.md](../decisions/2026-12-09-team-roadmap-merge-authority.md) |
