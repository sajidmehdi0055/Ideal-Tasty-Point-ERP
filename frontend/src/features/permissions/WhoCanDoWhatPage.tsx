import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Badge,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { roleNameOf } from '../../lib/auth-types';
import { getPermissionMatrix, getWhoCanDoWhat } from './api';
import { describePermissionError } from './messages';
import { BackLink } from './parts';
import { SearchChooser } from './SearchChooser';
import { groupCatalog, type PermissionInfo, type PersonPermissions } from './types';
import { sourceOf, summaryOf } from './who';

/** Roles & permissions → Who can do what (`/admin/permissions/who`, Mahir 7.2). Only shows. Needs `users.manage` (Owner only). */
export function WhoCanDoWhatPage() {
  const can = useCan();
  if (!can('users.manage')) {
    return <NoAccessState title="You don't have access to Roles & permissions" who="an Owner" />;
  }
  return <WhoContent />;
}

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; people: PersonPermissions[]; catalog: PermissionInfo[] };

const CARD_CLASS = 'min-w-0 rounded-card border border-line bg-canvas shadow-card';
/** Both long lists scroll in their own card, so the two look-ups stay near each other (also one above the other at 768 px). */
const LIST_CLASS = 'max-h-[65vh] overflow-auto rounded-b-card border-t border-line focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus';

function WhoContent() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    async function load() {
      setState({ status: 'loading' });
      try {
        const [matrix, people] = await Promise.all([getPermissionMatrix(), getWhoCanDoWhat()]);
        if (!ignore) setState({ status: 'live', people, catalog: groupCatalog(matrix.catalog).flatMap(group => group.items) });
      } catch (error) {
        if (!ignore) setState({ status: 'error', message: describePermissionError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  let body;
  if (state.status === 'live' && state.people.length > 0 && state.catalog.length > 0) {
    body = <LookUps people={state.people} catalog={state.catalog} />;
  } else {
    body = (
      <section aria-label="Who can do what" className={CARD_CLASS}>
        {state.status === 'loading' ? <LoadingState label="Loading people and permissions…" rows={8} /> : null}
        {state.status === 'error' ? (
          <ErrorState title="Couldn't load who can do what" message={state.message} onRetry={() => setReloadToken(token => token + 1)} />
        ) : null}
        {state.status === 'live' ? (
          <EmptyState title="Nothing to show" message="The server did not send its people or permissions. Update the server, then open this page again." />
        ) : null}
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <BackLink to="/admin/permissions">Roles &amp; permissions</BackLink>
        <PageIntro title="Who can do what" description="Look up one person, or one permission. This screen only shows; it changes nothing." />
      </div>
      {body}
    </div>
  );
}

/** The choices live in the address (`?person=…&permission=…`), so back and reload keep them. */
function LookUps({ people, catalog }: { people: PersonPermissions[]; catalog: PermissionInfo[] }) {
  const [params, setParams] = useSearchParams();
  const choose = (name: 'person' | 'permission') => (value: string) =>
    setParams(current => {
      const next = new URLSearchParams(current);
      next.set(name, value);
      return next;
    });
  return (
    <div className="flex flex-wrap items-start gap-5">
      <OnePerson people={people} catalog={catalog} chosen={params.get('person') ?? ''} onChoose={choose('person')} />
      <OnePermission people={people} catalog={catalog} chosen={params.get('permission') ?? ''} onChoose={choose('permission')} />
    </div>
  );
}

interface LookUpProps {
  people: PersonPermissions[];
  catalog: PermissionInfo[];
  chosen: string;
  onChoose: (value: string) => void;
}

function OnePerson({ people, catalog, chosen, onChoose }: LookUpProps) {
  const options = useMemo(() => people.map(person => ({ value: person.id, label: `${person.display_name} (${roleNameOf(person)})` })), [people]);
  const person = people.find(entry => entry.id === chosen);
  return (
    <section aria-label="One person" className={`flex-[3_1_560px] ${CARD_CLASS}`}>
      <div className="flex flex-col gap-3 px-5 py-4">
        <SearchChooser label="Person" options={options} value={chosen} placeholder="Choose a person or type a name…" onChange={onChoose} />
        {person ? <p className="text-[13.5px] text-ink-secondary">{summaryOf(person, catalog)}</p> : null}
      </div>
      {person ? (
        <div className={LIST_CLASS} tabIndex={0} role="region" aria-label={`Permissions of ${person.display_name}, list`}>
          <table className="w-full border-collapse text-left text-[13.5px]" aria-label={`Permissions of ${person.display_name}`}>
            <TableHead>
              <TableRow>
                <TableHeaderCell className="px-5!">Permission</TableHeaderCell>
                <TableHeaderCell className="w-28 px-5!">Can do it</TableHeaderCell>
                <TableHeaderCell className="w-[38%] px-5!">Where it comes from</TableHeaderCell>
              </TableRow>
            </TableHead>
            {groupCatalog(catalog).map(({ group, items }) => (
              <tbody key={group}>
                <tr className="border-t border-line bg-canvas-sunken">
                  <th colSpan={3} scope="rowgroup" className="px-5 py-1.5 text-left text-xs font-semibold text-ink-secondary">
                    {group}
                  </th>
                </tr>
                {items.map(item => {
                  const source = sourceOf(person, item, catalog);
                  return (
                    <tr key={item.code} className="border-t border-line" data-testid={`who-permission-${item.code}`}>
                      <TableCell className="px-5! py-2.5! text-[13.5px]! font-medium">{item.label}</TableCell>
                      <TableCell className="px-5! py-2.5!">
                        <Badge tone={source.has ? 'success' : 'danger'}>{source.has ? 'Yes' : 'No'}</Badge>
                      </TableCell>
                      <TableCell className="px-5! py-2.5! text-[13.5px]! text-ink-secondary! break-words">{source.text}</TableCell>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      ) : chosen ? (
        <EmptyState title="This person cannot be shown" message="There is no such person, or the login is switched off. Choose a person above." />
      ) : (
        <EmptyState title="No person chosen" message="Choose a person to see every permission and where it comes from." />
      )}
    </section>
  );
}

function OnePermission({ people, catalog, chosen, onChoose }: LookUpProps) {
  const options = useMemo(() => catalog.map(item => ({ value: item.code, label: item.label, group: item.group })), [catalog]);
  const item = catalog.find(entry => entry.code === chosen);
  const holders = item ? people.map(person => ({ person, source: sourceOf(person, item, catalog) })).filter(({ source }) => source.has) : [];
  return (
    <section aria-label="One permission" className={`flex-[2_1_360px] ${CARD_CLASS}`}>
      <div className="flex flex-col gap-3 px-5 py-4">
        <SearchChooser label="Permission" options={options} value={chosen} placeholder="Choose a permission or type a word…" onChange={onChoose} />
        {item ? (
          <p className="text-[13.5px] text-ink-secondary">
            {holders.length} {holders.length === 1 ? 'person' : 'people'} can do this.
          </p>
        ) : null}
      </div>
      {item ? (
        holders.length > 0 ? (
          <div className={LIST_CLASS} tabIndex={0} role="region" aria-label="People who can do this, list">
            <ul aria-label="People who can do this" className="divide-y divide-line">
              {holders.map(({ person, source }) => (
                <li key={person.id} className="flex justify-between gap-3 px-5 py-3 text-[13.5px]">
                  <span className="min-w-0 font-medium text-ink break-words">{person.display_name}</span>
                  <span className="min-w-0 text-right text-ink-secondary break-words">{source.text}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null
      ) : chosen ? (
        <EmptyState title="This permission cannot be shown" message="There is no such permission. Choose a permission above." />
      ) : (
        <EmptyState title="No permission chosen" message="Choose a permission to see who can do it." />
      )}
    </section>
  );
}
