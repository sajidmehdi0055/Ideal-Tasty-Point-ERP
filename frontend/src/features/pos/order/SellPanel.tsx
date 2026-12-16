import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { SearchField } from '../../../design-system/components';
import { formatMoney } from '../money';
import type { SellingItem, SellingMenu } from '../types';
import { fromPrice } from './cart';
import { Urdu } from './shared';

/**
 * Left and centre of the Counter (docs/engineering/pos-2-contract.md 11.2):
 * the menu's categories and item tiles (name, Urdu name, "from" price; ≥ 64 px
 * high; Counter v2: a 4-column grid). The search box looks across all the
 * categories of the cached menu locally — no request. Keyboard:
 * "/" focuses the search, Enter in the search picks the first match.
 */
export function SellPanel({ menu, onPick }: { menu: SellingMenu; onPick: (item: SellingItem) => void }) {
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const categories = menu.categories.filter(category => category.items.length > 0);
  const activeCategory = categories.find(category => category.id === categoryId) ?? categories[0] ?? null;

  const items = searchMenu(menu, search, activeCategory?.items ?? []);


  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' && items[0]) {
      event.preventDefault();
      onPick(items[0]);
    }
    if (event.key === 'Escape') setSearch('');
  }

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (event.key === '/' && !typing && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="flex min-h-0 gap-3">
      <nav aria-label="Menu categories" className="flex w-[160px] shrink-0 flex-col gap-1.5 overflow-y-auto">
        {categories.map(category => {
          const selected = search.trim() === '' && category.id === activeCategory?.id;
          return (
            <button
              key={category.id}
              type="button"
              aria-current={selected ? 'true' : undefined}
              onClick={() => {
                setCategoryId(category.id);
                setSearch('');
              }}
              className={`min-h-14 rounded-control border px-3 py-2 text-left text-[14px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                selected ? 'border-action bg-action text-on-action' : 'border-line bg-canvas text-ink hover:bg-canvas-hover'
              }`}
            >
              <span className="block">{category.name}</span>
              <Urdu className="block text-[13px] font-normal">{category.name_ur}</Urdu>
            </button>
          );
        })}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <SearchField
          ref={searchRef}
          label="Search the menu"
          placeholder="Search the menu (press /)"
          value={search}
          onChange={event => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          onKeyDown={onSearchKey}
          shortcutHint="/"
        />
        {search.trim() ? (
          <p className="text-[12.5px] text-ink-secondary" data-testid="search-count">
            Search: {items.length} {items.length === 1 ? 'item' : 'items'} found
          </p>
        ) : null}
        {items.length === 0 ? (
          <p className="rounded-control border border-dashed border-line p-6 text-center text-[13.5px] text-ink-muted">
            {search.trim() ? `Nothing on the menu matches “${search.trim()}”.` : 'This category has nothing to sell now.'}
          </p>
        ) : (
          <ul className="grid grid-cols-4 gap-2" aria-label="Menu items">
            {items.map(item => {
              const price = fromPrice(item);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onPick(item)}
                    data-testid={`tile-${item.id}`}
                    className="flex min-h-16 w-full flex-col justify-between gap-1 rounded-card border border-line bg-canvas p-3 text-left shadow-card hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <span className="text-[14.5px] font-bold leading-snug text-ink">{item.name}</span>
                    <Urdu className="text-[15px] leading-snug text-ink-secondary">{item.name_ur}</Urdu>
                    <span className="flex items-center justify-between gap-1 text-[13px] tabular-nums text-ink-secondary">
                      <span>{price ? `${item.sizes.length > 1 ? 'from ' : ''}${formatMoney(price)}` : ''}</span>
                      {item.kind === 'DEAL' ? <span className="rounded-full bg-info-50 px-2 text-[11px] font-semibold text-info-700">Deal</span> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Items of the category, or — with a search text — every item whose name, Urdu name or code contains it. */
function searchMenu(menu: SellingMenu, search: string, categoryItems: SellingItem[]): SellingItem[] {
  const needle = search.trim().toLowerCase();
  if (needle === '') return categoryItems;
  const seen = new Set<string>();
  const found: SellingItem[] = [];
  for (const category of menu.categories) {
    for (const item of category.items) {
      if (seen.has(item.id)) continue;
      const haystack = [item.name, item.name_ur ?? '', item.code ?? ''].join(' ').toLowerCase();
      if (haystack.includes(needle)) {
        seen.add(item.id);
        found.push(item);
      }
    }
  }
  return found;
}
