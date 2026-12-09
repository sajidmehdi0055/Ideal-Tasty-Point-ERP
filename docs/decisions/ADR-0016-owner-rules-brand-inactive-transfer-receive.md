# ADR-0016: Brand names fixed, inactive masters blocked in new records, transfer receive form

Date: 2026-12-09
Status: **APPROVED** — owner answers to Q-028, Q-029 and Q-030 in the Claude chat, 2026-12-09.
Scope: Inventory (S-02 brands, S-03 purchase records, S-02 pack variants, S-04 opening stock, S-07 transfer receive screen). Supersedes the parts of ADR-0007 and the S-03 rules named below.

## Owner answers (2026-12-09, Roman Urdu, quoted)

1. Q-028: "brand name ni chang kia ja saky phir reports ma issues bnay ga" — a brand's name cannot be changed, otherwise reports will have problems.
2. Q-029: "band item aor supplyer na chunay ja sakeen" — inactive items and suppliers cannot be chosen.
3. Q-030: "received ma auto fill aa jay magr sath he ik Khana ho jiss ma store keeper khod entry kry kbi cheez zyda ya Kam received Hoti ha is liay" — the received quantity is filled in automatically, but next to it there is a field where the Store Keeper enters the quantity himself, because sometimes more or less arrives.

## Decisions

### D-01 Brand names are fixed (all brands)

- A brand's name is set when the brand is created and can never be changed afterwards (applies to every brand, including "Generic / No Brand"). `PATCH /api/inventory/brands/:id` with a `name` different from the stored name answers **409 `BRAND_NAME_LOCKED`**; sending the same name is not a change.
- Active / inactive status can still be changed by users with `brand.manage` (the owner did not restrict it; whether "Generic / No Brand" may be deactivated stays open, Q-028 remainder).
- A misspelt brand is corrected by creating the correct brand and deactivating the wrong one.
- The UI shows the name read-only in the edit dialog with a short explanation.

### D-02 Inactive masters cannot be chosen in new records

- No **new** record may use an inactive item, supplier, brand, pack variant, unit (as pack unit) or location. This already held for purchase orders (ADR-0010 A-02), goods receipts (ADR-0009 A-02) and new transfers (ADR-0011 A-02). It now also holds for: new **purchase records** (supplier, pack variant and its item), new **pack variants** (item, brand, pack unit), and **opening stock** (item, location). The answer is 409 with the existing codes (`ITEM_INACTIVE`, `SUPPLIER_INACTIVE`, `PACK_VARIANT_INACTIVE`, `LOCATION_INACTIVE`) and new `BRAND_INACTIVE`, `UOM_INACTIVE` where needed.
- Not changed: history and existing records; receiving or cancelling a transfer already in transit (ADR-0011 A-02); **stock adjustments**, which already refuse an inactive item or location (they share the opening-stock check; found by the backend agent on 2026-12-09, consistent with the owner's rule). Items cannot yet be deactivated in the app (item archive is Phase 4D, B-08); when that exists, correcting stock on an inactive item will be decided with it.
- Pickers in the UI list active records only.

### D-03 Transfer receive form

- Each line shows the **Sent** quantity (filled in automatically, read-only), a **Received** field that starts filled with the sent quantity and that the receiver changes when the count differs, the **Difference**, and a **Reason** that is required whenever the difference is not zero.
- The rule "received ≤ sent" (ADR-0011 A-04) is unchanged for now. Receiving **more** than was sent is a new business rule and is asked as Q-031; until it is answered, a larger number is refused with a clear message pointing the receiver to a stock adjustment.

## Not changed

Every other rule of ADR-0007 to ADR-0011.
