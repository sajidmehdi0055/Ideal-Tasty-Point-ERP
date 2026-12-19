import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Button, Input, PageIntro, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { LeaveDialog, useLeaveGuard } from '../../../lib/leave-guard';
import { createMenuItem, listCategories } from '../api';
import { describePosError, existingIdOf, invalidPartIndexes } from '../messages';
import { formatRs, moneyInputError, normalizeExtra, normalizeMoney, toPaisa } from '../money';
import type { CreateDeal } from '../types';
import {
  ALL_PAGE,
  BackLink,
  basePath,
  headerBody,
  HeaderFields,
  headerFieldError,
  NoAddAccess,
  Section,
  useReference,
  validateHeader,
  type HeaderErrors,
  type HeaderValues,
} from './item-form-shared';
import {
  dealNormalPaisa,
  dealSaving,
  emptyPart,
  PartsEditor,
  partNormalPaisa,
  partsSignature,
  partsToInput,
  validateParts,
  type OptionDraft,
  type PartDraft,
} from './PartsEditor';
import { ErrorBanner, UrduText } from './shared';
import { timingText } from '../timing';
import { TimingFields, timingDraftError, timingFromDraft, TIMING_OFF, type TimingDraft } from './timing-fields';

/**
 * Mahir 3.2 (D-1, D-2): a NEW deal in four steps — 1 Details → 2 Parts →
 * 3 Price → 4 Check and save — with the same header fields, PartsEditor and
 * checks as the item form, and ONE `POST /api/pos/menu/items` at the end.
 * Back / Next keep what was entered; leaving with unsaved data asks first.
 * The parts' normal price and the saving are shown here only (never on a bill).
 */
export const DEAL_STEPS = ['Details', 'Parts', 'Price', 'Check and save'] as const;
type Step = 1 | 2 | 3 | 4;

const EMPTY_HEADER: HeaderValues = { name: '', nameUr: '', code: '', categoryId: '', departmentId: '', sort: '0' };

export function DealWizard() {
  const can = useCan();
  const allowed = can('menu.manage') && can('menu.price');
  if (!allowed) return <NoAddAccess kind="DEAL" />;
  return <DealWizardSteps />;
}

function DealWizardSteps() {
  const navigate = useNavigate();
  const toast = useToast();
  const categories = useReference(() => listCategories({ active: true, limit: ALL_PAGE }));
  const [step, setStep] = useState<Step>(1);
  const [values, setValues] = useState<HeaderValues>(EMPTY_HEADER);
  const [parts, setParts] = useState<PartDraft[]>(() => [emptyPart('FIXED')]);
  const [price, setPrice] = useState('');
  /** Mahir 3.4 (D-4): the deal's own timing, chosen with the details (step 1). */
  const [timing, setTiming] = useState<TimingDraft>(TIMING_OFF);
  const [timingError, setTimingError] = useState<string | null>(null);
  const [errors, setErrors] = useState<HeaderErrors>({});
  const [partErrors, setPartErrors] = useState<Record<number, string>>({});
  const [listError, setListError] = useState<string>();
  const [priceError, setPriceError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [existingId, setExistingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [startParts] = useState(() => partsSignature(parts));

  const dirty =
    JSON.stringify(values) !== JSON.stringify(EMPTY_HEADER) || partsSignature(parts) !== startParts || price.trim() !== '' || timing.on;
  const guard = useLeaveGuard(dirty);

  function checkDetails(): boolean {
    const problems = validateHeader(values, 'DEAL');
    const timingProblem = timingDraftError(timing);
    setErrors(problems);
    setTimingError(timingProblem);
    return Object.keys(problems).length === 0 && !timingProblem;
  }
  function checkParts(): boolean {
    const check = validateParts(parts);
    setPartErrors(check.parts);
    setListError(check.list);
    return !check.list && Object.keys(check.parts).length === 0;
  }
  function checkPrice(): boolean {
    const problem = moneyInputError(price) ?? undefined;
    setPriceError(problem);
    return !problem;
  }

  function next() {
    if (step === 1 && checkDetails()) setStep(2);
    else if (step === 2 && checkParts()) setStep(3);
    else if (step === 3 && checkPrice()) setStep(4);
  }
  function back() {
    if (step > 1) setStep((step - 1) as Step);
  }

  async function save() {
    setFormError(undefined);
    setExistingId(null);
    if (!checkDetails()) return setStep(1);
    if (!checkParts()) return setStep(2);
    if (!checkPrice()) return setStep(3);
    const sellTiming = timingFromDraft(timing);
    const body: CreateDeal = {
      kind: 'DEAL',
      ...headerBody(values),
      price: normalizeMoney(price)!,
      parts: partsToInput(parts),
      ...(sellTiming ? { timing: sellTiming } : {}),
    };
    setSaving(true);
    try {
      const { data, menuVersion } = await createMenuItem(body);
      toast.success({ title: `${data.name} added`, detail: 'The deal is on the menu now.' });
      guard.allowLeave();
      navigate(`${basePath('DEAL')}/${data.id}`, { replace: true, state: { item: data, menuVersion } });
    } catch (error) {
      setSaving(false);
      const field = headerFieldError(error);
      if (field) {
        setErrors(field);
        setExistingId(existingIdOf(error));
        setStep(1);
        return;
      }
      const marked = invalidPartIndexes(error);
      if (marked.length > 0) {
        setPartErrors(Object.fromEntries(marked.map(index => [index, 'Check the options of this part.'])));
        setListError(describePosError(error));
        setStep(2);
        return;
      }
      setFormError(describePosError(error));
    }
  }

  const change = (patch: Partial<HeaderValues>) => setValues(current => ({ ...current, ...patch }));
  const normal = dealNormalPaisa(parts);
  const savingFigures = dealSaving(normal, normalizeMoney(price));
  const category = categories.find(row => row.id === values.categoryId);

  return (
    <div className="flex flex-col gap-4">
      <BackLink kind="DEAL" />
      <PageIntro title="New deal" description="One fixed price; parts are fixed items or a choice between items." />
      <StepBar step={step} />
      {step === 1 ? (
        <Section title="Details">
          <HeaderFields kind="DEAL" values={values} errors={errors} onChange={change} categories={categories} departments={[]} readOnly={false} />
          {existingId ? (
            <Link to={`/pos-setup/menu/${existingId}`} className="text-[13px] font-semibold text-ink underline">
              Open the existing one
            </Link>
          ) : null}
        </Section>
      ) : null}
      {step === 1 ? (
        <Section title="Timing" description="Deal kis din, kis waqt bikegi (deal ke hisse deal ka waqt maante hain). Band ho to category ka waqt (agar ho), warna hamesha.">
          <TimingFields value={timing} onChange={setTiming} inherited={category?.timing ?? null} error={timingError} />
        </Section>
      ) : null}
      {step === 2 ? (
        <Section title="Parts" description="Fixed: always the same item. Choice: the customer picks one of two or more items; an option may cost extra.">
          <PartsEditor parts={parts} onChange={setParts} errors={partErrors} readOnly={false} canPrice />
          <ErrorBanner>{listError}</ErrorBanner>
        </Section>
      ) : null}
      {step === 3 ? (
        <Section title="Price">
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
            <PartsTable parts={parts} />
            <PricePanel normal={normal} price={price} onPrice={setPrice} error={priceError} saving={savingFigures} />
          </div>
        </Section>
      ) : null}
      {step === 4 ? (
        <Section title="Check and save" description="Nothing is saved until you press Save deal.">
          <dl className="grid gap-x-6 gap-y-2 text-[13.5px] md:grid-cols-[160px_1fr]" data-testid="deal-summary">
            <dt className="text-ink-muted">Name</dt>
            <dd className="font-semibold text-ink">
              {values.name.trim()}
              <UrduText>{values.nameUr.trim() || null}</UrduText>
            </dd>
            <dt className="text-ink-muted">Category</dt>
            <dd className="text-ink">{category?.name ?? '—'}</dd>
            <dt className="text-ink-muted">Code</dt>
            <dd className="text-ink">{values.code.trim() || '—'}</dd>
            <dt className="text-ink-muted">Timing</dt>
            <dd className="text-ink" data-testid="deal-summary-timing">
              {timing.on ? timingText(timingFromDraft(timing)!) : category?.timing ? `Category ka waqt: ${timingText(category.timing)}` : 'Hamesha'}
            </dd>
            <dt className="text-ink-muted">Deal price</dt>
            <dd className="font-bold tabular-nums text-ink">{formatRs(normalizeMoney(price) ?? '0.00')}</dd>
            <dt className="text-ink-muted">Parts&apos; normal price</dt>
            <dd className="tabular-nums text-ink">
              {formatRs(normal)}
              {savingFigures ? <span className="ml-2 font-semibold text-success-700">Customer saves {formatRs(savingFigures.amount)}</span> : null}
            </dd>
          </dl>
          <PartsTable parts={parts} />
          <ErrorBanner>{formError}</ErrorBanner>
        </Section>
      ) : null}
      <div className="flex justify-end gap-2">
        <Link to={basePath('DEAL')} className="inline-flex h-10 items-center px-4 text-[13px] font-semibold text-ink-secondary hover:text-ink">
          Cancel
        </Link>
        {step > 1 ? (
          <Button variant="secondary" onClick={back} disabled={saving}>
            Back
          </Button>
        ) : null}
        {step < 4 ? (
          <Button onClick={next}>Next</Button>
        ) : (
          <Button loading={saving} onClick={() => void save()}>
            Save deal
          </Button>
        )}
      </div>
      <LeaveDialog guard={guard} message="The new deal is not saved yet. If you leave now, what you entered is lost." />
    </div>
  );
}

function StepBar({ step }: { step: Step }) {
  return (
    <ol aria-label="Steps" className="flex flex-wrap items-center gap-x-2 gap-y-2 rounded-card border border-line bg-canvas px-4 py-3 shadow-card">
      {DEAL_STEPS.map((label, index) => {
        const number = index + 1;
        const done = number < step;
        const current = number === step;
        return (
          <li
            key={label}
            aria-current={current ? 'step' : undefined}
            data-state={done ? 'done' : current ? 'current' : 'next'}
            className="flex items-center gap-2 text-[13px]"
          >
            {index > 0 ? <span aria-hidden="true" className={`h-px w-6 ${done || current ? 'bg-success-600' : 'bg-line'}`} /> : null}
            <span
              aria-hidden="true"
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                done ? 'bg-success-600 text-on-action' : current ? 'bg-action text-on-action' : 'bg-canvas-sunken text-ink-secondary'
              }`}
            >
              {done ? '✓' : number}
            </span>
            <span className={current ? 'font-bold text-ink' : done ? 'font-semibold text-success-700' : 'text-ink-muted'}>
              {label}
              {done ? <span className="sr-only"> (done)</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function optionText(option: OptionDraft, kind: PartDraft['kind']): string {
  const extra = kind === 'CHOICE' ? normalizeExtra(option.extra) : null;
  const plus = extra !== null && (toPaisa(extra) ?? 0n) > 0n ? ` +${formatRs(extra)}` : '';
  return `${option.item_name} ${option.size_name} (${formatRs(option.price)})${plus}`;
}

/** The parts with their normal price (quantity × the cheapest option's size price). */
function PartsTable({ parts }: { parts: PartDraft[] }) {
  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell>Part</TableHeaderCell>
          <TableHeaderCell>Kind</TableHeaderCell>
          <TableHeaderCell>Options</TableHeaderCell>
          <TableHeaderCell className="text-right">Normal price</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {parts.map((part, index) => {
          const normal = partNormalPaisa(part);
          return (
            <TableRow key={part.key}>
              <TableCell className="font-semibold" data-testid={`price-part-${index}`}>
                {part.quantity.trim()} × {part.label.trim()}
              </TableCell>
              <TableCell>{part.kind === 'FIXED' ? <Badge>Fixed</Badge> : <Badge tone="info">Choice</Badge>}</TableCell>
              <TableCell className="text-[12.5px] text-ink-secondary">
                {part.options.map(option => (
                  <span key={option.size_id} className="block">
                    {optionText(option, part.kind)}
                  </span>
                ))}
              </TableCell>
              <TableCell className="text-right tabular-nums" data-testid={`normal-part-${index}`}>
                {normal === null ? '—' : formatRs(normal)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function PricePanel({
  normal,
  price,
  onPrice,
  error,
  saving,
}: {
  normal: bigint;
  price: string;
  onPrice: (value: string) => void;
  error: string | undefined;
  saving: ReturnType<typeof dealSaving>;
}) {
  return (
    <aside aria-label="Deal price" className="flex flex-col gap-3 rounded-card border border-line bg-canvas-sunken p-4">
      <p className="flex items-baseline justify-between gap-2 text-[13.5px] text-ink-secondary">
        <span>Parts&apos; normal price</span>
        <span className="font-semibold tabular-nums text-ink" data-testid="normal-price">
          {formatRs(normal)}
        </span>
      </p>
      <Input label="Deal price (Rs)" required inputMode="decimal" value={price} onChange={event => onPrice(event.target.value)} error={error} />
      {saving ? (
        <p className="text-[13.5px] font-semibold text-success-700" data-testid="customer-saves">
          Customer saves {formatRs(saving.amount)} ({saving.percent.toString()}%)
        </p>
      ) : null}
      <p className="text-[12px] text-ink-muted">For a choice part the cheapest option is counted. The normal price is shown here only, never on the bill.</p>
    </aside>
  );
}

