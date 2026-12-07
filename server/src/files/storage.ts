/**
 * Family storage (P4): personal and shared spaces for files and photos.
 *
 *   <files root>\users\<login>\...   personal files (incl. «Загрузки» from the download queue)
 *   <files root>\shared\...          family files
 *   <photos root>\users\<login>\...  personal photos and videos (by month)
 *   <photos root>\shared\...         family album
 *   <root>\.trash\...                deleted items (never deleted for good by the portal)
 *   <photos root>\.thumbs\...        thumbnails made by the uploading browser
 *
 * The personal space is always the signed-in user's own: no request can name another user's
 * folder, not even an admin's. Every path is resolved inside its space and checked again after
 * following links (realpath), so «..», drive letters, streams and junctions cannot escape.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fsp, type Stats } from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FileEntry, StorageRoot, StorageSpace } from '../../../shared/api.ts';
import { ALBUMS_FOLDER, type AlbumEntry, type TrashEntry } from '../../../shared/storage-extras.ts';
import { readJsonFile, writeJsonAtomic } from '../lib/json-store.ts';
import { createJpegStripper } from './jpeg.ts';
import { BLOCKED_TYPE_MESSAGE, isBlockedName, sanitizeName, uniqueName } from './names.ts';

export class StorageError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface StorageOptions {
  filesRoot: string;
  photosRoot: string;
  /**
   * The same place on the other disks of the server («C:\FamilyData\Media» → «D:\FamilyData\Media»). Everything is
   * shown as one tree; new files go to the disk with the most free room. Empty: one disk, as before.
   */
  pool?: (primary: string) => string[];
  /** The family media library (cinema, music, books) and the comics folder: shared places, no personal part. */
  mediaRoot?: string;
  comicsRoot?: string;
  minFreeBytes: number;
  maxUploadBytes: number;
  freeBytes: (dir: string) => Promise<number | null>;
  /** Refuses what would go over a person's quota (optional: no quota). */
  quota?: {
    check(username: string, extraBytes: number): Promise<void>;
    added(username: string, bytes: number): void;
    invalidate(username: string): void;
  };
  /** Told about every photo that was stored, for the exact-duplicate check (optional). */
  hashes?: { record(space: StorageSpace, username: string, hash: string, rel: string): Promise<void> };
}

export interface Location {
  root: StorageRoot;
  space: StorageSpace;
  /** Relative path inside the space ('' = the space itself), forward slashes. */
  path: string;
}

const PATH_MAX = 400;

/** Media types the photo library accepts, recognised by content, not by name. */
export type MediaKind = 'image' | 'video';

/** Content sniffing of the first bytes: a renamed program or HTML page is not a photo. */
export function sniffMedia(head: Buffer): { kind: MediaKind; mime: string } | null {
  const b = head;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return { kind: 'image', mime: 'image/jpeg' };
  if (
    b.length >= 8 &&
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { kind: 'image', mime: 'image/png' };
  }
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1')))
    return { kind: 'image', mime: 'image/gif' };
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { kind: 'image', mime: 'image/webp' };
  }
  if (b.length >= 12 && b.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = b.subarray(8, 12).toString('latin1');
    if (/^(heic|heix|heim|heis|mif1|msf1|hevc|hevx|avif)$/.test(brand)) {
      return { kind: 'image', mime: brand === 'avif' ? 'image/avif' : 'image/heic' };
    }
    if (brand === 'qt  ') return { kind: 'video', mime: 'video/quicktime' };
    return { kind: 'video', mime: 'video/mp4' };
  }
  if (b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3) return { kind: 'video', mime: 'video/webm' };
  return null;
}

/** A Windows program (PE) starts with "MZ": refused whatever its name says. */
export function looksLikeProgram(head: Buffer): boolean {
  return head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a;
}

/** Content type for serving a stored file; only safe types may be shown inline. */
export function contentTypeFor(name: string): { type: string; inline: boolean } {
  const ext = path.extname(name).toLowerCase();
  const inline: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
  };
  const type = inline[ext];
  // Everything else (incl. HTML and SVG, which can run scripts) is a plain download.
  return type ? { type, inline: true } : { type: 'application/octet-stream', inline: false };
}

/**
 * Puts a finished temp file into `dir` under the first free name, never replacing a file: a hard link
 * fails with EEXIST when the name is taken (a rename would silently overwrite it on Windows), and the
 * next free name is tried. Two uploads of the same name at the same moment both survive.
 */
export async function placeFile(temp: string, dir: string, name: string): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = await uniqueName(dir, name);
    try {
      await fsp.link(temp, path.join(dir, candidate));
      await fsp.rm(temp, { force: true });
      return candidate;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV' || code === 'EINVAL') {
        // A file system without hard links: best effort, checked right before the rename.
        const free = await fsp.lstat(path.join(dir, candidate)).then(
          () => false,
          () => true,
        );
        if (!free) continue;
        await fsp.rename(temp, path.join(dir, candidate));
        return candidate;
      }
      throw error;
    }
  }
  throw new StorageError(409, 'busy', 'Не удалось подобрать свободное имя файла. Попробуйте ещё раз.');
}

/**
 * Feeds the request body into `sink` (guard → file). On any failure the request is unpiped and
 * drained instead of destroyed: destroying it would cut the connection before the client gets
 * the explanation (e.g. 415 «only photos»).
 */
export async function writeFromRequest(
  body: NodeJS.ReadableStream,
  guard: Transform,
  file: NodeJS.WritableStream,
  /** Stages between the guard and the file (a metadata stripper, a byte counter). */
  stages: Transform[] = [],
): Promise<void> {
  const done = pipeline([guard, ...stages, file]);
  const onError = (error: Error) => guard.destroy(error);
  const onAborted = () =>
    guard.destroy(Object.assign(new Error('Передача прервалась'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }));
  body.on('error', onError);
  body.on('aborted', onAborted);
  body.pipe(guard);
  try {
    await done;
  } catch (error) {
    body.unpipe(guard);
    body.resume();
    throw error;
  } finally {
    body.off('error', onError);
    body.off('aborted', onAborted);
  }
}

/** The first bytes of an upload: no programs; in «Фото» only pictures and videos. Returns what a photo turned out to be. */
export function checkHead(root: StorageRoot, head: Buffer): MediaKind | null {
  if (looksLikeProgram(head)) throw new StorageError(422, 'blocked_type', BLOCKED_TYPE_MESSAGE);
  const sniffed = sniffMedia(head);
  if (root === 'photos' && !sniffed) {
    throw new StorageError(415, 'not_media', 'В «Фото» можно добавлять только фотографии и видео.');
  }
  return sniffed?.kind ?? null;
}

export function createStorage(options: StorageOptions) {
  /** Bytes promised to uploads that are still running: parallel uploads must not all pass the same free-space check. */
  let reservedBytes = 0;
  function rootDir(root: StorageRoot): string {
    if (root === 'photos') return options.photosRoot;
    if (root === 'media' || root === 'comics') {
      const dir = root === 'media' ? options.mediaRoot : options.comicsRoot;
      if (!dir) throw new StorageError(404, 'not_found', 'Эта папка на сервере не настроена.');
      return dir;
    }
    return options.filesRoot;
  }

  /** The media library and the comics are one shared place each (their folders are what the cinema and the reader show). */
  const isLibrary = (root: StorageRoot) => root === 'media' || root === 'comics';

  function spaceDir(root: StorageRoot, space: StorageSpace, username: string): string {
    if (isLibrary(root)) {
      if (space !== 'shared')
        throw new StorageError(400, 'bad_request', 'Медиатека и комиксы — общие для всей семьи.');
      return rootDir(root);
    }
    return space === 'shared'
      ? path.join(rootDir(root), 'shared')
      : path.join(rootDir(root), 'users', username);
  }

  function trashDir(root: StorageRoot, space: StorageSpace, username: string, base?: string): string {
    if (base && base !== spaceDir(root, space, username)) return path.join(base, '.trash-pool');
    if (isLibrary(root)) return path.join(rootDir(root), '.trash');
    return space === 'shared'
      ? path.join(rootDir(root), '.trash', 'shared')
      : path.join(rootDir(root), '.trash', 'users', username);
  }

  function splitPath(rel: string): string[] {
    if (rel.length > PATH_MAX) throw new StorageError(400, 'bad_path', 'Слишком длинный путь.');
    const parts = rel.split(/[\\/]+/).filter((p) => p !== '');
    for (const part of parts) {
      if (sanitizeName(part) !== part) throw new StorageError(400, 'bad_path', 'Недопустимое имя в пути.');
      // Hidden names are the portal's own (unfinished uploads, trash index): not reachable by a path.
      if (part.startsWith('.')) throw new StorageError(400, 'bad_path', 'Недопустимое имя в пути.');
    }
    return parts;
  }

  /** The space on every disk of the pool, the configured one first. */
  function spaceDirs(root: StorageRoot, space: StorageSpace, username: string): string[] {
    const primary = rootDir(root);
    const own = spaceDir(root, space, username);
    const rel = path.relative(primary, own);
    return [own, ...(options.pool?.(primary) ?? []).map((other) => path.join(other, rel))];
  }

  const exists = (p: string) =>
    fsp.lstat(p).then(
      (stat) => !stat.isSymbolicLink(),
      () => false,
    );

  /** Absolute path of a location on whichever disk has it (the configured one first); refuses anything outside. */
  async function resolve(loc: Location, username: string, mustExist = true): Promise<string> {
    const all = spaceDirs(loc.root, loc.space, username);
    if (all.length > 1) {
      const parts = splitPath(loc.path);
      for (const base of all.slice(1)) {
        if (parts.length > 0 && (await exists(path.join(base, ...parts))))
          return resolveIn(base, loc, mustExist);
      }
    }
    return resolveIn(all[0] as string, loc, mustExist);
  }

  /** The folder `loc` on every disk where it is. */
  async function foldersOf(loc: Location, username: string): Promise<string[]> {
    const parts = splitPath(loc.path);
    const found: string[] = [];
    for (const [i, base] of spaceDirs(loc.root, loc.space, username).entries()) {
      // the top of the space always exists on the configured disk (it is made on first use)
      if ((i === 0 && parts.length === 0) || (await exists(path.join(base, ...parts)))) {
        found.push(await resolveIn(base, loc, true));
      }
    }
    // nothing usable: the configured disk answers (with «нет такого» or «доступ запрещён» for a link out of the space)
    if (found.length === 0) found.push(await resolveIn(spaceDir(loc.root, loc.space, username), loc, true));
    return found;
  }

  /**
   * The folder `loc` on the disk where a new file of `needBytes` should go: the one with the most free room. The folder
   * is made there when it is only on another disk, so a family member never sees which disk holds what.
   */
  async function writeDir(
    loc: Location,
    username: string,
    needBytes = 0,
  ): Promise<{ dir: string; base: string }> {
    const all = spaceDirs(loc.root, loc.space, username);
    const parts = splitPath(loc.path);
    if (all.length === 1) return { dir: await resolve(loc, username), base: all[0] as string };
    // the folder must exist somewhere (a new folder is made by «Новая папка», not by an upload)
    if (
      parts.length > 0 &&
      !(await Promise.all(all.map((b) => exists(path.join(b, ...parts))))).some(Boolean)
    ) {
      throw new StorageError(404, 'not_found', 'Такой папки нет.');
    }
    let best = all[0] as string;
    let bestFree = -1;
    for (const base of all) {
      // a disk that is not plugged in is skipped (its drive letter has no root)
      if (!(await exists(path.parse(base).root))) continue;
      const free = (await options.freeBytes(base).catch(() => null)) ?? 0;
      if (free > bestFree) {
        best = base;
        bestFree = free;
      }
    }
    if (bestFree >= 0 && bestFree - needBytes < options.minFreeBytes) best = all[0] as string;
    await fsp.mkdir(path.join(best, ...parts), { recursive: true });
    return { dir: await resolveIn(best, loc, true), base: best };
  }

  /** A name that is free in the folder on every disk (two files of one name on two disks would hide each other). */
  async function freeName(loc: Location, username: string, name: string): Promise<string> {
    const dirs = spaceDirs(loc.root, loc.space, username).map((b) => path.join(b, ...splitPath(loc.path)));
    if (dirs.length === 1) return name;
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    for (let n = 1; n < 1000; n += 1) {
      const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
      if (!(await Promise.all(dirs.map((d) => exists(path.join(d, candidate))))).some(Boolean))
        return candidate;
    }
    return name;
  }

  async function resolveIn(base: string, loc: Location, mustExist: boolean): Promise<string> {
    await fsp.mkdir(base, { recursive: true });
    const full = path.join(base, ...splitPath(loc.path));
    const realBase = await fsp.realpath(base);
    let probe = full;
    // The deepest existing ancestor must stay inside the space after following links.
    for (;;) {
      try {
        const real = await fsp.realpath(probe);
        const rel = path.relative(realBase, real);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          throw new StorageError(403, 'outside', 'Доступ к этому месту запрещён.');
        }
        break;
      } catch (error) {
        if (error instanceof StorageError) throw error;
        if (mustExist && probe === full)
          throw new StorageError(404, 'not_found', 'Такого файла или папки нет.');
        const parent = path.dirname(probe);
        if (parent === probe) throw new StorageError(404, 'not_found', 'Такого файла или папки нет.');
        probe = parent;
      }
    }
    return full;
  }

  function entryOf(name: string, stat: Stats, hasThumb: boolean): FileEntry {
    const dir = stat.isDirectory();
    return {
      name,
      type: dir ? 'dir' : 'file',
      sizeBytes: dir ? null : stat.size,
      modifiedAt: stat.mtime.toISOString(),
      mime: dir ? null : (contentTypeFor(name).type.split(';')[0] ?? null),
      hasThumb,
    };
  }

  async function ensureSpace(dir: string, needBytes: number): Promise<void> {
    const free = await options.freeBytes(dir);
    if (free !== null && free - reservedBytes - needBytes < options.minFreeBytes) {
      throw new StorageError(507, 'no_space', 'На диске сервера мало места. Сообщите администратору.');
    }
  }

  // --- the trash index: where each item came from, so that «Вернуть» can put it back ---------------
  interface TrashIndex {
    version: 1;
    entries: Record<string, { name: string; from: string; at: string }>;
  }
  const trashQueues = new Map<string, Promise<unknown>>();

  /** Beside the trash, not inside it: the folder the owner opens stays exactly what the portal moved there. */
  function trashIndexFile(root: StorageRoot, space: StorageSpace, username: string, base?: string): string {
    if (base && base !== spaceDir(root, space, username))
      return path.join(base, '.trash-pool', '.index.json');
    return path.join(
      rootDir(root),
      '.index',
      `trash-${space === 'shared' ? 'shared' : `user-${username}`}.json`,
    );
  }

  async function readTrashIndex(file: string): Promise<TrashIndex> {
    try {
      const data = (await readJsonFile(file)) as Partial<TrashIndex> | undefined;
      return { version: 1, entries: data?.entries ?? {} };
    } catch {
      return { version: 1, entries: {} }; // an unreadable index costs only the original folders
    }
  }

  /** Changes of one trash's index go one after another. */
  function changeTrashIndex(file: string, change: (index: TrashIndex) => void): Promise<void> {
    const previous = trashQueues.get(file) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const index = await readTrashIndex(file);
        change(index);
        await writeJsonAtomic(file, index);
      })
      .catch(() => undefined);
    trashQueues.set(file, next);
    return next;
  }

  const addTrashIndexEntry = (file: string, id: string, entry: { name: string; from: string; at: string }) =>
    changeTrashIndex(file, (index) => {
      index.entries[id] = entry;
    });
  const dropTrashIndexEntry = (file: string, id: string) =>
    changeTrashIndex(file, (index) => {
      delete index.entries[id];
    });

  return {
    rootDir,
    spaceDir,

    async list(loc: Location, username: string): Promise<FileEntry[]> {
      const dirs = await foldersOf(loc, username);
      if (!(await fsp.stat(dirs[0] as string)).isDirectory())
        throw new StorageError(400, 'not_a_folder', 'Это не папка.');
      const entries: FileEntry[] = [];
      const seen = new Set<string>();
      for (const dir of dirs) {
        const names = await fsp.readdir(dir).catch(() => [] as string[]);
        const nameSet = new Set(names);
        for (const name of names) {
          if (seen.has(name.toLowerCase())) continue; // a folder on two disks is one folder
          seen.add(name.toLowerCase());
          if (name.startsWith('.')) continue; // partial downloads, uploads in progress
          // The torrent client keeps «name.aria2» beside «name» while it works on it (or seeds it): not a file of the family.
          if (name.endsWith('.aria2') && nameSet.has(name.slice(0, -'.aria2'.length))) continue;
          try {
            const s = await fsp.lstat(path.join(dir, name));
            if (s.isSymbolicLink()) continue;
            let thumb = false;
            if (loc.root === 'photos' && s.isFile()) {
              thumb = await fsp
                .access(this.thumbPath(loc, username, name))
                .then(() => true)
                .catch(() => false);
            }
            entries.push(entryOf(name, s, thumb));
          } catch {
            // vanished meanwhile
          }
        }
      }
      return entries.sort((a, b) =>
        a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name, 'ru'),
      );
    },

    thumbPath(loc: Location, username: string, fileName: string): string {
      const owner = loc.space === 'shared' ? 'shared' : path.join('users', username);
      return path.join(options.photosRoot, '.thumbs', owner, ...splitPath(loc.path), `${fileName}.jpg`);
    },

    async openFile(loc: Location, username: string) {
      const file = await resolve(loc, username);
      const stat = await fsp.stat(file);
      if (!stat.isFile()) throw new StorageError(400, 'not_a_file', 'Это папка, а не файл.');
      return { file, stat, name: path.basename(file) };
    },

    async openThumb(loc: Location, username: string) {
      const parts = splitPath(loc.path);
      const name = parts.pop();
      if (!name) throw new StorageError(404, 'not_found', 'Нет миниатюры.');
      await resolve(loc, username); // the photo itself must exist in the user's space
      const thumb = this.thumbPath({ ...loc, path: parts.join('/') }, username, name);
      const stat = await fsp.stat(thumb).catch(() => null);
      if (!stat?.isFile()) throw new StorageError(404, 'not_found', 'Нет миниатюры.');
      return { file: thumb, stat };
    },

    async mkdir(loc: Location, username: string, rawName: string): Promise<string> {
      const name = sanitizeName(rawName);
      if (!name || name.startsWith('.')) throw new StorageError(400, 'bad_name', 'Недопустимое имя папки.');
      for (const dir of await foldersOf(loc, username)) {
        if (await exists(path.join(dir, name)))
          throw new StorageError(409, 'exists', 'Папка или файл с таким именем уже есть.');
      }
      const parent = (await writeDir(loc, username)).dir;
      const target = path.join(parent, name);
      try {
        await fsp.mkdir(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new StorageError(409, 'exists', 'Папка или файл с таким именем уже есть.');
        }
        throw error;
      }
      return name;
    },

    async rename(loc: Location, username: string, rawName: string): Promise<string> {
      if (loc.path === '') throw new StorageError(400, 'bad_path', 'Эту папку переименовать нельзя.');
      const name = sanitizeName(rawName);
      if (!name || name.startsWith('.')) throw new StorageError(400, 'bad_name', 'Недопустимое имя.');
      const source = await resolve(loc, username);
      const stat = await fsp.stat(source);
      if (stat.isFile() && isBlockedName(name))
        throw new StorageError(422, 'blocked_type', BLOCKED_TYPE_MESSAGE);
      const target = path.join(path.dirname(source), name);
      if (target.toLowerCase() !== source.toLowerCase()) {
        if (
          await fsp.lstat(target).then(
            () => true,
            () => false,
          )
        ) {
          throw new StorageError(409, 'exists', 'Папка или файл с таким именем уже есть.');
        }
      }
      if (stat.isDirectory()) {
        for (const other of await foldersOf(loc, username)) {
          if (other === source) continue;
          const otherTarget = path.join(path.dirname(other), name);
          if (await exists(otherTarget))
            throw new StorageError(409, 'exists', 'Папка или файл с таким именем уже есть.');
          await fsp.rename(other, otherTarget);
        }
      }
      await fsp.rename(source, target);
      if (loc.root === 'photos') {
        const parent = loc.path.split('/').slice(0, -1).join('/');
        if (stat.isFile()) {
          const oldThumb = this.thumbPath({ ...loc, path: parent }, username, path.basename(source));
          await fsp
            .rename(oldThumb, this.thumbPath({ ...loc, path: parent }, username, name))
            .catch(() => undefined);
        } else {
          // The previews of a renamed month/folder move with it.
          await fsp
            .rename(
              this.thumbFolder(loc, username),
              this.thumbFolder({ ...loc, path: parent ? `${parent}/${name}` : name }, username),
            )
            .catch(() => undefined);
        }
      }
      return name;
    },

    /** Moves an item to the space's trash (the portal never deletes for good). */
    async trash(loc: Location, username: string): Promise<string> {
      if (loc.path === '') throw new StorageError(400, 'bad_path', 'Эту папку удалить нельзя.');
      const sources = await foldersOf(loc, username);
      const source = sources[0] as string;
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      const stat = await fsp.stat(source);
      const bases = spaceDirs(loc.root, loc.space, username);
      let name = '';
      for (const part of sources) {
        const base = bases.find((b) => part.startsWith(b + path.sep)) ?? bases[0];
        const bin = trashDir(loc.root, loc.space, username, base);
        await fsp.mkdir(bin, { recursive: true });
        const id = name === '' ? await uniqueName(bin, `${stamp} ${path.basename(source)}`) : name;
        name = id;
        await fsp.rename(part, path.join(bin, id));
        await addTrashIndexEntry(trashIndexFile(loc.root, loc.space, username, base), id, {
          name: path.basename(source),
          from: splitPath(loc.path).slice(0, -1).join('/'),
          at: new Date().toISOString(),
        });
      }
      if (loc.space === 'personal') options.quota?.invalidate(username);
      if (loc.root === 'photos') {
        // A preview is a cache of that very picture: it must not outlive it (a later file of the same
        // name would show the old picture).
        if (stat.isFile()) {
          const parent = loc.path.split('/').slice(0, -1).join('/');
          await fsp.rm(this.thumbPath({ ...loc, path: parent }, username, path.basename(source)), {
            force: true,
          });
        } else {
          await fsp.rm(this.thumbFolder(loc, username), { recursive: true, force: true });
        }
      }
      return name;
    },

    /** What is in the space's trash, newest first. The portal never empties it. */
    async listTrash(root: StorageRoot, space: StorageSpace, username: string): Promise<TrashEntry[]> {
      const entries: TrashEntry[] = [];
      const seenIds = new Set<string>();
      for (const base of spaceDirs(root, space, username)) {
        const bin = trashDir(root, space, username, base);
        let names: string[];
        try {
          names = await fsp.readdir(bin);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw error;
        }
        const index = await readTrashIndex(trashIndexFile(root, space, username, base));
        for (const id of names) {
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          if (id.startsWith('.')) continue;
          const stat = await fsp.lstat(path.join(bin, id)).catch(() => null);
          if (!stat || stat.isSymbolicLink()) continue;
          const known = index.entries[id];
          const stamped = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2}) (.+)$/.exec(id);
          entries.push({
            id,
            name: known?.name ?? stamped?.[6] ?? id,
            type: stat.isDirectory() ? 'dir' : 'file',
            sizeBytes: stat.isDirectory() ? null : stat.size,
            deletedAt:
              known?.at ??
              (stamped
                ? new Date(
                    Number(stamped[1]),
                    Number(stamped[2]) - 1,
                    Number(stamped[3]),
                    Number(stamped[4]),
                    Number(stamped[5]),
                  ).toISOString()
                : stat.mtime.toISOString()),
            from: known?.from ?? null,
          });
        }
      }
      return entries.sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''));
    },

    /**
     * Puts an item back from the trash: into the folder it came from when that still exists, otherwise
     * into the top of the space; under a free name, never over something. Nothing is deleted.
     */
    async restore(
      root: StorageRoot,
      space: StorageSpace,
      username: string,
      id: string,
    ): Promise<{ name: string; folder: string }> {
      // The id is a name inside the trash and nothing else: no separators, no dots in front, no tricks.
      if (sanitizeName(id) !== id || id.startsWith('.')) {
        throw new StorageError(400, 'bad_name', 'Недопустимое имя.');
      }
      const bases = spaceDirs(root, space, username);
      const parts: Array<{ base: string; source: string }> = [];
      for (const base of bases) {
        const candidate = path.join(trashDir(root, space, username, base), id);
        const there = await fsp.lstat(candidate).catch(() => null);
        if (there && !there.isSymbolicLink()) parts.push({ base, source: candidate });
      }
      const first = parts[0];
      if (!first) throw new StorageError(404, 'not_found', 'Этого в корзине уже нет.');
      const source = first.source;
      const stat = await fsp.lstat(source);
      const index = await readTrashIndex(trashIndexFile(root, space, username, first.base));
      const known = index.entries[id];
      const stamped = /^\d{8}-\d{4} (.+)$/.exec(id);
      const original = sanitizeName(known?.name ?? stamped?.[1] ?? id) ?? id;
      let folder = '';
      let target = await resolve({ root, space, path: '' }, username);
      if (known?.from) {
        try {
          const wanted = await resolve({ root, space, path: known.from }, username);
          if ((await fsp.stat(wanted)).isDirectory()) {
            target = wanted;
            folder = known.from;
          }
        } catch {
          // the old folder is gone or no longer allowed: the top of the space it is
        }
      }
      if (stat.isFile() && isBlockedName(original)) {
        throw new StorageError(422, 'blocked_type', BLOCKED_TYPE_MESSAGE);
      }
      const name = await uniqueName(target, original);
      // each part goes back on its own disk, into the same folder
      const rel = path.relative(spaceDir(root, space, username), target);
      for (const part of parts) {
        const home = part.base === spaceDir(root, space, username) ? target : path.join(part.base, rel);
        await fsp.mkdir(home, { recursive: true });
        await fsp.rename(part.source, path.join(home, name));
        await dropTrashIndexEntry(trashIndexFile(root, space, username, part.base), id);
      }
      if (space === 'personal') options.quota?.invalidate(username);
      return { name, folder };
    },

    /**
     * Moves an item into another folder of the same space (and the same library). A folder cannot go
     * into itself. The name stays, or gets a number when the target already has one like it.
     */
    async move(loc: Location, username: string, toFolder: string): Promise<{ name: string; folder: string }> {
      if (loc.path === '') throw new StorageError(400, 'bad_path', 'Эту папку переместить нельзя.');
      const source = await resolve(loc, username);
      const target = await resolve({ ...loc, path: toFolder }, username);
      const sourceStat = await fsp.stat(source);
      if (!(await fsp.stat(target)).isDirectory()) {
        throw new StorageError(400, 'not_a_folder', 'Переместить можно только в папку.');
      }
      const into = path.relative(source, target);
      if (sourceStat.isDirectory() && (into === '' || (!into.startsWith('..') && !path.isAbsolute(into)))) {
        throw new StorageError(400, 'bad_path', 'Папку нельзя переместить внутрь неё самой.');
      }
      const here = path.dirname(source);
      const folder = splitPath(toFolder).join('/');
      if (path.relative(here, target) === '') return { name: path.basename(source), folder };
      const name = await uniqueName(target, path.basename(source));
      const bases = spaceDirs(loc.root, loc.space, username);
      const rel = path.relative(bases[0] as string, target);
      for (const part of await foldersOf(loc, username)) {
        const base = bases.find((b) => part.startsWith(b + path.sep)) ?? (bases[0] as string);
        // the item stays on its disk: the target folder is made there when it is only on another one
        const into = base === bases[0] ? target : path.join(base, rel);
        await fsp.mkdir(into, { recursive: true });
        await fsp.rename(part, path.join(into, name));
      }
      if (loc.root === 'photos') {
        // The previews follow their pictures (they are looked for by folder and name).
        const parent = splitPath(loc.path).slice(0, -1).join('/');
        if (sourceStat.isFile()) {
          const oldThumb = this.thumbPath({ ...loc, path: parent }, username, path.basename(source));
          const newThumb = this.thumbPath({ ...loc, path: folder }, username, name);
          await fsp.mkdir(path.dirname(newThumb), { recursive: true }).catch(() => undefined);
          await fsp.rename(oldThumb, newThumb).catch(() => undefined);
        } else {
          const newThumbs = this.thumbFolder(
            { ...loc, path: folder === '' ? name : `${folder}/${name}` },
            username,
          );
          await fsp.mkdir(path.dirname(newThumbs), { recursive: true }).catch(() => undefined);
          await fsp.rename(this.thumbFolder(loc, username), newThumbs).catch(() => undefined);
        }
      }
      return { name, folder };
    },

    /** The albums of a photo space: folders under «Альбомы», with how many pictures each holds. */
    async albums(space: StorageSpace, username: string): Promise<AlbumEntry[]> {
      const base = path.join(spaceDir('photos', space, username), ALBUMS_FOLDER);
      let names: string[];
      try {
        names = await fsp.readdir(base);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const albums: AlbumEntry[] = [];
      for (const name of names) {
        if (name.startsWith('.')) continue;
        const dir = path.join(base, name);
        const stat = await fsp.lstat(dir).catch(() => null);
        if (!stat?.isDirectory()) continue;
        const files = (await fsp.readdir(dir).catch(() => [] as string[])).filter(
          (entry) => !entry.startsWith('.'),
        );
        let cover: string | null = null;
        for (const file of files.sort((a, b) => a.localeCompare(b, 'ru')).slice(0, 12)) {
          const hasThumb = await fsp
            .access(
              this.thumbPath({ root: 'photos', space, path: `${ALBUMS_FOLDER}/${name}` }, username, file),
            )
            .then(() => true)
            .catch(() => false);
          if (hasThumb) {
            cover = file;
            break;
          }
        }
        albums.push({ name, count: files.length, cover });
      }
      return albums.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    },

    /** Pieces for the modules that work next to the storage (resumable uploads): the same checks, no second copy of them. */
    internals: { resolve, ensureSpace, spaceDir, spaceDirs, writeDir, freeName, splitPath },

    /** Folder of the previews that belong to the folder `loc` of the photo library. */
    thumbFolder(loc: Location, username: string): string {
      const owner = loc.space === 'shared' ? 'shared' : path.join('users', username);
      return path.join(options.photosRoot, '.thumbs', owner, ...splitPath(loc.path));
    },

    /**
     * An account was removed: its personal folders are moved (never deleted) to
     * <root>\.trash\removed-users\<login>-<stamp>, so a person who gets the same login later does not
     * inherit someone else's files, and an administrator can still give them back from the server.
     */
    async archiveUser(username: string): Promise<string[]> {
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      const moved: string[] = [];
      for (const root of ['files', 'photos'] as const) {
        const home = path.join(rootDir(root), 'users', username);
        const exists = await fsp.lstat(home).then(
          () => true,
          () => false,
        );
        if (!exists) continue;
        const bin = path.join(rootDir(root), '.trash', 'removed-users');
        await fsp.mkdir(bin, { recursive: true });
        const name = await uniqueName(bin, `${username}-${stamp}`);
        await fsp.rename(home, path.join(bin, name));
        moved.push(path.join(bin, name));
        if (root === 'photos') {
          await fsp.rm(path.join(options.photosRoot, '.thumbs', 'users', username), {
            recursive: true,
            force: true,
          });
        }
      }
      return moved;
    },

    /**
     * Streams an upload into the folder `loc` as `rawName`: written to a hidden temp file, size and
     * content checked on the way, renamed into place only when complete. With `strip` a JPEG loses the
     * place of shooting and the camera's notes on the way (the picture is copied byte for byte).
     * `sha256` of the bytes as they arrived is returned, for the duplicate check.
     */
    async upload(
      loc: Location,
      username: string,
      rawName: string,
      declaredBytes: number,
      body: NodeJS.ReadableStream,
      uploadOptions: { strip?: boolean; expectedSha256?: string } = {},
    ): Promise<{
      name: string;
      sizeBytes: number;
      media: MediaKind | null;
      sha256: string;
      stripped: boolean;
    }> {
      const name = sanitizeName(rawName);
      if (!name || name.startsWith('.')) throw new StorageError(400, 'bad_name', 'Недопустимое имя файла.');
      if (isBlockedName(name)) throw new StorageError(422, 'blocked_type', BLOCKED_TYPE_MESSAGE);
      if (!Number.isFinite(declaredBytes) || declaredBytes < 0) {
        throw new StorageError(411, 'length_required', 'Неизвестен размер файла.');
      }
      if (declaredBytes > options.maxUploadBytes) {
        throw new StorageError(
          413,
          'too_large',
          `Файл слишком большой: не больше ${Math.round(options.maxUploadBytes / 1024 ** 3)} ГБ.`,
        );
      }
      const { dir } = await writeDir(loc, username, declaredBytes);
      await ensureSpace(dir, declaredBytes);
      if (loc.space === 'personal') await options.quota?.check(username, declaredBytes);
      reservedBytes += declaredBytes;
      const temp = path.join(dir, `.upload-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`);
      let received = 0;
      let head = Buffer.alloc(0);
      let checked = false;
      let media: MediaKind | null = null;
      const hash = createHash('sha256');
      const guard = new Transform({
        transform(chunk: Buffer, _enc, callback) {
          received += chunk.length;
          if (received > declaredBytes || received > options.maxUploadBytes) {
            callback(new StorageError(413, 'too_large', 'Файл больше заявленного размера.'));
            return;
          }
          if (!checked) {
            head = Buffer.concat([head, chunk]).subarray(0, 32);
            if (head.length >= 16 || received >= declaredBytes) {
              checked = true;
              try {
                media = checkHead(loc.root, head);
              } catch (error) {
                callback(error as Error);
                return;
              }
            }
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      // What is written may be smaller than what arrived (a stripped JPEG): the size reported is the written one.
      let written = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, callback) {
          written += chunk.length;
          callback(null, chunk);
        },
      });
      const stripper = uploadOptions.strip === true ? createJpegStripper() : null;
      try {
        await writeFromRequest(body, guard, createWriteStream(temp, { flags: 'wx' }), [
          ...(stripper ? [stripper] : []),
          counter,
        ]);
        if (received !== declaredBytes) {
          throw new StorageError(400, 'incomplete', 'Файл передан не полностью. Попробуйте ещё раз.');
        }
        if (loc.root === 'photos' && received === 0) {
          throw new StorageError(415, 'not_media', 'В «Фото» можно добавлять только фотографии и видео.');
        }
        const sha256 = hash.digest('hex');
        if (uploadOptions.expectedSha256 && uploadOptions.expectedSha256 !== sha256) {
          throw new StorageError(422, 'hash_mismatch', 'Файл дошёл с искажением. Передайте его ещё раз.');
        }
        const finalName = await placeFile(temp, dir, await freeName(loc, username, name));
        if (loc.space === 'personal') options.quota?.added(username, written);
        if (loc.root === 'photos') {
          const rel = loc.path === '' ? finalName : `${loc.path}/${finalName}`;
          await options.hashes?.record(loc.space, username, sha256, rel).catch(() => undefined);
        }
        return { name: finalName, sizeBytes: written, media, sha256, stripped: stripper?.changed ?? false };
      } catch (error) {
        await fsp.rm(temp, { force: true }).catch(() => undefined);
        if (error instanceof StorageError) throw error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOSPC') throw new StorageError(507, 'no_space', 'На диске сервера закончилось место.');
        if (code === 'ECONNRESET' || code === 'ERR_STREAM_PREMATURE_CLOSE') {
          throw new StorageError(400, 'incomplete', 'Передача файла прервалась. Попробуйте ещё раз.');
        }
        throw error;
      } finally {
        reservedBytes -= declaredBytes;
      }
    },

    /** Saves a browser-made JPEG thumbnail next to a photo that exists. */
    async saveThumb(
      loc: Location,
      username: string,
      fileName: string,
      body: NodeJS.ReadableStream,
      bytes: number,
    ) {
      if (loc.root !== 'photos') throw new StorageError(400, 'bad_request', 'Миниатюры только для фото.');
      // The size must be declared (a chunked body without a length would sidestep the cap).
      if (!Number.isFinite(bytes) || bytes <= 0) {
        throw new StorageError(411, 'length_required', 'Неизвестен размер миниатюры.');
      }
      if (bytes > 512 * 1024) throw new StorageError(413, 'too_large', 'Миниатюра слишком большая.');
      const photoPath = loc.path === '' ? fileName : `${loc.path}/${fileName}`;
      await resolve({ ...loc, path: photoPath }, username);
      const target = this.thumbPath(loc, username, fileName);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await ensureSpace(options.photosRoot, bytes);
      let head = Buffer.alloc(0);
      let received = 0;
      const guard = new Transform({
        transform(chunk: Buffer, _enc, callback) {
          received += chunk.length;
          if (received > bytes)
            return callback(new StorageError(413, 'too_large', 'Миниатюра слишком большая.'));
          if (head.length < 3) head = Buffer.concat([head, chunk]).subarray(0, 3);
          if (head.length >= 3 && sniffMedia(head)?.mime !== 'image/jpeg') {
            return callback(new StorageError(415, 'not_media', 'Миниатюра должна быть JPEG.'));
          }
          callback(null, chunk);
        },
      });
      // A unique temp name: two devices backfilling the same preview must not write into one file.
      const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        await writeFromRequest(body, guard, createWriteStream(temp, { flags: 'wx' }));
        if (received !== bytes) throw new StorageError(400, 'incomplete', 'Миниатюра передана не полностью.');
        await fsp.rename(temp, target); // the same picture from either device: replacing is fine
      } catch (error) {
        await fsp.rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
    },

    stream: createReadStream,
  };
}

export type Storage = ReturnType<typeof createStorage>;
