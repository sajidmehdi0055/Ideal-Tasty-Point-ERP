import { z } from 'zod';

/**
 * The MENU live data change (docs/engineering/pos-1-contract.md 6.1): no row,
 * only the menu version, so a screen that already holds it does nothing.
 * Exactly these fields (strict).
 */
export const menuLiveFields = z.object({
  menu_version: z.string().regex(/^[1-9][0-9]{0,18}$/),
  live_version: z.string().regex(/^[1-9][0-9]{0,18}$/),
}).strict().refine(value => value.menu_version === value.live_version, 'live_version is the menu version');
export type MenuLiveFields = z.infer<typeof menuLiveFields>;
