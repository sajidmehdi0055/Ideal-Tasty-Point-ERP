import { useState, type ReactNode } from 'react';
import { Badge, Button, ErrorBox, ErrorState, Input, LoadingState, Modal, NoAccessState, PageIntro, Select, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { DownloadIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { newIdempotencyKey } from '../../lib/idempotency';
import { useAnswer, useCsvDownload, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { createAccount, downloadAccountsCsv, listAccounts, updateAccount } from './api';
import { describeAccountsError, GROUP_HEADINGS, MONEY_KIND_LABELS } from './messages';
import { Block, Footnote, NotSetUp } from './parts';
import { ACCOUNT_CODE_PATTERN, ACCOUNT_GROUPS, ACCOUNT_NAME_MAX, MONEY_KINDS, type Account, type AccountGroup, type AccountPatch, type MoneyKind } from './types';

/** The two columns of picture Main. */
const SIDES: readonly (readonly AccountGroup[])[] = [
  ['ASSET', 'LIABILITY', 'OWNER'],
  ['INCOME', 'FOOD_COST', 'EXPENSE'],
];
const GROUP_OPTIONS = ACCOUNT_GROUPS.map(value => ({ value, label: GROUP_HEADINGS[value] }));

/**
 * Khaton ki list `/accounts/chart` (Mahir 10.1 contract 7; picture Main): the chart in its six fixed groups. Seen with
 * `accounts.ledger.view` or `accounts.chart.manage`; "Naya khata" and "Badlein" need `accounts.chart.manage`. An
 * account is switched off, never deleted.
 */
export function ChartPage() {
  const can = useCan();
  if (!can('accounts.ledger.view') && !can('accounts.chart.manage')) {
    return <NoAccessState title="You don't have access to Chart of accounts" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <Chart />;
}

function Chart() {
  const manages = useCan()('accounts.chart.manage');
  const { state, value: accounts, retry } = useAnswer('accounts', listAccounts, describeAccountsError);
  useRefetchOnFocus(retry);
  const csv = useCsvDownload(downloadAccountsCsv, describeAccountsError);
  const [dialog, setDialog] = useState<Account | 'new' | null>(null);
  const setUp = accounts !== null && accounts.length > 0;

  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState title="Chart of accounts nahi khul saki" message={state.message} onRetry={retry} />;
  else if (!accounts) body = <LoadingState label="Chart of accounts aa rahi hai…" rows={8} />;
  else if (!setUp) body = <Block><NotSetUp /></Block>;
  else {
    body = (
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
        {SIDES.map(groups => (
          <div key={groups[0]} className="flex min-w-0 flex-col gap-5">
            {groups.map(group => {
              const rows = accounts.filter(account => account.account_group === group);
              return (
                <Block key={group} heading={GROUP_HEADINGS[group]} id={`accounts-group-${group}`}>
                  <div className="overflow-x-auto">
                    <table aria-labelledby={`accounts-group-${group}`} className="w-full text-left text-sm">
                      <TableHead>
                        <tr>
                          <TableHeaderCell className="w-[16%]">Code</TableHeaderCell>
                          <TableHeaderCell>Khata</TableHeaderCell>
                          <TableHeaderCell className="w-[24%]">Kaun likhta hai</TableHeaderCell>
                          {manages ? (
                            <TableHeaderCell className="w-[90px]">
                              <span className="sr-only">Kaam</span>
                            </TableHeaderCell>
                          ) : null}
                        </tr>
                      </TableHead>
                      <TableBody>
                        {rows.map(account => (
                          <TableRow key={account.id}>
                            <TableCell className="tabular-nums">{account.code}</TableCell>
                            <th scope="row" className="px-4 py-3 text-left text-sm font-semibold text-ink">
                              <span className="flex flex-wrap items-center gap-2">
                                {account.name}
                                {account.money_kind ? <Badge tone="info">{MONEY_KIND_LABELS[account.money_kind]}</Badge> : null}
                                {account.active ? null : <Badge tone="neutral">Band</Badge>}
                              </span>
                            </th>
                            <TableCell className={`font-semibold ${account.hand_allowed ? 'text-warning-700' : 'text-success-700'}`}>{account.hand_allowed ? 'Hath se' : 'Khud'}</TableCell>
                            {manages ? (
                              <TableCell>
                                <Button size="xs" variant="secondary" aria-label={`Badlein: ${account.name}`} onClick={() => setDialog(account)}>
                                  Badlein
                                </Button>
                              </TableCell>
                            ) : null}
                          </TableRow>
                        ))}
                        {rows.length === 0 ? (
                          <tr>
                            <td colSpan={manages ? 4 : 3} className="px-4 py-5 text-center text-[13px] text-ink-muted">
                              Is group mein koi khata nahi.
                            </td>
                          </tr>
                        ) : null}
                      </TableBody>
                    </table>
                  </div>
                </Block>
              );
            })}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Chart of accounts"
        description="Har rupaya in mein se kisi do khaton mein likha jata hai."
        actions={
          setUp ? (
            <>
              <Button variant="secondary" onClick={() => void csv.run()} loading={csv.downloading}>
                <DownloadIcon className="h-4 w-4" /> CSV (Excel)
              </Button>
              {manages ? <Button onClick={() => setDialog('new')}>Naya khata</Button> : null}
            </>
          ) : null
        }
      />
      {setUp ? (
        <p className="flex flex-wrap gap-x-5 gap-y-1 text-[13.5px] text-ink-secondary">
          <span>
            <b className="text-success-700">Khud</b> software khud likhta hai
          </span>
          <span>
            <b className="text-warning-700">Hath se</b> Accountant ya Manager likhta hai
          </span>
        </p>
      ) : null}
      {body}
      {setUp ? (
        <Footnote>
          Har customer aur supplier ka alag khata yahan nahi banta: un ka naam entry ke saath likha jata hai, is liye list chhoti aur report tez rehti hai. Jis cash ka pata na ho kahan gaya, woh "sort karna
          baqi" mein dikhta rehta hai jab tak koi use sahi khate mein na daale. Jis khate mein entry ho chuki ho woh band ho sakta hai, delete nahi.
        </Footnote>
      ) : null}
      {dialog ? (
        <AccountDialog
          account={dialog === 'new' ? null : dialog}
          onSaved={() => {
            setDialog(null);
            retry();
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}

/** Naya khata (always an ordinary account, written by hand) and Badlein: code, name, group and on / off. */
function AccountDialog({ account, onSaved, onClose }: { account: Account | null; onSaved: () => void; onClose: () => void }) {
  const toast = useToast();
  const [code, setCode] = useState(account?.code ?? '');
  const [name, setName] = useState(account?.name ?? '');
  const [group, setGroup] = useState<AccountGroup | ''>(account?.account_group ?? '');
  const [active, setActive] = useState(account?.active ?? true);
  const [moneyMark, setMoneyMark] = useState<MoneyKind | ''>(account?.money_kind ?? '');
  const [errors, setErrors] = useState<{ code?: string | undefined; name?: string | undefined; group?: string | undefined }>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [requestKey] = useState(newIdempotencyKey);
  const system = account?.system_key != null;
  // Cash, bank or wallet: only an ordinary asset account (Mahir 10.2 contract 7); another group takes the mark away.
  const takesMark = !system && group === 'ASSET';
  const moneyKind = takesMark ? moneyMark || null : null;
  const markChanged = !system && moneyKind !== (account?.money_kind ?? null);
  const dirty = markChanged || code !== (account?.code ?? '') || name !== (account?.name ?? '') || group !== (account?.account_group ?? '') || active !== (account?.active ?? true);

  async function save() {
    const found: typeof errors = {};
    if (!ACCOUNT_CODE_PATTERN.test(code.trim())) found.code = 'Code 1 se 12 huroof ya hindse ka hota hai ("." aur "-" bhi), shuru harf ya hindse se.';
    if (!name.trim()) found.name = 'Khate ka naam likhein.';
    if (!group) found.group = 'Group chunein.';
    setErrors(found);
    setFormError(undefined);
    if (Object.keys(found).length > 0 || !group) return;
    setSubmitting(true);
    try {
      let saved: Account;
      if (account) {
        const patch: AccountPatch = {
          ...(code.trim() !== account.code ? { code: code.trim() } : {}),
          ...(name.trim() !== account.name ? { name: name.trim() } : {}),
          ...(group !== account.account_group ? { account_group: group } : {}),
          ...(active !== account.active ? { active } : {}),
          ...(markChanged ? { money_kind: moneyKind } : {}),
        };
        if (Object.keys(patch).length === 0) return onClose();
        saved = await updateAccount(account.id, patch);
      } else {
        saved = await createAccount({ code: code.trim(), name: name.trim(), account_group: group, ...(moneyKind ? { money_kind: moneyKind } : {}) }, requestKey);
      }
      toast.success({ title: account ? 'Khata badal gaya' : 'Naya khata ban gaya', detail: `${saved.code} · ${saved.name}` });
      onSaved();
    } catch (error) {
      const text = describeAccountsError(error);
      if (error instanceof ApiError && error.code === 'ACCOUNT_CODE_EXISTS') setErrors({ code: text });
      else if (error instanceof ApiError && error.code === 'ACCOUNT_NAME_EXISTS') setErrors({ name: text });
      else setFormError(text);
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={account ? `Khata badlein: ${account.code}` : 'Naya khata'}
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Wapas
          </Button>
          <Button onClick={() => void save()} loading={submitting}>
            Save karein
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        {formError ? <ErrorBox>{formError}</ErrorBox> : null}
        <Input label="Code" value={code} maxLength={12} onChange={event => setCode(event.target.value)} error={errors.code} disabled={submitting} data-autofocus />
        <Input label="Khate ka naam" value={name} maxLength={ACCOUNT_NAME_MAX} onChange={event => setName(event.target.value)} error={errors.name} disabled={submitting} />
        <Select
          label="Group"
          options={GROUP_OPTIONS}
          placeholder="Group chunein"
          value={group}
          onChange={event => setGroup(event.target.value as AccountGroup)}
          error={errors.group}
          disabled={submitting || system}
          hint={system ? 'Is khate mein software khud likhta hai: group nahi badalta.' : account ? 'Entry ho chuki ho to group nahi badalta.' : undefined}
        />
        {takesMark ? (
          <Select
            label="Cash, bank ya wallet"
            options={[{ value: '', label: 'In mein se koi nahi' }, ...MONEY_KINDS.map(value => ({ value, label: MONEY_KIND_LABELS[value] }))]}
            value={moneyMark}
            onChange={event => setMoneyMark(event.target.value as MoneyKind | '')}
            disabled={submitting}
            hint="Jis khate mein paisa rakha hai (galla, bank account, JazzCash) us par lagayein. Purane baqaye mein us ki raqam likhna lazmi hota hai."
          />
        ) : null}
        {account ? (
          <Select
            label="Halat"
            options={[
              { value: 'on', label: 'Chalu' },
              { value: 'off', label: 'Band' },
            ]}
            value={active ? 'on' : 'off'}
            onChange={event => setActive(event.target.value === 'on')}
            disabled={submitting || system}
            hint={system ? 'Software ka khata band nahi ho sakta.' : 'Band khate mein hath se nayi entry nahi hoti. Purani entries rehti hain.'}
          />
        ) : (
          <p className="text-xs text-ink-muted">Naya khata hath se likha jata hai. Banne ke baad delete nahi hota, sirf band hota hai.</p>
        )}
      </div>
    </Modal>
  );
}
