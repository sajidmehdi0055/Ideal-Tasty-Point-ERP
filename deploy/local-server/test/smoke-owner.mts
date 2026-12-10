/**
 * TEST ONLY (smoke-local-server.sh): creates the first Owner without a terminal,
 * through the same createOwnerAccount() as `npm run user:create-owner` (which
 * needs an interactive terminal for the hidden password). Refuses any database
 * whose name does not end in _test, so it can never touch erp_local.
 * Input from the environment: DATABASE_URL, SMOKE_OWNER_USERNAME, SMOKE_OWNER_PASSWORD.
 * Run with backend/node_modules/.bin/tsx from the backend folder.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Pool as PgPool } from 'pg';
import { createOwnerAccount } from '../../../backend/src/identity/application/user-service.js';
import { PgIdentityRepository } from '../../../backend/src/identity/persistence/pg-identity-repository.js';

// 'pg' lives in backend/node_modules; this file is outside the backend folder.
const require = createRequire(join(import.meta.dirname, '../../../backend/package.json'));
const { Pool } = require('pg') as { Pool: new (config: { connectionString: string }) => PgPool };

const url = process.env.DATABASE_URL ?? '';
const username = process.env.SMOKE_OWNER_USERNAME ?? '';
const password = process.env.SMOKE_OWNER_PASSWORD ?? '';
if (!url || !username || !password) throw new Error('DATABASE_URL, SMOKE_OWNER_USERNAME and SMOKE_OWNER_PASSWORD are required');
const pool = new Pool({ connectionString: url });
try {
  const name = (await pool.query<{ db: string }>('SELECT current_database() AS db')).rows[0]?.db ?? '';
  if (!name.endsWith('_test')) {
    console.error(`Refused: database "${name}" does not end in _test.`);
    process.exitCode = 2;
  } else {
    const owner = await createOwnerAccount(new PgIdentityRepository(pool), {
      username, display_name: 'Smoke Owner', branch_id: 'branch-main', password,
    }, 8, new Date());
    console.log(`Owner ${owner.username} created in ${name}`);
  }
} finally {
  await pool.end();
}
