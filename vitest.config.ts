import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL } from './test/test-database-url.js';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/close-test-apps.ts'],
    // Integration tests share one database and wipe it between tests.
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: TEST_DATABASE_URL,
    },
  },
});
