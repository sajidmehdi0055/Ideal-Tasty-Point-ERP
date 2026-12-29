import { useEffect, useState } from 'react';
import { listItemCategories } from '../../catalog-settings/categories/api';
import { listLocations } from '../api';
import type { StockLocation } from '../types';

/** A filter's choices, read once; a list that cannot be read stays empty ("Sab"), the report shows its own errors. */
function useList<Row>(read: () => Promise<Row[]>): Row[] {
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    let ignore = false;
    read().then(answer => { if (!ignore) setRows(answer); }, () => {});
    return () => {
      ignore = true;
    };
  }, [read]);
  return rows;
}
const readLocations = (): Promise<StockLocation[]> => listLocations();
const readCategories = (): Promise<{ id: string; name: string }[]> => listItemCategories();

export const useLocations = () => useList(readLocations);
export const useItemCategories = () => useList(readCategories);
