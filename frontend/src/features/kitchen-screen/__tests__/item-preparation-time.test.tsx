import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { dispatchLiveData } from '../../../lib/live';
import { TestAuthProvider } from '../../../test/auth';
import { json, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { cardLate, lineLate, lineTimeText } from '../kds-view';
import { resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import type { KdsTicket } from '../types';
import { helloFrame, kdsBoard, kdsLine, kdsTicket, openSse, SERVER_TIME, stationUser, ticketEvent, type KdsCardLine } from './fixtures';

/** docs/engineering/item-preparation-time-contract.md 3 (R-1 to R-5) and AC-1, AC-6: the red item and the red card. */
const biryani = (overrides: Partial<KdsCardLine> = {}) => kdsLine({ id: 'b', item_name: 'Biryani', item_name_ur: null, size_name: 'Full', quantity: 1, addons: [], instruction: null, prep_minutes: 5, ...overrides });
const pizza = (overrides: Partial<KdsCardLine> = {}) => kdsLine({ id: 'p', item_name: 'Pizza', item_name_ur: null, size_name: 'Large', quantity: 1, addons: [], instruction: null, prep_minutes: 20, ...overrides });
const GENERAL = 15;

describe('the rules', () => {
  const late = (lines: KdsCardLine[] | null, minutes: number, status: KdsTicket['status'] = 'NEW') => cardLate({ status, lines }, minutes, GENERAL);
  /** The first whole minute at which it is so. */
  const from = (test: (minutes: number) => boolean) => Array.from({ length: 60 }, (_, minutes) => minutes).find(test) ?? null;

  it('R-1: a line is late once its minutes reach its own time, else the general limit; only while it is still to make', () => {
    expect(from(minutes => lineLate(biryani(), minutes, GENERAL))).toBe(5);
    expect(from(minutes => lineLate(biryani({ prep_minutes: null }), minutes, GENERAL))).toBe(GENERAL);
    // A live row written before the upgrade has no such key.
    const { prep_minutes: _none, ...old } = biryani();
    void _none;
    expect(from(minutes => lineLate(old, minutes, GENERAL))).toBe(GENERAL);
    expect(from(minutes => lineLate(biryani({ quantity: 9 }), minutes, GENERAL))).toBe(5);
    expect(from(minutes => lineLate(biryani({ quantity: 3, cancelled_quantity: 1 }), minutes, GENERAL))).toBe(5);
    for (const status of ['READY', 'CANCELLED'] as const) expect(from(minutes => lineLate(biryani({ status }), minutes, GENERAL))).toBeNull();
  });

  it('R-2 to R-4: the card is late when every line still to make is', () => {
    expect(from(minutes => late([biryani(), pizza()], minutes))).toBe(20);
    expect(from(minutes => late([biryani(), pizza({ prep_minutes: null })], minutes))).toBe(GENERAL);
    // Ready and cancelled lines do not count; a partly cancelled one still does.
    expect(from(minutes => late([biryani(), pizza({ status: 'READY' })], minutes))).toBe(5);
    expect(from(minutes => late([biryani(), pizza({ status: 'CANCELLED', cancelled_quantity: 1 })], minutes))).toBe(5);
    expect(from(minutes => late([biryani(), pizza({ quantity: 2, cancelled_quantity: 1 })], minutes))).toBe(20);
    // Without any time: as before this slice.
    expect(from(minutes => late([biryani({ prep_minutes: null }), pizza({ prep_minutes: null })], minutes))).toBe(GENERAL);
    // Nothing left to make; a cancelled ticket; lines not loaded.
    expect(from(minutes => late([biryani({ status: 'READY' }), pizza({ status: 'CANCELLED' })], minutes, 'READY'))).toBeNull();
    expect(from(minutes => late([biryani({ status: 'CANCELLED' })], minutes, 'CANCELLED'))).toBeNull();
    expect(from(minutes => late(null, minutes))).toBe(GENERAL);
    expect(from(minutes => late(null, minutes, 'CANCELLED'))).toBeNull();
  });

  it('R-5: the text under a line, with the limit in use', () => {
    const text = (line: KdsCardLine, minutes: number) => lineTimeText(line, minutes, GENERAL);
    expect([4, 5, 8].map(minutes => text(biryani(), minutes))).toEqual(['Waqt 5 min', '5 min tha · 0 min upar', '5 min tha · 3 min upar']);
    expect([14, 15].map(minutes => text(biryani({ prep_minutes: null }), minutes))).toEqual(['Waqt 15 min', '15 min tha · 0 min upar']);
    expect(text(biryani({ status: 'READY' }), 30)).toBe('Tayyar');
    expect(text(biryani({ status: 'CANCELLED' }), 30)).toBeNull();
  });
});

describe('the card', () => {
  let streams: ReturnType<typeof openSse>[];
  beforeEach(() => {
    streams = [];
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(SERVER_TIME));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearSession();
    resetSoundForTests();
    window.localStorage.clear();
  });
  const sentAgo = (minutes: number) => new Date(Date.parse(SERVER_TIME) - minutes * 60_000).toISOString();

  async function show(open: KdsTicket[], extra: Record<string, RouteHandler> = {}) {
    const api = stubApi({
      'GET /api/notifications/stream': () => {
        const sse = openSse();
        streams.push(sse);
        return sse.response;
      },
      'GET /api/kds/board': () => json(kdsBoard({ late_after_minutes: GENERAL, open })),
      ...extra,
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
    return api;
  }
  const card = (token = 23) => screen.getByRole('article', { name: new RegExp(`^Token ${token},`) });
  /** [the whole card is red, then per line: red, its time text]. */
  const state = (token = 23) => [
    card(token).dataset.late === 'true',
    ...[...card(token).querySelectorAll<HTMLElement>('[data-line-id]')].map(line => [line.dataset.late === 'true', within(line).queryByTestId('line-time')?.textContent ?? null]),
  ];

  it('the four states of the design', async () => {
    const ticket = (token: number, minutes: number, lines: KdsCardLine[]) => kdsTicket({ id: `t${token}`, token_no: token, sent_at: sentAgo(minutes), lines });
    await show([ticket(1, 3, [biryani(), pizza()]), ticket(2, 8, [biryani(), pizza()]), ticket(3, 23, [biryani(), pizza()]), ticket(4, 23, [biryani({ status: 'READY' }), pizza()])]);
    expect(state(1)).toEqual([false, [false, 'Waqt 5 min'], [false, 'Waqt 20 min']]);
    expect(state(2)).toEqual([false, [true, '5 min tha · 3 min upar'], [false, 'Waqt 20 min']]);
    expect(state(3)).toEqual([true, [true, '5 min tha · 18 min upar'], [true, '20 min tha · 3 min upar']]);
    expect(state(4)).toEqual([true, [false, 'Tayyar'], [true, '20 min tha · 3 min upar']]);
    // The time is on a row over the whole card, not in the narrow Food column, with the line's Status mark after it (PKQ-302);
    // it is not struck through with a Ready line.
    for (const time of screen.getAllByTestId('line-time')) {
      expect(time).toHaveClass('whitespace-nowrap');
      expect(time.parentElement).toHaveClass('col-span-full');
      expect(time.parentElement!.parentElement).toHaveClass('grid');
      expect(time.nextElementSibling).toHaveAttribute('data-testid', 'line-status');
      expect(time.closest('.line-through')).toBeNull();
    }
    // What is drawn follows: the red ground of a late line and of a late card, the normal ground of its Ready line.
    expect(card(2)).not.toHaveClass('bg-danger-solid');
    expect(card(2).querySelector('[data-line-id="b"]')).toHaveClass('bg-danger-solid');
    expect(card(2).querySelector('[data-line-id="p"]')).not.toHaveClass('bg-danger-solid');
    expect(card(4)).toHaveClass('bg-danger-solid', 'border-danger-solid');
    expect(card(4).querySelector('[data-line-id="b"]')).toHaveClass('bg-canvas');
  });

  it('turns red by itself, exactly when the limit is reached', async () => {
    await show([kdsTicket({ sent_at: sentAgo(4), lines: [biryani(), pizza({ prep_minutes: 6 })] })]);
    expect(state()).toEqual([false, [false, 'Waqt 5 min'], [false, 'Waqt 6 min']]);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(state()).toEqual([false, [true, '5 min tha · 0 min upar'], [false, 'Waqt 6 min']]);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(state()).toEqual([true, [true, '5 min tha · 1 min upar'], [true, '6 min tha · 0 min upar']]);
  });

  it('Ready changes the card at once, before the server answers; taken back it counts from the same start; refused: as it was', async () => {
    const user = userEvent.setup({ advanceTimers: ms => vi.advanceTimersByTime(ms) });
    let refuse: (response: Response) => void = () => undefined;
    await show([kdsTicket({ sent_at: sentAgo(8), lines: [biryani({ prep_minutes: 20 }), pizza({ prep_minutes: 5 })] })], {
      'POST /api/kds/tickets/ticket-1/ready': () => new Promise<Response>(resolve => { refuse = resolve; }),
    });
    await user.click(screen.getByRole('button', { name: /Tap to start/ }));
    expect(state()).toEqual([false, [false, 'Waqt 20 min'], [true, '5 min tha · 3 min upar']]);
    await user.click(card().querySelector<HTMLElement>('[data-line-id="b"] button')!);
    expect(state()).toEqual([true, [false, 'Tayyar'], [true, '5 min tha · 3 min upar']]);
    act(() => refuse(json({ error: 'X', message: 'no' }, 500)));
    await waitFor(() => expect(state()).toEqual([false, [false, 'Waqt 20 min'], [true, '5 min tha · 3 min upar']]));
    const back = kdsTicket({ sent_at: sentAgo(8), live_version: '12', lines: [biryani({ prep_minutes: 7 }), pizza({ status: 'READY' })] });
    act(() => dispatchLiveData(ticketEvent(back)));
    expect(state()).toEqual([true, [true, '7 min tha · 1 min upar'], [false, 'Tayyar']]);
  });

  it('a deal part by its item\'s time; an unseen cancellation with nothing left to make keeps the border, not the red card; lines not loaded', async () => {
    const noLines = { ...kdsTicket({ id: 't4', token_no: 4, sent_at: sentAgo(15), live_version: '20' }), lines: null, lines_omitted: true as const };
    await show([
      kdsTicket({ id: 't1', token_no: 1, sent_at: sentAgo(5), lines: [biryani({ kind: 'DEAL_PART', deal_name: 'Deal 1', part_label: 'Rice' })] }),
      kdsTicket({ id: 't2', token_no: 2, sent_at: sentAgo(40), status: 'READY', cancel_alert: true, lines: [biryani({ status: 'READY' }), pizza({ status: 'CANCELLED', cancelled_quantity: 1 })] }),
      kdsTicket({ id: 't3', token_no: 3, sent_at: sentAgo(40), status: 'CANCELLED', cancel_alert: true, lines: [pizza({ status: 'CANCELLED', cancelled_quantity: 1 })] }),
    ], { 'GET /api/kds/tickets/t4': () => new Promise<Response>(() => undefined) });
    expect(state(1)).toEqual([true, [true, '5 min tha · 0 min upar']]);
    expect(state(2)).toEqual([false, [false, 'Tayyar'], [false, null]]);
    expect(card(2)).toHaveClass('border-danger-solid');
    expect(card(2)).not.toHaveClass('bg-danger-solid');
    expect(state(3)).toEqual([false, [false, null]]);
    act(() => dispatchLiveData(ticketEvent(noLines)));
    expect(state(4)).toEqual([true]);
  });

  it('AC-6: a new ticket after a menu change shows its new time without a board read; an old live row without the key uses the general limit', async () => {
    const api = await show([kdsTicket({ sent_at: sentAgo(6), lines: [biryani()] })]);
    const { prep_minutes: _none, ...old } = biryani();
    void _none;
    act(() => dispatchLiveData(ticketEvent(kdsTicket({ id: 'n', token_no: 9, sent_at: sentAgo(6), live_version: '30', lines: [biryani({ prep_minutes: 7 })] }))));
    act(() => dispatchLiveData(ticketEvent(kdsTicket({ id: 'o', token_no: 8, sent_at: sentAgo(6), live_version: '31', lines: [old] }))));
    expect(state()).toEqual([true, [true, '5 min tha · 1 min upar']]);
    expect(state(9)).toEqual([false, [false, 'Waqt 7 min']]);
    expect(state(8)).toEqual([false, [false, 'Waqt 15 min']]);
    expect(api.calls('GET', '/api/kds/board')).toHaveLength(1);
  });
});
