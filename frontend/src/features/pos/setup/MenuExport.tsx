import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Checkbox, Modal, getButtonClassName } from '../../../design-system/components';
import { DownloadIcon } from '../../../design-system/icons';
import { saveDownload } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { downloadMenuCsv, type MenuExportPart } from '../api';
import { describePosError } from '../messages';
import { ErrorBanner } from './shared';

/**
 * Mahir 3.7 (docs/engineering/mahir-3.7-menu-export-import-contract.md E-9; design "Changes (3.5+3.7)", Export card):
 * four tick boxes, all ticked, and one Download that saves one CSV file per ticked part (UTF-8 with BOM, so Excel
 * shows the Urdu names). menu.view; the server checks it again. A refused file shows the server's message and stops.
 */
export const MENU_EXPORT_CHOICES: readonly { part: MenuExportPart; label: string }[] = [
  { part: 'categories', label: 'Categories' },
  { part: 'items', label: 'Items, sizes and prices' },
  { part: 'addons', label: 'Add-ons' },
  { part: 'deals', label: 'Deals and parts' },
];

export function MenuExportButton() {
  const can = useCan();
  const [open, setOpen] = useState(false);
  if (!can('menu.view')) return null;
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <DownloadIcon className="h-4 w-4" /> Export
      </Button>
      {/* Mahir 3.7 (contract I-1): the same file, changed, back in through Data import (Owner, data.import). */}
      {can('data.import') ? (
        <Link to="/admin/import?kind=menu_sizes" className={getButtonClassName({ variant: 'secondary' })}>
          Import
        </Link>
      ) : null}
      {open ? <MenuExportDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function MenuExportDialog({ onClose }: { onClose: () => void }) {
  const [chosen, setChosen] = useState<ReadonlySet<MenuExportPart>>(() => new Set(MENU_EXPORT_CHOICES.map(choice => choice.part)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (part: MenuExportPart, on: boolean) =>
    setChosen(current => {
      const next = new Set(current);
      if (on) next.add(part);
      else next.delete(part);
      return next;
    });

  async function download() {
    setBusy(true);
    setError(null);
    try {
      for (const choice of MENU_EXPORT_CHOICES) {
        if (!chosen.has(choice.part)) continue;
        try {
          saveDownload(await downloadMenuCsv(choice.part));
        } catch (failure) {
          setError(`${choice.label}: ${describePosError(failure)}`);
          return;
        }
      }
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title="Export the menu"
      icon={<DownloadIcon className="h-[18px] w-[18px]" />}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void download()} loading={busy} disabled={chosen.size === 0}>
            Download
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13.5px] text-ink-secondary">
        <p>CSV files that open in Excel, with the Urdu names. One file for each part you tick.</p>
        {MENU_EXPORT_CHOICES.map(choice => (
          <Checkbox key={choice.part} label={choice.label} checked={chosen.has(choice.part)} onChange={on => toggle(choice.part, on)} />
        ))}
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}
