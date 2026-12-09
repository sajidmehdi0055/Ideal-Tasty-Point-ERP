# ADR-0018: Negative stock on transfers (Q-031)

Date: 2026-12-09
Status: **APPROVED** by the owner in the Claude chat, 2026-12-09 (Asia/Karachi 12:31): "Meray khayal ma woh minus ma chala jay … agr store waly ne stock update na kia ho to bad ma jb update kry to khod he adjust ho saky", then in the question form: minus allowed on **transfer send and on receiving more than was sent**; **warning before saving**; **a minus list for Owner/Manager**. A mandatory reason for going minus was offered and not chosen.
Changes: ADR-0008 D-04 (balance never below zero) for the two transfer cases only; ADR-0011 A-04 (received ≤ sent); ADR-0016 D-03 (excess refused until Q-031). Partially closes B-05 (general negative stock) for transfers.

## Why

A store keeper may physically send or hand over goods before the matching goods receipt is entered. The system must not stop the kitchen from working; the store's balance goes below zero, and when the receipt is entered later the balance comes back automatically. The minus balance stays visible so it is not forgotten.

## D-01 Where a balance may go below zero

- **Transfer send** (`TRANSFER_OUT` at the source): allowed even when the source balance is lower than the quantity sent.
- **Receiving more than was sent**: the receiver enters the actual quantity. The extra (received − sent) is taken out of the **sending location** at the moment of receiving with a new ledger type `TRANSFER_EXCESS_OUT` (negative, source), linked to the transfer line; the destination gets `TRANSFER_IN` for the full received quantity. The reason (ADR-0016 D-03: required when the difference is not zero) is stored on the line. The source may go below zero through this.
- **Everywhere else the rule stays**: opening stock, negative adjustments and any other outgoing movement may not take a balance below zero, and may not take an already negative balance lower. Positive movements (receipt, adjustment +, transfer in, transfer return) are always allowed and bring a negative balance back up.
- A transfer may only be sent from a location where the item already has a ledger entry (opening or receipt); otherwise `409 NO_STOCK_RECORD` ("Enter opening stock for this item at this location first"), because opening stock must remain the first entry (ADR-0008 D-03).
- A location or item with a non-zero balance (negative included) counts as "holding stock" wherever that matters (e.g. deactivation rules).

## D-02 Warning before saving

- Send and receive answer `409 STOCK_WILL_GO_NEGATIVE` with the affected lines (item, location, current balance, balance after) when a line would leave a balance below zero and the request does not carry `confirmNegative: true`. Nothing is written.
- The screen shows the warning ("Store mein stock minus ho jayega …" in plain English on screen, with the numbers) and the user can go back or save anyway; saving resends with `confirmNegative: true`.
- The confirmation is recorded in the transfer's audit row (who confirmed, which lines, balances after).
- The final guard stays in the database trigger: it permits a negative result only for `TRANSFER_OUT` and `TRANSFER_EXCESS_OUT`.

## D-03 Minus list

- New permission `stock.negative.view` ("See items below zero"), default roles **Owner and Manager** (Owners can change it, ADR-0015); requires `stock.view` (or the existing stock-balance view code).
- `GET /api/stock/negative-balances`: every item + location in the branch with a balance below zero, with the date it went below zero and the last movement. Screen "Minus stock" under Stock, numbers in red. Normal stock lists also show negative balances in red.

## Not in this ADR

Negative stock for sales, production or recipe consumption (later phases), automatic correction entries, valuation of negative stock.

## Update 2026-12-09 (security design review, ADR-0019 S1)

- Receiving more than was sent needs the permission `transfer.receive_excess` ("Receive more than was sent", requires `transfer.receive`); without it the receive answers `403 EXCESS_NOT_ALLOWED` and nothing is written. Defaults: Owner always; Manager yes; Store Keeper yes wherever it already holds `transfer.receive` (a code is never seeded without its requirement), and when an Owner later ticks "Receive a transfer" for a role on Roles & permissions (Manager or Store Keeper), "Receive more than was sent" is ticked with it (pre-selected; the Owner can untick it before saving); Kitchen no (not pre-ticked; the matrix notes it is not meant for Kitchen users, though an Owner may still give it). No upper limit on the excess (owner, Q-038). For an item that needs approval going into a kitchen, excess is refused for everyone (ADR-0019 1.4a, `409 EXCESS_NOT_ALLOWED_APPROVAL_ITEM`).
- `409 STOCK_WILL_GO_NEGATIVE` omits `current_balance` / `balance_after` for a caller without `stock.view` (keeps item, location and `will_go_negative: true`), so a blind counter (ADR-0019 OQ-6) never sees book balances.

## Update 2 2026-12-09 (QA S3 note: blind-count probe)

- Since Store Keepers start with "Send a transfer" but without "View stock", a counter could learn a book quantity during a blind count (ADR-0019 OQ-6) by trying sends of different sizes and watching when `409 STOCK_WILL_GO_NEGATIVE` appears. Now, while an open stock count (`COUNTING` or `SUBMITTED`, not finalised or cancelled) covers an item at the source location, a caller without `stock.view` gets the minus-stock warning for that line for **any** quantity, with the same body as a real warning and no numbers, so the warning reveals nothing. Resending with `confirmNegative: true` works as before; a confirmation is recorded in the transfer audit only for lines that really go below zero. Callers with `stock.view`, items not on the count and counts at other locations are unchanged. The same applies to the excess part of a receive (the source side), which uses the same warning.
