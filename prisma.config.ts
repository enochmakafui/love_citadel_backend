import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // Read directly rather than through Prisma's env(), which throws when the
    // variable is missing. `prisma generate` (run on every install) needs no database.
    url: process.env.DATABASE_URL,
  },
});
