import { Link } from 'react-router-dom';
import { Badge, NoAccessState, PageIntro } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { DAILY_VARIANCE_PATH, DEMAND_SHEET_PATH, LOW_STOCK_PATH } from './paths';
import { COST_HISTORY_PATH, DAILY_MOVEMENT_PATH, FOOD_COST_PATH, INGREDIENT_USAGE_PATH, PURCHASE_REPORTS_PATH, ReportTabs, STOCK_REPORT_PATH, STOCK_VALUE_PATH, useCanOpenReport, WHERE_USED_PATH } from './shared';

/** The stock reports of Mahir parity Phase 6, by group; an entry without `to` is a later slice. */
const GROUPS: { title: string; reports: { name: string; about: string; to?: string }[] }[] = [
  {
    title: 'Stock aur value',
    reports: [
      { name: 'Stock value', about: 'Kitna stock, kis rate par, kitne Rs', to: STOCK_VALUE_PATH },
      { name: 'Average cost history', about: 'Average rate kab aur kyun badla', to: COST_HISTORY_PATH },
      { name: 'Stock report', about: 'Opening, aaya, gaya, closing: har item', to: STOCK_REPORT_PATH },
      { name: 'Low stock', about: 'Khatam, kam ya order ki had par: stores aur har kitchen', to: LOW_STOCK_PATH },
      { name: 'Daily stock movement', about: 'Har din Rs mein: pehle, aaya, gaya, bacha', to: DAILY_MOVEMENT_PATH },
    ],
  },
  {
    title: 'Istemal aur farq',
    reports: [
      { name: 'Ingredient usage', about: 'Recipe ke hisaab se kitna lagna tha, kitna laga', to: INGREDIENT_USAGE_PATH },
      { name: 'Estimated consumption', about: 'Kis dish ne kaunsa saamaan kitna liya (Ingredient usage, dishes ke saath)', to: INGREDIENT_USAGE_PATH },
      { name: 'Recipe mein kahan', about: 'Ek ingredient kin recipes mein kitna lagta hai', to: WHERE_USED_PATH },
      { name: 'Daily variance', about: 'Ginti aur recipe ka farq', to: DAILY_VARIANCE_PATH },
    ],
  },
  {
    title: 'Cost aur khareedari',
    reports: [
      { name: 'Food cost aur margin', about: 'Har dish ki laagat, price aur bachat', to: FOOD_COST_PATH },
      { name: 'Purchase reports', about: 'Item, supplier aur tareekh ke hisaab se', to: PURCHASE_REPORTS_PATH },
      { name: 'Purchase demand sheet', about: 'Aaj kya mangwana hai, chhapne ke liye', to: DEMAND_SHEET_PATH },
      { name: 'Demand forecasting', about: 'Agle dinon mein kitna saamaan chahiye hoga' },
    ],
  },
];

/** Stock reports `/stock/reports` (Mahir 6.1, contract 3.1): what can be opened today and what comes later. */
export function StockReportsPage() {
  const can = useCan();
  const canOpen = useCanOpenReport();
  if (!can('item.cost.view')) {
    return <NoAccessState title="You don't have access to Stock reports" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <PageIntro title="Stock reports" description="Stock ki sab reports ek jagah. Jo report aap ki ijazat mein nahi, woh yahan nazar nahi aati." />
      <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
        {GROUPS.map(group => (
          <section key={group.title} aria-label={group.title} className="rounded-card border border-line bg-canvas p-2 pt-4 shadow-card">
            <h2 className="px-3 pb-2.5 text-[15.5px] font-extrabold text-ink">{group.title}</h2>
            <ul className="divide-y divide-line border-t border-line">
              {group.reports
                .filter(report => !report.to || canOpen(report.to))
                .map(report => {
                  const body = (
                    <>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className={`text-[14px] font-bold ${report.to ? 'text-info-700' : 'text-ink'}`}>{report.name}</span>
                        <span className="text-[12.5px] text-ink-secondary">{report.about}</span>
                      </span>
                      <Badge tone={report.to ? 'success' : 'neutral'}>{report.to ? 'Kholen' : 'Baad mein'}</Badge>
                    </>
                  );
                  const row = 'flex items-center justify-between gap-3 px-3 py-3';
                  return (
                    <li key={report.name}>
                      {report.to ? (
                        <Link to={report.to} className={`${row} rounded-control hover:bg-canvas-hover`}>
                          {body}
                        </Link>
                      ) : (
                        <div className={row}>{body}</div>
                      )}
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
