import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getOpenDraftCount } from './api';
import { openDraftsText } from './messages';

/**
 * Mahir 4.4 Part C (contract 5, D-9): on the Purchase Orders page, today's open drafts (> 0) with a link to
 * `/repeating-orders`. Reading the count also makes today's drafts (D-1). Information only: when the count cannot be
 * read the page works as before and the Repeating orders screen shows the error itself.
 */
export function OpenDraftsBanner() {
  const [open, setOpen] = useState(0);
  useEffect(() => {
    let ignore = false;
    getOpenDraftCount()
      .then(answer => {
        if (!ignore) setOpen(answer.open);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, []);
  if (open <= 0) return null;
  return (
    <p role="status" className="rounded-card bg-info-50 px-3.5 py-3 text-[14px] leading-6 text-ink">
      <b>{openDraftsText(open)}</b> Dekh kar confirm karein, tab PO banega.{' '}
      <Link to="/repeating-orders" className="font-semibold text-action hover:underline">
        Repeating orders kholein
      </Link>
    </p>
  );
}
