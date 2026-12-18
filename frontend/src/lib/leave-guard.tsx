import { useEffect, useRef } from 'react';
import { useBlocker } from 'react-router-dom';
import { Button, Modal } from '../design-system/components';

/**
 * Unsaved-changes guard: while `dirty`, in-app navigation to another page asks
 * first ("Leave without saving?") and a reload or tab close gets the browser's
 * prompt. `allowLeave()` lets one navigation through (e.g. after a save).
 * Needs a data router (App.tsx, test/auth.tsx).
 */
export function useLeaveGuard(dirty: boolean) {
  const allowed = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !allowed.current && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
  return {
    blocker,
    allowLeave: () => {
      allowed.current = true;
    },
  };
}

export function LeaveDialog({ guard, message }: { guard: ReturnType<typeof useLeaveGuard>; message: string }) {
  const { blocker } = guard;
  return (
    <Modal
      open={blocker.state === 'blocked'}
      size="small"
      title="Leave without saving?"
      onClose={() => blocker.reset?.()}
      footer={
        <>
          <Button variant="secondary" onClick={() => blocker.reset?.()}>
            Keep editing
          </Button>
          <Button variant="danger" onClick={() => blocker.proceed?.()}>
            Discard changes
          </Button>
        </>
      }
    >
      <p className="text-[13.5px] text-ink-secondary">{message}</p>
    </Modal>
  );
}
