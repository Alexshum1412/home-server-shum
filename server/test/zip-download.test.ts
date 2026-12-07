import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readZipEntries, readZipEntry } from '../src/comics/zip.ts';
import { ADMIN, addUser, cookieFor, createTestApp, FAMILY, removeDir, type TestApp } from './helpers.ts';

const apps: TestApp[] = [];
const temps: string[] = [];
afterEach(async () => {
  for (const t of apps.splice(0)) {
    await t.app.close();
    await removeDir(t.dataDir);
  }
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('downloading several files at once', () => {
  it('makes one .zip of the chosen files, only for the person who asked', async () => {
    const t = await createTestApp();
    apps.push(t);
    await addUser(t.dataDir, t.clock, ADMIN);
    const mama = await addUser(t.dataDir, t.clock, FAMILY);
    const cookie = await cookieFor(t.app, FAMILY);
    const folder = path.join(t.config.photosDir, 'users', mama.username, '2026-11');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'a.jpg'), 'первое');
    await writeFile(path.join(folder, 'b.jpg'), 'второе');
    await writeFile(path.join(folder, 'c.jpg'), 'третье');
    const asked = await t.app.inject({
      method: 'POST',
      url: '/api/storage/photos/zip',
      headers: { cookie },
      payload: { space: 'personal', path: '2026-11', names: ['a.jpg', 'c.jpg'] },
    });
    expect(asked.statusCode).toBe(200);
    const { url, files } = asked.json() as { url: string; files: number };
    expect(files).toBe(2);
    const zip = await t.app.inject({ url, headers: { cookie } });
    expect(zip.statusCode).toBe(200);
    expect(zip.headers['content-type']).toBe('application/zip');
    const dir = await mkdtemp(path.join(tmpdir(), 'zip-'));
    temps.push(dir);
    const file = path.join(dir, 'x.zip');
    await writeFile(file, zip.rawPayload);
    const entries = await readZipEntries(file);
    expect(entries.map((e) => e.name)).toEqual(['a.jpg', 'c.jpg']);
    expect((await readZipEntry(file, entries[1]!)).toString()).toBe('третье');
    // somebody else cannot use the link
    const papa = await cookieFor(t.app, ADMIN);
    expect((await t.app.inject({ url, headers: { cookie: papa } })).statusCode).toBe(404);
  });
});
