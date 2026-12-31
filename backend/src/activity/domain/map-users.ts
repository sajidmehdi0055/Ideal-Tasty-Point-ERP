import type { Change } from './activity-types.js';
import { changed, created, date, HIDDEN_CHANGED, isObject, NAME_MISSING, qty, scalar, txt, words, yesNo, type ActionEntry, type DerivedField, type RowView } from './row-view.js';
import { ROLE_WORDS } from './words.js';

/**
 * Mahir 11.1: the section "Users and logins" (identity_audit; Mahir 11.5: staff_audit). The person who did it is the actor, or, on a login
 * that names nobody, the person of the login; without either the username was unknown and is never shown (contract 5.7).
 */
const target = (x: RowView) => x.self('person');
const aboutSelf = (x: RowView) => x.row.entity_id === null || x.row.entity_id === x.row.actor_id;
const COUNTER_WHERE = 'Counter par ijazat';
const loginWhere = (x: RowView) => (x.after('source') === 'counter-approval' ? COUNTER_WHERE : null);

function failedText(x: RowView): string {
  if (x.row.actor_id === null) return 'Na-maloom naam se login ki koshish';
  if (x.after('source') === 'counter-approval') {
    return x.row.entity_id === null ? 'ne counter par na-maloom naam se ijazat ki koshish ki' : `ne ${target(x)} ka password ghalat dala`;
  }
  if (x.after('source') === 'change-password') return 'ne purana password ghalat dala';
  switch (x.after('reason')) {
    case 'WRONG_PASSWORD': return 'ka password ghalat dala gaya';
    case 'ACCOUNT_LOCKED': return 'ke band login par koshish hui';
    default: return 'ka login nahi hua';
  }
}
const lockedText = (x: RowView) => (aboutSelf(x) ? 'ka login ghalat password se band hua' : `ne ${target(x)} ka password baar baar ghalat dala, login band hua`);

type Code = { code: string; effect: string | null };
/** The codes of a permission change: plain codes of a role, or a person's Allow / Block. */
function codesOf(value: unknown): Code[] {
  return (Array.isArray(value) ? value : []).flatMap((entry): Code[] => {
    if (typeof entry === 'string') return [{ code: entry, effect: null }];
    return isObject(entry) && typeof entry.code === 'string' ? [{ code: entry.code, effect: scalar(entry.effect) }] : [];
  });
}
const BY_ROLE = 'Role ke mutabiq';
const effectText = (entry: Code | undefined) => (entry === undefined ? BY_ROLE : entry.effect === 'DENY' ? 'Nahi' : 'Haan');
function permissionChanges(x: RowView): Change[] {
  const [added, removed] = [codesOf(x.after('added')), codesOf(x.after('removed'))];
  const label = (code: string) => x.name('permission', code) ?? code;
  if (x.after('scope') === 'USER') {
    const codes = [...new Set([...added, ...removed].map(entry => entry.code))];
    return codes.map(code => ({
      label: label(code), kind: 'yes_no', before: effectText(removed.find(entry => entry.code === code)), after: effectText(added.find(entry => entry.code === code)),
    }));
  }
  return [
    ...added.map(({ code }) => ({ label: label(code), kind: 'yes_no' as const, before: 'Nahi', after: 'Haan' })),
    ...removed.map(({ code }) => ({ label: label(code), kind: 'yes_no' as const, before: 'Haan', after: 'Nahi' })),
  ];
}
/** The details name `before` / `after` of a person or a custom role inside the row's one object. */
const inside = (key: string, label: string, shown: (value: unknown, x: RowView) => string | null): DerivedField => ({
  derive: x => {
    const [before, after] = [x.after(`before.${key}`), x.after(`after.${key}`)];
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) return [];
    return [{ label, kind: 'text', before: shown(before, x), after: shown(after, x) ?? 'Khali' }];
  },
});
const plain = (value: unknown) => scalar(value);
const haan = (value: unknown) => (typeof value === 'boolean' ? (value ? 'Haan' : 'Nahi') : null);
const roleWord = (value: unknown) => { const code = scalar(value); return code === null ? null : ROLE_WORDS[code] ?? code; };
const userFields = [
  inside('display_name', 'Naam', plain), inside('role', 'Role', roleWord), inside('custom_role_name', 'Custom role', plain), inside('active', 'Chalu', haan),
  inside('kitchen_location_id', 'Kitchen', (value, x) => x.name('location', value)), inside('pos_department_id', 'Department', (value, x) => x.name('department', value)),
];

function permissionsText(x: RowView): string {
  if (x.after('scope') === 'USER') return `ne ${target(x)} ki ijazat badli`;
  if (x.after('scope') !== 'CUSTOM_ROLE') return `ne ${roleWord(x.after('role')) ?? NAME_MISSING} role ki ijazat badli`;
  const name = x.text('after.name') ?? NAME_MISSING;
  switch (x.after('action')) {
    case 'CREATED': return `ne naya role ${name} banaya`;
    case 'SWITCHED_ON': return `ne role ${name} chalu kiya`;
    case 'SWITCHED_OFF': return `ne role ${name} band kiya`;
    default: return `ne ${name} role ki ijazat badli`;
  }
}

/** Mahir 11.5: the audit row carries the names as they were; of a phone only that it changed (contract 6). */
const staffFields = [
  txt('name', 'Naam'), { derive: (x: RowView) => (x.after('phone_changed') === true ? [{ label: 'Phone', kind: 'hidden' as const, before: null, after: HIDDEN_CHANGED }] : []) },
  txt('position_name', 'Kaam'), txt('department', 'Department'), date('joined_on', 'Kab se kaam par'), date('left_on', 'Kaam chhora'), txt('note', 'Note'),
  txt('login_name', 'Login'), txt('rider_name', 'Rider'), txt('waiter_name', 'Waiter'),
];
const staffName = (x: RowView) => x.text('name') ?? NAME_MISSING;

export const USER_ENTRIES: Readonly<Record<string, ActionEntry>> = {
  'LOGIN LOGIN_SUCCEEDED': { text: () => 'ne login kiya', fields: [] },
  'LOGIN LOGIN_FAILED': { text: failedText, where: loginWhere, fields: [] },
  'LOGIN ACCOUNT_LOCKED': {
    text: lockedText, where: loginWhere,
    fields: [
      { derive: () => [{ label: 'Login', kind: 'text', before: 'Khula', after: 'Band' }] }, qty('failed_attempts', 'Ghalat koshish'), date('locked_until', 'Kab tak band'),
    ],
  },
  'LOGIN LOGOUT': { text: () => 'ne logout kiya', fields: [] },
  'LOGIN REFRESH_REUSE_DETECTED': { text: () => 'ka purana login dobara istemal hua, is liye band kiya', fields: [] },
  'LOGIN PASSWORD_CHANGED': { text: () => 'ne apna password badla', fields: [] },
  'LOGIN PASSWORD_RESET': {
    text: x => (aboutSelf(x) ? 'ne apna password naya rakha' : `ne ${target(x)} ka password naya rakha`),
    fields: [yesNo('was_locked', 'Login band tha'), qty('sessions_revoked', 'Kitne login band hue')],
  },
  'LOGIN USER_CREATED': {
    text: x => (aboutSelf(x) ? 'ka naya login bana' : `ne ${target(x)} ka naya login banaya`),
    fields: [txt('display_name', 'Naam'), txt('username', 'Username'), words('role', 'Role', ROLE_WORDS), txt('custom_role_name', 'Custom role')],
  },
  'LOGIN USER_UPDATED': {
    text: x => {
      const roleChanged = x.after('after.role') !== undefined || x.after('after.custom_role_id') !== undefined;
      const what = roleChanged ? 'ka role badla' : 'ka login badla';
      return aboutSelf(x) ? `ne apna ${what.slice(3)}` : `ne ${target(x)} ${what}`;
    },
    fields: userFields,
  },
  'LOGIN PERMISSIONS_CHANGED': {
    text: permissionsText, where: () => 'Roles and permissions',
    fields: [
      inside('name', 'Naam', plain), inside('description', 'Tafseel', plain), inside('active', 'Chalu', haan), { derive: permissionChanges },
    ],
  },
  'LOGIN SESSIONS_REVOKED': {
    text: x => (aboutSelf(x) ? 'ne apne sab login band kiye' : `ne ${target(x)} ke sab login band kiye`), fields: [qty('sessions_revoked', 'Kitne login band hue')],
  },
  'LOGIN SESSION_REVOKED': { text: x => (aboutSelf(x) ? 'ne apna ek login band kiya' : `ne ${target(x)} ka ek login band kiya`), fields: [] },
  'LOGIN APPROVAL_PHONE_STARTED': { text: () => 'ne apna phone ijazat dene ke liye lagaya', fields: [] },
  'LOGIN APPROVAL_PHONE_ENDED': {
    text: x => (aboutSelf(x) ? 'ka ijazat wala phone band hua' : `ne ${target(x)} ka ijazat wala phone band kiya`), fields: [],
  },
  'STAFF CREATE': { text: x => `ne ${staffName(x)} ko staff mein daala`, fields: staffFields },
  'STAFF UPDATE': { text: x => `ne ${staffName(x)} ka staff record badla`, fields: staffFields },
  'STAFF LEFT': { text: x => `ne likha ke ${staffName(x)} ne kaam chhor diya`, fields: staffFields },
  'STAFF BACK': { text: x => `ne ${staffName(x)} ko wapas kaam par liya`, fields: staffFields },
  'STAFF_POSITION CREATE': created('kaam', []),
  'STAFF_POSITION UPDATE': changed('kaam', [txt('name', 'Naam'), yesNo('active', 'Chalu')]),
};
