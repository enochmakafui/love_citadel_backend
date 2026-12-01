import { z } from 'zod';
import { AppError } from './errors.js';

export type ValidationIssue = {
  path: string;
  message: string;
};

const FRIENDLY_TYPE_NAMES: Partial<Record<string, string>> = {
  string: 'text',
  number: 'a number',
  int: 'a whole number',
  boolean: 'true or false',
  array: 'a list',
  object: 'an object',
};

/**
 * The frontend shows messages to people as-is, so the issues people actually
 * hit get plain English instead of Zod's developer-facing defaults. A message
 * written on the schema itself always wins over this map.
 */
export const friendlyErrorMap: z.core.$ZodErrorMap = (issue) => {
  if (issue.code === 'invalid_type') {
    if (issue.input === undefined) {
      return 'This field is required.';
    }
    const friendlyTypeName = FRIENDLY_TYPE_NAMES[issue.expected];
    return friendlyTypeName === undefined ? undefined : `Must be ${friendlyTypeName}.`;
  }
  if (issue.code === 'invalid_format' && issue.format === 'uuid') {
    return 'Must be a valid id.';
  }
  if (issue.code === 'too_small' && issue.origin === 'string') {
    return issue.minimum === 1
      ? 'Must not be empty.'
      : `Must be at least ${String(issue.minimum)} characters.`;
  }
  if (issue.code === 'too_big' && issue.origin === 'string') {
    return `Must be at most ${String(issue.maximum)} characters.`;
  }
  return undefined;
};

/**
 * Parses untrusted request input (body, query or params) with a Zod schema.
 * Handlers call this first, so everything after it works with typed, validated data.
 * The message names the first problem, because the frontend shows only `message`.
 */
export function parseRequestInput<Schema extends z.ZodType>(
  schema: Schema,
  untrustedInput: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(untrustedInput, { error: friendlyErrorMap });
  if (!parsed.success) {
    const issues: ValidationIssue[] = parsed.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
    throw buildValidationError(issues);
  }
  return parsed.data;
}

/** A 400 naming the fields at fault, also for rules checked after parsing (against the database). */
export function buildValidationError(issues: ValidationIssue[]): AppError {
  const firstIssue = issues[0];
  const message =
    firstIssue === undefined
      ? 'The request is invalid.'
      : firstIssue.path === ''
        ? firstIssue.message
        : `${firstIssue.path}: ${firstIssue.message}`;
  return new AppError('validation_failed', message, { issues });
}
