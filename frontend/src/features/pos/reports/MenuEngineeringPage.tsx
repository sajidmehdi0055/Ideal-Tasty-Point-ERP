import { useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { queryString } from '../../../lib/paging';
import { FOOD_COST_PATH } from '../../stock/reports/shared';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import { fromPaisa, paisaOf } from '../money';
import { GroupGrid, Mark, MarkedLine, sized, Strong, Under } from './cancel-discount-parts';
import { averageText, CategoryNote, DEALS, DEALS_NAME, FilterChoice, labelOf, percent, useOptions, wholePercent } from './item-sales-parts';
import { MenuChart } from './MenuChart';
import type { GroupFilter, MenuCategory, MenuEngineeringFilters, MenuEngineeringReport, MenuGroup, MenuPlace, MenuRow, MenuView } from './menu-engineering-types';
import { downloadMenuEngineeringCsv, getMenuEngineering } from './sales-api';
import { amount, count, isNegative, isZero, spanText } from './sales-format';
import {
  Card, Choice, Kpi, KpiGrid, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, Signed, useDayRange, useFilterAddress, useReport, ViewFilters, type SheetColumn,
} from './sales-parts';

/**
 * Menu engineering `/pos/reports/menu-engineering` (Mahir 8.7, docs/engineering/mahir-8.7-menu-engineering-contract.md; design
 * docs/design/mahir-8.7): how each item sells and earns beside the other items of its category: four groups, one category as a
 * chart, and the whole list. `pos.report.view` with `item.cost.view`. Every figure and group comes from the server.
 */
export function MenuEngineeringPage() {
  const { key, search } = useLocation();
  return (
    <ReportGate title={TITLE} withCost>
      <MenuEngineeringScreen key={key} search={search} />
    </ReportGate>
  );
}

const TITLE = 'Menu engineering';
const PATH = '/pos/reports/menu-engineering';
const VIEWS: { value: MenuView; label: string }[] = [
  { value: 'summary', label: 'Khulasa' },
  { value: 'items', label: 'Items ki list' },
];
const GROUPS: Record<MenuGroup, { label: string; about: string }> = {
  STAR: { label: 'Star', about: 'Zyada bikta hai aur achha kamata hai. Aise hi rakhein.' },
  SELLS: { label: 'Bikta hai, munafa kam', about: 'Zyada bikta hai lekin fi item kam bachta hai. Qeemat ya lagat dekhein.' },
  EARNS: { label: 'Munafa hai, bikta kam', about: 'Achha bachta hai lekin kam bikta hai. Menu mein aage rakhein.' },
  NEITHER: { label: 'Dono kam', about: 'Kam bikta hai aur kam bachta hai. Badlein ya menu se hatane ka sochein.' },
};
const GROUP_KEYS = Object.keys(GROUPS) as MenuGroup[];
const NO_RECIPE = 'Recipe nahi';
/** The only item its category compares (PKQ-360): in none of the four boxes. */
const ALONE = 'Muqabla nahi';
const placeName = (place: MenuPlace) => (place === 'ALONE' ? ALONE : GROUPS[place].label);
const GROUP_FILTER: { value: GroupFilter | ''; label: string }[] = [
  { value: '', label: 'Sab' }, ...GROUP_KEYS.map(value => ({ value, label: GROUPS[value].label })), { value: 'ALONE', label: ALONE }, { value: 'APART', label: NO_RECIPE },
];
/** A box shows this many of its group; the rest are in the list. */
const BOX_ROWS = 5;
const itemsText = (items: number) => `${count(items)} ${items === 1 ? 'item' : 'items'}`;

function MenuEngineeringScreen({ search }: { search: string }) {
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [view, setView] = useState<MenuView>(VIEWS.find(option => option.value === asked.get('view'))?.value ?? 'summary');
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'THIS_MONTH');
  const [category, setCategory] = useState(asked.get('category_id') ?? '');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [group, setGroup] = useState<GroupFilter | ''>(GROUP_FILTER.find(option => option.value === asked.get('group'))?.value ?? '');
  const filters: MenuEngineeringFilters | null = range.days && {
    view, ...range.days, order_type: orderType || undefined, category_id: category || undefined, group: (view === 'items' && group) || undefined,
  };
  const filtersChanged = useFilterAddress(filters && { ...filters });
  const { options, keep } = useOptions();
  const { load, retry } = useReport<MenuEngineeringReport>(filters ? JSON.stringify(filters) : null, async () => {
    const report = await getMenuEngineering(filters!);
    keep({ department_options: [], category_options: [...report.category_options, { id: DEALS, name: DEALS_NAME }] });
    return report;
  });
  const report = load.status === 'live' ? load.report : null;
  const categoryName = category ? (labelOf(options.categories, category) ?? 'maloom nahi') : '';
  const about = report
    ? [`${spanText(report.from, report.to)}${report.open ? ' (ab tak)' : ''}`, `${count(report.days)} din`, categoryName || itemsText(report.rows.length)].join(' · ')
    : '';
  const groupLabel = view === 'items' && group ? GROUP_FILTER.find(option => option.value === group)!.label : '';
  const chosen = [orderType && `Order type: ${ORDER_TYPE_LABELS[orderType]}`, groupLabel && `Kahan hai: ${groupLabel}`].filter(Boolean);
  const empty = report !== null && report.rows.length === 0;
  /** The same report at another category, view or group. */
  const addressOf = (change: Partial<MenuEngineeringFilters>) => `${PATH}${queryString({ ...filters, ...change })}`;
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="menu-engineering">
      <ReportHeader
        title={TITLE}
        about={about || ' '}
        disabled={!report || empty}
        download={() => downloadMenuEngineeringCsv(filters!)}
        print={{ about: [about, ...chosen].join(' · '), body: report ? <Body report={report} addressOf={null} /> : null }}
      />
      <ViewFilters tabs label="Kaise dekhna hai" view={view} options={VIEWS} onView={setView} onChange={filtersChanged} error={range.error}>
        {range.fields}
        <FilterChoice label="Category" value={category} options={options.categories} onChange={setCategory} />
        <OrderTypeChoice value={orderType} onChange={setOrderType} />
        {view === 'items' ? <Choice label="Kahan hai" value={group} options={GROUP_FILTER} onChange={value => setGroup(value as GroupFilter | '')} /> : null}
      </ViewFilters>
      {range.error ? null : load.status === 'loading' ? (
        <LoadingState label="Menu ka hisaab ban raha hai…" rows={8} />
      ) : load.status === 'error' ? (
        <ErrorState title="Menu engineering nahi ban saki" message={load.message} onRetry={retry} />
      ) : load.report.days === 0 ? (
        <EmptyState title="In dinon mein koi business day nahi" message="Koi aur muddat chunein." />
      ) : empty ? (
        <EmptyState title="Kuch nahi mila" message={category || chosen.length > 0 ? 'Filter badal kar dekhein.' : 'In dinon mein koi item nahi bika.'} />
      ) : (
        <Body report={load.report} addressOf={addressOf} />
      )}
    </div>
  );
}

// --- The three boards ----------------------------------------------------------------------------------------

interface BodyProps {
  report: MenuEngineeringReport;
  /** Null on paper: no links there. */
  addressOf: ((change: Partial<MenuEngineeringFilters>) => string) | null;
}
const LINK = 'font-semibold text-info-700 hover:underline';
const To = ({ to, children }: { to: string | null; children: ReactNode }) =>
  to === null ? children : (
    <Link to={to} className={LINK}>
      {children}
    </Link>
  );

/** "Rs 2,000.00": with its paisa, so that the line adds up as it reads. */
const exact = (value: string) => { const text = amount(value); return `Rs ${text.includes('.') ? text : `${text}.00`}`; };
/** The figures below are without the tax of the bills; only when there was one in the prices. */
const TaxNote = ({ report: { item_sale, tax } }: Pick<BodyProps, 'report'>) => isZero(tax) ? null : (
  <p className="leading-normal font-semibold text-ink-secondary print:text-[9.5px]" data-testid="tax-note">
    Item sale {exact(item_sale)} − bill ka tax {exact(tax)} = {exact(fromPaisa(paisaOf(item_sale) - paisaOf(tax)))} (poori report)
  </p>
);

function Body({ report, addressOf }: BodyProps) {
  const props = { report, addressOf };
  return (
    <>
      <TaxNote report={report} />
      {report.view === 'items' ? <ItemsView {...props} /> : report.category_id !== null ? <CategoryView {...props} /> : <SummaryView {...props} />}
      <Card title="Yeh hisaab kaise bana">
        <p className="leading-relaxed text-ink-secondary print:text-[9.5px]" data-testid="rule-note">
          Har item ka muqabla apni category ke items se hota hai. "Zyada bikta hai" = category ki ausat bikri ke 70% ya us se zyada. "Achha munafa" = fi item bachat category ki ausat bachat ke barabar ya zyada; nuqsan mein bikne wala item kabhi Star nahi hota. Jis category mein muqable ke liye ek hi item ho, us par "Muqabla nahi" likha hai. Bachat =
          bikri ki ausat qeemat − recipe ki lagat. Discount (bill ya item ka), delivery charge aur tax is mein nahi.
        </p>
        <Note testId="cost-note">Lagat aaj ki recipe aur aaj ke average rate se hai, bikne wale din ki nahi; pichli muddat bhi isi lagat se hai.</Note>
        <CategoryNote />
      </Card>
    </>
  );
}

/** "Chicken Tikka Pizza · Large"; an item's only size and a deal have the name alone. */
const nameOf = (row: MenuRow) => sized(row.name, row.kind === 'DEAL' || row.only_size ? null : row.size);
/** It opens Food cost at this item; a deal has no recipe of its own. */
const ItemName = ({ row, linked }: { row: MenuRow; linked: boolean }) => (
  <span className="inline-block min-w-[130px] print:min-w-0">
    <To to={linked && row.kind === 'ITEM' ? `${FOOD_COST_PATH}${queryString({ search: row.name.slice(0, 100) })}` : null}>{nameOf(row)}</To>
  </span>
);
const Rs = ({ value }: { value: string | null }) => <Signed value={value} text={amount(value)} />;
const Alone = ({ row }: { row: MenuRow }) => (row.group === 'ALONE' ? <span className="block text-[12.5px] font-medium whitespace-normal text-ink-secondary print:text-[length:inherit]">muqable ke liye is category mein ek hi item hai</span> : null);

function SummaryView({ report, addressOf }: BodyProps) {
  const { totals, apart, addons, rows, categories } = report;
  const byKey = new Map(rows.map(row => [row.key, row]));
  const withoutRecipe = totals.no_recipe + totals.no_rate;
  const boxes = report.groups.flatMap(({ key, ...group }) => (key === 'ALONE' ? [] : [{ key, ...group }]));
  const alone = report.groups.find(group => group.key === 'ALONE')!;
  /** The fifth column only when it holds something. */
  const countKeys: MenuPlace[] = alone.items > 0 ? [...GROUP_KEYS, 'ALONE'] : GROUP_KEYS;
  const countColumn = (key: MenuPlace): SheetColumn<MenuCategory> => ({ label: placeName(key), numeric: true, render: row => count(row.counts[key]) });
  return (
    <>
      <KpiGrid>
        <Kpi label="Sale" value={`Rs ${amount(totals.sale)}`}>
          <Under>jin items ki recipe hai</Under>
        </Kpi>
        <Kpi label="Khane ki lagat" value={`Rs ${amount(totals.cost)}`}>
          <Under>{totals.cost_pct === null ? '—' : `${percent(totals.cost_pct)}% sale`}</Under>
        </Kpi>
        <Kpi label="Munafa" value={`Rs ${amount(totals.profit)}`} tone={isNegative(totals.profit) ? 'bad' : undefined}>
          <Under>{totals.profit_pct === null ? '—' : `${percent(totals.profit_pct)}% sale`}</Under>
        </Kpi>
        <Kpi label="Items" value={count(totals.items)}>
          <Under>{withoutRecipe > 0 ? `+ ${count(withoutRecipe)} baghair recipe` : 'sab ki recipe hai'}</Under>
        </Kpi>
      </KpiGrid>
      <GroupGrid>
        {boxes.map(group => (
          <Card key={group.key} title={GROUPS[group.key].label} aside={`${itemsText(group.items)} · munafa Rs ${amount(group.profit)}${group.share === null ? '' : ` · ${percent(group.share)}%`}`}>
            <p className="mb-2.5 leading-normal text-ink-secondary print:text-[9.5px]">{GROUPS[group.key].about}</p>
            {group.items === 0 ? (
              <p className="font-semibold text-ink-secondary">Koi item nahi.</p>
            ) : (
              <Sheet<MenuRow>
                label={GROUPS[group.key].label}
                minWidth="min-w-[420px]"
                rows={group.rows.slice(0, BOX_ROWS).map(key => byKey.get(key)!)}
                rowKey={row => row.key}
                columns={[
                  {
                    label: 'Item',
                    render: row => <ItemName row={row} linked={addressOf !== null} />,
                  },
                  { label: 'Bika', numeric: true, render: row => count(row.quantity) },
                  { label: 'Bachat fi item', numeric: true, render: row => <Rs value={row.profit_each} /> },
                  { label: 'Munafa Rs', numeric: true, render: row => <Strong><Rs value={row.profit} /></Strong> },
                ]}
              />
            )}
            {group.items > BOX_ROWS ? (
              <Note testId={`more-${group.key}`}>
                {addressOf ? <To to={addressOf({ view: 'items', group: group.key })}>Sab {count(group.items)} dekhein</To> : `Kul ${itemsText(group.items)}; yahan pehle ${BOX_ROWS}, munafe ke hisaab se.`}
              </Note>
            ) : null}
          </Card>
        ))}
      </GroupGrid>
      {categories.length > 0 ? (
        <Card title="Category ke hisaab se">
          <Sheet<MenuCategory>
            label="Category ke hisaab se"
            minWidth="min-w-[1080px]"
            printClass="print:text-[8.5px]"
            rows={categories}
            rowKey={row => row.key}
            columns={[
              { label: 'Category', render: row => <To to={addressOf && addressOf({ category_id: row.key })}>{row.name}</To> },
              { label: 'Items', numeric: true, render: row => count(row.items) },
              { label: 'Bika', numeric: true, render: row => count(row.quantity) },
              { label: 'Sale Rs', numeric: true, render: row => amount(row.sale) },
              { label: 'Lagat %', numeric: true, render: row => percent(row.cost_pct) },
              { label: 'Munafa Rs', numeric: true, render: row => <Strong><Rs value={row.profit} /></Strong> },
              { label: '% munafa', numeric: true, render: row => percent(row.share) },
              { label: 'Bachat fi item', numeric: true, render: row => <Signed value={row.profit_each} text={averageText(row.profit_each)} /> },
              ...countKeys.map(countColumn),
            ]}
            total={[
              'Total', count(totals.items), count(totals.quantity), amount(totals.sale), percent(totals.cost_pct), <Rs key="profit" value={totals.profit} />, wholePercent(totals.share),
              <Signed key="each" value={totals.profit_each} text={averageText(totals.profit_each)} />, ...countKeys.map(key => count(report.groups.find(group => group.key === key)!.items)),
            ]}
          />
          {addressOf ? <Note>Category dabayein to us ka naqsha khulta hai.</Note> : null}
        </Card>
      ) : null}
      {alone.items > 0 ? (
        <MarkedLine mark={<Mark>{ALONE}</Mark>} testId="alone">
          {itemsText(alone.items)} (munafa Rs {amount(alone.profit)}) apni category mein muqable ke liye {alone.items === 1 ? 'akela hai' : 'akele hain'}, is liye kisi khane mein nahi. Sale, lagat aur munafe mein shamil {alone.items === 1 ? 'hai' : 'hain'}.{' '}
          {addressOf ? <To to={addressOf({ view: 'items', group: 'ALONE' })}>Dekhein</To> : null}
        </MarkedLine>
      ) : null}
      {withoutRecipe > 0 ? (
        <MarkedLine mark={<Mark tone="warning">{NO_RECIPE}</Mark>} testId="no-recipe">
          {itemsText(withoutRecipe)}{withoutRecipe === apart.items ? ` (sale Rs ${amount(apart.sale)})` : ''} ki recipe poori nahi likhi{totals.no_rate > 0 ? ' ya kisi cheez ka rate nahi' : ''}, is liye un ka munafa nahi nikal sakta aur woh kisi khane mein nahi.{' '}
          {addressOf ? <To to={addressOf({ view: 'items', group: 'APART' })}>Dekhein</To> : null}
        </MarkedLine>
      ) : null}
      {addons.rows.length > 0 ? (
        <MarkedLine mark={<Mark>Add-ons</Mark>} testId="addons">
          Alag hain, kisi khane ya ausat mein nahi: sale Rs {amount(addons.sale)}
          {addons.profit === null
            ? `. ${count(addons.without_cost)} add-on ki recipe poori nahi, is liye un ka munafa nahi nikal sakta.`
            : ` · lagat Rs ${amount(addons.cost)} · munafa Rs ${amount(addons.profit)}.`}
        </MarkedLine>
      ) : null}
    </>
  );
}

const STATE: Record<MenuRow['state'], string> = { KNOWN: '', NO_RECIPE, NO_RATE: 'Rate nahi', NOTHING_LEFT: 'Sab cancel' };
const beforeText = (group: MenuRow['previous_group']) => (group === null ? '—' : group === 'NEW' ? 'Naya item' : group === 'NOT_SOLD' ? 'Nahi bika' : placeName(group));

function ItemTable({ label, rows, linked, withCategory }: { label: string; rows: readonly MenuRow[]; linked: boolean; withCategory: boolean }) {
  return (
    <Sheet<MenuRow>
      label={label}
      minWidth={withCategory ? 'min-w-[1180px]' : 'min-w-[980px]'}
      printClass="print:text-[8px] print:[&_td]:px-0.5 print:[&_th]:px-0.5 print:[&_thead_th]:text-[8px]"
      rows={rows}
      rowKey={row => row.key}
      columns={[
        { label: 'Item', render: row => <ItemName row={row} linked={linked} /> },
        ...(withCategory ? [{ label: 'Category', render: (row: MenuRow) => row.category }] : []),
        { label: 'Bika', numeric: true, render: row => count(row.quantity) },
        { label: 'Ausat qeemat', numeric: true, render: row => amount(row.price) },
        { label: 'Lagat fi item', numeric: true, render: row => amount(row.cost) },
        { label: 'Lagat %', numeric: true, render: row => percent(row.cost_pct) },
        { label: 'Bachat fi item', numeric: true, render: row => <Rs value={row.profit_each} /> },
        { label: 'Sale Rs', numeric: true, render: row => amount(row.sale) },
        { label: 'Munafa Rs', numeric: true, render: row => (row.profit === null ? '—' : <Strong><Rs value={row.profit} /></Strong>) },
        { label: '% munafa', numeric: true, render: row => percent(row.share) },
        {
          label: 'Kahan hai',
          render: row => (
            <>
              {row.group === null ? <Mark tone={row.state === 'NOTHING_LEFT' ? 'neutral' : 'warning'}>{STATE[row.state]}</Mark> : <Mark>{placeName(row.group)}</Mark>}
              <Alone row={row} />
            </>
          ),
        },
        { label: 'Pichli muddat', render: row => <span className="inline-block min-w-[100px] print:min-w-0">{beforeText(row.previous_group)}</span> },
      ]}
    />
  );
}
/** M-13: which days "Pichli muddat" is of, and when there were fewer or none. */
function PreviousNote({ previous }: { previous: MenuEngineeringReport['previous'] }) {
  if (previous === null) return <>"Pichli muddat" khali hai: is se pehle koi business day nahi.</>;
  const { from, to, days, wanted } = previous;
  return (
    <>
      "Pichli muddat" = {days < wanted ? `is se pehle sirf ${count(days)} din mile (${count(wanted)} chahiye thay)` : 'itne hi din pehle'} woh item kahan tha: {spanText(from, to)}.
    </>
  );
}

function CategoryView({ report, addressOf }: BodyProps) {
  const { rows, previous } = report;
  const category = report.categories[0];
  const name = rows[0]!.category;
  return (
    <>
      <Card title={`${name}: kaunsa item kahan hai`}>
        {category?.counts.ALONE ? (
          <p className="text-ink-secondary" data-testid="alone-category">Is category mein muqable ke liye ek hi item hai, is liye naqsha nahi banta.</p>
        ) : category ? (
          <>
            <MenuChart
              label={`${name}: kitna bika aur fi item kitni bachat`}
              items={rows.filter(row => row.group !== null).map(row => ({ key: row.key, name: nameOf(row), quantity: row.quantity, profitEach: row.profit_each! }))}
              sellsFrom={category.sells_from}
              earnsFrom={category.earns_from}
              corners={[GROUPS.EARNS.label, GROUPS.STAR.label, GROUPS.NEITHER.label, GROUPS.SELLS.label]}
            />
            <Note testId="lines-note">
              Khari line = {count(category.sells_from)} bikna (category ki ausat ka 70%). Leti line = Rs {averageText(category.earns_from)} fi item bachat ({isNegative(category.profit) ? 'category ki ausat nuqsan mein hai, aur nuqsan achha munafa nahi' : 'category ki ausat'}).
            </Note>
          </>
        ) : (
          <p className="text-ink-secondary">Is category ke kisi item ki lagat maloom nahi, is liye naqsha nahi ban sakta.</p>
        )}
      </Card>
      <Card long title={`${name} ke items`}>
        <ItemTable label={`${name} ke items`} rows={rows} linked={addressOf !== null} withCategory={false} />
        <Note>
          {addressOf && rows.some(row => row.kind === 'ITEM') ? 'Kisi item par dabayein to us ki Food cost report khulti hai (recipe aur har cheez ki lagat). ' : ''}
          <PreviousNote previous={previous} />
        </Note>
      </Card>
    </>
  );
}

function ItemsView({ report, addressOf }: BodyProps) {
  const { rows, totals, apart, previous, category_id: category, group } = report;
  const title = category === null && group === null ? 'Sab items' : [category === null ? null : rows[0]!.category, group && GROUP_FILTER.find(option => option.value === group)!.label].filter(Boolean).join(' · ');
  return (
    <Card long title={title}>
      <ItemTable label={title} rows={rows} linked={addressOf !== null} withCategory />
      <Note testId="list-total">
        {totals.items > 0 ? `${itemsText(totals.items)} · sale Rs ${amount(totals.sale)} · munafa Rs ${amount(totals.profit)}` : ''}
        {totals.items > 0 && apart.items > 0 ? ', aur ' : ''}
        {apart.items > 0 ? `${itemsText(apart.items)} alag (sale Rs ${amount(apart.sale)}): un ka munafa nahi nikal sakta` : ''}. Deals alag category ki tarah aati hain; un ki lagat un ke items ki recipe se banti hai.{' '}
        <PreviousNote previous={previous} />
      </Note>
    </Card>
  );
}
