import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from 'pino';
import { AppError, buildErrorResponseBody } from '../errors.js';

export const notFoundHandler: RequestHandler = (request) => {
  throw new AppError('not_found', `No route for ${request.method} ${request.path}.`);
};

// body-parser marks its errors with a `type` string. It exports no error
// class, so they are recognised by that shape.
function getBodyParserErrorType(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('type' in error)) {
    return undefined;
  }
  return typeof error.type === 'string' ? error.type : undefined;
}

function toKnownAppError(error: unknown): AppError | undefined {
  if (error instanceof AppError) {
    return error;
  }
  const bodyParserErrorType = getBodyParserErrorType(error);
  if (bodyParserErrorType === 'entity.parse.failed') {
    return new AppError('validation_failed', 'The request body is not valid JSON.');
  }
  if (bodyParserErrorType === 'entity.too.large') {
    return new AppError('payload_too_large', 'The request body is too large.');
  }
  return undefined;
}

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  // Express identifies error middleware by its four parameters, so `_next` must stay.
  return (error: unknown, request, response, _next) => {
    const knownError = toKnownAppError(error);
    if (knownError !== undefined) {
      response
        .status(knownError.statusCode)
        .json(buildErrorResponseBody(knownError.code, knownError.message, knownError.details));
      return;
    }

    // Unexpected failure: log the detail, show the client nothing internal.
    logger.error({ err: error, method: request.method, path: request.path }, 'Unhandled error');
    response
      .status(500)
      .json(buildErrorResponseBody('internal_error', 'Something went wrong on our side.'));
  };
}
