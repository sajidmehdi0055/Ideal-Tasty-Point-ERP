# Mahir slice 3.3 — Add-ons studio (group rules, link to many items): contract

Status: **Approved for build** — owner OK of the Phase 3 design 2026-12-18 (PKQ-109). Design: "Menu setup design (Phase 3)" artboard "3.3 Add-ons studio + 3.4 Food timing" (https://claude.ai/artifact/8rrYQWkmxmL3CUhu3FSx8G).
Screen list: [docs/requirements/mahir-parity/3-menu.md](../requirements/mahir-parity/3-menu.md) row "Add-ons Studio".
Branch: `feat/mahir-3-menu`. Module: POS menu setup + one cart rule. The cart rule decides which paid add-ons may be on a line (what is charged), so it is treated as a **money change**: two separate reviewers.

## 1. What is built

D-1 **Group rules** on `menu_addon_group`: `min_select smallint NOT NULL DEFAULT 0 CHECK (0–9)`, `max_select smallint NULL CHECK (1–20)` (NULL = no limit, today's behaviour), CHECK `max_select IS NULL OR max_select >= min_select`, and min ≤ number of the group's add-ons is checked by the service on save (a warning if active add-ons are fewer than min; the Counter then cannot satisfy it — the service refuses min greater than the group's active add-on count). "Must choose" = `min_select ≥ 1` (no separate column). Editing the rules needs `menu.manage`, raises the menu version, writes `menu_audit` (ADDON_GROUP). Defaults keep every existing group exactly as today (0 / no limit).
D-2 **Add-ons studio page** (menu setup, tab "Add-ons studio"; view `menu.view`, change `menu.manage`): left the group list with its rule text ("0 se 3 · ikhtiyari", "1 · lazmi"); right the selected group's rules (Kam se kam, Zyada se zyada, Lazmi chunna) and "Kin items par": a tick list of active ITEMs (search; "Poori category" ticks every item of a category; deals cannot take add-on groups, as today). One Save writes the rules and the item links in one request (one version raise, one audit row per changed link set). Links reuse `menu_item_addon_group` (switch on / off; never deleted); the item form's add-on section stays and shows the same links (no second linking code: the item form and the studio call the same backend service).
D-3 **Counter**: the item window (and a deal part's add-on choice) shows each group with its rule; a group with min ≥ 1 is marked "lazmi"; "Add to cart" is disabled until every group's count is within min / max; picking beyond max is prevented. The server checks the same rule on every send / add-items / draft send (`ADDON_RULE_BROKEN` 409 with line, part and group) — the menu snapshot used by the cart already reads add-on groups; extend it with min / max. Old orders and drafts made before the rule are re-checked only when sent (a held draft that now breaks a rule asks the cashier to fix it).
D-4 No change to add-on prices, to how add-ons are charged, to receipts, KDS or reports.

## 2. Not touched

Add-on prices and price history, deal pricing (3.2), discounts, cancellations, payments, stock / recipes (an add-on recipe stays as in RCP-1).

## 3. Migration

`202612310020_addon_group_rules.sql` (number above main's highest at merge time): two columns + checks on `menu_addon_group`; runtime grants (INSERT / UPDATE of the two columns). Down refuses once any group has min > 0 or a max set.

## 4. Tests

Backend: rules on create / edit (limits, min > active add-ons refused, audit, version, permission); studio save (rules + links in one request, branch isolation, deals refused, inactive items refused); cart / send / add-items / deal part: under min, over max, within → ok, `ADDON_RULE_BROKEN`; existing groups unchanged. Frontend: studio page (list, rule text, ticks, category tick, save body, read-only with menu.view), Counter item window (lazmi mark, disabled Add until satisfied, max stop), deal part add-ons, held draft breaking a rule. Old: full suites both sides, typecheck, lint, build, migration up → down → up.

## 5. DEFAULTS (Master)

Limits 0–9 (min) and 1–20 (max); "lazmi" = min ≥ 1; rules apply per line (per deal part piece for deals); one price per add-on as today.
