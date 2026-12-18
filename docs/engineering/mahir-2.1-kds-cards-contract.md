# Mahir slice 2.1 — KDS new card design: contract

Status: build brief, 2026-12-18. Authority: ERP-ROADMAP 4a Phase 2 slice 2.1; owner's pick "Kitchen screen (KDS)" 2026-12-18 (thread "Build Mahir-style Kitchen screen (KDS)"), design `project/Kds.dc.html` in https://claude.ai/artifact/EETs8edFVSShANteTYwFgJ. Screen list: [2.1-kds-cards.md](../requirements/mahir-parity/2.1-kds-cards.md). Runs in parallel with slice 1.6 (Counter); this slice does not touch `frontend/src/features/pos` or any migration.

## 1. Scope

Frontend inside `frontend/src/features/kitchen-screen`, plus one backend read change for Q-1 (K-7). Both screens that use `KdsBoardView` change: the STATION app and `/kds` (Kitchen screens).

- K-1 Toolbar: order-type tabs with open counts (All + the five types of `features/pos/order-types.ts`, existing colours; the counts are of the list shown: open tickets, or ready tickets in Recent mode); Classic / Compact (localStorage `kds.view`, default Classic); "Recent" toggle; token box (exact match of token, table name or order number; trimmed).
- K-2 Left panel "Kul items": totals of NEW lines (quantity − cancelled) of all open, non-cancelled tickets on this board (not filtered by tab), by item + size, largest first; then "Ready (n)" list (last 10, Undo as before; region name "Ready tickets").
- K-3 Card: header in the order type colour with title and minutes; red timer when late; info row (type + table, "OT" sent time, #order, Added items, department on All, reference, waiter / covers); kitchen remark box; cancel band and Seen (unchanged); item table Sr# / Food / Qty / Status pill (Processing / Ready; tap = Ready / take back; `aria-pressed`); Use spare (unchanged).
- K-4 Footer: "Prepared · n" (whole-ticket Ready, existing call), "History" popup, "Items" popup.
- K-5 Recent mode: the grid shows the Ready tickets (store list `ready`) as cards; lines can be taken back by tapping (existing rules incl. `takeback_allowed`).
- K-7 (PKQ-107) Backend: the KDS card statement (`backend/src/pos/persistence/order-sql.ts` CARD_SELECT) adds `o.customer_name` and `app_user.display_name` of `o.taken_by` as `taken_by_name`; `KdsTicket` type and the strict `kdsTicketLiveFields` (customer_name ≤ 60 nullable, taken_by_name 1–100) carry them on the board, the ticket read and the KDS_TICKET live row. The card shows "Cust:" (when present) and "Punched:". No migration, no grant change, no phone / address / price.
- K-6 Grid: up to 5 columns on wide screens (auto-fill, min 260 px).

## 2. Not touched

Database, permissions, any other API or live type, sound, STATION login and sign-out, spare rules, `features/pos`. No new dependency.

## 3. Owner questions (asked and answered 2026-12-18)

- Q-1 (PKQ-107) Customer and cashier name on the kitchen card. Options: "Dono nahi (abhi jaisa)" (Recommended; keeps O-5) / "Customer aur cashier dono" / "Sirf cashier ka naam". **CONFIRMED: "Customer aur cashier dono"** → K-7.
- Q-2 (PKQ-108) Prepared and Served. Options: "Prepared se card Recent mein" (Recommended; no Served button) / "Mahir jaisa: Served par hate" (needs a new status in the database). **CONFIRMED: "Prepared se card Recent mein"** (as built; no Served button).

## 4. DEFAULT (Master) choices

- D-1 "Third Party" tab not shown (no such order type).
- D-2 Timer stays in minutes (the existing 15-second clock; no per-second re-render, ADR-0021).
- D-3 "Items" is a read-only popup; reprint of the kitchen slip stays at the Counter.
- D-4 Colours come from the app's existing tokens (Light and Dark); the order type colours are the Counter's (`bg-pos-type-*`, slice 1.3), so Delivery is red on both screens (the KDS draft showed it purple).
- D-5 A whole item row is the tap target (as before), the status pill shows its state; History and Items are shown also without `kds.ticket.ready` (read-only).

## 5. Tests that must keep passing

All of `frontend/src/features/kitchen-screen/__tests__` (labels updated where the visible text changed: "READY: Token 23" → "Prepared: Token 23"), the full frontend suite, typecheck, lint, build. New tests: tabs and counts, token search, Compact switch, Kul items totals, Recent mode with take back, History / Items popups.
