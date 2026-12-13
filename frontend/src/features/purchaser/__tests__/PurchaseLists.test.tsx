import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { dispatchLiveData } from '../../../lib/live';
import { fakeUser, jsonResponse, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { MyPurchaseDetailPage, MyPurchasesPage } from '../MyPurchasesPage';
import { PurchaserPurchasesPage } from '../PurchaserPurchasesPage';
import { setPhotoRetrySleepForTests } from '../photo-url';
import { PhotoStrip, PhotoViewer } from '../ui';
import { NOW, order, PO_ID, purchase, purchaseRow, stubObjectUrls, stubServer } from './fixtures';

const PURCHASER = fakeUser('PURCHASER');

beforeEach(() => {
  stubObjectUrls();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('My purchases (13.5)', () => {
  const BACK_DATED = purchaseRow({ id: 'pur-2', purchase_number: 'PUR-000124', purchased_on: '2026-12-12', back_dated: true, submitted_at: '2026-12-13T09:00:00Z' });
  const DRAFT = purchaseRow({ id: 'pur-3', purchase_number: 'PUR-000125', status: 'DRAFT', submitted_at: null });

  it('lists with status chips and the Back-dated chip with the submit date; a live row turns Submitted into Received', async () => {
    const server = stubServer({ 'GET /api/purchaser/purchases': [purchaseRow(), BACK_DATED, DRAFT] });
    renderWithAuth(<MyPurchasesPage />, { user: PURCHASER, route: '/buy/purchases' });
    const first = (await screen.findByText('PUR-000123')).closest('a')!;
    expect(first).toHaveTextContent('Waiting for store');
    expect(first).toHaveTextContent('Rs 18,400');
    expect(first).not.toHaveTextContent('Back-dated');
    const backDated = screen.getByText('PUR-000124').closest('a')!;
    expect(backDated).toHaveTextContent('bought 12 Dec 2026');
    expect(backDated).toHaveTextContent('Back-dated · entered 13 Dec 2026, 14:00');
    expect(screen.getByText('PUR-000125').closest('a')).toHaveTextContent('Draft');
    expect(server.requests('GET', '/api/purchaser/purchases')[0]!.path).toBe('/api/purchaser/purchases?scope=mine&limit=50');

    act(() => {
      const live: Partial<ReturnType<typeof purchaseRow>> = purchaseRow({ status: 'RECEIVED', received_at: '2026-12-13T11:00:00Z', live_version: '3' });
      delete live.total;
      delete live.payment;
      delete live.updated_at;
      dispatchLiveData({ type: 'PURCHASER_PURCHASE', id: 'pur-1', version: '3', op: 'UPSERT', fields: live });
    });
    await waitFor(() => expect(screen.getByText('PUR-000123').closest('a')).toHaveTextContent('Received'));
    // The amount stays (the live row carries none).
    expect(screen.getByText('PUR-000123').closest('a')).toHaveTextContent('Rs 18,400');
  });

  it('detail: lines with the Urdu name, photos, shop and Cancel with a reason', async () => {
    const server = stubServer({
      'GET /api/purchaser/purchases/pur-1': purchase(),
      'GET /api/purchaser/photos/photo-1': () => new Response(new Blob([new Uint8Array(4)], { type: 'image/jpeg' })),
      'POST /api/purchaser/purchases/pur-1/cancel': () => jsonResponse(purchase({ status: 'CANCELLED', cancelled_at: NOW.toISOString(), cancelled_by_name: 'Aslam Purchaser', cancel_reason: 'Wrong rate' })),
    });
    renderWithAuth(
      <Routes>
        <Route path="/buy/purchases/:id" element={<MyPurchaseDetailPage />} />
      </Routes>,
      { user: PURCHASER, route: '/buy/purchases/pur-1' },
    );
    const detail = await screen.findByTestId('purchase-detail');
    expect(within(detail).getByText('باسمتی چاول').tagName).toBe('BDI');
    expect(detail).toHaveTextContent('4 Bag @ 4,600');
    expect(await within(detail).findByRole('button', { name: 'Bill photo 1' })).toBeInTheDocument();
    expect(server.requests('GET', '/api/purchaser/photos/photo-1')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel purchase' }));
    const dialog = screen.getByRole('dialog', { name: 'Cancel this purchase?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel purchase' }));
    expect(within(dialog).getByText('Enter the reason.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Wrong rate');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel purchase' }));
    await waitFor(() => expect(screen.getByTestId('purchase-detail')).toHaveTextContent('Cancelled'));
    expect(server.requests('POST', '/api/purchaser/purchases/pur-1/cancel')[0]!.body).toEqual({ reason: 'Wrong rate' });
  });
});

describe('A draft whose PO left his list (21, QA note)', () => {
  const draft = purchase({ id: 'pur-d', status: 'DRAFT', submitted_at: null, photos: [] });
  const renderDetail = () => renderWithAuth(
    <Routes>
      <Route path="/buy/purchases/:id" element={<MyPurchaseDetailPage />} />
    </Routes>,
    { user: PURCHASER, route: '/buy/purchases/pur-d' },
  );

  it('after reassignment (8.4 answers 404) Edit is hidden and "No longer on your list" shows; Discard stays', async () => {
    stubServer({
      'GET /api/purchaser/purchases/pur-d': draft,
      [`GET /api/purchaser/orders/${PO_ID}`]: () => jsonResponse({ error: 'PURCHASE_ORDER_NOT_FOUND', message: 'Purchase order not found' }, 404),
    });
    renderDetail();
    expect(await screen.findByText('No longer on your list')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
  });

  it('while the PO is still his, Edit stays', async () => {
    const server = stubServer({ 'GET /api/purchaser/purchases/pur-d': draft, [`GET /api/purchaser/orders/${PO_ID}`]: order() });
    renderDetail();
    expect(await screen.findByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/buy/purchases/pur-d/edit');
    await waitFor(() => expect(server.requests('GET', `/api/purchaser/orders/${PO_ID}`)).toHaveLength(1));
    expect(screen.queryByText('No longer on your list')).not.toBeInTheDocument();
  });
});

describe('Photo viewer keys (21, QA note)', () => {
  it('Left / Right arrow keys page the photo viewer, stopping at the first and the last photo', async () => {
    const image = () => new Response(new Blob([new Uint8Array(4)], { type: 'image/jpeg' }));
    stubServer({}, [[/^GET \/api\/purchaser\/photos\//, image]]);
    renderWithAuth(<PhotoStrip ids={['ph-1', 'ph-2', 'ph-3']} />, { user: PURCHASER, route: '/' });
    await userEvent.click(await screen.findByRole('button', { name: 'Bill photo 2' }));
    expect(screen.getByRole('dialog', { name: 'Photo 2 of 3' })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('dialog', { name: 'Photo 3 of 3' })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('dialog', { name: 'Photo 3 of 3' })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}');
    expect(screen.getByRole('dialog', { name: 'Photo 1 of 3' })).toBeInTheDocument();
  });
});

describe('Photos when the server is busy (21, re-check nit)', () => {
  const busy = () => jsonResponse({ error: 'PHOTO_RATE_LIMITED', message: 'busy', retry_after: 1 }, 429);
  const image = () => new Response(new Blob([new Uint8Array(4)], { type: 'image/jpeg' }));
  let waits: number[] = [];
  beforeEach(() => {
    waits = [];
    setPhotoRetrySleepForTests(async ms => { waits.push(ms); });
  });
  afterEach(() => setPhotoRetrySleepForTests(null));

  it('a thumbnail busy 3 times shows "Server busy." with Retry; Retry fetches again and shows the photo', async () => {
    let answers = [busy(), busy(), busy()];
    const server = stubServer({}, [[/^GET \/api\/purchaser\/photos\/busy-thumb$/, () => answers.shift() ?? image()]]);
    renderWithAuth(<PhotoStrip ids={['busy-thumb']} />, { user: PURCHASER, route: '/' });
    const retry = await screen.findByRole('button', { name: 'Retry Bill photo 1' });
    expect(retry).toHaveTextContent('Retry');
    expect(screen.getByText('Server busy.')).toBeInTheDocument();
    expect(server.requests('GET', '/api/purchaser/photos/busy-thumb')).toHaveLength(3);
    expect(waits).toEqual([1000, 1000]);
    expect(screen.queryByRole('button', { name: 'Bill photo 1' })).not.toBeInTheDocument();

    answers = [busy()];
    await userEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Bill photo 1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry Bill photo 1' })).not.toBeInTheDocument();
    expect(server.requests('GET', '/api/purchaser/photos/busy-thumb')).toHaveLength(5);
  });

  it('a thumbnail that failed for another reason also offers Retry', async () => {
    let fail = true;
    stubServer({}, [[/^GET \/api\/purchaser\/photos\/broken-thumb$/, () => (fail ? jsonResponse({ error: 'INTERNAL_ERROR', message: 'x' }, 500) : image())]]);
    renderWithAuth(<PhotoStrip ids={['broken-thumb']} />, { user: PURCHASER, route: '/' });
    const retry = await screen.findByRole('button', { name: 'Retry Bill photo 1' });
    expect(waits).toEqual([]);
    fail = false;
    await userEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Bill photo 1' })).toBeInTheDocument();
  });

  it('the viewer waits out a busy answer and shows the photo', async () => {
    const answers = [busy(), busy()];
    stubServer({}, [[/^GET \/api\/purchaser\/photos\/busy-view$/, () => answers.shift() ?? image()]]);
    renderWithAuth(<PhotoViewer ids={['busy-view']} start={0} onClose={() => undefined} />, { user: PURCHASER, route: '/' });
    expect(await screen.findByRole('img', { name: 'Photo 1 of 1' })).toBeInTheDocument();
    expect(waits).toEqual([1000, 1000]);
  });
});

describe('Manager: Purchaser purchases (13.6)', () => {
  const NO_BILL = purchaseRow({ id: 'pur-9', purchase_number: 'PUR-000130', no_bill: true, shop_typed: true, shop_name: 'Corner shop', back_dated: true, purchased_on: '2026-12-11' });

  function serve() {
    return stubServer(
      {
        'GET /api/purchaser/purchasers': [{ id: 'user-purchaser', display_name: 'Aslam Purchaser', open_po_count: 2 }],
      },
      [
        [
          /^GET \/api\/purchaser\/purchases\?/,
          request => {
            const query = new URL(request.path, 'http://x').searchParams;
            const rows = [purchaseRow(), NO_BILL].filter(row => (query.get('no_bill') !== 'true' || row.no_bill) && (!query.get('status') || row.status === query.get('status')));
            return new Response(JSON.stringify(rows), {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                ...(query.get('summary') === 'true' ? { 'X-Purchaser-Purchase-Summary': JSON.stringify({ submitted: 7, no_bill_30d: 3, typed_shop_30d: 2 }) } : {}),
              },
            });
          },
        ],
      ],
    );
  }

  it('tiles from summary=true set their filter; rows show both dates, the Back-dated chip, typed shop and the red No bill badge', async () => {
    stubMatchMedia({ wide: true, hover: true });
    const server = serve();
    renderWithAuth(<PurchaserPurchasesPage now={NOW} />, { role: 'MANAGER', route: '/purchaser-purchases' });
    const table = await screen.findByRole('table', { name: 'Purchaser purchases' });
    const tiles = screen.getByRole('group', { name: 'Purchaser purchase summary' });
    expect(within(tiles).getByRole('button', { name: /To receive\s*7/ })).toBeInTheDocument();
    expect(within(tiles).getByRole('button', { name: /No bill \(30 days\)\s*3/ })).toBeInTheDocument();
    expect(within(tiles).getByRole('button', { name: /Typed shop \(30 days\)\s*2/ })).toBeInTheDocument();
    expect(server.requests('GET', '/api/purchaser/purchases')[0]!.path).toBe('/api/purchaser/purchases?scope=all&limit=50&summary=true');

    const row = within(table).getByText('PUR-000130').closest('tr')!;
    expect(row).toHaveTextContent('11 Dec 2026');
    expect(row).toHaveTextContent('13 Dec 2026, 14:00');
    expect(within(row).getByText('Back-dated')).toBeInTheDocument();
    expect(within(row).getByText('Corner shop')).toHaveClass('italic');
    expect(within(row).getByText('not in list')).toBeInTheDocument();
    expect(within(row).getByText('No bill')).toHaveClass('bg-danger-50');
    expect(within(within(table).getByText('PUR-000123').closest('tr')!).queryByText('No bill')).not.toBeInTheDocument();

    await userEvent.click(within(tiles).getByRole('button', { name: /No bill \(30 days\)/ }));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Purchaser purchases' })).queryByText('PUR-000123')).not.toBeInTheDocument());
    const last = server.requests('GET', '/api/purchaser/purchases').at(-1)!;
    expect(new URL(last.path, 'http://x').searchParams.get('no_bill')).toBe('true');
    expect(new URL(last.path, 'http://x').searchParams.get('date_from')).toBe('2026-11-13');
    expect(screen.getByRole('checkbox', { name: 'No bill only' })).toBeChecked();
  });

  it('filters go to the server: status, purchaser, typed shop', async () => {
    stubMatchMedia({ wide: true, hover: true });
    const server = serve();
    renderWithAuth(<PurchaserPurchasesPage now={NOW} />, { role: 'MANAGER', route: '/purchaser-purchases' });
    await screen.findByRole('table', { name: 'Purchaser purchases' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'SUBMITTED');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Purchaser' })).toHaveTextContent('Aslam Purchaser'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Purchaser' }), 'user-purchaser');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Typed shop only' }));
    await waitFor(() => {
      const params = new URL(server.requests('GET', '/api/purchaser/purchases').at(-1)!.path, 'http://x').searchParams;
      expect(params.get('status')).toBe('SUBMITTED');
      expect(params.get('purchaser_id')).toBe('user-purchaser');
      expect(params.get('typed_shop')).toBe('true');
    });
  });

  it('without purchaser.purchase.view_all: no access, nothing requested', () => {
    const server = stubServer({});
    renderWithAuth(<PurchaserPurchasesPage now={NOW} />, { permissions: ['po.view'], role: 'STORE_KEEPER' });
    expect(screen.getByText("You don't have access to Purchaser purchases")).toBeInTheDocument();
    expect(server.seen).toHaveLength(0);
  });

  it('the drawer shows the "Bill nahi mila" reason and the matching; Link to receipt sends the chosen receipt', async () => {
    stubMatchMedia({ wide: true, hover: true });
    const detail = purchase({ id: 'pur-9', purchase_number: 'PUR-000130', no_bill: true, no_bill_reason: 'Shop had no bill book', photos: [] });
    const server = serve();
    server.fetchMock.mockImplementation((async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = (init.method ?? 'GET').toUpperCase();
      server.seen.push({ method, path: url, headers: new Headers(init.headers), body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
      if (url === '/api/purchaser/purchases/pur-9' && method === 'GET') return jsonResponse(detail);
      if (url.startsWith('/api/purchaser/purchase-orders/')) {
        return jsonResponse({ purchase_order_id: detail.purchase_order_id, po_number: 'PO-000045', po_status: 'ISSUED', assigned_purchaser_id: 'user-purchaser', assigned_purchaser_name: 'Aslam', lines: [{ purchase_order_line_id: 'pol-rice', pack_variant_id: 'pack-rice-bag', item_name: 'Basmati Rice', item_name_ur: null, brand_name: 'Guard', pack_uom_name: 'Bag', ordered_quantity: '10', bought_quantity: '4', bought_received_quantity: '0', received_quantity: '3', to_buy_quantity: '6', difference_quantity: '3', over_bought: false }], purchases: [], not_on_po: [] });
      }
      if (url.startsWith('/api/inventory/receipts')) {
        const direct = url.includes('origin=direct');
        return jsonResponse(direct ? [] : [{ id: 'rcpt-7', supplier_id: 's', supplier_name: 'Hafeez Traders', location_id: 'l', location_name: 'Main Store', receipt_date: '2026-12-13', supplier_bill_no: 'H-1', purchase_order_id: detail.purchase_order_id, po_number: 'PO-000045', line_count: 2, created_at: NOW.toISOString() }]);
      }
      if (url === '/api/purchaser/purchases/pur-9/link-receipt') return jsonResponse({ ...detail, status: 'RECEIVED', received_goods_receipt_id: 'rcpt-7', received_at: NOW.toISOString(), receive_source: 'MANAGER_LINK' });
      if (url.startsWith('/api/purchaser/purchases?')) return jsonResponse([purchaseRow(), NO_BILL]);
      return jsonResponse([]);
    }) as typeof fetch);
    renderWithAuth(<PurchaserPurchasesPage now={NOW} />, { role: 'MANAGER', route: '/purchaser-purchases' });
    await userEvent.click(await screen.findByRole('button', { name: 'PUR-000130' }));
    const drawer = await screen.findByRole('dialog', { name: 'PUR-000130' });
    expect(await within(drawer).findByTestId('no-bill-reason')).toHaveTextContent('Bill nahi mila — reason: Shop had no bill book');
    expect(await within(drawer).findByTestId('matching-pol-rice')).toHaveTextContent('+3');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Link to receipt' }));
    const link = await screen.findByRole('dialog', { name: 'Link PUR-000130 to a goods receipt' });
    await userEvent.click(await within(link).findByRole('radio', { name: /Hafeez Traders · PO-000045/ }));
    await userEvent.click(within(link).getByRole('button', { name: 'Link receipt' }));
    await waitFor(() => expect(server.seen.some(entry => entry.path === '/api/purchaser/purchases/pur-9/link-receipt')).toBe(true));
    expect(server.seen.find(entry => entry.path === '/api/purchaser/purchases/pur-9/link-receipt')!.body).toEqual({ goods_receipt_id: 'rcpt-7' });
    const receiptQueries = server.seen.filter(entry => entry.path.startsWith('/api/inventory/receipts')).map(entry => entry.path);
    expect(receiptQueries).toContain(`/api/inventory/receipts?purchase_order_id=${detail.purchase_order_id}&limit=50`);
    expect(receiptQueries).toContain('/api/inventory/receipts?origin=direct&date_from=2026-11-13&limit=50');
  });
});
