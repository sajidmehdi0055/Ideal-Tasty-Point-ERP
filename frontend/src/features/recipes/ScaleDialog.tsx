import { useState, type FormEvent } from 'react';
import { Button, Input, Modal } from '../../design-system/components';
import { checkScalePercent } from './lines';

/**
 * Mahir 5.2 "Scale %" (mahir-5.2-recipe-tools-contract.md 1.4, 4): one percent
 * multiplies every line quantity of the draft (120 % = 1.2 times), half up
 * to 6 decimals; a batch recipe's output per batch too. Browser only — the
 * user checks the lines and saves a normal new version.
 */
export function ScaleDialog({ batch, onApply, onClose }: { batch: boolean; onApply: (multiplier: bigint) => void; onClose: () => void }) {
  const [percent, setPercent] = useState('');
  const [error, setError] = useState<string>();

  function submit(event: FormEvent) {
    event.preventDefault();
    const checked = checkScalePercent(percent);
    if ('error' in checked) {
      setError(checked.error);
      return;
    }
    onApply(checked.value);
  }

  return (
    <Modal
      open
      size="small"
      title="Har miqdar ko % se badlein"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="scale-form">
            Scale
          </Button>
        </>
      }
    >
      <form id="scale-form" noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Input
          label="Scale %"
          inputMode="decimal"
          autoComplete="off"
          value={percent}
          onChange={event => {
            setPercent(event.target.value);
            setError(undefined);
          }}
          hint="120 makes every quantity 1.2 times; 50 halves it. 1 to 10,000."
          error={error}
        />
        <p className="text-[12.5px] text-ink-secondary">
          {batch
            ? 'Every line quantity and the output per batch change; waste % and extra cost stay. Check them, then save as usual.'
            : 'Every line quantity changes; units and order types stay. Check them, then save as usual.'}
        </p>
      </form>
    </Modal>
  );
}
