import type { ReactNode } from 'react';
import { A4Print } from '../reports/DayReportPage';

/** The browser print (A4, Save as PDF) of an order list: the rows shown, as plain text (Done orders, Delivery orders). */
export function OrderListPrint<Row extends { id: string }>({
  title,
  subtitle,
  columns,
  rows,
  text,
  footer,
  onDone,
}: {
  title: string;
  subtitle: string;
  columns: readonly { id: string; label: string; right?: boolean }[];
  rows: readonly Row[];
  text: (row: Row, columnId: string) => string;
  /** The totals row, when there is one. */
  footer?: ReactNode;
  onDone: () => void;
}) {
  return (
    <A4Print onDone={onDone}>
      <h1 style={{ fontSize: '14px', fontWeight: 800 }}>{title}</h1>
      <p>{subtitle}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }} aria-label={`${title} print`}>
        <thead>
          <tr>
            {columns.map(column => (
              <th key={column.id} style={{ textAlign: column.right ? 'right' : 'left', borderBottom: '1px solid #000', padding: '2px 4px' }}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.id}>
              {columns.map(column => (
                <td key={column.id} style={{ textAlign: column.right ? 'right' : 'left', padding: '2px 4px' }}>
                  {text(row, column.id)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {footer ? <tfoot>{footer}</tfoot> : null}
      </table>
    </A4Print>
  );
}
