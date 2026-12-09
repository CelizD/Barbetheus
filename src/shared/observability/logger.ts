import { createHmac } from 'node:crypto';
import type { LogLevel } from '@/shared/config/env';

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /pass(word)?|secret|token|authorization|cookie|credit|card|pan|cvv|email|phone|telefono|correo|ssn|rfc|curp|api[_-]?key|service[_-]?role/i;

export interface LogRecord {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly release: string;
  readonly env: string;
  readonly requestId?: string;
  readonly tenantHash?: string;
  readonly context?: Record<string, unknown>;
}

export interface LoggerOptions {
  readonly level: LogLevel;
  readonly release: string;
  readonly env: string;
  readonly tenantHashSalt: string;
  readonly sink?: (serialized: string, record: LogRecord) => void;
}

export function pseudonymizeTenantId(tenantId: string, salt: string): string {
  return createHmac('sha256', salt).update(tenantId).digest('hex').slice(0, 16);
}

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[TRUNCATED]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === 'object') {
    const sanitized: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        sanitized[key] = '[REDACTED]';
      } else {
        sanitized[key] = redactSensitiveData(entry, depth + 1);
      }
    }
    return sanitized;
  }
  return value;
}

export interface LogMeta {
  readonly requestId?: string;
  readonly tenantId?: string;
  readonly context?: Record<string, unknown>;
}

export interface Logger {
  debug(message: string, meta?: LogMeta): void;
  info(message: string, meta?: LogMeta): void;
  warn(message: string, meta?: LogMeta): void;
  error(message: string, meta?: LogMeta): void;
}

function defaultSink(serialized: string, record: LogRecord): void {
  if (record.level === 'error') {
    console.error(serialized);
  } else if (record.level === 'warn') {
    console.warn(serialized);
  } else {
    console.info(serialized);
  }
}

export function createLogger(options: LoggerOptions): Logger {
  const sink = options.sink ?? defaultSink;
  const minWeight = LOG_LEVEL_WEIGHT[options.level];

  const write = (level: LogLevel, message: string, meta?: LogMeta): void => {
    if (LOG_LEVEL_WEIGHT[level] < minWeight) {
      return;
    }

    const record: LogRecord = {
      timestamp: new Date().toISOString(),
      level,
      message,
      release: options.release,
      env: options.env,
      ...(meta?.requestId ? { requestId: meta.requestId } : {}),
      ...(meta?.tenantId
        ? { tenantHash: pseudonymizeTenantId(meta.tenantId, options.tenantHashSalt) }
        : {}),
      ...(meta?.context
        ? { context: redactSensitiveData(meta.context) as Record<string, unknown> }
        : {}),
    };

    sink(JSON.stringify(record), record);
  };

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
  };
}
