/** Mahir 11.1: the recorded codes in the words the screens use. A code without a word is shown as recorded. */
type Words = Readonly<Record<string, string>>;

export const ROLE_WORDS: Words = {
  OWNER: 'Owner', MANAGER: 'Manager', STORE_KEEPER: 'Store Keeper', KITCHEN: 'Kitchen', CASHIER: 'Cashier', ACCOUNTANT: 'Accountant',
  STATION: 'Department screen', PURCHASER: 'Purchaser',
};
export const ORDER_TYPE_WORDS: Words = {
  DINE_IN: 'Dine-in', TAKEAWAY: 'Take-away', DELIVERY: 'Delivery', MARKET_DELIVERY: 'Market delivery', CAR_SERVICE: 'Car service',
};
export const APPROVAL_WORDS: Words = { DISCOUNT: 'discount', CANCEL: 'cancel', REFUND: 'refund', BLACKLIST: 'blacklist' };
export const PAY_KIND_WORDS: Words = { CASH: 'Cash', CARD: 'Card', ONLINE: 'Online', BANK: 'Bank', CREDIT: 'Udhaar', CHEQUE: 'Cheque' };
export const DIRECTION_WORDS: Words = { UP: 'Zyada', DOWN: 'Kam', BOTH: 'Dono' };
export const COUNT_TYPE_WORDS: Words = { DAILY: 'Rozana', SURPRISE: 'Achanak' };
export const PRODUCTION_MODE_WORDS: Words = { RECIPE: 'Recipe se', MANUAL: 'Haath se' };
export const WASTAGE_REASON_WORDS: Words = { SPOILED: 'Kharab hua', DROPPED: 'Gir gaya', EXPIRED: 'Expire hua', BURNT: 'Jal gaya', OTHER: 'Aur wajah' };
export const BOOKING_STATUS_WORDS: Words = {
  WAITING: 'Intezar', BOOKED: 'Booked', SEATED: 'Baith gaye', DONE: 'Ho gayi', CANCELLED: 'Cancel', NO_SHOW: 'Nahi aaye',
};
export const COMPLAINT_STATUS_WORDS: Words = { OPEN: 'Khuli', IN_PROGRESS: 'Kaam ho raha hai', RESOLVED: 'Hal ho gayi', CLOSED: 'Band', CANCELLED: 'Cancel' };
export const COMPLAINT_PRIORITY_WORDS: Words = { LOW: 'Kam', MEDIUM: 'Darmiyani', HIGH: 'Zyada', CRITICAL: 'Bohat zyada' };
export const ADDRESS_LABEL_WORDS: Words = { GHAR: 'Ghar', DAFTAR: 'Daftar', DOOSRA: 'Doosra' };
export const CUSTOMER_TYPE_WORDS: Words = { INDIVIDUAL: 'Aam customer', BUSINESS: 'Business' };
export const LOCATION_TYPE_WORDS: Words = { STORE: 'Store', KITCHEN: 'Kitchen', FREEZER: 'Freezer' };
export const SUPPLIER_TYPE_WORDS: Words = { CASH: 'Cash', CREDIT: 'Udhaar' };
export const PAYMENT_DIRECTION_WORDS: Words = { TO_SUPPLIER: 'Supplier ko', FROM_SUPPLIER: 'Supplier se' };
export const TAX_GROUP_WORDS: Words = { CASH: 'Cash rate', DIGITAL: 'Digital rate' };
export const TAX_MODE_WORDS: Words = { EXCLUSIVE: 'Bill ke upar', INCLUSIVE: 'Bill ke andar' };
export const ENTRY_KIND_WORDS: Words = {
  EXPENSE: 'Kharcha', MONEY_IN: 'Paisa aaya', TRANSFER: 'Transfer', OWNER_DREW: 'Owner ne nikala', JOURNAL: 'Journal', REVERSAL: 'Ulat entry',
  OPENING: 'Shuru ka hisaab', SORT: 'To sort se nikala', AUTO: 'Khud bani', YEAR_CLOSE: 'Saal band',
};
export const MONEY_KIND_WORDS: Words = { CASH: 'Cash', BANK: 'Bank', WALLET: 'Wallet' };
export const MONTH_STATUS_WORDS: Words = { OPEN: 'Khula', LOCKED: 'Band' };
