import type { ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { acceptedTopics, canSeeChange, type LiveChange } from '../../platform/live/visibility.js';
import { formatEventId, parseEventId } from '../domain/notification.js';
import type { NotificationRepository, StreamAuthenticator, StreamPrincipal } from './ports.js';
import { viewerOf } from './ports.js';

/**
 * Live notifications (P1 notifications design 3.1) and live data changes
 * (ADR-0021 D-02, live data design 6) to open apps over Server-Sent Events
 * read with fetch(). Authorised when it opens like any route, then closed
 * with `reauth` when the access token expires, re-checked every minute — and
 * at once on an identity change (`identity_changed`) — without touching the
 * session (`revoked` and close when it ended). Catch-up from `Last-Event-ID`
 * sends only the caller's notification rows, and only the data changes the
 * caller may see now (one rule: canSeeChange).
 *
 * A client that sends `X-Live-Topics` gets `data` / `data_reset` and ids
 * `v2:<node>:<notification seq>:<data seq>`; one without it is a P1a client
 * and gets exactly the P1a stream (`v1` ids, no data).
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
  /** More missed notification changes than this → `reset` (the client reloads the list). */
  catchUpLimit?: number;
  /** LIVE_CATCH_UP_LIMIT: more missed data changes than this → `data_reset` for every topic. */
  dataCatchUpLimit?: number;
  /** LIVE_MAX_EVENTS_PER_SECOND per stream; the rest of a pump becomes one `data_reset`. */
  maxEventsPerSecond?: number;
  /** LIVE_RESET_THRESHOLD: more changes of one type in one pump → `data_reset` for that type. */
  resetThreshold?: number;
  /** LIVE_RING_SIZE: recent changes kept per branch per process. */
  ringSize?: number;
  now?: () => Date;
}

/** Where live data changes come from (data_change, data_change_cursor) and the Kitchen set of a caller. */
export interface LiveDataSource {
  lastSeq(branchId: string): Promise<number>;
  changesSince(branchId: string, seq: number, limit: number): Promise<LiveChange[]>;
  /** allowedLocationIds: null for roles other than Kitchen. */
  kitchenSet(context: AuthContext): Promise<string[] | null>;
}

interface LiveStream {
  id: string;
  userId: string;
  /**
   * False for a department screen (STATION, pos-2-contract.md 9.2, security
   * review MINOR 7): no notification summary, no notification pump, ever.
   * Fixed at open, so a role change (which revokes the session anyway) cannot
   * switch it half-way.
   */
  notifications: boolean;
  principal: StreamPrincipal;
  context: AuthContext;
  lastSeq: number;
  /** The X-Live-Topics header as sent; the accepted topics are recomputed from it on every re-check. */
  askedTopics: string | undefined;
  /** Data part (only with topics). */
  topics: ReadonlySet<string>;
  dataSeq: number;
  kitchenSet: string[] | null;
  /**
   * Rate window (design 8.2): events sent this second, and the types whose
   * changes over the caps wait for ONE data_reset at the end of the window
   * (sent after every change of the window, so the reload covers them all).
   */
  window: { second: number; sent: number };
  pendingReset: Set<string>;
  resetTimer: NodeJS.Timeout | null;
  raw: ServerResponse;
  timers: NodeJS.Timeout[];
  chain: Promise<void>;
  closed: boolean;
}

interface BranchFeed {
  /** Highest data seq read into the ring. */
  fetched: number;
  /** Every change with a seq above this is in the ring (up to `fetched`). */
  base: number;
  ring: LiveChange[];
  running: Promise<void> | null;
  again: boolean;
}

const PAGE = 200;
const DATA_PAGE = 500;

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** `v2:<node>:<notification seq>:<data seq>`; null when not a v2 id. */
export function parseV2EventId(value: string | undefined): { node: string; seq: number; dataSeq: number } | null {
  if (!value) return null;
  const match = /^v2:([A-Za-z0-9_-]{1,40}):(\d{1,15}):(\d{1,15})$/.exec(value.trim());
  return match ? { node: match[1]!, seq: Number(match[2]), dataSeq: Number(match[3]) } : null;
}

export class NotificationStreamHub {
  private readonly byUser = new Map<string, LiveStream[]>();
  private readonly feeds = new Map<string, BranchFeed>();
  private total = 0;
  private readonly opts: Required<StreamHubOptions>;

  constructor(
    private readonly repository: NotificationRepository,
    private readonly auth: StreamAuthenticator,
    options: StreamHubOptions,
    private readonly live: LiveDataSource | null = null,
    /** Writes STATION_ACCESS_REFUSED (rate-limited) when a department screen's stream is refused (9.2). */
    private readonly stationRefused: (principal: StreamPrincipal) => Promise<void> = async () => undefined,
  ) {
    this.opts = {
      maxStreams: 500, perUser: 5, pingMs: 25_000, recheckMs: 60_000, pollMs: 30_000, catchUpLimit: 200,
      dataCatchUpLimit: 500, maxEventsPerSecond: 50, resetThreshold: 200, ringSize: 2000, now: () => new Date(), ...options,
    };
  }

  get openStreams(): number {
    return this.total;
  }

  async handle(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const principal = await this.auth.open(request);
    if (this.total >= this.opts.maxStreams) throw new AppError(429, 'TOO_MANY_STREAMS', 'Too many live connections on this server; try again shortly');
    const notifications = principal.context.role !== 'STATION';
    const topics = this.live ? acceptedTopics(headerValue(request.headers['x-live-topics']), principal.context) : [];
    if (!notifications && topics.length === 0) {
      // A department screen's stream is KDS_TICKET only: without it there is nothing it may receive.
      await this.stationRefused(principal);
      throw new AppError(403, 'STATION_NOT_ALLOWED', 'A department screen cannot do this');
    }
    const summary = notifications ? await this.repository.summary(viewerOf(principal.context)) : { lastSeq: 0, unreadCount: 0, actionCount: 0 };
    const live = topics.length > 0;
    const header = headerValue(request.headers['last-event-id']);
    const v2 = parseV2EventId(header);
    const parsed = v2 ?? parseEventId(header);
    let start = summary.lastSeq;
    let reset = false;
    // A STATION stream has no notifications: its notification seq is always 0 and never a reason for a reset.
    if (header !== undefined && notifications) {
      if (!parsed || parsed.node !== this.opts.node || parsed.seq > summary.lastSeq || summary.lastSeq - parsed.seq > this.opts.catchUpLimit) reset = true;
      else start = parsed.seq;
    }
    let dataSeq = 0;
    let lastData = 0;
    let dataReset = false;
    let kitchenSet: string[] | null = null;
    if (live && this.live) {
      lastData = await this.live.lastSeq(principal.context.branchId);
      dataSeq = lastData;
      kitchenSet = await this.live.kitchenSet(principal.context);
      if (header !== undefined) {
        // A v1 id resumes notifications only: data starts now, with a data_reset
        // (the screens reload what they may have missed); a v2 id resumes both.
        if (v2 && v2.node === this.opts.node && v2.dataSeq <= lastData && lastData - v2.dataSeq <= this.opts.dataCatchUpLimit) dataSeq = v2.dataSeq;
        else dataReset = true;
      }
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
      id: randomUUID(), userId: principal.context.userId, notifications, principal, context: principal.context, lastSeq: start,
      askedTopics: this.live ? headerValue(request.headers['x-live-topics']) : undefined, topics: new Set(topics), dataSeq, kitchenSet, window: { second: 0, sent: 0 }, pendingReset: new Set(), resetTimer: null,
      raw, timers: [], chain: Promise.resolve(), closed: false,
    };
    this.write(stream, 'hello', {
      node: this.opts.node, last_seq: summary.lastSeq, unread_count: summary.unreadCount, action_count: summary.actionCount,
      ...(live ? { data_seq: lastData, topics } : {}),
    });
    if (reset) this.write(stream, 'reset', {});
    if (dataReset) this.write(stream, 'data_reset', { types: topics }, this.idOf(stream));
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
    stream.timers.push(setInterval(() => {
      this.pump(stream);
      if (stream.topics.size > 0) this.dataChanged(stream.context.branchId);
    }, this.opts.pollMs));
    for (const timer of stream.timers) timer.unref();
    this.pump(stream);
    if (live) this.pumpData(stream);
    return reply;
  }

  /** A NOTIFY for this user arrived (any process changed their notifications). */
  notifyUser(userId: string): void {
    for (const stream of this.byUser.get(userId) ?? []) this.pump(stream);
  }

  /** A NOTIFY data_change '<branch>' arrived: one read for the branch, then every stream of it. */
  dataChanged(branchId: string): void {
    if (!this.live) return;
    // No live stream of the branch in this process: nothing to read now (a
    // stream that opens later catches up from the table). Keeps the business
    // transactions' commits free of this process's reads (design 8.3, 8.4).
    let anyStream = false;
    for (const stream of this.streamsOfBranch(branchId)) {
      if (stream.topics.size > 0) {
        anyStream = true;
        break;
      }
    }
    if (!anyStream) {
      const idle = this.feeds.get(branchId);
      // A read in flight finishes and comes back here; an idle feed would go stale, so it goes.
      if (idle?.running) idle.again = true;
      else this.feeds.delete(branchId);
      return;
    }
    let feed = this.feeds.get(branchId);
    if (!feed) {
      feed = { fetched: -1, base: -1, ring: [], running: null, again: false };
      this.feeds.set(branchId, feed);
    }
    if (feed.running) {
      feed.again = true;
      return;
    }
    const f = feed;
    f.running = this.refreshFeed(branchId, f).catch(() => undefined).finally(() => {
      f.running = null;
      for (const stream of this.streamsOfBranch(branchId)) this.pumpData(stream);
      if (f.again) {
        f.again = false;
        this.dataChanged(branchId);
      }
    });
  }

  /**
   * An identity change (NOTIFY identity_changed, live data design 6.4):
   * `user:<id>`, `role:<ROLE>` or `session:<id>`. The matching streams are
   * re-checked at once: new permissions and Kitchen set, or `revoked`.
   */
  identityChanged(payload: string): void {
    const [kind, value] = [payload.slice(0, payload.indexOf(':')), payload.slice(payload.indexOf(':') + 1)];
    for (const streams of this.byUser.values()) {
      for (const stream of streams) {
        const hit = (kind === 'user' && stream.userId === value) || (kind === 'role' && stream.context.role === value)
          || (kind === 'session' && stream.principal.sessionId === value);
        if (hit) void this.recheck(stream);
      }
    }
  }

  /** After the LISTEN connection came back: every stream catches up. */
  notifyAll(): void {
    const branches = new Set<string>();
    for (const streams of this.byUser.values()) {
      for (const stream of streams) {
        this.pump(stream);
        if (stream.topics.size > 0) branches.add(stream.context.branchId);
      }
    }
    for (const branch of branches) this.dataChanged(branch);
  }

  closeAll(): void {
    for (const streams of [...this.byUser.values()]) for (const stream of [...streams]) this.close(stream);
  }

  private *streamsOfBranch(branchId: string): Iterable<LiveStream> {
    for (const streams of this.byUser.values()) {
      for (const stream of streams) if (stream.topics.size > 0 && stream.context.branchId === branchId) yield stream;
    }
  }

  private async refreshFeed(branchId: string, feed: BranchFeed): Promise<void> {
    if (feed.fetched < 0) {
      // First use in this process: start at the current end; streams read older rows from the table.
      feed.fetched = await this.live!.lastSeq(branchId);
      feed.base = feed.fetched;
      return;
    }
    for (;;) {
      const rows = await this.live!.changesSince(branchId, feed.fetched, DATA_PAGE);
      for (const row of rows) feed.ring.push(row);
      if (rows.length > 0) feed.fetched = rows[rows.length - 1]!.seq;
      if (feed.ring.length > this.opts.ringSize) {
        const dropped = feed.ring.splice(0, feed.ring.length - this.opts.ringSize);
        feed.base = dropped[dropped.length - 1]!.seq;
      }
      if (rows.length < DATA_PAGE) return;
    }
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
    if (stream.resetTimer) clearTimeout(stream.resetTimer);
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

  private idOf(stream: LiveStream, seq = stream.lastSeq): string {
    return stream.topics.size > 0 ? `v2:${this.opts.node}:${seq}:${stream.dataSeq}` : formatEventId(this.opts.node, seq);
  }

  private write(stream: LiveStream, event: string, data: unknown, id?: string): void {
    if (stream.closed || stream.raw.writableEnded) return;
    stream.raw.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /** Sends every notification change after the stream's last sequence, in order, one pump at a time per stream. */
  private pump(stream: LiveStream): void {
    if (stream.closed || !stream.notifications) return;
    stream.chain = stream.chain.then(async () => {
      for (;;) {
        if (stream.closed) return;
        const changes = await this.repository.changesSince(viewerOf(stream.context), stream.lastSeq, PAGE);
        for (const change of changes) {
          stream.lastSeq = change.seq;
          // Hidden rows (permission or scope lost, 2.4) only move the cursor.
          if (change.notification) this.write(stream, 'notification', change.notification, this.idOf(stream, change.seq));
        }
        if (changes.length < PAGE) return;
      }
    }).catch(() => this.close(stream));
  }

  /**
   * Sends the data changes after the stream's data cursor that it may see now,
   * in seq order, from the branch ring (or from the table when the cursor is
   * older than the ring). The cursor moves past every row, sent or not.
   * Caps (design 8.2): a type with more than `resetThreshold` changes in one
   * pump, and anything over `maxEventsPerSecond`, become one `data_reset`.
   */
  private pumpData(stream: LiveStream): void {
    if (stream.closed || stream.topics.size === 0 || !this.live) return;
    const live = this.live;
    stream.chain = stream.chain.then(async () => {
      if (stream.closed) return;
      const feed = this.feeds.get(stream.context.branchId);
      let rows: LiveChange[];
      if (feed && feed.base >= 0 && stream.dataSeq >= feed.base) {
        rows = feed.ring.filter(row => row.seq > stream.dataSeq);
      } else {
        rows = await live.changesSince(stream.context.branchId, stream.dataSeq, this.opts.dataCatchUpLimit + 1);
        if (rows.length > this.opts.dataCatchUpLimit) {
          stream.dataSeq = await live.lastSeq(stream.context.branchId);
          this.write(stream, 'data_reset', { types: [...stream.topics] }, this.idOf(stream));
          return;
        }
      }
      if (rows.length === 0) return;
      // Collapse (design 8.1): each entity once per pump, at its latest version (the ring keeps every snapshot).
      const latest = new Map<string, LiveChange>();
      for (const row of rows) latest.set(`${row.type}:${row.id ?? ''}`, row);
      const lastSeq = rows[rows.length - 1]!.seq;
      rows = rows.filter(row => latest.get(`${row.type}:${row.id ?? ''}`) === row);
      const visible = rows.filter(row => stream.topics.has(row.type) && canSeeChange(stream.context, stream.kitchenSet, row));
      const perType = new Map<string, number>();
      for (const row of visible) perType.set(row.type, (perType.get(row.type) ?? 0) + 1);
      const resetTypes = new Set([...perType].filter(([, n]) => n > this.opts.resetThreshold).map(([type]) => type));
      // BULK (imports, design 4.3): the screens of that type reload their visible page.
      for (const row of rows) {
        const bulkType = row.op === 'BULK' ? row.fields.entity_type : undefined;
        if (typeof bulkType === 'string' && stream.topics.has(bulkType) && canSeeChange(stream.context, stream.kitchenSet, row)) resetTypes.add(bulkType);
      }
      const now = Date.now();
      const second = Math.floor(now / 1000);
      if (stream.window.second !== second) stream.window = { second, sent: 0 };
      for (const type of resetTypes) stream.pendingReset.add(type);
      for (const row of rows) {
        stream.dataSeq = row.seq;
        // A type already waiting for this window's reset sends nothing more: the reload covers it.
        if (!visible.includes(row) || stream.pendingReset.has(row.type)) continue;
        if (stream.window.sent >= this.opts.maxEventsPerSecond) {
          stream.pendingReset.add(row.type);
          continue;
        }
        stream.window.sent += 1;
        this.write(stream, 'data', { type: row.type, id: row.id, version: row.version, op: row.op, fields: row.fields }, this.idOf(stream));
      }
      stream.dataSeq = lastSeq;
      if (stream.pendingReset.size > 0 && !stream.resetTimer) {
        // At most one data_reset per stream and window, at the window's end (design 8.2, 15).
        stream.resetTimer = setTimeout(() => this.flushReset(stream), (second + 1) * 1000 - now);
        stream.resetTimer.unref();
      }
    }).catch(() => this.close(stream));
  }

  /** Sends the window's one data_reset, after the changes already queued on the stream. */
  private flushReset(stream: LiveStream): void {
    stream.resetTimer = null;
    stream.chain = stream.chain.then(() => {
      if (stream.closed || stream.pendingReset.size === 0) return;
      const types = [...stream.pendingReset];
      stream.pendingReset = new Set();
      this.write(stream, 'data_reset', { types }, this.idOf(stream));
    });
  }

  /** 3.1 / 6.4: session and user re-read (no touch); permissions and Kitchen set used for the next deliveries. */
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
      if (!this.live) return;
      // Topics follow the permissions in force now: a lost view permission
      // drops its type (sending also checks it); a granted one adds it, with
      // a data_reset for the added types so the screen reloads what it missed.
      const accepted = acceptedTopics(stream.askedTopics, context);
      if (!stream.notifications && accepted.length === 0) {
        // A department screen that lost KDS_TICKET has nothing left to receive (9.2).
        this.write(stream, 'revoked', {});
        this.close(stream);
        return;
      }
      const added = accepted.filter(topic => !stream.topics.has(topic));
      const wasLive = stream.topics.size > 0;
      if (accepted.length > 0) stream.kitchenSet = await this.live.kitchenSet(context);
      if (!wasLive && accepted.length > 0) stream.dataSeq = await this.live.lastSeq(context.branchId);
      if (stream.closed) return;
      stream.topics = new Set(accepted);
      if (added.length > 0) this.write(stream, 'data_reset', { types: added }, this.idOf(stream));
    } catch {
      // A database hiccup is not a revoke: try again at the next check.
    }
  }
}
