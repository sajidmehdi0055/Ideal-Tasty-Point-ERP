import { useState } from 'react';
import { formatQuantity, formatTime, unitLabel } from '../../lib/format';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { getStationStock } from './api';
import { describeKdsError } from './messages';

/**
 * "Mera stock" on the department screen (Mahir 4.5, issuance contract 4.4; design Station): read-only, today's
 * figures of the station's own location as the server sends them, no price. Read when the tab opens and by
 * "Taza karein"; no live events.
 */
const amount = (value: string, uom: string) => (Number(value) === 0 ? '0' : `${formatQuantity(value).text} ${unitLabel(uom)}`);

export function MyStock() {
  const { load, retry } = useKeyedLoad('station-stock', getStationStock, describeKdsError);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');

  const data = load.status === 'live' ? load.data : null;
  const categories = data ? [...new Set(data.rows.map(row => row.category_name ?? ''))].filter(Boolean).sort((a, b) => a.localeCompare(b)) : [];
  const term = search.trim().toLowerCase();
  const rows = data
    ? data.rows.filter(row => (!category || row.category_name === category) && (!term || row.item_name.toLowerCase().includes(term) || (row.item_name_ur ?? '').includes(search.trim())))
    : [];
  const field = 'h-[52px] rounded-control border-2 border-line-strong bg-canvas px-3 text-[18px] font-semibold text-ink outline-none focus:border-primary-500';

  let body;
  if (load.status === 'loading') body = <p className="px-4 py-10 text-center text-[20px] text-ink-secondary">Load ho raha hai…</p>;
  else if (load.status === 'error') {
    body = (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-card bg-danger-50 px-4 py-4 text-[18px] font-semibold text-danger-700">
        {load.message}
        <button type="button" onClick={retry} className="min-h-[48px] rounded-control border-2 border-danger-solid px-4 text-[17px] font-bold">
          Dobara
        </button>
      </div>
    );
  } else if (load.data.location_name === null) {
    body = <p className="rounded-card bg-warning-50 px-4 py-6 text-[20px] font-semibold text-warning-700">Is department ki stock location juri hui nahi. Manager se POS setup mein jorwayen.</p>;
  } else if (load.data.rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[20px] text-ink-secondary">Aaj is station par koi maal nahi.</p>;
  } else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[20px] text-ink-secondary">Is naam ka koi item nahi.</p>;
  } else {
    const head = 'border-b border-line bg-canvas-sunken px-4 py-3 text-[15px] font-bold text-ink-muted';
    const cell = 'border-b border-line px-4 py-3 text-[19px]';
    body = (
      <div className="overflow-x-auto rounded-card border border-line bg-canvas">
        <table aria-label="Mera stock" className="w-full border-separate border-spacing-0 tabular-nums">
          <thead>
            <tr>
              <th scope="col" className={`${head} text-left`}>Item</th>
              <th scope="col" className={`${head} text-left`}>Category</th>
              <th scope="col" className={`${head} text-right`}>Aaj mila</th>
              <th scope="col" className={`${head} text-right`}>Aaj istemal</th>
              <th scope="col" className={`${head} text-right`}>Ab hai</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.item_id} data-testid={`my-stock-${row.item_id}`}>
                <th scope="row" className={`${cell} text-left font-bold text-ink`}>
                  {row.item_name}
                  {row.item_name_ur ? (
                    <span lang="ur" dir="rtl" className="block text-[17px] font-semibold text-ink-secondary">
                      {row.item_name_ur}
                    </span>
                  ) : null}
                </th>
                <td className={`${cell} text-ink-secondary`}>{row.category_name ?? '—'}</td>
                <td className={`${cell} text-right`}>{amount(row.received_today, row.base_uom)}</td>
                <td className={`${cell} text-right`}>{amount(row.used_today, row.base_uom)}</td>
                <td className={`${cell} text-right font-extrabold`}>{amount(row.now, row.base_uom)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <section aria-label="Mera stock" className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-[18px] font-semibold text-ink-secondary">Sirf dekhne ke liye. Is screen se kuch badalta nahi. Kam lag raha ho to Kitchen demand bhejein.</p>
        <span className="flex items-center gap-3">
          {load.status === 'live' ? <span className="text-[16px] text-ink-muted">{formatTime(load.readAt)} par dekha</span> : null}
          <button type="button" onClick={retry} className="min-h-[52px] rounded-control border-2 border-line-strong bg-canvas px-4 text-[18px] font-bold text-ink">
            Taza karein
          </button>
        </span>
      </div>
      <form aria-label="Filter" className="flex flex-wrap items-end gap-3" onSubmit={event => event.preventDefault()}>
        <label className="flex flex-col gap-1 text-[16px] font-bold text-ink-secondary">
          Talash
          <input type="search" value={search} placeholder="Item ka naam" onChange={event => setSearch(event.target.value)} className={`${field} w-[280px]`} />
        </label>
        <label className="flex flex-col gap-1 text-[16px] font-bold text-ink-secondary">
          Category
          <select value={category} onChange={event => setCategory(event.target.value)} className={`${field} w-[240px]`}>
            <option value="">Sab</option>
            {categories.map(name => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </form>
      {body}
      <p className="text-[16px] text-ink-muted">Koi price nahi. {data?.categories_set ? 'Sirf is station ki categories ka maal.' : 'Is station ki location ka saara maal.'}</p>
    </section>
  );
}
