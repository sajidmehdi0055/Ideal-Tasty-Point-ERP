import type { VarianceRow, VarianceTotals } from './types';

/** Under the table of both Daily variance reports, on the screen and on paper: what the Rs do not hold, or hold only as an estimate. */
export function VarianceNotes({ report: { totals, rows } }: { report: { totals: VarianceTotals; rows: VarianceRow[] } }) {
  return (
    <>
      {totals.estimated_included ? <p>≈ = andaza: ginti jama hai magar post nahi hui; Rs aaj ke rate se hain, post hone par pakke honge.</p> : null}
      {totals.no_cost_rows > 0 ? <p>{totals.no_cost_rows} farq ke Rs nahi (rate nahi laga, ya purani ginti); woh Rs ke jor mein shamil nahi.</p> : null}
      {rows.some(row => row.first_count) ? <p>Pehli ginti: is se pehle ginti nahi hui, is liye shuru us din raat 12 baje ka system ka stock hai.</p> : null}
    </>
  );
}
