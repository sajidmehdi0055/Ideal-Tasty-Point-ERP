import type { FastifyReply } from 'fastify';
import { NEXT_CURSOR_HEADER, RESULT_TRUNCATED_HEADER, type Page } from '../validation/paging.js';

/**
 * Sends one page as a plain JSON array (the body shape every list already
 * has). When more rows follow: `X-Next-Cursor` (pass it back as `?cursor=`)
 * and `X-Result-Truncated: true`.
 */
export function sendPage<T>(reply: FastifyReply, page: Page<T>): T[] {
  if (page.next_cursor) {
    reply.header(NEXT_CURSOR_HEADER, page.next_cursor);
    reply.header(RESULT_TRUNCATED_HEADER, 'true');
  }
  return page.rows;
}

/**
 * A JSON value for a response header, ASCII only (security review 2026-12-10):
 * every character outside printable ASCII is written as a JSON `\uXXXX`
 * escape, so a name in Urdu (or any non-Latin-1 text) can never make Node
 * refuse the header (ERR_INVALID_CHAR -> 500). `JSON.parse` on the client
 * gives back the original text.
 */
export function jsonHeaderValue(value: unknown): string {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** Sets a summary header (`X-…-Summary`) as ASCII-safe JSON. */
export function setSummaryHeader(reply: FastifyReply, name: string, value: unknown): void {
  reply.header(name, jsonHeaderValue(value));
}

/** A CSV file as a download (moved unchanged from inventory/api/supplier-ledger-routes.ts, Mahir 10.1 Security review MINOR-2). */
export const sendCsv = (reply: FastifyReply, csv: { filename: string; body: string }) =>
  reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${csv.filename}"`).send(csv.body);
