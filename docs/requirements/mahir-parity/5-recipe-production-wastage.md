# Phase 5 — Recipe, production, wastage: Mahir screen list and slice split

Source: read-only review of Mahir RMS (2026-12-17; analysis doc "Mahir RMS ka screen-by-screen analysis" section 4a, https://claude.ai/artifact/8eCyjD8BbgrMgob1enXbzT; module inventory rows 9 and 10 in [README.md](README.md)). Features only; no Mahir text, images or data copied. Approved scope: ERP-ROADMAP section 4a, Phase 5 ("Order-type recipe lines (packing); recipe groups, copy, scale, import; batch waste % and unit cost; production types; wastage; expiry labels. Owner recipe approval kept (PKQ-89); stock reduced on Ready (PKQ-100)").

Status: screen list (step 1) and design (step 2): artifact https://claude.ai/artifact/3ADmbiDJZ6ZJo3GAvhK3i6, copy in `docs/design/mahir-5/`. Becomes requirements after the owner's review (step 3). Questions for the owner are in the last section; nothing is built before he says start.

## What we already have (reuse, do not duplicate)

- RCP-1: recipe per menu size and add-on, lines in base unit or pack, versions, Owner approval of changes (PKQ-26, kept by PKQ-89), "Copy from…" with a multiplier, cost preview from the last purchase rate, "no recipe" list.
- PRD-0: Upper Kitchen batch entry of a WIP item ("20 dough ball bane", `PRODUCTION_OUTPUT`) and its reversal; no raw-material deduction (R-111: the daily count covers it).
- POS-6: stock reduced at Ready by the recipe in force (PKQ-100); spares on cancel; "Sold without recipe"; Sales usage report.
- POS-5: spare marked Wasted by a Manager (cancelled food; no stock movement, it was already deducted at Ready).
- Daily blind counts of each location; the difference is treated as wastage / shortage (PKQ-21, PKQ-23).

## Mahir screen list

| Mahir element | What it does | Ours now | Slice |
|---|---|---|---|
| Food recipe line "Allowed Order Types" / third party | A line is used only for some order types, e.g. Biryani box only on Take-Away and Delivery (packing) | Every line on every order type | 5.1 |
| Recipe groups (per branch) | Recipes grouped (e.g. Biryani, Pizza) for lists and filters | List by menu category only | 5.2 |
| Copy recipe from another recipe | Start from an existing recipe | "Copy from…" (size / add-on) with multiplier | 5.2 (extend to any recipe, incl. batch recipes) |
| Scale % | Change every quantity by a percent | Multiplier only while copying | 5.2 |
| Recipe import (Excel) | Many recipes at once | Not built (PKQ-75: screen entry) | 5.2 (reuse the data-import module, ADR-0017) |
| Batch recipe (semi-finished): ingredient, qty, waste %, price; total output, extra cost, unit cost, instructions; recipe inside recipe | How much raw goes into one batch of a WIP item (Biryani batch, pizza dough, raita) | Not built; WIP batch entry only | 5.3 |
| Unit cost of a batch | Cost of one unit of output | Cost preview from last purchase rate (menu recipes) | 5.3 shows the preview; real average cost comes with Phase 4 |
| Production: store, department, raw production; product, qty, ingredients, total cost, Finalize | Making a batch: draft → finalize; raw goes down, output goes up | WIP batch entry (output only) and reversal | 5.4 (extends PRD-0) |
| Backflush | Raw deducted automatically from the batch recipe | Not done (R-111) | 5.4 — owner question Q-A |
| Ingredient wastage | Raw item thrown away at a location, with reason | Only via count difference | 5.5 |
| Department wastage | Wastage entered per department location | Only via count difference | 5.5 |
| Food wastage | A made menu item thrown away; raw reduced by its recipe | Spare marked Wasted (cancelled food only) | 5.5 |
| Wastage reports | List and totals by date, location, item, reason | — | 5.5 (value in Rs when Phase 4 average cost exists) |
| Expiry labels | Print a label for a made batch: item, made at, use before, batch no. | — | 5.6 — owner question Q-C |

Kept ours (owner): Owner approval of recipe changes (PKQ-89, also for batch recipes — DEFAULT (Master)); stock reduced at Ready, not at day close (PKQ-100); cancelled food is a spare, not wastage (PKQ-68, PKQ-69).

## Slice split (proposal)

| Slice | What is built | Touches |
|---|---|---|
| 5.1 Packing by order type | Each recipe line: "All order types" (default, so every existing recipe keeps working) or a chosen set of order types; Ready deducts only lines that fit the order's type | Recipe line table, recipe editor, POS-6 deduction |
| 5.2 Recipe tools | Recipe groups; scale %; copy from any recipe; Excel import through the data-import module | Recipes list / editor, data import |
| 5.3 Batch recipe | Recipe for a WIP item: lines with waste %, output quantity and unit, extra cost, instructions, a WIP line may use another batch recipe; same versions and Owner approval | New tables beside menu recipes; recipe screens |
| 5.4 Production | Production entry with type (Store / Department / Raw), draft → Finalize; quantity entered as "how much to make" (kg / ball), ingredients scaled from the one batch recipe (e.g. 6 kg from an 8 kg recipe = 75%), quick-size buttons, actual quantities and actual output editable before Finalize (Master proposal 2026-12-18, owner discussing Q-A); output up; raw down by the batch recipe (if Q-A yes); reversal kept | Extends PRD-0 batch entry |
| 5.5 Wastage | Wastage entry: ingredient (raw / WIP item at a location) and food (menu item size, raw down by its recipe); reason list; approval as Q-B; wastage list and report | New ledger type `WASTAGE`; new screens |
| 5.6 Expiry labels | Shelf life on a WIP / finished item (hours or days); label print after production (item, Urdu name, made at, use before, batch no., quantity) | Item form field; print page |

Order: 5.1 → 5.3 → 5.4 → 5.5 → 5.2 → 5.6 (packing and production change stock the most, so first; tools and labels are small).

## Collisions with other chats

- Phase 4 (Stock / purchase) owns ingredients, average cost, adjustment reasons and closing inventory. Phase 5 only reads the cost; until Phase 4 lands, cost shows the last purchase rate (as RCP-1 does). Wastage is its own ledger type, not an adjustment reason, so it does not collide with Phase 4's adjustment reasons; the reason lists stay separate (to be checked with the Phase 4 chat at contract time). **Replaced by PKQ-313 (2026-12-31): recipe, production and wastage cost now uses the average rate, else the default price.** [Contract](../../engineering/fix-average-cost-and-item-list-contract.md)
- Shared files expected to conflict mechanically: `runtime-grants.sql`, generated DATABASE.md / ERROR-CODES.md, migration-list tests. Migrations are numbered above main's highest at merge time.

## Owner questions (to ask with the design)

- **Q-A (PKQ-110) Production par kacha maal kam ho?** ANSWERED 2026-12-18: the member Anas asked first how partial batches work ("biryani ka ek batch 8 kilo ka, ek 12 kilo ka, hamne 6 kilo pakani hai"); the Master proposed "how much to make" scaled from one batch recipe plus quick-size buttons; he replied (Hindi script, transliterated) "dono cheezen daal sakte hain, misaal ke taur par recipe ya phir manual saamaan ke biryani ban jaye, us mein manual daalne ke liye woh poora khana khul jayega ke is mein kya kya cheezen daalni hain. Woh us ki jo qeemat hogi us ke hisaab se ham phir store ka maal count karenge." **CONFIRMED**: Finalize reduces raw stock; two modes — from the batch recipe (scaled to the quantity to make) or manual (full ingredient list typed by the kitchen); stock and cost follow what was entered. Card closed as option (a). Original question: (a) Haan, batch recipe ke hisaab se Finalize par kam ho (Recommended) — ginti ka farq sirf asli zaya dikhaye ga; (b) Nahi, jaisa abhi: sirf tayyar cheez barhe, kacha maal ginti se.
- **Q-B (PKQ-111)** ANSWERED 2026-12-18 11:50 UTC: the member Anas picked "Kitchen likhe, Manager manzoor kare" on the card — "Kitchen ya Store wastage likhe; Manager ya Owner manzoor kare tab stock kam ho." **CONFIRMED**. Original question: Wastage kaun likhe, manzoori?** (a) Kitchen / Store likhe, Manager ya Owner manzoor kare tab stock kam ho (Recommended); (b) Likhte hi stock kam, Manager ko list mein nazar aaye.
- **Q-C (PKQ-112)** ANSWERED 2026-12-18, Anas (Hindi script, transliterated): "label printer ki hamein zaroorat nahi hai filhaal. Agar zaroorat hui to woh daal lenge. Label printer tum setting mein rakh dena, on karna hua kar lenge, off karna hua kar lenge." **CONFIRMED**: expiry label behind a setting, default OFF; no label printer now. Card withdrawn. Same message asked which stores the three production types meant; Master: one Production screen with "Jagah" (Store or any kitchen) and mode Recipe / Manual, no Store / Department / Raw types (DEFAULT (Master), told to the owner; raw cutting is done in Manual mode). Original question: Expiry label kis printer par?** (a) Abhi wale receipt printer par chhota label (Recommended); (b) Alag sticker / label printer (khareedna hoga).

Everything else above is DEFAULT (Master) until the owner reviews the design.
