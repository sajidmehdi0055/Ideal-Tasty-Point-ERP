import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState, PageIntro, SearchField } from '../../design-system/components';
import { useCurrentUser } from '../../lib/auth';
import { searchSettings, settingGroupsFor } from './settings-list';

/**
 * All settings `/settings` (Mahir 11.2, docs/engineering/mahir-11.2-settings-home-contract.md): every setting that exists
 * today in one place, with a search. Links only: each setting is still changed on the screen that owns it.
 */
export function SettingsHomePage() {
  const user = useCurrentUser();
  const [query, setQuery] = useState('');
  const groups = useMemo(() => settingGroupsFor(user), [user]);
  const shown = useMemo(() => searchSettings(groups, query), [groups, query]);
  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Har setting ek jagah"
        description="Naam par click karein, us ki screen khulegi. Aap ko sirf woh settings dikhti hain jin ki aap ko ijazat hai."
        actions={
          <SearchField
            label="Setting talash karein"
            placeholder="Jaise: tax, table, unit"
            value={query}
            onChange={event => setQuery(event.target.value)}
            onClear={() => setQuery('')}
            className="w-72 max-w-full"
          />
        }
      />
      {shown.length === 0 ? (
        <EmptyState title="Is naam ki koi setting nahi mili" message="Doosra lafz likh kar dekhein." />
      ) : (
        <div className="gap-4 md:columns-2 xl:columns-3">
          {shown.map(group => (
            <section key={group.name} aria-label={group.name} className="mb-4 break-inside-avoid overflow-hidden rounded-card border border-line bg-canvas shadow-card">
              <h3 className="px-4 pb-2 pt-3 text-[15px] font-bold text-ink">{group.name}</h3>
              <ul>
                {group.items.map(entry => (
                  <li key={entry.name} className="border-t border-line">
                    <Link
                      to={entry.to}
                      state={entry.state}
                      className="flex min-h-11 items-center justify-between gap-3 px-4 py-1.5 hover:bg-canvas-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
                    >
                      <span className="text-[14px] font-semibold text-ink">{entry.name}</span>
                      {entry.note ? <span className="text-right text-[13px] text-ink-muted">{entry.note}</span> : null}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
