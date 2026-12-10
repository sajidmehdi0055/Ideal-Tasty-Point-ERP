import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { KdsPage } from '../KdsPage';
import { currentExtraLiveTopics } from '../shared-duplicates';
import { resetSoundForTests } from '../sound';
import { DRINKS, kdsBoard, kdsTicket, PIZZA, ticketEvent } from './fixtures';

/*
 * `/kds` — All departments view (pos-2-contract 11.1, 11.4, 13.4): chips,
 * department names on cards, KDS_TICKET asked on the app stream only while
 * the page is open (9.5), Ready only with kds.ticket.ready.
 */

const allBoard = kdsBoard({
  department: null,
  departments: [PIZZA, DRINKS],
  open: [kdsTicket(), kdsTicket({ id: 'ticket-d', token_no: 24, department_id: DRINKS.id, department_name: DRINKS.name, sent_at: '2026-12-13T11:56:00.000Z' })],
});

function routes() {
  return stubApi({
    'GET /api/kds/board': ({ url }) =>
      json(url.searchParams.get('department_id') === DRINKS.id
        ? kdsBoard({ department: DRINKS, departments: [PIZZA, DRINKS], open: [allBoard.open[1]!] })
        : allBoard),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetSoundForTests();
});

describe('KdsPage (/kds)', () => {
  it('asks KDS_TICKET on the app stream only while it is open', async () => {
    routes();
    expect(currentExtraLiveTopics()).toEqual([]);
    const view = renderWithAuth(<KdsPage />, { role: 'MANAGER', permissions: ['kds.ticket.view', 'kds.ticket.ready'] });
    await screen.findByRole('article', { name: /^Token 23,/ });
    expect(currentExtraLiveTopics()).toEqual(['KDS_TICKET']);
    view.unmount();
    expect(currentExtraLiveTopics()).toEqual([]);
  });

  it('shows every department with the department on each card; a chip reads that department\'s board', async () => {
    const { calls } = routes();
    renderWithAuth(<KdsPage />, { role: 'MANAGER', permissions: ['kds.ticket.view', 'kds.ticket.ready'] });
    const pizza = await screen.findByRole('article', { name: /^Token 23,/ });
    expect(within(pizza).getByText('Pizza')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: /^Token 24,/ })).getByText('Cold drinks')).toBeInTheDocument();
    expect(calls('GET', '/api/kds/board')[0]!.url.search).toBe('');

    const chips = screen.getByRole('group', { name: 'Department' });
    expect(within(chips).getAllByRole('button').map(button => button.textContent)).toEqual(['All', 'Pizza', 'Cold drinks']);
    await userEvent.click(within(chips).getByRole('button', { name: 'Cold drinks' }));
    await waitFor(() => expect(calls('GET', '/api/kds/board')).toHaveLength(2));
    expect(calls('GET', '/api/kds/board')[1]!.url.searchParams.get('department_id')).toBe(DRINKS.id);
    expect(await screen.findByRole('article', { name: /^Token 24,/ })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: /^Token 23,/ })).not.toBeInTheDocument();
    // A Pizza event does not show on the Cold drinks chip.
    act(() => dispatchLiveData(ticketEvent(kdsTicket({ id: 'ticket-p2', token_no: 60, live_version: '50' }))));
    expect(screen.queryByRole('article', { name: /^Token 60,/ })).not.toBeInTheDocument();
  });

  it('without kds.ticket.ready the cards are read-only', async () => {
    routes();
    renderWithAuth(<KdsPage />, { role: 'MANAGER', permissions: ['kds.ticket.view'] });
    const card = await screen.findByRole('article', { name: /^Token 23,/ });
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
  });

  it('without kds.ticket.view: no access, no request', async () => {
    const { fetchMock } = routes();
    renderWithAuth(<KdsPage />, { role: 'STORE_KEEPER', permissions: [] });
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
