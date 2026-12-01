import { afterAll } from 'vitest';
import { closeTestApps } from './helpers.js';

afterAll(async () => {
  await closeTestApps();
});
