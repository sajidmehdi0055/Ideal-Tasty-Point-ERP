import { useId, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  Modal,
  NoAccessState,
  PageIntro,
  Select,
  SummaryTiles,
  getButtonClassName,
  type BadgeTone,
} from '../../design-system/components';
import {
  ColumnsMenu,
  DataCell,
  DataRow,
  DataTable,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useTableSettings,
  type ColumnDef,
} from '../../design-system/data-table';
import { CircleAlertIcon, CircleCheckIcon, DownloadIcon, InfoIcon, TriangleAlertIcon, UploadIcon } from '../../design-system/icons';
import { useCan } from '../../lib/auth';
import { formatDateTime } from '../../lib/format';
import { commitImport, previewImport } from './api';
import {
  SAVE_AS_CSV_HINT,
  describeCommitError,
  describePreviewError,
  fileTooLargeMessage,
  formatFileSize,
  type CommitProblem,
} from './messages';
import {
  IMPORT_STEPS,
  MAX_IMPORT_FILE_BYTES,
  ROW_STATUS_LABELS,
  countOf,
  statusOrderFor,
  isImportKind,
  stepFor,
  templateUrl,
  type ImportBatch,
  type ImportKind,
  type ImportPreview,
  type ImportRow,
  type RowStatus,
} from './types';

const STATUS_TONES: Record<RowStatus, BadgeTone> = {
  NEW: 'success',
  ALREADY_EXISTS: 'neutral',
  DUPLICATE_IN_FILE: 'neutral',
  POSSIBLE_DUPLICATE: 'warning',
  ERROR: 'danger',
  UPDATE: 'success',
  UNCHANGED: 'neutral',
};

/** Rows rendered at once; a 20 000-row file is narrowed with the status filter. */
export const MAX_SHOWN_ROWS = 1000;

type Filter = 'ALL' | RowStatus;

function plural(count: number, [one, many]: [string, string]): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

function rowsText(count: number): string {
  return plural(count, ['row', 'rows']);
}

/** Administration → Data import (`/admin/import`, ADR-0017 D-01). Needs `data.import` (Owner only). */
export function DataImportPage() {
  const can = useCan();
  if (!can('data.import')) {
    return <NoAccessState title="You don't have access to Data import" who="the Owner" />;
  }
  return <DataImportContent />;
}

interface Previewed {
  preview: ImportPreview;
  /** The exact text that was previewed; the commit sends it unchanged (contract "Frontend notes"). */
  csv: string;
  fileName: string;
}

function DataImportContent() {
  const fileInputId = useId();
  const requestRef = useRef(0);
  // `?kind=menu_recipes` (Mahir 5.2: "Import (Excel → CSV)" on the recipe lists) opens that step.
  const [params] = useSearchParams();
  const asked = params.get('kind');
  const [kind, setKind] = useState<ImportKind>(isImportKind(asked) ? asked : 'units');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string>();
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string>();
  const [previewed, setPreviewed] = useState<Previewed | null>(null);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [confirmed, setConfirmed] = useState<ReadonlySet<number>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [commitProblem, setCommitProblem] = useState<CommitProblem>();
  const [result, setResult] = useState<ImportBatch | null>(null);

  function clearOutcome() {
    requestRef.current += 1;
    setPreviewing(false);
    setPreviewError(undefined);
    setPreviewed(null);
    setConfirmed(new Set());
    setCommitProblem(undefined);
    setResult(null);
    setFilter('ALL');
  }

  function chooseKind(next: ImportKind) {
    setKind(next);
    clearOutcome();
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0] ?? null;
    // Cleared so choosing the same (corrected) file again fires `change` again.
    event.target.value = '';
    if (!chosen) return;
    clearOutcome();
    const tooLarge = fileTooLargeMessage(chosen.size);
    if (tooLarge) {
      setFile(null);
      setFileError(tooLarge);
      return;
    }
    setFile(chosen);
    setFileError(undefined);
  }

  async function runPreview(csv: string, fileName: string, previewKind: ImportKind) {
    const request = ++requestRef.current;
    setPreviewing(true);
    setPreviewError(undefined);
    setCommitProblem(undefined);
    setResult(null);
    try {
      const preview = await previewImport({ kind: previewKind, file_name: fileName, csv });
      if (request !== requestRef.current) return;
      setPreviewed({ preview, csv, fileName });
      setConfirmed(new Set());
      setFilter('ALL');
    } catch (error) {
      if (request !== requestRef.current) return;
      setPreviewed(null);
      setPreviewError(describePreviewError(error, previewKind));
    } finally {
      if (request === requestRef.current) setPreviewing(false);
    }
  }

  async function previewFile() {
    if (!file) {
      setFileError('Choose a CSV file first.');
      return;
    }
    let csv: string;
    try {
      csv = await file.text();
    } catch {
      setPreviewError('This file could not be read. Choose it again.');
      return;
    }
    await runPreview(csv, file.name, kind);
  }

  function previewAgain() {
    if (previewed) void runPreview(previewed.csv, previewed.fileName, previewed.preview.kind);
  }

  function toggleConfirmed(row: number, checked: boolean) {
    setConfirmed(current => {
      const next = new Set(current);
      if (checked) next.add(row);
      else next.delete(row);
      return next;
    });
  }

  async function commit() {
    if (!previewed) return;
    const { preview, csv, fileName } = previewed;
    setCommitting(true);
    setCommitProblem(undefined);
    const confirmedRows = preview.rows
      .filter(row => row.status === 'POSSIBLE_DUPLICATE' && confirmed.has(row.row))
      .map(row => row.row);
    try {
      const batch = await commitImport({
        kind: preview.kind,
        file_name: fileName,
        csv,
        checksum: preview.checksum,
        ...(confirmedRows.length > 0 ? { confirmed_rows: confirmedRows } : {}),
      });
      setResult(batch);
      setPreviewed(null);
      setFile(null);
      setConfirmed(new Set());
    } catch (error) {
      setCommitProblem(describeCommitError(error, preview.kind));
    } finally {
      setCommitting(false);
      setConfirmOpen(false);
    }
  }

  const step = stepFor(kind);
  const nextStep = result ? IMPORT_STEPS[IMPORT_STEPS.findIndex(entry => entry.kind === result.kind) + 1] : undefined;

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Data import"
        description="Load your existing records from CSV files, one kind at a time. Nothing is saved until you press Import, and records that already exist are skipped — never changed. Only the menu sizes and menu prices files change existing sizes and prices."
      />

      <StepList current={kind} onChoose={chooseKind} />

      <section aria-label="Choose a file" className="rounded-card border border-line bg-canvas p-5 shadow-card">
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-full max-w-[240px]">
            <Select
              label="What does the file hold?"
              value={kind}
              options={IMPORT_STEPS.map((entry, index) => ({ value: entry.kind, label: `${index + 1}. ${entry.label}` }))}
              onChange={event => chooseKind(event.target.value as ImportKind)}
              disabled={previewing || committing}
            />
          </div>
          <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1.5">
            <span className="text-xs font-semibold text-ink">CSV file</span>
            <div className="flex min-w-0 items-center gap-3">
              {/* Visually hidden native input; the label is the visible "Choose file" button. */}
              <input
                id={fileInputId}
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={onFileChange}
                disabled={previewing || committing}
                aria-describedby={`${fileInputId}-hint`}
              />
              <label
                htmlFor={fileInputId}
                className={getButtonClassName({
                  variant: 'secondary',
                  className: `shrink-0 cursor-pointer ${previewing || committing ? 'pointer-events-none opacity-60' : ''}`,
                })}
              >
                <UploadIcon className="h-4 w-4" />
                Choose CSV file
              </label>
              <span className="min-w-0 truncate text-[13px] text-ink-secondary" data-testid="chosen-file">
                {file ? (
                  <>
                    <span className="font-semibold text-ink">{file.name}</span> · {formatFileSize(file.size)}
                  </>
                ) : (
                  'No file chosen'
                )}
              </span>
            </div>
          </div>
          <Button onClick={() => void previewFile()} loading={previewing} disabled={committing}>
            Preview
          </Button>
        </div>
        <p id={`${fileInputId}-hint`} className="mt-3 text-xs text-ink-muted">
          Use the {step.label} template. The file must be CSV in UTF-8, at most {MAX_IMPORT_FILE_BYTES / 1024 / 1024} MB and 20,000
          rows. {SAVE_AS_CSV_HINT}
        </p>
        {fileError ? <Alert tone="danger">{fileError}</Alert> : null}
        {previewError ? (
          <Alert tone="danger" title="The file was not previewed">
            {previewError}
          </Alert>
        ) : null}
      </section>

      {result ? (
        <ImportResult
          batch={result}
          nextLabel={nextStep?.label}
          onNext={nextStep ? () => chooseKind(nextStep.kind) : undefined}
          onAnother={() => chooseKind(result.kind)}
        />
      ) : null}

      {previewed ? (
        <PreviewSection
          key={previewed.preview.checksum}
          previewed={previewed}
          filter={filter}
          onFilter={setFilter}
          confirmed={confirmed}
          onToggle={toggleConfirmed}
          busy={previewing || committing}
          commitProblem={commitProblem}
          onPreviewAgain={previewAgain}
          onImport={() => setConfirmOpen(true)}
          onRetry={() => void commit()}
        />
      ) : null}

      {previewed ? (
        <ConfirmImportDialog
          open={confirmOpen}
          preview={previewed.preview}
          confirmedCount={confirmed.size}
          committing={committing}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => void commit()}
        />
      ) : null}
    </div>
  );
}

function Alert({
  tone,
  title,
  children,
  action,
}: {
  tone: 'danger' | 'warning' | 'info' | 'success';
  title?: string | undefined;
  children: ReactNode;
  action?: ReactNode;
}) {
  const classes = {
    danger: 'bg-danger-50 text-danger-700',
    warning: 'bg-warning-50 text-warning-700',
    info: 'bg-info-50 text-info-700',
    success: 'bg-success-50 text-success-700',
  }[tone];
  const Icon = tone === 'danger' ? CircleAlertIcon : tone === 'warning' ? TriangleAlertIcon : tone === 'success' ? CircleCheckIcon : InfoIcon;
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`mt-3 flex flex-wrap items-start gap-x-3 gap-y-2 rounded-control px-3.5 py-2.5 text-[13px] ${classes}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1 basis-64">
        {title ? <p className="font-semibold">{title}</p> : null}
        <div className={title ? '' : 'font-medium'}>{children}</div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

function StepList({ current, onChoose }: { current: ImportKind; onChoose: (kind: ImportKind) => void }) {
  return (
    <section aria-label="Import order" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-5 py-3.5">
        <h3 className="text-sm font-semibold text-ink">Import order</h3>
        <p className="text-xs text-ink-muted">
          Import the files in this order — a file can only use records that are already saved (an item needs its unit, a pack
          variant its item and brand).
        </p>
      </div>
      <ol className="grid grid-cols-1 gap-x-6 px-5 py-2 lg:grid-cols-2">
        {IMPORT_STEPS.map((entry, index) => {
          const selected = entry.kind === current;
          return (
            <li
              key={entry.kind}
              data-testid={`step-${entry.kind}`}
              aria-current={selected ? 'step' : undefined}
              className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0 lg:[&:nth-last-child(2)]:border-b-0"
            >
              <span
                aria-hidden="true"
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  selected ? 'bg-action text-on-action' : 'bg-canvas-sunken text-ink-secondary'
                }`}
              >
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => onChoose(entry.kind)}
                  className="rounded text-left text-[13.5px] font-semibold text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                  aria-label={`Step ${index + 1}: ${entry.label} — choose`}
                >
                  {entry.label}
                </button>
                <p className="truncate text-xs text-ink-muted" title={entry.hint}>
                  {entry.hint}
                </p>
              </div>
              <a
                href={templateUrl(entry.kind)}
                download={`${entry.kind}.csv`}
                className={getButtonClassName({ variant: 'ghost', size: 'xs', className: 'shrink-0' })}
                aria-label={`Download template: ${entry.label}`}
              >
                <DownloadIcon className="h-3.5 w-3.5" />
                Download template
              </a>
            </li>
          );
        })}
      </ol>
      <p className="border-t border-line px-5 py-3 text-xs text-ink-secondary">
        <span className="font-semibold text-ink">Working in Excel?</span> Fill in the template, then save it with File → Save as →
        “CSV UTF-8 (Comma delimited)”. Other formats (.xlsx, plain “CSV”) are refused.
      </p>
    </section>
  );
}

interface PreviewSectionProps {
  previewed: Previewed;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  confirmed: ReadonlySet<number>;
  onToggle: (row: number, checked: boolean) => void;
  busy: boolean;
  commitProblem: CommitProblem | undefined;
  onPreviewAgain: () => void;
  onImport: () => void;
  /** Sends the same commit again (after IMPORT_BUSY). */
  onRetry: () => void;
}

function PreviewSection({
  previewed,
  filter,
  onFilter,
  confirmed,
  onToggle,
  busy,
  commitProblem,
  onPreviewAgain,
  onImport,
  onRetry,
}: PreviewSectionProps) {
  const { preview, fileName } = previewed;
  const step = stepFor(preview.kind);
  const { summary } = preview;
  const unconfirmed = preview.rows.filter(row => row.status === 'POSSIBLE_DUPLICATE' && !confirmed.has(row.row)).length;
  const toAdd = summary.new + (summary.possible_duplicate - unconfirmed);
  const toSkip = summary.already_exists + summary.duplicate_in_file;
  // 3.7: a menu file changes existing sizes / prices (UPDATE rows) instead of adding records.
  const updates = step.updates === true;
  const changes = summary.update ?? 0;
  const unchanged = summary.unchanged ?? 0;
  const toSave = updates ? changes : toAdd;
  // After a stale / row-failed / row problem only a new preview helps; busy and other failures (e.g. network) may be retried.
  const blocked =
    summary.error > 0 ||
    unconfirmed > 0 ||
    (commitProblem !== undefined && commitProblem.type !== 'other' && commitProblem.type !== 'busy');

  const columns = useMemo<ColumnDef[]>(
    () => [
      { id: 'row', label: 'Row', required: true, minWidth: 64, defaultWidth: 72, align: 'right', resizable: false },
      { id: 'status', label: 'Status', required: true, minWidth: 170, defaultWidth: 180 },
      ...preview.columns.map(column => ({ id: `col:${column}`, label: column, minWidth: 100, defaultWidth: 150 })),
      { id: 'issues', label: 'Problem / note', required: true, minWidth: 280 },
      // Only when there is something to confirm.
      ...(preview.summary.possible_duplicate > 0
        ? [{ id: 'confirm', label: 'Import as new', required: true, minWidth: 130, defaultWidth: 140, resizable: false }]
        : []),
    ],
    [preview.columns, preview.summary.possible_duplicate],
  );
  const settings = useTableSettings(`data-import-${preview.kind}`, columns);
  const show = settings.isVisible;

  const filtered = filter === 'ALL' ? preview.rows : preview.rows.filter(row => row.status === filter);
  const shown = filtered.slice(0, MAX_SHOWN_ROWS);

  let notice: ReactNode;
  if (commitProblem?.type === 'busy') {
    notice = (
      <Alert
        tone="warning"
        action={
          <Button size="sm" onClick={onRetry} loading={busy}>
            Try again
          </Button>
        }
      >
        {commitProblem.message}
      </Alert>
    );
  } else if (commitProblem) {
    notice = (
      <Alert
        tone="danger"
        title={commitProblem.type === 'other' ? 'Nothing was imported' : undefined}
        action={
          commitProblem.type === 'other' ? undefined : (
            <Button size="sm" onClick={onPreviewAgain} loading={busy}>
              Preview again
            </Button>
          )
        }
      >
        {commitProblem.message}
        {commitProblem.type === 'row-failed' ? (
          <span className="mt-0.5 block font-normal">Server said: {commitProblem.reason}</span>
        ) : null}
      </Alert>
    );
  } else if (summary.error > 0) {
    notice = (
      <Alert tone="danger">
        {rowsText(summary.error)} {summary.error === 1 ? 'has' : 'have'} errors, so nothing can be imported yet. Correct{' '}
        {summary.error === 1 ? 'it' : 'them'} in the file, save it again as CSV UTF-8, choose it and preview again.
      </Alert>
    );
  } else if (unconfirmed > 0) {
    notice = (
      <Alert tone="warning">
        {rowsText(unconfirmed)} {unconfirmed === 1 ? 'looks' : 'look'} like a record that is already saved or an earlier row. Tick
        “Import as new” for each one that really is a new record. To skip one, delete it from the file and preview again.
      </Alert>
    );
  } else {
    notice = (
      <Alert tone="success">
        {updates
          ? `Ready: ${rowsText(changes)} will change the menu${unchanged > 0 ? `, ${rowsText(unchanged)} have no change` : ''}.`
          : `Ready: ${plural(toAdd, step.noun)} will be added${toSkip > 0 ? `, ${rowsText(toSkip)} skipped` : ''}.`}
      </Alert>
    );
  }

  return (
    <section aria-label="Preview" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-5 pt-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">
            Preview · {step.label}
          </h3>
          <p className="truncate text-xs text-ink-muted">
            {fileName} · {rowsText(summary.total)} · nothing has been saved yet
          </p>
        </div>
        <Button onClick={onImport} disabled={blocked || busy}>
          {toSave > 0 ? (updates ? `Import ${rowsText(toSave)} of changes` : `Import ${plural(toSave, step.noun)}`) : 'Import'}
        </Button>
      </div>
      <div className="px-5">{notice}</div>

      <DataTableToolbar
        start={<StatusFilter preview={preview} filter={filter} onFilter={onFilter} />}
        end={
          <>
            <ResultCount>
              {filter === 'ALL' ? rowsText(summary.total) : `${filtered.length.toLocaleString('en-US')} of ${rowsText(summary.total)}`}
            </ResultCount>
            <ColumnsMenu settings={settings} />
            <DensityToggle settings={settings} />
          </>
        }
      />
      {shown.length === 0 ? (
        <EmptyState title="No rows with this status" message="Choose another status above." />
      ) : (
        <DataTable settings={settings} ariaLabel="Preview rows" maxHeight="calc(100vh - 360px)">
          {shown.map(row => (
            <PreviewRow key={row.row} row={row} columns={preview.columns} show={show} confirmed={confirmed} onToggle={onToggle} busy={busy} />
          ))}
        </DataTable>
      )}
      {filtered.length > shown.length ? (
        <p className="border-t border-line px-4 py-3 text-xs text-ink-muted">
          Showing the first {MAX_SHOWN_ROWS.toLocaleString('en-US')} of {rowsText(filtered.length)}. Choose a status above to
          narrow the list.
        </p>
      ) : null}
    </section>
  );
}

function StatusFilter({ preview, filter, onFilter }: { preview: ImportPreview; filter: Filter; onFilter: (filter: Filter) => void }) {
  const options: { value: Filter; label: string; count: number; tone?: BadgeTone }[] = [
    { value: 'ALL', label: 'All', count: preview.summary.total },
    ...statusOrderFor(preview.kind).map(status => ({
      value: status,
      label: ROW_STATUS_LABELS[status],
      count: countOf(preview.summary, status),
      tone: STATUS_TONES[status],
    })),
  ];
  return (
    <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
      {options.map(option => {
        const selected = filter === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            aria-label={`${option.label}, ${rowsText(option.count)}`}
            onClick={() => onFilter(option.value)}
            className={`inline-flex h-8 items-center gap-2 rounded-control border px-2.5 text-[12.5px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus ${
              selected
                ? 'border-action bg-canvas font-semibold text-ink shadow-card'
                : 'border-line bg-canvas-muted font-medium text-ink-secondary hover:text-ink'
            }`}
          >
            {option.label}
            <Badge tone={option.count > 0 ? (option.tone ?? 'neutral') : 'neutral'} className="tabular-nums">
              {option.count.toLocaleString('en-US')}
            </Badge>
          </button>
        );
      })}
    </div>
  );
}

function PreviewRow({
  row,
  columns,
  show,
  confirmed,
  onToggle,
  busy,
}: {
  row: ImportRow;
  columns: string[];
  show: (id: string) => boolean;
  confirmed: ReadonlySet<number>;
  onToggle: (row: number, checked: boolean) => void;
  busy: boolean;
}) {
  const errorFields = row.status === 'ERROR' ? new Set(row.issues.map(issue => issue.field)) : new Set<string | null>();
  return (
    <DataRow data-testid={`preview-row-${row.row}`} className={row.status === 'ERROR' ? 'bg-danger-50/40' : ''}>
      <DataCell numeric className="text-ink-secondary">
        {row.row}
      </DataCell>
      <DataCell>
        <Badge tone={STATUS_TONES[row.status]} dot>
          {ROW_STATUS_LABELS[row.status]}
        </Badge>
      </DataCell>
      {columns.map(column =>
        show(`col:${column}`) ? (
          <DataCell
            key={column}
            title={row.values[column] || undefined}
            className={errorFields.has(column) ? 'font-semibold text-danger-700!' : ''}
          >
            {row.values[column] ? row.values[column] : <span className="text-ink-muted">—</span>}
          </DataCell>
        ) : null,
      )}
      <DataCell wrap className="py-1.5 text-[12.5px] [overflow-wrap:anywhere]">
        {row.issues.length === 0 ? (
          <span className="text-ink-muted">—</span>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {row.issues.map((issue, index) => (
              <li key={index} className={row.status === 'ERROR' ? 'text-danger-700' : 'text-ink-secondary'}>
                {issue.field ? <span className="font-mono text-[11.5px] font-semibold">{issue.field}: </span> : null}
                {issue.message}
              </li>
            ))}
          </ul>
        )}
      </DataCell>
      {show('confirm') ? (
        <DataCell>
          {row.status === 'POSSIBLE_DUPLICATE' ? (
            <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-ink">
              <input
                type="checkbox"
                checked={confirmed.has(row.row)}
                disabled={busy}
                onChange={event => onToggle(row.row, event.target.checked)}
                aria-label={`Import row ${row.row} as new`}
                className="h-4 w-4 cursor-pointer rounded accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              />
              Import as new
            </label>
          ) : null}
        </DataCell>
      ) : null}
    </DataRow>
  );
}

function ConfirmImportDialog({
  open,
  preview,
  confirmedCount,
  committing,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  preview: ImportPreview;
  confirmedCount: number;
  committing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const step = stepFor(preview.kind);
  const toAdd = preview.summary.new + confirmedCount;
  const toSkip = preview.summary.already_exists + preview.summary.duplicate_in_file;
  const updates = step.updates === true;
  const changes = preview.summary.update ?? 0;
  const unchanged = preview.summary.unchanged ?? 0;
  const title = updates
    ? changes > 0
      ? `Change the menu from ${rowsText(changes)}?`
      : 'Record this file without changing anything?'
    : toAdd > 0
      ? `Import ${plural(toAdd, step.noun)}?`
      : 'Record this file without adding anything?';
  return (
    <Modal
      open={open}
      size="small"
      title={title}
      onClose={onCancel}
      dismissible={!committing}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={committing}>
            Cancel
          </Button>
          <Button onClick={onConfirm} loading={committing}>
            Import
          </Button>
        </>
      }
    >
      {updates ? (
        <div className="flex flex-col gap-2.5 text-[13.5px] text-ink-secondary">
          <p>
            <span className="font-semibold text-ink">{rowsText(changes)}</span> of {preview.file_name} will change existing {step.noun[1]}.
            {unchanged > 0 ? ` ${rowsText(unchanged)} have no change.` : ''}
          </p>
          <p>All changes are saved as one menu change, so every Counter updates once. Price changes are kept in the price history as an import.</p>
          <p>All rows are saved together; if one fails, nothing is saved.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 text-[13.5px] text-ink-secondary">
          <p>
            <span className="font-semibold text-ink">{plural(toAdd, step.noun)}</span> will be added from {preview.file_name}
            {confirmedCount > 0 ? ` (including ${rowsText(confirmedCount)} you ticked “Import as new”)` : ''}.
          </p>
          <p>
            {toSkip > 0 ? `${rowsText(toSkip)} that already exist or repeat an earlier row will be skipped. ` : ''}
            Records that are already saved are never changed.
          </p>
          <p>All rows are saved together; if one fails, nothing is saved.</p>
        </div>
      )}
    </Modal>
  );
}

function ImportResult({
  batch,
  nextLabel,
  onNext,
  onAnother,
}: {
  batch: ImportBatch;
  nextLabel: string | undefined;
  onNext: (() => void) | undefined;
  onAnother: () => void;
}) {
  const step = stepFor(batch.kind);
  const updates = step.updates === true;
  return (
    <section aria-label="Import finished" className="flex flex-col gap-4 rounded-card border border-line bg-canvas p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden="true" className="flex rounded-full bg-success-50 p-2.5 text-success-600">
            <CircleCheckIcon className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h3 role="status" className="text-base font-bold text-ink">
              {updates
                ? `${step.label} imported: ${rowsText(batch.rows_new)} changed, ${rowsText(batch.rows_skipped)} without change`
                : `${step.label} imported: ${plural(batch.rows_new, step.noun)} added, ${rowsText(batch.rows_skipped)} skipped`}
            </h3>
            <p className="truncate text-xs text-ink-muted">
              {batch.file_name} · {formatDateTime(batch.created_at)} · recorded in the import log
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={onAnother}>
            Import another {step.label.toLowerCase()} file
          </Button>
          {onNext && nextLabel ? <Button onClick={onNext}>Next: {nextLabel}</Button> : null}
        </div>
      </div>
      <SummaryTiles
        ariaLabel="Import result"
        tiles={[
          updates
            ? { id: 'added', label: 'Changed', value: batch.rows_new.toLocaleString('en-US'), note: 'rows that changed the menu', tone: 'info' }
            : { id: 'added', label: 'Added', value: batch.rows_new.toLocaleString('en-US'), note: `new ${step.noun[1]}`, tone: 'info' },
          {
            id: 'skipped',
            label: updates ? 'No change' : 'Skipped',
            value: batch.rows_skipped.toLocaleString('en-US'),
            note: updates ? 'rows equal to the menu' : 'already saved or repeated — not changed',
            tone: 'neutral',
          },
          { id: 'total', label: 'Rows in file', value: batch.rows_total.toLocaleString('en-US'), note: batch.file_name },
        ]}
      />
    </section>
  );
}
