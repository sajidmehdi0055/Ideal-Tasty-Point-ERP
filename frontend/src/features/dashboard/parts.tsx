import { createContext, useContext, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** DASH-1: the pieces every block of the dashboard uses. */
export const CARD = 'min-w-0 rounded-card border border-line bg-canvas shadow-card';
export const MUTED = 'text-[12.5px] text-ink-muted';
export const TABLE =
  'w-full border-separate border-spacing-0 text-[14px] tabular-nums ' +
  '[&_th]:border-b [&_th]:border-line [&_td]:border-b [&_td]:border-line [&_th]:px-2.5 [&_td]:px-2.5 [&_th]:text-left [&_td]:font-medium ' +
  '[&_th:first-child]:pl-4 [&_td:first-child]:pl-4 md:[&_th:first-child]:pl-5 md:[&_td:first-child]:pl-5 [&_th:last-child]:pr-4 [&_td:last-child]:pr-4 md:[&_th:last-child]:pr-5 md:[&_td:last-child]:pr-5 ' +
  '[&_thead_th]:h-10 [&_thead_th]:bg-canvas-sunken [&_thead_th]:text-[12px] [&_thead_th]:font-semibold [&_thead_th]:uppercase [&_thead_th]:tracking-wide [&_thead_th]:text-ink-muted [&_thead_th]:whitespace-nowrap ' +
  '[&_tbody_td]:h-11 [&_tbody_th]:h-11 [&_tbody_th]:font-medium [&_tfoot_th]:h-11 [&_tfoot_td]:h-11 [&_tfoot_th]:border-b-0 [&_tfoot_td]:border-b-0 [&_tfoot_th]:font-extrabold [&_tfoot_td]:!font-extrabold';
export const RIGHT = '!text-right';

/** The paths the signed-in person may open (their sidebar); a link to anything else is plain text. */
export const MayOpen = createContext<ReadonlySet<string>>(new Set());

export function ScreenLink({ to, className = '', plain = '', children }: { to: string; className?: string; plain?: string; children: ReactNode }) {
  const may = useContext(MayOpen);
  if (!may.has(to.split('?')[0]!)) return <span className={plain || undefined}>{children}</span>;
  return (
    <Link to={to} className={className}>
      {children}
    </Link>
  );
}
export const LINK = 'inline-flex min-h-11 items-center font-semibold text-action underline';

export function CardHead({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 border-b border-line px-4 py-2 md:px-5">
      <h2 className="m-0 text-[14px] font-semibold">{title}</h2>
      {aside}
    </div>
  );
}

export function ShareBar({ share }: { share: string | null }) {
  const width = Math.max(0, Math.min(100, Number(share ?? 0)));
  return (
    <span className="block h-2 overflow-hidden rounded-[4px] bg-canvas-hover" title={share === null ? undefined : `${share}%`}>
      <span className="block h-full rounded-[4px] bg-action" style={{ width: `${width}%` }} />
    </span>
  );
}
