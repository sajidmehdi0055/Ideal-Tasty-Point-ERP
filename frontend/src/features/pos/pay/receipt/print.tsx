import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { safeStorageGet, safeStorageSet } from '../../../../lib/safe-storage';

/**
 * Printing on the POS (docs/engineering/pos-3-contract.md 10.1): the browser
 * draws the receipt from the answer and prints with `window.print()` and an
 * 80 mm stylesheet (black only), through a portal outside the app — the
 * POS-2 KitchenSlip pattern. Chrome on each POS PC runs with
 * `--kiosk-printing`, so no dialog appears. A 58 mm printer is a device
 * switch (`pos.receipt_width` = "58" in localStorage); "Print receipt after
 * payment" is a device setting too (`pos.print_receipt`, default on).
 */
export const PRINT_ROOT_ID = 'pos-receipt-print';
export const RECEIPT_WIDTH_KEY = 'pos.receipt_width';
export const AUTO_PRINT_KEY = 'pos.print_receipt';

function local(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 80 (default) or 58 mm paper. */
export function receiptWidthMm(): 80 | 58 {
  const store = local();
  return store && safeStorageGet(store, RECEIPT_WIDTH_KEY) === '58' ? 58 : 80;
}

/** "Print receipt after payment" (default on). */
export function autoPrintEnabled(): boolean {
  const store = local();
  return !(store && safeStorageGet(store, AUTO_PRINT_KEY) === 'off');
}

export function setAutoPrint(on: boolean): void {
  const store = local();
  if (store) safeStorageSet(store, AUTO_PRINT_KEY, on ? 'on' : 'off');
}

export function printCss(widthMm: 80 | 58 = receiptWidthMm()): string {
  const content = widthMm === 58 ? 50 : 72;
  return `
@media screen { #${PRINT_ROOT_ID} { display: none; } }
@media print {
  @page { size: ${widthMm}mm auto; margin: 0; }
  body > *:not(#${PRINT_ROOT_ID}) { display: none !important; }
  #${PRINT_ROOT_ID} { display: block; width: ${content}mm; margin: 0 auto; padding: 2mm 0; color: #000; background: #fff; }
  #${PRINT_ROOT_ID} * { color: #000 !important; background: transparent !important; }
}`;
}

/**
 * The one print-and-close of the POS prints (receipts, kitchen slips, A4): once the print content is in the page,
 * `window.print()` once, then `onDone` once (on `afterprint` or when print() returns, whichever comes first).
 * `catchPrintError` false lets an error of print() surface (the kitchen slip).
 */
export function usePrintOnce(onDone: () => void, catchPrintError = true): void {
  useEffect(() => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      onDone();
    };
    window.addEventListener('afterprint', finish);
    // After the content is in the page: print() blocks in most browsers until the dialog closes.
    const timer = window.setTimeout(() => {
      try {
        window.print();
      } catch (error) {
        // A browser without print (tests, kiosk misconfigured): nothing to do, unless the caller wants it seen.
        if (!catchPrintError) throw error;
      } finally {
        finish();
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
    };
  }, [onDone, catchPrintError]);
}

/** Renders `children` outside the app (print only) and opens the print once; `onDone` after printing. */
export function PrintPortal({ children, onDone }: { children: ReactNode; onDone: () => void }) {
  usePrintOnce(onDone);
  return createPortal(
    <div id={PRINT_ROOT_ID} data-testid="print-root">
      <style>{printCss()}</style>
      {children}
    </div>,
    document.body,
  );
}
