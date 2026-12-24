import { useEffect, useState } from 'react';
import { useCan } from '../../../lib/auth';
import { listCategories, listPlaces } from '../../pos/api';

export interface MenuOption {
  value: string;
  label: string;
}

/**
 * The POS departments or menu categories as options of a report filter. The lists need `menu.view` or `pos.setup`, as on the Recipe
 * list; without it, or when the list cannot be read, it is empty and the screen hides that select.
 */
export function useMenuOptions(kind: 'departments' | 'categories'): MenuOption[] {
  const can = useCan();
  const mayList = can('menu.view') || can('pos.setup');
  const [options, setOptions] = useState<MenuOption[]>([]);
  useEffect(() => {
    if (!mayList) return undefined;
    let ignore = false;
    const pages = kind === 'departments' ? listPlaces('departments', { limit: 100 }) : listCategories({ limit: 100 });
    pages.then(
      page => {
        if (!ignore) setOptions(page.rows.map(row => ({ value: row.id, label: row.name })));
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [mayList, kind]);
  return options;
}
