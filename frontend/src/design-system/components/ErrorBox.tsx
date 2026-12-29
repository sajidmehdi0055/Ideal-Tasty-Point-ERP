import type { ReactNode } from 'react';
import { CircleAlertIcon } from '../icons';

/** Why something was refused, inside a form or a dialog. */
export function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
      <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
      {children}
    </p>
  );
}
