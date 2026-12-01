import { execFileSync } from 'node:child_process';
import { TEST_DATABASE_URL } from './test-database-url.js';

/** Brings the test database schema up to date once, before any test file runs. */
export default function applyMigrationsToTestDatabase(): void {
  // The suite truncates every table, so refuse anything not named like a test database.
  if (!new URL(TEST_DATABASE_URL).pathname.endsWith('_test')) {
    throw new Error('Refusing to run tests: the test database name must end in "_test"');
  }
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    stdio: 'inherit',
    // On Windows npx is npx.cmd, which cannot be launched without a shell.
    shell: process.platform === 'win32',
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
  });
}
