# 2026-12-20 — Cash control app: the one place where money leaves the restaurant

Status: Accepted (owner decision, PKQ-164). Answers Q-024.

## Source

Owner, Claude chat "App Accounts Control", 2026-12-20 (Asia/Karachi), asked how the cash control app (`sajidmehdi0055/restaurant-cash-control`, Next.js + Supabase, live) should join the ERP:

- 23:50: "Es k jorny sy erp main error aye ga. Esko hum as a cash control app bnaen gy cashier or accountant k liye alg sy or end pr erp sy jor den gy"
- A few minutes later, answering whether the ERP should still build supplier payment (4.4) and the counter expense (1.10): "Entry sari usi erp pr honi hain cash out humny es app sy control krna k pory resturent ka mtlb request hrms sy aye erp sy aye staff payment ho stock ho expenses hon sary apni apni app sy request bhjen or approval es app sy hon"
- Same answer set, to "Cash control mein naya Accountant role banaun?": "Haan, naya role banayein".

## What the cash control app is (correction of Q-024)

Q-024 described the repository as "delivery counter, live board, rider app". That was wrong. The app is the restaurant's cash control: accounts (cash drawer, banks, online wallets), Cash In, expense requests with approval and payment, supplier / staff / Dasti ledgers, per-account closing, reports. It has nothing to do with delivery or riders, so the Delivery + Rider module (ERP-ROADMAP Phase 5 row 3, docs/modules/delivery-rider/README.md) does not depend on it.

## Decision

1. **Separate now.** The cash control app keeps running as its own app, for the cashier and the Accountant, and is joined to the ERP at the end. (Master's reading, DEFAULT: until then the ERP sends it nothing and reads nothing from it, so it cannot cause errors in the ERP.)
2. **Entries stay in their own app.** Supplier bills, stock and supplier payments are written in the ERP (4.2, 4.4); the counter expense in the ERP (1.10); staff pay in HRMS.
3. **Money out is approved in the cash control app.** In the end every app sends its payment request (ERP: supplier payment, expense, stock; HRMS: staff payment) to the cash control app, and the approval happens there. Whether the payment itself is also recorded there (as the app does today) is an open point below.
4. **Joining is done at the end.** (Master's reading, DEFAULT: until then the ERP rules already decided stay in force, for example PKQ-155: the Owner approves a supplier payment in the ERP.)

## Consequences for ERP work (Master's reading, DEFAULT)

- 4.4 and 1.10 are built as planned. Their approval step must stay a separable part (one place that decides "approved"), so that at joining time it can be replaced by "request sent to cash control, waiting for its answer" without rewriting the payment itself.
- Nothing in the ERP calls the cash control app now. No shared database, no shared users.

## Open for the joining design (not decided; asked when joining starts)

- Which ERP money-out kinds send a request (supplier payment, counter expense, others), and what the ERP shows while a request waits.
- How the answer (approved, rejected, paid, from which account) comes back, whether the payment is recorded in the cash control app or in the source app, and what happens to the ERP record on rejection.
- The cash control app's Accountant role (this decision) and the ERP's Accountant role (PKQ-162) are separate roles in separate apps; whether they are the same person or login is not decided.
- Phase 10 accounting (PKQ-95 DEFAULT: full accounting in the ERP) versus cash and bank balances kept in the cash control app: which system's cash book is the record.
- The ERP runs on the restaurant LAN only (ADR-0022) and the cash control app is on the internet; the link would be the ERP server calling out, which needs internet on the server PC.
