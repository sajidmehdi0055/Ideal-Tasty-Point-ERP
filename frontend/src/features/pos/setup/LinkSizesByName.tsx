import { useState } from 'react';
import { Button, Modal, useToast } from '../../../design-system/components';
import { linkSizesByName, previewLinkSizesByName } from '../api';
import { describePosError } from '../messages';
import { plural } from '../../../lib/format';
import { ErrorBanner } from './shared';

/**
 * Mahir 3.1 (mahir-3.1-variants-categories-contract.md D-4): "Link sizes by name" on the Variants page
 * (`menu.manage`; the caller shows it only then). It asks the server how many unlinked item sizes have the name of
 * an active variant, says so in a confirm dialog, and links them on confirm. Names never change.
 */
export function LinkSizesByNameButton({ onLinked }: { onLinked: (menuVersion: string | null) => void }) {
  const toast = useToast();
  const [checking, setChecking] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [problem, setProblem] = useState<string>();
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string>();

  async function check() {
    setChecking(true);
    setProblem(undefined);
    try {
      const answer = await previewLinkSizesByName();
      setLinkError(undefined);
      setCount(answer.count);
    } catch (error) {
      setProblem(`Couldn't count the sizes to link: ${describePosError(error)}`);
    } finally {
      setChecking(false);
    }
  }

  async function link() {
    setLinking(true);
    setLinkError(undefined);
    try {
      const { data, menuVersion } = await linkSizesByName();
      setCount(null);
      toast.success({ title: data.count === 0 ? 'No sizes needed linking' : `${plural(data.count, 'size', 'sizes')} linked` });
      onLinked(menuVersion);
    } catch (error) {
      setLinkError(describePosError(error));
    } finally {
      setLinking(false);
    }
  }

  return (
    <>
      <Button variant="secondary" loading={checking} onClick={() => void check()}>
        Link sizes by name
      </Button>
      {problem ? (
        <span className="basis-full">
          <ErrorBanner>{problem}</ErrorBanner>
        </span>
      ) : null}
      {count !== null ? (
        <Modal
          open
          size="small"
          title="Link sizes by name"
          onClose={() => setCount(null)}
          dismissible={!linking}
          footer={
            count === 0 ? (
              <Button onClick={() => setCount(null)}>Close</Button>
            ) : (
              <>
                <Button variant="secondary" onClick={() => setCount(null)} disabled={linking}>
                  Cancel
                </Button>
                <Button onClick={() => void link()} loading={linking}>
                  Link {plural(count, 'size', 'sizes')}
                </Button>
              </>
            )
          }
        >
          <div className="flex flex-col gap-3 text-[13.5px] text-ink-secondary">
            {count === 0 ? (
              <p>No unlinked sizes have the name of an active variant. Nothing to link.</p>
            ) : (
              <p>
                {plural(count, 'size', 'sizes')} will be linked to the variant with the same name. The names of the sizes don&apos;t change.
              </p>
            )}
            <ErrorBanner>{linkError}</ErrorBanner>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
