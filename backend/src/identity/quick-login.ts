/**
 * TEST COPY ONLY: password-free "quick login" buttons on the login screen
 * (owner request 2026-12-16, laptop test copy). Off unless TEST_QUICK_LOGIN=on,
 * and then only when every guard below holds at server start; a flag that is
 * set while any guard fails stops the server (fail closed, never silently on).
 */
export const QUICK_LOGIN_FLAG = 'TEST_QUICK_LOGIN';
/** The NODE_ID the laptop test copy (deploy/laptop-test/test-laptop.ps1) runs with. */
export const QUICK_LOGIN_NODE_ID = 'laptop-test';
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

export class QuickLoginConfigError extends Error {}

export interface QuickLoginGuardInput {
  /** Raw TEST_QUICK_LOGIN value. */
  flag: string | undefined;
  /** The HOST the API listens on (after its default). */
  host: string;
  /** Raw NODE_ID value. */
  nodeId: string | undefined;
  /** current_database() of the connected database. */
  databaseName: () => Promise<string>;
  /** The demo/test database-name rule (data-import DEMO_DATABASE_NAME: ends in _demo or _test). */
  isTestDatabase: (name: string) => boolean;
}

/**
 * False when TEST_QUICK_LOGIN is unset or empty (nothing else is checked, the
 * database is not asked). True only when the flag is exactly "on", HOST is a
 * loopback address, NODE_ID is "laptop-test" and the database name ends in
 * _demo or _test. Anything else throws QuickLoginConfigError naming every
 * failed guard (never a secret).
 */
export async function resolveQuickLogin(input: QuickLoginGuardInput): Promise<boolean> {
  if (input.flag === undefined || input.flag === '') return false;
  const problems: string[] = [];
  if (input.flag !== 'on') problems.push(`${QUICK_LOGIN_FLAG} must be exactly "on" or not set`);
  if (!LOOPBACK_HOSTS.has(input.host)) problems.push(`HOST must be 127.0.0.1, ::1 or localhost (it is "${input.host}")`);
  if (input.nodeId !== QUICK_LOGIN_NODE_ID) problems.push(`NODE_ID must be "${QUICK_LOGIN_NODE_ID}"`);
  let database: string;
  try {
    database = await input.databaseName();
  } catch (error) {
    problems.push(`the database name could not be read (${error instanceof Error ? error.name : 'error'})`);
    database = '';
  }
  if (database && !input.isTestDatabase(database)) problems.push(`the database "${database}" does not end in _test or _demo`);
  if (problems.length > 0) {
    throw new QuickLoginConfigError(
      `${QUICK_LOGIN_FLAG} is set, but quick login is only allowed on the laptop test copy:\n- ${problems.join('\n- ')}\n`
      + `Remove ${QUICK_LOGIN_FLAG} from the settings, or fix the above.`,
    );
  }
  return true;
}

/**
 * TEST SERVER ONLY (owner request 2026-12-28): the same buttons on a test server that is open to the internet
 * (deploy/vps), shown only in a browser where an Owner signed in with his password (identity/test-unlock.ts).
 */
export const OWNER_LOGIN_FLAG = 'TEST_OWNER_LOGIN';

export interface OwnerLoginGuardInput extends Omit<QuickLoginGuardInput, 'nodeId'> {
  /** Raw TEST_QUICK_LOGIN value: never both. */
  quickLoginFlag: string | undefined;
  /** A live copy holds the restaurant's own users, whatever its database is called. */
  isCopy: boolean;
}

/** As resolveQuickLogin: false when not set, true only when every guard holds, otherwise the server does not start. */
export async function resolveOwnerLogin(input: OwnerLoginGuardInput): Promise<boolean> {
  if (input.flag === undefined || input.flag === '') return false;
  const problems: string[] = [];
  if (input.flag !== 'on') problems.push(`${OWNER_LOGIN_FLAG} must be exactly "on" or not set`);
  if (input.quickLoginFlag) problems.push(`${QUICK_LOGIN_FLAG} is set too; only one of them`);
  if (!LOOPBACK_HOSTS.has(input.host)) problems.push(`HOST must be 127.0.0.1, ::1 or localhost, behind the web server (it is "${input.host}")`);
  if (input.isCopy) problems.push('this server is a live copy of another one (SYNC_ROLE=copy)');
  let database = '';
  try {
    database = await input.databaseName();
    if (!input.isTestDatabase(database)) problems.push(`the database "${database}" does not end in _test or _demo`);
  } catch (error) {
    problems.push(`the database name could not be read (${error instanceof Error ? error.name : 'error'})`);
  }
  if (problems.length === 0) return true;
  throw new QuickLoginConfigError(
    `${OWNER_LOGIN_FLAG} is set, but the test login buttons are only allowed on a test server with dummy data:\n- ${problems.join('\n- ')}\n`
    + `Remove ${OWNER_LOGIN_FLAG} from the settings, or fix the above.`,
  );
}

/** How many quick-login session ids are remembered (test copy: a handful in practice). */
const MAX_REMEMBERED = 10_000;

/**
 * The sessions opened by a quick test login in THIS process. Only for them the
 * forced first password change is skipped (the owner wants no passwords on the
 * test copy); a normal password login of the same user is still forced to
 * change it. Kept in memory only: after a restart those sessions are treated
 * like normal ones again (fail closed) and the user simply presses the button again.
 */
export class QuickTestSessions {
  private readonly ids = new Set<string>();

  add(sessionId: string): void {
    if (this.ids.size >= MAX_REMEMBERED) {
      const oldest = this.ids.values().next().value;
      if (oldest !== undefined) this.ids.delete(oldest);
    }
    this.ids.add(sessionId);
  }

  has(sessionId: string): boolean {
    return this.ids.has(sessionId);
  }
}
