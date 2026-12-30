/** Dates and money of the ledger as the API answers them (one definition for every read of Accounts). */
export const ymd = (column: string) => `to_char(${column}, 'YYYY-MM-DD')`;
export const money = (expression: string) => `(${expression})::numeric(18,2)::text`;
