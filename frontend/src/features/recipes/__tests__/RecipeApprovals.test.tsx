import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, renderWithAuth } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { Route, Routes } from 'react-router-dom';
import { NotificationPage } from '../../notifications/NotificationPage';
import { NotificationRow } from '../../notifications/NotificationRow';
import { approvalNotification } from '../../notifications/__tests__/fixtures';
import type { Notification } from '../../notifications/types';
import { useNavBadge } from '../../../lib/nav-badges';
import { PACK_BOX10, PEOPLE, rcpRoutes, REVIEW_V4, summaryOf, V3, V4_PENDING, withCost } from './fixtures';
import { renderRcp } from './render';

/* RCP-1 12.4, 10 (docs/engineering/rcp-1-prd-0-contract.md): the Owner's approval queue and the fresh review. */

afterEach(() => vi.unstubAllGlobals());

function recipeNotification(overrides: Partial<Notification> = {}): Notification {
  return approvalNotification({
    id: 'n-rc', event_type: 'recipe.change_approval_needed', title: 'Recipe change: Tikka Pizza · Large', body: 'v4 by Kashif (Manager) · 1 added, 1 changed',
    link: '/stock/recipe-approvals?open=v4', entity_type: 'RECIPE_CHANGE', entity_id: 'v4',
    payload: { version_id: 'v4', target_kind: 'SIZE', item_name: 'Tikka Pizza', size_name: 'Large', version_no: 4, proposed_by_name: 'Kashif', proposed_role: 'MANAGER', lines_added: 1, lines_removed: 0, lines_changed: 1, change_note: '<i>More cheese</i>' },
    ...overrides,
  });
}

describe('Recipe approvals (12.4)', () => {
  it('lists waiting changes oldest first with v4 ← v3, proposer, note and +/−/~; sets the sidebar badge from the summary', async () => {
    const api = stubApi(rcpRoutes());
    renderRcp(fakeUser('OWNER'), '/stock/recipe-approvals');
    const row = await screen.findByTestId('change-v4');
    expect(row).toHaveTextContent('Tikka Pizza · Large');
    expect(row).toHaveTextContent('v4 ← v3');
    expect(row).toHaveTextContent('Kashif (Manager)');
    expect(row).toHaveTextContent('+1 −0 ~1');
    expect(api.calls('GET', '/api/inventory/recipe-changes')[0]!.url.searchParams.get('status')).toBe('PENDING');
    const badge = renderHook(() => useNavBadge('/stock/recipe-approvals'));
    await waitFor(() => expect(badge.result.current).toBe(4));
  });

  it('only an Owner (recipe.approve) sees the page', () => {
    stubApi(rcpRoutes());
    renderRcp(fakeUser('MANAGER'), '/stock/recipe-approvals');
    expect(screen.getByText("You don't have access to Recipe approvals")).toBeInTheDocument();
  });

  it('?open= reads the change fresh: stored base quantities, the pack note when its factor changed since (N-4), costs at today\'s prices, the note as plain text', async () => {
    const review = {
      ...REVIEW_V4,
      base: { ...V3, cost_total: { known: '217.50', lines_without_price: 1 }, lines: V3.lines.map(line => withCost(line, null, null)) },
      version: { ...V4_PENDING, cost_total: { known: '286.00', lines_without_price: 1 } },
    };
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipe-versions/v4': () => json(review),
        'GET /api/inventory/pack-variants': () => json([{ ...PACK_BOX10, conversion_factor: '12.000000' }]),
      }),
    );
    renderRcp(fakeUser('OWNER'), '/stock/recipe-approvals?open=v4');
    const dialog = await screen.findByRole('dialog');
    const panel = await within(dialog).findByTestId('recipe-review');
    expect(api.calls('GET', '/api/inventory/recipe-versions/v4')).toHaveLength(1);
    expect(within(panel).getByText('Proposed (v4)')).toBeInTheDocument();
    expect(within(panel).getByText('In force (v3)')).toBeInTheDocument();
    expect(within(panel).getByTestId('diff-item-cheese')).toHaveTextContent('0.15 → 0.18 kg');
    expect(within(panel).getByTestId('diff-item-cheese')).toHaveAttribute('data-kind', 'changed');
    expect(within(panel).getByTestId('diff-item-box')).toHaveAttribute('data-kind', 'added');
    // The stored quantity_base (1 pcs), never recomputed from today's factor (12).
    expect(await within(panel).findByText('0.1 BOX of 10 pcs (1 pcs when proposed; the pack is now 12)')).toBeInTheDocument();
    expect(within(panel).getByTestId('cost-compare')).toHaveTextContent("Cost at today's prices: Rs 217.50 → Rs 286 (+Rs 68.50 each) · 1 line without price");
    const note = within(panel).getByTestId('change-note');
    expect(note).toHaveAttribute('dir', 'auto');
    expect(note.textContent).toBe('<b>More cheese</b> — زیادہ پنیر');
    expect(note.querySelector('b')).toBeNull();
  });

  it('Approve from a notification sends the P1a headers; ALREADY_DECIDED shows who decided', async () => {
    let decisions = 0;
    const api = stubApi(
      rcpRoutes({
        'POST /api/inventory/recipe-versions/v4/decision': () => {
          decisions += 1;
          return decisions === 1
            ? json({ ...REVIEW_V4, version: { ...V4_PENDING, status: 'ACTIVE', decided_by: PEOPLE.owner, decided_at: '2026-12-13T05:42:00.000Z' }, can_decide: false })
            : apiError(409, 'ALREADY_DECIDED', 'done', { version: { ...summaryOf(V4_PENDING), status: 'ACTIVE', decided_by_name: 'Owner Two', decided_at: '2026-12-13T05:42:00.000Z' } });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), { pathname: '/stock/recipe-approvals', search: '?open=v4', state: { notification: { id: 'n-rc', channel: 'LIVE' } } });
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByTestId('review-outcome')).toHaveTextContent('Approved — v4 is now in force');
    const call = api.fetchMock.mock.calls.find(([input]) => String(input).endsWith('/decision'))!;
    expect(call[1]!.headers).toMatchObject({ 'X-Notification-Id': 'n-rc', 'X-Notification-Channel': 'LIVE' });
    expect(api.calls('POST', '/api/inventory/recipe-versions/v4/decision')[0]!.body).toEqual({ decision: 'APPROVE' });
  });

  it('Reject with an optional note (no P1a headers from the queue); ALREADY_DECIDED → "Already approved by Owner Two at 10:42"', async () => {
    const api = stubApi(
      rcpRoutes({
        'POST /api/inventory/recipe-versions/v4/decision': () =>
          apiError(409, 'ALREADY_DECIDED', 'done', { version: { ...summaryOf(V4_PENDING), status: 'ACTIVE', decided_by_name: 'Owner Two', decided_at: '2026-12-13T05:42:00.000Z' } }),
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipe-approvals');
    await user.click(await screen.findByTestId('change-v4'));
    await user.click(await screen.findByRole('button', { name: 'Reject' }));
    await user.type(screen.getByLabelText('Note (optional)'), 'Too much');
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('Already approved by Owner Two at 10:42')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/recipe-versions/v4/decision')[0]!.body).toEqual({ decision: 'REJECT', note: 'Too much' });
    const call = api.fetchMock.mock.calls.find(([input]) => String(input).endsWith('/decision'))!;
    expect(call[1]!.headers).not.toHaveProperty('X-Notification-Id');
  });

  it('the proposer withdraws his waiting change', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipe-versions/v4': () => json({ ...REVIEW_V4, can_decide: false, can_withdraw: true }),
        'POST /api/inventory/recipe-versions/v4/withdraw': () => json({ ...REVIEW_V4, version: { ...V4_PENDING, status: 'WITHDRAWN' }, can_decide: false, can_withdraw: false }),
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('MANAGER'), '/stock/recipes');
    await user.click(await screen.findByRole('button', { name: 'My changes' }));
    await user.click(await screen.findByTestId('change-v4'));
    await user.click(await screen.findByRole('button', { name: 'Withdraw my change' }));
    expect(await screen.findByTestId('review-outcome')).toHaveTextContent('Withdrawn');
    expect(api.calls('POST', '/api/inventory/recipe-versions/v4/withdraw')[0]!.body).toEqual({});
  });
});

describe('recipe.change_approval_needed notification (10, 12.7)', () => {
  it('shows title, body and the note as plain text; both buttons open the review with the notification (no decision from the row)', async () => {
    const api = stubApi({ 'POST /api/notifications/read': () => json({ updated: 1 }) });
    const user = userEvent.setup();
    const { router } = renderWithAuth(<NotificationRow notification={recipeNotification()} channel="LIVE" />, { role: 'OWNER' });
    expect(screen.getByText('Recipe change: Tikka Pizza · Large')).toBeInTheDocument();
    const note = screen.getByTestId('recipe-change-note');
    expect(note).toHaveAttribute('dir', 'auto');
    expect(note.querySelector('i')).toBeNull();
    expect(note).toHaveTextContent('<i>More cheese</i>');
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(router.state.location.pathname).toBe('/stock/recipe-approvals');
    expect(router.state.location.search).toBe('?open=v4');
    expect(router.state.location.state).toEqual({ notification: { id: 'n-rc', channel: 'LIVE' } });
    expect(api.calls('POST', '/api/inventory/recipe-versions/v4/decision')).toHaveLength(0);
  });

  it('no buttons without recipe.approve', () => {
    stubApi({});
    renderWithAuth(<NotificationRow notification={recipeNotification()} channel="LIVE" />, { role: 'MANAGER' });
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('the phone landing (/notifications/<id>?via=push&do=approve) reads the change fresh and decides only on a tap, with channel PUSH', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/notifications/n-rc': () => json(recipeNotification()),
        'POST /api/inventory/recipe-versions/v4/decision': () => json({ ...REVIEW_V4, version: { ...V4_PENDING, status: 'ACTIVE' }, can_decide: false }),
      }),
    );
    const user = userEvent.setup();
    renderWithAuth(
      <Routes>
        <Route path="/notifications/:id" element={<NotificationPage />} />
      </Routes>,
      { role: 'OWNER', route: '/notifications/n-rc?via=push&do=approve' },
    );
    expect(await screen.findByText(/This is the change as it is now/)).toBeInTheDocument();
    expect(api.calls('GET', '/api/inventory/recipe-versions/v4')).toHaveLength(1);
    expect(api.calls('POST', '/api/inventory/recipe-versions/v4/decision')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Open recipe approvals' })).toHaveAttribute('href', '/stock/recipe-approvals?open=v4');
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByTestId('review-outcome');
    const call = api.fetchMock.mock.calls.find(([input]) => String(input).endsWith('/decision'))!;
    expect(call[1]!.headers).toMatchObject({ 'X-Notification-Id': 'n-rc', 'X-Notification-Channel': 'PUSH' });
  });
});
