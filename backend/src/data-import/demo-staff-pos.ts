import type { Pool } from 'pg';
import type { AuthContext } from '../auth/context.js';
import type { IdentityConfig } from '../identity/config.js';
import { passwordMinLengthSchema } from '../identity/config.js';
import { UserService } from '../identity/application/user-service.js';
import { PASSWORD_MAX_LENGTH, type Role } from '../identity/domain/user.js';
import { PgIdentityRepository } from '../identity/persistence/pg-identity-repository.js';
import { BillSettingsService } from '../pos/application/bill-settings-service.js';
import { CustomerService } from '../pos/application/customer-service.js';
import { MenuService } from '../pos/application/menu-service.js';
import { RiderService } from '../pos/application/rider-service.js';
import { SetupService } from '../pos/application/setup-service.js';
import type { SetupKind } from '../pos/domain/schemas.js';
import { PgPosPaymentRepository } from '../pos/persistence/pg-pos-payment-repository.js';
import { PgPosRepository } from '../pos/persistence/pg-pos-repository.js';
import { PgPosRiderRepository } from '../pos/persistence/pg-pos-rider-repository.js';
import { DemoLoadRefused, demoDatabaseName, demoOwnerContext, type Queryable } from './demo-load.js';

/**
 * `npm run demo:staff -- --owner <username>`: 30 dummy staff logins and dummy
 * POS master data for a demo or test copy (owner request 2026-12-15, laptop
 * test copy). Same guards as demo:load (database name ending in _demo or
 * _test, an active Owner who is named in every audit row). Every record is
 * written through the module's own service (validation, audit, live data);
 * anything that already exists (same username / name / phone) is left as it
 * is, so a second run creates nothing.
 */

export const DEMO_STAFF_USAGE = 'Usage: npm run demo:staff -- --owner <owner username>   (the staff password comes from DEMO_STAFF_PASSWORD)';

/** The Owner username of `--owner <username>`, or null when the arguments are anything else. */
export function parseDemoStaffArgs(args: readonly string[]): string | null {
  if (args.length !== 2 || args[0] !== '--owner' || !args[1] || args[1].startsWith('-')) return null;
  return args[1];
}

/**
 * The one test password of all demo staff, from DEMO_STAFF_PASSWORD only (never
 * an argument, never a default). Refused when missing, shorter than
 * AUTH_PASSWORD_MIN_LENGTH (default 8) or longer than the password maximum.
 * Messages never contain the value.
 */
export function demoStaffPassword(env: Record<string, string | undefined>): { password: string; minLength: number } {
  const minLength = passwordMinLengthSchema.safeParse(env.AUTH_PASSWORD_MIN_LENGTH || undefined);
  if (!minLength.success) throw new DemoLoadRefused('Refused: AUTH_PASSWORD_MIN_LENGTH is not a valid number; nothing was changed.');
  const password = env.DEMO_STAFF_PASSWORD;
  if (!password) {
    throw new DemoLoadRefused('Refused: DEMO_STAFF_PASSWORD is not set. Set it (only for this command) to the test password of the demo staff; nothing was changed.');
  }
  if (password.length < minLength.data) {
    throw new DemoLoadRefused(`Refused: DEMO_STAFF_PASSWORD is shorter than ${minLength.data} characters (AUTH_PASSWORD_MIN_LENGTH); nothing was changed.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new DemoLoadRefused(`Refused: DEMO_STAFF_PASSWORD is longer than ${PASSWORD_MAX_LENGTH} characters; nothing was changed.`);
  }
  return { password, minLength: minLength.data };
}

/* ---------- the demo set ---------- */

/** The two KITCHEN locations of backend/demo-data/locations.csv (demo:load). */
export const DEMO_KITCHENS = ['Upper Kitchen', 'Lower Kitchen'] as const;

export const DEMO_DEPARTMENTS = ['BBQ', 'Karahi & Handi', 'Fast Food', 'Chinese', 'Drinks', 'Desserts'] as const;
type Department = typeof DEMO_DEPARTMENTS[number];

export interface DemoStaff {
  username: string;
  display_name: string;
  role: Exclude<Role, 'OWNER'>;
  kitchen?: typeof DEMO_KITCHENS[number];
  department?: Department;
}

/** 30 dummy staff: 3 Manager, 8 Cashier, 4 Store Keeper, 6 Kitchen, 3 Purchaser, 6 Station (one per department screen). */
export const DEMO_STAFF: readonly DemoStaff[] = Object.freeze([
  { username: 'ali.raza', display_name: 'Ali Raza', role: 'MANAGER' },
  { username: 'farhan.siddiqui', display_name: 'Farhan Siddiqui', role: 'MANAGER' },
  { username: 'nadia.hussain', display_name: 'Nadia Hussain', role: 'MANAGER' },
  { username: 'bilal.ahmed', display_name: 'Bilal Ahmed', role: 'CASHIER' },
  { username: 'usman.tariq', display_name: 'Usman Tariq', role: 'CASHIER' },
  { username: 'hamza.malik', display_name: 'Hamza Malik', role: 'CASHIER' },
  { username: 'ayesha.khan', display_name: 'Ayesha Khan', role: 'CASHIER' },
  { username: 'saad.qureshi', display_name: 'Saad Qureshi', role: 'CASHIER' },
  { username: 'zainab.fatima', display_name: 'Zainab Fatima', role: 'CASHIER' },
  { username: 'hassan.javed', display_name: 'Hassan Javed', role: 'CASHIER' },
  { username: 'sana.iqbal', display_name: 'Sana Iqbal', role: 'CASHIER' },
  { username: 'asif.mehmood', display_name: 'Asif Mehmood', role: 'STORE_KEEPER' },
  { username: 'kamran.akhtar', display_name: 'Kamran Akhtar', role: 'STORE_KEEPER' },
  { username: 'waqas.anjum', display_name: 'Waqas Anjum', role: 'STORE_KEEPER' },
  { username: 'shahid.nawaz', display_name: 'Shahid Nawaz', role: 'STORE_KEEPER' },
  { username: 'muhammad.aslam', display_name: 'Muhammad Aslam', role: 'KITCHEN', kitchen: 'Upper Kitchen' },
  { username: 'abdul.ghaffar', display_name: 'Abdul Ghaffar', role: 'KITCHEN', kitchen: 'Upper Kitchen' },
  { username: 'riaz.hussain', display_name: 'Riaz Hussain', role: 'KITCHEN', kitchen: 'Upper Kitchen' },
  { username: 'naveed.akram', display_name: 'Naveed Akram', role: 'KITCHEN', kitchen: 'Lower Kitchen' },
  { username: 'sajjad.haider', display_name: 'Sajjad Haider', role: 'KITCHEN', kitchen: 'Lower Kitchen' },
  { username: 'irfan.ullah', display_name: 'Irfan Ullah', role: 'KITCHEN', kitchen: 'Lower Kitchen' },
  { username: 'faisal.mehmood', display_name: 'Faisal Mehmood', role: 'PURCHASER' },
  { username: 'adnan.sheikh', display_name: 'Adnan Sheikh', role: 'PURCHASER' },
  { username: 'junaid.anwar', display_name: 'Junaid Anwar', role: 'PURCHASER' },
  { username: 'screen.bbq', display_name: 'BBQ Screen', role: 'STATION', department: 'BBQ' },
  { username: 'screen.karahi', display_name: 'Karahi & Handi Screen', role: 'STATION', department: 'Karahi & Handi' },
  { username: 'screen.fastfood', display_name: 'Fast Food Screen', role: 'STATION', department: 'Fast Food' },
  { username: 'screen.chinese', display_name: 'Chinese Screen', role: 'STATION', department: 'Chinese' },
  { username: 'screen.drinks', display_name: 'Drinks Screen', role: 'STATION', department: 'Drinks' },
  { username: 'screen.desserts', display_name: 'Desserts Screen', role: 'STATION', department: 'Desserts' },
]);

const CATEGORIES = ['BBQ', 'Naan & Roti', 'Karahi & Handi', 'Fast Food', 'Chinese', 'Drinks', 'Desserts'] as const;
type Category = typeof CATEGORIES[number];

const ADDON_GROUPS = [
  { name: 'Extras', addons: [{ name: 'Raita', price: '80' }, { name: 'Salad', price: '100' }, { name: 'Imli Chutney', price: '50' }] },
  { name: 'Burger & Pizza Add-ons', addons: [{ name: 'Cheese Slice', price: '80' }, { name: 'Jalapenos', price: '60' }, { name: 'Garlic Mayo Dip', price: '70' }] },
] as const;
type AddonGroup = typeof ADDON_GROUPS[number]['name'];

interface DemoMenuItem {
  name: string; category: Category; department: Department;
  sizes?: { name: string; price: string }[]; price?: string; addons?: AddonGroup[];
}
const half = (h: string, f: string) => [{ name: 'Half', price: h }, { name: 'Full', price: f }];

/** 30 menu items, prices in PKR (dummy). */
export const DEMO_MENU: readonly DemoMenuItem[] = Object.freeze([
  { name: 'Chicken Tikka', category: 'BBQ', department: 'BBQ', sizes: [{ name: 'Leg', price: '450' }, { name: 'Breast', price: '480' }], addons: ['Extras'] },
  { name: 'Chicken Malai Boti', category: 'BBQ', department: 'BBQ', sizes: half('650', '1200'), addons: ['Extras'] },
  { name: 'Beef Seekh Kabab', category: 'BBQ', department: 'BBQ', sizes: [{ name: '4 Pcs', price: '700' }, { name: '8 Pcs', price: '1350' }], addons: ['Extras'] },
  { name: 'Chicken Reshmi Kabab', category: 'BBQ', department: 'BBQ', sizes: half('600', '1150'), addons: ['Extras'] },
  { name: 'Mutton Chops', category: 'BBQ', department: 'BBQ', sizes: half('1400', '2700'), addons: ['Extras'] },
  { name: 'Plain Naan', category: 'Naan & Roti', department: 'BBQ', price: '40' },
  { name: 'Roghni Naan', category: 'Naan & Roti', department: 'BBQ', price: '70' },
  { name: 'Garlic Naan', category: 'Naan & Roti', department: 'BBQ', price: '100' },
  { name: 'Tandoori Roti', category: 'Naan & Roti', department: 'BBQ', price: '30' },
  { name: 'Chicken Karahi', category: 'Karahi & Handi', department: 'Karahi & Handi', sizes: half('1300', '2400'), addons: ['Extras'] },
  { name: 'Mutton Karahi', category: 'Karahi & Handi', department: 'Karahi & Handi', sizes: half('2400', '4600'), addons: ['Extras'] },
  { name: 'Chicken White Handi', category: 'Karahi & Handi', department: 'Karahi & Handi', sizes: half('1400', '2600'), addons: ['Extras'] },
  { name: 'Chicken Makhni Handi', category: 'Karahi & Handi', department: 'Karahi & Handi', sizes: half('1450', '2700'), addons: ['Extras'] },
  { name: 'Daal Mash', category: 'Karahi & Handi', department: 'Karahi & Handi', price: '550' },
  { name: 'Zinger Burger', category: 'Fast Food', department: 'Fast Food', price: '550', addons: ['Burger & Pizza Add-ons'] },
  { name: 'Chicken Shawarma', category: 'Fast Food', department: 'Fast Food', sizes: [{ name: 'Regular', price: '300' }, { name: 'Large', price: '450' }] },
  { name: 'Club Sandwich', category: 'Fast Food', department: 'Fast Food', price: '650', addons: ['Burger & Pizza Add-ons'] },
  { name: 'French Fries', category: 'Fast Food', department: 'Fast Food', sizes: [{ name: 'Regular', price: '250' }, { name: 'Large', price: '400' }] },
  { name: 'Chicken Tikka Pizza', category: 'Fast Food', department: 'Fast Food',
    sizes: [{ name: 'Small', price: '700' }, { name: 'Medium', price: '1300' }, { name: 'Large', price: '1900' }], addons: ['Burger & Pizza Add-ons'] },
  { name: 'Chicken Chowmein', category: 'Chinese', department: 'Chinese', price: '950' },
  { name: 'Egg Fried Rice', category: 'Chinese', department: 'Chinese', price: '850' },
  { name: 'Chicken Manchurian', category: 'Chinese', department: 'Chinese', price: '1100' },
  { name: 'Hot and Sour Soup', category: 'Chinese', department: 'Chinese', sizes: [{ name: 'Single', price: '350' }, { name: 'Family', price: '900' }] },
  { name: 'Soft Drink', category: 'Drinks', department: 'Drinks', sizes: [{ name: '345 ml', price: '120' }, { name: '1.5 Litre', price: '300' }] },
  { name: 'Mineral Water', category: 'Drinks', department: 'Drinks', sizes: [{ name: 'Small', price: '80' }, { name: 'Large', price: '150' }] },
  { name: 'Fresh Lime', category: 'Drinks', department: 'Drinks', price: '250' },
  { name: 'Mint Margarita', category: 'Drinks', department: 'Drinks', price: '350' },
  { name: 'Kheer', category: 'Desserts', department: 'Desserts', price: '300' },
  { name: 'Gulab Jamun', category: 'Desserts', department: 'Desserts', price: '200' },
  { name: 'Kulfi', category: 'Desserts', department: 'Desserts', price: '250' },
]);

const COUNTERS = ['Counter 1', 'Counter 2', 'Takeaway Counter'] as const;
const TABLES = Array.from({ length: 10 }, (_, index) => `Table ${index + 1}`);
const DELIVERY_AREAS = [
  { name: 'Gulberg', delivery_charge: '150', return_minutes: 45 },
  { name: 'Model Town', delivery_charge: '200', return_minutes: 50 },
  { name: 'Johar Town', delivery_charge: '250', return_minutes: 60 },
  { name: 'Township', delivery_charge: '150', return_minutes: 45 },
  { name: 'Garden Town', delivery_charge: '200', return_minutes: 50 },
] as const;
const RIDERS = [
  { name: 'Shahzad Ali', phone: '0300-0000201' }, { name: 'Rizwan Ahmed', phone: '0300-0000202' },
  { name: 'Babar Hussain', phone: '0300-0000203' }, { name: 'Tahir Mehmood', phone: '0300-0000204' },
  { name: 'Zeeshan Akhtar', phone: '0300-0000205' }, { name: 'Nasir Khan', phone: '0300-0000206' },
] as const;
const CUSTOMERS = [
  { name: 'Khalid Mehmood', phone: '0321-0000101', credit_limit: '5000' },
  { name: 'Shabana Riaz', phone: '0321-0000102', credit_limit: '10000' },
  { name: 'Amjad Pervaiz', phone: '0321-0000103', credit_limit: '15000' },
  { name: 'Rubina Aslam', phone: '0321-0000104', credit_limit: '20000' },
  { name: 'Haji Sharif', phone: '0321-0000105', credit_limit: '25000' },
] as const;
/**
 * 200 ordinary (non-credit) dummy customers with made-up Karachi addresses, generated
 * the same way on every run (so a re-run finds them by phone). The customer record has no
 * address field yet (the customer directory comes with POS-7), so the address is kept in
 * the customer's note, where the cashier sees it.
 */
const FIRST_NAMES = ['Ahmed', 'Bilal', 'Usman', 'Hamza', 'Faisal', 'Imran', 'Kamran', 'Saad', 'Waqas', 'Junaid',
  'Ayesha', 'Fatima', 'Sana', 'Hina', 'Maryam', 'Nadia', 'Saima', 'Zainab', 'Rabia', 'Mehwish'] as const;
const LAST_NAMES = ['Khan', 'Siddiqui', 'Qureshi', 'Sheikh', 'Butt', 'Malik', 'Ansari', 'Hashmi', 'Rizvi', 'Baig'] as const;
const KARACHI_AREAS = ['Gulshan-e-Iqbal Block 13-D', 'Gulistan-e-Jauhar Block 15', 'North Nazimabad Block H', 'DHA Phase 6',
  'Clifton Block 5', 'PECHS Block 2', 'Federal B Area Block 10', 'Nazimabad No. 3', 'Bahadurabad', 'Tariq Road',
  'Malir Cantt', 'Korangi No. 5', 'Saddar', 'Shah Faisal Colony', 'Gulberg Block 7', 'North Karachi Sector 11-A',
  'Scheme 33', 'Model Colony', 'Defence View', 'Garden East'] as const;
export const BULK_CUSTOMERS: ReadonlyArray<{ name: string; phone: string; note: string }> = Array.from({ length: 200 }, (_, i) => ({
  name: `${FIRST_NAMES[i % FIRST_NAMES.length]} ${LAST_NAMES[Math.floor(i / FIRST_NAMES.length) % LAST_NAMES.length]}`,
  phone: `0333-${String(1001 + i).padStart(7, '0')}`,
  note: `Address: House ${(i * 7) % 250 + 1}, Street ${(i % 18) + 1}, ${KARACHI_AREAS[i % KARACHI_AREAS.length]}, Karachi`,
}));
/**
 * Card (as in the branch's starting methods; the service adds Card itself only
 * at the first day start of a branch without methods) and two online methods.
 * Cash and Credit (udhaar) are added by the service whenever missing.
 */
const PAYMENT_METHODS = [
  { name: 'Card', kind: 'CARD', reference_required: false, sort_order: 2 },
  { name: 'JazzCash', kind: 'ONLINE', reference_required: true, sort_order: 3 },
  { name: 'Easypaisa', kind: 'ONLINE', reference_required: true, sort_order: 4 },
] as const;

/* ---------- seeding ---------- */

export interface StaffLine { username: string; display_name: string; role: string; created: boolean }
export interface DemoStaffPosResult {
  users: StaffLine[];
  /** Per record kind: how many were created now and how many already existed. */
  counts: Record<string, { created: number; existing: number }>;
}

/**
 * A record of the Owner's branch by name, compared like the POS name keys.
 * `table` is always one of the constants below, never input.
 */
const NAMED_TABLES = {
  department: 'pos_department', counter: 'pos_counter', table: 'pos_table', category: 'menu_category', addonGroup: 'menu_addon_group',
  item: 'menu_item', area: 'pos_delivery_area', rider: 'pos_rider', method: 'pos_payment_method',
} as const;
async function findByName(db: Queryable, table: keyof typeof NAMED_TABLES, branchId: string, name: string): Promise<string | null> {
  const sql = `SELECT id FROM ${NAMED_TABLES[table]} WHERE branch_id = $1 AND pos_name_key(name) = pos_name_key($2) LIMIT 1`;
  return (await db.query<{ id: string }>(sql, [branchId, name])).rows[0]?.id ?? null;
}

/** UserService.create reads only passwordMinLength; this process signs no tokens, so no login secret is held. */
function staffConfig(passwordMinLength: number): IdentityConfig {
  return {
    jwtSecret: '', passwordMinLength, lockoutThreshold: 5, lockoutMinutes: 15, accessTokenMinutes: 15, sessionIdleMinutes: 30,
    sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
  };
}

/**
 * Seeds the demo staff and POS data as the named active Owner. Refuses
 * (DemoLoadRefused, nothing written) a database not ending in _demo / _test,
 * a user who is not an active Owner, and a database without the demo
 * kitchens (demo:load not run yet). Each record is its own service call: a
 * failure stops the run with the error, what was already made stays, and a
 * new run continues where it stopped.
 */
export async function seedDemoStaffPos(options: {
  pool: Pool; ownerUsername: string; password: string; passwordMinLength: number; log?: (line: string) => void; now?: () => Date;
}): Promise<DemoStaffPosResult> {
  const log = options.log ?? (() => {});
  const { pool } = options;
  const database = await demoDatabaseName(pool);
  const owner: AuthContext = await demoOwnerContext(pool, options.ownerUsername, database);
  const branchId = owner.branchId;

  const kitchens = new Map<string, string>();
  for (const name of DEMO_KITCHENS) {
    const row = (await pool.query<{ id: string }>(
      `SELECT id FROM stock_location WHERE branch_id = $1 AND lower(name) = lower($2) AND location_type = 'KITCHEN' AND active`, [branchId, name],
    )).rows[0];
    if (row) kitchens.set(name, row.id);
  }
  const missing = DEMO_KITCHENS.filter(name => !kitchens.has(name));
  if (missing.length > 0) {
    throw new DemoLoadRefused(`Refused: "${database}" has no active kitchen location ${missing.map(name => `"${name}"`).join(', ')} in branch ${branchId}. Run npm run demo:load -- --owner ${options.ownerUsername} first; nothing was changed.`);
  }

  const posRepository = new PgPosRepository(pool);
  const paymentRepository = new PgPosPaymentRepository(pool);
  const setup = new SetupService(posRepository);
  const menu = new MenuService(posRepository);
  const methods = new BillSettingsService(paymentRepository);
  const customers = new CustomerService(paymentRepository);
  const riders = new RiderService(new PgPosRiderRepository(pool));
  const users = new UserService(new PgIdentityRepository(pool), staffConfig(options.passwordMinLength), options.now ?? (() => new Date()));

  const counts: DemoStaffPosResult['counts'] = {};
  /** The id of the named record, made through `create` when it does not exist yet. */
  const ensure = async (kind: string, find: () => Promise<string | null>, create: () => Promise<string>): Promise<string> => {
    const tally = counts[kind] ?? (counts[kind] = { created: 0, existing: 0 });
    const found = await find();
    if (found) { tally.existing++; return found; }
    const id = await create();
    tally.created++;
    return id;
  };
  const setupRecord = (kind: SetupKind, key: keyof typeof NAMED_TABLES, name: string, sortOrder: number) => ensure(key, () => findByName(pool, key, branchId, name),
    async () => ((await setup.create(kind, { name, sort_order: sortOrder }, owner)).value as { id: string }).id);

  log(`Seeding demo staff and POS data into "${database}" as Owner "${options.ownerUsername}" (branch ${branchId}).`);

  const departments = new Map<string, string>();
  for (const [index, name] of DEMO_DEPARTMENTS.entries()) departments.set(name, await setupRecord('DEPARTMENT', 'department', name, index + 1));
  for (const [index, name] of COUNTERS.entries()) await setupRecord('COUNTER', 'counter', name, index + 1);
  for (const [index, name] of TABLES.entries()) await setupRecord('TABLE', 'table', name, index + 1);

  const staff: StaffLine[] = [];
  const userTally = counts.user ?? (counts.user = { created: 0, existing: 0 });
  for (const person of DEMO_STAFF) {
    const existing = (await pool.query<{ display_name: string; role: string }>(
      'SELECT display_name, role FROM app_user WHERE lower(username) = lower($1)', [person.username],
    )).rows[0];
    if (existing) {
      userTally.existing++;
      staff.push({ username: person.username, display_name: existing.display_name, role: existing.role, created: false });
      continue;
    }
    await users.create(owner, {
      username: person.username, display_name: person.display_name, role: person.role, branch_id: branchId,
      ...(person.kitchen ? { kitchen_location_id: kitchens.get(person.kitchen) } : {}),
      ...(person.department ? { pos_department_id: departments.get(person.department) } : {}),
      temporary_password: options.password,
    }, { ip: null, userAgent: null });
    userTally.created++;
    staff.push({ username: person.username, display_name: person.display_name, role: person.role, created: true });
  }

  const categories = new Map<string, string>();
  for (const [index, name] of CATEGORIES.entries()) {
    categories.set(name, await ensure('category', () => findByName(pool, 'category', branchId, name),
      async () => (await menu.createCategory({ name, sort_order: index + 1 }, owner)).value.id));
  }
  const addonGroups = new Map<string, string>();
  for (const [index, group] of ADDON_GROUPS.entries()) {
    addonGroups.set(group.name, await ensure('addonGroup', () => findByName(pool, 'addonGroup', branchId, group.name),
      async () => (await menu.createAddonGroup({
        name: group.name, sort_order: index + 1, addons: group.addons.map((addon, order) => ({ ...addon, sort_order: order + 1 })),
      }, owner)).value.id));
  }
  for (const [index, item] of DEMO_MENU.entries()) {
    await ensure('item', () => findByName(pool, 'item', branchId, item.name), async () => (await menu.createItem({
      kind: 'ITEM', name: item.name, category_id: categories.get(item.category), department_id: departments.get(item.department),
      sort_order: index + 1,
      ...(item.sizes ? { sizes: item.sizes.map((size, order) => ({ ...size, sort_order: order + 1 })) } : { price: item.price }),
      ...(item.addons ? { addon_group_ids: item.addons.map(name => addonGroups.get(name)) } : {}),
    }, owner)).value.id);
  }

  for (const [index, area] of DELIVERY_AREAS.entries()) {
    await ensure('area', () => findByName(pool, 'area', branchId, area.name),
      async () => (await riders.createArea(owner, { ...area, sort_order: index + 1 })).id);
  }
  for (const rider of RIDERS) {
    await ensure('rider', () => findByName(pool, 'rider', branchId, rider.name), async () => (await riders.createRider(owner, rider)).id);
  }
  for (const customer of CUSTOMERS) {
    await ensure('customer', async () => (await pool.query<{ id: string }>(
      'SELECT id FROM pos_customer WHERE branch_id = $1 AND phone_key = pos_phone_key($2) LIMIT 1', [branchId, customer.phone],
    )).rows[0]?.id ?? null, async () => (await customers.create(owner, { ...customer, credit_allowed: true })).id);
  }
  for (const customer of BULK_CUSTOMERS) {
    await ensure('customer', async () => (await pool.query<{ id: string }>(
      'SELECT id FROM pos_customer WHERE branch_id = $1 AND phone_key = pos_phone_key($2) LIMIT 1', [branchId, customer.phone],
    )).rows[0]?.id ?? null, async () => (await customers.create(owner, { ...customer, credit_allowed: false, credit_limit: '0' })).id);
  }
  for (const method of PAYMENT_METHODS) {
    // Any existing method of the kind counts for Card (an Owner may have renamed it).
    const find = method.kind === 'CARD'
      ? async () => (await pool.query<{ id: string }>(`SELECT id FROM pos_payment_method WHERE branch_id = $1 AND kind = 'CARD' LIMIT 1`, [branchId])).rows[0]?.id ?? null
      : () => findByName(pool, 'method', branchId, method.name);
    await ensure('paymentMethod', find, async () => (await methods.createMethod(owner, method)).id);
  }

  for (const [kind, tally] of Object.entries(counts)) log(`${kind}: ${tally.created} new, ${tally.existing} already existed`);
  return { users: staff, counts };
}

/** The staff table the command prints: username, display name, role (never a password). */
export function formatStaffTable(lines: readonly StaffLine[]): string {
  const header = { username: 'Username', display_name: 'Display name', role: 'Role', status: 'Status' };
  const rows = [header, ...lines.map(line => ({ ...line, status: line.created ? 'new' : 'already existed' }))];
  const width = (key: keyof typeof header) => Math.max(...rows.map(row => row[key].length));
  const [u, d, r] = [width('username'), width('display_name'), width('role')];
  return rows.map(row => `${row.username.padEnd(u)}  ${row.display_name.padEnd(d)}  ${row.role.padEnd(r)}  ${row.status}`).join('\n');
}
