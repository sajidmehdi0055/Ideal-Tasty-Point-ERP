import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { TestAuthProvider } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import type { KdsBoard } from '../types';
import { helloFrame, kdsBoard, kdsTicket, openSse, stationUser } from './fixtures';

/*
 * Mahir parity slice 1.5 (mahir-1.5-remarks-contract.md F-10, D-6, D-7): a line's remark reads "Remarks: …" in the
 * yellow box; the order's kitchen remark sits at the top of every ticket of the order. The ticket type has no bill
 * remark, so the kitchen can never show one.
 */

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

describe('Mahir 1.5: remarks on the kitchen ticket', () => {
  it('the line remark reads "Remarks: …"; the order kitchen remark is at the top of the card; none without one', async () => {
    await renderStation(
      kdsBoard({
        open: [
          kdsTicket({ id: 't-rem', order_number: 1047, token_no: 27, kitchen_remark: 'Kam mirch, Jaldi' }),
          kdsTicket({ id: 't-plain', order_number: 1043, token_no: 23 }),
        ],
      }),
    );
    const card = screen.getByRole('article', { name: /^Token 27,/ });
    expect(within(card).getByTestId('ticket-kitchen-remark')).toHaveTextContent('Remarks: Kam mirch, Jaldi');
    // The remark comes before the lines (top of the card, under the header).
    const remark = within(card).getByTestId('ticket-kitchen-remark');
    const lines = within(card).getByTestId('ticket-lines');
    expect(remark.compareDocumentPosition(lines) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getAllByTestId('line-remark')[0]).toHaveTextContent('Remarks: No onion');
    const plain = screen.getByRole('article', { name: /^Token 23,/ });
    expect(within(plain).queryByTestId('ticket-kitchen-remark')).not.toBeInTheDocument();
    // The ticket shape carries no bill remark.
    expect('bill_remark' in kdsTicket()).toBe(false);
  });
});
