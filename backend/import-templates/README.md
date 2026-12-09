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

1. `units` 2. `brands` 3. `suppliers` 4. `locations` 5. `items` 6. `pack_variants` 7. `opening_stock`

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
