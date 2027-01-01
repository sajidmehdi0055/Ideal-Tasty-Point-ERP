import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, ErrorBox, ErrorState, LoadingState, NoAccessState, PageIntro, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { LeaveDialog, useLeaveGuard } from '../../lib/leave-guard';
import { usePagedList } from '../../lib/paging';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { useMediaQuery } from '../../lib/use-media-query';
import { useAnswer, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { getLinks, getOpeningBalances, getPurchaseTax, listAccounts, setLink } from './api';
import { accountLabel, ACCOUNTS_PATHS, describeAccountsError } from './messages';
import { useSeesOpening } from './OpeningBalances';
import { Block, Footnote, Notice, NotSetUp, Tabs } from './parts';
import { PurchaseTaxPanel } from './PurchaseTaxPanel';
import type { Account, AccountLink, Links, LinkSource, PurchaseTax } from './types';

const DAY_CLOSE = 'Din band hone par';
/** The account named in the form; for the counter's cash "to sort", so that it leaves the counter only once (10.4b contract 3). */
const CHOSEN = 'Jo khata chuna tha';
type Row = readonly [what: string, up: string, from: string, when?: string];

/** The words of picture AutoEntries with the rows of contract 9 added (rules C3, C4, C7, C12 and Cash in) and rule C5, both ways. */
const COUNTER_ROWS: readonly Row[] = [
  ['Bill ki payment', 'Galla / Bank ya wallet / Card / Udhaar', 'Khane ki sale, Delivery charge', DAY_CLOSE],
  ['Discount', 'Discount', 'Bill ki raqam se kam', DAY_CLOSE],
  ['Refund', 'Refund', 'Galla, wohi tareeqa ya udhaar', DAY_CLOSE],
  ['Udhaar ki wasooli', 'Galla / Bank ya wallet', 'Customers ka udhaar', DAY_CLOSE],
  ['Counter ka kharcha (gas, repair …)', 'Us kharche ka khata', 'Counter ka galla', DAY_CLOSE],
  ['Galle se cash handover', 'Office cash', 'Counter ka galla', DAY_CLOSE],
  ['Shift mein cash kam ya zyada', 'Galle mein cash ka farq', 'Counter ka galla', DAY_CLOSE],
  ['Cash out jis ki sirf wajah likhi ho', 'Cash, sort karna baqi', 'Counter ka galla', DAY_CLOSE],
  ['Cash in jis ki sirf wajah likhi ho', 'Counter ka galla', 'Cash, sort karna baqi', DAY_CLOSE],
  ['Rider order le kar gaya, paisa baqi', 'Rider ke paas cash', 'Khane ki sale, Delivery charge', DAY_CLOSE],
  ['Rider ko change (khulla) diya', 'Rider ke paas cash', 'Counter ka galla', DAY_CLOSE],
  ['Rider ne change wapas diya', 'Counter ka galla', 'Rider ke paas cash', DAY_CLOSE],
  ['Rider ne pichle din ke order ka paisa diya', 'Galla / Bank ya wallet / Card / Udhaar', 'Rider ke paas cash', DAY_CLOSE],
  ['Rider ke paas gaya order agle din cancel hua', 'Khane ki sale aur Delivery charge se kam', 'Rider ke paas cash', 'Cancel ke baad jo din band ho'],
  ['Shift ka float pichli ginti se alag ho', 'Counter ka galla', 'Cash, sort karna baqi', DAY_CLOSE],
  ['Rider ne cash jama nahi karaya', 'Rider ke zimme', 'Rider ke paas cash', DAY_CLOSE],
  ['Rider ne apne zimme ka paisa diya', 'Counter ka galla', 'Rider ke zimme', DAY_CLOSE],
  ['Customer ka purana baqaya baad mein likha', 'Customers ka udhaar', 'Owner ka lagaya hua paisa', 'Likhne ke baad jo din band ho'],
];
const STORE_ROWS: readonly Row[] = [
  ['Supplier ka bill', 'Stock; bill ka tax apne khate mein (tab "Kharid ka tax")', 'Suppliers ka baqaya', 'Maal lene ke din'],
  ['Maal lete waqt diya', 'Suppliers ka baqaya', CHOSEN, 'Usi din'],
  ['Maal wapas', 'Suppliers ka baqaya', 'Stock, us bill ka tax', 'Wapsi ke din'],
  ['Supplier ne paisa wapas diya', CHOSEN, 'Suppliers ka baqaya', 'Owner ki OK ke din'],
  ['Supplier ko payment', 'Suppliers ka baqaya', CHOSEN, 'Owner ki OK ke din'],
  ['Supplier ka cheque', 'Suppliers ka baqaya', 'Bank', 'Clear hone ke din'],
  ['Supplier ko galle se diya paisa', 'Suppliers ka baqaya', 'Cash, sort karna baqi: "To sort" mein Cash out se barabar karein', 'Payment ke din'],
  ['Supplier ki payment ulti hui', 'Jis khate se paisa gaya tha', 'Suppliers ka baqaya', 'Ulti ki OK ke din'],
  ['Supplier ka purana baqaya baad mein barhaya', 'Owner ka lagaya hua paisa', 'Suppliers ka baqaya', 'Likhne ke din'],
  ['Zaya maal', 'Zaya (wastage)', 'Stock', 'OK hone ke din'],
  ['Mahine ki ginti', 'Istemal hua maal', 'Stock', 'Mahina band karte waqt'],
  ['Shuru ka stock jo baad mein likha', 'Stock', 'Owner ka lagaya hua paisa', 'Mahina band karte waqt'],
];
const HAND_ROWS: readonly Row[] = [
  ['Tankhwah, kiraya, bijli, internet', 'Us kharche ka khata', 'Office cash / Bank'],
  ['Office cash bank mein jama', 'Bank', 'Office cash'],
  ['Wallet ya card ka paisa bank mein', 'Bank, Bank aur card ki fees', 'Wallet / Card ka paisa'],
  ['Owner ne ghar ke liye nikala', 'Owner ne ghar ke liye nikala', 'Office cash / Bank'],
  ['Machinery ya furniture kharida', 'Machinery aur furniture', 'Office cash / Bank'],
];
/** Cash, card and credit lead to one account of the software and are not linked (contract 5). */
const FIXED_METHODS: readonly [string, string][] = [
  ['Cash', 'Counter ka galla'],
  ['Card', 'Card ka paisa, bank mein aana baqi'],
  ['Udhaar', 'Customers ka udhaar'],
];

/** As the database's acc_link_fits; the server checks again on save. */
export function canTakeLink(account: Account, source: LinkSource): boolean {
  if (!account.active || !account.hand_allowed || account.party_kind !== null) return false;
  if (source === 'METHOD') return account.money_kind === 'BANK' || account.money_kind === 'WALLET';
  if (account.money_kind !== null) return false;
  return account.account_group === 'EXPENSE' || account.account_group === 'FOOD_COST' || (account.account_group === 'ASSET' && account.system_key === null) || account.system_key === 'OWNER_DRAWINGS';
}

const DESCRIPTIONS = {
  rules: 'Jo kaam software mein pehle se hota hai, us ka hisaab dobara nahi likhna parta.',
  links: 'Counter ke kharche aur payment ke tareeqe kis khate mein jayein.',
  tax: 'Kharid aur stock ki entries ab khud banengi, hath se likhne ki zaroorat nahi.',
} as const;

const isMissing = (link: AccountLink) => link.fits !== true;
/** Chosen but not saved: account id by link id, '' = no account. */
type Edits = Readonly<Record<string, string>>;

/**
 * Automatic entries `/accounts/automatic` (Mahir 10.3 contract 5, 9; pictures AutoEntries and Links). First tab: what
 * the software writes by itself and from where. Tab "Kharid ka tax" (`?tab=tax`, Mahir 10.4b): PurchaseTaxPanel. Tab Links (`?tab=links`): which account each expense head and online or
 * bank method leads to; read with `accounts.ledger.view`, changed with `accounts.chart.manage`.
 */
export function AutomaticEntriesPage() {
  const can = useCan();
  if (!can('accounts.ledger.view') && !can('accounts.chart.manage')) {
    return <NoAccessState title="You don't have access to Automatic entries" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <AutomaticEntries />;
}

function AutomaticEntries() {
  const [params, setParams] = useSearchParams();
  const seesTax = useCan()('accounts.ledger.view');
  const asked = params.get('tab');
  const tab = asked === 'links' || (asked === 'tax' && seesTax) ? asked : 'rules';
  const { state, retry, patch } = usePagedList<Links>('links', async () => ({ rows: [await getLinks()], nextCursor: null }), describeAccountsError);
  useRefetchOnFocus(retry);
  const chart = useAnswer('accounts', listAccounts, describeAccountsError);
  // Here, above the tabs: looking at the other tab loses nothing.
  const [edits, setEdits] = useState<Edits>({});
  const [taxChoice, setTaxChoice] = useState<boolean | null>(null);
  const guard = useLeaveGuard(Object.keys(edits).length > 0 || taxChoice !== null);

  const links = state.status === 'live' ? state.rows[0]! : null;
  const missing = links ? [...links.heads, ...links.methods].filter(isMissing).length : 0;

  let body: ReactNode;
  if (tab === 'rules') body = <Rules />;
  else if (tab === 'tax') body = <TaxTab choice={taxChoice} onChoice={setTaxChoice} />;
  else if (chart.value?.length === 0) body = <Block><NotSetUp /></Block>;
  else if (state.status === 'error') body = <ErrorState title="Links nahi khul sake" message={state.message} onRetry={retry} />;
  else if (chart.state.status === 'error') body = <ErrorState title="Chart of accounts nahi khul saki" message={chart.state.message} onRetry={chart.retry} />;
  else if (!links || !chart.value) body = <Block><LoadingState label="Links aa rahe hain…" rows={8} /></Block>;
  else body = <LinksPanel links={links} accounts={chart.value} missing={missing} edits={edits} onEdits={setEdits} onSaved={saved => patch(() => [saved])} />;

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Automatic entries"
        description={DESCRIPTIONS[tab]}
      />
      <Tabs
        label="Automatic entries"
        value={tab}
        options={[
          { value: 'rules', label: 'Kya kahan jata hai' },
          { value: 'links', label: missing > 0 ? `Links (${missing} baqi)` : 'Links' },
          ...(seesTax ? [{ value: 'tax' as const, label: 'Kharid ka tax' }] : []),
        ]}
        onChange={next => setParams(next === 'rules' ? {} : { tab: next }, { replace: true })}
      />
      {body}
      <LeaveDialog guard={guard} message="Nayi pasand abhi save nahi hui. Page chhorne par woh khatam ho jayegi." />
    </div>
  );
}

/* ---------- tax on purchases (10.4b) ---------- */

function TaxTab({ choice, onChoice }: { choice: boolean | null; onChoice: (choice: boolean | null) => void }) {
  const { state, retry, patch } = usePagedList<PurchaseTax | null>(
    'purchase-tax',
    async () => {
      try {
        return { rows: [await getPurchaseTax()], nextCursor: null };
      } catch (error) {
        if (error instanceof ApiError && error.code === 'NOT_SET_UP') return { rows: [null], nextCursor: null };
        throw error;
      }
    },
    describeAccountsError,
  );
  useRefetchOnFocus(retry);
  if (state.status === 'live' && state.rows[0] === null) return <Block><NotSetUp /></Block>;
  return (
    <PurchaseTaxPanel
      tax={state.status === 'live' ? state.rows[0]! : null}
      failure={state.status === 'error' ? state.message : null}
      onRetry={retry}
      choice={choice}
      onChoice={onChoice}
      onSaved={saved => {
        patch(() => [saved]);
        onChoice(null);
      }}
    />
  );
}

/* ---------- what goes where ---------- */

function RulesTable({ id, heading, rows }: { id: string; heading: string; rows: readonly Row[] }) {
  const when = rows.some(row => row[3]);
  return (
    <Block heading={heading} id={id}>
      <div className="overflow-x-auto">
        <table aria-labelledby={id} className="w-full min-w-[640px] table-fixed text-left text-sm">
          <TableHead>
            <tr>
              <TableHeaderCell className="w-[28%]">Kya hua</TableHeaderCell>
              <TableHeaderCell>Kahan barhta hai</TableHeaderCell>
              <TableHeaderCell>Kahan se</TableHeaderCell>
              {when ? <TableHeaderCell className="w-[20%]">Kab</TableHeaderCell> : null}
            </tr>
          </TableHead>
          <TableBody>
            {rows.map(([what, up, from, at]) => (
              <TableRow key={what}>
                <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                  {what}
                </th>
                <TableCell className="py-2.5!">{up}</TableCell>
                <TableCell className="py-2.5!">{from}</TableCell>
                {when ? <TableCell className="py-2.5!">{at}</TableCell> : null}
              </TableRow>
            ))}
          </TableBody>
        </table>
      </div>
    </Block>
  );
}

function Rules() {
  return (
    <>
      <RulesTable id="auto-counter" heading="Counter" rows={COUNTER_ROWS} />
      <RulesTable id="auto-store" heading="Kharid aur stock" rows={STORE_ROWS} />
      <RulesTable id="auto-hand" heading="Yeh hath se likhni hongi" rows={HAND_ROWS} />
      <Footnote>
        Counter ki roz sirf ek entry banti hai (number AE- se shuru), har bill ki alag nahi. Kharid aur stock ke har kaghaz ki apni entry banti hai. Entry par click karne se us din ki day report ya woh kaghaz khulta hai. Khud bani entry koi badal nahi sakta; ghalti asal jagah par theek
        hoti hai (maslan refund ya maal wapas).
      </Footnote>
    </>
  );
}

/* ---------- links ---------- */

/** On a phone the state stands under the account, so that nothing is cut off. */
const useWide = () => useMediaQuery('(min-width: 768px)');

interface LinksPanelProps {
  links: Links;
  accounts: readonly Account[];
  missing: number;
  edits: Edits;
  onEdits: (update: (current: Edits) => Edits) => void;
  onSaved: (links: Links) => void;
}

function LinksPanel({ links, accounts, missing, edits, onEdits, onSaved }: LinksPanelProps) {
  const manages = useCan()('accounts.chart.manage');
  const toast = useToast();
  const seesOpening = useSeesOpening();
  const opening = useKeyedLoad(seesOpening ? 'opening' : null, getOpeningBalances, describeAccountsError).load;
  const wide = useWide();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const all = [...links.heads.map(link => ({ source: 'HEAD' as const, link })), ...links.methods.map(link => ({ source: 'METHOD' as const, link }))];
  const changed = all.filter(({ link }) => edits[link.id] !== undefined);

  function choose(link: AccountLink, accountId: string) {
    setError(undefined);
    onEdits(current => {
      const next = { ...current };
      if (accountId === (link.account?.id ?? '')) delete next[link.id];
      else next[link.id] = accountId;
      return next;
    });
  }

  /** The server takes one link at a time: what is saved leaves the form, the first refusal stops with its reason. */
  async function save() {
    if (submitting) return;
    setSubmitting(true);
    setError(undefined);
    let done = 0;
    for (const { source, link } of changed) {
      try {
        onSaved(await setLink(source, link.id, edits[link.id] || null));
        done += 1;
        onEdits(current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== link.id)));
      } catch (failure) {
        setError(`${link.name}: ${describeAccountsError(failure)}${done > 0 ? ` Is se pehle ke ${done} save ho gaye.` : ''}`);
        break;
      }
    }
    if (done > 0) toast.success({ title: done === 1 ? 'Link save ho gaya' : `${done} links save ho gaye`, detail: 'Agle likhe jane wale dinon par lagega.' });
    setSubmitting(false);
  }

  const row = (source: LinkSource, link: AccountLink, name: string) => (
    <LinkRow key={link.id} source={source} link={link} name={name} accounts={accounts} chosen={edits[link.id]} disabled={submitting} onChoose={manages ? id => choose(link, id) : null} />
  );
  const table = (id: string, heading: string, column: string, rows: ReactNode) => (
    <Block heading={heading} id={id}>
      <div className="overflow-x-auto">
        <table aria-labelledby={id} className="w-full table-fixed text-left text-sm">
          <TableHead>
            <tr>
              <TableHeaderCell className={wide ? 'w-[32%]' : 'w-[38%]'}>{column}</TableHeaderCell>
              <TableHeaderCell className={wide ? 'w-[44%]' : ''}>Kis khate mein jaye</TableHeaderCell>
              {wide ? <TableHeaderCell>Halat</TableHeaderCell> : null}
            </tr>
          </TableHead>
          <TableBody>{rows}</TableBody>
        </table>
      </div>
    </Block>
  );

  return (
    <>
      {opening.status === 'live' && opening.data.entry === null ? (
        <Notice tone="info">
          Pehle yeh links chunein, phir{' '}
          <Link to={ACCOUNTS_PATHS.years} className="underline underline-offset-2">
            Years &amp; months
          </Link>{' '}
          mein purane baqaye save karein: save hote hi shuru se ab tak ke sab din likhe jate hain, aur likhe hue din baad mein nahi badalte.
        </Notice>
      ) : null}
      {missing > 0 ? <Notice tone="warning">{missing} cheezon ka khata nahi chuna ya band hai. Un ka paisa To sort mein jata rahega, kaam nahi rukega.</Notice> : null}
      {table(
        'links-heads',
        'Counter ke kharche',
        'Counter ka kharcha',
        links.heads.length > 0 ? (
          links.heads.map(link => row('HEAD', link, link.name))
        ) : (
          <TableRow>
            <td colSpan={wide ? 3 : 2} className="px-4 py-6 text-center text-[13px] text-ink-muted">
              Counter ke kharchon ki koi list abhi nahi bani.
            </td>
          </TableRow>
        ),
      )}
      {table(
        'links-methods',
        'Payment ke tareeqe',
        'Payment ka tareeqa',
        <>
          {links.methods.map(link => row('METHOD', link, `${link.name} (${link.kind === 'BANK' ? 'bank' : 'online'})`))}
          {FIXED_METHODS.map(([name, account]) => (
            <TableRow key={name}>
              <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                {name}
              </th>
              <TableCell className="py-2.5!">
                {account}
                {wide ? null : <span className="block text-ink-secondary">Pakka, badalta nahi</span>}
              </TableCell>
              {wide ? <TableCell className="py-2.5! text-ink-secondary">Pakka, badalta nahi</TableCell> : null}
            </TableRow>
          ))}
        </>,
      )}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {manages ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[13.5px] text-ink-secondary">Jo din likhe ja chuke hain woh nahi badlenge. Nayi pasand agle dinon par lagegi.</span>
          <Button onClick={() => void save()} loading={submitting} disabled={changed.length === 0}>
            Save karein
          </Button>
        </div>
      ) : null}
      <Footnote>Yeh sirf Owner badal sakta hai. Accountant dekh sakta hai.</Footnote>
    </>
  );
}

interface LinkRowProps {
  source: LinkSource;
  link: AccountLink;
  name: string;
  accounts: readonly Account[];
  /** Not saved yet; undefined: as saved. */
  chosen: string | undefined;
  disabled: boolean;
  /** null: read only. */
  onChoose: ((accountId: string) => void) | null;
}

function LinkRow({ source, link, name, accounts, chosen, disabled, onChoose }: LinkRowProps) {
  const wide = useWide();
  const { account, fits } = link;
  const options = accounts.filter(entry => canTakeLink(entry, source));
  // An account that no longer fits stays readable in its own row, until another one is chosen.
  const kept = account && !options.some(option => option.id === account.id) ? account : null;
  const label = (entry: Account) => `${accountLabel(entry)}${entry.active ? '' : ' (band)'}`;

  let state = <Badge tone="success">Jura hua</Badge>;
  if (chosen !== undefined) state = <Badge tone="info">Save karna baqi</Badge>;
  else if (!account) state = <Badge tone="danger">Khata nahi chuna</Badge>;
  else if (fits !== true) state = <Badge tone="danger">{account.active ? 'Yeh khata ab yahan nahi lagta' : 'Yeh khata band hai'}</Badge>;

  return (
    <TableRow>
      <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink [overflow-wrap:anywhere]">
        {link.active ? name : `${name} (band)`}
      </th>
      <TableCell className="py-2!">
        {onChoose ? (
          <select
            aria-label={`${name}: kis khate mein jaye`}
            value={chosen ?? account?.id ?? ''}
            onChange={event => onChoose(event.target.value)}
            disabled={disabled}
            className="h-10 w-full rounded-control border border-line-strong bg-canvas px-2.5 text-[13px] font-semibold text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted"
          >
            <option value="">{account ? 'Khata hata dein' : 'Khata chunein'}</option>
            {kept ? <option value={kept.id}>{label(kept)}</option> : null}
            {options.map(option => (
              <option key={option.id} value={option.id}>
                {label(option)}
              </option>
            ))}
          </select>
        ) : account ? (
          label(account)
        ) : (
          '–'
        )}
        {wide ? null : <span className="mt-1.5 block">{state}</span>}
      </TableCell>
      {wide ? <TableCell className="py-2.5!">{state}</TableCell> : null}
    </TableRow>
  );
}
