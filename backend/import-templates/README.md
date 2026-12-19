# Import templates (ADR-0017 D-01)

One CSV file per kind. Each template here holds only the header row; copy it, fill in one record per row, and import it in **Administration → Import** (Owner only, permission `data.import`) or through `POST /api/admin/imports/preview` and `/commit` ([docs/engineering/import-contract.md](../../docs/engineering/import-contract.md)). Complete, realistic examples are in [`../demo-data/`](../demo-data/).

## File format

- CSV, **UTF-8**, comma-separated, first row = column names. In Excel: *File → Save as → "CSV UTF-8 (Comma delimited) (\*.csv)"*. A file in another encoding is refused (`IMPORT_NOT_UTF8`); a UTF-8 byte order mark (Excel adds one) is fine.
- Standard CSV quoting: a value containing a comma, a quote or a line break is written in double quotes, and a quote inside it is doubled (`"Rice, Sella"`, `"6"" pan"`). Excel does this automatically.
- Column names: exactly the template names (letter case and surrounding spaces do not matter, order does not matter). An unknown or repeated column refuses the file; a required column must be present; an optional column may be left out.
- Values: spaces around a value are ignored. A required value may not be empty. Fixed choices (`unit_type`, `type`, `location_type`, `primary_item_type`) accept any letter case (`weight` = `WEIGHT`).
- Rows whose cells are all empty are ignored. Row numbers in the preview are spreadsheet row numbers (the header is row 1).
- Limits: 5 MB, 20 000 rows and 100 columns per file. Split larger files.
- Urdu text is fine anywhere a name is expected.

## Order and references

Import in this order, one file at a time (each file is previewed and committed before the next):

1. `units` 2. `brands` 3. `suppliers` 4. `locations` 5. `items` 6. `pack_variants` 7. `opening_stock` 8. `menu_recipes` 9. `batch_recipes` 10. `menu_sizes` 11. `menu_prices`

A later file refers to records of an earlier one **by name or code, never by database id**:

| Reference | How it is matched |
|---|---|
| Unit (`base_uom`, `pack_unit`) | Unit name, letter case and surrounding spaces ignored (`kg` = `KG`) |
| Brand (`pack_variants.brand`) | Brand name, same matching |
| Location (`parent`, `opening_stock.location`) | Location name in your branch, same matching |
| Item (`item`) | Item code (`ITM-000123`) or item name, same matching. If several items share the name, use the code. |

A reference to something that does not exist, or that is **inactive**, is an error (ADR-0016: inactive records cannot be used in new records). When a name is close to an existing one, the error suggests it ("did you mean …").

## What happens to each row

| Status | Meaning | On import |
|---|---|---|
| `NEW` | Not in the database or earlier in the file | Created |
| `ALREADY_EXISTS` | The same record is already in the database (same name, letter case and surrounding spaces ignored; for pack variants the same item + brand + pack unit + size; for opening stock the same item + location) | Skipped — **never overwritten**, even if other values differ |
| `DUPLICATE_IN_FILE` | An earlier row of the same file is the same record | Skipped |
| `POSSIBLE_DUPLICATE` | The name differs from an existing record or an earlier new row only by letter case, spaces or punctuation (`Basmati-Rice` / `basmati rice`) | Created only if the Owner confirms the row; otherwise the import is refused. To skip it, delete the row and preview again |
| `ERROR` | A value is missing or wrong, or a reference is unknown or inactive; the column and the reason are shown | The whole file is refused until it is corrected |

Urdu / English versions of the same name (e.g. `Mint` and `پودینہ`) are not recognised as duplicates (INV-09); check them yourself.

Each file is imported **all or nothing**: every new row is created in one transaction, through the same rules and with the same audit records as the screens, together with one `import_batch` record (file name, SHA-256, row counts, who, when). If the data changes between preview and import, the import is refused and a new preview is needed.

## Columns

### units.csv

| Column | Required | Format |
|---|---|---|
| `name` | yes | Unit name, e.g. `KG`, `DOZEN`. Unique (letter case ignored). |
| `unit_type` | yes | `WEIGHT`, `VOLUME`, `COUNT` or `PACKAGING` |

Twelve units exist from the start: KG, GRAM, LITER, ML, PCS, PACKET, BOX, BAG, TIN, CARTON, CRATE, BOTTLE. Use those names rather than synonyms (`LITER`, not `Litre`), otherwise a second unit is created.

### brands.csv

| Column | Required | Format |
|---|---|---|
| `name` | yes | Brand name. Unique. **Cannot be changed later** (ADR-0016). `Generic / No Brand` exists from the start. |

### suppliers.csv

| Column | Required | Format |
|---|---|---|
| `name` | yes | Supplier name. Unique. |
| `contact` | no | Free text up to 500 characters (phone, address). Empty = no contact. |
| `type` | yes | `CASH` or `CREDIT` |

### locations.csv

| Column | Required | Format |
|---|---|---|
| `name` | yes | Location name, up to 200 characters, unique in your branch |
| `location_type` | yes | `STORE`, `KITCHEN` or `FREEZER` |
| `parent` | for freezers | Only for `FREEZER`, and then required: the name of an active store or kitchen that already exists or is on an **earlier** row of the same file (ADR-0008). Empty for stores and kitchens. |

### items.csv

| Column | Required | Format |
|---|---|---|
| `item_name` | yes | Item name. A name that already exists in your branch is `ALREADY_EXISTS`. The item code (`ITM-…`) is assigned automatically. |
| `primary_item_type` | yes | `RAW_MATERIAL`, `WIP_SEMI_FINISHED`, `FINISHED_SELLING_PRODUCT` or `DIRECT_PURCHASE_SALE` |
| `base_uom` | yes | Name of an active unit — the unit stock is counted in |
| `brand` | yes | Text, as on the item screen; use `Generic / No Brand` when the item has no brand. (Like the item screen, this text is not checked against the brand list; brands are linked to items through pack variants.) |

### pack_variants.csv

| Column | Required | Format |
|---|---|---|
| `item` | yes | Item code or name (see References) |
| `brand` | yes | Name of an active brand |
| `pack_unit` | yes | Name of an active unit, e.g. `BAG`, `TIN` |
| `conversion_factor` | yes | How many base units one pack holds, as a plain decimal with a dot and at most 6 decimals, greater than 0: `25`, `0.5`, `16.5`. One 25 kg bag of an item counted in KG is `25`. |

The same item, brand and pack unit may have several sizes (different factors).

### opening_stock.csv

| Column | Required | Format |
|---|---|---|
| `item` | yes | Item code or name |
| `location` | yes | Name of an active location in your branch |
| `quantity` | yes | Quantity in the item's **base unit**, decimal greater than 0, at most 6 decimals: `250`, `12.5` |

Opening stock is entered once per item and location (ADR-0008); a pair that already has it is `ALREADY_EXISTS`. A pair that already has other stock entries (e.g. a goods receipt) cannot get opening stock any more (error); correct it with a stock adjustment instead.

### menu_recipes.csv and batch_recipes.csv (Mahir slice 5.2)

Recipes are imported as **first** recipes only ([contract 3.3](../../docs/engineering/mahir-5.2-recipe-tools-contract.md)). **One row = one recipe line**; the rows of one recipe are found by their target (menu size, add-on or WIP item) and need not be next to each other. Each recipe is saved through the same rules as the recipe screen (an Owner's first recipe takes effect at once).

| Column | menu_recipes | batch_recipes | Format |
|---|---|---|---|
| `menu_item`, `size` | for a menu size | — | Menu item code or name in your branch, and the name of one of its sizes. Deal sizes are not recipe targets. |
| `addon_group`, `addon` | for an add-on | — | Add-on group name and add-on name. A row has either `menu_item` + `size` or `addon_group` + `addon`, never both. |
| `wip_item` | — | yes | Stock item code or name; an active WIP / semi-finished item |
| `output_quantity` | — | yes, first row | Output per batch in the WIP item's base unit, decimal greater than 0, at most 6 decimals |
| `extra_cost` | — | no, first row | Rupees, e.g. `150` or `150.50`; empty = 0 |
| `instructions` | — | no, first row | Text up to 2 000 characters |
| `group` | no, first row | no, first row | Name of an existing, switched-on recipe group |
| `stock_item` | yes | yes | Stock item code or name; active. A batch recipe cannot contain its own WIP item. The same item once per recipe. |
| `quantity` | yes | yes | Decimal greater than 0, at most 100 000 and 6 decimals: `0.18` |
| `unit` | no | no | Empty or the item's base unit name = base unit; otherwise the pack unit name of exactly **one** active pack of the item (if several packs use that unit, use the base unit) |
| `order_types` | no | — | Empty = all order types; else codes separated by `;`, any letter case: `DINE_IN;TAKEAWAY` (`DINE_IN`, `TAKEAWAY`, `DELIVERY`, `MARKET_DELIVERY`, `CAR_SERVICE`) |
| `waste_pct` | — | no | Waste % `0` … `99.99`, at most 2 decimals; empty = 0 |

"First row" columns are written on the recipe's first row; on its later rows leave them empty or write the same value. At most 40 lines per recipe. A recipe with any error marks all its rows `ERROR` ("Recipe has errors in row N"). A target that already has a recipe in force or waiting for approval is `ALREADY_EXISTS` (all its rows; never overwritten: change it on the recipe screen). A recipe without stock ("uses no stock") is entered on the screen only. `DUPLICATE_IN_FILE` and `POSSIBLE_DUPLICATE` are not used for recipes. If a save is refused at import (e.g. two batch recipes of the file containing each other), nothing is imported (`IMPORT_ROW_FAILED` with the recipe's first row).

### menu_sizes.csv and menu_prices.csv (Mahir slice 3.7)

These two kinds **change existing** menu sizes and prices; they never create a record ([contract I-1](../../docs/engineering/mahir-3.7-menu-export-import-contract.md)). The easiest file is the menu export itself (Menu setup → Export): download *Items* (or *Add-ons*), change cells in Excel, save as CSV UTF-8 and import it back. The rows get `UPDATE` (something changes), `UNCHANGED` or `ERROR`.

| Kind | A row is | It changes | Required columns |
|---|---|---|---|
| `menu_sizes` | a size: item `code` + `size` name (columns of the Items export) | `size_name_ur`, `variant` (variant name; empty = none), `size_active` (`true` / `false`), `price` | `code`, `size` |
| `menu_prices` | a size (`code` + `size`) or an add-on (`group` + `addon`; columns of the Add-ons export) | `price` only | `price` |

- Every other column of the export may stay as exported or be empty; a changed value there is an error (change it on the menu screen).
- An item without a code cannot be updated: give it a code on the menu screen and export again.
- Empty `price` or `size_active` = not changed. The same size or add-on twice in a file is an error.
- A price change needs the permission `menu.price`, a size change `menu.manage` (the Owner has both). The whole file is saved as one menu change (every Counter updates once); prices go to the price history marked as an import.
