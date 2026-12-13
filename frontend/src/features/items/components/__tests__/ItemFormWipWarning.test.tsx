import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ItemForm } from '../ItemForm';
import { KITCHEN_APPROVAL_LABEL, WIP_APPROVAL_WARNING } from '../../types';

/* RCP-1 12.7 (owner PKQ-72): ticking "needs approval" on a WIP item warns; the tick stays allowed. */

describe('ItemForm: WIP "needs approval" warning (PKQ-72)', () => {
  it('warns only for a WIP item with the tick; the form still submits it', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<ItemForm mode="create" submitting={false} onSubmit={onSubmit} onCancel={vi.fn()} canSetKitchenApproval />);
    await user.type(screen.getByLabelText(/item name/i), 'Dough ball');
    await user.selectOptions(screen.getByLabelText(/primary item type/i), 'RAW_MATERIAL');
    await user.type(screen.getByLabelText(/base uom/i), 'PCS');
    await user.click(screen.getByLabelText(KITCHEN_APPROVAL_LABEL));
    expect(screen.queryByTestId('wip-approval-warning')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/primary item type/i), 'WIP_SEMI_FINISHED');
    const warning = screen.getByTestId('wip-approval-warning');
    expect(warning).toHaveTextContent('Tayyar cheez par yeh nishaan na lagayen');
    expect(warning).toHaveTextContent(WIP_APPROVAL_WARNING);
    await user.click(screen.getByRole('button', { name: /create item/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ primary_item_type: 'WIP_SEMI_FINISHED', needs_kitchen_approval: true }));
  });
});
