import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { TestAuthProvider } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import type { KdsBoard, KdsTicket } from '../types';
import { dataFrame, helloFrame, kdsBoard, kdsLine, kdsTicket, openSse, SERVER_TIME, stationUser } from './fixtures';

/*
 * CRM-6 (docs/engineering/crm-6-counter-kitchen-contract.md R-4, AC-7, AC-14; board Crm6Kitchen): the allergy the order
 * kept is a red band "ALLERGY: …" above the remarks and the items on the kitchen card — Classic, Compact and Recent,
 * and the Ready strip — white with red text on a late (red) card. The ticket type has no phone, address, price or
 * preference, so the kitchen can never show one.
 */

const ALLERGY = 'Mungphali (peanut)';
let streams: ReturnType<typeof openSse>[];

beforeEach(() => {
  streams = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearSession();
  resetSoundForTests();
  window.localStorage.clear();
});

async function renderStation(board: KdsBoard) {
  stubApi({
    'GET /api/notifications/stream': () => {
      const sse = openSse();
      streams.push(sse);
      return sse.response;
    },
    'GET /api/kds/board': () => json(board),
  });
  render(
    <ToastProvider>
      <TestAuthProvider user={stationUser()}>
        <StationApp />
      </TestAuthProvider>
    </ToastProvider>,
  );
  await waitFor(() => expect(streams).toHaveLength(1));
  act(() => streams[0]!.push(helloFrame()));
  await screen.findByRole('region', { name: 'Open tickets' });
  await userEvent.click(screen.getByRole('button', { name: /Tap to start/ }));
}
const card = (name: RegExp) => screen.getByRole('article', { name });
const follows = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('CRM-6: the allergy band on the kitchen card', () => {
  it('A / C: a red band (role alert) above the remarks and the items; an order without an allergy has none — Classic and Compact', async () => {
    await renderStation(
      kdsBoard({
        open: [
          kdsTicket({ id: 't-a', order_number: 1482, token_no: 48, customer_name: 'Ali Khan', customer_allergy: ALLERGY, kitchen_remark: 'Kam mirch' }),
          kdsTicket({ id: 't-plain', order_number: 1483, token_no: 49, customer_allergy: null }),
        ],
      }),
    );
    for (const view of ['Classic', 'Compact'] as const) {
      if (view === 'Compact') await userEvent.click(screen.getByRole('button', { name: 'Compact' }));
      const withAllergy = card(/^Token 48,/);
      const band = within(withAllergy).getByRole('alert');
      expect(band).toHaveTextContent(`ALLERGY: ${ALLERGY}`);
      expect(band).toHaveAttribute('data-testid', 'ticket-allergy');
      expect(band).toHaveAttribute('data-on-red', 'false');
      expect(band).toHaveClass('bg-danger-solid', 'text-on-action');
      expect(follows(band, within(withAllergy).getByTestId('ticket-kitchen-remark'))).toBe(true);
      expect(follows(band, within(withAllergy).getByTestId('ticket-lines'))).toBe(true);
      expect(follows(within(withAllergy).getByTestId('ticket-names'), band)).toBe(true);
      expect(within(card(/^Token 49,/)).queryByTestId('ticket-allergy')).not.toBeInTheDocument();
    }
  });

  it('on a late (red) card the band is white with red text', async () => {
    await renderStation(kdsBoard({ open: [kdsTicket({ id: 't-late', token_no: 48, sent_at: '2026-12-13T11:00:00.000Z', customer_allergy: ALLERGY })] }));
    const late = card(/^Token 48,/);
    expect(late).toHaveAttribute('data-late', 'true');
    const band = within(late).getByTestId('ticket-allergy');
    expect(band).toHaveAttribute('data-on-red', 'true');
    expect(band).toHaveClass('bg-canvas', 'text-danger-700');
    expect(band).not.toHaveClass('bg-danger-solid');
  });

  it('Recent and the Ready strip show it too', async () => {
    const ready = kdsTicket({ id: 'ticket-7', token_no: 7, status: 'READY', ready_at: SERVER_TIME, customer_allergy: ALLERGY, lines: [kdsLine({ id: 'r1', status: 'READY' })] });
    await renderStation(kdsBoard({ open: [], recent_ready: [ready] }));
    const strip = document.querySelector('li[data-ticket-id="ticket-7"]') as HTMLElement;
    expect(within(strip).getByRole('alert')).toHaveTextContent(`ALLERGY: ${ALLERGY}`);
    await userEvent.click(screen.getByRole('button', { name: /Recent/ }));
    const region = screen.getByRole('region', { name: 'Recent (ready)' });
    expect(within(within(region).getByRole('article', { name: /^Token 7,/ })).getByTestId('ticket-allergy')).toHaveTextContent(`ALLERGY: ${ALLERGY}`);
  });

  it('a live row brings the allergy to an open card (customer set later) and takes it away again; a row without the key shows none', async () => {
    const ticket = kdsTicket({ id: 't-live', token_no: 48, order_type: 'DINE_IN', table_name: 'Table 4', customer_allergy: null });
    await renderStation(kdsBoard({ open: [ticket] }));
    const article = () => document.querySelector('article[data-ticket-id="t-live"]') as HTMLElement;
    expect(within(article()).queryByTestId('ticket-allergy')).not.toBeInTheDocument();
    act(() => streams[0]!.push(dataFrame({ ...ticket, customer_allergy: ALLERGY, live_version: '11' }, 101)));
    expect(await within(article()).findByTestId('ticket-allergy')).toHaveTextContent(`ALLERGY: ${ALLERGY}`);
    act(() => streams[0]!.push(dataFrame({ ...ticket, customer_allergy: null, live_version: '12' }, 102)));
    await waitFor(() => expect(within(article()).queryByTestId('ticket-allergy')).not.toBeInTheDocument());
    // An older server's row has no such key.
    const old: KdsTicket = { ...ticket, live_version: '13' };
    delete old.customer_allergy;
    act(() => streams[0]!.push(dataFrame(old, 103)));
    await waitFor(() => expect(article()).toBeInTheDocument());
    expect(within(article()).queryByTestId('ticket-allergy')).not.toBeInTheDocument();
  });

  it('the card shows no phone, address, price or preference: the ticket has no such field', () => {
    const keys = Object.keys(kdsTicket({ customer_allergy: ALLERGY }));
    for (const key of ['customer_phone', 'delivery_address', 'preference', 'customer_preference', 'items_total', 'unit_price']) expect(keys).not.toContain(key);
    expect(keys).toContain('customer_allergy');
  });
});
