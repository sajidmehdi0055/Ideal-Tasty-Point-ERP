# 2026-12-15 — Purchaser module (PUR-1, PUR-2) removed, tables dropped

Status: CONFIRMED by the owner, 2026-12-15 (PKQ-86).

## Owner's words

Project thread "Remove purchaser module and clean code", 2026-12-15 20:16 UTC (member Anas, on the owner's behalf, as earlier answers):
"purcher ka module delet kr do filhal k liay mokaml tor pr us ka tamama code aor screens delet kr k dobara code ko dekho debug kro aor duplecate code ko theike kro".

Decision card (PKQ-86) "Purchaser module kis tarah hatayein?", 20:17 UTC. Options: "Code hatao, DB tables rehne do" (Recommended), "Sirf band karo (switch off)", "Sab kuch, tables bhi delete". Picked **"Sab kuch, tables bhi delete"** — card text: "Code ke saath database tables aur purchaser ka saara data bhi hamesha ke liye khatam. Wapas lana mushkil."

## What this means

- All Purchaser code, routes, screens, permissions, live types, notifications, bill-photo storage and deploy photo folders are removed (PUR-1 and PUR-2; pur-1-contract.md, pur-2-contract.md are history only).
- Migration `202612220010_remove_purchaser` (first numbered 202612210010; renumbered when main brought POS-6's `202612210010_inventory_stock_from_sales`, so it runs after POS-6) drops every `purchaser_*` table (and its data), the two Inventory read functions made for the Purchaser, the PO purchaser-assignment columns, `purchase_order.live_version`, `data_change.user_id`, and the purchaser permission grants. This is a destructive data operation approved by the owner under guardrail 7 for this concrete scope. Running it on `erp_local` or any real-data database still needs the owner's separate approval, after a backup (nightly backup / `pg_dump`). Recovery: restore that backup; Down recreates the objects empty only.
- Kept (DEFAULT, Master): `item_master.name_ur` (general item field); PURCHASER stays in shared DB value lists (lists are only widened) and existing PURCHASER users can sign in but have no permissions and no screens, and the role can no longer be given; POS `pos_cash_entry` rows written by drawer advances stay as ordinary CASH_OUT money history; PO audit, outbox and notification history stay.
- Cashier gives cash to a purchaser with the normal POS Cash out; Store Keeper receives goods as before PUR-1.
- Plan order (Part C): PUR-1 / PUR-2 leave the plan for now; a purchaser app returns only with a new plan and owner approval.
