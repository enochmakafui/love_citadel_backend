import { mkdtempSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pino } from 'pino';
import { z } from 'zod';
import { createApp, type AppDependencies } from '../src/app.js';
import type { StaffRole } from '../src/generated/prisma/enums.js';
import { createDatabase, type Database } from '../src/lib/database.js';
import { createLocalDiskStorage } from '../src/lib/file-storage.js';
import { hashPassword } from '../src/lib/password.js';
import { getSessionExpiry, signAccessToken } from '../src/modules/auth/access-token.js';
import type {
  PasswordSetupDelivery,
  PasswordSetupLinkSender,
} from '../src/modules/auth/password-setup.js';

export const TEST_ACCESS_TOKEN_SECRET = 'test-only-access-token-secret-0123456789abcdef';
export const TEST_ALLOWED_ORIGIN = 'http://localhost:5173';
export const TEST_FRONTEND_URL = 'http://localhost:5173';

export const silentLogger = pino({ level: 'silent' });

export function createTestDatabase(): Database {
  const testDatabaseUrl = process.env.DATABASE_URL;
  if (testDatabaseUrl === undefined) {
    throw new Error('DATABASE_URL is not set; vitest.config.ts should provide it');
  }
  return createDatabase(testDatabaseUrl);
}

/** Captures set-password links instead of sending them, so tests can follow them. */
export function createRecordingLinkSender() {
  const deliveries: PasswordSetupDelivery[] = [];
  const sender: PasswordSetupLinkSender = {
    send(delivery) {
      deliveries.push(delivery);
      return Promise.resolve();
    },
  };
  return {
    sender,
    deliveries,
    latestTokenFor(email: string): string {
      const delivery = deliveries.findLast((sent) => sent.email === email);
      const token =
        delivery === undefined ? null : new URL(delivery.link).searchParams.get('token');
      if (token === null) {
        throw new Error(`No set-password link was sent to ${email}`);
      }
      return token;
    },
  };
}

export type TestAppOptions = Partial<
  Pick<
    AppDependencies,
    | 'passwordSetupLinkSender'
    | 'currentTime'
    | 'authRateLimits'
    | 'publicFormRateLimit'
    | 'fileStorage'
  >
>;

// Every app started in the current test file, closed by closeTestApps after
// the file (registered in vitest.config.ts setupFiles).
const openTestApps = new Set<Server>();

/**
 * Starts the API on 127.0.0.1 for supertest. Never pass an Express app to
 * supertest directly: its own server listens on every interface, where
 * another local process can answer the test's requests instead.
 */
async function startOnLoopback(requestListener: RequestListener): Promise<Server> {
  const server = createServer(requestListener);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  openTestApps.add(server);
  return server;
}

export async function startTestApp(
  database: Database,
  options: TestAppOptions = {},
): Promise<Server> {
  // A fresh folder per app, so uploads from one test never show up in another.
  const uploadsDirectory = mkdtempSync(path.join(tmpdir(), 'love-citadel-uploads-'));
  return startOnLoopback(
    createApp({
      environment: {
        NODE_ENV: 'test',
        CORS_ALLOWED_ORIGINS: [TEST_ALLOWED_ORIGIN],
        TRUST_PROXY_HOPS: 0,
        JWT_ACCESS_SECRET: TEST_ACCESS_TOKEN_SECRET,
        FRONTEND_URL: TEST_FRONTEND_URL,
      },
      database,
      logger: silentLogger,
      passwordSetupLinkSender:
        options.passwordSetupLinkSender ?? createRecordingLinkSender().sender,
      fileStorage: options.fileStorage ?? createLocalDiskStorage(uploadsDirectory),
      uploadsDirectory,
      ...(options.currentTime === undefined ? {} : { currentTime: options.currentTime }),
      ...(options.authRateLimits === undefined ? {} : { authRateLimits: options.authRateLimits }),
      ...(options.publicFormRateLimit === undefined
        ? {}
        : { publicFormRateLimit: options.publicFormRateLimit }),
    }),
  );
}

export async function closeTestApps(): Promise<void> {
  const servers = [...openTestApps];
  openTestApps.clear();
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          // Keep-alive sockets from supertest's agent would otherwise hold close() open.
          server.closeAllConnections();
          server.close((error) => {
            if (error === undefined) {
              resolve();
            } else {
              reject(error);
            }
          });
        }),
    ),
  );
}

/**
 * Empties every table in the app schema. session_replication_role = replica
 * skips triggers for this transaction only, which is how the append-only
 * tables get cleared between tests. The app itself never runs this.
 */
export async function resetDatabase(database: Database): Promise<void> {
  const tables = await database.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'app'
  `;
  const qualifiedTableNames = tables.map((table) => `"app"."${table.tablename}"`).join(', ');
  await database.$transaction([
    database.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    database.$executeRawUnsafe(`TRUNCATE ${qualifiedTableNames} CASCADE`),
  ]);
}

// supertest types every body as `any`; tests parse bodies through these schemas
// so assertions are typed and a shape change fails loudly.
const errorResponseSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z
    .object({ issues: z.array(z.object({ path: z.string(), message: z.string() })) })
    .optional(),
});

export function readErrorResponse(body: unknown) {
  return errorResponseSchema.parse(body);
}

export const TEST_PASSWORD = 'a-long-test-password';

type StaffOptions = {
  role: StaffRole;
  email?: string;
  fullName?: string;
  memberId?: string;
  extraPermissions?: string[];
};

/** A staff account with a password (TEST_PASSWORD), not signed in. */
export async function createStaffUser(database: Database, options: StaffOptions) {
  return database.user.create({
    data: {
      role: options.role,
      email: options.email ?? `${options.role.toLowerCase()}-${crypto.randomUUID()}@example.com`,
      fullName: options.fullName ?? `Test ${options.role}`,
      passwordHash: await hashPassword(TEST_PASSWORD),
      memberId: options.memberId ?? null,
      extraPermissions: options.extraPermissions ?? [],
    },
  });
}

/**
 * A staff account with a live session, signed in without the login route,
 * for tests about what a role can do. Returns the Authorization header value.
 */
export async function createSignedInStaff(database: Database, options: StaffOptions) {
  const user = await createStaffUser(database, options);
  const now = new Date();
  const session = await database.session.create({
    data: { userId: user.id, expiresAt: getSessionExpiry(now) },
  });
  const accessToken = await signAccessToken(
    { userId: user.id, sessionId: session.id },
    TEST_ACCESS_TOKEN_SECRET,
    now,
  );
  return { user, session, authorization: `Bearer ${accessToken}` };
}

/** A valid member form, ready to send. */
export function buildMemberInput(overrides: Record<string, unknown> = {}) {
  return {
    fullName: 'Abena Mensah',
    gender: 'FEMALE',
    dateOfBirth: '1990-04-12',
    phone: '024 123 4567',
    email: 'abena@example.com',
    address: 'Accra',
    occupation: 'Teacher',
    maritalStatus: 'MARRIED',
    dateJoined: '2024-01-07',
    emergencyContactName: null,
    emergencyContactPhone: null,
    category: 'FULL_MEMBER',
    departmentIds: [],
    ...overrides,
  };
}

/** The smallest file that is recognised as a WebP image (for upload tests). */
export const TINY_WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8L'),
  Buffer.alloc(18, 0),
]);
