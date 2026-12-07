import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { readFreeUsage } from '../src/olivia/free-usage.ts';

let dir = '';
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('the use of the free models', () => {
  it('counts requests and tokens per day and provider, and shows only the limits providers reported', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'free-'));
    const file = path.join(dir, 'freeapi.db');
    const db = new DatabaseSync(file);
    db.exec(`create table requests (id integer primary key, platform text, status text, input_tokens int,
      output_tokens int, error text, created_at text);
      create table provider_quota_state (platform text, metric text, limit_value real, remaining_value real, reset_at text);
      create table api_keys (id integer primary key, enabled int, status text);`);
    const add = db.prepare(
      'insert into requests (platform, status, input_tokens, output_tokens, error, created_at) values (?, ?, ?, ?, ?, ?)',
    );
    add.run('kilo', 'success', 100, 50, null, '2026-12-06 08:00:00');
    add.run(
      'hub',
      'error',
      80,
      0,
      'API error 429: Rate limit exceeded https://x.example/y',
      '2026-12-06 08:01:00',
    );
    add.run('kilo', 'success', 10, 5, null, '2026-12-05 09:00:00');
    db.prepare('insert into provider_quota_state values (?, ?, ?, ?, ?)').run(
      'router9',
      'credits',
      100,
      40,
      null,
    );
    db.prepare('insert into provider_quota_state values (?, ?, ?, ?, ?)').run(
      'groq',
      'requests',
      null,
      null,
      null,
    );
    db.prepare('insert into api_keys (enabled, status) values (?, ?)').run(1, 'healthy');
    db.prepare('insert into api_keys (enabled, status) values (?, ?)').run(0, 'invalid');
    db.close();
    const usage = readFreeUsage(file, new Date('2026-12-06T12:00:00Z'));
    expect(usage?.today).toEqual({ requests: 2, ok: 1, tokens: 230 });
    expect(usage?.keys).toEqual({ total: 2, healthy: 1 });
    expect(usage?.days.map((d) => [d.day, d.requests])).toEqual([
      ['2026-12-05', 1],
      ['2026-12-06', 2],
    ]);
    expect(usage?.providers.find((p) => p.name === 'hub')?.lastError).toBe(
      'API error 429: Rate limit exceeded ',
    );
    expect(usage?.limits).toEqual([
      { provider: 'router9', metric: 'credits', limit: 100, remaining: 40, resetAt: null },
    ]);
  });

  it('answers nothing when the router is not on this computer', () => {
    expect(readFreeUsage(path.join(tmpdir(), 'no-such-free.db'), new Date())).toBeNull();
  });
});
