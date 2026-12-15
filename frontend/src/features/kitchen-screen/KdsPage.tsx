import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NoAccessState, PageIntro } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { useExtraLiveTopics, useNotifications } from '../notifications/NotificationsProvider';
import { ConnectionDot, NotConnectedBar, useNotConnected } from './ConnectionBar';
import { KdsBoardView } from './KdsBoardView';
import { isSoundEnabled, setSoundEnabled } from './sound';
import type { KdsDepartment } from './types';
import { KDS_SPARE_TOPIC, KDS_TICKET_TOPIC, useBoardMeta, useKdsBoard } from './use-kds-board';

/**
 * `/kds` — "Kitchen screens", the All departments view for Owner / Manager
 * (pos-2-contract 11.1, 11.4): department chips (All · Pizza · …), the
 * department name on each card, Ready / Undo with `kds.ticket.ready`. It asks
 * KDS_TICKET on the ONE app stream only while it is open (9.5); a chip change
 * reads that department's board (one request). A fresh `hello` carrying
 * KDS_TICKET (nothing caught up) reads the board again.
 */
export function KdsPage() {
  const can = useCan();
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [departments, setDepartments] = useState<KdsDepartment[]>([]);
  const canView = can('kds.ticket.view');
  // A fresh connection caught nothing up: the board is read again (9.5). A resumed one brings the missed events.
  const [freshHellos, setFreshHellos] = useState(0);
  useExtraLiveTopics(canView ? [KDS_TICKET_TOPIC, KDS_SPARE_TOPIC] : [], hello => {
    if (hello.fresh) setFreshHellos(count => count + 1);
  });
  const status = useNotifications()?.status ?? 'connecting';
  const live = status === 'live';
  const notConnected = useNotConnected(live);
  const [sound, setSound] = useState(isSoundEnabled);

  if (!canView) {
    return <NoAccessState who="users with “See department tickets” (kds.ticket.view)" />;
  }

  const chips: { id: string | null; name: string }[] = [{ id: null, name: 'All' }, ...departments];
  return (
    <div className="flex flex-col gap-3">
      <PageIntro
        title="Kitchen screens"
        description="Every department's open tickets, live. Department screens show only their own."
        actions={
          <>
            <ConnectionDot live={live} />
            <button
              type="button"
              aria-pressed={sound}
              onClick={() => {
                setSoundEnabled(!sound);
                setSound(!sound);
              }}
              className="min-h-[44px] rounded-control border border-line-strong px-3 text-sm font-semibold text-ink"
            >
              {sound ? 'Sound on' : 'Sound off'}
            </button>
          </>
        }
      />
      <NotConnectedBar show={notConnected} />
      <div role="group" aria-label="Department" className="flex flex-wrap gap-2">
        {chips.map(chip => {
          const active = chip.id === departmentId;
          return (
            <button
              key={chip.id ?? 'all'}
              type="button"
              aria-pressed={active}
              onClick={() => setDepartmentId(chip.id)}
              className={`min-h-[48px] rounded-full border-2 px-5 text-[17px] font-semibold ${
                active ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'
              }`}
            >
              {chip.name}
            </button>
          );
        })}
      </div>
      {/* A chip change gives a new board (its own read and store). */}
      <DepartmentBoard
        key={departmentId ?? 'all'}
        departmentId={departmentId}
        freshHellos={freshHellos}
        canAct={can('kds.ticket.ready')}
        onDepartments={list => {
          if (departmentId === null) setDepartments(list);
        }}
      />
    </div>
  );
}

function DepartmentBoard({
  departmentId,
  freshHellos,
  canAct,
  onDepartments,
}: {
  departmentId: string | null;
  /** Counts the fresh hellos of the app stream; each new one reads the board again. */
  freshHellos: number;
  canAct: boolean;
  onDepartments: (departments: KdsDepartment[]) => void;
}) {
  const controller = useKdsBoard({ departmentId, autoLoad: true });
  const meta = useBoardMeta(controller.store);
  const { reload } = controller;
  const seenHellos = useRef(freshHellos);
  useEffect(() => {
    if (freshHellos === seenHellos.current) return;
    seenHellos.current = freshHellos;
    reload();
  }, [freshHellos, reload]);
  const report = useRef(onDepartments);
  useLayoutEffect(() => {
    report.current = onDepartments;
  });
  useEffect(() => {
    if (meta.loaded) report.current(meta.departments);
  }, [meta.loaded, meta.departments]);
  return (
    <div className="-mx-1 rounded-card bg-canvas-muted">
      <KdsBoardView controller={controller} canAct={canAct} showDepartment={departmentId === null} />
    </div>
  );
}
