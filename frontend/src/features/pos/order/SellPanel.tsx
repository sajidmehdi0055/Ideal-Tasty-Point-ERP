import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { SearchField } from '../../../design-system/components';
import { getLocalStorage, safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';
import { formatMoney } from '../money';
import type { SellingItem, SellingMenu } from '../types';
import { fromPrice } from './cart';
import { Urdu } from './shared';
import { CategoryColorMark } from '../category-colors';
import { isOutsideTiming, timingWindow, type LocalClock } from '../timing';

/**
 * Left and centre of the Counter (docs/engineering/pos-2-contract.md 11.2):
 * the menu's categories and item tiles (name, Urdu name, "from" price; ≥ 64 px
 * high; Counter v2: a 4-column grid). Mahir slice 1.1: the toolbar ("ALL", the
 * Categories switch that hides the 190 px column so the grid widens, the
 * search) and larger tiles (130 px) as in the approved design. The search box looks across all the
 * categories of the cached menu locally — no request. Keyboard:
 * "/" focuses the search, Enter in the search picks the first match.
 * Mahir 3.4 (D-5): a tile outside its timing (on the Counter's server clock,
 * re-rendered every minute by the page) is greyed "Abhi nahi · 07:00–11:30";
 * only a holder of `menu.availability` can still tap it (the page asks first).
 */
export function SellPanel({
  menu,
  onPick,
  clock = null,
  canSellOutside = false,
}: {
  menu: SellingMenu;
  onPick: (item: SellingItem) => void;
  clock?: LocalClock | null;
  canSellOutside?: boolean;
}) {
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [showCategories, setShowCategories] = useShowCategories();
  const categories = menu.categories.filter(category => category.items.length > 0);
  const activeCategory = categories.find(category => category.id === categoryId) ?? categories[0] ?? null;

  // Without the categories column every item shows (the grid is the whole menu); the search still narrows it.
  const items = searchMenu(menu, search, showCategories ? (activeCategory?.items ?? []) : everyItem(menu));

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
    <div className="flex min-h-0 gap-3.5 max-sm:flex-col">
      {showCategories ? (
        <nav aria-label="Menu categories" className="flex w-[190px] shrink-0 flex-col gap-1.5 overflow-y-auto max-sm:w-full max-sm:flex-row max-sm:overflow-x-auto max-sm:pb-2">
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
                className={`pos-3d flex min-h-12 items-center gap-3 rounded-[12px] max-sm:shrink-0 border px-3.5 py-1.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                  selected ? 'border-action bg-action text-on-action' : 'border-line bg-canvas text-ink hover:bg-canvas-hover'
                }`}
              >
                <span className="min-w-0 flex-1">
                  {/* Mahir 3.1 (D-6): the category's colour as a small mark (none without a colour). */}
                  <span className="flex items-center gap-2">
                    <CategoryColorMark color={category.color} className="h-3 w-3" />
                    <span className="block text-[15px] font-semibold leading-tight">{category.name}</span>
                  </span>
                  <Urdu className="block text-[13px] font-normal">{category.name_ur}</Urdu>
                </span>
                <span className={`text-[14px] font-semibold tabular-nums ${selected ? '' : 'text-ink-secondary'}`}>{category.items.length}</span>
              </button>
            );
          })}
        </nav>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <b className="text-[15px] tracking-[.05em] text-ink-secondary">ALL</b>
          <button
            type="button"
            role="switch"
            aria-checked={showCategories}
            onClick={() => setShowCategories(!showCategories)}
            className="inline-flex min-h-10 items-center gap-2.5 rounded-full border border-line bg-canvas py-0 pl-1.5 pr-3 text-[15px] font-semibold text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            <span aria-hidden="true" className={`relative h-6 w-11 rounded-full transition-colors ${showCategories ? 'bg-action' : 'bg-line-strong'}`}>
              <span className={`absolute top-[3px] h-[18px] w-[18px] rounded-full bg-white transition-all ${showCategories ? 'left-[23px]' : 'left-[3px]'}`} />
            </span>
            Categories
          </button>
          <SearchField
            ref={searchRef}
            label="Search the menu"
            placeholder="Search the menu (press /)"
            value={search}
            onChange={event => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            onKeyDown={onSearchKey}
            shortcutHint="/"
            className="min-w-[230px] flex-1 max-sm:min-w-0 max-sm:basis-full"
          />
        </div>
        {search.trim() ? (
          <p className="text-[13px] text-ink-secondary" data-testid="search-count">
            Search: {items.length} {items.length === 1 ? 'item' : 'items'} found
          </p>
        ) : null}
        {items.length === 0 ? (
          <p className="rounded-control border border-dashed border-line p-6 text-center text-[13.5px] text-ink-muted">
            {search.trim() ? `Nothing on the menu matches “${search.trim()}”.` : 'This category has nothing to sell now.'}
          </p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-start gap-3" aria-label="Menu items">
            {items.map(item => {
              const price = fromPrice(item);
              const outside = isOutsideTiming(item.timing, clock) ? item.timing! : null;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onPick(item)}
                    disabled={outside !== null && !canSellOutside}
                    data-testid={`tile-${item.id}`}
                    data-outside={outside ? 'true' : undefined}
                    title={outside ? (canSellOutside ? 'Time se bahar — tap karke phir bhi bech sakte hain' : 'Is waqt nahi bikta') : undefined}
                    className={`pos-3d flex min-h-[108px] w-full flex-col overflow-hidden rounded-card border border-line text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                      outside ? 'bg-canvas-sunken text-ink-muted disabled:cursor-not-allowed' : 'bg-canvas text-ink hover:bg-canvas-hover'
                    }`}
                  >
                    <span className="flex flex-1 flex-col gap-0.5 px-3 pb-1.5 pt-2.5">
                      <span className="text-[16px] font-bold leading-[1.25]">{item.name}</span>
                      <Urdu className="text-[14px] leading-snug text-ink-secondary">{item.name_ur}</Urdu>
                      {item.kind === 'DEAL' ? <span className="self-start rounded-full bg-info-50 px-2 text-[11px] font-semibold text-info-700">Deal</span> : null}
                      {outside ? (
                        <span className="text-[13px] font-semibold text-ink-secondary" data-testid="tile-outside">
                          Abhi nahi · {timingWindow(outside)}
                        </span>
                      ) : null}
                    </span>
                    <span className={`flex flex-col items-end self-stretch whitespace-nowrap px-3 py-1.5 text-[17px] font-extrabold leading-tight tabular-nums ${outside ? '' : 'bg-canvas-hover'}`}>
                      {price && item.sizes.length > 1 ? <span className="text-[12px] font-semibold text-ink-secondary">from</span> : null}
                      {price ? formatMoney(price) : ''}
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

/** The Categories switch, remembered per device (contract Must 2): a UI convenience only, never a server setting. */
export const SHOW_CATEGORIES_KEY = 'pos.show_categories';

function useShowCategories(): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState(() => {
    const storage = getLocalStorage();
    return (storage ? safeStorageGet(storage, SHOW_CATEGORIES_KEY) : null) !== 'false';
  });
  const change = useCallback((next: boolean) => {
    const storage = getLocalStorage();
    if (storage) safeStorageSet(storage, SHOW_CATEGORIES_KEY, String(next));
    setShow(next);
  }, []);
  return [show, change];
}

/** Every item of the menu once, in menu order (an item may sit in more than one category). */
function everyItem(menu: SellingMenu): SellingItem[] {
  const seen = new Set<string>();
  const all: SellingItem[] = [];
  for (const category of menu.categories) {
    for (const item of category.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      all.push(item);
    }
  }
  return all;
}

/** Items of the category, or — with a search text — every item whose name, Urdu name or code contains it. */
function searchMenu(menu: SellingMenu, search: string, categoryItems: SellingItem[]): SellingItem[] {
  const needle = search.trim().toLowerCase();
  if (needle === '') return categoryItems;
  return everyItem(menu).filter(item => [item.name, item.name_ur ?? '', item.code ?? ''].join(' ').toLowerCase().includes(needle));
}
