import { NoAccessState } from '../../design-system/components';

/**
 * PLACEHOLDER — replaced by Frontend-KDS (docs/engineering/pos-2-contract.md 11.4, 14).
 *
 * The Frontend-POS branch owns the `/kds` route line and the "Kitchen screens"
 * sidebar entry; the page itself (All departments view, department chips,
 * cards, Ready, sound, connection bar) is built by the Frontend-KDS agent in
 * this folder. This file only keeps the lazy route `kds` building on the
 * Frontend-POS branch: at the merge, Frontend-KDS's KdsPage.tsx replaces it
 * whole (same path, same export name `KdsPage`).
 */
export function KdsPage() {
  return (
    <NoAccessState
      title="Kitchen screens are not built on this branch yet"
      who=""
      message="The All departments view arrives with the Kitchen screen part of POS-2."
    />
  );
}
