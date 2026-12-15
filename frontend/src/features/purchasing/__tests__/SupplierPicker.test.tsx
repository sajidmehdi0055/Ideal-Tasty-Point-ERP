import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import * as api from '../api';
import { isValidCalendarDate } from '../../../lib/format';
import { formatPercentChange, validateBusinessDate } from '../format';
import { SupplierPicker } from '../SupplierPicker';
import { AL_REHMAN, OLD_SUPPLIER, SUPPLIERS } from './fixtures';

vi.mock('../api');

describe('SupplierPicker', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('offers active suppliers only in server order; an inactive current value is shown but cannot be chosen (ADR-0016 D-02)', async () => {
    vi.mocked(api.listSuppliers).mockResolvedValue(SUPPLIERS);
    const onChange = vi.fn();
    const { rerender } = render(<SupplierPicker value="" onChange={onChange} activeOnly />);
    const select = screen.getByRole('combobox', { name: /supplier/i });
    await waitFor(() => expect(select).toBeEnabled());
    const names = within(select).getAllByRole('option').map(option => option.textContent);
    expect(names).toEqual(['Choose a supplier', 'Al-Rehman Traders · Cash', 'Karachi Wholesale · Credit']);
    await userEvent.selectOptions(select, AL_REHMAN.id);
    expect(onChange).toHaveBeenCalledWith(AL_REHMAN.id, AL_REHMAN);

    rerender(<SupplierPicker value={OLD_SUPPLIER.id} onChange={onChange} activeOnly />);
    const current = within(select).getByRole('option', { name: 'Old Mandi Supplier — inactive, choose an active supplier to change it' });
    expect(current).toBeDisabled();
    expect(within(select).queryByRole('option', { name: /\(inactive\)/ })).not.toBeInTheDocument();
  });

  it('reports a load failure with Retry', async () => {
    vi.mocked(api.listSuppliers).mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'Server error')).mockResolvedValue(SUPPLIERS);
    render(<SupplierPicker value="" onChange={vi.fn()} activeOnly={false} />);
    expect(await screen.findByText(/Could not load suppliers: Server error/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: /supplier/i })).toBeEnabled());
    expect(screen.getByRole('option', { name: 'Old Mandi Supplier · Cash (inactive)' })).toBeInTheDocument();
  });
});

describe('purchasing date and change helpers', () => {
  it('checks business dates like the server: real day, no year 0000, not after today (Karachi)', () => {
    expect(validateBusinessDate('2026-12-09', '2026-12-09')).toBeUndefined();
    expect(validateBusinessDate('2020-01-31', '2026-12-09')).toBeUndefined();
    expect(validateBusinessDate('2026-12-10', '2026-12-09')).toMatch(/future/);
    expect(validateBusinessDate('0000-01-01', '2026-12-09')).toMatch(/real calendar date/);
    expect(validateBusinessDate('2026-02-30', '2026-12-09')).toMatch(/real calendar date/);
    expect(validateBusinessDate('', '2026-12-09')).toBe('Enter a date.');
    expect(isValidCalendarDate('2024-02-29')).toBe(true);
    expect(isValidCalendarDate('2026-02-29')).toBe(false);
  });

  it('uses only the sign of the percentage change', () => {
    expect(formatPercentChange('8.333333')).toEqual({ text: '+8.333%', full: '+8.333333%', direction: 'up' });
    expect(formatPercentChange('-0.000001').direction).toBe('down');
    expect(formatPercentChange('0.000000')).toMatchObject({ text: '0%', direction: 'zero' });
  });
});
