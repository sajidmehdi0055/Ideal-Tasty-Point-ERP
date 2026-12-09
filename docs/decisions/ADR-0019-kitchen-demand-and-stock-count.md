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
