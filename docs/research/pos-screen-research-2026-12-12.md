# Restaurant POS order-taking (counter) screen: feature research

Prepared for: Ideal Tasty Point ERP (counter POS with takeaway, dine-in and delivery, department kitchen screens, riders, credit customers)
Research date: 12 Dec 2026. Web research only, using official help centres and manuals first, then reviews.

**How to read this**
- Each product section has bullets A to F. Every bullet ends with a source tag such as `[T2]`. The tag links to the exact page, and all tags are listed under that product.
- **(not confirmed)** means I could not find this in an official or reputable source. It does not mean the product lacks the feature.
- Products covered (11): Toast, Square for Restaurants, Lightspeed Restaurant K-Series, Clover, TouchBistro, Revel Systems, Oracle MICROS Simphony, Petpooja (India/UAE), Foodics (Saudi/MENA), Loyverse, and Odoo POS (Restaurant). Odoo replaced Posist/Restroworks because its documentation is public and detailed.
- Source depth varies. Toast, Foodics, Simphony, Loyverse and Odoo have detailed public help pages. Clover and Revel publish little screen-level detail, so their sections are thin and rely partly on marketing pages and reviews.

---

## Part 1: Product-by-product findings

### 1. Toast (USA, market leader for full- and quick-service)

**A. Order types**
- Staff change the dining option from a tab on the order screen. The options can be customised in the back office [T1].
- **Takeout:** the guest screen requires first name and phone. Last name is optional [T2].
- **Curbside:** first name, phone, vehicle make/model and colour are required [T2].
- **Delivery:** first name, phone and address are required. The Select button stays disabled until the address is present [T2].
- **Delivery flow:** type the phone number. A returning guest's name and address fill in automatically; a new guest's are typed in [T1].
- **Future orders:** an order can be scheduled for a later time from the guest screen [T2].
- **Delivery range:** the guest details pane shows a "delivery range" label and delivery instructions [T2].
- **Driver dispatch:** a separate Delivery screen has Unassigned, En Route and Delivered tabs. "Dispatch Driver" assigns a clocked-in driver, the driver can be changed later, and orders can be sorted by quoted time [T3].
- **Per-item dining option:** one item can go out as takeout while the rest of the check stays dine-in [T4].
- **Dine-in:** a Table Order mode for table service and a Quick Order mode for counter service. The check header shows table, server and guest count [T5].
- **Seats and courses:** Order by Seat can be turned on and made required. Coursing can be set to Required, Optional or Off [T5][T6].

**B. Customer at the counter**
- Search by phone, name, email or house account number. The screen remembers the last field used [T2][T7].
- If no match is found, the New customer screen opens [T2].
- The profile shows saved delivery addresses (add, remove, verify) and an order summary: last order date, number of orders, last total and average spend [T2].
- **Previous orders:** past orders are listed and can be reordered with "Add to order". Items whose price changed show a "new price" label [T2].
- **Tags and notes:** VIP and custom tags, plus staff notes that the guest cannot see [T7].
- **House account:** house account search is available [T2].
- **Caller ID (2016):** on an incoming call, the POS showed the caller's name, phone and order history. Toast claimed this halved phone-order time [T8].
- Loyalty on the order screen: (not confirmed in the pages read).

**C. Menu layout**
- The menu is arranged as menu → group → item, with a search bar above the items and an "Open Item" (custom item) button [T5].
- Every menu, group, item and modifier can have its own POS button name and colour. The default colour is white [T9].
- **"Open View":** shows the items and all their modifiers at once. Group headers have red or green markers for required groups that are unmet or met. It is turned on per device [T10].
- **Modifier display modes:** Vertical, Horizontal, Legacy, or Legacy-Flatten. Default modifiers can be shown or hidden [T6].
- **86'd items:** greyed out, cannot be selected, with a "0" in the button corner [T11].
- **Scales:** weighed items are supported, with an optional manual weight override [T6].

**D. Cart / ticket**
- **Hold / Stay / Send:**
  - **Send** fires the highlighted items and leaves the order.
  - **Stay** fires them and keeps the order open.
  - **Hold** keeps items back until they are selected and sent [T5].
- A setting can require payment before an order is sent to the kitchen [T6].
- Line options: quantity, repeat, delete, course, split, special request and discount [T5].
- **Special request:** a free-text modifier that can carry a price [T4][T6].
- Void the whole order or selected items from the overflow menu [T5].
- Identical items or modifiers can be merged into one line with a count [T6].
- A "fast cash" button takes exact-cash payment in one tap [T6].
- Promo code search is available [T6].

**E. Look and feel**
- Quick Order has dark and light modes [T5].
- On handhelds, the menu comes first and the check stacks above it. The Hold, Stay and Send buttons stay fixed at the bottom [T5].
- Device orientation changes how many buttons fit [T6].
- Auto switch-user and close-after-print settings are available [T6].

**F. Distinctive**
- Reorder from the previous-orders list, with a price-changed flag [T2].
- Required fields differ by order type (for example, vehicle details for curbside) [T2].
- Open View's red/green markers for required modifier groups [T10].

Sources: [T1] https://support.toasttab.com/en/article/Placing-a-Delivery-Order · [T2] https://doc.toasttab.com/doc/platformguide/adminUsingCustomerInformationScreen.html · [T3] https://support.toasttab.com/article/Delivery-Mode-1493048871021 · [T4] https://support.toasttab.com/en/article/Additional-Ordering-Tools · [T5] https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens · [T6] https://doc.toasttab.com/doc/platformguide/adminUiOptionsReference.html · [T7] https://support.toasttab.com/en/article/Look-Up-Guest-Profiles-and-Guestbook-Data-on-the-POS · [T8] https://pos.toasttab.com/news/toast-pos-releases-integrated-caller-id-ordering · [T9] https://doc.toasttab.com/doc/platformguide/adminAssigningPOSButtonNicknameColorinMenuBuilder.html · [T10] https://support.toasttab.com/en/article/Get-Started-Open-View · [T11] https://support.toasttab.com/en/article/86-an-Item

---

### 2. Square for Restaurants (USA/global SMB)

**A. Order types**
- Four fulfilment methods are created automatically: For Here, To Go, Delivery and Pickup. Up to 10 are allowed [S1].
- The first method in the list is the default. Only non-default methods print on the ticket [S1].
- A method can be set on a single cart item [S1].
- Custom methods (for example "Curbside") can turn on order tracking, which shows status on the POS and sends SMS updates when an order is ready [S1].
- **Dine-in:** tap a table on the floor plan and enter the number of covers [S2].
- **Seats:** optional seat tracking with "Add Seat". Items can be moved between seats, and a seat can be transferred to another table's check [S3].
- Merge Tables is available from the floor plan [S3].
- **Coursing:** listed as a feature, but not detailed in the pages read [S4].
- Delivery-app orders (Uber Eats, DoorDash) arrive on chosen devices [S4][S5].
- Fields asked for delivery or pickup at the POS (address, pickup time): (not confirmed).

**B. Customer**
- Customers can be added to the sale [S2].
- Profiles hold contact details, purchase history and saved cards [S4].
- Phone search, saved addresses and house accounts: (not confirmed).

**C. Menu layout**
- **Tile grid editor:** change tile size (or auto-size), colour and image. Drag and drop tiles, add or delete pages, and auto-sort [S6].
- Tiles can also hold actions, discounts and service charges [S6].
- The layout can be edited from the back office or on the POS. Staff who sign in only with a passcode cannot edit it [S6].
- **Modifiers:**
  - Each set can be required or optional, with minimum and maximum selections.
  - Required sets are shown one after another until all are complete.
  - Sold-out modifiers can be sorted to the end [S7].
- **Conversational modifiers:** Add / No / Extra buttons. "No" usually carries a negative price [S7].
- "Auto 86" and item counts block overselling [S4].

**D. Cart**
- Sort the cart by seat, course, alphabetically or by time added, with a default setting [S2][S3].
- Split by item, by seat or into equal payments [S4].
- Create a separate check per seat. Shared items are divided automatically [S3].
- Hold/fire, item notes and void reasons: (not confirmed).

**E. Look and feel**
- A dark display mode is offered for bar use [S4].
- The tile layout can be customised (see C) [S6].

**F. Distinctive**
- Conversational modifiers (No / Extra) [S7].
- A per-seat "create new check" that splits shared items automatically [S3].
- SMS "order ready" alerts from the fulfilment method [S1].

Sources: [S1] https://squareup.com/help/us/en/article/8627-create-and-manage-order-fulfillment-methods-for-your-point-of-sale · [S2] https://squareup.com/help/article/8151-take-orders-at-point-of-sale-with-square-for-restaurants · [S3] https://squareup.com/help/us/en/article/8583-manage-seats-in-your-restaurant · [S4] https://squareup.com/us/en/point-of-sale/restaurants · [S5] https://squareup.com/help/au/en/article/6649 · [S6] https://squareup.com/help/au/article/7804 · [S7] https://squareup.com/help/us/en/article/5696-customize-modifiers-for-order-entry

---

### 3. Lightspeed Restaurant K-Series (Europe/global)

**A. Order types**
- **Takeaway and delivery:** an "order profile" is set to Pick-up or Delivery, chosen via Actions on the Register screen. Adding a customer is optional [L1].
- Takeaway orders appear under Pickup/Delivery on the Orders screen, where staff move them through statuses or change the pickup time [L1].
- **Three table modes:**
  - no table management
  - basic (tables created on the fly)
  - full (choose from a floor plan) [L2]
- **Table Service mode:**
  - covers decide how many ways the check is split
  - order by course or by seat
  - "Fire course" sends the next course to the prep station [L3]
- Delivery address, zone and driver fields at the POS: (not confirmed).

**B. Customer**
- Search by phone, email or name, with results as you type. The customer can be created on the spot [L4].
- "Assign customer" sits above the order items, and the name then shows at the top of the order [L4].
- Loyalty and customer data are offered under Customer Management [L5].
- Credit or house accounts: (not confirmed).

**C. Menu layout**
- The centre of the Register screen has "main screens" (up to 20 per menu) that open item buttons or sub-screens [L3][L6].
- Main screens can have a colour theme, and sub-screens a background colour [L6].
- Buttons can be items, sub-screens, discounts, production instructions or order profiles [L6].
- Menus are linked to device "configurations", so each till can show a different menu [L6].
- Settings let you:
  - show an item search button
  - show the fire-course button
  - show the tax rate next to items
  - set all-caps labels [L2]
- A keypad is used for amounts, with quick cash buttons beside it [L2][L3].
- Combos and modifiers are supported, and items can have photos [L5].
- Allergens and notes set up in the back office can be picked during order entry [L7].

**D. Cart**
- The order view sits on the left. "Edit order" mode lets staff review and change the whole order [L3].
- Order notes can be added at order, seat or course level and go to the kitchen. They are on by default [L8].
- The KDS status (cooking / ready / picked up) and timestamps show inside the POS order view [L8].
- A manager-void setting controls whether managers can void orders already sent [L2].
- "Stay on current order" after sending, or start a new one [L2].

**E. Look and feel**
- Each user chooses light or dark mode and a left- or right-handed layout [L3].
- An idle screensaver and auto logout are available [L2].
- UI languages: English, Dutch, French, German, Italian and Spanish. No Arabic or Urdu [L7].

**F. Distinctive**
- Kitchen (KDS) status visible inside the POS order view [L8].
- A different menu per device configuration [L6].
- A left-handed mode [L3].

Sources: [L1] https://k-series-support.lightspeedhq.com/hc/articles/8804139100827 · [L2] https://product-info.lightspeedhq.com/simplify-pos-config/ · [L3] https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050430754-Glossary-of-terms · [L4] https://k-series-support.lightspeedhq.com/hc/articles/360050328674 · [L5] https://www.lightspeedhq.com/pos/restaurant/features/ · [L6] https://k-series-support.lightspeedhq.com/hc/articles/1260804656649 · [L7] https://apps.apple.com/app/id1486190847 · [L8] https://k-series-support.lightspeedhq.com/hc/en-us/articles/49474396676507-What-s-New-January-2026-Faster-KDS-updates-smarter-ordering-built-in-promos-and-more

---

### 4. Clover (Fiserv, USA/global). Thin public documentation.

**A. Order types**
- Order types can be customised for both table and counter service [C1].
- The Dining app maps tables, sets the number of guests per table and sends orders to the kitchen [C2].
- Coursing and firing are listed for table service. Counter service can also fire orders [C1].
- Delivery-specific fields: (not confirmed).

**B. Customer**
- Loyalty and "customer engagement" are listed for counter service [C1].
- Phone lookup and addresses: (not confirmed).

**C. Menu layout**
- Items are grouped into categories that staff tap in the Register app [C3].
- Modifiers are supported. A reviewer describes building a pizza with toppings where the price updates live [C1][C4].
- Combos and 86: (not confirmed).

**D. Cart**
- **Save / pay later:** "Review Order", then Save to pay later or Pay now [C5].
- Split evenly by a custom number of ways, or by items [C5].
- Item-level discounts are available [C1].
- Partial bills and pre-authorisation are offered for table service [C1].

**E. Look and feel**
- A reviewer reports a clean interface with minimal colours and a white or dark background [C4].

**F. Distinctive**
- Nothing screen-specific could be confirmed. The value is mainly in its app marketplace.

Sources: [C1] https://ca.clover.com/content/dam/firstdata/ca-clover/en_ca/pdf/CA-Clover-For-Restaurants.pdf · [C2] https://uk.clover.com/apps/clover-dining/ · [C3] https://tylbynatwest.com/help-and-support/clover/managing-inventory · [C4] https://www.techradar.com/reviews/clover · [C5] https://www.tylbynatwest.com/help-and-support/clover/managing-orders

---

### 5. TouchBistro (iPad, North America)

**A. Order types**
- Takeout, delivery and bar tab orders exist alongside table orders [TB1].
- **Delivery** captures name, phone, address and driver name, with reminders and "Add to Contacts" [TB1].
- Admins can create custom takeout types (for example "Drive Thru"). The type prints as a banner on kitchen tickets [TB2].
- **Dine-in:** the bottom-left panel shows a table graphic. Tap a seat to focus the order on it, or add seats [TB3].
- A "Shared Order" bar holds items for the whole table [TB3].
- Courses are available but described as rarely needed at the register [TB4].

**B. Customer**
- Optional autofill: typing a name or phone suggests matches, and choosing a name fills in the delivery address [TB5].
- The data comes from the iPad's Contacts app, not a TouchBistro customer database [TB5].
- Loyalty and credit: (not confirmed).

**C. Menu layout**
- The menu has category tabs (for example Appetizers, Mains). Several menus (Lunch, Dinner) appear as a drop-down or tabs [TB3].
- **Three switchable item views:** classic list, image grid, or text grid [TB3][TB4].
- Tap and hold an item to see the customer-facing menu preview [TB3].

**D. Cart**
- Each seat has a colour-coded bar in the order panel [TB3].
- The summary splits the total by sales category (food vs alcohol) and tax [TB3][TB4].
- Quick pay buttons sit at the bottom left [TB4].
- Register options: Transfer to Table, Transfer to Tab, and Rename Party. If no party name is given, the order gets a daily-reset number [TB4].
- Merge an order into another of the same type. Change the assigned server [TB1].
- Deleting an order needs manager approval. Once items have printed, the option becomes "Void All Items & Delete Order" [TB1].
- Order notes print on the receipt, so they must be customer-safe [TB1].

**E. Look and feel**
- A "Right Hand Mode" per staff profile puts the menu on the right [TB3][TB4].

**F. Distinctive**
- Three menu views that each user can switch between [TB3].
- Colour bars per seat [TB3].
- A table graphic in the order screen [TB3].

Sources: [TB1] https://cdn.touchbistro.com/help/articles/server-guide-working-with-orders · [TB2] https://cdn.touchbistro.com/help/articles/takeout-types · [TB3] https://cdn.touchbistro.com/help/articles/taking-orders · [TB4] https://cdn.touchbistro.com/help/articles/the-register-screen · [TB5] https://cdn.touchbistro.com/help/articles/auto-populating-order-fields

---

### 6. Revel Systems (iPad, USA enterprise QSR). Thin public documentation.

**A. Order types**
- To-go, delivery, drive-thru, curbside and tableside ordering on handhelds [R1].
- **Delivery:** a customer is added to the order and must have a valid address before an item can be marked for delivery [R2].
- A maximum delivery distance is set in the back office. Drivers get GPS directions on a separate console [R2].
- **Table screen:** Tables, Bar Tabs, Waitlist, Reservations, List View and New Order buttons [R3].
- Table timers show under occupied tables. Tables with several orders are drawn as offset tables [R3].

**B. Customer**
- CRM and loyalty integration, with order history and "reorder favourites" on the kiosk [R1].

**C/D. Menu / Cart**
- Screen-level details: (not confirmed). The App Store listing gives none [R4].

**E. Look and feel**
- (not confirmed).

**F. Distinctive**
- A customer-facing "order ready" TV that shows the customer's name instead of staff calling numbers [R5].
- Table timers [R3].

Sources: [R1] https://revelsystems.com/revel-tour/restaurant · [R2] https://blog.revelsystems.com/blog/2014/10/08/delivery-management-console · [R3] https://blog.revelsystems.com/blog/2016/04/04/revel-pos-101-table-management-and-you-can-too · [R4] https://apps.apple.com/us/app/revel-pos/id1054505108 · [R5] https://blog.revelsystems.com/blog/2013/08/27/new-feature-customer-order-alert-screen

---

### 7. Oracle MICROS Simphony (hotels, chains, enterprise)

**A. Order types**
- Order types such as Dine In, Take Out and Drive Thru are configured centrally [O1].
- Each order type can set:
  - its own taxes (for example, exempt inclusive tax on take-away)
  - kitchen routing
  - "suppress dining course"
  - auto combo recognition
  - a service-level time in minutes for pickup or delivery prep [O1]
- Each revenue centre and each workstation has its own default order type [O1].
- The order type can be changed on an open check [O2].
- **Seats:**
  - filter a check by seat
  - move items between seats
  - "memo checks" [O2]
- **Fire and hold:** fire, re-fire, hold, and send while staying on the check [O2].
- **Timed fire:** items, seats or courses can be set to fire automatically at a preset time. The check marks them T (timed) or H (held), and sent items get an asterisk [O3].
- Delivery customer and address screens: (not confirmed in the current user guide's contents).

**B. Customer**
- Loyalty cards can be applied to the check. Hotel room numbers can be added [O2].
- Phone lookup: (not confirmed).

**C. Menu layout**
- **Page Design:** Classic, Blank or Tabbed templates. Tabbed pages hold about 50 tabs and sub-tabs with up to 50 buttons each [O4].
- Pages can contain buttons, table maps, SLUs (screen look-ups), numeric entry areas and grouping panels [O4].
- Tab visibility can change by menu level, serving period or employee role [O4].
- **SLU:** a button that opens a list of item buttons [O5].
- **NLU (number look-up):** type an item number on the keypad and press the NLU key, or filter the list by typing the name [O6].
- **Condiment prefixes (for example "Add"):** set up as buttons [O7].
- A pop-up condiment orderer is available [O2].
- **Combo meals:** made of groups, and the guest picks one item per group [O8].
- Size settings (tab size, font sizes) are shared across Windows, Linux and Android [O9].

**D. Cart**
- Check detail area, hold, timed fire and seat filter [O2][O3].
- Discounts, including discounts on condiments [O2].

**E. Look and feel**
- Fully configurable button pages (see C).
- Receipts can print in several languages [O2].
- Dark mode: (not confirmed).

**F. Distinctive**
- Timed fire with on-check markers [O3].
- NLU number entry for staff who know item codes [O6].
- Screens that change by role or serving period [O4].

Sources: [O1] https://docs.oracle.com/en/industries/food-beverage/simphony/19.5/simcg/t_order_types.htm · [O2] https://docs.oracle.com/en/industries/food-beverage/simphony/19.7/sipou/toc.htm · [O3] https://docs.oracle.com/en/industries/food-beverage/simphony/19.7/sipou/t_checks_hold_selected_entire_preset.htm · [O4] https://docs.oracle.com/en/industries/food-beverage/simphony/simcg/c_workstation_touchscreen.htm · [O5] https://docs.oracle.com/en/industries/food-beverage/simphony/19.7/sipou/t_menu_items_using_slu.htm · [O6] https://docs.oracle.com/en/industries/food-beverage/simphony/19.7/sipou/t_menu_items_using_nlu.htm · [O7] https://docs.oracle.com/en/industries/food-beverage/simphony/simcg/t_condiments_create_foh_condiment_prefixes.htm · [O8] https://docs.oracle.com/en/industries/food-beverage/simphony/19.7/sipou/c_menu_items_combo_meals_groups.htm · [O9] https://docs.oracle.com/en/industries/food-beverage/simphony/19.6/simcg/c_workstation_touchscreen_page_design.htm

---

### 8. Petpooja (India / UAE, closest market fit to Pakistan)

**A. Order types**
- Dine-in table status and floor activity show on one screen. Aggregator delivery orders (Talabat, Deliveroo, Careem, Noon) appear on the same screen [P1].
- In India, Swiggy and Zomato orders join the same KOT and billing flow, tagged by platform [P2].
- **Tables:** merge, move and split table orders. Areas can have their own menus, tax rates and seating layouts [P3][P4].
- A Captain (waiter) Android app is available [P3].
- A token display screen outside the restaurant shows takeaway and delivery order status [P5].

**B. Customer**
- In the call-centre module, typing the phone number shows the customer's past orders and saved address [P6].
- Customer records are built automatically. Loyalty Wallet is an add-on [P1][P4].
- Credit customers on the billing screen: (not confirmed).

**C. Menu layout**
- **Item shortcodes:** typing a short code adds the item. Petpooja advises coding the top 20 items with 2–3 character, guessable codes and avoiding look-alike codes [P7].
- Favourites go on the first screen, and items are grouped by category [P7].
- Keyboard or touchscreen view [P4][P7].
- Combos, variations (sizes) and add-ons are supported [P5].
- Low-stock alerts appear on the billing screen [P5][P3].

**D. Cart**
- Split bills, merge tables, and apply discounts or coupons. Marketed as "3-click" billing [P8].
- KOTs are printed per station or category, and one terminal can create the KOT while another prints the bill [P5][P4].
- Waiter-call button pings show on the POS screen with the table number [P2].

**E. Look and feel**
- Support is offered in English, Arabic, Malayalam and Hindi. Menus can be multi-language [P1].
- Reviews are mixed: some find it simple for non-technical cashiers. One cloud-kitchen reviewer called the order screen "not User friendly" because Bill, KOT and item view took several clicks. Some report slowdowns at peak [P9].

**F. Distinctive**
- Shortcode billing and the "code your top 20" advice [P7].
- Aggregator orders inside the same POS and KOT flow [P2].
- A token display for takeaway [P5].

Sources: [P1] https://www.petpooja.com/uae · [P2] https://blog.petpooja.com/advanced-ways-of-placing-orders-at-restaurant/ · [P3] https://www.petpooja.com/fine-dine-restaurant-software · [P4] https://www.petpooja.com/billing · [P5] https://www.petpooja.com/quick-service-restaurant-software · [P6] https://blog.petpooja.com/industry-business-guides/restaurant-call-centre-software-phone-orders/ · [P7] https://blog.petpooja.com/glossary/quick-billing-shortcut/ · [P8] https://www.petpooja.com/poss · [P9] https://www.capterra.com/p/172163/Petpooja-Restaurant-Management-Platform/reviews/

---

### 9. Foodics (Saudi Arabia / MENA leader)

**A. Order types**
- Tap the order-type word above the search bar to switch, for example between Delivery and Pick up [F1].
- **Delivery flow:**
  - choose an existing customer, or tap (+) to create one with the address
  - delivery zones are set up beforehand in the back office
  - More → Add Charge → Delivery Fee
  - More → Add Driver
  - press Kitchen [F2]
- **Call centre:** typing a phone number finds the customer. "Show Recent Orders" sits next to the name, and the branch must be chosen [F3].
- **Dine-in:** pick a table, then enter the number of guests [F4].
- **Seat per product:** an item can be assigned to a seat or to "Table" (shared). A device setting can make the seat mandatory. Seats print on the kitchen ticket [F5].

**B. Customer**
- **House account:** credit sales paid off later at any branch [F6].
- Blacklisted customers are highlighted in red when added to an order [F6].
- Order totals, last order and favourite products appear in the back office. Whether the cashier sees them: (not confirmed) [F6].

**C. Menu layout**
- Search by product name or barcode from the register search bar [F7].
- Products with required modifiers open their options automatically. Open-price products prompt for a price [F7].
- **Daily product availability:** each product shows a purple counter with the remaining quantity, or a red "0" when it cannot be sold. Counts reset each business day [F8].
- **"Saudi cuisine" insurance items:** non-revenue deposit items such as serving plates sit under a product, are shown as a separate "Insurance Total", and need a customer [F9].
- Printers, barcode scanners and scales are supported [F10].

**D. Cart**
- **Hold / Fire:** a held product turns black. Pressing Kitchen sends the rest [F11].
- Products can be held until a set time on dine-in orders, and whole courses can be held [F12].
- **Two kinds of notes:**
  - product notes, per item
  - order notes, either a kitchen note (prints on the kitchen ticket) or a receipt note (prints on the customer receipt) [F7]
- **Void a product or order with a reason.** Paid orders can only be returned, not voided [F7][F13].
- The "New" button starts another order while one stays open [F7].
- An Orders button shows a red counter for pending call-centre or online orders [F7].
- Discounts on the order or on a product [F12].

**E. Look and feel**
- The cashier app runs in English, Arabic, French and Spanish [F10].
- Each user sets their own language and can show localised product and category names [F14].
- Whether Arabic switches the layout to right-to-left: (not confirmed).

**F. Distinctive**
- Kitchen note vs receipt note [F7].
- Daily stock counters on buttons [F8].
- Blacklist flag [F6].
- Deposit ("insurance") items [F9].
- House account usable at any branch [F6].

Sources: [F1] https://help.foodics.com/hc/en-us/articles/8803140273052-Determining-Order-Type-and-Adding-a-Customer-to-the-Order · [F2] https://help.foodics.com/hc/en-us/articles/5887579390108-Delivery-Order-Type · [F3] https://help.foodics.com/hc/en-us/articles/4408281354514-Creating-New-Call-Center-Orders · [F4] https://help.foodics.com/hc/en-us/articles/21580774902556-How-to-start-a-Table-order-on-Foodics-Black-Cashier · [F5] https://changelog.foodics.com/seat-management-in-foodics-cashier-3BwhUY · [F6] https://foodics.helpjuice.com/96010-manage-customers/558936-customers-overview · [F7] https://foodics.helpjuice.com/557710-how-to-make-orders-in-foodics-cashier · [F8] https://help.foodics.com/hc/en-us/articles/7260397499420-Products-Availability-Feature · [F9] https://help.foodics.com/hc/en-us/articles/16437198688412-How-to-use-Saudi-Cuisine-on-the-Cashier · [F10] https://apps.apple.com/uy/app/foodics-5-cashier/id1516147723 · [F11] https://help.foodics.com/hc/en-us/articles/7260344772124-Hold-and-Fire-Products · [F12] https://help.foodics.com/hc/en-us/categories/115000359192-Cashier-Application · [F13] https://help.foodics.com/hc/en-us/articles/6707557754780-How-to-Void-a-Product-or-Order · [F14] https://help.foodics.com/hc/en-us/articles/7429812325404-How-to-Change-Cashier-App-Language

---

### 10. Loyverse (free/low-cost, very popular with small outlets in South Asia)

**A. Order types**
- Dining options Dine in, Takeout and Delivery can be edited or added. The first one is the default [LV1].
- The dining option is picked from a line at the top of the sale screen. It prints on kitchen tickets and the KDS, and can change the tax [LV1].
- **Tables via "predefined tickets":** for example Table 1, Table 2. Tables already in use are hidden from the list. Tickets can be moved or split [LV2].
- Delivery receipts can print the customer's name, address and phone [LV3].

**B. Customer**
- Tap "Add client", type the phone number, select the customer, then "Add to ticket". New customers can be added from the same screen [LV4].
- Loyalty points are earned automatically [LV4].
- "View purchases" shows the customer's receipts from the same store, with reprint and refund. There is no reorder button [LV5].

**C. Menu layout**
- **Grid or list:** tablets default to an image grid, phones to a list [LV6].
- **Custom pages:** tap and hold to edit, drag tiles, and add items, categories or discounts. Pages can be renamed or reordered, and the layout syncs to all tablets in the store [LV7].
- Camera barcode scanning is supported [LV3].

**D. Cart**
- **Open tickets (park):** "Save" clears the screen. The ticket has a name, default the time, and a comment [LV8].
- Staff with permission can reassign tickets. Cashiers can be blocked from voiding saved items [LV8].
- Identical items can be grouped on the ticket [LV3].
- Discounts and refunds are available [LV3].

**E. Look and feel**
- About 50 UI languages, including **Urdu and Arabic** [LV3][LV9].
- The receipt language is set per store [LV9].

**F. Distinctive**
- Urdu UI [LV9].
- Busy tables hidden from the predefined-ticket list [LV2].
- A permission stopping cashiers from deleting items already sent [LV8].

Sources: [LV1] https://help.loyverse.com/help/dining-options · [LV2] https://help.loyverse.com/help/how-use-predefined-open-tickets · [LV3] https://apps.apple.com/us/app/loyverse-pos-point-of-sale/id1070865387 · [LV4] https://help.loyverse.com/help/customer-identification · [LV5] https://help.loyverse.com/help/purchase-history-registered · [LV6] https://help.loyverse.com/help/home-sale-screen-layouts · [LV7] https://help.loyverse.com/help/how-arrange-sale-screen-loyverse · [LV8] https://help.loyverse.com/help/open-tickets · [LV9] https://help.loyverse.com/help/how-change-language

---

### 11. Odoo POS – Restaurant (open-source ERP, used in Pakistan / Gulf)

**A. Order types ("Presets")**
- Each preset (Dine In / Takeout / Delivery) can set:
  - its own price list and tax position
  - a button colour
  - whether a name, or a customer with an address, is required
  - time slots with preparation capacity
  - whether the guest count is asked for [OD1]
- The default preset is preselected on each order [OD1].
- Takeout takes a name and time slot. Delivery needs a customer and time slot [OD2].
- **Floor plans:** edited in the register. Orders can be transferred to another table or merged into an occupied one [OD2].
- **Courses:** a Course button, and "Fire Course 2" from the floor plan [OD2].

**B. Customer**
- Select or create a customer from the Customer button [OD2][OD3].
- Delivery presets need an address [OD1].

**C. Menu layout**
- Three panels: cart, keypad (quantity / % discount / price) and product list [OD3].
- A search bar, and a webcam can be used as a barcode scanner [OD3].
- Combo meals [OD4].

**D. Cart**
- **Internal note** (staff only) vs **Customer note** (prints on receipt). Saved note templates can be reused [OD3].
- Kitchen notes for allergies go to kitchen or bar printers [OD4].
- "+" parks the current order. Several open orders can be switched with order-number buttons [OD3][OD4].
- Split per product, by payment, or by transfer [OD2].
- An "Order" button sends to the kitchen printer [OD2].

**E. Look and feel**
- Standard theme. Dark or custom themes appear only as third-party add-ons in the Odoo app store (for example "pos_dark", "pos_night_mode") [OD5].

**F. Distinctive**
- Presets with time-slot capacity, which suits scheduled pickup [OD1].
- Internal vs customer notes with saved templates [OD3].

Sources: [OD1] https://www.odoo.com/documentation/19.0/applications/sales/point_of_sale/extra/presets.html (official Odoo 19 "Presets" page; read via a mirror at research time) · [OD2] https://www.odoo.com/documentation/master/applications/sales/point_of_sale/restaurant.html · [OD3] https://www.odoo.com/documentation/19.0/applications/sales/point_of_sale/use.html · [OD4] https://odoo.com/app/point-of-sale-restaurant-features · [OD5] https://apps.odoo.com/apps/modules/19.0/pos_dark

---

## Part 2: Consolidated FEATURE CATALOGUE

**How to read the table**
- **Count** = number of the 11 products where I confirmed the feature. The letters show which ones:
  - T = Toast
  - Sq = Square
  - L = Lightspeed
  - C = Clover
  - TB = TouchBistro
  - R = Revel
  - S = Simphony
  - P = Petpooja
  - F = Foodics
  - Lo = Loyverse
  - O = Odoo
- A low count often means "not documented publicly", not "missing".
- **Priority** is for a busy Pakistani counter restaurant that does takeaway, dine-in and delivery, with riders and credit customers:
  - **Must** = build first
  - **Nice** = phase 2
  - **Later** = only if time allows

### Takeaway / order type

| # | Feature | What it is | Products (count) | Priority | Why |
|---|---|---|---|---|---|
| 1 | Order-type switcher on the order screen | One tap to switch Takeaway / Dine-in / Delivery; default type pre-selected | T Sq L C TB R S P F Lo O (11) | Must | The base of the whole screen. |
| 2 | Custom order types | Add types such as "Phone pickup", "Foodpanda" or "Drive-thru" that print on the KOT | T Sq L C TB S Lo O (8) | Must | Kitchen needs to know packing vs plating, and aggregator orders stay separate. |
| 3 | Required fields per order type | For example, takeaway needs name and phone; delivery needs address; Save is blocked until filled | T O (2) | Must | Stops riders leaving without an address and keeps customer data clean. |
| 4 | Pickup / promised time and scheduled orders | Set a ready-by time, future orders, or time slots with capacity | T L S O (4) | Nice | Useful for advance phone orders and iftar or event rushes. |
| 5 | Per-item order type | One item packed to go inside a dine-in order | T Sq (2) | Later | Rare at a counter. |
| 6 | Party / ticket name or auto number | Name or daily-reset number for a takeaway ticket | T TB Lo (3) | Must | Calling out orders at the counter. |
| 7 | Order-ready display or SMS | Token screen or SMS when food is ready | R P Sq F (4) | Nice | Cuts crowding at the counter. A token screen is cheap. |

### Delivery

| # | Feature | What it is | Products (count) | Priority | Why |
|---|---|---|---|---|---|
| 8 | Phone-number-first customer lookup | Delivery starts with the phone number; matches appear as you type | T L TB P F Lo (6) | Must | Pakistani delivery is phone or WhatsApp driven, and the number is the key. |
| 9 | Autofill name and address for returning customers | Found number fills name and last address | T TB P (3) | Must | Saves 30–60 s per repeat call. |
| 10 | Multiple saved addresses per customer | Home, office and so on; pick one, add new, remove | T F (2) | Must | The same customer often orders to home and office. |
| 11 | Delivery area / zone with fee | Pick or detect the area; shows the delivery charge and an out-of-range warning | T F R (3) | Must | Delivery charge by area is standard locally. |
| 12 | Delivery fee as a charge line | Fee added as a separate line on the bill | F (1) | Must | Needed for clear bills and rider cash settlement. |
| 13 | Rider / driver assignment | Assign a rider on the order or in a dispatch list | T F TB R (4) | Must | Matches the existing rider workflow. |
| 14 | Dispatch board | Unassigned → Out for delivery → Delivered, sortable by promised time | T R (2) | Must | Shows which orders are waiting for a rider and supports cash reconciliation. |
| 15 | Previous-orders pop-up | Shows the customer's recent orders while taking the order | T F P Lo (4) | Must | Regulars say "same as last time". |
| 16 | One-tap repeat order | Copy a past order into the cart, flagging changed prices | T (1) | Must | Very high value for call orders, and Toast shows it is simple to build. |
| 17 | Delivery instructions / landmark note | Free text for the address (for example "near the mosque, 2nd floor") | T (1) | Must | Pakistani addresses depend on landmarks. |
| 18 | Caller ID pop-up | Incoming call opens the customer's record automatically | T (1, 2016) | Later | Needs telephony hardware; phone search gets most of the benefit. |
| 19 | Aggregator orders in the same queue | Foodpanda-style orders show on the POS with a badge counter | P F Sq S L (5) | Nice | Useful if the outlet is on Foodpanda; can come after the core. |
| 20 | Print name, address and phone on the delivery slip | Rider slip with full details | Lo (1, others implied) | Must | The rider needs it. |
| 21 | Map / GPS view | Map pin or route for the address | R (driver console only) (1) | Later | Local riders know the area, and maps add cost. |

### Dine-in

| # | Feature | What it is | Products (count) | Priority | Why |
|---|---|---|---|---|---|
| 22 | Table selection / floor plan | Visual tables, occupied ones coloured | T Sq L C TB R S P F O (10) + Lo via named tickets | Must | Dine-in needs a table link for running bills. |
| 23 | Guest / cover count prompt | Ask number of guests when opening a table | T Sq L C F O S (7) | Nice | Good for reports; can be optional. |
| 24 | Seat numbers | Assign items to seats; "shared" option | T Sq L TB F S C (7) | Later | Rare in Pakistani casual dining. |
| 25 | Courses and fire course | Group items into courses and release them later | T Sq L C F O S TB (8) | Later | Fast food and desi kitchens mostly cook at once. |
| 26 | Hold and fire items | Keep some items back and send later | T F S L (4) | Nice | Handy for desserts or tea after the meal. |
| 27 | Timed fire | Auto-send held items after X minutes | S F (2) | Later | Advanced. |
| 28 | Waiter on order / change server | Order owner, reassign to another waiter | T TB Lo (3) | Must | Waiter performance and accountability. |
| 29 | Move / merge / transfer tables | Move an order to another table or merge two | Sq P O TB Lo (5) | Must | Families join tables often. |
| 30 | Table timers and status colours | Time since seated, multiple-order indicator | R P (2) | Nice | Helps spot slow tables. |
| 31 | Waiter handheld / captain app | Order taken on a phone or tablet at the table | P T F R Sq (5) | Later | Counter-first restaurant; do later. |

### Customer at the counter

| # | Feature | What it is | Products (count) | Priority | Why |
|---|---|---|---|---|---|
| 32 | Attach customer to any order | Search by phone, name or email and link to the order | T L Lo Sq F O TB (7) | Must | Needed for credit, delivery and history. |
| 33 | Quick-add customer | If not found, a small form opens with the phone already filled | T L Lo F O (5) | Must | Speed at peak. |
| 34 | Customer summary | Last order date, order count, average spend | T (F back office) (1–2) | Nice | Helps spot VIPs. |
| 35 | Customer notes and tags | VIP / allergy / "always extra raita" notes, hidden from guest | T (1) | Nice | Personal service; cheap to add. |
| 36 | Allergy picker on items | Pick allergens or notes defined in the back office | L O (2) | Later | Low local demand. |
| 37 | Loyalty points at checkout | Earn and redeem points on the order | Lo S L C R P (6) (Sq not confirmed) | Later | Credit matters more than points for this owner. |
| 38 | Credit / house account | Charge to the customer's account and settle later; account search | T F (2) | Must | The owner has credit customers. |
| 39 | Credit limit / blacklist flag | Customer shown in red, or blocked | F (1) | Must | Prevents bad credit and prank delivery numbers. |
| 40 | Saved cards on file | Card tokens on the profile | Sq (1) | Later | Cash and wallet economy. |

### Menu views and item entry

| # | Feature | What it is | Products (count) | Priority | Why |
|---|---|---|---|---|---|
| 41 | Category tabs → item grid | Categories down the side or top; tap one to see items | T Sq L C TB S P F Lo O (10) | Must | Standard layout. |
| 42 | Switchable view (image grid / text grid / list) | Each user chooses the density | TB Lo (2) | Nice | Text grid fits more items for fast cashiers; images help new staff. |
| 43 | Item images on buttons | Photo tiles | Sq TB Lo L (4) | Nice | Training aid; keep text-only as an option. |
| 44 | Button colour coding | Colour per category or item | T Sq L (3) | Must | Fast visual scanning, and cheap. |
| 45 | Favourites / custom pages | Hand-arranged first page with top sellers | Sq Lo P S (4) | Must | 80% of counter sales come from about 20 items. |
| 46 | Drag-and-drop layout editor | Arrange tiles, resize, add pages | Sq Lo S (3) | Nice | Lets the owner tune layout without a developer. |
| 47 | Item search box | Type to find any item | T L F O S (5) | Must | Long menus. |
| 48 | Short code / PLU entry | Type "ZB" or "101" to add Zinger Burger | P S (2) | Must | Keyboard cashiers are fastest this way (Petpooja's local experience). |
| 49 | Barcode scan | Scan packaged items such as drinks | F O Lo (3) | Nice | Cold drinks and water bottles. |
| 50 | Number pad for qty / price / discount | Keypad beside the cart | O L S (3) | Must | Quantity entry ("12 naan"). |
| 51 | Open item / custom price | Ad-hoc item with a typed price | T F (2) | Nice | Special requests; control it with a permission. |
| 52 | Required vs optional modifiers with min/max | Forced choice (for example, spice level) and optional add-ons | Sq T F L C (5) | Must | Sizes, spice, add-ons. |
| 53 | Conversational modifiers (No / Extra / Less) | Prefix buttons that modify an ingredient | Sq S (2) | Nice | "No onion", "extra cheese" are very common requests. |
| 54 | All-modifiers-on-one-screen view | Item plus all modifier groups at once; red/green required markers | T (1) | Nice | Faster than pop-up chains. |
| 55 | Combo / deal builder | Deal = pick one from each group (burger + drink + fries) | S P O L C (5) | Must | Deals are central to Pakistani fast food. |
| 56 | Out-of-stock (86) display with live count | Greyed button with "0" or a remaining-quantity counter | T F Sq P (4) | Must | Stops selling finished items, and the kitchen can set it. |
| 57 | Different menu or layout per device / role / time | Counter vs bar vs waiter, or breakfast vs dinner | L S T TB (4) | Nice | Separate tea counter or breakfast menu. |
| 58 | Weighed items (scale) | Price by weight | T F (2) | Later | Only if selling by kg (for example, BBQ by weight). |
| 59 | Deposit / returnable items | Non-revenue deposit lines (plates, crates) | F (1) | Later | Niche, but fits catering. |

### Cart / ticket area

| # | Feature | What it is | Products (count) | Priority | Why |
|---|---|---|---|---|---|
| 60 | Note per item | Free text on a line (for example "less spicy") | T F L O (4) | Must | Goes to the department KDS. |
| 61 | Kitchen note vs receipt note | Separate staff-only and customer-visible notes | F O (2) | Must | Kitchen sees instructions; the customer bill stays clean. |
| 62 | Saved quick notes | Preset note buttons ("no onion", "well done") | O (1) | Must | Faster than typing on touch. |
| 63 | Park / hold order and start a new one | Save an unpaid order and switch between open orders | Lo O F T C (5) | Must | A counter often has several orders in progress. |
| 64 | Send to kitchen separate from pay | KOT button vs Pay button; optional pay-first rule | T F L TB O C Lo (7) | Must | Dine-in sends first; takeaway can pay first. Make it configurable per order type. |
| 65 | Stay on order after send | Send and keep the order open | T L (2) | Nice | Small speed gain. |
| 66 | Split bill (by item / equal / seat) | Split the check | T Sq L C P O Lo (7) | Must | Groups and families. |
| 67 | Discount (item or order) | % or amount, by permission | T F O C P Lo (6) | Must | Staff meal and promotions. |
| 68 | Void with reason (and manager approval) | Removing a sent item needs a reason or PIN | F (reason) T L TB Lo (5) | Must | Main theft control at counters. |
| 69 | Merge identical lines | Shows "3 × Chai" instead of three lines | T Lo (2) | Must | Readable bills and KOTs. |
| 70 | Sort cart by seat / course / time | Re-order cart lines | Sq (1) | Later | Fine-dining only. |
| 71 | Fast-cash / quick-tender buttons | One tap for exact cash or common notes | T L TB (3) | Must | Cash-heavy market; add Rs 500/1000/5000 buttons. |
| 72 | Repeat line | Add the same line again | T (1) | Nice | Small gain. |
| 73 | KDS status inside the order | Shows cooking / ready per item or course | L (1) | Nice | Very relevant with department screens. |
| 74 | Badge for incoming online / phone orders | Red counter on the Orders button | F (1) | Nice | Avoids missed orders. |

### Look and feel

| # | Feature | What it is | Products (count) | Priority | Why |
|---|---|---|---|---|---|
| 75 | Dark / light mode | Per device or user | T L Sq C (4) (+O via add-ons) | Nice | Eye comfort; cheap with CSS variables. |
| 76 | Left / right-handed layout | Swap menu and cart sides | L TB (2) | Later | Low demand. |
| 77 | Big touch targets with grid size control | Tile size or auto-size; orientation-aware | Sq T (2) | Must | Greasy fingers and fast taps. |
| 78 | Multi-language UI | Interface language per user | Lo (incl. Urdu) F L P (4) + S receipts | Nice | Urdu labels help some staff; item names in Urdu are the bigger win. |
| 79 | Localised item names | Show product names in a second language | F P (2) | Nice | Urdu item names on KOT and screen. |
| 80 | RTL layout | Right-to-left mirroring | (not confirmed for any) | Later | Urdu UI could need it, but English UI with Urdu names is enough. |
| 81 | Keyboard mode / shortcuts | Full keyboard billing | P (1) | Must | Fastest for experienced desktop cashiers; pairs with short codes. |
| 82 | Customer-facing display | Second screen showing the cart | Lo F L R (4) | Later | Nice for trust, but needs extra hardware. |
| 83 | Auto logout / screensaver / PIN switch | Idle lock, quick user switch | L T (2) | Must | Shared counters need accountability. |

---

## Notes and gaps
- **Clover and Revel:** their help centres were not readable or not indexed. Their sections rely on brochures, a reseller help page and reviews.
- **Square:** delivery fields at the POS (address, pickup time) could not be confirmed from Square's help pages.
- **Simphony:** a delivery or customer module was not found in the current POS user guide's contents (older delivery add-ons exist but were not checked).
- **Petpooja:** the help centre is not public. Billing-screen detail comes from Petpooja's own product pages and blog, plus Capterra reviews.
- **RTL / right-to-left:** no product confirmed RTL mirroring of the order screen. Loyverse offers Urdu and Arabic [LV9]; Foodics offers Arabic [F10].
