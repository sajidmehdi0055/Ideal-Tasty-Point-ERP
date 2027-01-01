import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Modal,
  PageIntro,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { getBulkGrid, listCategories, listPlaces, saveBulk } from '../api';
import { describePosError, menuFieldText } from '../messages';
import { formatMoney, moneyInputError, normalizeMoney, sameMoney } from '../money';
import type { BulkCell, BulkChangedRow, BulkItem, BulkTool, Kind } from '../types';
import { newPrice, parseChange, summaryOf, summaryText, type BulkPriceMode, type BulkRounding } from './bulk-price';
import { ALL_PAGE, CODE_PATTERN, useReference } from './item-form-shared';
import { MenuCheckPanel } from './MenuCheckPanel';
import { ErrorBanner, nameError, PosSetupScreen, URDU_FONT_STACK, urduValue } from './shared';
import { useMenuVersion } from './use-menu-version';

/**
 * Bulk edit (`/pos-setup/bulk`, docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md B-1 – B-6): one line per
 * item × size; the user changes many cells (marked yellow) and presses one Save, which shows the summary first and
 * sends ONE `POST /api/pos/menu/bulk` with each cell's shown value as `expected`. A 409 MENU_BULK_CHANGED saves
 * nothing: the grid is read again, those cells show the value stored now (marked) and the other edits stay. Prices
 * are editable with menu.price only. The "Menu check" panel sits beside the grid. Nothing is shown as saved before
 * the server answers (ADR-0021 D-01.5).
 */
type Target = BulkCell['target'];
type Field = BulkCell['field'];
type Input = string | boolean;

interface Draft {
  target: Target;
  id: string;
  field: Field;
  /** The value the screen showed when the edit started. */
  expected: string | boolean | null;
  input: Input;
  /** B-6: put in by the bulk price change. */
  fromPriceChange: boolean;
}

type GridState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: BulkItem[]; truncated: boolean };

const keyOf = (target: Target, id: string, field: Field) => `${target}:${id}:${field}`;
const KIND_OPTIONS = [
  { value: '', label: 'Items and deals' },
  { value: 'ITEM', label: 'Items only' },
  { value: 'DEAL', label: 'Deals only' },
];

/** The text an input starts from for a stored value. */
const shownText = (value: string | boolean | null) => (typeof value === 'string' ? value : '');

/** The wire value of a draft (trimmed text, empty Urdu / code -> null, price in two decimals). */
function valueOf(draft: Pick<Draft, 'field' | 'input'>): string | boolean | null {
  const { field, input } = draft;
  if (typeof input === 'boolean') return input;
  if (field === 'price') return normalizeMoney(input);
  if (field === 'name_ur') return urduValue(input);
  if (field === 'code') return input.trim() === '' ? null : input.trim();
  return field === 'name' ? input.trim() : input;
}

/** A draft's value equals the stored value it started from. */
function sameAsExpected(draft: Pick<Draft, 'field' | 'input' | 'expected'>): boolean {
  if (draft.field === 'price') return typeof draft.input === 'string' && typeof draft.expected === 'string' && sameMoney(draft.input, draft.expected);
  return valueOf(draft) === draft.expected;
}

function problemOf(draft: Pick<Draft, 'target' | 'field' | 'input'>): string | null {
  if (typeof draft.input === 'boolean') return null;
  const text = draft.input.trim();
  switch (draft.field) {
    case 'price':
      return moneyInputError(draft.input);
    case 'name':
      return nameError(draft.input, draft.target === 'ITEM' ? 120 : 40) ?? null;
    case 'name_ur':
      return text.length > (draft.target === 'ITEM' ? 120 : 40) ? `Use at most ${draft.target === 'ITEM' ? 120 : 40} characters.` : null;
    case 'code':
      return text !== '' && !CODE_PATTERN.test(text) ? 'Code: 1–20 letters, digits, . _ / - (starting with a letter or digit).' : null;
    default:
      return null;
  }
}

export function PosBulkEditPage() {
  return (
    <PosSetupScreen permissions={['menu.manage']} title="bulk edit">
      <BulkEditScreen />
    </PosSetupScreen>
  );
}

function BulkEditScreen() {
  const can = useCan();
  const toast = useToast();
  const canPrice = can('menu.price');
  const [categoryId, setCategoryId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [kind, setKind] = useState<'' | Kind>('');
  const [loaded, setLoaded] = useState<{ key: string; state: GridState } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [conflicts, setConflicts] = useState<Set<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [pricing, setPricing] = useState(false);
  const [checkToken, setCheckToken] = useState(0);
  const categories = useReference(() => listCategories({ active: true, limit: ALL_PAGE }));
  const departments = useReference(() => listPlaces('departments', { active: true, limit: ALL_PAGE }));
  const reload = useRef<() => void>(() => undefined);
  const version = useMenuVersion(() => reload.current());
  const note = version.note;
  const key = JSON.stringify({ categoryId, departmentId, kind });

  useEffect(() => {
    let ignore = false;
    getBulkGrid({ category_id: categoryId || undefined, department_id: departmentId || undefined, kind: kind || undefined }).then(
      ({ data, menuVersion }) => {
        if (ignore) return;
        note(menuVersion);
        setLoaded({ key, state: { status: 'live', rows: data.rows, truncated: data.truncated } });
      },
      error => {
        if (!ignore) setLoaded({ key, state: { status: 'error', message: describePosError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [categoryId, departmentId, kind, key, note, refresh]);
  useLayoutEffect(() => {
    reload.current = () => {
      setRefresh(token => token + 1);
      setCheckToken(token => token + 1);
    };
  });

  // A new filter shows "loading" until its rows arrive; a reload of the same filter keeps the rows meanwhile.
  const grid: GridState = loaded && loaded.key === key ? loaded.state : { status: 'loading' };
  const rows = grid.status === 'live' ? grid.rows : [];
  const pending = Object.values(drafts);
  const invalid = pending.some(draft => problemOf(draft) !== null);
  const summary = summaryOf(pending);

  function edit(target: Target, id: string, field: Field, stored: string | boolean | null, input: Input) {
    const key = keyOf(target, id, field);
    setDrafts(current => {
      const next = { ...current };
      const expected = current[key] ? current[key].expected : stored;
      const draft: Draft = { target, id, field, expected, input, fromPriceChange: false };
      if (sameAsExpected(draft) && problemOf(draft) === null) delete next[key];
      else next[key] = draft;
      return next;
    });
  }

  function inputOf(target: Target, id: string, field: Field, stored: string | boolean | null): Input {
    const draft = drafts[keyOf(target, id, field)];
    if (draft) return draft.input;
    return typeof stored === 'boolean' ? stored : shownText(stored);
  }

  async function save() {
    if (pending.length === 0 || invalid) return;
    setSaving(true);
    setSaveError(undefined);
    const cells = pending.map(draft => ({ target: draft.target, id: draft.id, field: draft.field, expected: draft.expected, value: valueOf(draft) }) as BulkCell);
    const tool: BulkTool = pending.every(draft => draft.fromPriceChange) ? 'PRICE_CHANGE' : 'GRID';
    try {
      const { data, menuVersion } = await saveBulk(cells, tool);
      version.note(data.menu_version ?? menuVersion);
      setDrafts({});
      setConflicts(new Set());
      setConfirming(false);
      toast.success({ title: data.changed === 0 ? 'Nothing was different — nothing saved' : `Saved: ${summaryText(data.summary)}` });
      reload.current();
    } catch (error) {
      setConfirming(false);
      if (error instanceof ApiError && error.code === 'MENU_BULK_CHANGED' && Array.isArray(error.details?.rows)) {
        const changed = error.details.rows as BulkChangedRow[];
        const keys = new Set(changed.map(row => keyOf(row.target, row.id, row.field as Field)));
        // Nothing was saved. Those cells show the value stored now (the grid is read again); the other edits stay.
        setDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => !keys.has(key))));
        setConflicts(keys);
        const listed = changed.slice(0, 5).map(row => `${row.item_name}${row.size_name ? ` · ${row.size_name}` : ''} (${menuFieldText(row.field)})`).join(', ');
        setSaveError(
          `Someone else changed ${changed.length === 1 ? 'a cell' : `${changed.length} cells`} while you were editing: ${listed}${
            changed.length > 5 ? ' …' : ''
          }. Nothing was saved. The marked cells show the value now — check, then save again. (409 · MENU_BULK_CHANGED)`,
        );
        reload.current();
      } else {
        setSaveError(describePosError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  function putPrices(prices: { id: string; expected: string; input: string }[]) {
    setDrafts(current => {
      const next = { ...current };
      for (const price of prices) {
        const key = keyOf('SIZE', price.id, 'price');
        const expected = current[key]?.expected ?? price.expected;
        const draft: Draft = { target: 'SIZE', id: price.id, field: 'price', expected, input: price.input, fromPriceChange: true };
        if (sameAsExpected(draft)) delete next[key];
        else next[key] = draft;
      }
      return next;
    });
    setPricing(false);
  }

  const categoryOptions = [{ value: '', label: 'All categories' }, ...categories.map(category => ({ value: category.id, label: category.name }))];
  const departmentOptions = [{ value: '', label: 'All departments' }, ...departments.map(department => ({ value: department.id, label: department.name }))];

  let body;
  if (grid.status === 'loading') body = <LoadingState label="Loading the menu…" />;
  else if (grid.status === 'error') body = <ErrorState title="Couldn't load the menu" message={grid.message} onRetry={() => reload.current()} />;
  else if (rows.length === 0) {
    body = categoryId || departmentId || kind
      ? <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Nothing matches the filter.</p>
      : <EmptyState title="No items or deals yet" message="Add items on the Menu tab; they appear here to edit together." />;
  } else {
    body = (
      <BulkGrid
        rows={rows}
        canPrice={canPrice}
        categories={categories.map(category => ({ value: category.id, label: category.name }))}
        departments={departments.map(department => ({ value: department.id, label: department.name }))}
        drafts={drafts}
        conflicts={conflicts}
        inputOf={inputOf}
        onEdit={edit}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Bulk edit"
        description="Change many cells, then save them together in one go. Every change is recorded on the Menu changes tab."
        actions={
          canPrice ? (
            <Button variant="secondary" onClick={() => setPricing(true)} disabled={rows.length === 0}>
              Sab qeematein +/− % ya Rs
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-[220px]">
          <Select label="Category" options={categoryOptions} value={categoryId} onChange={event => setCategoryId(event.target.value)} />
        </div>
        <div className="w-[220px]">
          <Select label="Department" options={departmentOptions} value={departmentId} onChange={event => setDepartmentId(event.target.value)} />
        </div>
        <div className="w-[180px]">
          <Select label="Kind" options={KIND_OPTIONS} value={kind} onChange={event => setKind(event.target.value as '' | Kind)} />
        </div>
      </div>
      <ErrorBanner>{saveError}</ErrorBanner>
      {grid.status === 'live' && grid.truncated ? (
        <p role="status" className="text-[13px] text-warning-700">
          Only the first 1,000 items are shown. Pick a category or department to see the rest.
        </p>
      ) : null}
      {/* Beside the grid only from 1536 px: at 1280 and 1366 the grid needs the whole width to keep the price in view, and the check sits above it. */}
      <div className="flex flex-col-reverse gap-4 2xl:flex-row 2xl:items-start">
        <div className="min-w-0 flex-1 overflow-x-auto">{body}</div>
        <MenuCheckPanel reloadToken={checkToken} onFixed={() => reload.current()} />
      </div>
      {pending.length > 0 ? (
        <div
          data-testid="bulk-footer"
          className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-card border border-warning-600 bg-warning-50 px-4 py-3"
        >
          <span className="text-[13px] font-semibold text-ink">
            {pending.length} {pending.length === 1 ? 'tabdeeli' : 'tabdeeliyan'}: {summaryText(summary)} (peeli cells)
          </span>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => { setDrafts({}); setSaveError(undefined); }} disabled={saving}>
              Chhoro
            </Button>
            <Button onClick={() => setConfirming(true)} disabled={invalid || saving}>
              Save sab
            </Button>
          </div>
        </div>
      ) : null}
      {confirming ? (
        <Modal
          open
          size="small"
          title="Save these changes?"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirming(false)} disabled={saving}>
                Wapis
              </Button>
              <Button onClick={() => void save()} loading={saving}>
                Save
              </Button>
            </>
          }
        >
          <p className="text-[13.5px] text-ink">
            {pending.length} {pending.length === 1 ? 'tabdeeli' : 'tabdeeliyan'}: <b>{summaryText(summary)}</b>.
          </p>
          <p className="mt-2 text-[12.5px] text-ink-secondary">
            All are saved together, or none if someone else changed one of these cells meanwhile.
          </p>
        </Modal>
      ) : null}
      {pricing ? <BulkPriceDialog rows={rows} drafts={drafts} onClose={() => setPricing(false)} onApply={putPrices} /> : null}
    </div>
  );
}

const cellClass = (changed: boolean, problem: boolean, conflict: boolean) =>
  `h-8 w-full min-w-0 rounded-control border px-2 text-[13px] outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
    problem ? 'border-danger-600' : changed ? 'border-warning-600 bg-warning-50 font-semibold' : conflict ? 'border-warning-600' : 'border-line-strong'
  }`;

interface GridProps {
  rows: BulkItem[];
  canPrice: boolean;
  categories: { value: string; label: string }[];
  departments: { value: string; label: string }[];
  drafts: Record<string, Draft>;
  conflicts: Set<string>;
  inputOf: (target: Target, id: string, field: Field, stored: string | boolean | null) => Input;
  onEdit: (target: Target, id: string, field: Field, stored: string | boolean | null, input: Input) => void;
}

function BulkGrid({ rows, canPrice, categories, departments, drafts, conflicts, inputOf, onEdit }: GridProps) {
  const textCell = (target: Target, id: string, field: Field, stored: string | null, label: string, urdu = false) => {
    const key = keyOf(target, id, field);
    const draft = drafts[key];
    const problem = draft ? problemOf(draft) : null;
    return (
      <div className="flex flex-col gap-0.5">
        <input
          aria-label={label}
          value={inputOf(target, id, field, stored) as string}
          onChange={event => onEdit(target, id, field, stored, event.target.value)}
          aria-invalid={problem ? true : undefined}
          {...(urdu ? { dir: 'rtl', lang: 'ur', style: { fontFamily: URDU_FONT_STACK } } : {})}
          className={cellClass(Boolean(draft), Boolean(problem), conflicts.has(key))}
        />
        {problem ? (
          <span role="alert" className="text-[11px] font-medium text-danger-600">
            {problem}
          </span>
        ) : null}
        {conflicts.has(key) && !draft ? <span className="text-[11px] font-semibold text-warning-700">Changed by someone else</span> : null}
      </div>
    );
  };
  const selectCell = (id: string, field: 'category_id' | 'department_id', stored: string | null, storedName: string | null, options: { value: string; label: string }[], label: string) => {
    const key = keyOf('ITEM', id, field);
    const value = inputOf('ITEM', id, field, stored) as string;
    // An inactive category / department still shows its name while it is the stored one.
    const all = stored && !options.some(option => option.value === stored) ? [{ value: stored, label: storedName ?? stored }, ...options] : options;
    return (
      <select
        aria-label={label}
        value={value}
        onChange={event => onEdit('ITEM', id, field, stored, event.target.value)}
        className={cellClass(Boolean(drafts[key]), false, conflicts.has(key))}
      >
        {all.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  };
  const checkCell = (target: Target, id: string, stored: boolean, label: string, disabled = false) => {
    const key = keyOf(target, id, 'active');
    return (
      <input
        type="checkbox"
        aria-label={label}
        checked={inputOf(target, id, 'active', stored) as boolean}
        disabled={disabled}
        onChange={event => onEdit(target, id, 'active', stored, event.target.checked)}
        className={`h-4 w-4 cursor-pointer accent-action ${drafts[key] ? 'outline outline-2 outline-warning-600' : ''}`}
      />
    );
  };

  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell className="min-w-[96px]">Code</TableHeaderCell>
          <TableHeaderCell className="min-w-[180px]">Item</TableHeaderCell>
          <TableHeaderCell className="min-w-[150px]">Urdu</TableHeaderCell>
          <TableHeaderCell className="min-w-[140px]">Category</TableHeaderCell>
          <TableHeaderCell className="min-w-[140px]">Department</TableHeaderCell>
          <TableHeaderCell className="w-14">Item on</TableHeaderCell>
          <TableHeaderCell className="min-w-[110px]">Size</TableHeaderCell>
          <TableHeaderCell className="min-w-[144px] text-right">Rs</TableHeaderCell>
          <TableHeaderCell className="w-14">On</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.flatMap(row =>
          row.sizes.map((size, index) => {
            const priceKey = keyOf('SIZE', size.id, 'price');
            const priceDraft = drafts[priceKey];
            const priceProblem = priceDraft ? problemOf(priceDraft) : null;
            const sizeLabel = `${row.name} ${size.name}`;
            return (
              <tr key={size.id} data-testid={`bulk-row-${size.id}`} className="border-t border-line align-top">
                {index === 0 ? (
                  <>
                    <TableCell rowSpan={row.sizes.length}>{textCell('ITEM', row.id, 'code', row.code, `${row.name} code`)}</TableCell>
                    <TableCell rowSpan={row.sizes.length}>
                      {textCell('ITEM', row.id, 'name', row.name, `${row.name} name`)}
                      {row.kind === 'DEAL' ? <Badge className="mt-1">Deal</Badge> : null}
                    </TableCell>
                    <TableCell rowSpan={row.sizes.length}>{textCell('ITEM', row.id, 'name_ur', row.name_ur, `${row.name} Urdu name`, true)}</TableCell>
                    <TableCell rowSpan={row.sizes.length}>
                      {selectCell(row.id, 'category_id', row.category_id, row.category_name, categories, `${row.name} category`)}
                    </TableCell>
                    <TableCell rowSpan={row.sizes.length}>
                      {row.kind === 'DEAL' ? (
                        <span className="text-[12.5px] text-ink-muted">—</span>
                      ) : (
                        selectCell(row.id, 'department_id', row.department_id, row.department_name, departments, `${row.name} department`)
                      )}
                    </TableCell>
                    <TableCell rowSpan={row.sizes.length}>{checkCell('ITEM', row.id, row.active, `${row.name} on`)}</TableCell>
                  </>
                ) : null}
                <TableCell>{row.kind === 'DEAL' ? <span className="text-[13px]">{size.name}</span> : textCell('SIZE', size.id, 'name', size.name, `${sizeLabel} size name`)}</TableCell>
                <TableCell className="text-right">
                  {canPrice ? (
                    <div className="flex flex-col items-end gap-0.5">
                      <input
                        aria-label={`${sizeLabel} price`}
                        inputMode="decimal"
                        value={inputOf('SIZE', size.id, 'price', size.price) as string}
                        onChange={event => onEdit('SIZE', size.id, 'price', size.price, event.target.value)}
                        aria-invalid={priceProblem ? true : undefined}
                        className={`${cellClass(Boolean(priceDraft), Boolean(priceProblem), conflicts.has(priceKey))} w-28 text-right tabular-nums`}
                      />
                      {priceProblem ? (
                        <span role="alert" className="text-[11px] font-medium text-danger-600">
                          {priceProblem}
                        </span>
                      ) : null}
                      {priceDraft && !priceProblem ? <span className="text-[11px] text-ink-muted">was {formatMoney(priceDraft.expected as string)}</span> : null}
                      {conflicts.has(priceKey) && !priceDraft ? <span className="text-[11px] font-semibold text-warning-700">Changed by someone else</span> : null}
                    </div>
                  ) : (
                    <span className="tabular-nums">{formatMoney(size.price)}</span>
                  )}
                </TableCell>
                <TableCell>{checkCell('SIZE', size.id, size.active, `${sizeLabel} on`, row.kind === 'DEAL')}</TableCell>
              </tr>
            );
          }),
        )}
      </TableBody>
    </Table>
  );
}

const MODE_OPTIONS = [
  { value: 'PERCENT', label: '%' },
  { value: 'RS', label: 'Rs' },
];
const ROUNDING_OPTIONS = [
  { value: '0', label: 'No rounding' },
  { value: '5', label: 'Nearest 5' },
  { value: '10', label: 'Nearest 10' },
];

/** B-6: + / - % or Rs for every size of the rows shown, rounded; a preview first, then "Grid mein daalo". */
function BulkPriceDialog({
  rows,
  drafts,
  onClose,
  onApply,
}: {
  rows: BulkItem[];
  drafts: Record<string, Draft>;
  onClose: () => void;
  onApply: (prices: { id: string; expected: string; input: string }[]) => void;
}) {
  const [mode, setMode] = useState<BulkPriceMode>('PERCENT');
  const [amount, setAmount] = useState('');
  const [rounding, setRounding] = useState<BulkRounding>(0);
  const change = amount.trim() === '' ? null : parseChange(mode, amount);
  const lines = rows.flatMap(row =>
    row.sizes.map(size => {
      const draft = drafts[keyOf('SIZE', size.id, 'price')];
      // A size already edited by hand is changed from what it shows now; its expected stays the stored price.
      const from = draft && typeof draft.input === 'string' && normalizeMoney(draft.input) ? normalizeMoney(draft.input)! : size.price;
      const to = change && 'value' in change ? newPrice(from, mode, change.value, rounding) : null;
      return { id: size.id, label: `${row.name} · ${size.name}`, expected: size.price, from, to };
    }),
  );
  const ready = change !== null && 'value' in change;
  const usable = lines.filter(line => line.to !== null && !sameMoney(line.to, line.from));
  return (
    <Modal
      open
      size="lg"
      title="Sab qeematein +/− % ya Rs"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Wapis
          </Button>
          <Button disabled={!ready || usable.length === 0} onClick={() => onApply(usable.map(line => ({ id: line.id, expected: line.expected, input: line.to! })))}>
            Grid mein daalo ({usable.length})
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-secondary">
          For every size shown in the grid ({lines.length}). Nothing is saved here: the new prices go into the grid, then “Save sab” saves them.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-[110px]">
            <Select label="Change by" options={MODE_OPTIONS} value={mode} onChange={event => setMode(event.target.value as BulkPriceMode)} />
          </div>
          <label className="flex flex-col gap-1 text-[13px] font-medium text-ink">
            Amount
            <input
              aria-label="Amount"
              inputMode="decimal"
              value={amount}
              onChange={event => setAmount(event.target.value)}
              placeholder={mode === 'PERCENT' ? 'e.g. 10 or -5' : 'e.g. 50 or -20'}
              className="h-10 w-32 rounded-control border border-line-strong px-2 text-[13px] outline-none focus:border-primary-500"
            />
          </label>
          <div className="w-[160px]">
            <Select label="Rounding" options={ROUNDING_OPTIONS} value={String(rounding)} onChange={event => setRounding(Number(event.target.value) as BulkRounding)} />
          </div>
        </div>
        {change && 'error' in change ? (
          <p role="alert" className="text-[12.5px] font-medium text-danger-600">
            {change.error}
          </p>
        ) : null}
        {ready ? (
          <ul aria-label="Preview" className="max-h-[320px] divide-y divide-line overflow-y-auto rounded-control border border-line">
            {lines.map(line => (
              <li key={line.id} data-testid={`preview-${line.id}`} className="flex justify-between gap-3 px-3 py-1.5 text-[13px]">
                <span>{line.label}</span>
                <span className="tabular-nums">
                  {formatMoney(line.from)} → {line.to === null ? <b className="text-danger-600">refused (below 0 or too high)</b> : <b>{formatMoney(line.to)}</b>}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Modal>
  );
}
