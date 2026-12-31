import { navSectionsFor } from '../../app/shell/nav-items';
import { can, canAny, type CurrentUser, type PermissionCode } from '../../lib/auth-types';
import { POS_TABS } from '../pos/setup/shared';
import { keepsDailyList } from '../stock/counts/closing';

/**
 * Mahir 11.2 (docs/engineering/mahir-11.2-settings-home-contract.md): the settings that exist today, each a link to the
 * screen that owns it. Nothing is stored or decided here: an entry shows only when the menu offers its screen to this
 * user (`screen`) and the user may also open that part of it (`permissions` / `allowed`). The server stays the guard.
 */
export interface SettingEntry {
  name: string;
  note?: string;
  /** Other words people search for. */
  words?: string;
  to: string;
  state?: { tab: string };
  /** The menu entry (nav-items) the setting lives under; absent = this computer's own settings, for every user. */
  screen?: string;
  /** At least one of these as well. */
  permissions?: readonly PermissionCode[];
  allowed?: (user: CurrentUser) => boolean;
}
export interface SettingGroup {
  name: string;
  items: SettingEntry[];
}

export const SETTINGS_PATH = '/settings';
export const THIS_COMPUTER_PATH = '/settings/this-computer';

/** The two print switches belong to the Counter; other logins do not see them. */
export function usesCounterPrint(user: CurrentUser): boolean {
  return can(user, 'pos.order.view');
}

const posTab = (tab: string): Pick<SettingEntry, 'to' | 'screen' | 'permissions'> => {
  const to = `/pos-setup/${tab}`;
  return { to, screen: '/pos-setup', permissions: POS_TABS.find(entry => entry.to === to)?.permissions ?? [] };
};
const catalogTab = (tab: string, permission: PermissionCode): Pick<SettingEntry, 'to' | 'state' | 'screen' | 'permissions'> => ({
  to: '/catalog-settings',
  state: { tab },
  screen: '/catalog-settings',
  permissions: [permission],
});
const own = (path: string): Pick<SettingEntry, 'to' | 'screen'> => ({ to: path, screen: path });
const billing = (section: string): Pick<SettingEntry, 'to' | 'screen'> => ({ to: `/pos/billing#${section}`, screen: '/pos/billing' });

export const SETTING_GROUPS: readonly SettingGroup[] = [
  {
    name: 'Bill and payment',
    items: [
      { name: 'Bill header and footer', note: 'Naam, pata, phone, neeche ki likhai', words: 'receipt', ...billing('receipt-text') },
      { name: 'Tax', note: 'Kitna, aur qeemat ke andar ya upar', words: 'gst', ...billing('tax') },
      { name: 'Bill number', note: 'Bill par number ka nishan', words: 'mark ITP', ...billing('bill-number') },
      { name: 'Tax invoice', note: 'Registered naam aur number bill par', words: 'fbr srb ntn', ...billing('tax-invoice') },
      { name: 'Payment methods and banks', note: 'Cash, card, online, bank', words: 'jazzcash account', ...billing('payment-methods') },
      { name: 'Expense heads', note: 'Counter ke kharche ki qismein', words: 'kharcha', ...billing('expense-heads') },
    ],
  },
  {
    name: 'Counter and kitchen',
    items: [
      { name: 'Counters', note: 'POS 1, POS 2 …', ...posTab('counters') },
      // The switch's value is read with the Counter's start data (OrderTypesCard).
      { name: 'Car Service', note: 'On / off', words: 'order type gari', ...posTab('counters'), to: '/pos-setup/counters#car-service', allowed: user => can(user, 'pos.order.view') },
      { name: 'Halls and tables', note: 'Hall, table, seats', words: 'dine in', ...posTab('tables') },
      { name: 'Waiters', note: 'Naam ki list', ...posTab('waiters') },
      { name: 'Departments', note: 'Kitchen aur us ka stock', ...posTab('departments') },
      { name: 'Ready notes', note: 'Kitchen ke liye tayyar likhai', words: 'remarks', ...posTab('ready-notes') },
      { name: 'Time limits', note: 'Kitchen aur delivery ke minute', words: 'waqt ki hadein late', ...posTab('time-limits') },
      { name: 'Preparation time', note: 'Har dish ke minute', words: 'tayyari waqt late red', ...posTab('prep-times') },
    ],
  },
  {
    name: 'Stock',
    items: [
      { name: 'Units', note: 'Kilo, gram, dozen …', words: 'uom measure', ...catalogTab('uom', 'uom.view') },
      { name: 'Brands', ...catalogTab('brands', 'brand.view') },
      { name: 'Pack variants', note: 'Carton, bag, bottle', ...catalogTab('pack-variants', 'pack_variant.view') },
      { name: 'Item categories', ...catalogTab('categories', 'item.edit') },
      { name: 'Expiry label', note: 'On / off', words: 'sticker print', ...catalogTab('labels', 'item.edit') },
      { name: 'Adjustment reasons', note: 'Stock theek karne ki wajahein', words: 'wajah', ...own('/stock/adjustment-reasons') },
      { name: 'Variance reasons', note: 'Ginti ke farq ki wajahein', words: 'wajah count difference', ...own('/stock/count-reasons') },
      { name: 'Daily count list', note: 'Roz ginne wali cheezein', words: 'closing ginti', to: '/stock/counts/daily-list', screen: '/stock/counts', allowed: keepsDailyList },
      { name: 'Food cost target', note: 'Department ka target %', to: '/stock/reports/food-cost/targets', screen: '/stock/reports' },
    ],
  },
  {
    name: 'Customers and delivery',
    items: [
      { name: 'Customer groups and levels', ...posTab('customers') },
      { name: 'Customer lists', note: 'Naye, rozana, purane customers ki hadein', words: 'crm limits hadein', ...posTab('customer-lists') },
      { name: 'Delivery areas', note: 'Charges aur wapsi ka waqt', ...own('/pos/delivery-setup'), state: { tab: 'AREAS' } },
      { name: 'Riders', note: 'Naam aur phone', ...own('/pos/delivery-setup'), state: { tab: 'RIDERS' } },
    ],
  },
  {
    name: 'Accounting',
    items: [
      { name: 'Chart of accounts', note: 'Khaton ki list', words: 'khata', ...own('/accounts/chart') },
      { name: 'Automatic entries', note: 'Counter ki sale aur kharcha kahan likha jaye', words: 'links', ...own('/accounts/automatic') },
      { name: 'Years & months', note: 'Saal, mahina band karna', ...own('/accounts/years') },
    ],
  },
  {
    name: 'Users and security',
    items: [
      { name: 'Users', note: 'Login aur password', words: 'staff', ...own('/admin/users') },
      { name: 'Staff', note: 'Kaun kaam karta hai, kaun chhor gaya', words: 'banda mulazim rider waiter', ...own('/admin/staff') },
      { name: 'Positions', note: 'Kaam ki list', words: 'position ohda', to: '/admin/staff/positions', screen: '/admin/staff' },
      { name: 'Roles & permissions', note: 'Kaun kya kar sakta hai', words: 'ijazat', ...own('/admin/permissions') },
      { name: 'Devices and logins', note: 'Kaun kahan login hai', ...own('/admin/devices') },
      { name: 'Data import', note: 'CSV se data', words: 'excel', ...own('/admin/import') },
    ],
  },
  {
    name: 'This computer',
    items: [
      { name: 'Printing', note: 'Bill aur rider slip khud print', words: 'printer', to: `${THIS_COMPUTER_PATH}#printing`, allowed: usesCounterPrint },
      { name: 'Light or dark', note: 'Screen ka rang', words: 'theme', to: `${THIS_COMPUTER_PATH}#theme` },
      { name: 'Phone notifications', note: 'Phone par khabar', words: 'mobile', to: '/settings/notifications' },
    ],
  },
];

/** The groups with the settings this user may open; an empty group is left out. */
export function settingGroupsFor(user: CurrentUser): SettingGroup[] {
  const screens = new Set(navSectionsFor(user.permissions, user.role).flatMap(section => section.items.map(item => item.to)));
  const visible = (entry: SettingEntry) =>
    (entry.screen === undefined || screens.has(entry.screen)) &&
    (entry.permissions === undefined || canAny(user, entry.permissions)) &&
    (entry.allowed === undefined || entry.allowed(user));
  return SETTING_GROUPS.map(group => ({ ...group, items: group.items.filter(visible) })).filter(group => group.items.length > 0);
}

/** Every typed word must be in the setting's name, note, search words or group name. */
export function searchSettings(groups: readonly SettingGroup[], query: string): SettingGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...groups];
  return groups
    .map(group => ({
      ...group,
      items: group.items.filter(entry => {
        const text = [group.name, entry.name, entry.note, entry.words].join(' ').toLowerCase();
        return words.every(word => text.includes(word));
      }),
    }))
    .filter(group => group.items.length > 0);
}
