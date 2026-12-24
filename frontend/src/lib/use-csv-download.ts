import { useState } from 'react';
import { useToast } from '../design-system/components';
import { saveDownload } from './api-client';

/**
 * Saves a CSV file the server made (stock and sales reports, supplier ledger, price list); a failure is a toast with
 * `title` and the reason from `describe`.
 */
export function useCsvDownload(
  download: () => Promise<{ blob: Blob; filename: string }>, describe: (error: unknown) => string, title = "Couldn't download the file",
) {
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);
  async function exportCsv() {
    setDownloading(true);
    try {
      saveDownload(await download());
    } catch (error) {
      toast.error({ title, detail: describe(error) });
    } finally {
      setDownloading(false);
    }
  }
  return { downloading, exportCsv };
}
