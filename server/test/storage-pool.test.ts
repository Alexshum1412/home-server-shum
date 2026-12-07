import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStorage } from '../src/files/storage.ts';

/** Two «disks» in temp folders: A is the configured one, B has more free room. */
let top = '';
let A = '';
let B = '';
beforeEach(async () => {
  top = await mkdtemp(path.join(tmpdir(), 'pool-'));
  A = path.join(top, 'A', 'Media');
  B = path.join(top, 'B', 'Media');
  await mkdir(A, { recursive: true });
  await mkdir(B, { recursive: true });
});
afterEach(async () => {
  await rm(top, { recursive: true, force: true });
});

const make = () =>
  createStorage({
    filesRoot: path.join(top, 'A', 'Files'),
    photosRoot: path.join(top, 'A', 'Photos'),
    mediaRoot: A,
    pool: (primary) => (primary === A ? [B] : []),
    minFreeBytes: 0,
    maxUploadBytes: 1024 ** 3,
    freeBytes: async (dir) => (dir.startsWith(path.join(top, 'B')) ? 900 * 1024 ** 3 : 100 * 1024 ** 3),
  });
const loc = (p = '') => ({ root: 'media' as const, space: 'shared' as const, path: p });
const body = (text: string) => Readable.from([Buffer.from(text)]);

describe('one library on every disk', () => {
  it('shows a folder of both disks as one, with the files of both', async () => {
    await mkdir(path.join(A, 'Фильмы'), { recursive: true });
    await mkdir(path.join(B, 'Фильмы'), { recursive: true });
    await writeFile(path.join(A, 'Фильмы', 'старый.mkv'), 'a');
    await writeFile(path.join(B, 'Фильмы', 'новый.mkv'), 'b');
    const storage = make();
    expect((await storage.list(loc(), 'mama')).map((e) => e.name)).toEqual(['Фильмы']);
    expect((await storage.list(loc('Фильмы'), 'mama')).map((e) => e.name)).toEqual([
      'новый.mkv',
      'старый.mkv',
    ]);
    expect((await storage.openFile(loc('Фильмы/новый.mkv'), 'mama')).file).toBe(
      path.join(B, 'Фильмы', 'новый.mkv'),
    );
  });

  it('puts a new folder and a new file on the disk with more room, and never two files of one name', async () => {
    const storage = make();
    await storage.mkdir(loc(), 'mama', 'Сериалы');
    expect(await readdir(B)).toContain('Сериалы');
    await mkdir(path.join(A, 'Сериалы'), { recursive: true });
    await writeFile(path.join(A, 'Сериалы', 'серия.mkv'), 'a');
    const saved = await storage.upload(loc('Сериалы'), 'mama', 'серия.mkv', 3, body('xyz'));
    expect(saved.name).toBe('серия (2).mkv');
    expect(await readdir(path.join(B, 'Сериалы'))).toContain('серия (2).mkv');
    await expect(storage.mkdir(loc(), 'mama', 'Сериалы')).rejects.toThrow(/уже есть/);
  });

  it('renames a folder on every disk, and the trash gives a file back to its disk', async () => {
    await mkdir(path.join(A, 'Музыка'), { recursive: true });
    await mkdir(path.join(B, 'Музыка'), { recursive: true });
    await writeFile(path.join(B, 'Музыка', 'песня.mp3'), 'b');
    const storage = make();
    await storage.rename(loc('Музыка'), 'mama', 'Песни');
    expect(await readdir(A)).toContain('Песни');
    expect(await readdir(B)).toContain('Песни');
    const id = await storage.trash(loc('Песни/песня.mp3'), 'mama');
    expect((await storage.listTrash('media', 'shared', 'mama')).map((e) => e.id)).toEqual([id]);
    await storage.restore('media', 'shared', 'mama', id);
    expect(await readdir(path.join(B, 'Песни'))).toContain('песня.mp3');
  });
});

describe('which folders are pooled', () => {
  it('only the family folders, on the disks of the pool', async () => {
    const { otherBases, poolDrives } = await import('../src/files/pool.ts');
    expect(poolDrives({ FAMILY_DISKS: 'c:; D:\\ ,e:' }, 'win32')).toEqual(['C:', 'D:', 'E:']);
    expect(otherBases('C:\\FamilyData\\Media', ['C:', 'D:'])).toEqual(['D:\\FamilyData\\Media']);
    expect(otherBases('C:\\Users\\PC\\Temp\\x', ['C:', 'D:'])).toEqual([]);
    expect(otherBases('C:\\FamilyServer\\data', ['C:', 'D:'])).toEqual([]);
  });
});
