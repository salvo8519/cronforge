import pino, { type Logger } from 'pino';

const REDACT_PATHS = [
  'password',
  'secret',
  'token',
  'sessionToken',
  'csrfToken',
  'apiKey',
  'plainKey',
  'signingSecret',
  'ciphertext',
  'masterKey',
  'databaseUrl',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-csrf-token"]',
  '*.password',
  '*.secret',
  '*.token',
  '*.apiKey',
  '*.ciphertext',
  '*.authorization',
];

const level =
  process.env.LOG_LEVEL ??
  (process.env.NODE_ENV === 'test' ? 'silent' : process.env.NODE_ENV === 'production' ? 'info' : 'info');

export const logger: Logger = pino({
  name: 'cronforge',
  level,
  redact: {
    paths: REDACT_PATHS,
    censor: '***REDACTED***',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level(label) {
      return { level: label };
    },
  },
});

export function createChildLogger(bindings: {
  component?: string;
  requestId?: string;
  traceId?: string;
  jobId?: string;
  runId?: string;
  role?: string;
}): Logger {
  return logger.child(bindings);
}
