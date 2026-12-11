/**
 * Every time an answer carries is formatted by the database in ONE way (ISO,
 * UTC, microseconds), so an answer built from a save's own RETURNING values
 * equals the read API's (pos-2-contract.md 6.1). Shared by POS-2 and POS-3
 * statements (no import cycle between their modules).
 */
export const ts = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
