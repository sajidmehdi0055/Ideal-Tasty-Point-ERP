import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../../App';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { firstAllowedPath } from '../../../app/shell/HomeRedirect';
import { clearSession } from '../../../lib/api-client';
import { dispatchLiveData } from '../../../lib/live';
import { fakeLoginResult, fakeUser, jsonResponse, renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { forgetAll } from '../memory';
import { MyOrdersPage } from '../MyOrdersPage';
import { OrderPage } from '../OrderPage';
import { stubServer, order, PO_ID, PO_2_ID, ROW_1, ROW_2, RICE_LINE, GHEE_LINE } from './fixtures';
import { Route, Routes } from 'react-router-dom';

const LAZY = { timeout: 10_000 };
const PURCHASER = fakeUser('PURCHASER');

function renderAs(ui: React.ReactNode, route: string, user = PURCHASER) {
  return renderWithAuth(ui, { user, route });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  forgetAll();
  window.history.pushState({}, '', '/');
  clearSession();
});

describe('PUR-1 shell and routes (contract 13.1)', () => {
  it('a PURCHASER gets the phone shell: bottom tabs Orders | Purchases, no sidebar; / goes to /buy', { timeout: 30_000 }, async () => {
    stubServer({
      'POST /api/auth/refresh': () => jsonResponse(fakeLoginResult(PURCHASER)),
      'GET /api/purchaser/orders': [ROW_1],
    });
    window.history.pushState({}, '', '/');
    render(<App />);
    expect(await screen.findByTestId('purchaser-shell', undefined, LAZY)).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Purchaser sections' });
    expect(within(tabs).getAllByRole('link').map(link => link.textContent)).toEqual(['Orders', 'Purchases']);
    // No ERP sidebar for him.
    expect(screen.queryByRole('navigation', { name: /main/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Item Master')).not.toBeInTheDocument();
    expect(await screen.findByText('PO-000045', undefined, LAZY)).toBeInTheDocument();
    expect(window.location.pathname).toBe('/buy');
    expect(within(tabs).getByRole('link', { name: 'Orders' })).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByRole('link', { name: 'Purchases' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: /User menu: Aslam Purchaser, Purchaser/ })).toBeInTheDocument();
  });

  it('a PURCHASER who opens an ERP address lands on /buy; an Owner keeps the normal shell', { timeout: 30_000 }, async () => {
    stubServer({
      'POST /api/auth/refresh': () => jsonResponse(fakeLoginResult(PURCHASER)),
      'GET /api/purchaser/orders': [],
    });
    window.history.pushState({}, '', '/items');
    const first = render(<App />);
    expect(await screen.findByText('No orders yet. Ask the Manager to send you a purchase order.', undefined, LAZY)).toBeInTheDocument();
    expect(window.location.pathname).toBe('/buy');
    first.unmount();
    clearSession();

    expect(firstAllowedPath(defaultPermissions('PURCHASER'), 'PURCHASER')).toBe('/buy');
    expect(firstAllowedPath(defaultPermissions('OWNER'), 'OWNER')).toBe('/items');
  });

  it('nav: "Purchaser purchases" under Purchasing with purchaser.purchase.view_all only', () => {
    const purchasing = (permissions: string[]) => navSectionsFor(permissions, 'MANAGER').find(section => section.label === 'Purchasing')?.items.map(item => item.label) ?? [];
    expect(purchasing(defaultPermissions('MANAGER'))).toContain('Purchaser purchases');
    expect(purchasing(['po.view', 'supplier.view'])).not.toContain('Purchaser purchases');
  });
});

describe('My orders (13.2)', () => {
  it('shows each order card and applies PURCHASER_PO events (update, insert, remove on assigned: false)', async () => {
    stubServer({ 'GET /api/purchaser/orders': [ROW_1] });
    renderAs(<MyOrdersPage />, '/buy');
    const card = (await screen.findByText('PO-000045')).closest('a')!;
    expect(card).toHaveAttribute('href', `/buy/orders/${PO_ID}`);
    expect(card).toHaveTextContent('Hafeez Traders');
    expect(card).toHaveTextContent('Ordered 10 Dec 2026');
    expect(card).toHaveTextContent('4 of 6 lines to buy');
    expect(card).toHaveTextContent('Draft');

    // A receipt changed the open lines: newer version applied, the draft count kept.
    act(() =>
      dispatchLiveData({
        type: 'PURCHASER_PO',
        id: `${PO_ID}:user-purchaser`,
        version: '4',
        op: 'UPSERT',
        fields: { ...ROW_1, my_draft_count: undefined, assigned: true, open_line_count: 2, live_version: '4' },
      }),
    );
    expect(screen.getByText('PO-000045').closest('a')).toHaveTextContent('2 of 6 lines to buy');
    expect(screen.getByText('PO-000045').closest('a')).toHaveTextContent('Draft');
    // An older event is dropped.
    act(() =>
      dispatchLiveData({ type: 'PURCHASER_PO', id: 'x', version: '3', op: 'UPSERT', fields: { ...ROW_1, assigned: true, open_line_count: 5, live_version: '3' } }),
    );
    expect(screen.getByText('PO-000045').closest('a')).toHaveTextContent('2 of 6 lines to buy');
    // A newly assigned PO appears.
    act(() =>
      dispatchLiveData({ type: 'PURCHASER_PO', id: 'y', version: '1', op: 'UPSERT', fields: { ...ROW_2, assigned: true } }),
    );
    expect(await screen.findByText('PO-000046')).toBeInTheDocument();
    // Unassigned: the row says only the PO id and leaves the list at once.
    act(() =>
      dispatchLiveData({ type: 'PURCHASER_PO', id: 'z', version: '5', op: 'UPSERT', fields: { purchase_order_id: PO_ID, assigned: false, live_version: '5' } }),
    );
    expect(screen.queryByText('PO-000045')).not.toBeInTheDocument();
    expect(screen.getByText('PO-000046')).toBeInTheDocument();
  });

  it('empty list text; when the server cannot be reached the last list stays with the WiFi banner', async () => {
    const server = stubServer({ 'GET /api/purchaser/orders': [ROW_1] });
    const first = renderAs(<MyOrdersPage />, '/buy');
    expect(await screen.findByText('PO-000045')).toBeInTheDocument();
    first.unmount();

    server.fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });
    renderAs(<MyOrdersPage />, '/buy');
    expect(await screen.findByText(/Cannot reach the server\. Open it again on the restaurant WiFi\. List from \d\d:\d\d\./)).toBeInTheDocument();
    expect(screen.getByText('PO-000045')).toBeInTheDocument();
  });

  it('offline with no list kept: the message is shown once, in the card with Try again (21, QA MINOR-2)', async () => {
    const server = stubServer({ 'GET /api/purchaser/orders': [ROW_1] });
    server.fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });
    renderAs(<MyOrdersPage />, '/buy');
    const messages = await screen.findAllByText('Cannot reach the server. Open it again on the restaurant WiFi.');
    expect(messages).toHaveLength(1);
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('says how to get an order when there is none', async () => {
    stubServer({ 'GET /api/purchaser/orders': [] });
    renderAs(<MyOrdersPage />, '/buy');
    expect(await screen.findByText('No orders yet. Ask the Manager to send you a purchase order.')).toBeInTheDocument();
  });
});

describe('The order (13.3)', () => {
  const route = (ui: React.ReactNode) => (
    <Routes>
      <Route path="/buy/orders/:poId" element={ui} />
    </Routes>
  );

  it('shows to buy, ordered / bought / received, the Urdu name in <bdi lang="ur" dir="rtl">, prices and stock when the answer has them', async () => {
    stubServer({ [`GET /api/purchaser/orders/${PO_ID}`]: order() });
    renderAs(route(<OrderPage />), `/buy/orders/${PO_ID}`);
    const rice = await screen.findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    expect(within(rice).getByTestId('to-buy-pol-rice')).toHaveTextContent('6');
    expect(rice).toHaveTextContent('Guard · Bag × 20 kg');
    expect(rice).toHaveTextContent('Ordered10');
    expect(rice).toHaveTextContent('Bought4');
    const urdu = rice.querySelector('bdi')!;
    expect(urdu).toHaveAttribute('lang', 'ur');
    expect(urdu).toHaveAttribute('dir', 'rtl');
    expect(urdu).toHaveTextContent('باسمتی چاول');
    expect(within(rice).getByTestId('prices-pol-rice')).toHaveTextContent('PO rate 4,500 · last 4,600 (12 Dec, Hafeez), 4,450 (02 Dec, Bazaar)');
    expect(within(rice).getByTestId('stock-pol-rice')).toHaveTextContent('Store: 80 kg · as of 15:00');
    // Ghee has no Urdu name: no <bdi> at all.
    const ghee = screen.getByRole('listitem', { name: 'Line 2: Ghee' });
    expect(ghee.querySelector('bdi')).toBeNull();
    expect(screen.getByRole('link', { name: 'Record purchase' })).toHaveAttribute('href', `/buy/orders/${PO_ID}/new`);
  });

  it('without purchaser.price.view / stock.view the keys are absent and nothing stands in for them', async () => {
    const plain = (entry: typeof RICE_LINE) => {
      const copy = { ...entry };
      delete copy.prices;
      delete copy.stock;
      return copy;
    };
    stubServer({ [`GET /api/purchaser/orders/${PO_ID}`]: order({ lines: [plain(RICE_LINE), plain(GHEE_LINE)] }) });
    renderAs(route(<OrderPage />), `/buy/orders/${PO_ID}`);
    const rice = await screen.findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    expect(within(rice).queryByTestId('prices-pol-rice')).not.toBeInTheDocument();
    expect(within(rice).queryByTestId('stock-pol-rice')).not.toBeInTheDocument();
    expect(screen.queryByText(/PO rate|Store:|hidden|not allowed/i)).not.toBeInTheDocument();
  });

  it('a PURCHASER_PO event for this PO reads it again; assigned: false says it left the list', async () => {
    const server = stubServer({ [`GET /api/purchaser/orders/${PO_ID}`]: order() });
    renderAs(route(<OrderPage />), `/buy/orders/${PO_ID}`);
    await screen.findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    act(() => dispatchLiveData({ type: 'PURCHASER_PO', id: 'a', version: '4', op: 'UPSERT', fields: { ...ROW_1, assigned: true, live_version: '4' } }));
    await waitFor(() => expect(server.requests('GET', `/api/purchaser/orders/${PO_ID}`)).toHaveLength(2));
    // Another PO's event does nothing.
    act(() => dispatchLiveData({ type: 'PURCHASER_PO', id: 'b', version: '9', op: 'UPSERT', fields: { ...ROW_2, assigned: true } }));
    act(() => dispatchLiveData({ type: 'PURCHASER_PO', id: 'c', version: '5', op: 'UPSERT', fields: { purchase_order_id: PO_ID, assigned: false, live_version: '5' } }));
    expect(await screen.findByText(/This order is not on your list any more/)).toBeInTheDocument();
    expect(server.requests('GET', `/api/purchaser/orders/${PO_2_ID}`)).toHaveLength(0);
  });
});
