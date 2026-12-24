/**
 * npm run user:create-owner (ADR-0014)
 *
 * Creates the first (or another) Owner account. Everything is asked in the
 * terminal; the password is typed twice with hidden input. No password is
 * ever accepted from command-line arguments or stored in code. Uses
 * DATABASE_URL (the migration-owner connection, as for `npm run migrate`).
 */
import 'dotenv/config';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { Pool } from 'pg';
import { ZodError } from 'zod';
import { AppError } from '../src/errors.js';
import { createOwnerAccount } from '../src/identity/application/user-service.js';
import { passwordMinLengthSchema } from '../src/identity/config.js';
import { PgIdentityRepository } from '../src/identity/persistence/pg-identity-repository.js';

const DEFAULT_BRANCH = 'branch-main';

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** Reads one line in raw mode without echoing it. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    stdout.write(question);
    let value = '';
    const finish = (error?: Error) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error); else resolve(value);
    };
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u0003' || char === '\u0004') return finish(new Error('Cancelled.'));
        if (char === '\u007f' || char === '\b') { value = value.slice(0, -1); continue; }
        if (char < ' ') continue;
        value += char;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function main(): Promise<number> {
  if (process.argv.length > 2) {
    console.error('This command takes no arguments. It asks for everything (including the password) in the terminal.');
    return 1;
  }
  if (!stdin.isTTY) {
    console.error('Run this command in an interactive terminal: the password is typed with hidden input.');
    return 1;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not set. Use the migration-owner connection, as for `npm run migrate`.');
    return 1;
  }
  const minLength = passwordMinLengthSchema.safeParse(process.env.AUTH_PASSWORD_MIN_LENGTH || undefined);
  if (!minLength.success) {
    console.error('AUTH_PASSWORD_MIN_LENGTH is not a valid number.');
    return 1;
  }

  console.log('Create an Owner account (ADR-0014).');
  const username = (await ask('Username (3-50: letters, digits, . _ -): ')).trim();
  const displayName = (await ask('Display name: ')).trim();
  const branch = (await ask(`Branch id [${DEFAULT_BRANCH}]: `)).trim() || DEFAULT_BRANCH;
  const password = await askHidden(`Password (at least ${minLength.data} characters): `);
  const repeat = await askHidden('Repeat password: ');
  if (password !== repeat) {
    console.error('The two passwords do not match. Nothing was created.');
    return 1;
  }

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const owner = await createOwnerAccount(new PgIdentityRepository(pool), {
      username, display_name: displayName, branch_id: branch, password,
    }, minLength.data, new Date());
    console.log(`Owner "${owner.username}" (${owner.display_name}, branch ${owner.branch_id}) was created. Sign in with this username and password.`);
    // Mahir 9.4 (contract 4): a fresh install had no branch to seed when the migration ran. A branch with levels is left alone.
    await pool.query('SELECT pos_seed_customer_levels($1)', [owner.branch_id]);
    return 0;
  } catch (error) {
    if (error instanceof AppError) {
      console.error(`${error.message}. Nothing was created.`);
      return 1;
    }
    if (error instanceof ZodError) {
      console.error(`Invalid input: ${error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}. Nothing was created.`);
      return 1;
    }
    throw error;
  } finally {
    await pool.end();
  }
}

main().then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(`Failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
});
