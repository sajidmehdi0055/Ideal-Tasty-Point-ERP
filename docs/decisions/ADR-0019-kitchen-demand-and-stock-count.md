# ADR-0019: Kitchen demand (requisition), Kitchen login and stock count — owner decisions

Date: 2026-12-09
Status: **APPROVED (owner decisions)**; points marked DEFAULT are the Master's proposal, recorded for the owner to revise.
Source: owner answers in the Claude chat, 2026-12-09, Asia/Karachi 12:52–13:10 (question forms):
- "Kuch chezon ki demand bnti ha kuch ki ni" and "Kuch chezon ki manzoori chahiye, kuch jo har thori deer bad jati han in ki ni".
- "Kaya ays na kren k har item save krty waqt is ma setting ho k approval chahiye?" — the owner's simpler version of the Master's proposal; adopted.
- Who creates a demand: **a new Kitchen login**. Who approves: **Manager or Owner**.
- Store cannot give everything: **send what is available, the rest stays open**.
- Stock count: **Store Keeper counts, Manager / Owner finalises the difference**.
Roadmap: Phase 4A (kitchen issue / requisition, B-04 rest, INV-24) and 4C (physical count, B-06). Builds on ADR-0011 (transfers), ADR-0015 (permissions), ADR-0016, ADR-0018 (negative stock on transfers).

## D-01 Item setting "Needs approval to send to kitchen"

- One yes/no setting on every item, shown on the item form when the item is saved: **"Kitchen ko bhejne ke liye manzoori chahiye"** (English label on screen: "Needs approval before sending to a kitchen"). Default **No** for new and existing items.
- Who may change it: Owner and anyone with the item edit permission (ADR-0015 `item.edit`); every change is audited.
- **No** (everyday items: onions, tomatoes, oil, spices): the Store Keeper may send them to a kitchen directly with a transfer (as today), with or without a demand.
- **Yes** (expensive or controlled items, e.g. meat, chicken, desi ghee, dry fruit): they go to a **kitchen** location only against a demand line approved by a Manager or Owner. A direct transfer of such an item to a kitchen location is refused (`409 APPROVAL_REQUIRED`). DEFAULT: store-to-store and store-to-freezer transfers are not affected.

## D-02 Kitchen login

- New role **Kitchen** (next to Owner, Manager, Store Keeper; ADR-0014/0015). Starting permissions: create and view own kitchen's demands, view transfers coming to its kitchen, receive them. Owners can change them on the permission matrix.
- DEFAULT: each Kitchen user is linked to one kitchen location (Upper Kitchen or Lower Kitchen); their demands are always for that kitchen and they see only that kitchen's demands and incoming transfers. An Owner sets the link when creating the user.

## D-03 Demand (requisition)

- A Kitchen user (also Manager / Owner on behalf of a kitchen) creates a demand: kitchen, lines (item, quantity in base unit, optional note), optional "needed by" time. Number `REQ-000001`.
- Lines of items that **need approval** wait for a Manager or Owner to approve (whole line or a lower quantity) or reject with a reason. Lines of other items are ready at once. One demand may mix both; the ready lines can be sent without waiting.
- The Store Keeper sends a transfer **from a demand**: the transfer lines are filled from the ready / approved quantities and can be lowered. Negative stock rules of ADR-0018 apply to the send.
- **Partial:** whatever is not sent stays open on the demand line. The Store Keeper closes an open remainder with a reason, or sends more later. The kitchen receives transfers as today (ADR-0016 D-03).
- Status per demand: Open → Partly sent → Sent / Closed; Cancelled by its creator or Manager / Owner before anything is sent. Everything audited; nothing deleted.

## D-04 Stock count

- The Store Keeper (or anyone with the count permission) starts a count for one location, enters counted quantities, and submits.
- A **Manager or Owner** reviews the differences (system vs counted) and finalises; only then are adjustment entries written, each with the reason "Stock count REF". Until then nothing changes in stock. The finaliser may send the count back for recount.
- DEFAULT: the system quantity shown to the finaliser is the balance at the moment of finalising, and movements during the count are listed next to it so the difference is fair; details are designed by the Architect and shown to the owner with screenshots before the slice is merged.
- Negative balances (ADR-0018) are corrected by a count like any other difference.

## Order of work

1. Architect: data model, API contract and screens for D-01 to D-04 (docs only), checked against ADR-0011, ADR-0015, ADR-0018.
2. Build after ADR-0018 (negative stock on transfers) is merged, because both change transfers.

## Update 2026-12-09 (Asia/Karachi ~13:45): owner answers to the design questions

The Architect's design (docs/engineering/phase4-kitchen-demand-count-design.md, section 7) listed OQ-1 to OQ-11. The owner answered in the question form; every answer is the recommendation:

| OQ | Decision |
|---|---|
| OQ-1 | A freezer under a kitchen counts as that kitchen; Upper → Lower Kitchen is also "to a kitchen" (approval items need a demand). |
| OQ-2 | Switching an item's approval setting **on** applies at once to open demand lines not yet decided; switching it **off** does not release lines already waiting. |
| OQ-3 | Cancelling a transfer made from a demand makes that quantity open again on the demand. |
| OQ-4 | A short receipt in the kitchen does not reopen the demand; the kitchen makes a new demand. |
| OQ-5 | Store Keeper starts with: view demands, send from demand / close remainder, view counts, enter counts, plus what they need (view items, view locations, view transfers, send transfers). Owners can untick. |
| OQ-6 | Blind count: the counter does not see the system quantity; only the Manager / Owner finalising does. |
| OQ-7 | Cut-off: anything entered after an item was counted counts as after the count; pending receipts and transfers are entered before counting. |
| OQ-8 | Finalising is blocked for an item while stock sent to that location is still waiting to be received. |
| OQ-9 | If a count adjustment would lower a balance that is already below zero, the line goes back for recount (ADR-0018 unchanged). |
| OQ-10 | A count may cover the whole location or chosen items only; items not on the count are untouched. |
| OQ-11 | Approval and rejection are final; more need → new demand. |

Status of D-01 to D-04 DEFAULT points: D-01 store-to-store/freezer not affected (except kitchen freezers, OQ-1) and D-02 one kitchen per Kitchen user are kept; the owner did not change them.

## Update 2026-12-09 (Asia/Karachi ~14:15): security design review and two more owner answers

- Master decisions after the security design review (technical, enforcing D-01 and OQ-6): receiving more than was sent needs the new permission `transfer.receive_excess` (Owner, Manager, Store Keeper; not Kitchen); excess is refused for approval items going into a kitchen; `409 STOCK_WILL_GO_NEGATIVE` omits balances for callers without `stock.view`; transfers between a kitchen and a freezer under that same kitchen are internal (no approval), a demand may deliver to the kitchen or one of its freezers.
- **OQ-12 (owner):** a supplier delivery of an approval item may **not** be received directly at a kitchen; it is received at a store and goes to the kitchen through a demand.
- **Excess limit (owner):** no upper limit on receiving more than was sent; only people with the permission may do it, with reason and confirmation, audited and visible on the Minus stock list.

## Update 2026-12-09 (Q-046): approval items at a kitchen — opening stock, adjustments and count gains

- **Question (Q-046):** may roles other than Owner / Manager (for example a Store Keeper or Kitchen user who has been given "Enter opening stock" / "Stock adjustments" / "Finalise a count") raise the stock of an item that needs approval at a kitchen or a kitchen freezer by opening stock, a plus adjustment or a count gain? That would bring stock into a kitchen without an approved demand.
- **Owner's choice:** "Sirf Owner/Manager" — only an Owner or Manager.
- **Rule:** opening stock, an adjustment that adds stock, or a stock-count gain (a count line with a positive difference, written as an adjustment when the count is finalised) of an item with "Needs approval before sending to a kitchen" at a KITCHEN location or a FREEZER under a kitchen (the same kitchen test as OQ-1) is allowed only for the Owner and Manager roles, whatever permissions another role holds (`stock.opening`, `stock.adjust`, `count.finalise`). Refused with `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY` ("Only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer"; finalise adds the item names and `lines: [{ line_id, item_id, item_name }]`), nothing written. Adjustments and count lines that lower stock, other items and other locations are unchanged; Owner / Manager finalise as before.
- **Enforcement:** the API checks under the item locks (item rows held, so the setting cannot change before commit): opening / adjustment under the item + location lock, finalise right after the count's items are locked, before any adjustment is written. Database backstop in migration `202612090050_inventory_kitchen_demand`: a `BEFORE INSERT` trigger on `stock_movement_audit` refuses the audit row of such a movement (`OPENING` or a positive `ADJUSTMENT`, count adjustments included) when its `actor_role` is not Owner / Manager. The trigger is on the audit row because that is where the database learns the actor's role (every writer audits each movement in the same transaction; the runtime role may insert audit rows but never read them, so a check on the ledger row itself could not see the role).
- **Ledger backstops (security review of S2, same migration):** at commit, a deferred constraint trigger on `stock_movement` requires, for every `OPENING` and positive `ADJUSTMENT` (count adjustments included) of an approval item at a kitchen or kitchen freezer, an audit row whose `actor_role` is Owner or Manager, so a movement written with no audit row at all is refused too. Its function is `SECURITY DEFINER` (the runtime role may never read audit tables), owned by the migration owner, with a fixed `search_path` (the migrated schema, then `pg_temp`) and no `EXECUTE` for PUBLIC. A `RECEIPT` movement of an approval item at a kitchen or kitchen freezer is refused on insert (Q-037 on the ledger itself), and every `RECEIPT` movement must belong to a goods receipt line at commit (`RECEIPT_NOT_LINKED`).
- **Out of scope:** someone holding the runtime database credential can still write an audit row with a forged `actor_role`. The database checks catch application bugs, not stolen credentials.

## Update 2026-12-09 (Q-047): cancelling a transfer after the remainder was closed

- **Question (Q-047, from QA):** a demand line's remainder was closed, and later a transfer made from that line is cancelled. What happens to the cancelled quantity?
- **Owner's choice:** "4 kg dobara khula ho" — the cancelled quantity becomes open again on the line; the remainder that was closed stays closed.
- **Example:** approved 6, sent 4, closed 2; the transfer is cancelled → sent 0, closed 2, open 4. The Store Keeper sends the 4 again or closes it with a reason (a second close record; closed then 6).
- **Effect:** line progress (still derived, never stored) is open = allowed − sent − closed (a waiting line: requested − sent − closed); the send cap follows; a line may have several closure records (each final, each closing everything open at that moment; `closed_quantity` is their sum). A line counts as closed (no further close or decision) only while something was closed and nothing is open. The demand status follows from the lines as before (back to Partly sent or Open), and the commit-time status check uses the same rule. This refines OQ-3 for closed lines; OQ-4 (a short receipt does not reopen) is unchanged.
