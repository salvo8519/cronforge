import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ERROR_CATALOG, type ErrorCode } from '../shared/errorCatalog.js';
import { logger } from './logger.js';

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly details?: unknown;
  public readonly expose: boolean;

  constructor(
    code: ErrorCode,
    message?: string,
    options?: { status?: number; details?: unknown; cause?: unknown; expose?: boolean }
  ) {
    const entry = ERROR_CATALOG[code];
    super(message ?? entry.en, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.code = code;
    this.status = options?.status ?? entry.status;
    this.details = options?.details;
    this.expose = options?.expose ?? this.status < 500;
  }
}

export class ValidationError extends AppError {
  constructor(message?: string, details?: unknown) {
    super('VALIDATION_ERROR', message, { status: 400, details });
    this.name = 'ValidationError';
  }
}

export class AuthenticationError extends AppError {
  constructor(code: 'UNAUTHORIZED' | 'INVALID_CREDENTIALS' | 'SESSION_EXPIRED' = 'UNAUTHORIZED', message?: string) {
    super(code, message, { status: 401 });
    this.name = 'AuthenticationError';
  }
}

export class AuthorizationError extends AppError {
  constructor(message?: string, code: 'FORBIDDEN' | 'CSRF_VALIDATION_FAILED' = 'FORBIDDEN') {
    super(code, message, { status: 403 });
    this.name = 'AuthorizationError';
  }
}

export class NotFoundError extends AppError {
  constructor(message?: string, code: 'NOT_FOUND' | 'ROUTE_NOT_FOUND' = 'NOT_FOUND') {
    super(code, message, { status: 404 });
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends AppError {
  constructor(message?: string, code: 'CONFLICT' | 'CONCURRENCY_CONFLICT' = 'CONFLICT', details?: unknown) {
    super(code, message, { status: 409, details });
    this.name = 'ConflictError';
  }
}

export class RateLimitError extends AppError {
  constructor(message?: string, details?: unknown) {
    super('RATE_LIMIT_EXCEEDED', message, { status: 429, details });
    this.name = 'RateLimitError';
  }
}

export class ExternalDependencyError extends AppError {
  constructor(message?: string, cause?: unknown) {
    super('EXTERNAL_DEPENDENCY_ERROR', message, { status: 502, cause, expose: false });
    this.name = 'ExternalDependencyError';
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof Error) {
    const maybeCode = (err as Error & { code?: string; status?: number }).code;
    if (maybeCode === 'CONCURRENCY_CONFLICT') {
      return new ConflictError(err.message, 'CONCURRENCY_CONFLICT');
    }
    if (maybeCode && maybeCode in ERROR_CATALOG) {
      return new AppError(maybeCode as ErrorCode, err.message, { cause: err });
    }
    return new AppError('INTERNAL_ERROR', err.message, { cause: err, expose: false });
  }
  return new AppError('INTERNAL_ERROR', 'Unexpected error', { cause: err, expose: false });
}

export function apiNotFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    api_version: 'v1',
    request_id: req.requestId ?? crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    success: false,
    data: null,
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    },
  });
}

export function apiErrorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  // Handle malformed JSON body from express.json()
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({
      api_version: 'v1',
      request_id: req.requestId ?? crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      success: false,
      data: null,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid JSON request payload',
      },
    });
    return;
  }

  const appErr = toAppError(err);
  const requestId = req.requestId ?? crypto.randomUUID();

  if (appErr.status >= 500) {
    logger.error(
      {
        err,
        requestId,
        method: req.method,
        path: req.originalUrl,
        code: appErr.code,
      },
      'Unhandled API exception'
    );
  } else {
    logger.warn(
      {
        requestId,
        method: req.method,
        path: req.originalUrl,
        code: appErr.code,
        status: appErr.status,
      },
      appErr.message
    );
  }

  res.status(appErr.status).json({
    api_version: 'v1',
    request_id: requestId,
    timestamp: new Date().toISOString(),
    success: false,
    data: null,
    error: {
      code: appErr.code,
      message: appErr.expose ? appErr.message : ERROR_CATALOG.INTERNAL_ERROR.en,
      ...(appErr.details !== undefined && appErr.expose ? { details: appErr.details } : {}),
    },
  });
}
