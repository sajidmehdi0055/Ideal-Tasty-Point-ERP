# Preparation time per menu item; red items on the kitchen card

Source: owner, 2026-12-25 12:17 (PKQ-229), 20:29 and 23:56 (PKQ-233), 2026-12-30 01:21 (PKQ-234). Status: screen list and design (Design artifact "Tayyari ka waqt: item ka waqt aur kitchen card design", https://claude.ai/artifact/Wgty7zctS4TB64oYn9notV). **Design OK, owner 2026-12-30 (PKQ-234).** Module: POS (menu setup, kitchen screen, the 8.5 timing report). Branch `feat/item-preparation-time`, on top of 8.5 (`5a9bb347`).

## Confirmed by the owner

- Every item has its own preparation time, written in the menu; one time per item, not per size.
- On the kitchen card an item past its time is red; when all items are past their time the whole card is red.
- The time does not grow with the quantity.
- An item already Ready no longer counts for "all items": when every item still to be made is past its time, the card is red (design, card 4; PKQ-234).

## Defaults (Master, shown in the design)

- An item without a time uses the general kitchen limit ("Waqt ki hadein", 15 at the start).
- The clock starts when the ticket reaches the kitchen screen, as today; an item is late when its time is reached, as today.
- A deal has no time of its own: each part uses its item's time.
- Times are changed by whoever may change the menu today. One page lists all items for quick entry.
- The timing report (8.5) judges a department ticket late by its items' own times instead of the one general limit; settled in the contract.
