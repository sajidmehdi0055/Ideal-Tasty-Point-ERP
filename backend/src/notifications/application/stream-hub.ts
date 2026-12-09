import type { ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { formatEventId, parseEventId } from '../domain/notification.js';
import type { NotificationRepository, StreamAuthenticator, StreamPrincipal } from './ports.js';
import { viewerOf } from './ports.js';

/**
 * Live notifications to open apps over Server-Sent Events read with fetch()
 * (P1 notifications design 3.1). Authorised when it opens like any route,
 * then closed with `reauth` when the access token expires, re-checked every
 * minute without touching the session (`revoked` and close when it ended).
 * Catch-up from `Last-Event-ID` sends only the caller's rows, in change order.
 *
 * The response is hijacked and written to the raw socket, so no `onSend` hook
 * (ETag, compression) ever sees it; `Cache-Control: no-transform` also asks
 * proxies not to compress or buffer it.
 */
export interface StreamHubOptions {
  node: string;
  /** Open streams per process (NOTIFICATION_MAX_STREAMS). */
  maxStreams?: number;
  /** Open streams per user per process; the oldest is closed. */
  perUser?: number;
  pingMs?: number;
  recheckMs?: number;
  pollMs?: number;
  /** More missed changes than this → `reset` (the client reloads the list). */
  catchUpLimit?: number;
  now?: () => Date;
}

interface LiveStream {
  id: string;
  userId: string;
  principal: StreamPrincipal;
  context: AuthContext;
  lastSeq: number;
  raw: ServerResponse;
  timers: NodeJS.Timeout[];
  chain: Promise<void>;
  closed: boolean;
}

const PAGE = 200;

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export class NotificationStreamHub {
  private readonly byUser = new Map<string, LiveStream[]>();
  private total = 0;
  private readonly opts: Required<StreamHubOptions>;

  constructor(private readonly repository: NotificationRepository, private readonly auth: StreamAuthenticator, options: StreamHubOptions) {
    this.opts = {
      maxStreams: 500, perUser: 5, pingMs: 25_000, recheckMs: 60_000, pollMs: 30_000, catchUpLimit: 200, now: () => new Date(), ...options,
    };
  }

  get openStreams(): number {
    return this.total;
  }

  async handle(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const principal = await this.auth.open(request);
    if (this.total >= this.opts.maxStreams) throw new AppError(429, 'TOO_MANY_STREAMS', 'Too many live connections on this server; try again shortly');
    const viewer = viewerOf(principal.context);
    const summary = await this.repository.summary(viewer);
    const header = headerValue(request.headers['last-event-id']);
    const parsed = parseEventId(header);
    let start = summary.lastSeq;
    let reset = false;
    if (header !== undefined) {
      if (!parsed || parsed.node !== this.opts.node || parsed.seq > summary.lastSeq || summary.lastSeq - parsed.seq > this.opts.catchUpLimit) reset = true;
      else start = parsed.seq;
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    const stream: LiveStream = {
      id: randomUUID(), userId: principal.context.userId, principal, context: principal.context, lastSeq: start, raw,
      timers: [], chain: Promise.resolve(), closed: false,
    };
    this.write(stream, 'hello', { node: this.opts.node, last_seq: summary.lastSeq, unread_count: summary.unreadCount, action_count: summary.actionCount });
    if (reset) this.write(stream, 'reset', {});
    this.register(stream);
    request.raw.on('close', () => this.close(stream));
    raw.on('close', () => this.close(stream));

    const untilExpiry = Math.max(0, principal.expiresAt.getTime() - this.opts.now().getTime());
    stream.timers.push(setTimeout(() => {
      this.write(stream, 'reauth', {});
      this.close(stream);
    }, untilExpiry));
    stream.timers.push(setInterval(() => { if (!stream.closed) raw.write(': ping\n\n'); }, this.opts.pingMs));
    stream.timers.push(setInterval(() => { void this.recheck(stream); }, this.opts.recheckMs));
    stream.timers.push(setInterval(() => this.pump(stream), this.opts.pollMs));
    for (const timer of stream.timers) timer.unref();
    this.pump(stream);
    return reply;
  }

  /** A NOTIFY for this user arrived (any process changed their notifications). */
  notifyUser(userId: string): void {
    for (const stream of this.byUser.get(userId) ?? []) this.pump(stream);
  }

  /** After the LISTEN connection came back: every stream catches up. */
  notifyAll(): void {
    for (const streams of this.byUser.values()) for (const stream of streams) this.pump(stream);
  }

  closeAll(): void {
    for (const streams of [...this.byUser.values()]) for (const stream of [...streams]) this.close(stream);
  }

  private register(stream: LiveStream): void {
    const list = this.byUser.get(stream.userId) ?? [];
    list.push(stream);
    this.byUser.set(stream.userId, list);
    this.total += 1;
    // At most `perUser` per user and process: the oldest is closed (runaway tabs).
    while (list.length > this.opts.perUser) this.close(list[0]!);
  }

  private close(stream: LiveStream): void {
    if (stream.closed) return;
    stream.closed = true;
    for (const timer of stream.timers) clearTimeout(timer);
    const list = this.byUser.get(stream.userId);
    if (list) {
      const index = list.indexOf(stream);
      if (index >= 0) {
        list.splice(index, 1);
        this.total -= 1;
      }
      if (list.length === 0) this.byUser.delete(stream.userId);
    }
    if (!stream.raw.writableEnded) stream.raw.end();
  }

  private write(stream: LiveStream, event: string, data: unknown, id?: string): void {
    if (stream.closed || stream.raw.writableEnded) return;
    stream.raw.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /** Sends every change after the stream's last sequence, in order, one pump at a time per stream. */
  private pump(stream: LiveStream): void {
    if (stream.closed) return;
    stream.chain = stream.chain.then(async () => {
      for (;;) {
        if (stream.closed) return;
        const changes = await this.repository.changesSince(viewerOf(stream.context), stream.lastSeq, PAGE);
        for (const change of changes) {
          // Hidden rows (permission or scope lost, 2.4) only move the cursor.
          if (change.notification) this.write(stream, 'notification', change.notification, formatEventId(this.opts.node, change.seq));
          stream.lastSeq = change.seq;
        }
        if (changes.length < PAGE) return;
      }
    }).catch(() => this.close(stream));
  }

  /** 3.1: every minute, session and user re-read (no touch); permissions used for the next deliveries. */
  private async recheck(stream: LiveStream): Promise<void> {
    if (stream.closed) return;
    try {
      const context = await this.auth.recheck(stream.principal);
      if (!context || context.userId !== stream.userId) {
        this.write(stream, 'revoked', {});
        this.close(stream);
        return;
      }
      stream.context = context;
    } catch {
      // A database hiccup is not a revoke: try again at the next check.
    }
  }
}
