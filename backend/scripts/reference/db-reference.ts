import type { QueryResult, QueryResultRow } from 'pg';
import { cell, code, document, oneLine, table } from './markdown.js';

/** Only a test or demo database may be read (never erp_local or one with real data). */
export const REFERENCE_DATABASE_NAME = /_(test|demo)$/;

export class ReferenceRefused extends Error {}

export function assertReferenceDatabaseName(name: string): void {
  if (!REFERENCE_DATABASE_NAME.test(name)) {
    throw new ReferenceRefused(`Refused: the database "${name}" does not end in _test or _demo. The reference is generated from a freshly migrated test or demo database; nothing was read.`);
  }
}

export interface Queryable {
  query<R extends QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<R>>;
}

/** node-pg-migrate's own table: listed as "Applied migrations", not as a table. */
const MIGRATIONS_TABLE = 'pgmigrations';

/** pg_constraint.contype → section title, in the order the sections appear. */
const CONSTRAINT_SECTIONS: readonly [string, string][] = [
  ['p', 'Primary key'], ['f', 'Foreign keys'], ['u', 'Unique constraints'], ['x', 'Exclusion constraints'], ['c', 'Check constraints'], ['t', 'Constraint triggers'],
];

/**
 * docs/reference/DATABASE.md, generated from the real schema `schema` via
 * pg_catalog: tables (comments), columns (type, nullability, default,
 * comment), constraints (primary, foreign, unique, check), indexes (unique,
 * partial), triggers, sequences, views, functions, and the applied migrations.
 * The connection's search_path must be `schema`, so definitions come back
 * unqualified; any remaining `schema.` prefix is removed, so a test schema and
 * `public` give the same text. Everything is sorted by name; nothing depends
 * on OIDs or on when the migrations ran.
 */
export async function renderDatabaseReference(db: Queryable, schema: string): Promise<string> {
  const strip = (text: string | null) => (text ?? '').replace(new RegExp(`(?<![\\w"])("${escapeRegExp(schema)}"|${escapeRegExp(schema)})\\.`, 'g'), '');

  const migrations = (await db.query<{ name: string }>(
    `SELECT name FROM ${quoteIdent(schema)}.${MIGRATIONS_TABLE} ORDER BY run_on, id`,
  )).rows.map(row => row.name);

  const tables = (await db.query<{ name: string; comment: string | null }>(
    `SELECT c.relname AS name, obj_description(c.oid, 'pg_class') AS comment
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname <> $2
      ORDER BY c.relname COLLATE "C"`, [schema, MIGRATIONS_TABLE],
  )).rows;

  const columns = (await db.query<{ table: string; name: string; type: string; not_null: boolean; default: string | null; identity: string; generated: string; comment: string | null }>(
    `SELECT c.relname AS table, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null,
            pg_get_expr(d.adbin, d.adrelid) AS default, a.attidentity AS identity, a.attgenerated AS generated,
            col_description(c.oid, a.attnum) AS comment
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY c.relname COLLATE "C", a.attnum`, [schema],
  )).rows;

  const constraints = (await db.query<{ table: string; name: string; kind: string; definition: string }>(
    `SELECT c.relname AS table, con.conname AS name, con.contype AS kind, pg_get_constraintdef(con.oid, true) AS definition
       FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
      ORDER BY c.relname COLLATE "C", con.conname COLLATE "C"`, [schema],
  )).rows;

  const indexes = (await db.query<{ table: string; name: string; unique: boolean; primary: boolean; partial: boolean; constraint: string | null; definition: string }>(
    `SELECT t.relname AS table, i.relname AS name, x.indisunique AS unique, x.indisprimary AS primary,
            x.indpred IS NOT NULL AS partial, con.conname AS constraint, pg_get_indexdef(x.indexrelid) AS definition
       FROM pg_index x
       JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
       LEFT JOIN pg_constraint con ON con.conindid = x.indexrelid AND con.conrelid = x.indrelid AND con.contype IN ('p', 'u', 'x')
      WHERE n.nspname = $1 AND t.relkind IN ('r', 'p')
      ORDER BY t.relname COLLATE "C", i.relname COLLATE "C"`, [schema],
  )).rows;

  const triggers = (await db.query<{ table: string; name: string; definition: string }>(
    `SELECT c.relname AS table, t.tgname AS name, pg_get_triggerdef(t.oid, true) AS definition
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND NOT t.tgisinternal
      ORDER BY c.relname COLLATE "C", t.tgname COLLATE "C"`, [schema],
  )).rows;

  const sequences = (await db.query<{ name: string; type: string; start: string; increment: string; cycle: boolean; owned_by: string | null }>(
    `SELECT c.relname AS name, format_type(s.seqtypid, NULL) AS type, s.seqstart::text AS start, s.seqincrement::text AS increment, s.seqcycle AS cycle,
            (SELECT t.relname || '.' || a.attname FROM pg_depend d
               JOIN pg_class t ON t.oid = d.refobjid JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
              WHERE d.objid = c.oid AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
              LIMIT 1) AS owned_by
       FROM pg_class c JOIN pg_sequence s ON s.seqrelid = c.oid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
      ORDER BY c.relname COLLATE "C"`, [schema],
  )).rows.filter(sequence => !sequence.owned_by?.startsWith(`${MIGRATIONS_TABLE}.`));

  const views = (await db.query<{ name: string; kind: string; comment: string | null }>(
    `SELECT c.relname AS name, c.relkind AS kind, obj_description(c.oid, 'pg_class') AS comment
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('v', 'm')
      ORDER BY c.relname COLLATE "C"`, [schema],
  )).rows;

  const functions = (await db.query<{ name: string; arguments: string; returns: string; language: string }>(
    `SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS arguments,
            pg_get_function_result(p.oid) AS returns, l.lanname AS language
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
      WHERE n.nspname = $1
      ORDER BY p.proname COLLATE "C", pg_get_function_identity_arguments(p.oid) COLLATE "C"`, [schema],
  )).rows;

  const byTable = <T extends { table: string }>(rows: T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows) map.set(row.table, [...(map.get(row.table) ?? []), row]);
    return map;
  };
  const columnsOf = byTable(columns);
  const constraintsOf = byTable(constraints);
  const indexesOf = byTable(indexes);
  const triggersOf = byTable(triggers);

  const sections: string[] = [
    '# Database reference',
    'Generated by `npm run db:reference` (backend/scripts/gen-db-reference.ts) from the real schema of a freshly migrated test database (PostgreSQL catalog: tables, columns, constraints, indexes, triggers, comments). Do not edit by hand: regenerate after every new or changed migration. Design and reasons are in the ADRs (docs/decisions/) and the migration files (backend/migrations/).',
    `Generated from migrations up to ${code(migrations.at(-1) ?? 'none')} (${migrations.length} applied).`,
    '## Contents',
    [
      '- [Applied migrations](#applied-migrations)',
      `- Tables (${tables.length}): ${tables.map(t => `[${t.name}](#${anchor(t.name)})`).join(', ')}`,
      ...(views.length > 0 ? ['- [Views](#views)'] : []),
      '- [Sequences](#sequences)',
      '- [Functions](#functions)',
    ].join('\n'),
    '## Applied migrations',
    migrations.length > 0 ? migrations.map((name, index) => `${index + 1}. ${code(name)}`).join('\n') : 'None.',
    '## Tables',
  ];

  for (const t of tables) {
    const parts: string[] = [`### ${t.name}`];
    if (t.comment) parts.push(oneLine(t.comment));
    const tableColumns = columnsOf.get(t.name) ?? [];
    const anyColumnComment = tableColumns.some(column => column.comment);
    parts.push(table(
      ['Column', 'Type', 'Null', 'Default', ...(anyColumnComment ? ['Comment'] : [])],
      tableColumns.map(column => [
        code(column.name),
        cell(column.type),
        column.not_null ? 'NOT NULL' : 'null',
        column.identity ? `identity (${column.identity === 'a' ? 'always' : 'by default'})`
          : column.generated ? `generated: ${code(strip(column.default))}`
          : column.default !== null ? code(strip(column.default)) : '',
        ...(anyColumnComment ? [cell(column.comment ?? '')] : []),
      ]),
    ));

    const tableConstraints = constraintsOf.get(t.name) ?? [];
    for (const [kind, title] of CONSTRAINT_SECTIONS) {
      const list = tableConstraints.filter(constraint => constraint.kind === kind);
      if (list.length === 0) continue;
      parts.push(`**${title}**\n\n${list.map(constraint => `- ${code(constraint.name)}: ${code(strip(constraint.definition))}`).join('\n')}`);
    }

    const tableIndexes = indexesOf.get(t.name) ?? [];
    if (tableIndexes.length > 0) {
      parts.push(`**Indexes**\n\n${table(['Name', 'Kind', 'Definition'], tableIndexes.map(index => [
        code(index.name),
        [
          index.primary ? 'primary key' : index.unique ? 'unique' : 'index',
          ...(index.partial ? ['partial'] : []),
          ...(index.constraint && !index.primary ? [`backs constraint ${code(index.constraint)}`] : []),
        ].join(', '),
        code(indexBody(strip(index.definition))),
      ]))}`);
    }

    const tableTriggers = triggersOf.get(t.name) ?? [];
    if (tableTriggers.length > 0) {
      parts.push(`**Triggers**\n\n${table(['Name', 'Definition'], tableTriggers.map(trigger => [
        code(trigger.name), code(triggerBody(strip(trigger.definition))),
      ]))}`);
    }
    sections.push(parts.join('\n\n'));
  }

  if (views.length > 0) {
    sections.push('## Views', table(['Name', 'Kind', 'Comment'], views.map(view => [
      code(view.name), view.kind === 'm' ? 'materialized view' : 'view', cell(view.comment ?? ''),
    ])));
  }
  sections.push('## Sequences', sequences.length > 0
    ? table(['Name', 'Type', 'Start', 'Increment', 'Cycle', 'Owned by'], sequences.map(sequence => [
      code(sequence.name), cell(sequence.type), sequence.start, sequence.increment, sequence.cycle ? 'yes' : 'no',
      sequence.owned_by ? code(sequence.owned_by) : '',
    ]))
    : 'None.');
  sections.push('## Functions', 'Bodies are in the migration files.', functions.length > 0
    ? table(['Name', 'Arguments', 'Returns', 'Language'], functions.map(fn => [
      code(fn.name), fn.arguments ? code(strip(fn.arguments)) : '', code(strip(fn.returns)), cell(fn.language),
    ]))
    : 'None.');
  return document(sections);
}

/** `CREATE UNIQUE INDEX x ON t USING btree (a) WHERE …` → `USING btree (a) WHERE …`. */
function indexBody(definition: string): string {
  return definition.replace(/^CREATE (UNIQUE )?INDEX \S+ ON (ONLY )?\S+ /, '');
}

/** `CREATE TRIGGER x BEFORE … ON t FOR EACH ROW …` → `BEFORE … FOR EACH ROW …` (the table is the heading). */
function triggerBody(definition: string): string {
  return definition.replace(/^CREATE (CONSTRAINT )?TRIGGER \S+ /, '').replace(/ ON \S+ /, ' ');
}

/** GitHub heading anchor for a table name (lower case letters, digits, `_`, `-`). */
function anchor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_ -]/g, '').replaceAll(' ', '-');
}

function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
