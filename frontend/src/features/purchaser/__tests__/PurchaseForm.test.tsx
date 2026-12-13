import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { errorResponse, fakeUser, jsonResponse, renderWithAuth } from '../../../test/auth';
import { formStoreKey } from '../form-store';
import { forgetAll } from '../memory';
import { resetUploadQueueForTests } from '../photo-pipeline';
import { EditPurchasePage, NewPurchasePage } from '../PurchaseFormPage';
import { GHEE_LINE, NOW, order, PO_ID, purchase, RICE_LINE, stubObjectUrls, stubServer, type SeenRequest } from './fixtures';

const PURCHASER = fakeUser('PURCHASER');
const ORDER_PATH = `/api/purchaser/orders/${PO_ID}`;

function renderNew() {
  return renderWithAuth(
    <Routes>
      <Route path="/buy/orders/:poId/new" element={<NewPurchasePage now={NOW} />} />
      <Route path="/buy/orders/:poId" element={<p>Order page</p>} />
    </Routes>,
    { user: PURCHASER, route: `/buy/orders/${PO_ID}/new` },
  );
}

function created(request: SeenRequest, status = 201) {
  const body = request.body as { submit: boolean };
  return jsonResponse(purchase({ status: body.submit ? 'SUBMITTED' : 'DRAFT' }), status);
}

async function typeShop(name = 'Chacha Kiryana') {
  await userEvent.click(await screen.findByRole('button', { name: 'Not in the list? Type the name' }));
  await userEvent.type(screen.getByLabelText('Shop name (as on the bill)'), name);
}

async function fillRice(quantity = '2', rate = '4600') {
  const rice = screen.getByRole('group', { name: 'Line 1: Basmati Rice' });
  await userEvent.type(within(rice).getByLabelText('Quantity (Bag)'), quantity);
  await userEvent.type(within(rice).getByLabelText('Rate per pack'), rate);
}

const save = () => userEvent.click(screen.getByRole('button', { name: 'Save purchase' }));

/** Canvas re-encode stubs: a 3000 × 4000 photo becomes a JPEG blob. */
function stubCanvas() {
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 3000, height: 4000, close: () => undefined })));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (callback: BlobCallback) {
    callback(new Blob([new Uint8Array(300_000)], { type: 'image/jpeg' }));
  });
}

beforeEach(() => {
  sessionStorage.clear();
  stubObjectUrls();
  resetUploadQueueForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetAll();
  sessionStorage.clear();
});

describe('Record purchase (contract 13.4)', () => {
  it('blocks Save without a photo or the tick, needs the reason with the tick, then sends the 8.2 body with an Idempotency-Key', async () => {
    const server = stubServer({ [`GET ${ORDER_PATH}`]: order(), 'POST /api/purchaser/purchases': created });
    renderNew();
    await typeShop();
    await fillRice();
    await save();
    expect(screen.getByText('Add a bill photo, or tick "Bill nahi mila" and give the reason.')).toBeInTheDocument();
    expect(server.requests('POST', '/api/purchaser/purchases')).toHaveLength(0);

    await userEvent.click(screen.getByRole('checkbox', { name: 'Bill nahi mila' }));
    await save();
    expect(screen.getByText('Give the reason for "Bill nahi mila".')).toBeInTheDocument();
    expect(server.requests('POST', '/api/purchaser/purchases')).toHaveLength(0);

    await userEvent.type(screen.getByLabelText(/^Reason/), 'Shop had no bill book');
    await save();
    await screen.findByText('Order page');
    const [post] = server.requests('POST', '/api/purchaser/purchases');
    expect(post!.headers.get('Idempotency-Key')).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(post!.body).toEqual({
      purchase_order_id: PO_ID,
      submit: true,
      shop: { name: 'Chacha Kiryana' },
      bill_no: null,
      purchased_on: '2026-12-13',
      payment: 'CASH',
      no_bill: true,
      no_bill_reason: 'Shop had no bill book',
      note: null,
      lines: [{ purchase_order_line_id: 'pol-rice', quantity: '2', rate: '4600' }],
      photo_ids: [],
    });
    // Cleared on success.
    expect(sessionStorage.getItem(formStoreKey(PO_ID))).toBeNull();
  });

  it('refuses control and bidi characters in free text, naming the field', async () => {
    const server = stubServer({ [`GET ${ORDER_PATH}`]: order() });
    renderNew();
    await typeShop('Chacha\u202eKiryana');
    await fillRice();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bill nahi mila' }));
    await userEvent.type(screen.getByLabelText(/^Reason/), 'No bill');
    await save();
    expect(screen.getByText('Shop name has a hidden or special character; please retype it.')).toBeInTheDocument();
    expect(server.requests('POST', '/api/purchaser/purchases')).toHaveLength(0);
  });

  it('confirms an over-buy before saving', async () => {
    const server = stubServer({ [`GET ${ORDER_PATH}`]: order(), 'POST /api/purchaser/purchases': created });
    renderNew();
    await typeShop();
    await fillRice('7', '4600'); // bought 4 + 7 = 11 of 10 ordered
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bill nahi mila' }));
    await userEvent.type(screen.getByLabelText(/^Reason/), 'No bill');
    await save();
    const dialog = await screen.findByRole('dialog', { name: 'More than ordered' });
    expect(dialog).toHaveTextContent('More than ordered: Basmati Rice 11 of 10. Save anyway?');
    expect(server.requests('POST', '/api/purchaser/purchases')).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save anyway' }));
    await screen.findByText('Order page');
    expect(server.requests('POST', '/api/purchaser/purchases')).toHaveLength(1);
  });

  it('keeps one Idempotency-Key per form across a retry after a lost connection', async () => {
    let calls = 0;
    const server = stubServer({
      [`GET ${ORDER_PATH}`]: order(),
      'POST /api/purchaser/purchases': (request: SeenRequest) => {
        calls += 1;
        if (calls === 1) throw new TypeError('Failed to fetch');
        return created(request);
      },
    });
    renderNew();
    await typeShop();
    await fillRice();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bill nahi mila' }));
    await userEvent.type(screen.getByLabelText(/^Reason/), 'No bill');
    await save();
    expect(await screen.findByText(/Cannot reach the server\. Your entries are kept on this phone/)).toBeInTheDocument();
    await save();
    await screen.findByText('Order page');
    const posts = server.requests('POST', '/api/purchaser/purchases');
    expect(posts).toHaveLength(2);
    expect(posts[0]!.headers.get('Idempotency-Key')).toBe(posts[1]!.headers.get('Idempotency-Key'));
    expect(posts[0]!.body).toEqual(posts[1]!.body);
  });

  it('survives a re-login: the form comes back from sessionStorage with the same key', async () => {
    const server = stubServer({ [`GET ${ORDER_PATH}`]: order(), 'POST /api/purchaser/purchases': created });
    const first = renderNew();
    await typeShop('Bazaar shop');
    await fillRice('3', '4550');
    await userEvent.click(screen.getByRole('radio', { name: 'Credit' }));
    const stored = JSON.parse(sessionStorage.getItem(formStoreKey(PO_ID))!) as { formKey: string };
    first.unmount(); // idle logout: the screen goes away
    forgetAll();

    renderNew(); // signed in again
    expect(await screen.findByText('Your unsaved entries were brought back.')).toBeInTheDocument();
    expect(screen.getByLabelText('Shop name (as on the bill)')).toHaveValue('Bazaar shop');
    const rice = screen.getByRole('group', { name: 'Line 1: Basmati Rice' });
    expect(within(rice).getByLabelText('Quantity (Bag)')).toHaveValue('3');
    expect(screen.getByRole('radio', { name: 'Credit' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Order page');
    const [post] = server.requests('POST', '/api/purchaser/purchases');
    expect(post!.headers.get('Idempotency-Key')).toBe(stored.formKey);
    expect(post!.body).toMatchObject({ submit: false, payment: 'CREDIT', shop: { name: 'Bazaar shop' } });
  });

  it('another user in the same tab never sees the stored form', async () => {
    stubServer({ [`GET ${ORDER_PATH}`]: order() });
    sessionStorage.setItem(formStoreKey(PO_ID), JSON.stringify({ v: 1, userId: 'someone-else', formKey: 'k', shopName: 'X', shopMode: 'typed', lines: {}, photos: [] }));
    renderNew();
    await screen.findByRole('group', { name: 'Line 1: Basmati Rice' });
    expect(screen.queryByText('Your unsaved entries were brought back.')).not.toBeInTheDocument();
  });

  it('maps 409 PO_CHANGED: reads the order again and keeps the entries by pack', async () => {
    const changed = order({ revision: 2, lines: [{ ...RICE_LINE, purchase_order_line_id: 'pol-rice-r2' }, GHEE_LINE] });
    let posts = 0;
    const server = stubServer({
      [`GET ${ORDER_PATH}`]: () => jsonResponse(server.requests('GET', ORDER_PATH).length > 1 ? changed : order()),
      'POST /api/purchaser/purchases': (request: SeenRequest) => {
        posts += 1;
        return posts === 1 ? errorResponse(409, 'PO_CHANGED', { lines: changed.lines }) : created(request);
      },
    });
    renderNew();
    await typeShop();
    await fillRice();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bill nahi mila' }));
    await userEvent.type(screen.getByLabelText(/^Reason/), 'No bill');
    await save();
    expect(await screen.findByText('The order was changed. Please check it again.')).toBeInTheDocument();
    const rice = screen.getByRole('group', { name: 'Line 1: Basmati Rice' });
    expect(within(rice).getByLabelText('Quantity (Bag)')).toHaveValue('2');
    await save();
    await screen.findByText('Order page');
    const second = server.requests('POST', '/api/purchaser/purchases')[1]!;
    expect((second.body as { lines: unknown[] }).lines).toEqual([{ purchase_order_line_id: 'pol-rice-r2', quantity: '2', rate: '4600' }]);
  });

  it('offers only today − 2 … today and never before the PO date; a back-dated choice says both dates are kept', async () => {
    stubServer({ [`GET ${ORDER_PATH}`]: order({ order_date: '2026-12-12' }) });
    renderNew();
    const dates = await screen.findByRole('radiogroup', { name: 'Purchase date' });
    expect(within(dates).getAllByRole('radio').map(radio => radio.getAttribute('data-date'))).toEqual(['2026-12-13', '2026-12-12']);
    expect(within(dates).getByRole('radio', { name: 'Today, 13 Dec' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByTestId('back-dated-note')).not.toBeInTheDocument();
    await userEvent.click(within(dates).getByRole('radio', { name: 'Yesterday, 12 Dec' }));
    expect(screen.getByTestId('back-dated-note')).toHaveTextContent('Back-dated: the record keeps both dates');
  });

  it('a PO dated in the future: no date to pick and Save purchase is off', async () => {
    stubServer({ [`GET ${ORDER_PATH}`]: order({ order_date: '2026-12-15' }) });
    renderNew();
    expect(await screen.findByText('This PO starts on 15 Dec 2026; record purchases from that day.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save purchase' })).toBeDisabled();
  });

  it('uploads a chosen photo at once (canvas re-encode) and sends its id; Save waits for the upload', async () => {
    stubCanvas();
    let release: (() => void) | null = null;
    const server = stubServer({
      [`GET ${ORDER_PATH}`]: order(),
      'POST /api/purchaser/photos': () =>
        new Promise<Response>(resolve => {
          release = () => resolve(jsonResponse({ photo: { id: 'photo-9', media_type: 'image/jpeg', size_bytes: 300000, width: 1200, height: 1600, created_at: NOW.toISOString() } }, 201));
        }),
      'POST /api/purchaser/purchases': created,
    });
    renderNew();
    await typeShop();
    await fillRice();
    fireEvent.change(screen.getByTestId('gallery-input'), { target: { files: [new File([new Uint8Array(10)], 'bill.heic', { type: 'image/heic' })] } });
    await waitFor(() => expect(server.requests('POST', '/api/purchaser/photos')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Save purchase' })).toBeDisabled();
    const upload = server.requests('POST', '/api/purchaser/photos')[0]!;
    expect(upload.headers.get('Content-Type')).toBe('image/jpeg');
    expect(upload.headers.get('Idempotency-Key')).toMatch(IDEMPOTENCY_KEY_PATTERN);
    release!();
    await waitFor(() => expect(screen.getByTestId('photo-slot-0')).toHaveAttribute('data-status', 'done'));
    await save();
    await screen.findByText('Order page');
    expect((server.requests('POST', '/api/purchaser/purchases')[0]!.body as { photo_ids: string[]; no_bill: boolean })).toMatchObject({ photo_ids: ['photo-9'], no_bill: false });
  });
});

describe('Photos that do not fit (21, QA MINOR-1)', () => {
  it('picking more photos than there is room for adds 4 and says how many were not added', async () => {
    stubCanvas();
    let n = 0;
    stubServer({
      [`GET ${ORDER_PATH}`]: order(),
      'POST /api/purchaser/photos': () => {
        n += 1;
        return jsonResponse({ photo: { id: `photo-${n}`, media_type: 'image/jpeg', size_bytes: 300000, width: 1200, height: 1600, created_at: NOW.toISOString() } }, 201);
      },
    });
    renderNew();
    await screen.findByRole('button', { name: 'Not in the list? Type the name' });
    const pick = (count: number) => fireEvent.change(screen.getByTestId('gallery-input'), {
      target: { files: Array.from({ length: count }, (_, i) => new File([new Uint8Array(10)], `bill-${i}.jpg`, { type: 'image/jpeg' })) },
    });
    pick(3);
    await waitFor(() => expect(screen.getByTestId('photo-slot-2')).toHaveAttribute('data-status', 'done'));
    expect(screen.queryByText(/photos fit/)).not.toBeInTheDocument();
    pick(3);
    expect(await screen.findByText('Only 4 photos fit — 2 not added')).toHaveAttribute('role', 'status');
    await waitFor(() => expect(screen.getByTestId('photo-slot-3')).toHaveAttribute('data-status', 'done'));
    expect(screen.queryByTestId('photo-slot-4')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Gallery' })).toBeDisabled();
  });
});

describe('Edit a draft (13.4, O-3)', () => {
  it('a draft whose date fell out of the window says so and offers Discard (cancel with no reason)', async () => {
    const draft = purchase({ id: 'pur-d', status: 'DRAFT', purchased_on: '2026-12-09', submitted_at: null, photos: [], revision: 3 });
    const server = stubServer({
      'GET /api/purchaser/purchases/pur-d': draft,
      [`GET ${ORDER_PATH}`]: order({ order_date: '2026-12-01' }),
      'POST /api/purchaser/purchases/pur-d/cancel': () => jsonResponse({ ...draft, status: 'CANCELLED' }),
    });
    renderWithAuth(
      <Routes>
        <Route path="/buy/purchases/:id/edit" element={<EditPurchasePage now={NOW} />} />
        <Route path="/buy/orders/:poId" element={<p>Order page</p>} />
      </Routes>,
      { user: PURCHASER, route: '/buy/purchases/pur-d/edit' },
    );
    expect(await screen.findByText('This draft is older than 2 days. Discard it and record the purchase again.')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Discard draft' })[0]!);
    await screen.findByText('Order page');
    expect(server.requests('POST', '/api/purchaser/purchases/pur-d/cancel')[0]!.body).toEqual({ reason: null });
  });

  it('Save purchase on a draft saves it with its revision, then submits the new revision', async () => {
    const draft = purchase({ id: 'pur-d', status: 'DRAFT', submitted_at: null, revision: 3, no_bill: true, no_bill_reason: 'No bill book', photos: [] });
    const server = stubServer({
      'GET /api/purchaser/purchases/pur-d': draft,
      [`GET ${ORDER_PATH}`]: order(),
      'PUT /api/purchaser/purchases/pur-d': () => jsonResponse({ ...draft, revision: 4 }),
      'POST /api/purchaser/purchases/pur-d/submit': () => jsonResponse({ ...draft, revision: 4, status: 'SUBMITTED' }),
    });
    renderWithAuth(
      <Routes>
        <Route path="/buy/purchases/:id/edit" element={<EditPurchasePage now={NOW} />} />
        <Route path="/buy/orders/:poId" element={<p>Order page</p>} />
      </Routes>,
      { user: PURCHASER, route: '/buy/purchases/pur-d/edit' },
    );
    await screen.findByRole('group', { name: 'Line 1: Basmati Rice' });
    expect(screen.getByText('Chacha Kiryana')).toBeInTheDocument();
    await save();
    await screen.findByText('Order page');
    expect(server.requests('PUT', '/api/purchaser/purchases/pur-d')[0]!.body).toMatchObject({ revision: 3, shop: { supplier_id: 'sup-chacha' }, no_bill: true });
    expect(server.requests('POST', '/api/purchaser/purchases/pur-d/submit')[0]!.body).toEqual({ revision: 4 });
  });
});
