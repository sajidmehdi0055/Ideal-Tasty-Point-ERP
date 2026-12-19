import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataImportPage } from '../DataImportPage';
import type { ImportBatch, ImportPreview, ImportRow } from '../types';
import { errorResponse, jsonResponse, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { SERVER_UNREACHABLE_MESSAGE } from '../../../lib/api-client';

/* Data import (ADR-0017 D-01) against docs/engineering/import-contract.md: only fetch is stubbed. */

const PREVIEW_URL = '/api/admin/imports/preview';
const COMMIT_URL = '/api/admin/imports/commit';
const CHECKSUM = 'c'.repeat(64);
const BRANDS_CSV = 'name\nShahi Spices\nGeneric / No Brand\nShahi Spices\nshahi-spices\nمہک مصالحہ\n';

function row(n: number, status: ImportRow['status'], name: string, issues: ImportRow['issues'] = []): ImportRow {
  return { row: n, status, values: { name }, issues };
}

/** The contract's example: 2 new, 1 already exists, 1 duplicate in file, 1 possible duplicate. */
function brandsPreview(overrides: Partial<ImportPreview> = {}): ImportPreview {
  return {
    kind: 'brands',
    file_name: 'brands.csv',
    file_sha256: 'f'.repeat(64),
    checksum: CHECKSUM,
    columns: ['name'],
    summary: { total: 5, new: 2, already_exists: 1, duplicate_in_file: 1, possible_duplicate: 1, error: 0 },
    rows: [
      row(2, 'NEW', 'Shahi Spices'),
      row(3, 'ALREADY_EXISTS', 'Generic / No Brand', [{ field: 'name', message: 'Already exists: "Generic / No Brand"' }]),
      row(4, 'DUPLICATE_IN_FILE', 'Shahi Spices', [{ field: 'name', message: 'Same as row 2' }]),
      row(5, 'POSSIBLE_DUPLICATE', 'shahi-spices', [
        { field: 'name', message: 'Looks like row 2; confirm to import it as a new record' },
      ]),
      row(6, 'NEW', 'مہک مصالحہ'),
    ],
    ...overrides,
  };
}

const PACK_PREVIEW: ImportPreview = {
  kind: 'pack_variants',
  file_name: 'pack_variants.csv',
  file_sha256: 'f'.repeat(64),
  checksum: CHECKSUM,
  columns: ['item', 'brand', 'pack_unit', 'conversion_factor'],
  summary: { total: 3, new: 1, already_exists: 1, duplicate_in_file: 0, possible_duplicate: 0, error: 1 },
  rows: [
    { row: 2, status: 'NEW', values: { item: 'Ghee', brand: 'Sunehra Ghee', pack_unit: 'TIN', conversion_factor: '16' }, issues: [] },
    {
      row: 3,
      status: 'ALREADY_EXISTS',
      values: { item: 'Basmati Rice (Sella)', brand: 'Pak Basmati Mills', pack_unit: 'BAG', conversion_factor: '25' },
      issues: [{ field: null, message: 'Already exists: Basmati Rice (Sella) · Pak Basmati Mills · BAG of 25' }],
    },
    {
      row: 4,
      status: 'ERROR',
      values: { item: 'Ghee', brand: 'Old Brand', pack_unit: 'TIN', conversion_factor: '16' },
      issues: [{ field: 'brand', message: 'Brand "Old Brand" is inactive' }],
    },
  ],
};

const BATCH: ImportBatch = {
  id: 'batch-1',
  kind: 'brands',
  file_name: 'brands.csv',
  file_sha256: 'f'.repeat(64),
  rows_total: 5,
  rows_new: 3,
  rows_skipped: 2,
  branch_id: 'branch-main',
  actor_user_id: 'user-owner',
  created_at: '2026-12-09T10:00:00.000Z',
};

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;

const key = (url: string, init?: RequestInit) => `${init?.method ?? 'GET'} ${url}`;
const calls = (url: string) => fetchMock.mock.calls.filter(call => String(call[0]) === url);
const bodyOf = (url: string, index = 0) => JSON.parse(String((calls(url)[index]![1] as RequestInit).body)) as Record<string, unknown>;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = {
    [`POST ${PREVIEW_URL}`]: () => jsonResponse(brandsPreview()),
    [`POST ${COMMIT_URL}`]: () => jsonResponse(BATCH, 201),
  };
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const handler = routes[key(String(input), init)];
    if (!handler) throw new Error(`Unexpected request ${key(String(input), init)}`);
    return handler(init);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function renderPage() {
  return renderWithAuth(<DataImportPage />, { route: '/admin/import' });
}

const csvFile = (text: string, name = 'brands.csv') => new File([text], name, { type: 'text/csv' });

async function chooseKind(label: string) {
  await userEvent.selectOptions(screen.getByLabelText('What does the file hold?'), label);
}

async function chooseFile(file: File) {
  await userEvent.upload(screen.getByLabelText('Choose CSV file'), file);
}

/** Owner previews the brands example file. */
async function previewBrands() {
  renderPage();
  await chooseKind('2. Brands');
  await chooseFile(csvFile(BRANDS_CSV));
  await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await screen.findByRole('table', { name: 'Preview rows' });
}

const importButton = () => screen.getByRole('button', { name: /^Import( |$)/ });
const filterButton = (label: string) =>
  within(screen.getByRole('group', { name: 'Filter by status' })).getByRole('button', { name: new RegExp(`^${label}, `) });
const shownRows = () => screen.getAllByTestId(/^preview-row-/).map(element => element.getAttribute('data-testid'));

describe('Data import — access', () => {
  it.each(['MANAGER', 'STORE_KEEPER'] as const)('shows the no-access state to a %s (no data.import), no API call', role => {
    renderWithAuth(<DataImportPage />, { role, route: '/admin/import' });
    expect(screen.getByText("You don't have access to Data import")).toBeInTheDocument();
    expect(screen.getByText(/Only the Owner can see this page/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Preview' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a Manager given every grantable code still has no access (data.import is Owner only)', () => {
    renderWithAuth(<DataImportPage />, { permissions: ['users.view', 'item.view', 'stock.opening'], role: 'MANAGER' });
    expect(screen.getByText("You don't have access to Data import")).toBeInTheDocument();
  });
});

describe('Data import — steps', () => {
  it('lists the eleven kinds in import order with a template download each and the CSV UTF-8 hint', () => {
    renderPage();
    const steps = screen.getAllByTestId(/^step-/).map(element => element.getAttribute('data-testid'));
    expect(steps).toEqual([
      'step-units',
      'step-brands',
      'step-suppliers',
      'step-locations',
      'step-items',
      'step-pack_variants',
      'step-opening_stock',
      'step-menu_recipes',
      'step-batch_recipes',
      'step-menu_sizes',
      'step-menu_prices',
    ]);
    const link = screen.getByRole('link', { name: 'Download template: Pack variants' });
    expect(link).toHaveAttribute('href', '/import-templates/pack_variants.csv');
    expect(link).toHaveAttribute('download', 'pack_variants.csv');
    expect(screen.getAllByRole('link', { name: /^Download template:/ })).toHaveLength(11);
    expect(screen.getAllByText(/CSV UTF-8 \(Comma delimited\)/).length).toBeGreaterThan(0);
    expect(screen.getByTestId('step-units')).toHaveAttribute('aria-current', 'step');
  });

  it('choosing a step selects that kind', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Step 5: Items — choose' }));
    expect(screen.getByLabelText('What does the file hold?')).toHaveValue('items');
    expect(screen.getByTestId('step-items')).toHaveAttribute('aria-current', 'step');
  });
});

describe('Data import — choosing a file', () => {
  it('refuses a file over 5 MB before sending anything', async () => {
    renderPage();
    await chooseFile(csvFile('x'.repeat(5 * 1024 * 1024 + 1), 'huge.csv'));
    expect(screen.getByText(/This file is 5\.0 MB\. A file may be at most 5 MB — split it into smaller files\./)).toBeInTheDocument();
    expect(screen.getByTestId('chosen-file')).toHaveTextContent('No file chosen');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByText('Choose a CSV file first.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts a file of exactly 5 MB', async () => {
    renderPage();
    await chooseFile(csvFile('x'.repeat(5 * 1024 * 1024), 'edge.csv'));
    expect(screen.getByTestId('chosen-file')).toHaveTextContent('edge.csv');
    expect(screen.queryByText(/A file may be at most 5 MB/)).not.toBeInTheDocument();
  });

  it('asks for a file when Preview is pressed without one', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByText('Choose a CSV file first.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Data import — preview', () => {
  it('sends kind, file name and the file text, then shows every row with its status and the counts', async () => {
    await previewBrands();
    expect(bodyOf(PREVIEW_URL)).toEqual({ kind: 'brands', file_name: 'brands.csv', csv: BRANDS_CSV });

    expect(shownRows()).toEqual(['preview-row-2', 'preview-row-3', 'preview-row-4', 'preview-row-5', 'preview-row-6']);
    expect(within(screen.getByTestId('preview-row-3')).getByText('Already exists')).toBeInTheDocument();
    expect(within(screen.getByTestId('preview-row-4')).getByText('Same as row 2')).toBeInTheDocument();
    expect(within(screen.getByTestId('preview-row-6')).getByText('مہک مصالحہ')).toBeInTheDocument();

    expect(filterButton('All')).toHaveAccessibleName('All, 5 rows');
    expect(filterButton('New')).toHaveAccessibleName('New, 2 rows');
    expect(filterButton('Already exists')).toHaveAccessibleName('Already exists, 1 row');
    expect(filterButton('Duplicate in file')).toHaveAccessibleName('Duplicate in file, 1 row');
    expect(filterButton('Possible duplicate')).toHaveAccessibleName('Possible duplicate, 1 row');
    expect(filterButton('Error')).toHaveAccessibleName('Error, 0 rows');
    expect(screen.getByText('brands.csv · 5 rows · nothing has been saved yet')).toBeInTheDocument();
  });

  it('filters the rows by status', async () => {
    await previewBrands();
    await userEvent.click(filterButton('New'));
    expect(filterButton('New')).toHaveAttribute('aria-pressed', 'true');
    expect(shownRows()).toEqual(['preview-row-2', 'preview-row-6']);
    expect(screen.getByText('2 of 5 rows')).toBeInTheDocument();

    await userEvent.click(filterButton('Error'));
    expect(screen.getByText('No rows with this status')).toBeInTheDocument();

    await userEvent.click(filterButton('All'));
    expect(shownRows()).toHaveLength(5);
  });

  it('shows error rows with the column and the message, and disables Import while any error exists', async () => {
    routes[`POST ${PREVIEW_URL}`] = () => jsonResponse(PACK_PREVIEW);
    renderPage();
    await chooseKind('6. Pack variants');
    await chooseFile(csvFile('item,brand,pack_unit,conversion_factor\n…', 'pack_variants.csv'));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('table', { name: 'Preview rows' });

    const errorRow = within(screen.getByTestId('preview-row-4'));
    expect(errorRow.getByText('Error')).toBeInTheDocument();
    expect(errorRow.getByText('brand:')).toBeInTheDocument();
    expect(errorRow.getByText('Brand "Old Brand" is inactive')).toBeInTheDocument();
    for (const header of ['item', 'brand', 'pack_unit', 'conversion_factor']) {
      expect(screen.getByRole('columnheader', { name: new RegExp(header, 'i') })).toBeInTheDocument();
    }
    expect(screen.getByText(/1 row has errors, so nothing can be imported yet/)).toBeInTheDocument();
    // No possible duplicates in this file: no "Import as new" column.
    expect(screen.queryByRole('columnheader', { name: /Import as new/i })).not.toBeInTheDocument();
    expect(importButton()).toBeDisabled();
  });

  it('explains a whole-file problem in plain words', async () => {
    routes[`POST ${PREVIEW_URL}`] = () => errorResponse(400, 'IMPORT_MISSING_COLUMNS', { columns: ['unit_type'] });
    renderPage();
    await chooseFile(csvFile('name\nKG\n', 'units.csv'));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('These required columns are missing: unit_type. Start from the Units template.')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Preview rows' })).not.toBeInTheDocument();
  });

  it('explains a header with too many columns in plain words', async () => {
    routes[`POST ${PREVIEW_URL}`] = () => errorResponse(400, 'IMPORT_TOO_MANY_COLUMNS', { max_columns: 100 });
    renderPage();
    await chooseFile(csvFile('name\nKG\n', 'units.csv'));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(
      await screen.findByText('The first row has too many columns. Start from the Units template and keep only its columns.'),
    ).toBeInTheDocument();
  });

  it('explains a file that is not UTF-8', async () => {
    routes[`POST ${PREVIEW_URL}`] = () => errorResponse(400, 'IMPORT_NOT_UTF8');
    renderPage();
    await chooseFile(csvFile('name\nKG\n', 'units.csv'));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/This file is not saved as UTF-8\. In Excel use File → Save as/)).toBeInTheDocument();
  });

  it('shows the server-unreachable message when the preview cannot be sent', async () => {
    routes[`POST ${PREVIEW_URL}`] = () => Promise.reject(new TypeError('Failed to fetch'));
    renderPage();
    await chooseFile(csvFile('name\nKG\n', 'units.csv'));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
  });

  it('changing the kind clears the preview', async () => {
    await previewBrands();
    await chooseKind('3. Suppliers');
    expect(screen.queryByRole('table', { name: 'Preview rows' })).not.toBeInTheDocument();
  });
});

describe('Data import — possible duplicates and commit', () => {
  it('Import stays disabled until every possible duplicate is ticked "Import as new"', async () => {
    await previewBrands();
    expect(screen.getByText(/1 row looks like a record that is already saved or an earlier row/)).toBeInTheDocument();
    expect(importButton()).toBeDisabled();
    // Only the POSSIBLE_DUPLICATE row has the tick box.
    expect(screen.getAllByRole('checkbox', { name: /^Import row \d+ as new$/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole('checkbox', { name: 'Import row 5 as new' }));
    expect(importButton()).toBeEnabled();
    expect(importButton()).toHaveTextContent('Import 3 brands');
    expect(screen.getByText('Ready: 3 brands will be added, 2 rows skipped.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Import row 5 as new' }));
    expect(importButton()).toBeDisabled();
  });

  it('confirms, sends the same text with the checksum and confirmed_rows, and shows added / skipped', async () => {
    await previewBrands();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Import row 5 as new' }));
    await userEvent.click(importButton());

    const dialog = within(screen.getByRole('dialog', { name: 'Import 3 brands?' }));
    expect(dialog.getByText(/including 1 row you ticked “Import as new”/)).toBeInTheDocument();
    expect(dialog.getByText(/2 rows that already exist or repeat an earlier row will be skipped/)).toBeInTheDocument();
    expect(dialog.getByText(/Records that are already saved are never changed\./)).toBeInTheDocument();
    expect(calls(COMMIT_URL)).toHaveLength(0);

    await userEvent.click(dialog.getByRole('button', { name: 'Import' }));

    expect(await screen.findByText('Brands imported: 3 brands added, 2 rows skipped')).toBeInTheDocument();
    expect(bodyOf(COMMIT_URL)).toEqual({
      kind: 'brands',
      file_name: 'brands.csv',
      csv: BRANDS_CSV,
      checksum: CHECKSUM,
      confirmed_rows: [5],
    });
    const result = within(screen.getByRole('region', { name: 'Import finished' }));
    expect(result.getByText('Added').nextElementSibling).toHaveTextContent('3');
    expect(result.getByText('Skipped').nextElementSibling).toHaveTextContent('2');
    expect(screen.queryByRole('table', { name: 'Preview rows' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chosen-file')).toHaveTextContent('No file chosen');

    await userEvent.click(screen.getByRole('button', { name: 'Next: Suppliers' }));
    expect(screen.getByLabelText('What does the file hold?')).toHaveValue('suppliers');
    expect(screen.queryByRole('region', { name: 'Import finished' })).not.toBeInTheDocument();
  });

  it('sends no confirmed_rows when there are no possible duplicates', async () => {
    routes[`POST ${PREVIEW_URL}`] = () =>
      jsonResponse(
        brandsPreview({
          summary: { total: 2, new: 1, already_exists: 1, duplicate_in_file: 0, possible_duplicate: 0, error: 0 },
          rows: [row(2, 'NEW', 'Shahi Spices'), row(3, 'ALREADY_EXISTS', 'Generic / No Brand')],
        }),
      );
    await previewBrands();
    await userEvent.click(importButton());
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Import' }));
    await screen.findByRole('region', { name: 'Import finished' });
    expect(bodyOf(COMMIT_URL)).not.toHaveProperty('confirmed_rows');
  });

  it('Cancel in the confirm dialog sends nothing', async () => {
    await previewBrands();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Import row 5 as new' }));
    await userEvent.click(importButton());
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls(COMMIT_URL)).toHaveLength(0);
  });
});

describe('Data import — commit refused', () => {
  async function commitWith(response: () => Response) {
    routes[`POST ${COMMIT_URL}`] = response;
    await previewBrands();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Import row 5 as new' }));
    await userEvent.click(importButton());
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Import' }));
  }

  it('409 busy: says another import is running and "Try again" sends the same commit again', async () => {
    await commitWith(() => errorResponse(409, 'IMPORT_BUSY'));
    expect(
      await screen.findByText('Another import is running right now, so nothing was imported yet — try again in a moment.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Preview again' })).not.toBeInTheDocument();
    expect(importButton()).toBeEnabled();

    routes[`POST ${COMMIT_URL}`] = () => jsonResponse(BATCH, 201);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Brands imported: 3 brands added, 2 rows skipped')).toBeInTheDocument();
    expect(calls(COMMIT_URL)).toHaveLength(2);
    expect(bodyOf(COMMIT_URL, 1)).toEqual(bodyOf(COMMIT_URL, 0));
    expect(calls(PREVIEW_URL)).toHaveLength(1);
  });

  it('409 stale: explains it in one sentence and "Preview again" previews the same text again', async () => {
    await commitWith(() => errorResponse(409, 'IMPORT_PREVIEW_STALE'));
    expect(
      await screen.findByText(/^Nothing was imported because the file or the saved records changed after this preview/),
    ).toBeInTheDocument();
    expect(importButton()).toBeDisabled();
    expect(screen.queryByRole('region', { name: 'Import finished' })).not.toBeInTheDocument();

    routes[`POST ${PREVIEW_URL}`] = () =>
      jsonResponse(
        brandsPreview({
          checksum: 'd'.repeat(64),
          summary: { total: 5, new: 1, already_exists: 2, duplicate_in_file: 1, possible_duplicate: 1, error: 0 },
          rows: [
            row(2, 'ALREADY_EXISTS', 'Shahi Spices'),
            row(3, 'ALREADY_EXISTS', 'Generic / No Brand'),
            row(4, 'DUPLICATE_IN_FILE', 'Shahi Spices'),
            row(5, 'POSSIBLE_DUPLICATE', 'shahi-spices'),
            row(6, 'NEW', 'مہک مصالحہ'),
          ],
        }),
      );
    await userEvent.click(screen.getByRole('button', { name: 'Preview again' }));
    await waitFor(() => expect(calls(PREVIEW_URL)).toHaveLength(2));
    expect(bodyOf(PREVIEW_URL, 1)).toEqual(bodyOf(PREVIEW_URL, 0));
    await waitFor(() => expect(screen.queryByText(/changed after this preview/)).not.toBeInTheDocument());
    expect(within(screen.getByTestId('preview-row-2')).getByText('Already exists')).toBeInTheDocument();
    // Confirmations are asked again after a new preview.
    expect(screen.getByRole('checkbox', { name: 'Import row 5 as new' })).not.toBeChecked();
  });

  it('422 row failed: names the row, says nothing was imported, offers "Preview again"', async () => {
    await commitWith(() =>
      jsonResponse(
        {
          error: 'IMPORT_ROW_FAILED',
          message: 'Row 6: A brand with this name already exists; nothing was imported',
          row: 6,
          reason: 'DUPLICATE_BRAND_NAME',
        },
        422,
      ),
    );
    expect(await screen.findByText(/^Nothing was imported because row 6 was refused while saving/)).toBeInTheDocument();
    expect(screen.getByText(/Server said: Row 6: A brand with this name already exists/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview again' })).toBeInTheDocument();
    expect(importButton()).toBeDisabled();
  });

  it('422 with rows (e.g. errors appeared since the preview) names the rows', async () => {
    await commitWith(() => errorResponse(422, 'IMPORT_HAS_ERRORS', { rows: [3, 4] }));
    expect(await screen.findByText('Nothing was imported: rows 3, 4 have errors now. Preview again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview again' })).toBeInTheDocument();
  });

  it('a network failure keeps the preview and lets the Owner try Import again', async () => {
    await commitWith(() => {
      throw new TypeError('Failed to fetch');
    });
    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Preview again' })).not.toBeInTheDocument();
    expect(importButton()).toBeEnabled();
  });
});

describe('Data import — recipes (Mahir 5.2)', () => {
  const RECIPE_PREVIEW: ImportPreview = {
    kind: 'menu_recipes',
    file_name: 'menu_recipes.csv',
    file_sha256: 'f'.repeat(64),
    checksum: CHECKSUM,
    columns: ['menu_item', 'size', 'addon_group', 'addon', 'group', 'stock_item', 'quantity', 'unit', 'order_types'],
    summary: { total: 3, new: 2, already_exists: 1, duplicate_in_file: 0, possible_duplicate: 0, error: 0 },
    rows: [
      { row: 2, status: 'NEW', values: { menu_item: 'Tikka Pizza', size: 'Large', group: 'Pizza', stock_item: 'Cheese', quantity: '0.18', unit: 'kg' }, issues: [] },
      { row: 3, status: 'NEW', values: { menu_item: 'Tikka Pizza', size: 'Large', stock_item: 'Pizza box', quantity: '1', order_types: 'TAKEAWAY' }, issues: [] },
      {
        row: 4,
        status: 'ALREADY_EXISTS',
        values: { menu_item: 'Zinger', size: 'Regular', stock_item: 'Bun', quantity: '1' },
        issues: [{ field: null, message: 'Recipe already exists (v2); change it on the recipe screen' }],
      },
    ],
  };

  it('offers Menu recipes and Batch recipes after Opening stock, with their templates', () => {
    renderPage();
    expect(screen.getByRole('link', { name: 'Download template: Menu recipes' })).toHaveAttribute('href', '/import-templates/menu_recipes.csv');
    expect(screen.getByRole('link', { name: 'Download template: Batch recipes' })).toHaveAttribute('href', '/import-templates/batch_recipes.csv');
  });

  it('?kind=batch_recipes (from the recipe list) opens that step; an unknown kind falls back to Units', () => {
    const first = renderWithAuth(<DataImportPage />, { route: '/admin/import?kind=batch_recipes' });
    expect(screen.getByLabelText('What does the file hold?')).toHaveValue('batch_recipes');
    expect(screen.getByTestId('step-batch_recipes')).toHaveAttribute('aria-current', 'step');
    first.unmount();
    renderWithAuth(<DataImportPage />, { route: '/admin/import?kind=nonsense' });
    expect(screen.getByLabelText('What does the file hold?')).toHaveValue('units');
  });

  it('previews a menu recipe file: line columns, recipe-line nouns, commit with the checksum', async () => {
    routes[`POST ${PREVIEW_URL}`] = () => jsonResponse(RECIPE_PREVIEW);
    routes[`POST ${COMMIT_URL}`] = () => jsonResponse({ ...BATCH, kind: 'menu_recipes', file_name: 'menu_recipes.csv', rows_total: 3, rows_new: 2, rows_skipped: 1 }, 201);
    renderWithAuth(<DataImportPage />, { route: '/admin/import?kind=menu_recipes' });
    await chooseFile(csvFile('menu_item,size,addon_group,addon,group,stock_item,quantity,unit,order_types\n', 'menu_recipes.csv'));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const table = await screen.findByRole('table', { name: 'Preview rows' });
    expect(within(table).getByRole('columnheader', { name: 'stock_item' })).toBeInTheDocument();
    expect(within(table).getByText('Recipe already exists (v2); change it on the recipe screen')).toBeInTheDocument();
    expect(screen.getByText('Ready: 2 recipe lines will be added, 1 row skipped.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Import 2 recipe lines' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Menu recipes imported: 2 recipe lines added, 1 row skipped')).toBeInTheDocument();
    expect(bodyOf(COMMIT_URL)).toMatchObject({ kind: 'menu_recipes', checksum: CHECKSUM });
    expect(screen.getByRole('button', { name: 'Next: Batch recipes' })).toBeInTheDocument();
  });

  // Mahir 3.7 (mahir-3.7-menu-export-import-contract.md I-1): the menu export read back changes existing sizes and prices.
  it('previews a menu sizes file: Will change / No change counts, change wording, commit with the checksum', async () => {
    const MENU_PREVIEW: ImportPreview = {
      kind: 'menu_sizes',
      file_name: 'menu-items.csv',
      file_sha256: 'f'.repeat(64),
      checksum: CHECKSUM,
      columns: ['code', 'size', 'price'],
      summary: { total: 3, new: 0, already_exists: 0, duplicate_in_file: 0, possible_duplicate: 0, error: 0, update: 2, unchanged: 1 },
      rows: [
        { row: 2, status: 'UPDATE', values: { code: 'PZ1', size: 'Medium', price: '1250' }, issues: [] },
        { row: 3, status: 'UPDATE', values: { code: 'PZ1', size: 'Large', price: '1700' }, issues: [] },
        { row: 4, status: 'UNCHANGED', values: { code: 'P2', size: 'Regular', price: '100.00' }, issues: [] },
      ],
    };
    routes[`POST ${PREVIEW_URL}`] = () => jsonResponse(MENU_PREVIEW);
    routes[`POST ${COMMIT_URL}`] = () => jsonResponse({ ...BATCH, kind: 'menu_sizes', file_name: 'menu-items.csv', rows_total: 3, rows_new: 2, rows_skipped: 1 }, 201);
    renderWithAuth(<DataImportPage />, { route: '/admin/import?kind=menu_sizes' });
    expect(screen.getByTestId('step-menu_prices')).toBeInTheDocument();
    await chooseFile(csvFile('code,size,price\n', 'menu-items.csv'));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const table = await screen.findByRole('table', { name: 'Preview rows' });
    expect(within(table).getAllByText('Will change')).toHaveLength(2);
    expect(within(table).getByText('No change')).toBeInTheDocument();
    const filters = screen.getByRole('group', { name: 'Filter by status' });
    expect(within(filters).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
      'All, 3 rows', 'Will change, 2 rows', 'No change, 1 row', 'Error, 0 rows',
    ]);
    expect(screen.getByText('Ready: 2 rows will change the menu, 1 row have no change.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Import 2 rows of changes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the menu from 2 rows?' });
    expect(within(dialog).getByText(/one menu change/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Menu sizes imported: 2 rows changed, 1 row without change')).toBeInTheDocument();
    expect(bodyOf(COMMIT_URL)).toMatchObject({ kind: 'menu_sizes', checksum: CHECKSUM, csv: 'code,size,price\n' });
    expect(bodyOf(COMMIT_URL)).not.toHaveProperty('confirmed_rows');
    expect(screen.getByRole('button', { name: 'Next: Menu prices' })).toBeInTheDocument();
  });

  it('a menu prices file with an error row cannot be imported', async () => {
    routes[`POST ${PREVIEW_URL}`] = () =>
      jsonResponse({
        kind: 'menu_prices',
        file_name: 'p.csv',
        file_sha256: 'f'.repeat(64),
        checksum: CHECKSUM,
        columns: ['code', 'size', 'price'],
        summary: { total: 1, new: 0, already_exists: 0, duplicate_in_file: 0, possible_duplicate: 0, error: 1, update: 0, unchanged: 0 },
        rows: [{ row: 2, status: 'ERROR', values: { code: 'P2', size: 'Regular', price: '1' }, issues: [{ field: 'price', message: 'Changing a price needs the permission "menu.price"' }] }],
      } satisfies ImportPreview);
    renderWithAuth(<DataImportPage />, { route: '/admin/import?kind=menu_prices' });
    await chooseFile(csvFile('code,size,price\n', 'p.csv'));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('Changing a price needs the permission "menu.price"')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  });
});
