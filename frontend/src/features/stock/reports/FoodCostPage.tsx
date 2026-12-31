import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Badge, Checkbox, EmptyState, ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select, type BadgeTone } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatQuantity, plural } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { ORDER_TYPE_LABELS } from '../../pos/order-types';
import { downloadFoodCostCsv, getFoodCost } from './api';
import { useMenuOptions } from './menu-options';
import { describeReportError, FOOD_COST_PATH, FOOD_COST_TARGETS_PATH, formatSignedMoney, PrintTable, ReportActions, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type { FoodCostFilters, FoodCostIngredient, FoodCostPriceType, FoodCostReport, FoodCostRow, FoodCostState } from './types';

/**
 * Food cost `/stock/reports/food-cost` (Mahir 6.5, docs/engineering/mahir-6.5-food-cost-contract.md 5, 7): every food item and size with
 * its price, the cost of its recipe at today's average rates, food cost %, the target of its department, margin and the cost at the newest
 * purchase rate (`purchase.view`); optionally its ingredients (`recipe.view`). `item.cost.view`. All figures come from the server.
 */
export function FoodCostPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(FOOD_COST_PATH)) {
    return <NoAccessState title="You don't have access to Food cost" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <FoodCostScreen />;
}

const SEARCH_DEBOUNCE_MS = 300;
const PRICE_TYPES: FoodCostPriceType[] = ['DINE_IN', 'DELIVERY', 'TAKEAWAY'];
const SHOW = [
  { value: 'ALL', label: 'Sab items' },
  { value: 'ABOVE', label: 'Sirf target se upar' },
  { value: 'NO_RECIPE', label: 'Recipe nahi' },
] as const;
type Show = (typeof SHOW)[number]['value'];

const STATE: Record<FoodCostState, { label: string; tone: BadgeTone }> = {
  OK: { label: 'Theek', tone: 'info' },
  ABOVE: { label: 'Target se upar', tone: 'warning' },
  NO_RECIPE: { label: 'Recipe nahi', tone: 'neutral' },
  NO_RATE: { label: 'Rate nahi', tone: 'neutral' },
  NO_PRICE: { label: 'Price nahi', tone: 'neutral' },
  /** PKQ-183: no target, no colour. */
  NO_TARGET: { label: 'Target nahi', tone: 'neutral' },
};

/** "Pizza · Medium"; "Zinger burger" when "Regular" is its only size on the menu. Beside other sizes "Regular" is named, also when a filter hides them. */
const dish = (row: FoodCostRow) => (row.only_size && row.size_name === 'Regular' ? row.item_name : `${row.item_name} · ${row.size_name}`);
/** Non-breaking spaces: ordinary leading spaces do not show in print. */
const PRINT_INDENT = '\u00a0'.repeat(6);
const noRateText = (row: FoodCostRow) => `${row.lines_without_rate} ${row.lines_without_rate === 1 ? 'cheez' : 'cheezon'} ka rate nahi`;
const FALLBACK_NOTE = '* = yeh cheez kabhi khareedi nahi gayi, aaj ka rate laga.';
const rupees = (value: string | null | undefined) => (value ? formatSignedMoney(value) : '–');
const percent = (value: string | null) => (value === null ? '–' : `${value}%`);
/** "30.0" → "30%", "30.5" → "30.5%". */
/** Mahir 11.3 (PKQ-213): the tax is inside the prices, so the % is of less than the menu price. */
const priceBeforeTax = (row: FoodCostRow) => row.price_before_tax ?? row.price;
const taxInPrices = (rows: readonly FoodCostRow[]) => rows.some(row => priceBeforeTax(row) !== row.price);
const BEFORE_TAX = 'Price (tax ke baghair)';
const targetText = (value: string | null) => percent(value === null ? null : value.replace(/\.0$/, ''));

/** "Mozzarella cheese: 0.12 × Rs 1,480"; what is special about the rate stands after it. */
export function ingredientLabel(line: FoodCostIngredient): string {
  const name = `${line.item_name}${line.is_batch ? ' (batch)' : ''}: ${formatQuantity(line.quantity).text} ×`;
  if (line.rate === null) return `${name} rate nahi`;
  const note = line.is_batch && line.rate_source !== 'BATCH_RECIPE' ? ' (item ka apna rate, batch recipe se nahi)' : '';
  return `${name} Rs ${formatQuantity(line.rate).text}${note}`;
}
const lastLineText = (line: FoodCostIngredient) => `${rupees(line.last_line_cost)}${line.last_is_fallback ? '*' : ''}`;

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: FoodCostReport };

function FoodCostScreen() {
  const can = useCan();
  const withLast = can('purchase.view');
  const mayShowIngredients = can('recipe.view');
  const [priceType, setPriceType] = useState<FoodCostPriceType>('DINE_IN');
  const [departmentId, setDepartmentId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [show, setShow] = useState<Show>('ALL');
  // Mahir 8.7: Menu engineering opens this page at one item.
  const { search: address } = useLocation();
  const [search, setSearch] = useState(() => (new URLSearchParams(address).get('search') ?? '').slice(0, 100));
  const [withIngredients, setWithIngredients] = useState(false);
  const departments = useMenuOptions('departments');
  const categories = useMenuOptions('categories');
  const [answer, setAnswer] = useState<{ key: string; load: Load } | null>(null);
  const [token, setToken] = useState(0);
  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);

  const filters = useMemo<FoodCostFilters>(
    () => ({
      price_type: priceType,
      department_id: departmentId || undefined,
      category_id: categoryId || undefined,
      search: typed || undefined,
      show: show === 'ALL' ? undefined : show,
      with_ingredients: withIngredients ? 'true' : undefined,
    }),
    [priceType, departmentId, categoryId, typed, show, withIngredients],
  );
  const key = JSON.stringify(filters);

  useEffect(() => {
    let ignore = false;
    getFoodCost(JSON.parse(key) as FoodCostFilters).then(
      report => {
        if (!ignore) setAnswer({ key, load: { status: 'live', report } });
      },
      (error: unknown) => {
        if (!ignore) setAnswer({ key, load: { status: 'error', message: describeReportError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token]);

  const load: Load = answer && answer.key === key ? answer.load : { status: 'loading' };
  const live = load.status === 'live' ? load : null;

  let body: ReactNode;
  if (load.status === 'loading') body = <LoadingState label="Loading food cost…" rows={6} />;
  else if (load.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load food cost"
        message={load.message}
        onRetry={() => {
          setAnswer(null);
          setToken(value => value + 1);
        }}
      />
    );
  } else {
    body = (
      <>
        <Cards report={load.report} />
        {load.report.rows.length === 0 ? (
          <EmptyState title="Koi food item nahi mila" message="Filter badlen." />
        ) : (
          <FoodCostTable report={load.report} withLast={withLast} />
        )}
      </>
    );
  }

  type PrintRow = { row: FoodCostRow; line?: FoodCostIngredient };
  const printRows: PrintRow[] = live ? live.report.rows.flatMap(row => [{ row }, ...(row.ingredients ?? []).map(line => ({ row, line }))]) : [];
  const dishOnly = (text: (row: FoodCostRow) => string) => (entry: PrintRow) => (entry.line ? '' : text(entry.row));
  const printColumns: PrintColumn<PrintRow>[] = [
    { label: 'Food item', text: entry => (entry.line ? `${PRINT_INDENT}${ingredientLabel(entry.line)}` : dish(entry.row)) },
    { label: 'Department', text: dishOnly(row => row.department_name) },
    { label: 'Price (Rs)', numeric: true, text: dishOnly(row => rupees(row.price)) },
    ...(live && taxInPrices(live.report.rows) ? [{ label: BEFORE_TAX, numeric: true, text: dishOnly(row => rupees(priceBeforeTax(row))) }] : []),
    { label: 'Recipe cost (Rs)', numeric: true, text: entry => rupees(entry.line ? entry.line.line_cost : entry.row.recipe_cost) },
    { label: 'Food cost %', numeric: true, text: dishOnly(row => percent(row.food_cost_pct)) },
    { label: 'Target %', numeric: true, text: dishOnly(row => targetText(row.target_pct)) },
    { label: 'Margin (Rs)', numeric: true, text: dishOnly(row => rupees(row.margin)) },
    ...(withLast ? [{ label: 'Aakhri khareed par (Rs)', numeric: true, text: (entry: PrintRow) => (entry.line ? lastLineText(entry.line) : rupees(entry.row.last_cost)) }] : []),
    { label: 'Haal', text: dishOnly(row => (row.state === 'NO_RATE' ? noRateText(row) : STATE[row.state].label)) },
  ];
  const labelOf = (options: { value: string; label: string }[], value: string, all: string) => options.find(option => option.value === value)?.label ?? all;

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Food cost" description="Har dish ki recipe ka cost aaj ke average rate se, us ki price ke muqable mein." />
        <div className="flex flex-wrap gap-2">
          <Link
            to={FOOD_COST_TARGETS_PATH}
            className="inline-flex h-8 items-center rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-semibold text-ink hover:bg-canvas-hover"
          >
            Target %
          </Link>
          <ReportActions
            disabled={!live || live.report.rows.length === 0}
            download={() => downloadFoodCostCsv(filters)}
            print={{
              title: 'Food cost',
              about: [
                `Price: ${ORDER_TYPE_LABELS[priceType]}`,
                labelOf(departments, departmentId, 'Sab departments'),
                labelOf(categories, categoryId, 'Sab categories'),
                labelOf([...SHOW], show, ''),
                ...(typed ? [`“${typed}”`] : []),
              ].join(' · '),
              table: live ? (
                <>
                  <PrintTable label="Food cost print" columns={printColumns} rows={printRows} />
                  {printRows.some(entry => entry.line?.last_is_fallback) ? <p>{FALLBACK_NOTE}</p> : null}
                </>
              ) : null,
            }}
          />
        </div>
      </div>
      <section aria-label="Filters" className="flex flex-col gap-3.5 rounded-card border border-line bg-canvas px-4 py-4 shadow-card">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] items-end gap-3.5">
          <Select
            label="Price"
            value={priceType}
            options={PRICE_TYPES.map(type => ({ value: type, label: ORDER_TYPE_LABELS[type] }))}
            onChange={event => setPriceType(event.target.value as FoodCostPriceType)}
          />
          {departments.length > 0 ? (
            <Select label="Department" value={departmentId} options={[{ value: '', label: 'Sab' }, ...departments]} onChange={event => setDepartmentId(event.target.value)} />
          ) : null}
          {categories.length > 0 ? (
            <Select label="Category" value={categoryId} options={[{ value: '', label: 'Sab' }, ...categories]} onChange={event => setCategoryId(event.target.value)} />
          ) : null}
          <Select label="Dikhao" value={show} options={[...SHOW]} onChange={event => setShow(event.target.value as Show)} />
          <Input label="Food item" type="search" placeholder="Naam ya code" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        {mayShowIngredients ? <Checkbox label="Har item ke neeche ingredients dikhao" checked={withIngredients} onChange={setWithIngredients} /> : null}
      </section>
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        Recipe cost = recipe ki har cheez × aaj ka average rate (average na ho to item ki default price). Batch ki cheez ka rate us ki batch recipe se. Food
        cost % = recipe cost ÷ price. Margin = price − recipe cost.{live && taxInPrices(live.report.rows) ? ' Dono tax ke baghair wali price se.' : ''} Price menu ki price hai; delivery app ka commission nahi ghataya. Kisi ek cheez ka bhi rate
        na ho to cost nahi dikhaya jata.
        {withLast ? ` “Aakhri khareed par” = wahi recipe sab se nayi khareed ke rate se; ${FALLBACK_NOTE}` : ''} Recipe
        ki screen aakhri khareed ka rate dikhati hai, is liye wahan cost alag ho sakta hai. Deals aur add-ons is report mein nahi.
      </p>
    </div>
  );
}

function Cards({ report }: { report: FoodCostReport }) {
  const { average_pct, averaged, above, no_recipe, no_rate } = report.summary;
  const cards: { id: string; label: string; value: string; note: string }[] = [
    { id: 'average', label: 'Ausat food cost', value: percent(average_pct), note: average_pct === null ? 'Kisi item ka food cost maloom nahi' : `Recipe wale ${plural(averaged, 'item', 'items')} ka seedha ausat` },
    { id: 'above', label: 'Target se upar', value: String(above), note: `${above === 1 ? 'item' : 'items'}, apne department ke target se` },
    {
      id: 'no-recipe',
      label: 'Recipe nahi',
      value: String(no_recipe),
      note: `${no_recipe === 1 ? 'item' : 'items'} ka cost maloom nahi${no_rate > 0 ? ` · + ${no_rate} mein rate nahi` : ''}`,
    },
  ];
  return (
    <section aria-label="Khulasa" className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3.5">
      {cards.map(card => (
        <div key={card.id} data-testid={`food-card-${card.id}`} className="flex min-w-0 flex-col gap-0.5 rounded-card border border-line bg-canvas px-[18px] py-4 shadow-card">
          <span className="text-[12.5px] font-semibold text-ink-muted">{card.label}</span>
          <span className="text-[26px] font-extrabold tabular-nums text-ink">{card.value}</span>
          <span className="text-xs text-ink-muted">{card.note}</span>
        </div>
      ))}
    </section>
  );
}

function FoodCostTable({ report, withLast }: { report: FoodCostReport; withLast: boolean }) {
  const beforeTax = taxInPrices(report.rows);
  const head = 'border-b border-line bg-canvas-sunken px-3 py-2 align-bottom text-[11.5px] font-semibold text-ink-muted';
  const cell = 'border-b border-line px-3 py-2.5';
  const figure = `${cell} text-right`;
  const sub = 'border-b border-line bg-canvas-sunken px-3 py-1.5 text-right text-[12.5px] text-ink-secondary';
  return (
    <section aria-label="Food cost list" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="max-h-[max(360px,calc(100dvh-260px))] overflow-auto rounded-card">
        <table className="w-full min-w-[1080px] border-separate border-spacing-0 text-[13px] tabular-nums" aria-label="Food cost">
          <thead className="sticky top-0 z-10">
            <tr>
              <th scope="col" className={`${head} sticky left-0 z-20 text-left`}>
                Food item
              </th>
              <th scope="col" className={`${head} text-left`}>
                Department
              </th>
              {['Price (Rs)', ...(beforeTax ? [BEFORE_TAX] : []), 'Recipe cost (Rs)', 'Food cost %', 'Target %', 'Margin (Rs)', ...(withLast ? ['Aakhri khareed par (Rs)'] : [])].map(label => (
                <th key={label} scope="col" className={`${head} text-right`}>
                  {label}
                </th>
              ))}
              <th scope="col" className={`${head} text-left`}>
                Haal
              </th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map(row => (
              <Fragment key={row.menu_item_size_id}>
                <tr data-testid={`food-${row.menu_item_size_id}`} className="hover:bg-canvas-hover">
                  <th scope="row" className="sticky left-0 border-b border-line bg-canvas px-3 py-2.5 text-left font-bold text-ink">
                    <span className="block max-w-[280px]">{dish(row)}</span>
                  </th>
                  <td className={cell}>{row.department_name}</td>
                  <td className={figure}>{rupees(row.price)}</td>
                  {beforeTax ? <td className={figure}>{rupees(priceBeforeTax(row))}</td> : null}
                  <td className={figure}>{rupees(row.recipe_cost)}</td>
                  <td className={`${figure} font-extrabold`}>{percent(row.food_cost_pct)}</td>
                  <td className={figure}>{targetText(row.target_pct)}</td>
                  <td className={`${figure} ${row.margin?.startsWith('-') ? 'font-bold text-danger-700' : ''}`}>{rupees(row.margin)}</td>
                  {withLast ? <td className={figure}>{rupees(row.last_cost)}</td> : null}
                  <td className={cell}>
                    <Badge tone={STATE[row.state].tone}>{STATE[row.state].label}</Badge>
                    {row.state === 'NO_RATE' ? (
                      <span className="mt-0.5 block text-[11.5px] text-ink-muted">
                        {noRateText(row)}
                      </span>
                    ) : null}
                  </td>
                </tr>
                {(row.ingredients ?? []).map(line => (
                  <tr key={line.item_id} data-testid={`food-line-${row.menu_item_size_id}-${line.item_id}`}>
                    <th scope="row" className="sticky left-0 border-b border-line bg-canvas-sunken py-1.5 pl-8 pr-3 text-left text-[12.5px] font-medium text-ink-secondary">
                      {ingredientLabel(line)}
                    </th>
                    <td className={sub} />
                    <td className={sub} />
                    {beforeTax ? <td className={sub} /> : null}
                    <td className={sub}>{rupees(line.line_cost)}</td>
                    <td className={sub} />
                    <td className={sub} />
                    <td className={sub} />
                    {withLast ? (
                      <td className={sub} title={line.last_is_fallback ? 'Kabhi khareedi nahi gayi: aaj ka rate' : undefined}>
                        {lastLineText(line)}
                      </td>
                    ) : null}
                    <td className={sub} />
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
