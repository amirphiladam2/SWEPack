import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';

const CREDENTIAL_FIELD_PATTERN =
  /\b(password|pass|pwd|secret|token|key|url|dsn|connectionstring|parameters|params)\s*([=:])\s*("[^"]*"|'[^']*'|\S+)/gi;

const PG_DETAIL_PATTERN = /\b(DETAIL|PARAMETERS)\s*:\s*[\s\S]*/gi;

function readStringProp(obj: unknown, key: string): string | undefined {
  if (typeof obj !== 'object' || obj === null || !(key in obj)) {
    return undefined;
  }
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function readBooleanProp(obj: unknown, key: string): boolean | undefined {
  if (typeof obj !== 'object' || obj === null || !(key in obj)) {
    return undefined;
  }
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === 'boolean' ? value : undefined;
}

function sanitizeDiagnosticMessage(raw: string): string {
  const sanitized = raw
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+/g, '[REDACTED_URL]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(CREDENTIAL_FIELD_PATTERN, '$1$2[REDACTED]')
    .replace(PG_DETAIL_PATTERN, '$1: [REDACTED]')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[REDACTED_EMAIL]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!sanitized) {
    return 'Unknown error';
  }
  return sanitized.slice(0, 200);
}

function buildSafeHealthFailureDiagnostics(error: unknown) {
  const cause =
    typeof error === 'object' && error !== null && 'cause' in error
      ? (error as { cause?: unknown }).cause
      : undefined;

  const rawMessage =
    error instanceof Error
      ? error.message
      : (readStringProp(error, 'message') ??
        (typeof error === 'string' ? error : 'Database query failed'));

  const name =
    error instanceof Error ? error.name : readStringProp(error, 'name');
  const kind = readStringProp(error, 'kind');
  const code =
    readStringProp(error, 'sqlState') ??
    readStringProp(error, 'code') ??
    readStringProp(cause, 'sqlState') ??
    readStringProp(cause, 'code');
  const transient = readBooleanProp(error, 'transient');

  return {
    ...(name ? { name } : {}),
    ...(kind ? { kind } : {}),
    ...(code ? { code } : {}),
    ...(transient !== undefined ? { transient } : {}),
    message: sanitizeDiagnosticMessage(rawMessage),
  };
}

@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return {
        status: 'ok',
        database: 'ok',
        timestamp: new Date().toISOString(),
      };
    } catch (error: unknown) {
      this.logger.warn(
        `Database health check failed: ${JSON.stringify(buildSafeHealthFailureDiagnostics(error))}`,
      );
      throw new ServiceUnavailableException({
        status: 'error',
        database: 'unavailable',
      });
    }
  }
}
