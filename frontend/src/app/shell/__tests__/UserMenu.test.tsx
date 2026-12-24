import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Header } from '../Header';
import { UserMenu } from '../UserMenu';
import { ThemeProvider } from '../../../lib/theme';
import { TestAuthProvider, fakeUser } from '../../../test/auth';
import type { Role } from '../../../lib/auth-types';

function renderHeader(role: Role = 'OWNER', logout = vi.fn(async () => {})) {
  render(
    <ThemeProvider>
      <TestAuthProvider user={fakeUser(role)} value={{ logout }}>
        <MemoryRouter initialEntries={['/items']}>
          <Header showMenuButton={false} onOpenNav={() => {}} />
        </MemoryRouter>
      </TestAuthProvider>
    </ThemeProvider>,
  );
  return { logout };
}

afterEach(() => {
  document.documentElement.removeAttribute('data-theme');
  window.localStorage.clear();
});

describe('Header user menu (Identity 1A)', () => {
  it.each([
    ['OWNER', 'Imran Ahmed', 'Owner'],
    ['MANAGER', 'Bilal Khan', 'Manager'],
    ['STORE_KEEPER', 'Asad Ali', 'Store Keeper'],
  ] as const)('shows the %s name and role label', (role, name, label) => {
    renderHeader(role);
    const button = screen.getByRole('button', { name: `User menu: ${name}, ${label}` });
    expect(button).toHaveTextContent(name);
    expect(button).toHaveTextContent(label);
  });

  it('no longer has the DEV identity switch', () => {
    renderHeader();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText(/dev identity/i)).not.toBeInTheDocument();
  });

  it('opens a menu with Phone notifications, Change password and Log out; arrows move, Esc closes and returns focus', async () => {
    renderHeader();
    const button = screen.getByRole('button', { name: /user menu/i });
    await userEvent.click(button);

    expect(button).toHaveAttribute('aria-expanded', 'true');
    const items = screen.getAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual(['Phone notifications', 'Change password', 'Log out']);
    expect(items[0]).toHaveFocus();
    expect(screen.getByRole('menu')).toHaveTextContent('owner · Owner');

    await userEvent.keyboard('{ArrowDown}');
    expect(items[1]).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{ArrowDown}');
    expect(items[0]).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('closes on a click outside', async () => {
    renderHeader();
    await userEvent.click(screen.getByRole('button', { name: /user menu/i }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('Log out calls the AuthProvider logout', async () => {
    const { logout } = renderHeader('MANAGER');
    await userEvent.click(screen.getByRole('button', { name: /user menu/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Log out' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('Change password opens the dialog with the three fields; Cancel closes it', async () => {
    renderHeader();
    await userEvent.click(screen.getByRole('button', { name: /user menu/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change password' }));

    const dialog = screen.getByRole('dialog', { name: 'Change password' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('New password')).toBeInTheDocument();
    expect(screen.getByLabelText('Repeat new password')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Change password' })).not.toBeInTheDocument();
  });

  it('the dialog shows the server error on the right field and stays open', async () => {
    const { ApiError } = await import('../../../lib/api-client');
    const changePassword = vi.fn(async () => {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Wrong password');
    });
    render(
      <ThemeProvider>
        <TestAuthProvider user={fakeUser('OWNER')} value={{ changePassword }}>
          <MemoryRouter>
            <Header showMenuButton={false} onOpenNav={() => {}} />
          </MemoryRouter>
        </TestAuthProvider>
      </ThemeProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: /user menu/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change password' }));
    await userEvent.type(screen.getByLabelText('Current password'), 'not-right');
    await userEvent.type(screen.getByLabelText('New password'), 'new-pass-12');
    await userEvent.type(screen.getByLabelText('Repeat new password'), 'new-pass-12');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText('The current password is wrong.')).toBeInTheDocument();
    expect(changePassword).toHaveBeenCalledWith('not-right', 'new-pass-12');
    expect(screen.getByRole('dialog', { name: 'Change password' })).toBeInTheDocument();
  });
});

describe('UserMenu — custom role (Mahir 7.1)', () => {
  it('shows the name of the custom role instead of its base', () => {
    render(
      <ThemeProvider>
        <TestAuthProvider user={fakeUser('CASHIER', { custom_role: { id: 'r-1', name: 'Delivery Cashier' } })}>
          <MemoryRouter>
            <UserMenu onChangePassword={() => {}} onLogout={() => {}} />
          </MemoryRouter>
        </TestAuthProvider>
      </ThemeProvider>,
    );
    expect(screen.getByRole('button', { name: 'User menu: Sana Riaz, Delivery Cashier' })).toBeInTheDocument();
  });
});
