# Mahir 11.2: All settings, one place (frontend only)

Authority: owner, chat "11", 2026-12-30: order of Phase 11, the list of settings (PKQ-270), LAN printers (PKQ-271), design OK "ok" 02:56 (PKQ-272). Design: https://claude.ai/artifact/YNgndZ3BnqoKkaoiDGJ292, copy in `docs/design/mahir-11.2/`. Screen list: `docs/requirements/mahir-parity/11-staff-settings.md`.
Module: app frontend (new `features/settings`). Review: one combined QA + Security (display only; no money rule, permission or stored value changes).

## Built
1. `/settings` "All settings": seven groups of links to the screens that own today's settings, with a search on name, note, other words and group. No request, no copy of a setting.
2. An entry shows only when `navSectionsFor` offers its screen to the user and the user holds the part's own permission (POS setup tabs: `POS_TABS`; Catalog Settings tabs: the tab's view code; daily count list: `keepsDailyList`). The screens and the server keep their own checks.
3. `/settings/this-computer`: the two print switches (same stored values as the ticks in the Pay and Rider out windows; shown with `pos.order.view`), the theme (same as the header), a link to Phone notifications.
4. A link opens the right place: `/pos/billing#tax | #receipt-text | #payment-methods | #expense-heads`, `/pos-setup/counters#car-service` (`lib/use-hash-section.ts`), Delivery setup's Areas tab and Catalog Settings' tab by link state.
5. Menu (after Side Menu 1, main 2350fe05): "All settings", first in the category "Settings". `offeredWith` shows it when the menu offers the user another entry of that category, so no permission list is repeated and the Accountant's menu (4.4, 10.1) stays as it is; never to a Kitchen or station login, never a start screen. A Cashier without a setup screen does not get it (the print ticks are in his own windows). Page paths in `breadcrumbs.ts`.

## Must not
No API, DB, migration, permission or dependency change. No rule, value or handler of Billing setup, Counters or Delivery setup changes (only section ids, scroll and the first tab).

## Left out on purpose
- Paper width 80 / 58 mm, printer list: 11.4. Restaurant details: 11.8. Tax rates, bill number, FBR: 11.3.

## Done when
Typecheck, lint, tests and build pass; the built screens compared with the design; independent PASS on the exact commit.
