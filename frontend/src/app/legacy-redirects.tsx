import { Navigate, useLocation } from 'react-router-dom';

/** Mahir 5.4: `/stock/batches` (old ledger links) opens Production with the same query (`?kitchen=&date=&batch=`). */
export function BatchesRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/stock/production${search}`} replace />;
}
