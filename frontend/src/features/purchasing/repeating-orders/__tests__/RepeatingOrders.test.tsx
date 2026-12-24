import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import type { PermissionCode } from '../../../../lib/auth-types';
import { fakeUser } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as purchasingApi from '../../api';
import * as priceApi from '../../price-list/api';
import { mockMasters, NOW, renderAt } from '../../__tests__/fixtures';
import * as api from '../api';
import { RepeatingOrdersPage } from '..';
import type { DLine, RepeatDraft, RepeatOrder, RLine } from '../types';

/* Mahir 4.4 Part C (docs/engineering/mahir-4.4c-repeating-order-contract.md 4–7; picture Repeat). */
vi.mock('../api');
vi.mock('../../api');
vi.mock('../../price-list/api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/uom/api');

const WHO = { name: 'Bilal Khan', role: 'MANAGER', at: '2026-12-09T03:10:00Z' };
const pack = (id: string, brand: string, uom: string, factor: string) => ({ id, brand: { id: brand, name: brand === 'brand-guard' ? 'Guard' : 'Dalda' }, uom_name: uom, conversion_factor: factor });
const RICE_LINE: RLine = { line_no: 1, item: { id: 'item-rice', code: 'ITM-000004', name: 'Basmati Rice' }, pack: pack('pv-rice-guard', 'brand-guard', 'BAG', '25.000000'), quantity: '40.000000', rate: '860.000000' };
const GHEE_LINE: RLine = { line_no: 2, item: { id: 'item-ghee', code: 'ITM-000002', name: 'Ghee' }, pack: pack('pv-ghee-dalda', 'brand-dalda', 'TIN', '16.000000'), quantity: '5.000000', rate: null };

function order(id: string, overrides: Partial<RepeatOrder> = {}): RepeatOrder {
  return {
    id,
    supplier: { id: 'sup-alrehman', name: 'Al-Rehman Traders', active: true },
    version_no: 2,
    stopped: false,
    stop_reason: null,
    days: [3, 7],
    lines: [RICE_LINE, GHEE_LINE],
    estimate: '34400.000000',
    today: { state: 'OPEN', block_reason: null, draft_id: 'd-1' },
    created: WHO,
    changed: WHO,
    ...overrides,
  };
}

const RUNNING = order('ro-1');
const BLOCKED = order('ro-2', {
  supplier: { id: 'sup-khi', name: 'Karachi Wholesale', active: false },
  days: [1, 2, 3, 4, 5, 6, 7],
  lines: [GHEE_LINE],
  // No line has a rate: the server sends no estimate.
  estimate: null,
  today: { state: 'BLOCKED', block_reason: 'SUPPLIER_INACTIVE', draft_id: null },
});

function draft(id: string, overrides: Partial<RepeatDraft> = {}): RepeatDraft {
  return {
    id,
    repeat_order_id: 'ro-1',
    supplier: RUNNING.supplier,
    business_date: '2026-12-09',
    made_at: '2026-12-09T03:10:00Z',
    state: 'OPEN',
    item_count: 2,
    estimate: '64800.000000',
    decision: null,
    ...overrides,
  };
}

const OPEN_DRAFT = draft('d-1');
const SECOND = draft('d-2', { repeat_order_id: 'ro-3', supplier: { id: 'sup-madina', name: 'Al-Madina Dairy', active: true }, estimate: null });
const DONE = draft('d-3', {
  repeat_order_id: 'ro-4',
  supplier: { id: 'sup-x', name: 'Bismillah Grocers', active: true },
  state: 'CONFIRMED',
  decision: { decision: 'CONFIRMED', reason: null, purchase_order: { id: 'po-9', po_number: 'PO-000009' }, by: WHO },
});

const D_LINES: DLine[] = [
  { ...RICE_LINE, rate: '860.000000', rate_source: 'AGREED', skip_reason: null },
  { ...GHEE_LINE, rate: '2950.000000', rate_source: 'TYPED', skip_reason: null },
  { line_no: 3, item: { id: 'item-chicken', code: 'ITM-000007', name: 'Chicken' }, pack: pack('pv-chicken-kg', 'brand-guard', 'KG', '1.000000'), quantity: '10.000000', rate: null, rate_source: 'NONE', skip_reason: 'PACK_INACTIVE' },
];

const MANAGE: PermissionCode[] = ['po.view', 'po.manage', 'supplier.view', 'item.view', 'pack_variant.view', 'brand.view', 'uom.view'];
const VIEW: PermissionCode[] = ['po.view', 'supplier.view', 'item.view'];

function open(permissions: PermissionCode[] = MANAGE) {
  return renderAt(<RepeatingOrdersPage now={NOW} />, { path: '/repeating-orders', pattern: '/repeating-orders', user: fakeUser('MANAGER', { permissions }) });
}

const refuse = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, `${code} text`, undefined, { error: code, ...details });

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  mockMasters();
  vi.mocked(api.listRepeatingOrders).mockResolvedValue({ today: '2026-12-09', drafts: [OPEN_DRAFT, SECOND, DONE], orders: [RUNNING, BLOCKED] });
  vi.mocked(api.getRepeatDraft).mockResolvedValue({ ...OPEN_DRAFT, lines: D_LINES });
  vi.mocked(api.skipRepeatDraft).mockResolvedValue({ ...OPEN_DRAFT, state: 'SKIPPED' });
  vi.mocked(api.createRepeatingOrder).mockResolvedValue(RUNNING);
  vi.mocked(api.changeRepeatingOrder).mockResolvedValue(RUNNING);
  vi.mocked(api.stopRepeatingOrder).mockResolvedValue({ ...RUNNING, stopped: true });
  vi.mocked(priceApi.getInForceRates).mockResolvedValue({ date: '2026-12-09', rates: [] });
  vi.mocked(purchasingApi.createPurchaseOrder).mockResolvedValue({ id: 'po-10', po_number: 'PO-000010', lines: [] } as never);
});

afterEach(() => {
  window.localStorage.clear();
  vi.resetAllMocks();
});

describe('Repeating orders page', () => {
  it('without po.view: no access and no request', () => {
    open(['supplier.view', 'item.view']);
    expect(screen.getByText("You don't have access to Repeating orders")).toBeInTheDocument();
    expect(api.listRepeatingOrders).not.toHaveBeenCalled();
  });

  it('shows the banner, today\'s drafts and the running orders of the picture', async () => {
    open();
    const drafts = await screen.findByRole('table', { name: 'Kache order' });
    expect(api.listRepeatingOrders).toHaveBeenCalledWith('RUNNING');
    expect(screen.getByRole('status')).toHaveTextContent('Aaj 2 kache order bane hain. Dekh kar confirm karein, tab PO banega.');
    for (const name of ['Supplier', 'Bana', 'Items', 'Andazan Rs']) expect(within(drafts).getByRole('columnheader', { name })).toBeInTheDocument();
    expect(screen.getByTestId('draft-d-1')).toHaveTextContent('Al-Rehman Traders09 Dec 2026, 08:10264,800');
    // Estimate null (no line with a rate): "–", no crash.
    expect(screen.getByTestId('draft-d-2')).toHaveTextContent('Al-Madina Dairy09 Dec 2026, 08:102–');
    expect(within(screen.getByTestId('draft-d-3')).getByRole('link', { name: 'PO-000009' })).toHaveAttribute('href', '/purchase-orders/po-9');
    expect(screen.getByTestId('draft-d-3')).toHaveTextContent('PO ban gaya');

    expect(screen.getByTestId('order-ro-1')).toHaveTextContent('Al-Rehman TradersBudh, Itwar234,400Aaj kacha order bana');
    expect(screen.getByTestId('order-ro-2')).toHaveTextContent('Band supplierHar din1–');
    expect(screen.getByTestId('order-ro-2')).toHaveTextContent('Supplier band hai');
    expect(screen.getByRole('button', { name: /Naya repeating order/ })).toBeInTheDocument();
    expect(screen.getByText('Confirm wahi karta hai jo aaj PO banata hai: Owner aur Manager. Confirm karte waqt miqdar badal sakte hain.')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Dikhayein' }), 'STOPPED');
    await waitFor(() => expect(api.listRepeatingOrders).toHaveBeenLastCalledWith('STOPPED'));
  });

  it('po.view only: sees everything, but no write button', async () => {
    open(VIEW);
    await screen.findByRole('table', { name: 'Kache order' });
    expect(screen.queryByRole('button', { name: /Naya repeating order|Dekhein aur confirm karein|Is dafa nahi|Badlein/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('draft-d-1')).toHaveTextContent('Faisla baqi');
    expect(screen.getByRole('button', { name: 'Record: Al-Rehman Traders' })).toBeInTheDocument();
  });

  it('shows the empty and error states', async () => {
    vi.mocked(api.listRepeatingOrders).mockResolvedValueOnce({ today: '2026-12-09', drafts: [], orders: [] });
    const first = open();
    expect(await screen.findByText('Abhi koi repeating order nahi. "Naya repeating order" se banayein.')).toBeInTheDocument();
    expect(screen.getByText('Aaj koi kacha order baqi nahi.')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Kache order' })).not.toBeInTheDocument();
    first.unmount();
    vi.mocked(api.listRepeatingOrders).mockRejectedValueOnce(refuse(500, 'INTERNAL_ERROR'));
    open();
    expect(await screen.findByText('Repeating orders nahi khul sake')).toBeInTheDocument();
  });
});

describe('Confirm and skip a draft (po.manage)', () => {
  it('"Dekhein aur confirm karein": the PO dialog prefilled, supplier fixed; edited quantity and repeat_draft_id are sent', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Dekhein aur confirm karein: Al-Rehman Traders' }));
    const dialog = await screen.findByRole('dialog', { name: 'New purchase order' });
    expect(api.getRepeatDraft).toHaveBeenCalledWith('d-1');
    expect(within(dialog).getByText('Repeating order ka kacha order: Al-Rehman Traders · 09 Dec 2026')).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Supplier/ })).toHaveValue('sup-alrehman'));
    expect(within(dialog).getByRole('combobox', { name: /Supplier/ })).toBeDisabled();
    expect(within(dialog).getByLabelText(/Order date/)).toHaveValue('2026-12-09');
    const quantity = within(dialog).getByLabelText('Quantity of Basmati Rice (BAG)');
    expect(quantity).toHaveValue('40');
    expect(within(dialog).getByLabelText('Rate of Basmati Rice (optional)')).toHaveValue('860');
    expect(within(dialog).getByText('Price list')).toBeInTheDocument();
    expect(within(dialog).getByText('Repeating order')).toBeInTheDocument();
    expect(within(dialog).getByRole('note', { name: 'Lines left out' })).toHaveTextContent('Chicken (Guard · KG): Pack band hai, is liye PO mein nahi dala.');
    expect(within(dialog).queryByLabelText(/Quantity of Chicken/)).not.toBeInTheDocument();

    await userEvent.clear(quantity);
    await userEvent.type(quantity, '35');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    await waitFor(() =>
      expect(purchasingApi.createPurchaseOrder).toHaveBeenCalledWith({
        supplier_id: 'sup-alrehman',
        order_date: '2026-12-09',
        lines: [
          { item_id: 'item-rice', brand_id: 'brand-guard', pack_variant_id: 'pv-rice-guard', ordered_quantity: '35', rate: '860' },
          { item_id: 'item-ghee', brand_id: 'brand-dalda', pack_variant_id: 'pv-ghee-dalda', ordered_quantity: '5', rate: '2950' },
        ],
        repeat_draft_id: 'd-1',
      }),
    );
    expect(await screen.findByText('PO-000010 ban gaya')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'New purchase order' })).not.toBeInTheDocument();
    expect(api.listRepeatingOrders).toHaveBeenCalledTimes(2);
  });

  it('a draft confirmed meanwhile (409 DECIDED) opens that PO; a lapsed draft shows the reason and saves nothing', async () => {
    vi.mocked(purchasingApi.createPurchaseOrder).mockRejectedValueOnce(refuse(409, 'REPEAT_DRAFT_NOT_OPEN'));
    vi.mocked(purchasingApi.createPurchaseOrder).mockRejectedValueOnce(refuse(409, 'REPEAT_DRAFT_DECIDED', { decision: 'CONFIRMED', purchase_order_id: 'po-9' }));
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Dekhein aur confirm karein: Al-Rehman Traders' }));
    const dialog = await screen.findByRole('dialog', { name: 'New purchase order' });
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Supplier/ })).toHaveValue('sup-alrehman'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Yeh kacha order ab khula nahi');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    expect(await screen.findByText('PO detail route')).toBeInTheDocument();
  });

  it('a draft that is no longer open is not offered: the list is read again', async () => {
    vi.mocked(api.getRepeatDraft).mockResolvedValueOnce({ ...OPEN_DRAFT, state: 'SKIPPED', lines: D_LINES });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Dekhein aur confirm karein: Al-Rehman Traders' }));
    expect(await screen.findByText('Yeh kacha order ab khula nahi')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'New purchase order' })).not.toBeInTheDocument();
    await waitFor(() => expect(api.listRepeatingOrders).toHaveBeenCalledTimes(2));
  });

  it('"Is dafa nahi": reason optional, one request key, the list is read again; a decided draft shows the server text', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Is dafa nahi: Al-Rehman Traders' }));
    let dialog = screen.getByRole('dialog', { name: 'Al-Rehman Traders: is dafa nahi?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Is dafa nahi' }));
    await waitFor(() => expect(api.skipRepeatDraft).toHaveBeenCalledWith('d-1', {}, expect.any(String)));
    await waitFor(() => expect(api.listRepeatingOrders).toHaveBeenCalledTimes(2));

    vi.mocked(api.skipRepeatDraft).mockRejectedValueOnce(refuse(409, 'REPEAT_DRAFT_DECIDED', { decision: 'CONFIRMED' }));
    await userEvent.click(screen.getByRole('button', { name: 'Is dafa nahi: Al-Madina Dairy' }));
    dialog = screen.getByRole('dialog', { name: 'Al-Madina Dairy: is dafa nahi?' });
    await userEvent.type(within(dialog).getByLabelText('Wajah'), 'Stock pura hai');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Is dafa nahi' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Is kache order ka faisla pehle ho chuka hai. (409 · REPEAT_DRAFT_DECIDED)');
    expect(api.skipRepeatDraft).toHaveBeenLastCalledWith('d-2', { reason: 'Stock pura hai' }, expect.any(String));
  });
});

describe('Create, change, stop and history (po.manage)', () => {
  it('"Naya repeating order": checks, then sends supplier, days and lines with a request key', async () => {
    // Only Karachi Wholesale has a running order: it is not offered (D-6).
    vi.mocked(api.listRepeatingOrders).mockResolvedValue({ today: '2026-12-09', drafts: [], orders: [BLOCKED] });
    open();
    await userEvent.click(await screen.findByRole('button', { name: /Naya repeating order/ }));
    const dialog = screen.getByRole('dialog', { name: 'Naya repeating order' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Supplier chunein.')).toBeInTheDocument();
    expect(within(dialog).getByText('Kam se kam ek din chunein.')).toBeInTheDocument();
    expect(within(dialog).getByText('Kam se kam ek item daalein.')).toBeInTheDocument();

    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Supplier/ })).toBeEnabled());
    expect(api.listRepeatingOrders).toHaveBeenLastCalledWith('RUNNING');
    const offered = within(within(dialog).getByRole('combobox', { name: /Supplier/ })).getAllByRole('option').map(option => option.getAttribute('value'));
    expect(offered).toEqual(['', 'sup-alrehman']);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /Supplier/ }), 'sup-alrehman');
    const days = within(dialog).getByRole('group', { name: 'Kis din' });
    expect(within(days).getAllByRole('button').map(button => button.textContent)).toEqual(['Pir', 'Mangal', 'Budh', 'Jumerat', 'Juma', 'Hafta', 'Itwar']);
    await userEvent.click(within(days).getByRole('button', { name: 'Itwar' }));
    await userEvent.click(within(days).getByRole('button', { name: 'Budh' }));
    expect(within(days).getByRole('button', { name: 'Budh' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Pack' })).toHaveValue('pv-rice-guard'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Daalein' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Miqdar likhein.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Miqdar: Basmati Rice'), '40');
    await userEvent.type(within(dialog).getByLabelText('Rate: Basmati Rice (zaroori nahi)'), 'abc');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText(/Rate sahi likhein/)).toBeInTheDocument();
    await userEvent.clear(within(dialog).getByLabelText('Rate: Basmati Rice (zaroori nahi)'));
    expect(within(dialog).getByTestId('repeat-estimate')).toHaveTextContent('Save ke baad aayega');

    vi.mocked(api.createRepeatingOrder).mockRejectedValueOnce(refuse(409, 'REPEAT_ORDER_EXISTS', { repeat_order_id: 'ro-1' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Is supplier ka repeating order pehle se chal raha hai.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.createRepeatingOrder).toHaveBeenCalledTimes(2));
    const [body, key] = vi.mocked(api.createRepeatingOrder).mock.calls[1]!;
    expect(body).toEqual({ supplier_id: 'sup-alrehman', days: [3, 7], lines: [{ pack_variant_id: 'pv-rice-guard', quantity: '40' }] });
    // The same write again keeps its key.
    expect(key).toBe(vi.mocked(api.createRepeatingOrder).mock.calls[0]![1]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Naya repeating order' })).not.toBeInTheDocument());
  });

  it('"Badlein": the saved lines and estimate, expected_version, a stale version and the retry with the newer one', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Badlein: Al-Rehman Traders' }));
    const dialog = screen.getByRole('dialog', { name: 'Repeating order: Al-Rehman Traders' });
    expect(within(dialog).queryByRole('combobox', { name: /Supplier/ })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Budh' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByRole('button', { name: 'Pir' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(dialog).getByLabelText('Miqdar: Basmati Rice')).toHaveValue('40');
    expect(within(dialog).getByLabelText('Rate: Ghee (zaroori nahi)')).toHaveValue('');
    expect(within(dialog).getByTestId('repeat-estimate')).toHaveTextContent('Rs 34,400');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Abhi kuch nahi badla.');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Pir' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hatayein: Ghee' }));
    vi.mocked(api.changeRepeatingOrder).mockRejectedValueOnce(refuse(409, 'REPEAT_ORDER_CHANGED', { current_version: 3 }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Is dauran kisi ne yeh repeating order badal diya.');
    expect(api.changeRepeatingOrder).toHaveBeenCalledWith('ro-1', { expected_version: 2, days: [1, 3, 7], lines: [{ pack_variant_id: 'pv-rice-guard', quantity: '40', rate: '860' }] }, expect.any(String));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.changeRepeatingOrder).toHaveBeenLastCalledWith('ro-1', expect.objectContaining({ expected_version: 3 }), expect.any(String)));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('an order without any rate: the editor shows "–" as estimate', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Badlein: Karachi Wholesale' }));
    const dialog = screen.getByRole('dialog', { name: 'Repeating order: Karachi Wholesale' });
    expect(within(dialog).getByTestId('repeat-estimate')).toHaveTextContent(/^–$/);
  });

  it('"Band karein" asks first, reason optional, sends expected_version', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Badlein: Al-Rehman Traders' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Repeating order: Al-Rehman Traders' })).getByRole('button', { name: 'Band karein' }));
    const confirm = screen.getByRole('dialog', { name: 'Al-Rehman Traders ka repeating order band karein?' });
    expect(confirm).toHaveTextContent('Dobara chalane ke liye naya repeating order banayein.');
    expect(api.stopRepeatingOrder).not.toHaveBeenCalled();
    await userEvent.type(within(confirm).getByLabelText('Wajah'), 'Supplier badal raha hai');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Band karein' }));
    await waitFor(() => expect(api.stopRepeatingOrder).toHaveBeenCalledWith('ro-1', { expected_version: 2, reason: 'Supplier badal raha hai' }, expect.any(String)));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('the record lists every version, newest first', async () => {
    vi.mocked(api.getRepeatingOrder).mockResolvedValue({
      ...RUNNING,
      versions: [
        { version_no: 2, stopped: false, days: [3, 7], reason: null, lines: [RICE_LINE], created: WHO },
        { version_no: 1, stopped: false, days: [3], reason: null, lines: [RICE_LINE, GHEE_LINE], created: { ...WHO, name: 'Imran Ahmed', role: 'OWNER' } },
      ],
    });
    open(VIEW);
    await userEvent.click(await screen.findByRole('button', { name: 'Record: Al-Rehman Traders' }));
    const dialog = screen.getByRole('dialog', { name: 'Record: Al-Rehman Traders' });
    expect(await within(dialog).findByTestId('repeat-version-2')).toHaveTextContent('2BadlaBudh, ItwarBasmati Rice · 40 BAG @ 860Bilal Khan');
    expect(within(dialog).getByTestId('repeat-version-1')).toHaveTextContent('1BanayaBudhBasmati Rice · 40 BAG @ 860Ghee · 5 TINImran Ahmed (Owner)');
    expect(api.getRepeatingOrder).toHaveBeenCalledWith('ro-1');
  });
});

