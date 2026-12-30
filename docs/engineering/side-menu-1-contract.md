# UI-MENU-001: the side menu in main and sub categories

Frontend only. Design (owner OK 2026-12-30, PKQ-350): https://claude.ai/artifact/WorKRSPy1ya5nDMVtXCLtL, copy in `docs/design/side-menu-1/`. Module: shared shell. No API, migration, permission or address change.

## 1. What is built

1. **Two levels.** Eleven main categories in this order: Dashboard, POS, Delivery, Customers, Sale reports, Purchase, Store, Kitchen & recipes, Accounting, Settings, Users. All 71 entries of the old menu are in exactly one of them (`nav-items.ts`). Purchases & Rates and Repeating orders, not named in the owner's list, are in Purchase.
2. **One category open at a time.** The page's category is open at first, and opens again when the page moves to another category. Otherwise the menu keeps what the user opened or closed, also after the menu itself was closed, on the peek, the pinned menu and the phone drawer alike (PKQ-353, `useOpenCategory`). Pressing the open one closes it. The pinned menu scrolls the page's own entry into sight; the peek never scrolls by itself and the drawer starts at the top. Nothing about it is stored on the device (the old `itp-erp:sidebar-collapsed-groups` key is no longer read).
3. **A category with one entry for this user is a direct link** with the entry's own name and the category's icon.
4. **Rail (closed menu): one icon per category.** Pressing it opens the menu on that category. Resting the mouse on the rail (150 ms, as before) opens the menu as the user left it, not on the icon under the pointer (PKQ-353). The peek then covers the icons, so a click in the rail's strip still means the icon that was there, never the entry that lies there now: for `PEEK_CLICK_GUARD_MS`, and later too while the pointer has not moved; leaving the strip ends it. A press on an icon stops the hover timer, and a double click leaves the category open. Touch rows are 44px.
5. **Counts:** a closed category and its rail icon show the counts of their entries together; open, each entry shows its own.
6. **Only the page's own entry is marked** (`navPathFor`, longest address). Before, Counter was marked as well on every `/pos/...` page.
7. **Start screen:** `HomeRedirect` uses `LANDING_ORDER`, the old menu's order, not the order of the menu. A new screen may be left out of it; it then comes last.
8. **Names in English** (PKQ-351): the menu, the title and path at the top of the page, POS setup tabs, and the same names where screens use them (page titles, links, "You don't have access to ..."). The path starts with the menu's category, POS setup's own pages included (PKQ-352). "Khata" stays where it means one account. Messages that said "Administration → ..." or "Stock → ..." name the new place.

| Before | Now | Before | Now |
|---|---|---|---|
| Hall abhi | Hall status | Hath se entry | Manual entries |
| Shikayatein | Complaints | Khata (ledger) | Ledger |
| Din ka pack | Daily pack | Khaton ki list | Chart of accounts |
| Category aur department | Category & department | Saal aur mahine | Years & months |
| Ghante ke hisaab se | Hourly sales | Groups aur levels | Groups & levels |
| Kitchen aur delivery ka waqt | Kitchen & delivery time | Waqt ki hadein | Time limits |
| Abhi bhejna hai | Items to send | Recipe mein kahan | Where used |
| Department ka stock | Department stock | Nayi ginti / Roz ginne wali list | New count / Daily count list |
| Din ka hisaab | Daily reconciliation | Naya adjustment | New adjustment |
| Adjustment ki wajahein | Adjustment reasons | Nayi booking / Booking badlein | New booking / Edit booking |
| Farq ki wajahein | Variance reasons | Nayi shikayat | New complaint |

## 2. Not touched

`Header.tsx`; the Roman Urdu text inside the screens other than these names; names in backend messages and in the permission list; an Urdu version (later, owner).

## 3. Acceptance

- Every entry of the old menu once; for any set of permissions and role the same entries and the same start screen as main 2ca68056.
- The rules of section 1 on desktop, touch tablet and phone; light and dark.
- `HomeRedirect`, `Sidebar`, `AppShell`, `nav-items` tests and the full frontend suite pass.

A new screen: add its entry to a category here, and its line in `breadcrumbs.ts` starting with that category (`nav-items.test.ts` checks it).

## 4. Review

Combined QA + Security review of 7068d4dc (independent agent, same provider): PASS WITH NOTES, 210 files / 2695 tests green, same entries and start screen as main in about 275,000 permission sets. Four MINOR, all fixed in the next commit: entry out of sight in a long menu, drawer kept the last category, Ledger page titles, path of POS setup's pages. Open NOTE: in a window lower than about 560px some rail icons are below the edge; the panel reaches every category.
