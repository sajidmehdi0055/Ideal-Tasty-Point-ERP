import { formatTime, karachiDayKey } from '../../../lib/format';
import { URDU_FONT_STACK } from '../../items/urdu';
import { qtyLabel } from './model';
import type { DetailOutput, ProductionDetail } from './types';

/** "18-12-2026 10:30" (Asia/Karachi), as the approved label design. */
export function labelDateTime(iso: string): string {
  const [year, month, day] = karachiDayKey(iso).split('-');
  return `${day}-${month}-${year} ${formatTime(iso)}`;
}

/** Made at of the label: `made_at`, else finalized at, else created at (PRD-0 rows; contract 1.4). */
export function madeAt(production: ProductionDetail): string {
  return production.made_at ?? production.finalized_at ?? production.created_at;
}

/**
 * One expiry label (Mahir 5.6, contract 1.4; design Production.dc.html label preview): item name (upper case),
 * Urdu name, batch number and quantity, made at, use before ("—" without shelf life), location. Black only,
 * no price or cost. Drawn for the receipt printer inside `PrintPortal`; one block per copy.
 */
export function ExpiryLabel({ production, output }: { production: ProductionDetail; output: DetailOutput }) {
  return (
    <div className="expiry-label" data-testid="expiry-label" style={{ breakAfter: 'page', fontFamily: "'Courier New', monospace", fontSize: '12px', lineHeight: 1.5 }}>
      <div style={{ fontWeight: 700, fontSize: '14px' }}>{output.item.name.toUpperCase()}</div>
      {output.item.name_ur ? (
        <div lang="ur" dir="rtl" style={{ fontFamily: URDU_FONT_STACK, fontSize: '14px' }}>
          {output.item.name_ur}
        </div>
      ) : null}
      <div>
        Batch: {production.batch_number} · {qtyLabel(output.quantity, output.pack_label, output.item.base_uom)}
      </div>
      <div>Bana: {labelDateTime(madeAt(production))}</div>
      <div style={{ fontWeight: 700 }}>Use before: {output.use_before ? labelDateTime(output.use_before) : '—'}</div>
      <div>By: {production.location.name}</div>
    </div>
  );
}
