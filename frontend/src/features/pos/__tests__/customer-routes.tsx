import { Route, Routes } from 'react-router-dom';
import { renderWithAuth } from '../../../test/auth';
import { CustomerPage } from '../pay/CustomerPage';
import { CustomersPage } from '../pay/CustomersPage';

/** The Customers list and one customer's page behind it (CRM-1), as in App.tsx. */
export const renderCustomers = (options: Parameters<typeof renderWithAuth>[1]) =>
  renderWithAuth(
    <Routes>
      <Route path="/pos/customers" element={<CustomersPage />} />
      <Route path="/pos/customers/:id" element={<CustomerPage />} />
    </Routes>,
    { route: '/pos/customers', ...options },
  );
