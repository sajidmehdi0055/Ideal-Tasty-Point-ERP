import { useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { useDebouncedValue } from '../../../lib/paging';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import {
  aboutText, AddonNote, averageText, CategoryNote, cellAmount, columnBlocks, departmentNames, FilterChoice, labelOf, percent, UnpaidNote, useOptions, wholePercent,
} from './item-sales-parts';
import type { Figures, ItemGroup, ItemRow, ItemsFilters, ItemsReport, ItemView } from './item-sales-types';
import { downloadItemsCsv, getItems } from './sales-api';
import { amount, count } from './sales-format';
import {
  Card, CARD, Field, FIELD, Kpi, KpiGrid, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, useDayRange, useFilterAddress, useReport, ViewFilters, type SheetColumn,
} from './sales-parts';

/**
 * Item sale `/pos/reports/items` (Mahir 8.3, docs/engineering/mahir-8.3-item-sale-contract.md; design
 * docs/design/mahir-8.3/Main and ByType): what was sold, by category, item and size, by order type or by day. Add-ons
 * are rows of their own (I-4). `pos.report.view`.
 */
export function ItemSalePage() {
  const { key, search } = useLocation();
  return (
    <ReportGate title="Item sale">
      <ItemSaleScreen key={key} search={search} />
    </ReportGate>
  );
}

const VIEWS: { value: ItemView; label: string }[] = [
  { value: 'size', label: 'Item aur size' },
  { value: 'item', label: 'Sirf item' },
  { value: 'order_type', label: 'Order type ke hisaab se' },
  { value: 'day', label: 'Din ke hisaab se' },
];

function ItemSaleScreen({ search }: { search: string }) {
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [view, setView] = useState<ItemView>(VIEWS.find(option => option.value === asked.get('view'))?.value ?? 'size');
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'YESTERDAY');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [department, setDepartment] = useState(asked.get('department_id') ?? '');
  const [category, setCategory] = useState(asked.get('category_id') ?? '');
  const [typed, setTyped] = useState(asked.get('name') ?? '');
  const name = useDebouncedValue(typed.trim(), 300);
  // Mahir 8.5: the Waiter report opens this page for one waiter ("none": the dine-in orders without one).
  const [waiter, setWaiter] = useState(asked.get('waiter_id') ?? '');
  const filters: ItemsFilters | null = range.days
    ? { view, ...range.days, order_type: orderType || undefined, department_id: department || undefined, category_id: category || undefined, name: name || undefined, waiter_id: waiter || undefined }
    : null;
  const filtersChanged = useFilterAddress(filters && { ...filters });
  const { options, keep } = useOptions();
  const { load, retry } = useReport<ItemsReport>(filters ? JSON.stringify(filters) : null, async () => {
    const report = await getItems(filters!);
    keep(report);
    return report;
  });
  const report = load.status === 'live' ? load.report : null;
  const about = report ? aboutText(report) : '';
  const chosen = [
    orderType && `Order type: ${ORDER_TYPE_LABELS[orderType]}`, department && `Department: ${labelOf(options.departments, department) ?? 'maloom nahi'}`,
    category && `Category: ${labelOf(options.categories, category) ?? 'maloom nahi'}`, name && `Naam mein "${name}"`, waiter && waiterText(waiter, report),
  ].filter(Boolean);
  /** The Z-report has these totals only when nothing but the days (and the order type) is chosen. */
  const everything = !department && !category && !name && !waiter;
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="item-sale">
      <ReportHeader
        title="Item sale"
        about={about || ' '}
        disabled={!report || report.groups.length === 0}
        download={() => downloadItemsCsv(filters!)}
        print={{ about: [about, ...chosen].join(' · '), body: report ? <ItemSaleBody report={report} everything={everything} named={name !== ''} paper /> : null }}
      />
      <ViewFilters label="Kaise dekhna hai" view={view} options={VIEWS} onView={setView} onChange={filtersChanged} error={range.error}>
        {range.fields}
        <OrderTypeChoice value={orderType} onChange={setOrderType} />
        <FilterChoice label="Department" value={department} options={options.departments} onChange={setDepartment} />
        <FilterChoice label="Category" value={category} options={options.categories} onChange={setCategory} />
        <Field label="Item ka naam">
          <input type="text" className={FIELD} placeholder="maslan zinger" maxLength={100} value={typed} onChange={event => setTyped(event.target.value)} />
        </Field>
      </ViewFilters>
      {waiter ? (
        <div role="status" className={`${CARD} flex flex-wrap items-center gap-x-3.5 gap-y-2 py-3`} data-testid="waiter-filter">
          <span className="font-extrabold">{waiterText(waiter, report)}</span>
          <span className="text-ink-secondary">Sirf is ke Dine-in orders ke items.</span>
          <button
            type="button"
            className="font-bold text-info-700 hover:underline"
            onClick={() => {
              filtersChanged();
              setWaiter('');
            }}
          >
            Sab orders dikhayein
          </button>
        </div>
      ) : null}
      {range.error ? null : load.status === 'loading' ? (
        <LoadingState label="Item sale ka hisaab ban raha hai…" rows={8} />
      ) : load.status === 'error' ? (
        <ErrorState title="Item sale nahi ban saki" message={load.message} onRetry={retry} />
      ) : load.report.days === 0 ? (
        <EmptyState title="In dinon mein koi business day nahi" message="Koi aur muddat chunein." />
      ) : load.report.groups.length === 0 ? (
        <EmptyState title="Kuch nahi bika" message={chosen.length > 0 ? 'Filter badal kar dekhein.' : 'In dinon mein koi item nahi bika.'} />
      ) : (
        <ItemSaleBody report={load.report} everything={everything} named={name !== ''} paper={false} />
      )}
    </div>
  );
}

/** "Waiter: Aslam"; the dine-in orders without a waiter; a waiter this branch does not have. */
function waiterText(waiter: string, report: ItemsReport | null): string {
  if (waiter === 'none') return 'Waiter nahi likha';
  return `Waiter: ${report?.waiter?.name ?? (report ? 'maloom nahi' : '…')}`;
}

// --- The tables ----------------------------------------------------------------------------------------------

/** A category's subtotal (`row` null) or one of its rows. */
interface Line {
  group: ItemGroup;
  row: ItemRow | null;
}
const linesOf = (groups: readonly ItemGroup[]): Line[] => groups.flatMap(group => [{ group, row: null }, ...group.rows.map(row => ({ group, row }))]);
const lineKey = ({ group, row }: Line) => (row ? `${group.category_id}:${row.kind}:${row.key}` : group.category_id);
const figuresOf = ({ group, row }: Line): Figures => row ?? group;
const isSubtotal = ({ row }: Line) => row === null;
const KIND_LABELS = { ITEM: null, DEAL: 'Deal', ADDON: 'Add-on' } as const;

/** The item, and its size: "Add-on" and "Deal" stand where a size would; an item's only size is "—". */
function nameColumns(view: ItemView, widths: [string, string] | null): SheetColumn<Line>[] {
  const width = (index: 0 | 1) => (widths ? { width: widths[index] } : {});
  const kindOf = (row: ItemRow | null) => (row ? KIND_LABELS[row.kind] : null);
  return [
    {
      label: 'Item',
      ...width(0),
      render: ({ group, row }) => (
        <span className="inline-block min-w-[130px] print:min-w-0">
          {(row ?? group).name}
          {view === 'item' && kindOf(row) ? <span className="text-ink-secondary">{` · ${kindOf(row)}`}</span> : null}
        </span>
      ),
    },
    ...(view === 'item' ? [] : [{ label: 'Size', ...width(1), render: ({ row }: Line) => (row ? (kindOf(row) ?? (row.only_size ? '—' : row.size)) : '') }]),
  ];
}

function ItemSaleBody({ report, everything, named, paper }: { report: ItemsReport; everything: boolean; named: boolean; paper: boolean }) {
  const { view } = report;
  return view === 'size' || view === 'item' ? (
    <>
      <Cards report={report} />
      <Card long title={view === 'size' ? 'Category, item aur size' : 'Category aur item'}>
        <SaleTable report={report} />
        <Note>
          Cancel hua maal nikal diya hai. Rs discount aur delivery charges se pehle hai{everything ? ', is liye yeh Z-report ke "Items" ke barabar hai, bill ke total ke nahi' : ', bill ke total ke barabar nahi'}. Qeemat = Rs
          ÷ tadaad. Deal ek line hai; us ke andar ke items alag nahi ginte.
        </Note>
        <Notes named={named} />
      </Card>
    </>
  ) : (
    <SplitTables report={report} everything={everything} named={named} paper={paper} />
  );
}

function Notes({ named }: { named: boolean }) {
  return (
    <>
      <AddonNote />
      <UnpaidNote />
      {named ? <Note testId="name-note">Naam ka filter har line ke apne naam par hai: item apne add-on ke baghair aata hai, aur add-on apne item ke baghair.</Note> : null}
      <CategoryNote />
    </>
  );
}

function Cards({ report: { groups, total, most_sold: sold, most_earned: earned } }: { report: ItemsReport }) {
  const lines = groups.reduce((sum, group) => sum + group.rows.filter(row => row.kind !== 'ADDON').length, 0);
  return (
    <KpiGrid>
      <Kpi label="Kitna bika" value={count(total.quantity)}>
        <Under>
          {count(lines)} {lines === 1 ? 'line' : 'lines'}, {count(groups.length)} {groups.length === 1 ? 'category' : 'categories'}
          {total.addon_quantity > 0 ? ` · add-on alag: ${count(total.addon_quantity)}` : ''}
        </Under>
      </Kpi>
      <Kpi label="Items ki sale" value={`Rs ${amount(total.amount)}`}>
        <Under>discount aur delivery se pehle</Under>
      </Kpi>
      <Kpi label="Sab se zyada bika" value={sold?.name ?? '—'}>
        <Under>{sold ? `${count(sold.quantity)} · ${percent(sold.share)}% tadaad` : ' '}</Under>
      </Kpi>
      <Kpi label="Sab se zyada kamaya" value={earned?.name ?? '—'}>
        <Under>{earned ? `Rs ${amount(earned.amount)} · ${percent(earned.share)}% sale` : ' '}</Under>
      </Kpi>
    </KpiGrid>
  );
}
const Under = ({ children }: { children: React.ReactNode }) => <div className="mt-0.5 text-ink-secondary">{children}</div>;

function SaleTable({ report: { view, groups, total } }: { report: ItemsReport }) {
  const names = nameColumns(view, view === 'size' ? ['30%', '14%'] : ['36%', '']);
  return (
    <Sheet<Line>
      label={view === 'size' ? 'Category, item aur size' : 'Category aur item'}
      minWidth="min-w-[820px]"
      rows={linesOf(groups)}
      rowKey={lineKey}
      isSubtotal={isSubtotal}
      columns={[
        ...names,
        { label: 'Department', width: '14%', render: ({ group, row }) => departmentNames((row ?? group).departments) },
        { label: 'Tadaad', numeric: true, render: line => count(figuresOf(line).quantity) },
        { label: '% tadaad', numeric: true, render: line => percent(figuresOf(line).quantity_share) },
        { label: 'Qeemat', numeric: true, render: ({ row }) => (row ? averageText(row.price) : '') },
        { label: 'Rs', numeric: true, render: line => amount(figuresOf(line).amount) },
        { label: '% Rs', numeric: true, render: line => percent(figuresOf(line).amount_share) },
      ]}
      total={['Total', ...names.slice(1).map(() => ''), '', count(total.quantity), wholePercent(total.quantity_share), '', amount(total.amount), wholePercent(total.amount_share)]}
    />
  );
}

/** By order type or by day: every item's quantity, then every category's Rs. */
function SplitTables({ report: { view, columns, groups, total }, everything, named, paper }: { report: ItemsReport; everything: boolean; named: boolean; paper: boolean }) {
  const byDay = view === 'day';
  const blocks = columnBlocks(columns, paper && byDay);
  const quantities = byDay ? 'Har item har din kitna bika (tadaad)' : 'Har item kis order type mein kitna bika (tadaad)';
  const rupees = byDay ? 'Category, din ke hisaab se (Rs)' : 'Category, order type ke hisaab se (Rs)';
  const names = nameColumns(view, null);
  const printClass = columns.length > 7 ? 'print:text-[8px] print:[&_td]:px-0.5 print:[&_th]:px-0.5 print:[&_thead_th]:text-[8px]' : '';
  return (
    <>
      {blocks.map(block => (
        <Card key={block.title} long title={`${quantities}${block.title}`}>
          <Sheet<Line>
            label={`${quantities}${block.title}`}
            minWidth="min-w-[900px]"
            printClass={printClass}
            rows={linesOf(groups)}
            rowKey={lineKey}
            isSubtotal={isSubtotal}
            columns={[
              ...names,
              ...block.columns.map(({ label, index }): SheetColumn<Line> => ({ label, numeric: true, render: line => count(figuresOf(line).quantities[index] ?? 0) })),
              ...(block.last
                ? [
                    { label: 'Kul tadaad', numeric: true, render: (line: Line) => <strong className="font-extrabold">{count(figuresOf(line).quantity)}</strong> },
                    { label: 'Rs', numeric: true, render: (line: Line) => amount(figuresOf(line).amount) },
                  ]
                : []),
            ]}
            total={['Total', ...names.slice(1).map(() => ''), ...block.columns.map(({ index }) => count(total.quantities[index] ?? 0)), ...(block.last ? [count(total.quantity), amount(total.amount)] : [])]}
          />
          {block.last ? <Notes named={named} /> : null}
        </Card>
      ))}
      {blocks.map(block => (
        <Card key={block.title} title={`${rupees}${block.title}`}>
          <Sheet<ItemGroup>
            label={`${rupees}${block.title}`}
            minWidth="min-w-[760px]"
            printClass={printClass}
            rows={groups}
            rowKey={group => group.category_id}
            columns={[
              { label: 'Category', render: group => <span className="inline-block min-w-[130px] print:min-w-0">{group.name}</span> },
              ...block.columns.map(({ label, index }): SheetColumn<ItemGroup> => ({ label, numeric: true, render: group => cellAmount(group.amounts, index) })),
              ...(block.last ? [{ label: 'Rs', numeric: true, render: (group: ItemGroup) => amount(group.amount) }] : []),
            ]}
            total={['Total', ...block.columns.map(({ index }) => cellAmount(total.amounts, index)), ...(block.last ? [amount(total.amount)] : [])]}
          />
          {block.last && everything ? (
            <Note>{byDay ? 'Har din ka total us din ki Sale report ke "Items" ke barabar hai. Zyada se zyada 31 din.' : 'Yeh totals Z-report ke order type wale "Items" ke barabar hain.'}</Note>
          ) : null}
        </Card>
      ))}
    </>
  );
}
