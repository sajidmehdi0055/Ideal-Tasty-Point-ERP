import type { FastifyReply } from 'fastify';
import { NEXT_CURSOR_HEADER, RESULT_TRUNCATED_HEADER, type Page } from '../domain/paging.js';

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
