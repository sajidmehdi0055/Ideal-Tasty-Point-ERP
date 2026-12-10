import { isIP } from 'node:net';

/**
 * The push endpoint allow-list (design 3.2, SSRF guard). The server POSTs to
 * a URL the browser gave it, so an endpoint is accepted only when ALL hold:
 * https; no user name or password; the default port (an explicit :443 is
 * normalised away, any other port refused); a host NAME (no IP literal)
 * that equals an allow-list entry, or for a `*.` entry ends with it on a
 * whole-label boundary; no fragment; at most 1024 characters. The stored
 * form is the WHATWG-normalised `href`, which also passes the database CHECK.
 */
export const DEFAULT_PUSH_HOSTS = ['fcm.googleapis.com', '*.push.services.mozilla.com', '*.notify.windows.com', 'web.push.apple.com'];
export const MAX_ENDPOINT_LENGTH = 1024;

export function parseHostList(value: string | undefined): string[] {
  if (!value || !value.trim()) return DEFAULT_PUSH_HOSTS;
  return value.split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);
}

function hostAllowed(host: string, allowList: readonly string[]): boolean {
  return allowList.some((entry) => {
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(1); // ".push.services.mozilla.com"
      return host.length > suffix.length && host.endsWith(suffix) && !host.slice(0, -suffix.length).includes('..');
    }
    return host === entry;
  });
}

/** The normalised endpoint, or null when it is not allowed. */
export function allowedEndpoint(raw: string, allowList: readonly string[]): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_ENDPOINT_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.port !== '') return null;
  if (url.hash !== '' || raw.includes('#')) return null;
  const host = url.hostname;
  if (host.startsWith('[') || isIP(host) !== 0 || /^[0-9.]+$/.test(host)) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (!hostAllowed(host, allowList)) return null;
  const href = url.href;
  if (href.length > MAX_ENDPOINT_LENGTH || !/^https:\/\/[a-z0-9.-]+\//.test(href)) return null;
  return href;
}
