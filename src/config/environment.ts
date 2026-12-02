import { z } from 'zod';

const MINIMUM_SECRET_LENGTH = 32;

export const NODE_ENVIRONMENTS = ['development', 'test', 'production'] as const;
export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const commaSeparatedOrigins = z
  .string()
  .transform((rawOrigins) =>
    rawOrigins
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  )
  .pipe(z.array(z.url({ protocol: /^https?$/ })).min(1, 'at least one origin is required'));

const environmentSchema = z
  .object({
    NODE_ENV: z.enum(NODE_ENVIRONMENTS),
    PORT: z.coerce.number().int().min(1).max(65535),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // Strict allowlist of browser origins.
    CORS_ALLOWED_ORIGINS: commaSeparatedOrigins,
    // Number of reverse proxies in front of the app. Needed so request.ip is the
    // visitor and not the proxy, which the per-IP rate limits depend on.
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    JWT_ACCESS_SECRET: z.string().min(MINIMUM_SECRET_LENGTH),
    // The website the set-password links point at.
    FRONTEND_URL: z.url({ protocol: /^https?$/ }),
    // Folder for uploaded gallery photos, receipts and flyers (local disk until
    // cloud storage is chosen). Relative paths are from where the API starts.
    UPLOADS_DIRECTORY: z.string().min(1).default('uploads'),
    // Where uploaded files are kept in production: the church's Google Drive. All
    // three or none. Without them, local development keeps files on disk and
    // production refuses uploads (it never writes to the server's disk).
    GOOGLE_DRIVE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_DRIVE_CLIENT_SECRET: z.string().min(1).optional(),
    GOOGLE_DRIVE_REFRESH_TOKEN: z.string().min(1).optional(),
  })
  .superRefine((environment, context) => {
    const driveSettings = [
      'GOOGLE_DRIVE_CLIENT_ID',
      'GOOGLE_DRIVE_CLIENT_SECRET',
      'GOOGLE_DRIVE_REFRESH_TOKEN',
    ] as const;
    const missing = driveSettings.filter((name) => environment[name] === undefined);
    if (missing.length > 0 && missing.length < driveSettings.length) {
      for (const name of missing) {
        context.addIssue({
          code: 'custom',
          path: [name],
          message: 'is required when any other GOOGLE_DRIVE_* setting is set',
        });
      }
    }
  });

export type Environment = z.infer<typeof environmentSchema>;

export class EnvironmentValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      `Invalid environment configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`,
    );
    this.name = 'EnvironmentValidationError';
  }
}

/**
 * Validates raw environment variables once, at startup. Anything missing or
 * malformed stops the process instead of surfacing later as a confusing runtime error.
 */
export function parseEnvironment(rawEnvironment: Record<string, string | undefined>): Environment {
  const parsed = environmentSchema.safeParse(rawEnvironment);
  if (!parsed.success) {
    // Report variable names and reasons only; values may be secrets.
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new EnvironmentValidationError(problems);
  }
  return parsed.data;
}
