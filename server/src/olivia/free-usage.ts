/**
 * How much of the free models has been used: read from the router's own database (freellmapi, on this PC), read-only.
 * Per day for the last two weeks, per provider for the last week, and the limits the providers themselves reported.
 * Nothing here is estimated: a provider that never said its limit is shown as «не сообщает».
 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { FreeModelsUsage } from '../../../shared/api.ts';
import type { Guards } from '../auth/guards.ts';
import { sendError } from '../lib/http.ts';

export const freeDbPath = (env: NodeJS.ProcessEnv): string =>
  env.FREELLM_DB?.trim() || 'C:\\FamilyServer\\apps\\freellmapi\\server\\data\\freeapi.db';

type Row = Record<string, unknown>;
const num = (value: unknown) => (typeof value === 'number' ? value : Number(value ?? 0) || 0);

export function readFreeUsage(dbPath: string, now: Date): FreeModelsUsage | null {
  if (!existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const days = db
      .prepare(
        `select date(created_at) as day, count(*) as requests, sum(status = 'success') as ok,
                sum(input_tokens) as input, sum(output_tokens) as output
           from requests where created_at >= datetime(?, '-14 days') group by day order by day`,
      )
      .all(now.toISOString()) as Row[];
    const providers = db
      .prepare(
        `select platform, count(*) as requests, sum(status = 'success') as ok,
                sum(input_tokens + output_tokens) as tokens,
                (select error from requests r2 where r2.platform = r.platform and r2.status != 'success'
                  order by r2.id desc limit 1) as lastError
           from requests r where created_at >= datetime(?, '-7 days')
          group by platform order by requests desc limit 12`,
      )
      .all(now.toISOString()) as Row[];
    const limits = db
      .prepare(
        `select platform, metric, limit_value as limitValue, remaining_value as remaining, reset_at as resetAt
           from provider_quota_state where limit_value is not null and limit_value > 0
          order by platform`,
      )
      .all() as Row[];
    const keys = db
      .prepare(`select count(*) as total, sum(enabled = 1 and status = 'healthy') as healthy from api_keys`)
      .get() as Row;
    const totals = db
      .prepare(
        `select count(*) as requests, sum(status = 'success') as ok, sum(input_tokens + output_tokens) as tokens
           from requests where date(created_at) = date(?)`,
      )
      .get(now.toISOString()) as Row;
    return {
      generatedAt: now.toISOString(),
      today: { requests: num(totals.requests), ok: num(totals.ok), tokens: num(totals.tokens) },
      keys: { total: num(keys.total), healthy: num(keys.healthy) },
      days: days.map((d) => ({
        day: String(d.day),
        requests: num(d.requests),
        ok: num(d.ok),
        inputTokens: num(d.input),
        outputTokens: num(d.output),
      })),
      providers: providers.map((p) => ({
        name: String(p.platform),
        requests: num(p.requests),
        ok: num(p.ok),
        tokens: num(p.tokens),
        // the provider's own words about why it refused, without keys or addresses
        lastError:
          typeof p.lastError === 'string' ? p.lastError.replace(/https?:\/\/\S+/g, '').slice(0, 160) : null,
      })),
      limits: limits.map((l) => ({
        provider: String(l.platform),
        metric: String(l.metric),
        limit: num(l.limitValue),
        remaining: l.remaining === null || l.remaining === undefined ? null : num(l.remaining),
        resetAt: typeof l.resetAt === 'string' ? l.resetAt : null,
      })),
    };
  } finally {
    db.close();
  }
}

export function registerFreeUsageRoutes(
  app: FastifyInstance,
  deps: { guards: Guards; dbPath: string; clock: () => Date },
): void {
  app.get('/api/admin/free-models', { preHandler: deps.guards.requireAdmin }, async (_request, reply) => {
    try {
      const usage = readFreeUsage(deps.dbPath, deps.clock());
      if (!usage)
        return sendError(
          reply,
          404,
          'not_configured',
          'Роутер бесплатных моделей на этом компьютере не найден.',
        );
      return reply.header('cache-control', 'no-store').send(usage);
    } catch {
      return sendError(
        reply,
        503,
        'unavailable',
        'Не получилось прочитать статистику роутера бесплатных моделей.',
      );
    }
  });
}
