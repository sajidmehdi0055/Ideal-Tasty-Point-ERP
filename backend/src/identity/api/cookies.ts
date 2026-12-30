export const REFRESH_COOKIE = 'itp_refresh';
/** TEST SERVER ONLY (identity/test-unlock.ts). */
export const TEST_UNLOCK_COOKIE = 'itp_test_unlock';
const COOKIE_ATTRIBUTES = 'HttpOnly; SameSite=Strict; Path=/api/auth';

/** Minimal RFC 6265 `Cookie` header parser. The first occurrence of a name wins. */
export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const pair of header.split(';')) {
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    let value = pair.slice(index + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (!name || cookies.has(name)) continue;
    try {
      cookies.set(name, decodeURIComponent(value));
    } catch {
      cookies.set(name, value);
    }
  }
  return cookies;
}

export function refreshCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  const maxAge = Math.max(0, Math.floor(maxAgeSeconds));
  return `${REFRESH_COOKIE}=${token}; ${COOKIE_ATTRIBUTES}; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export function clearRefreshCookie(secure: boolean): string {
  return `${REFRESH_COOKIE}=; ${COOKIE_ATTRIBUTES}; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function testUnlockCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  return `${TEST_UNLOCK_COOKIE}=${token}; ${COOKIE_ATTRIBUTES}; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}
