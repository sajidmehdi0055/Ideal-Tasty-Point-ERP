/**
 * npm run demo:staff -- --owner <username>
 *
 * After `npm run demo:load`: adds 30 dummy staff logins (every role except
 * Owner) and dummy POS data (departments, counters, tables, menu, add-ons,
 * delivery areas, riders, credit customers, online payment methods) to the
 * database in DATABASE_URL, as the named active Owner. Refuses unless the
 * database name ends in _demo or _test. The one test password of the staff
 * comes from DEMO_STAFF_PASSWORD only (never an argument) and is never
 * printed; every staff user changes it at first sign-in. Running it again
 * creates nothing new.
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { ZodError } from 'zod';
import { AppError } from '../src/errors.js';
import { DemoLoadRefused } from '../src/data-import/demo-load.js';
import {
  DEMO_STAFF_USAGE, demoStaffPassword, formatStaffTable, parseDemoStaffArgs, seedDemoStaffPos,
} from '../src/data-import/demo-staff-pos.js';

async function main(): Promise<number> {
  const ownerUsername = parseDemoStaffArgs(process.argv.slice(2));
  if (!ownerUsername) {
    console.error(DEMO_STAFF_USAGE);
    return 1;
  }
  let secret: { password: string; minLength: number };
  try {
    secret = demoStaffPassword(process.env);
  } catch (error) {
    if (error instanceof DemoLoadRefused) { console.error(error.message); return 2; }
    throw error;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not set. Point it at a database whose name ends in _demo or _test.');
    return 1;
  }
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const result = await seedDemoStaffPos({
      pool, ownerUsername, password: secret.password, passwordMinLength: secret.minLength, log: line => console.log(line),
    });
    console.log('');
    console.log(formatStaffTable(result.users));
    console.log('');
    console.log('Demo staff and POS data ready. New staff sign in with the test password you set and must choose a new password at first sign-in.');
    return 0;
  } catch (error) {
    if (error instanceof DemoLoadRefused) { console.error(error.message); return 2; }
    if (error instanceof AppError) { console.error(`Failed: ${error.code}: ${error.message}`); return 1; }
    if (error instanceof ZodError) {
      console.error(`Failed: invalid demo record: ${error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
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
