import { csvFile, karachiDateTime, text, type Cell } from '../../platform/text/csv.js';
import { KIND_LABELS, SECTION_LABELS, type Activity, type ActivityLogRow, type Change, type IdsByEntity, type NamesByEntity } from './activity-types.js';
import { entryOf } from './field-map.js';
import { changesOf, NAME_MISSING, Names, RowView } from './row-view.js';
import { ROLE_WORDS } from './words.js';

/** The last guard of every sentence and place: what a row does not name reads "(naam nahi mila)", never "null". */
const spoken = (sentence: string) => sentence.replace(/\b(null|undefined)\b/g, NAME_MISSING);

/** One row as the list answers it: the sentence, the place and the mapped fields. Raw `before / after` never leave this function. */
function presentRow(row: ActivityLogRow, names: Names): Activity {
  const x = new RowView(row, names);
  const entry = entryOf(row);
  const order = entry.order?.(x) ?? null;
  const where = entry.where?.(x) ?? null;
  return {
    id: row.id, at: row.at, section: row.section, kind: row.kind, important: row.important,
    who: row.actor_id === null ? null : { id: row.actor_id, name: x.person(row.actor_id)!, role: row.actor_role },
    text: spoken(entry.text(x)), where: where === null ? null : spoken(where),
    // Contract 5.6: the address the server saw, only on the rows of "Users and logins".
    ...(row.section === 'USERS' && row.ip !== null ? { ip: row.ip } : {}),
    ...(order !== null && order !== NAME_MISSING ? { order_number: order } : {}),
    ...changesOf(x, entry),
  };
}

/**
 * The rows with their names. `load` reads the names of the ids that the sentences and fields asked for; a name can
 * lead to one more (a recipe's menu size), so it is asked again until nothing new is needed (at most 3 times).
 */
export async function present(rows: readonly ActivityLogRow[], load: (ids: IdsByEntity) => Promise<NamesByEntity>): Promise<Activity[]> {
  const found: Record<string, Map<string, Readonly<Record<string, string | null>>>> = {};
  const tried = new Set<string>();
  for (let round = 0; ; round += 1) {
    const names = new Names(found);
    const answer = rows.map(row => presentRow(row, names));
    const wanted = Object.fromEntries(Object.entries(names.missing())
      .map(([entity, ids]) => [entity, ids.filter(id => !tried.has(`${entity}:${id}`))] as const).filter(([, ids]) => ids.length > 0));
    if (round === 3 || Object.keys(wanted).length === 0) return answer;
    for (const [entity, ids] of Object.entries(wanted)) for (const id of ids) tried.add(`${entity}:${id}`);
    for (const [entity, map] of Object.entries(await load(wanted))) {
      found[entity] ??= new Map();
      for (const [id, name] of map) found[entity].set(id, name);
    }
  }
}

/** "Qeemat: Rs 1,350 → Rs 1,450", "Wajah: Kharab hua". */
export function changeText(change: Change): string {
  const sides = [change.before, change.after].filter(side => side !== null).join(' → ');
  return `${change.label}: ${sides}${change.after === null ? ' →' : ''}`;
}

const COLUMNS = ['Time', 'Who', 'Role', 'Section', 'Kind', 'What', 'Where', 'Details'] as const;
/** The export (contract 7): the same sentences and fields as the screen; the IP only for one who may see logins. */
export function activityCsv(rows: readonly Activity[], withIp: boolean): string {
  return csvFile([...COLUMNS, ...(withIp ? ['IP'] : [])], rows.map((row): Cell[] => [
    text(karachiDateTime(row.at)), text(row.who?.name), text(row.who?.role ? ROLE_WORDS[row.who.role] ?? row.who.role : null), text(SECTION_LABELS[row.section]),
    text(KIND_LABELS[row.kind]), text(row.text), text(row.where),
    text([...row.changes.map(changeText), ...(row.more_changes > 0 ? [`aur ${row.more_changes}`] : [])].join('; ')),
    ...(withIp ? [text(row.ip)] : []),
  ]));
}
