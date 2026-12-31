import { ApiError, apiClient, codeSuffix, downloadCsv } from '../../lib/api-client';
import { queryString } from '../../lib/paging';

/** Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 5): the staff record. */
export type LinkKind = 'LOGIN' | 'RIDER' | 'WAITER';
interface Linked { id: string; name: string; active: boolean }
export interface StaffRow {
  id: string;
  name: string;
  phone: string | null;
  position: { id: string; name: string };
  department: string | null;
  joined_on: string | null;
  /** null = at work. */
  left_on: string | null;
  note: string | null;
  version: number;
  login: (Linked & { role_label: string }) | null;
  rider: Linked | null;
  waiter: Linked | null;
  still_open: LinkKind[];
}
/** One person: the rider's own phone and what he has out, with `pos.rider.view` only; his open shift with `pos.shift.manage`. */
export interface StaffDetail extends StaffRow {
  open_shift?: boolean;
  rider: (Linked & { phone?: string; out_orders?: number; outstanding?: string; debt?: string }) | null;
}
export interface StaffPosition { id: string; name: string; active: boolean; staff_count: number }
export interface FreeEntry { kind: LinkKind; id: string; name: string; phone: string | null; role_label: string | null }
export interface StaffChoices { positions: StaffPosition[]; closed_positions: StaffPosition[]; departments: string[]; entries: FreeEntry[]; other_logins: FreeEntry[] }
export type Step = 'OFF' | 'ON' | 'ALREADY' | 'OWNER_NOTIFIED' | null;
export interface MarkResult { staff: StaffDetail; done: { login: Step; rider: Step; waiter: Step } }
export interface StaffFilters { state: string; position_id?: string | undefined; department?: string | undefined; search?: string | undefined }
/** The fields a form sends; a link is an id, null or "NEW". */
export interface StaffInput {
  name?: string; phone?: string | null; position_id?: string; department?: string | null; joined_on?: string | null; left_on?: string; note?: string | null;
  login_id?: string | null; rider?: string | null; waiter?: string | null; confirm_same?: boolean;
}

export const listStaff = (filters: StaffFilters) => apiClient.get<StaffRow[]>(`/api/staff${queryString({ ...filters })}`);
export const downloadStaff = (filters: StaffFilters) => downloadCsv(`/api/staff.csv${queryString({ ...filters })}`, 'staff.csv');
export const readStaff = (id: string) => apiClient.get<StaffDetail>(`/api/staff/${encodeURIComponent(id)}`);
export const readChoices = () => apiClient.get<StaffChoices>('/api/staff/choices');
export const createStaff = (input: StaffInput, key: string) => apiClient.post<StaffDetail>('/api/staff', input, { headers: { 'Idempotency-Key': key } });
export const patchStaff = (id: string, version: number, input: StaffInput) => apiClient.patch<StaffDetail>(`/api/staff/${id}`, { ...input, version });
export const leaveStaff = (id: string, version: number, left_on: string) => apiClient.post<MarkResult>(`/api/staff/${id}/leave`, { version, left_on });
export const backStaff = (id: string, version: number) => apiClient.post<MarkResult>(`/api/staff/${id}/back`, { version });
export const listPositions = () => apiClient.get<StaffPosition[]>('/api/staff/positions');
export const createPosition = (name: string) => apiClient.post<StaffPosition>('/api/staff/positions', { name });
export const patchPosition = (id: string, patch: { name?: string; active?: boolean }) => apiClient.patch<StaffPosition>(`/api/staff/positions/${id}`, patch);

const MESSAGES: Record<string, string> = {
  STAFF_NOT_FOUND: 'Yeh banda staff ki list mein nahi mila.',
  STAFF_CHANGED: 'Is record ko abhi kisi aur ne badla hai. Naya record dekh kar dobara karein.',
  STAFF_POSITION_CLOSED: 'Yeh kaam band hai, doosra chunein.',
  STAFF_POSITION_NOT_FOUND: 'Yeh kaam list mein nahi mila.',
  DUPLICATE_POSITION_NAME: 'Is naam ka kaam pehle se list mein hai.',
  STAFF_SELF: 'Apne aap ko koi khud nahi likh sakta. Doosra Owner ya Manager karega.',
  STAFF_OWNER_RECORD: 'Yeh Owner ka record hai, sirf doosra Owner kar sakta hai.',
  STAFF_LEFT_LINKS: 'Jo chhor gaya us ka login, rider aur waiter wahi rehte hain. Pehle "Wapas kaam par" karein.',
  STAFF_LEFT_STILL_ON: 'Rider ya waiter isi waqt chalu hua, dobara dabayein.',
  STAFF_LOGIN_OWNER_ONLY: 'Login sirf Owner jor sakta hai.',
  STAFF_LOGIN_INVALID: 'Yeh login nahi jor sakte: kisi bande ka login chunein, department screen ka nahi.',
  STAFF_DATE_FUTURE: 'Tareekh aaj ya us se pehle ki ho.',
  STAFF_DATE_ORDER: 'Chhorne ki tareekh kaam shuru hone se pehle ki nahi ho sakti.',
  DUPLICATE_RIDER_NAME: 'Is naam ka rider pehle se hai.',
  DUPLICATE_WAITER_NAME: 'Is naam ka waiter pehle se hai.',
  LAST_OWNER: 'Yeh aakhri Owner hai, is ka login band nahi ho sakta.',
  CANNOT_CHANGE_SELF: 'Apna login koi khud band nahi kar sakta.',
};

export function describeStaffError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Kuch ghalat ho gaya, dobara koshish karein.';
  // The live copy's own words are Roman Urdu already.
  if (error.code === 'NETWORK_ERROR' || error.code === 'COPY_READ_ONLY') return error.message;
  if (error.code === 'STAFF_LINK_TAKEN') return `Yeh pehle se ${(error.details?.staff as StaffRow | undefined)?.name ?? 'kisi aur'} ke record mein hai.`;
  const known = MESSAGES[error.code];
  if (known) return known;
  if (error.status === 401) return 'Login khatam ho gaya, dobara login karein.';
  if (error.status === 403) return 'Aap ko is ki ijazat nahi.';
  return `Yeh nahi ho saka, dobara koshish karein. ${codeSuffix(error)}`;
}
