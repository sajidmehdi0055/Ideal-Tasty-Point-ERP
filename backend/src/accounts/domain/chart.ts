/**
 * Mahir parity slice 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 3, 3.1; PKQ-192 Q-1 a): the six fixed
 * groups, the system keys the posting rules use, and the chart that POST /api/accounts/setup creates once per branch.
 * Codes and names are those of the approved design (docs/design/mahir-10/Main.dc.html); the Owner may rename and
 * renumber every account afterwards. Banks and wallets are ordinary accounts: one "Bank" and one "JazzCash /
 * Easypaisa" to start with, the Owner renames them or adds more.
 */
export const ACCOUNT_GROUPS = ['ASSET', 'LIABILITY', 'OWNER', 'INCOME', 'FOOD_COST', 'EXPENSE'] as const;
export type AccountGroup = typeof ACCOUNT_GROUPS[number];

/** The value list of acc_account.system_key (migration 202612310500; PURCHASE_TAX_CLAIM: 202612310830). */
export const SYSTEM_KEYS = [
  'COUNTER_CASH', 'OFFICE_CASH', 'CARD_CLEARING', 'RIDER_CASH', 'CUSTOMERS', 'RIDER_DEBT', 'DUE_ORDERS', 'STOCK', 'CASH_TO_SORT', 'BANK_TO_SORT', 'SUPPLIERS',
  'SALES_TAX', 'OWNER_CAPITAL', 'OWNER_DRAWINGS', 'PAST_PROFIT', 'SALES', 'DELIVERY_INCOME', 'DISCOUNT', 'REFUND', 'FOOD_USED', 'WASTAGE',
  'PURCHASE_TAX', 'CASH_DIFFERENCE', 'PURCHASE_TAX_CLAIM',
] as const;
export type SystemKey = typeof SYSTEM_KEYS[number];

export const PARTY_KINDS = ['CUSTOMER', 'SUPPLIER', 'RIDER', 'STAFF'] as const;
export type PartyKind = typeof PARTY_KINDS[number];

/** Mahir 10.2 (contract 7): a cash box, a bank account or a wallet; the value list of acc_account.money_kind. */
export const MONEY_KINDS = ['CASH', 'BANK', 'WALLET'] as const;
export type MoneyKind = typeof MONEY_KINDS[number];
/** Cash by their system key: answered as CASH, never stored in money_kind. */
export const CASH_SYSTEM_KEYS = ['COUNTER_CASH', 'OFFICE_CASH'] as const satisfies readonly SystemKey[];

export interface ChartSeed {
  code: string;
  name: string;
  group: AccountGroup;
  system_key: SystemKey | null;
  /** The design's "Kaun likhta hai": false = "Khud" (the software only); true = "Hath se" or "Khud + hath se". */
  hand_allowed: boolean;
  party_kind: PartyKind | null;
  money_kind: MoneyKind | null;
}

const seed = (code: string, name: string, group: AccountGroup, handAllowed: boolean, systemKey: SystemKey | null = null,
  partyKind: PartyKind | null = null, moneyKind: MoneyKind | null = null): ChartSeed =>
  ({ code, name, group, system_key: systemKey, hand_allowed: handAllowed, party_kind: partyKind, money_kind: moneyKind });

export const CHART_SEED: readonly ChartSeed[] = Object.freeze([
  seed('1010', 'Counter ka galla', 'ASSET', false, 'COUNTER_CASH'),
  seed('1020', 'Office cash', 'ASSET', true, 'OFFICE_CASH'),
  seed('1110', 'Bank', 'ASSET', true, null, null, 'BANK'),
  seed('1120', 'JazzCash / Easypaisa', 'ASSET', true, null, null, 'WALLET'),
  seed('1130', 'Card ka paisa, bank mein aana baqi', 'ASSET', true, 'CARD_CLEARING'),
  seed('1140', 'Rider ke paas cash', 'ASSET', false, 'RIDER_CASH', 'RIDER'),
  seed('1210', 'Customers ka udhaar', 'ASSET', false, 'CUSTOMERS', 'CUSTOMER'),
  seed('1220', 'Rider ke zimme (jo jama nahi karaya)', 'ASSET', false, 'RIDER_DEBT', 'RIDER'),
  seed('1230', 'Staff ka advance', 'ASSET', true),
  seed('1240', 'Due orders ka paisa', 'ASSET', false, 'DUE_ORDERS'),
  seed('1310', 'Stock (maal)', 'ASSET', false, 'STOCK'),
  // Mahir 10.4b (PKQ-256): purchase tax that is claimed back; PURCHASE_TAX is the one that is not.
  seed('1320', 'Kharid ka tax, wapas lena hai', 'ASSET', true, 'PURCHASE_TAX_CLAIM'),
  seed('1510', 'Machinery aur furniture', 'ASSET', true),
  seed('1910', 'Cash, sort karna baqi', 'ASSET', true, 'CASH_TO_SORT'),
  seed('1920', 'Bank, sort karna baqi', 'ASSET', true, 'BANK_TO_SORT'),
  seed('2010', 'Suppliers ka baqaya', 'LIABILITY', false, 'SUPPLIERS', 'SUPPLIER'),
  seed('2110', 'Sales tax', 'LIABILITY', false, 'SALES_TAX'),
  seed('2120', 'Tankhwah jo deni baqi hai', 'LIABILITY', true),
  seed('3010', 'Owner ka lagaya hua paisa', 'OWNER', true, 'OWNER_CAPITAL'),
  seed('3020', 'Owner ne ghar ke liye nikala', 'OWNER', true, 'OWNER_DRAWINGS'),
  seed('3030', 'Pichle saalon ka munafa', 'OWNER', false, 'PAST_PROFIT'),
  seed('4010', 'Khane ki sale', 'INCOME', false, 'SALES'),
  seed('4020', 'Delivery charge', 'INCOME', false, 'DELIVERY_INCOME'),
  seed('4030', 'Discount', 'INCOME', false, 'DISCOUNT'),
  seed('4040', 'Refund', 'INCOME', false, 'REFUND'),
  seed('4090', 'Doosri aamdani', 'INCOME', true),
  seed('5010', 'Istemal hua maal', 'FOOD_COST', false, 'FOOD_USED'),
  seed('5020', 'Zaya (wastage)', 'FOOD_COST', false, 'WASTAGE'),
  seed('6010', 'Tankhwah', 'EXPENSE', true),
  seed('6020', 'Kiraya', 'EXPENSE', true),
  seed('6030', 'Bijli', 'EXPENSE', true),
  seed('6040', 'Gas', 'EXPENSE', true),
  seed('6050', 'Internet aur phone', 'EXPENSE', true),
  seed('6060', 'Repair', 'EXPENSE', true),
  seed('6070', 'Safai ka saman', 'EXPENSE', true),
  seed('6080', 'Advertising', 'EXPENSE', true),
  seed('6090', 'Bank aur card ki fees', 'EXPENSE', true),
  seed('6100', 'Kharid par diya tax', 'EXPENSE', false, 'PURCHASE_TAX'),
  seed('6110', 'Galle mein cash ka farq', 'EXPENSE', false, 'CASH_DIFFERENCE'),
  seed('6190', 'Mutafarriq kharcha', 'EXPENSE', true),
]);
