import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser } from '../../../../test/auth';
import { apiError, json, stubApi } from '../../../catalog-settings/__tests__/fetch-routes';
import { adjustmentRoutes, ALL_REASONS, BASE, R_CLOSED, R_COUNT_DOWN, R_FOUND } from './fixtures';
import { owner, renderAt, ROLES_WITHOUT_SETUP } from './helpers';

/* Mahir 4.6 frontend: Settings "Adjustment ki wajahein" (docs/engineering/mahir-4.6-adjustment-contract.md 1.1, 5, 6; PKQ-191). */

afterEach(() => vi.unstubAllGlobals());

const PATH = '/stock/adjustment-reasons';
const rowOf = (id: string) => within(screen.getByTestId(`reason-${id}`).closest('tr')!);

describe('Adjustment reasons', () => {
  it.each(ROLES_WITHOUT_SETUP)('is the Owner\'s only: a %s login gets no page and no request', role => {
    const api = stubApi(adjustmentRoutes());
    renderAt(fakeUser(role), PATH);
    expect(screen.getByText("You don't have access to Adjustment reasons")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('lists every reason, closed ones too, with direction, note rule and "Kitni dafa"; "Badlein" only before the first use', async () => {
    const api = stubApi(adjustmentRoutes());
    renderAt(owner(), PATH);
    const used = within((await screen.findByTestId(`reason-${R_COUNT_DOWN.id}`)).closest('tr')!);
    expect(api.calls('GET', `${BASE}/reasons`)[0]!.url.searchParams.get('include_closed')).toBe('true');
    expect(used.getAllByRole('cell').map(cell => cell.textContent)).toEqual(['Ginti mein kam nikla', 'Kam', 'Haan', '11', 'Band karein']);
    expect(used.queryByRole('button', { name: /Badlein/ })).toBeNull();
    expect(screen.getByTestId('reason-r-other')).toHaveTextContent('Doosri wajah (note lazmi)');
    expect(rowOf('r-other').getAllByRole('cell')[1]).toHaveTextContent('Dono');
    expect(rowOf(R_FOUND.id).getByRole('button', { name: 'Badlein Purana maal mil gaya' })).toBeInTheDocument();
    expect(rowOf(R_CLOSED.id).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['Owner ka istemal', 'Kam', 'Nahi', '0', 'BadleinChalu karein']);
    expect(screen.getAllByRole('row')).toHaveLength(ALL_REASONS.length + 1);
  });

  it('on a phone the row buttons stand under the reason, with no column of their own (nothing to scroll sideways for)', async () => {
    const matches = (query: string) => query.includes('max-width: 639px');
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches(query), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const api = stubApi(adjustmentRoutes({ [`PATCH ${BASE}/reasons/${R_FOUND.id}`]: () => json({ ...R_FOUND, active: false }) }));
    renderAt(owner(), PATH);
    const name = await screen.findByTestId(`reason-${R_FOUND.id}`);
    // Four columns, and both buttons inside the reason's own cell; each button is there once.
    expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Wajah', 'Taraf', 'Chalu', 'Kitni dafa']);
    expect(rowOf(R_FOUND.id).getAllByRole('cell')).toHaveLength(4);
    expect(within(name).getByRole('button', { name: 'Badlein Purana maal mil gaya' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Band karein Purana maal mil gaya' })).toHaveLength(1);
    // They work as on a wide screen.
    await userEvent.click(within(name).getByRole('button', { name: 'Band karein Purana maal mil gaya' }));
    await waitFor(() => expect(api.calls('PATCH', `${BASE}/reasons/${R_FOUND.id}`)).toHaveLength(1));
    expect(api.calls('PATCH', `${BASE}/reasons/${R_FOUND.id}`)[0]!.body).toEqual({ active: false });
  });

  it('Band karein / Chalu karein change only `active`, and the row shows the answer', async () => {
    const api = stubApi(
      adjustmentRoutes({
        [`PATCH ${BASE}/reasons/${R_COUNT_DOWN.id}`]: () => json({ ...R_COUNT_DOWN, active: false }),
        [`PATCH ${BASE}/reasons/${R_CLOSED.id}`]: () => json({ ...R_CLOSED, active: true }),
      }),
    );
    renderAt(owner(), PATH);
    await userEvent.click(await screen.findByRole('button', { name: 'Band karein Ginti mein kam nikla' }));
    await waitFor(() => expect(rowOf(R_COUNT_DOWN.id).getAllByRole('cell')[2]).toHaveTextContent('Nahi'));
    expect(api.calls('PATCH', `${BASE}/reasons/${R_COUNT_DOWN.id}`)[0]!.body).toEqual({ active: false });
    await userEvent.click(screen.getByRole('button', { name: 'Chalu karein Owner ka istemal' }));
    await waitFor(() => expect(rowOf(R_CLOSED.id).getAllByRole('cell')[2]).toHaveTextContent('Haan'));
    expect(api.calls('PATCH', `${BASE}/reasons/${R_CLOSED.id}`)[0]!.body).toEqual({ active: true });
  });

  it('"Doosri wajah" cannot be closed: no "Band karein" where the server says so (can_close false)', async () => {
    stubApi(adjustmentRoutes());
    renderAt(owner(), PATH);
    await screen.findByTestId('reason-r-other');
    expect(screen.queryByRole('button', { name: 'Band karein Doosri wajah' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Band karein Staff ka khana' })).toBeInTheDocument();
  });

  it('a close the server refuses (409) is a toast and the row stays as it was', async () => {
    const other = { ...ALL_REASONS.find(entry => entry.id === 'r-other')! };
    delete other.can_close;
    stubApi(adjustmentRoutes({ [`GET ${BASE}/reasons`]: () => json([other]), [`PATCH ${BASE}/reasons/r-other`]: () => apiError(409, 'ADJUSTMENT_REASON_OTHER_FIXED', 'fixed') }));
    renderAt(owner(), PATH);
    await userEvent.click(await screen.findByRole('button', { name: 'Band karein Doosri wajah' }));
    expect(await screen.findByText(/"Doosri wajah" badli ya band nahi ho sakti\. \(409 · ADJUSTMENT_REASON_OTHER_FIXED\)/)).toBeInTheDocument();
    expect(rowOf('r-other').getAllByRole('cell')[2]).toHaveTextContent('Haan');
  });

  it('Nayi wajah: name, direction and the note rule are sent; a taken name is shown at the name', async () => {
    let taken = true;
    const created = { id: 'r-event', name: 'Event mein diya', direction: 'BOTH', note_required: true, active: true, sort_order: 14, seeded: false, used_count: 0 };
    const api = stubApi(adjustmentRoutes({ [`POST ${BASE}/reasons`]: () => (taken ? apiError(409, 'ADJUSTMENT_REASON_NAME_TAKEN', 'taken') : json(created, 201)) }));
    renderAt(owner(), PATH);
    await userEvent.click(await screen.findByRole('button', { name: 'Nayi wajah' }));
    const form = within(screen.getByRole('form', { name: 'Nayi wajah' }));
    await userEvent.click(form.getByRole('button', { name: 'Save karein' }));
    expect(form.getByText('Naam likhein.')).toBeInTheDocument();
    await userEvent.type(form.getByLabelText('Naam'), '  Event mein diya ');
    await userEvent.selectOptions(form.getByLabelText('Taraf'), 'BOTH');
    await userEvent.click(form.getByLabelText('Note lazmi'));
    await userEvent.click(form.getByRole('button', { name: 'Save karein' }));
    expect(await form.findByText(/Is naam ki wajah pehle se hai/)).toBeInTheDocument();
    expect(api.calls('POST', `${BASE}/reasons`)[0]!.body).toEqual({ name: 'Event mein diya', direction: 'BOTH', note_required: true });

    taken = false;
    await userEvent.click(form.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByTestId('reason-r-event')).toHaveTextContent('Event mein diya (note lazmi)');
    expect(screen.queryByRole('form', { name: 'Nayi wajah' })).toBeNull();
  });

  it('Badlein changes an unused reason; one used meanwhile is refused by the server and said in the form', async () => {
    let inUse = true;
    const api = stubApi(
      adjustmentRoutes({
        [`PATCH ${BASE}/reasons/${R_FOUND.id}`]: () => (inUse ? apiError(409, 'ADJUSTMENT_REASON_IN_USE', 'in use') : json({ ...R_FOUND, name: 'Purana maal mila', direction: 'BOTH' })),
      }),
    );
    renderAt(owner(), PATH);
    await userEvent.click(await screen.findByRole('button', { name: 'Badlein Purana maal mil gaya' }));
    const form = within(screen.getByRole('form', { name: 'Wajah badlein' }));
    expect(form.getByLabelText('Naam')).toHaveValue('Purana maal mil gaya');
    expect(form.getByLabelText('Taraf')).toHaveValue('UP');
    expect(form.getByLabelText('Note lazmi')).not.toBeChecked();
    await userEvent.clear(form.getByLabelText('Naam'));
    await userEvent.type(form.getByLabelText('Naam'), 'Purana maal mila');
    await userEvent.selectOptions(form.getByLabelText('Taraf'), 'BOTH');
    await userEvent.click(form.getByRole('button', { name: 'Save karein' }));
    expect(await form.findByRole('alert')).toHaveTextContent('Yeh wajah istemal ho chuki hai');
    inUse = false;
    await userEvent.click(form.getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(screen.getByTestId(`reason-${R_FOUND.id}`)).toHaveTextContent('Purana maal mila'));
    expect(api.calls('PATCH', `${BASE}/reasons/${R_FOUND.id}`)[1]!.body).toEqual({ name: 'Purana maal mila', direction: 'BOTH', note_required: false });
    // Wapas closes the form without a request.
    await userEvent.click(screen.getByRole('button', { name: 'Nayi wajah' }));
    await userEvent.click(within(screen.getByRole('form', { name: 'Nayi wajah' })).getByRole('button', { name: 'Wapas' }));
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('a failed read can be retried', async () => {
    let fail = true;
    stubApi(adjustmentRoutes({ [`GET ${BASE}/reasons`]: () => (fail ? apiError(500, 'INTERNAL_ERROR', 'Operation failed') : json(ALL_REASONS)) }));
    renderAt(owner(), PATH);
    expect(await screen.findByText("Couldn't load the reasons")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /Try again|Retry/ }));
    expect(await screen.findByTestId('reason-r-other')).toBeInTheDocument();
  });
});
