# Mahir parity, Phase 11: staff and settings, screen list

Seen in the owner's Mahir account on 2026-12-30, look only; field names and on / off states, no values, no pictures in the repository. Not seen yet: Staff, Notification templates.

| Mahir | What it holds | Ours today | Slice |
|---|---|---|---|
| Settings, 30 tabs | Business, Branch, Rider, Accounts, Vouchers, Payment options, Printer, Tax, Product, Contact, Sale, POS (over 200 fields), Enter press, Tablet, Register, Cashier, Purchaser, Purchases, Dashboard, System, Prefixes, Email, SMS, POS style, Custom labels, Show / hide columns, POS input fields, Modules, Optional setting, Reward points | Settings on their module's own screen; 11.2 gathers the links | 11.2 |
| Printers | List: title, type, path, IP, connection, backup printer; kitchen departments, counters, delivery and waiters each have one. Settings: printer per order type, forwarded copies, logo, second language, automatic bill per order type (all off), cash drawer on payment (on) | Browser print to the PC's default printer | 11.4 |
| Invoice scheme | Name, prefix, start number, digits, default; a separate token scheme. The default has no prefix | Fixed running number | 11.3 |
| Tax rates | List (empty in the owner's account) | One rate | 11.3 |
| FBR (System, Branch tabs) | NTN, POS id, code, sync per payment and order type (all off) | None | 11.3 |
| My profile | Default order type, page, receipt printer, POS page, waiter; may print | Password, theme, phone notifications | 11.6 |
| Branch tab | Name, code, phone, city, logo, print header and footer | Bill header and footer text | 11.8 |
| WhatsApp, SMS, email | Provider keys, message templates | None | 11.7, design only |

Not built by the owner's word (PKQ-270): service charges, rounding of the bill, a time limit for cancelling an item.

## 11.1 Audit screens (seen 2026-12-30, look only)

| Mahir | What it holds | Ours |
|---|---|---|
| Activity | Quick dates and range; filters person, action (added, changed, deleted, printed, saved), source (web, POS, KDS, apps), text; 19 modules with counts; counts of actions, people, deletions; one line per action, a click opens the details; Excel, PDF | Audit tables of every module are written; only "Menu changes" has a screen. 11.1 builds one "Activity" screen over them |
| Order trail (link on Activity) | Life of one order | The order's history exists (`GET /api/pos/orders/:id/history`); 11.1 adds a page to look it up by number |
| Customer Order Audit | Checks each order's sale and payment entry in the accounts | Not in 11.1: needs the accounting entries of 10.3; proposed to chat 10 |
| Activity Log | Older list: date, action, subject, by, changes; tabs for transactions and POS orders | Covered by Activity |
| Day Close Log | Day closes: date, status, by, shift, registers, consumption | A section of Activity; the figures are in the Z-report and Registers |
