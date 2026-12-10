import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Serves the built frontend (`frontend/dist`) from the API on the same port
 * (ADR-0022 local server): one address for the whole ERP, same origin for the
 * app and `/api`, so no CORS and the refresh cookie (Path=/api/auth,
 * SameSite=Strict) works as in development. No new dependency: Node's fs only.
 *
 * - Only GET / HEAD outside `/api`. Every `/api/...` path that no route
 *   matches keeps the normal JSON 404.
 * - A file that exists inside the folder is sent; `..`, encoded slashes,
 *   NUL, dot-files and links pointing outside the folder are refused (404).
 * - A path without a file extension that is not a file (a screen such as
 *   `/inventory/items`) gets `index.html` (the app's router takes over).
 *   A missing path with an extension (`/x.js`) is a 404, so a stale chunk
 *   never comes back as HTML.
 * - Caching: `/assets/*` (Vite's hashed names) one year, immutable;
 *   everything else, especially `index.html`, `no-cache` so an update is
 *   seen on the next load.
 * - The page carries a Content-Security-Policy: scripts, styles, fonts and
 *   connections only from this server; the page's own inline scripts (the
 *   theme script in index.html) are allowed by their SHA-256, computed from
 *   the built file at start; no framing, no plugins, forms only to this server;
 *   workers and the manifest only from this server (P1b service worker).
 * - `/sw.js` and `/manifest.webmanifest` (P1b) are ordinary root files:
 *   JavaScript / manifest MIME types, `no-cache`, scope `/`.
 * - Bodies are sent as buffers, so the existing compression hook
 *   (http/performance-hooks.ts, unchanged) compresses HTML, CSS and JS by
 *   its own rules.
 */

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';

export interface StaticFrontendOptions {
  /** Absolute path of the built frontend folder (must contain index.html). */
  root: string;
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The decoded, checked path parts of the URL, or null when the URL is not acceptable. */
function pathParts(url: string): string[] | null {
  const raw = url.split('?')[0]?.split('#')[0] ?? '';
  // Encoded separators and backslashes are never part of a real file name in dist.
  if (/%2f|%5c|\\/i.test(raw)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const parts = decoded.split('/').filter(part => part !== '');
  // No '.', '..' or hidden files (e.g. .env if one were ever copied there).
  if (parts.some(part => part.startsWith('.'))) return null;
  return parts;
}

/**
 * The policy for index.html. Inline scripts without `src` are allowed by hash
 * (no 'unsafe-inline' for scripts). Inline style attributes written by the
 * app's own code are needed by the UI, so styles allow 'unsafe-inline'.
 */
export function contentSecurityPolicy(indexHtml: string): string {
  const hashes: string[] = [];
  for (const match of indexHtml.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    hashes.push(`'sha256-${createHash('sha256').update(match[1] ?? '', 'utf8').digest('base64')}'`);
  }
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...hashes].join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    // P1b: the service worker (/sw.js) and the web app manifest, from this server only. Stated explicitly, so
    // script-src never has to be loosened for them. Push itself is delivered by the browser, not by a page request.
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

async function regularFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export async function registerStaticFrontend(app: FastifyInstance, options: StaticFrontendOptions): Promise<void> {
  if (!isAbsolute(options.root)) throw new Error('FRONTEND_DIST must be an absolute path');
  const root = await realpath(resolve(options.root));
  const indexPath = join(root, 'index.html');
  const serviceWorkerPath = join(root, 'sw.js');
  if (!(await regularFile(indexPath))) throw new Error(`FRONTEND_DIST has no index.html: ${root}`);
  // Computed once: an update replaces dist while the API is stopped.
  const csp = contentSecurityPolicy(await readFile(indexPath, 'utf8'));

  async function send(reply: FastifyReply, file: string, cacheControl: string) {
    const body = await readFile(file);
    reply.header('content-type', CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream');
    reply.header('cache-control', cacheControl);
    reply.header('x-content-type-options', 'nosniff');
    // P1b: /sw.js sits at the root so its default scope is the whole app; stated explicitly, and never cached
    // long (REVALIDATE below), so an updated worker is picked up on the next visit.
    if (file === serviceWorkerPath) reply.header('service-worker-allowed', '/');
    if (file === indexPath) {
      reply.header('x-frame-options', 'DENY');
      reply.header('referrer-policy', 'same-origin');
      reply.header('content-security-policy', csp);
    }
    return reply.code(200).send(body);
  }

  async function handler(request: FastifyRequest, reply: FastifyReply) {
    const raw = request.url;
    if (raw === '/api' || raw.startsWith('/api/') || raw.startsWith('/api?')) return reply.callNotFound();
    const parts = pathParts(raw);
    if (!parts) return reply.callNotFound();
    if (parts.length > 0) {
      const candidate = resolve(root, ...parts);
      if (isInside(root, candidate) && await regularFile(candidate)) {
        // A link inside dist must not lead outside it.
        const real = await realpath(candidate);
        if (!isInside(root, real)) return reply.callNotFound();
        const cache = parts[0] === 'assets' && parts.length > 1 ? IMMUTABLE : REVALIDATE;
        return send(reply, real, real === indexPath ? REVALIDATE : cache);
      }
      // A missing file with an extension is a real 404, never the app page.
      if (extname(parts[parts.length - 1] ?? '') !== '') return reply.callNotFound();
    }
    return send(reply, indexPath, REVALIDATE);
  }

  app.get('/*', handler);
  app.get('/', handler);
  app.log.info({ root: root.split(sep).slice(-2).join('/') }, 'Serving the built frontend');
}
