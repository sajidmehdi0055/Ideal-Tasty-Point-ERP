import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { dispatchLiveData } from '../../../lib/live';
import { fakeUser, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { PurchaserMatchingPage } from '../PurchaserMatchingPage';
import type { MatchDetail, MatchRow } from '../types';

/* PUR-2 (docs/engineering/pur-2-contract.md 6.4, 8.9 – 8.11, 13.2, 14.3): Purchaser matching and review. */

const REVIEWER = fakeUser('MANAGER', { permissions: ['po.view', 'purchase.view', 'purchaser.match.view', 'purchaser.match.review'] });
const VIEWER_NO_AMOUNTS = fakeUser('MANAGER', { permissions: ['po.view', 'purchaser.match.view'] });

function row(overrides: Partial<MatchRow> = {}): MatchRow {
  return {
    purchase_order_line_id: 'pol-oil', purchase_order_id: 'po-45', po_number: 'PO-000045', order_date: '2026-12-13', supplier_name: 'Hafeez Traders',
    item_name: 'Cooking oil', item_name_ur: 'تیل', item_code: 'OIL-1', brand_name: 'Dalda', pack_label: '5 L tin',
    purchasers: [{ id: 'pur-aslam', name: 'Aslam' }],
    ordered_quantity: '10', bought_quantity: '10', waiting_quantity: '0', received_quantity: '9', difference_quantity: '-1',
    purchaser_amount: '4500.00', store_amount: '4050.00', difference_amount: '-450.00',
    status: 'NEEDS_REVIEW', state: 'state-1', last_review: null,
    ...overrides,
  };
}

function detail(overrides: Partial<MatchDetail> = {}): MatchDetail {
  return {
    ...row(),
    purchases: [{ id: 'p1', purchase_number: 'PUR-000123', purchaser_id: 'pur-aslam', purchaser_name: 'Aslam', status: 'RECEIVED', quantity: '10', rate: '450.00', amount: '4500.00', goods_receipt_id: 'gr-1' }],
    receipts: [{ goods_receipt_id: 'gr-1', receipt_number: 'GRN-000010', received_at: '2026-12-13T11:00:00Z', quantity: '9', rate: '450.00' }],
    reviews: [],
    ...overrides,
  };
}

function withoutAmounts(value: MatchRow): MatchRow {
  const copy: Record<string, unknown> = { ...value };
  delete copy.purchaser_amount;
  delete copy.store_amount;
  delete copy.difference_amount;
  return copy as unknown as MatchRow;
}

function listRoute(rows: MatchRow[], needsReview = 1) {
  return () => new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Purchaser-Match-Summary': JSON.stringify({ needs_review: needsReview }) } });
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
});

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Matching list (13.2)', () => {
  it('no access without purchaser.match.view', () => {
    renderWithAuth(<PurchaserMatchingPage />, { user: fakeUser('MANAGER', { permissions: ['po.view'] }) });
    expect(screen.getByText("You don't have access to Purchaser matching")).toBeInTheDocument();
  });

  it('loading, then the Needs review tile, rows with the difference in amber and amounts; status NEEDS_REVIEW by default', async () => {
    const api = stubApi({ 'GET /api/purchaser/matching': listRoute([row()], 3) });
    renderWithAuth(<PurchaserMatchingPage />, { user: REVIEWER });
    expect(screen.getByText('Loading the matching…')).toBeInTheDocument();
    const line = await screen.findByTestId('match-row-pol-oil');
    expect(screen.getByTestId('needs-review-count')).toHaveTextContent('3');
    expect(line).toHaveTextContent('PO-000045');
    expect(line).toHaveTextContent('Cooking oil');
    expect(within(line).getByText('−1')).toHaveClass('text-warning-700');
    expect(line).toHaveTextContent('Rs 4,500.00 / Rs 4,050.00');
    expect(line).toHaveTextContent('−450.00');
    expect(line).toHaveTextContent('Needs review');
    expect(api.calls('GET', '/api/purchaser/matching')[0]!.url.searchParams.get('status')).toBe('NEEDS_REVIEW');
  });

  it('hides amounts when the answer has none (no purchase.view)', async () => {
    stubApi({
      'GET /api/purchaser/matching': listRoute([withoutAmounts(row())]),
      'GET /api/purchaser/matching/pol-oil': () => {
        const value = detail({ purchases: [{ id: 'p1', purchase_number: 'PUR-000123', purchaser_id: 'pur-aslam', purchaser_name: 'Aslam', status: 'RECEIVED', quantity: '10', goods_receipt_id: 'gr-1' }], receipts: [{ goods_receipt_id: 'gr-1', receipt_number: 'GRN-000010', received_at: '2026-12-13T11:00:00Z', quantity: '9' }] });
        return json(withoutAmounts(value));
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserMatchingPage />, { user: VIEWER_NO_AMOUNTS });
    const line = await screen.findByTestId('match-row-pol-oil');
    expect(line).not.toHaveTextContent('Rs');
    expect(screen.queryByRole('columnheader', { name: /Amounts/ })).not.toBeInTheDocument();
    await user.click(within(line).getByRole('button', { name: 'PO-000045' }));
    const drawer = await screen.findByTestId('match-detail');
    expect(drawer).toHaveTextContent('PUR-000123');
    expect(drawer).not.toHaveTextContent('Rs');
    // A viewer without purchaser.match.review sees no Accept / Adjust.
    expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
  });

  it('empty and error states', async () => {
    stubApi({ 'GET /api/purchaser/matching': listRoute([], 0) });
    const first = renderWithAuth(<PurchaserMatchingPage />, { user: REVIEWER });
    expect(await screen.findByText(/No purchase order lines to show/)).toBeInTheDocument();
    first.unmount();
    stubApi({ 'GET /api/purchaser/matching': () => apiError(400, 'VALIDATION_ERROR', 'At most 92 days') });
    renderWithAuth(<PurchaserMatchingPage />, { user: REVIEWER });
    expect(await screen.findByText(/At most 92 days/)).toBeInTheDocument();
  });

  it('a PURCHASER_MATCH event re-reads that row (8.10); a PURCHASER_PURCHASE event re-reads the page', async () => {
    let pages = 0;
    const api = stubApi({
      'GET /api/purchaser/matching': () => {
        pages += 1;
        return listRoute([row()])();
      },
      'GET /api/purchaser/matching/pol-oil': () => json(detail({ status: 'NEEDS_REVIEW', state: 'state-2', received_quantity: '9.5', difference_quantity: '-0.5' })),
    });
    renderWithAuth(<PurchaserMatchingPage />, { user: REVIEWER });
    await screen.findByTestId('match-row-pol-oil');
    act(() => {
      dispatchLiveData({ type: 'PURCHASER_MATCH', id: 'pol-oil', version: '2', op: 'UPSERT', fields: { purchase_order_line_id: 'pol-oil' } });
    });
    await waitFor(() => expect(screen.getByTestId('match-row-pol-oil')).toHaveTextContent('−0.5'));
    expect(api.calls('GET', '/api/purchaser/matching/pol-oil')).toHaveLength(1);
    act(() => {
      dispatchLiveData({ type: 'PURCHASER_PURCHASE', id: 'p9', version: '4', op: 'UPSERT', fields: { id: 'p9', status: 'RECEIVED' } });
    });
    await waitFor(() => expect(pages).toBe(2));
  });
});

describe('Review (8.11)', () => {
  it('Accept sends the state token with a key; the reviewed row leaves the Needs review list', async () => {
    const reviewed = detail({ status: 'REVIEWED', state: 'state-9', last_review: { id: 'r1', outcome: 'ACCEPTED', reviewed_by_name: 'Bilal Khan', reviewed_at: '2026-12-14T06:00:00Z' }, reviews: [{ id: 'r1', outcome: 'ACCEPTED', note: 'Leaked tin', reviewed_by_name: 'Bilal Khan', reviewed_at: '2026-12-14T06:00:00Z', adjustment: null }] });
    const api = stubApi({
      'GET /api/purchaser/matching': listRoute([row()]),
      'GET /api/purchaser/matching/pol-oil': () => json(detail()),
      'POST /api/purchaser/matching/pol-oil/review': () => json(reviewed, 201),
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserMatchingPage />, { user: REVIEWER });
    await user.click(within(await screen.findByTestId('match-row-pol-oil')).getByRole('button', { name: 'PO-000045' }));
    const drawer = await screen.findByTestId('match-detail');
    expect(drawer).toHaveTextContent('GRN-000010');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept the difference' });
    await user.type(within(dialog).getByLabelText(/Note/), 'Leaked tin');
    await user.click(within(dialog).getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Difference accepted')).toBeInTheDocument();
    expect(api.calls('POST', '/api/purchaser/matching/pol-oil/review')[0]!.body).toEqual({ outcome: 'ACCEPTED', state: 'state-1', note: 'Leaked tin' });
    const call = api.fetchMock.mock.calls.find(([input, init]) => String(input).includes('/review') && (init as RequestInit).method === 'POST')!;
    expect(((call[1] as RequestInit).headers as Record<string, string>)['Idempotency-Key']).toMatch(IDEMPOTENCY_KEY_PATTERN);
    await waitFor(() => expect(screen.queryByTestId('match-row-pol-oil')).not.toBeInTheDocument());
    expect(screen.getByTestId('match-detail')).toHaveTextContent('Accepted by Bilal Khan');
  });

  it('Adjust: purchaser preselected when one, needs a direction, amount and reason; sends the signed adjustment', async () => {
    const api = stubApi({
      'GET /api/purchaser/matching': listRoute([row()]),
      'GET /api/purchaser/matching/pol-oil': () => json(detail()),
      'POST /api/purchaser/matching/pol-oil/review': () => json(detail({ status: 'REVIEWED', state: 'state-9' }), 201),
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserMatchingPage />, { user: REVIEWER });
    await user.click(within(await screen.findByTestId('match-row-pol-oil')).getByRole('button', { name: 'PO-000045' }));
    await screen.findByTestId('match-detail');
    await user.click(screen.getByRole('button', { name: 'Adjust' }));
    const dialog = screen.getByRole('dialog', { name: 'Adjust a purchaser account' });
    expect(within(dialog).getByRole('combobox', { name: 'Purchaser' })).toHaveValue('pur-aslam');
    expect(within(dialog).getByText('The store got less than the purchaser wrote.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));
    expect(within(dialog).getByText('Choose the direction.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/purchaser/matching/pol-oil/review')).toHaveLength(0);
    await user.click(within(dialog).getByRole('radio', { name: 'Purchaser to give back (+)' }));
    await user.type(within(dialog).getByLabelText(/^Amount/), '450');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'One tin short');
    await user.click(within(dialog).getByRole('button', { name: 'Save review' }));
    expect(await screen.findByText('Adjustment saved')).toBeInTheDocument();
    expect(api.calls('POST', '/api/purchaser/matching/pol-oil/review')[0]!.body).toEqual({
      outcome: 'ADJUSTED', state: 'state-1', adjustment: { purchaser_id: 'pur-aslam', amount: '450.00', reason: 'One tin short' },
    });
  });

  it('409 MATCH_CHANGED shows the message, takes the new state token and keeps the key for the next try', async () => {
    let posts = 0;
    const api = stubApi({
      'GET /api/purchaser/matching': listRoute([row()]),
      'GET /api/purchaser/matching/pol-oil': () => json(detail()),
      'POST /api/purchaser/matching/pol-oil/review': () => {
        posts += 1;
        return posts === 1 ? apiError(409, 'MATCH_CHANGED', 'changed', { row: row({ state: 'state-2', received_quantity: '8', difference_quantity: '-2' }) }) : json(detail({ status: 'REVIEWED', state: 'state-3' }), 201);
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserMatchingPage />, { user: REVIEWER });
    await user.click(within(await screen.findByTestId('match-row-pol-oil')).getByRole('button', { name: 'PO-000045' }));
    await screen.findByTestId('match-detail');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept the difference' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept' }));
    expect(await within(dialog).findByText(/The figures of this line changed meanwhile/)).toBeInTheDocument();
    expect(screen.getByTestId('match-row-pol-oil')).toHaveTextContent('−2');
    await user.click(within(dialog).getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Difference accepted')).toBeInTheDocument();
    const bodies = api.calls('POST', '/api/purchaser/matching/pol-oil/review').map(call => (call.body as { state: string }).state);
    expect(bodies).toEqual(['state-1', 'state-2']);
  });
});
