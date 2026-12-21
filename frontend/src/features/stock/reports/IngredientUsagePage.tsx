import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Checkbox, EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatQuantity, formatTime, isValidCalendarDate, karachiToday, plural, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listItemCategories } from '../../catalog-settings/categories/api';
import type { OrderType } from '../../pos/order-types';
import { orderTypesText } from '../../recipes/line-order-types';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import type { StockLocation } from '../types';
import { downloadIngredientUsageCsv, getIngredientUsage } from './api';
import { periodDays, PERIODS, type Period } from './periods';
import { describeReportError, formatSignedMoney, INGREDIENT_USAGE_PATH, PrintTable, ReportActions, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type { IngredientUsageDish, IngredientUsageFilters, IngredientUsageReport, IngredientUsageRow } from './types';

/**
 * Ingredient usage `/stock/reports/ingredient-usage` (Mahir 6.4, docs/engineering/mahir-6.4-ingredient-usage-contract.md U-1..U-7):
 * per ingredient at one kitchen (or every kitchen) what came in, what the recipes of the dishes made took, what was wasted, the
 * count and hand differences, and what is left over or short; optionally the dishes under each ingredient. `stock.view` and
 * `item.cost.view`. All figures and totals come from the server.
 */
export function IngredientUsagePage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(INGREDIENT_USAGE_PATH)) {
    return <NoAccessState title="You don't have access to Ingredient usage" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <IngredientUsageScreen />;
}

const SEARCH_DEBOUNCE_MS = 300;
/** Contract 6 fallback (the server's INGREDIENT_DISHES_MAX_DAYS). */
const DISHES_MAX_DAYS = 31;

const quantityText = (value: string, zeroAsDash = true) => (zeroAsDash && Number(value) === 0 ? '–' : formatQuantity(value).text);
const moneyText = (value: string | null, zeroAsDash = true) => (value === null ? '–' : zeroAsDash && Number(value) === 0 ? '–' : formatSignedMoney(value));

/** "Pizza · Large (Delivery, Takeaway): 115 bike × 0.24 kg"; the production row "Batch banane mein". */
export function dishLabel(dish: IngredientUsageDish, unit: string): string {
  if (dish.target_kind === 'PRODUCTION') return 'Batch banane mein';
  const name = [dish.item_name ?? 'Purani dish', dish.size_name].filter(Boolean).join(' · ');
  const types = dish.order_types ? ` (${orderTypesText(dish.order_types as OrderType[])})` : '';
  return `${name}${types}: ${formatQuantity(dish.sold ?? '0').text} bike × ${formatQuantity(dish.per_unit ?? '0').text} ${unitLabel(unit)}`;
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: IngredientUsageReport; readAt: string };

function IngredientUsageScreen() {
  const can = useCan();
  const today = karachiToday();
  const [period, setPeriod] = useState<Period>('THIS_MONTH');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [locationId, setLocationId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [search, setSearch] = useState('');
  const [onlyShort, setOnlyShort] = useState(false);
  const [withDishes, setWithDishes] = useState(false);
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [answer, setAnswer] = useState<{ key: string; load: Load } | null>(null);
  const [token, setToken] = useState(0);
  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);

  const days = period === 'CUSTOM' ? { from, to } : periodDays(period, today);
  const rangeError =
    period !== 'CUSTOM'
      ? undefined
      : !isValidCalendarDate(from) || !isValidCalendarDate(to)
        ? 'Dono din chunen.'
        : from > to
          ? 'Pehla din aakhri din ke baad nahi ho sakta.'
          : to > today
            ? 'Aane wala din nahi ho sakta.'
            : (Date.parse(to) - Date.parse(from)) / 86_400_000 >= 366
              ? 'Zyada se zyada 366 din.'
              : undefined;
  // Contract 6: dish rows for at most 31 days (speed); the server refuses more.
  const dishesError =
    withDishes && !rangeError && (Date.parse(days.to) - Date.parse(days.from)) / 86_400_000 >= DISHES_MAX_DAYS
      ? `Dishes ke saath zyada se zyada ${DISHES_MAX_DAYS} din. Chhota arsa chunen ya dishes band karen.`
      : undefined;
  const blocked = rangeError ?? dishesError;
  const filters = useMemo<IngredientUsageFilters>(
    () => ({
      date_from: days.from,
      date_to: days.to,
      location_id: locationId || undefined,
      category_id: categoryId || undefined,
      search: typed || undefined,
      only_short: onlyShort ? 'true' : undefined,
      with_dishes: withDishes ? 'true' : undefined,
    }),
    [days.from, days.to, locationId, categoryId, typed, onlyShort, withDishes],
  );
  const key = JSON.stringify(filters);

  useEffect(() => {
    let ignore = false;
    // A filter list that cannot be read stays at "all"; the report shows its own errors.
    listLocations().then(rows => { if (!ignore) setLocations(rows); }, () => {});
    listItemCategories().then(rows => { if (!ignore) setCategories(rows); }, () => {});
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (blocked) return undefined;
    let ignore = false;
    getIngredientUsage(JSON.parse(key) as IngredientUsageFilters).then(
      value => {
        if (!ignore) setAnswer({ key, load: { status: 'live', report: value, readAt: new Date().toISOString() } });
      },
      (error: unknown) => {
        if (!ignore) setAnswer({ key, load: { status: 'error', message: describeReportError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token, blocked]);

  function choosePeriod(next: Period) {
    if (next === 'CUSTOM' && period !== 'CUSTOM') {
      setFrom(days.from);
      setTo(days.to);
    }
    setPeriod(next);
  }

  const kitchens = locations.filter(location => location.location_type === 'KITCHEN');
  const load: Load = answer && answer.key === key && !blocked ? answer.load : { status: 'loading' };
  const live = load.status === 'live' ? load : null;
  const placeName = kitchens.find(location => location.id === locationId)?.name ?? 'Sab kitchens';
  const rangeText = rangeError ? '' : `${formatDate(`${days.from}T12:00:00+05:00`)} – ${formatDate(`${days.to}T12:00:00+05:00`)}`;

  let body: ReactNode;
  if (blocked) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading ingredient usage…" rows={6} />;
  else if (load.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load ingredient usage"
        message={load.message}
        onRetry={() => {
          setAnswer(null);
          setToken(value => value + 1);
        }}
      />
    );
  } else if (load.report.rows.length === 0) {
    body = <EmptyState title="Is arse mein is kitchen mein kuch nahi hua" message="Tareekh, kitchen ya filter badlen." />;
  } else {
    body = <UsageTable report={load.report} />;
  }

  type PrintRow = { row: IngredientUsageRow; dish?: IngredientUsageDish };
  const printRows: PrintRow[] = live ? live.report.rows.flatMap(row => [{ row }, ...(row.dishes ?? []).map(dish => ({ row, dish }))]) : [];
  const ingredientOnly = (text: (row: IngredientUsageRow) => string) => (entry: PrintRow) => (entry.dish ? '' : text(entry.row));
  const printColumns: PrintColumn<PrintRow>[] = [
    { label: 'Ingredient', text: entry => (entry.dish ? `   ${dishLabel(entry.dish, entry.row.base_uom)}` : `${entry.row.item_name} (${unitLabel(entry.row.base_uom)})`) },
    { label: 'Kitchen mein aaya', numeric: true, text: ingredientOnly(row => quantityText(row.came_in)) },
    { label: 'Recipe se laga', numeric: true, text: entry => quantityText(entry.dish ? entry.dish.used : entry.row.used) },
    { label: 'Zaya', numeric: true, text: ingredientOnly(row => quantityText(row.wasted)) },
    { label: 'Ginti ka farq', numeric: true, text: ingredientOnly(row => quantityText(row.count_diff)) },
    { label: 'Bacha / kami', numeric: true, text: ingredientOnly(row => quantityText(row.balance, false)) },
    { label: 'Rate (Rs)', numeric: true, text: ingredientOnly(row => (row.unit_cost ? formatQuantity(row.unit_cost).text : 'Rate nahi')) },
    { label: 'Recipe se laga (Rs)', numeric: true, text: entry => moneyText(entry.dish ? entry.dish.used_value : entry.row.used_value) },
    { label: 'Bacha / kami (Rs)', numeric: true, text: ingredientOnly(row => moneyText(row.balance_value, false)) },
  ];
  const printTotal = live ? ['Kul (Rs)', '', '', '', '', '', '', formatSignedMoney(live.report.totals.used_value), formatSignedMoney(live.report.totals.balance_value)] : undefined;

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro
          title="Ingredient usage"
          description={`${placeName}${rangeText ? `, ${rangeText}` : ''}: kitchen mein kitna saamaan aaya, bikne wali dishes ki recipe se kitna laga, aur kitna bacha ya kam hua.`}
        />
        <ReportActions
          disabled={!live || live.report.rows.length === 0}
          download={() => downloadIngredientUsageCsv(filters)}
          print={{
            title: 'Ingredient usage',
            about: [rangeText, placeName, onlyShort ? 'Sirf kami wale' : 'Sab ingredients'].join(' · '),
            table: live ? <PrintTable label="Ingredient usage print" columns={printColumns} rows={printRows} total={printTotal} /> : null,
          }}
        />
      </div>
      <section aria-label="Filters" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
        <div className="flex flex-wrap items-center gap-3">
          <ToolbarSelect label="Period" value={period} options={PERIODS.map(entry => ({ ...entry }))} onChange={choosePeriod} className="w-[160px]" />
          {period === 'CUSTOM' ? (
            <>
              <input type="date" aria-label="From day" value={from} max={today} onChange={event => setFrom(event.target.value)} className={FIELD} />
              <input type="date" aria-label="To day" value={to} max={today} onChange={event => setTo(event.target.value)} className={FIELD} />
            </>
          ) : null}
          <ToolbarSelect
            label="Kitchen"
            value={locationId}
            options={[{ value: '', label: 'Sab kitchens' }, ...kitchens.map(location => ({ value: location.id, label: location.name }))]}
            onChange={setLocationId}
            className="w-[190px]"
          />
          <ToolbarSelect
            label="Category"
            value={categoryId}
            options={[{ value: '', label: 'Category: Sab' }, ...categories.map(category => ({ value: category.id, label: category.name }))]}
            onChange={setCategoryId}
            className="w-[160px]"
          />
          <SearchField label="Search ingredient" placeholder="Naam ya code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-[200px]" />
          <ToolbarSelect
            label="Dikhao"
            value={onlyShort ? 'SHORT' : 'ALL'}
            options={[
              { value: 'ALL', label: 'Sab ingredients' },
              { value: 'SHORT', label: 'Sirf kami wale' },
            ]}
            onChange={value => setOnlyShort(value === 'SHORT')}
            className="w-[170px]"
          />
        </div>
        {blocked ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {blocked}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Checkbox label="Har ingredient ke neeche dishes bhi dikhao" checked={withDishes} onChange={setWithDishes} />
          {live ? (
            <p className="text-[12.5px] text-ink-muted">
              {rangeText}, {formatTime(live.readAt)} par dekha.{' '}
              <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={() => setToken(value => value + 1)}>
                Dobara load
              </button>
            </p>
          ) : null}
        </div>
      </section>
      {live ? (
        <section aria-label="Khulasa" className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
          <Card label="Recipe se laga" value={`Rs ${formatSignedMoney(live.report.totals.used_value)}`} note="Bikne wali dishes ki recipe se (aur batch banane mein)" testId="card-used" />
          <Card label="Bacha / kami" value={`Rs ${formatSignedMoney(live.report.totals.balance_value)}`} note="Kitchen mein aaya − laga − zaya ± ginti" testId="card-balance" />
          <Card
            label="Bina recipe biki dishes"
            value={String(live.report.no_recipe_dishes)}
            testId="card-no-recipe"
            note={
              can('recipe.view') && live.report.no_recipe_dishes > 0 ? (
                <Link to="/stock/recipes?tab=sold" className="font-semibold text-info-700 hover:underline">
                  In ka saamaan hisaab mein nahi — list dekhen
                </Link>
              ) : (
                'In ka saamaan hisaab mein nahi'
              )
            }
          />
        </section>
      ) : null}
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        “Kitchen mein aaya” = is kitchen mein aaya maal (transfer, yahan seedha receive, yahan bana batch) minus jo yahan se wapas ya aage bheja gaya (store,
        doosri kitchen, freezer, supplier ko wapsi); is liye yeh minus bhi ho sakta hai. Sab kitchens ke jor mein kitchens ke aapas ke transfer ek doosre ko
        kaat dete hain. “Recipe se laga” = dish Ready hone par recipe se kata hua saamaan, wapas liya gaya minus (us din jis din wapas hua), aur batch banane
        mein laga saamaan. “Ginti ka farq” = roz ki ginti ka farq (neeche “ginti” mein alag), haath se kiya adjustment aur opening entry. “Bacha / kami” =
        aaya − laga − zaya ± ginti ka farq = is arse mein kitchen ke stock ka asal farq; pichla bacha hua stock is mein shamil nahi, pura hisaab Stock report
        mein dekhen. Dish ke neeche miqdar recipe ke hisaab se baanti gayi hai. Rs = miqdar × aakhri din ke aakhir ka rate (average, warna default price);
        har khana alag round hota hai. Din = calendar ka din.
      </p>
    </div>
  );
}

const FIELD = 'h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';

function Card({ label, value, note, testId }: { label: string; value: string; note: ReactNode; testId: string }) {
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col gap-0.5 rounded-card border border-line bg-canvas px-[18px] py-4 shadow-card">
      <span className="text-[12.5px] font-semibold text-ink-muted">{label}</span>
      <span className="text-[26px] font-extrabold tabular-nums text-ink">{value}</span>
      <span className="text-xs text-ink-muted">{note}</span>
    </div>
  );
}

function UsageTable({ report }: { report: IngredientUsageReport }) {
  const head = 'border-b border-line bg-canvas-sunken px-3 py-2 text-right align-bottom text-[11.5px] font-semibold text-ink-muted';
  const cell = 'border-b border-line px-3 py-2 text-right';
  const sub = 'border-b border-line bg-canvas-sunken px-3 py-1.5 text-right text-[12.5px] text-ink-secondary';
  const { totals } = report;
  return (
    <section aria-label="Ingredient usage list" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[12.5px] text-ink-muted">
        <span>{plural(report.rows.length, 'ingredient', 'ingredients')}</span>
        {totals.no_rate_rows > 0 ? <span>{plural(totals.no_rate_rows, 'item', 'items')} bina rate: Rs mein “–”, kul mein shamil nahi.</span> : null}
      </div>
      <div className="max-h-[max(360px,calc(100dvh-260px))] overflow-auto">
        <table className="w-full min-w-[1000px] border-separate border-spacing-0 text-[13px] tabular-nums" aria-label="Ingredient usage">
          <thead className="sticky top-0 z-10">
            <tr>
              <th scope="col" className={`${head.replace('text-right', 'text-left')} sticky left-0 z-20`}>
                Ingredient
              </th>
              {['Kitchen mein aaya', 'Recipe se laga', 'Zaya', 'Ginti ka farq', 'Bacha / kami', 'Rate (Rs)', 'Recipe se laga (Rs)', 'Bacha / kami (Rs)'].map(label => (
                <th key={label} scope="col" className={head}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.rows.map(row => (
              <Fragment key={row.item_id}>
                <tr data-testid={`usage-${row.item_id}`} className="hover:bg-canvas-hover">
                  <th scope="row" className="sticky left-0 border-b border-line bg-canvas px-3 py-2 text-left font-semibold text-ink">
                    <span className="block max-w-[240px] truncate">{row.item_name}</span>
                    <span className="block text-xs font-medium text-ink-muted">
                      {row.item_code} · {unitLabel(row.base_uom)}
                    </span>
                  </th>
                  <td className={cell}>{quantityText(row.came_in)}</td>
                  <td className={cell}>{quantityText(row.used)}</td>
                  <td className={cell}>{quantityText(row.wasted)}</td>
                  <td className={cell}>
                    {quantityText(row.count_diff)}
                    {Number(row.count_part) !== 0 ? <span className="block text-[11.5px] text-ink-muted">ginti {formatQuantity(row.count_part).text}</span> : null}
                  </td>
                  <td className={`${cell} font-extrabold ${Number(row.balance) < 0 ? 'text-danger-700' : ''}`}>{quantityText(row.balance, false)}</td>
                  <td className={`${cell} text-ink-secondary`}>{row.unit_cost ? formatQuantity(row.unit_cost).text : 'Rate nahi'}</td>
                  <td className={cell}>{moneyText(row.used_value)}</td>
                  <td className={cell}>{moneyText(row.balance_value, false)}</td>
                </tr>
                {(row.dishes ?? []).map((dish, index) => (
                  <tr key={`${row.item_id}:${index}`} data-testid={`dish-${row.item_id}-${index}`}>
                    <th scope="row" className="sticky left-0 border-b border-line bg-canvas-sunken py-1.5 pl-8 pr-3 text-left text-[12.5px] font-medium text-ink-secondary">
                      {dishLabel(dish, row.base_uom)}
                    </th>
                    <td className={sub} />
                    <td className={sub}>{quantityText(dish.used)}</td>
                    <td className={sub} />
                    <td className={sub} />
                    <td className={sub} />
                    <td className={sub} />
                    <td className={sub}>{moneyText(dish.used_value)}</td>
                    <td className={sub} />
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
          <tfoot>
            <tr data-testid="usage-total" className="bg-canvas-sunken font-extrabold">
              <th scope="row" className="sticky left-0 bg-canvas-sunken px-3 py-2 text-left">
                Kul (Rs)
              </th>
              <td colSpan={6} />
              <td className="px-3 py-2 text-right">{formatSignedMoney(totals.used_value)}</td>
              <td className="px-3 py-2 text-right">{formatSignedMoney(totals.balance_value)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
