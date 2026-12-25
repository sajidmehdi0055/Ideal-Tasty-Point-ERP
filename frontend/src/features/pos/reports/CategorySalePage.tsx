import { useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { queryString } from '../../../lib/paging';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import {
  aboutText, AddonNote, averageText, CategoryNote, cellAmount, columnBlocks, DEALS_NAME, departmentNames, FilterChoice, labelOf, percent, UnpaidNote, useOptions, wholePercent,
} from './item-sales-parts';
import type { CategoriesFilters, CategoriesReport, CategoryGroup, CategoryRow, CategoryView } from './item-sales-types';
import { downloadCategoriesCsv, getCategories } from './sales-api';
import { amount, count } from './sales-format';
import {
  Card, Choice, Kpi, KpiGrid, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, useDayRange, useFilterAddress, useReport, ViewFilters, type SheetColumn,
} from './sales-parts';

/**
 * Category aur department `/pos/reports/categories` (Mahir 8.3, docs/engineering/mahir-8.3-item-sale-contract.md;
 * design docs/design/mahir-8.3/Category and ByDay): the items' sale by category, by department and by day. A category
 * or department opens Item sale with the same filters. `pos.report.view`.
 */
export function CategorySalePage() {
  const { key, search } = useLocation();
  return (
    <ReportGate title="Category aur department">
      <CategorySaleScreen key={key} search={search} />
    </ReportGate>
  );
}

const VIEWS: { value: CategoryView; label: string }[] = [
  { value: 'category', label: 'Category' },
  { value: 'department', label: 'Department' },
  { value: 'day', label: 'Din ke hisaab se' },
];
const GROUPS = [
  { value: 'department', label: 'Department' },
  { value: 'category', label: 'Category' },
];

function CategorySaleScreen({ search }: { search: string }) {
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [view, setView] = useState<CategoryView>(VIEWS.find(option => option.value === asked.get('view'))?.value ?? 'category');
  const [group, setGroup] = useState<CategoryGroup>(asked.get('group') === 'category' ? 'category' : 'department');
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'YESTERDAY');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [department, setDepartment] = useState(asked.get('department_id') ?? '');
  const filters: CategoriesFilters | null = range.days
    ? { view, group: view === 'day' ? group : undefined, ...range.days, order_type: orderType || undefined, department_id: department || undefined }
    : null;
  const filtersChanged = useFilterAddress(filters && { ...filters });
  const { options, keep } = useOptions();
  const { load, retry } = useReport<CategoriesReport>(filters ? JSON.stringify(filters) : null, async () => {
    const report = await getCategories(filters!);
    keep(report);
    return report;
  });
  const report = load.status === 'live' ? load.report : null;
  const empty = report !== null && report.categories.length === 0 && report.departments.length === 0;
  const about = report ? aboutText(report) : '';
  const chosen = [orderType && `Order type: ${ORDER_TYPE_LABELS[orderType]}`, department && `Department: ${labelOf(options.departments, department) ?? 'maloom nahi'}`].filter(Boolean);
  /** Item sale of one line, with the filters of this page. */
  const pathOf = (more: { category_id?: string; department_id?: string }) =>
    `/pos/reports/items${queryString({ view: 'size', from: report?.from, to: report?.to, order_type: orderType, department_id: department, ...more })}`;
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="category-sale">
      <ReportHeader
        title="Category aur department"
        about={about || ' '}
        disabled={!report || empty}
        download={() => downloadCategoriesCsv(filters!)}
        print={{ about: [about, ...chosen].join(' · '), body: report ? <CategoryBody report={report} allDepartments={!department} pathOf={null} /> : null }}
      />
      <ViewFilters label="Kaise dekhna hai" view={view} options={VIEWS} onView={setView} onChange={filtersChanged} error={range.error}>
        {range.fields}
        {view === 'day' ? <Choice label="Har line" value={group} options={GROUPS} onChange={value => setGroup(value as CategoryGroup)} /> : null}
        <OrderTypeChoice value={orderType} onChange={setOrderType} />
        <FilterChoice label="Department" value={department} options={options.departments} onChange={setDepartment} />
      </ViewFilters>
      {range.error ? null : load.status === 'loading' ? (
        <LoadingState label="Category ka hisaab ban raha hai…" rows={8} />
      ) : load.status === 'error' ? (
        <ErrorState title="Category ki report nahi ban saki" message={load.message} onRetry={retry} />
      ) : load.report.days === 0 ? (
        <EmptyState title="In dinon mein koi business day nahi" message="Koi aur muddat chunein." />
      ) : empty ? (
        <EmptyState title="Kuch nahi bika" message={chosen.length > 0 ? 'Filter badal kar dekhein.' : 'In dinon mein koi item nahi bika.'} />
      ) : (
        <CategoryBody report={load.report} allDepartments={!department} pathOf={pathOf} />
      )}
    </div>
  );
}

type PathOf = ((more: { category_id?: string; department_id?: string }) => string) | null;

/** `pathOf` null: on paper, without links. */
function CategoryBody({ report, allDepartments, pathOf }: { report: CategoriesReport; allDepartments: boolean; pathOf: PathOf }) {
  if (report.view === 'day') return <DayTables report={report} allDepartments={allDepartments} paper={pathOf === null} />;
  const { categories, departments, total } = report;
  const categoryView = report.view === 'category';
  const largest = (rows: readonly CategoryRow[]) => rows.reduce<CategoryRow | null>((best, row) => (best === null || Number(row.amount) > Number(best.amount) ? row : best), null);
  const [category, department] = [largest(categories), largest(departments)];
  const rowsAdd = (categoryView ? categories : departments).reduce((sum, row) => sum + (row.orders ?? 0), 0);
  const what = categoryView ? 'category' : 'department';
  const ordersNote = `Orders = jin orders mein us ${what} ki koi cheez thi; ek order kai ${categoryView ? 'categories' : 'departments'} mein aa sakta hai${rowsAdd > total.orders ? `, is liye orders ka jor ${count(total.orders)} se zyada hai` : ''}.`;
  return (
    <>
      <KpiGrid>
        <Kpi label="Items ki sale" value={`Rs ${amount(total.amount)}`}>
          <Under>discount aur delivery se pehle</Under>
        </Kpi>
        <Kpi label="Orders" value={count(total.orders)}>
          <Under>
            fi order Rs {averageText(total.per_order)} · {count(total.quantity)} cheezein
          </Under>
        </Kpi>
        {categoryView ? (
          <Kpi label="Sab se bari category" value={category?.name ?? '—'}>
            <Under>{category ? `Rs ${amount(category.amount)} · ${percent(category.amount_share)}% sale` : ' '}</Under>
          </Kpi>
        ) : null}
        <Kpi label="Sab se bara department" value={department ? (department.name ?? DEALS_NAME) : '—'}>
          <Under>{department ? `Rs ${amount(department.amount)} · ${percent(department.amount_share)}% sale` : ' '}</Under>
        </Kpi>
      </KpiGrid>
      {categoryView ? (
        <Card title="Category ke hisaab se">
          <FiguresTable label="Category ke hisaab se" first="Category" rows={categories} total={total} withTop withDepartment linkOf={pathOf && (row => pathOf({ category_id: row.key }))} />
          <Note>
            {pathOf ? 'Category dabayein to us ke items khulte hain. ' : ''}
            {ordersNote}
          </Note>
          <AddonNote />
          <UnpaidNote />
          <CategoryNote />
        </Card>
      ) : null}
      <Card title="Department ke hisaab se">
        <FiguresTable label="Department ke hisaab se" first="Department" rows={departments} total={total} withTop={!categoryView} linkOf={pathOf && (row => pathOf({ department_id: row.key }))} />
        {allDepartments && !report.order_type ? <Note>Yeh wohi totals hain jo Z-report ke "Department ki sale" mein hain.</Note> : null}
        {categoryView ? null : (
          <>
            <Note>
              {pathOf ? 'Department dabayein to us ke items khulte hain. ' : ''}
              {ordersNote} Department woh hai jo bikte waqt tha.
            </Note>
            <AddonNote />
            <UnpaidNote />
            <CategoryNote />
          </>
        )}
      </Card>
    </>
  );
}
const Under = ({ children }: { children: ReactNode }) => <div className="mt-0.5 text-ink-secondary">{children}</div>;

function FiguresTable({ label, first, rows, total, withTop, withDepartment = false, linkOf }: {
  label: string;
  first: string;
  rows: readonly CategoryRow[];
  total: CategoriesReport['total'];
  /** The two items with the most Rs under the name. */
  withTop: boolean;
  withDepartment?: boolean;
  linkOf: ((row: CategoryRow) => string) | null;
}) {
  return (
    <Sheet<CategoryRow>
      label={label}
      minWidth={withDepartment ? 'min-w-[860px]' : 'min-w-[760px]'}
      rows={rows}
      rowKey={row => row.key}
      columns={[
        {
          label: first,
          width: withDepartment ? '33%' : '28%',
          render: row => (
            <>
              {linkOf ? (
                <Link to={linkOf(row)} className="font-bold text-info-700 hover:underline">
                  {row.name ?? DEALS_NAME}
                </Link>
              ) : (
                (row.name ?? DEALS_NAME)
              )}
              {withTop && row.top.length > 0 ? (
                <div className="mt-0.5 text-[12.5px] font-medium text-ink-secondary print:text-[8.5px]">{row.top.map(item => `${item.name} ${amount(item.amount)}`).join(' · ')}</div>
              ) : null}
            </>
          ),
        },
        ...(withDepartment ? [{ label: 'Department', width: '12%', render: (row: CategoryRow) => departmentNames(row.departments) }] : []),
        { label: 'Tadaad', numeric: true, render: row => count(row.quantity) },
        { label: '% tadaad', numeric: true, render: row => percent(row.quantity_share) },
        { label: 'Orders', numeric: true, render: row => count(row.orders ?? 0) },
        { label: 'Fi order Rs', numeric: true, render: row => averageText(row.per_order) },
        { label: 'Rs', numeric: true, render: row => <strong className="font-extrabold">{amount(row.amount)}</strong> },
        { label: '% Rs', numeric: true, render: row => percent(row.amount_share) },
      ]}
      total={['Total', ...(withDepartment ? [''] : []), count(total.quantity), wholePercent(total.quantity_share), count(total.orders), averageText(total.per_order), amount(total.amount), wholePercent(total.amount_share)]}
    />
  );
}

/** Every day in Rs, then in quantity. */
function DayTables({ report: { group, columns, categories, departments, total, order_type }, allDepartments, paper }: { report: CategoriesReport; allDepartments: boolean; paper: boolean }) {
  const rows = group === 'category' ? categories : departments;
  const first = group === 'category' ? 'Category' : 'Department';
  const blocks = columnBlocks(columns, paper);
  const printClass = columns.length > 7 ? 'print:text-[8px] print:[&_td]:px-0.5 print:[&_th]:px-0.5 print:[&_thead_th]:text-[8px]' : '';
  const table = (title: string, lastLabel: string, cellOf: (row: Pick<CategoryRow, 'amounts' | 'quantities'>, index: number) => string, sumOf: (row: Pick<CategoryRow, 'amount' | 'quantity'>) => string, notes: ReactNode) =>
    blocks.map(block => (
      <Card key={title + block.title} title={title + block.title}>
        <Sheet<CategoryRow>
          label={title + block.title}
          minWidth="min-w-[900px]"
          printClass={printClass}
          rows={rows}
          rowKey={row => row.key}
          columns={[
            { label: first, width: '16%', render: row => <span className="inline-block min-w-[130px] print:min-w-0">{row.name ?? DEALS_NAME}</span> },
            ...block.columns.map(({ label, index }): SheetColumn<CategoryRow> => ({ label, numeric: true, render: row => cellOf(row, index) })),
            ...(block.last ? [{ label: lastLabel, numeric: true, render: (row: CategoryRow) => <strong className="font-extrabold">{sumOf(row)}</strong> }] : []),
          ]}
          total={['Total', ...block.columns.map(({ index }) => cellOf(total, index)), ...(block.last ? [sumOf(total)] : [])]}
        />
        {block.last ? notes : null}
      </Card>
    ));
  return (
    <>
      {table(`Har din, ${group} ke hisaab se (Rs)`, 'Rs', (row, index) => cellAmount(row.amounts, index), row => amount(row.amount), (
        <Note>
          {allDepartments ? `Har din ka total us din ki Sale report ke "Items" ke barabar hai${order_type ? ' (isi order type ke sath)' : ''}. ` : ''}Zyada se zyada 31 din.
        </Note>
      ))}
      {table(`Har din, ${group} ke hisaab se (tadaad)`, 'Kul', (row, index) => count(row.quantities[index] ?? 0), row => count(row.quantity), (
        <>
          {paper ? null : <Note>"Har line" mein {group === 'category' ? 'Department' : 'Category'} chunein to yehi table {group === 'category' ? 'departments' : 'categories'} ke sath aata hai.</Note>}
          <AddonNote />
          <UnpaidNote />
          <CategoryNote />
        </>
      ))}
    </>
  );
}
