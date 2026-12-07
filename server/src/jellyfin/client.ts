/**
 * Read-only view of Jellyfin for the portal's cinema page: libraries, posters, search, details and
 * the file itself. Jellyfin stays the media server; nothing here changes its data.
 *
 * The API key never leaves the server: the browser asks the portal (signed in), the portal asks
 * Jellyfin on 127.0.0.1 and passes on only what the page needs. Item ids are checked before they
 * are put into an address, and only the few paths below are ever requested.
 */
import type {
  CatalogDetailResponse,
  CatalogItem,
  CatalogKind,
  CatalogLibrary,
  CatalogPlayback,
} from '../../../shared/api.ts';

export class JellyfinError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const ITEM_ID_RE = /^[0-9a-f]{32}$/i;

/** What Jellyfin sends for one item (only the fields used here). */
interface BaseItem {
  Id?: string;
  Name?: string;
  Type?: string;
  ProductionYear?: number;
  Genres?: string[];
  RunTimeTicks?: number;
  CommunityRating?: number;
  ImageTags?: Record<string, string>;
  SeriesName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  Overview?: string;
  CollectionType?: string;
  /** When the item was added to the library. */
  DateCreated?: string;
  SeriesId?: string;
  AlbumId?: string;
  ParentId?: string;
  MediaSources?: Array<{
    Container?: string;
    RunTimeTicks?: number;
    MediaStreams?: Array<{ Type?: string; Codec?: string; Width?: number; Height?: number }>;
  }>;
}

interface ItemsPage {
  Items?: BaseItem[];
  TotalRecordCount?: number;
}

const KIND: Record<string, CatalogKind> = {
  Movie: 'movie',
  Series: 'series',
  Season: 'season',
  Episode: 'episode',
  Audio: 'track',
  MusicAlbum: 'album',
  // In a «books» library a folder is one book; its files are the chapters.
  Folder: 'book',
  AudioBook: 'audiobook',
  Video: 'video',
};

const LIBRARY_KIND: Record<string, CatalogLibrary['kind']> = {
  movies: 'movies',
  tvshows: 'tvshows',
  music: 'music',
  books: 'books',
  homevideos: 'homevideos',
};

const FIELDS = 'Genres,ProductionYear,RunTimeTicks,CommunityRating,ImageTags';
/** The family lists also need to know when an item came into the library and what it belongs to. */
const ENTRY_FIELDS = `${FIELDS},DateCreated`;
const TICKS_PER_SECOND = 10_000_000;
/** What the catalogue shows as a card. A book is a folder (see list()), a chapter is shown inside its book. */
const LISTED_TYPES = 'Movie,Series,MusicAlbum,Video';

/** The whole library is read at most this often; a download that has just finished shortens it (see below). */
const SCAN_TTL_MS = 60_000;
/** After the portal asked Jellyfin to look for new files, the scan takes a while: ask again soon. */
const SCAN_TTL_AFTER_REFRESH_MS = 5000;
const SCAN_FAST_WINDOW_MS = 10 * 60_000;
const SCAN_PAGE = 500;
/** More than this is not a family library; the rest is left out rather than slowing every page. */
const SCAN_MAX_ITEMS = 5000;
const IDS_PER_REQUEST = 40;

export interface JellyfinSettings {
  /** Always an address on this PC (checked by the caller). */
  baseUrl: string;
  /** Reads the saved API key; null when Jellyfin has not been set up. */
  apiKey: () => string | null;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Milliseconds now; only the cache of the library scan looks at it (tests move it). */
  now?: () => number;
}

export interface Resume {
  positionSec: number;
  durationSec: number;
}

/** A card plus what the family lists need: when it came into the library and what it belongs to. */
export interface CatalogEntry extends CatalogItem {
  /** ISO time Jellyfin first saw the item, or null. */
  addedAt: string | null;
  /** The series of a season or an episode, the book or album of a chapter or a track; else null. */
  parentId: string | null;
}

export interface JellyfinClient {
  /** null when the cinema works; otherwise why not, in plain words. */
  availability(): Promise<string | null>;
  libraries(): Promise<CatalogLibrary[]>;
  genres(): Promise<string[]>;
  list(
    options: {
      parentId?: string;
      search?: string;
      genre?: string;
      sort: 'name' | 'added' | 'year';
      start: number;
      limit: number;
    },
    resume: (id: string) => Resume | undefined,
  ): Promise<{ items: CatalogItem[]; total: number }>;
  byIds(ids: readonly string[], resume: (id: string) => Resume | undefined): Promise<CatalogItem[]>;
  detail(
    id: string,
    resume: (id: string) => Resume | undefined,
  ): Promise<Omit<CatalogDetailResponse, 'jellyfinUrl'>>;
  /**
   * Every listed title of the library (movies, series, albums, videos, audiobooks) with the day it
   * was added, without anybody's saved place. Read as a whole and kept for a minute, so the family
   * lists (news, recommendations) do not cost Jellyfin a scan per page.
   */
  scan(): Promise<CatalogEntry[]>;
  /** The same fields for particular items (episodes, chapters, …); never cached. */
  entriesByIds(ids: readonly string[]): Promise<CatalogEntry[]>;
  /** Forgets the kept scan, so the next one reads Jellyfin again. */
  invalidate(): void;
  /** Asks Jellyfin to look for new files now (after a download into the media library). */
  refreshLibrary(): Promise<void>;
  /**
   * Adds to every library the same folders on the other disks (one library on every disk). Returns the folders added.
   * `others` gives, for a folder of a library, the same folder on the other disks.
   */
  addPoolPaths(
    others: (folder: string) => string[],
    made: (folder: string) => Promise<void>,
  ): Promise<string[]>;
  /** The picture of an item (a poster), as a ready response to pass on. */
  image(id: string, width: number): Promise<Response>;
  /** The media file as it is on disk, for a browser that can play it; honours a Range header. */
  stream(
    id: string,
    media: 'video' | 'audio',
    range: string | undefined,
    signal: AbortSignal,
  ): Promise<Response>;
}

const SAFE_CONTAINERS = new Set([
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mp3',
  'm4a',
  'm4b',
  'ogg',
  'oga',
  'opus',
  'flac',
  'wav',
  'aac',
]);
const SAFE_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const SAFE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le']);

/** How the file can be played by a browser, from what Jellyfin knows about it. Pure; tested on its own. */
export function judgePlayback(info: {
  container: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  media: 'video' | 'audio' | null;
}): { playback: CatalogPlayback; note: string | null } {
  if (info.media === null) return { playback: 'jellyfin', note: null };
  const containers = (info.container ?? '').toLowerCase().split(',');
  const matroska = containers.some((name) => ['matroska', 'mkv'].includes(name.trim()));
  const video = info.videoCodec?.toLowerCase() ?? null;
  const audio = info.audioCodec?.toLowerCase() ?? null;
  // Jellyfin names both MKV and WebM «matroska,webm»: it is a WebM only with WebM's own codecs.
  const webm =
    matroska &&
    video !== null &&
    ['vp8', 'vp9', 'av1'].includes(video) &&
    (audio === null || ['opus', 'vorbis'].includes(audio));
  const containerOk = containers.some(
    (name) => SAFE_CONTAINERS.has(name.trim()) && !(name.trim() === 'webm' && matroska && !webm),
  );
  const videoOk = info.media === 'audio' || video === null || SAFE_VIDEO.has(video);
  const audioOk = audio === null || SAFE_AUDIO.has(audio);
  if (containerOk && videoOk && audioOk) return { playback: 'direct', note: null };
  if (matroska && videoOk && audioOk && video !== null) {
    return {
      playback: 'maybe',
      note: 'Файл в формате MKV: Chrome и Edge обычно его играют, Safari и Firefox — нет. Если не заиграет, откройте в Jellyfin.',
    };
  }
  const why: string[] = [];
  if (!containerOk) why.push(`контейнер ${info.container ?? 'неизвестен'}`);
  if (!videoOk) why.push(`видео ${video}`);
  if (!audioOk) why.push(`звук ${audio}`);
  return {
    playback: 'jellyfin',
    note: `Браузер не умеет играть этот файл как есть (${why.join(', ')}). Jellyfin перекодирует его на лету — откройте в Jellyfin.`,
  };
}

export function createJellyfinClient(settings: JellyfinSettings): JellyfinClient {
  const doFetch = settings.fetch ?? fetch;
  const timeout = settings.timeoutMs ?? 8000;

  async function call(
    path: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      signal?: AbortSignal;
      timeoutMs?: number | null;
      body?: string;
    } = {},
  ): Promise<Response> {
    const key = settings.apiKey();
    if (!key) {
      throw new JellyfinError(
        503,
        'not_configured',
        'Кинотека не подключена: у сервера нет ключа Jellyfin. Администратору нужно выполнить scripts\\jellyfin-setup.cmd.',
      );
    }
    const signals: AbortSignal[] = [];
    if (init.signal) signals.push(init.signal);
    if (init.timeoutMs !== null) signals.push(AbortSignal.timeout(init.timeoutMs ?? timeout));
    let response: Response;
    try {
      response = await doFetch(`${settings.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: { Authorization: `MediaBrowser Token="${key}"`, ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
        signal: signals.length > 0 ? AbortSignal.any(signals) : undefined,
      });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new JellyfinError(
        502,
        'unreachable',
        'Jellyfin не отвечает. Проверьте «Состояние системы»: возможно, он перезапускается.',
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new JellyfinError(
        502,
        'unauthorized',
        'Jellyfin не принял ключ сервера. Администратору нужно выполнить scripts\\jellyfin-setup.cmd заново.',
      );
    }
    if (response.status === 404)
      throw new JellyfinError(404, 'not_found', 'Такого фильма или файла в медиатеке нет.');
    if (!response.ok && response.status !== 206) {
      throw new JellyfinError(502, 'bad_answer', `Jellyfin ответил ошибкой (код ${response.status}).`);
    }
    return response;
  }

  async function json<T>(path: string): Promise<T> {
    const response = await call(path);
    try {
      return (await response.json()) as T;
    } catch {
      throw new JellyfinError(502, 'bad_answer', 'Jellyfin прислал ответ, который не удалось прочитать.');
    }
  }

  function toItem(raw: BaseItem, resume: (id: string) => Resume | undefined): CatalogItem | null {
    const id = raw.Id;
    if (!id || !ITEM_ID_RE.test(id)) return null;
    const progress = resume(id);
    const ticks = raw.RunTimeTicks ?? raw.MediaSources?.[0]?.RunTimeTicks;
    return {
      id: id.toLowerCase(),
      title: raw.Name?.trim() || 'Без названия',
      kind: KIND[raw.Type ?? ''] ?? 'other',
      year: typeof raw.ProductionYear === 'number' ? raw.ProductionYear : null,
      genres: (raw.Genres ?? []).slice(0, 6),
      runtimeMin: ticks ? Math.max(1, Math.round(ticks / TICKS_PER_SECOND / 60)) : null,
      rating: typeof raw.CommunityRating === 'number' ? Math.round(raw.CommunityRating * 10) / 10 : null,
      hasPoster: Boolean(raw.ImageTags?.Primary),
      seriesTitle: raw.SeriesName ?? null,
      season: typeof raw.ParentIndexNumber === 'number' ? raw.ParentIndexNumber : null,
      episode: typeof raw.IndexNumber === 'number' ? raw.IndexNumber : null,
      resumeSec: progress ? Math.round(progress.positionSec) : null,
      durationSec: progress
        ? Math.round(progress.durationSec)
        : ticks
          ? Math.round(ticks / TICKS_PER_SECOND)
          : null,
    };
  }

  const items = (page: ItemsPage, resume: (id: string) => Resume | undefined): CatalogItem[] =>
    (page.Items ?? []).map((raw) => toItem(raw, resume)).filter((item): item is CatalogItem => item !== null);

  const encode = (value: string) => encodeURIComponent(value);

  async function readLibraries(): Promise<CatalogLibrary[]> {
    const page = await json<ItemsPage>('/Library/MediaFolders');
    return (page.Items ?? [])
      .filter((raw) => raw.Id && ITEM_ID_RE.test(raw.Id))
      .map((raw) => ({
        id: (raw.Id as string).toLowerCase(),
        name: raw.Name ?? 'Библиотека',
        kind: LIBRARY_KIND[raw.CollectionType ?? ''] ?? 'other',
      }));
  }

  // --- the kept scan of the whole library (news, recommendations) ----------------------------

  const now = settings.now ?? Date.now;
  let kept: { at: number; entries: CatalogEntry[] } | null = null;
  let running: Promise<CatalogEntry[]> | null = null;
  /** Counts forgettings: a scan that began before one must not be kept when it ends. */
  let generation = 0;
  let fastUntil = 0;

  const validId = (id: string | undefined): string | null =>
    id && ITEM_ID_RE.test(id) ? id.toLowerCase() : null;

  function toEntry(raw: BaseItem): CatalogEntry | null {
    const item = toItem(raw, () => undefined);
    if (!item) return null;
    const added = raw.DateCreated ? Date.parse(raw.DateCreated) : Number.NaN;
    let parentId: string | null = null;
    if (item.kind === 'episode' || item.kind === 'season') parentId = validId(raw.SeriesId);
    else if (item.kind === 'audiobook' || item.kind === 'track')
      parentId = validId(raw.AlbumId) ?? validId(raw.ParentId);
    return {
      ...item,
      addedAt: Number.isNaN(added) ? null : new Date(added).toISOString(),
      parentId,
    };
  }

  /** All pages of one /Items query (sorted by name, so the pages do not shift). */
  async function readEntries(query: string): Promise<CatalogEntry[]> {
    const found: CatalogEntry[] = [];
    for (let start = 0; start < SCAN_MAX_ITEMS; start += SCAN_PAGE) {
      const page = await json<ItemsPage>(
        `/Items?${query}&Fields=${ENTRY_FIELDS}&SortBy=SortName&SortOrder=Ascending&StartIndex=${start}&Limit=${SCAN_PAGE}`,
      );
      const raws = page.Items ?? [];
      for (const raw of raws) {
        const entry = toEntry(raw);
        if (entry) found.push(entry);
      }
      if (raws.length < SCAN_PAGE || start + SCAN_PAGE >= (page.TotalRecordCount ?? 0)) break;
    }
    return found;
  }

  async function scanLibrary(): Promise<CatalogEntry[]> {
    const [libraries, listed] = await Promise.all([
      readLibraries(),
      readEntries(`Recursive=true&IncludeItemTypes=${LISTED_TYPES}`),
    ]);
    // A book is a folder directly inside its library (see list()).
    const books = await Promise.all(
      libraries
        .filter((library) => library.kind === 'books')
        .map((library) => readEntries(`Recursive=false&IncludeItemTypes=Folder&ParentId=${library.id}`)),
    );
    const byId = new Map<string, CatalogEntry>();
    for (const entry of [...listed, ...books.flat()]) byId.set(entry.id, entry);
    return [...byId.values()];
  }

  function forgetScan(): void {
    kept = null;
    running = null;
    generation += 1;
  }

  return {
    async availability() {
      try {
        await call('/System/Info');
        return null;
      } catch (error) {
        return error instanceof JellyfinError ? error.message : 'Jellyfin недоступен.';
      }
    },

    libraries: readLibraries,

    async scan() {
      const ttl = now() < fastUntil ? SCAN_TTL_AFTER_REFRESH_MS : SCAN_TTL_MS;
      if (kept && now() - kept.at < ttl) return kept.entries;
      if (running) return running;
      const began = generation;
      const run: Promise<CatalogEntry[]> = scanLibrary()
        .then((entries) => {
          if (began === generation) kept = { at: now(), entries };
          return entries;
        })
        .finally(() => {
          if (running === run) running = null;
        });
      running = run;
      return run;
    },

    async entriesByIds(ids) {
      const clean = [...new Set(ids.filter((id) => ITEM_ID_RE.test(id)).map((id) => id.toLowerCase()))];
      const found: CatalogEntry[] = [];
      for (let i = 0; i < clean.length; i += IDS_PER_REQUEST) {
        const page = await json<ItemsPage>(
          `/Items?Ids=${clean.slice(i, i + IDS_PER_REQUEST).join(',')}&Fields=${ENTRY_FIELDS}`,
        );
        for (const raw of page.Items ?? []) {
          const entry = toEntry(raw);
          if (entry) found.push(entry);
        }
      }
      return found;
    },

    invalidate: forgetScan,

    async genres() {
      const page = await json<ItemsPage>(
        `/Genres?Recursive=true&IncludeItemTypes=Movie,Series&SortBy=SortName`,
      );
      return (page.Items ?? []).map((raw) => raw.Name ?? '').filter((name) => name !== '');
    },

    async list(options, resume) {
      const libraries = await this.libraries();
      const parent = libraries.find((library) => library.id === options.parentId?.toLowerCase());
      const types = parent?.kind === 'books' ? 'Folder' : LISTED_TYPES;
      const sort = {
        name: 'SortName&SortOrder=Ascending',
        added: 'DateCreated&SortOrder=Descending',
        year: 'ProductionYear,SortName&SortOrder=Descending',
      }[options.sort];
      const query = [
        // A book is a direct child of its library: no need (and no wish) to go deeper.
        parent?.kind === 'books' ? 'Recursive=false' : 'Recursive=true',
        `IncludeItemTypes=${types}`,
        `Fields=${FIELDS}`,
        `SortBy=${sort}`,
        `StartIndex=${options.start}`,
        `Limit=${options.limit}`,
        options.parentId ? `ParentId=${options.parentId}` : '',
        options.search ? `searchTerm=${encode(options.search)}` : '',
        options.genre ? `Genres=${encode(options.genre)}` : '',
      ]
        .filter((part) => part !== '')
        .join('&');
      const page = await json<ItemsPage>(`/Items?${query}`);
      return { items: items(page, resume), total: page.TotalRecordCount ?? 0 };
    },

    async byIds(ids, resume) {
      const clean = ids.filter((id) => ITEM_ID_RE.test(id));
      if (clean.length === 0) return [];
      const page = await json<ItemsPage>(`/Items?Ids=${clean.join(',')}&Fields=${FIELDS}`);
      const found = new Map(items(page, resume).map((item) => [item.id, item]));
      return clean
        .map((id) => found.get(id.toLowerCase()))
        .filter((item): item is CatalogItem => item !== undefined);
    },

    async detail(id, resume) {
      if (!ITEM_ID_RE.test(id))
        throw new JellyfinError(404, 'not_found', 'Такого фильма или файла в медиатеке нет.');
      const page = await json<ItemsPage>(`/Items?Ids=${id}&Fields=${FIELDS},Overview,MediaSources`);
      const raw = page.Items?.[0];
      const item = raw ? toItem(raw, resume) : null;
      if (!raw || !item)
        throw new JellyfinError(404, 'not_found', 'Такого фильма или файла в медиатеке нет.');
      const source = raw.MediaSources?.[0];
      const video = source?.MediaStreams?.find((stream) => stream.Type === 'Video');
      const audio = source?.MediaStreams?.find((stream) => stream.Type === 'Audio');
      const playable =
        ['movie', 'episode', 'video', 'track', 'audiobook'].includes(item.kind) && source !== undefined;
      const media: 'video' | 'audio' | null = !playable
        ? null
        : video && item.kind !== 'track' && item.kind !== 'audiobook'
          ? 'video'
          : 'audio';
      const verdict = judgePlayback({
        container: source?.Container ?? null,
        videoCodec: video?.Codec ?? null,
        audioCodec: audio?.Codec ?? null,
        media,
      });
      let children: CatalogItem[] = [];
      if (item.kind === 'series') {
        children = items(
          await json<ItemsPage>(
            `/Items?ParentId=${id}&IncludeItemTypes=Season&SortBy=IndexNumber&Fields=${FIELDS}`,
          ),
          resume,
        );
      } else if (item.kind === 'season') {
        children = items(
          await json<ItemsPage>(
            `/Items?ParentId=${id}&IncludeItemTypes=Episode&SortBy=IndexNumber&Fields=${FIELDS}`,
          ),
          resume,
        );
      } else if (item.kind === 'album' || item.kind === 'book') {
        children = items(
          await json<ItemsPage>(
            `/Items?ParentId=${id}&IncludeItemTypes=Audio,AudioBook&SortBy=ParentIndexNumber,IndexNumber,SortName&Fields=${FIELDS}`,
          ),
          resume,
        );
      }
      return {
        item,
        overview: raw.Overview?.trim() || null,
        container: source?.Container ?? null,
        videoCodec: video?.Codec ?? null,
        audioCodec: audio?.Codec ?? null,
        width: video?.Width ?? null,
        height: video?.Height ?? null,
        playback: verdict.playback,
        playbackNote: verdict.note,
        media,
        children,
      };
    },

    async addPoolPaths(others, made) {
      const folders = await json<Array<{ Name?: string; Locations?: string[] }>>('/Library/VirtualFolders');
      const added: string[] = [];
      for (const folder of folders) {
        if (!folder.Name) continue;
        const have = new Set((folder.Locations ?? []).map((l) => l.toLowerCase()));
        for (const location of folder.Locations ?? []) {
          for (const extra of others(location)) {
            if (have.has(extra.toLowerCase())) continue;
            await made(extra);
            await call('/Library/VirtualFolders/Paths?refreshLibrary=false', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ Name: folder.Name, PathInfo: { Path: extra } }),
            });
            have.add(extra.toLowerCase());
            added.push(extra);
          }
        }
      }
      return added;
    },

    async refreshLibrary() {
      await call('/Library/Refresh', { method: 'POST' });
      // Jellyfin scans on its own time: what the portal kept is out of date from now on, and for the
      // next minutes it asks again soon, so that a finished download shows up without a restart.
      forgetScan();
      fastUntil = now() + SCAN_FAST_WINDOW_MS;
    },

    async image(id, width) {
      if (!ITEM_ID_RE.test(id)) throw new JellyfinError(404, 'not_found', 'Нет картинки.');
      return call(
        `/Items/${id}/Images/Primary?maxWidth=${Math.min(Math.max(Math.trunc(width), 64), 800)}&quality=80`,
      );
    },

    async stream(id, media, range, signal) {
      if (!ITEM_ID_RE.test(id)) throw new JellyfinError(404, 'not_found', 'Такого файла в медиатеке нет.');
      const path =
        media === 'video'
          ? `/Videos/${id}/stream?static=true&mediaSourceId=${id}`
          : `/Audio/${id}/stream?static=true`;
      // A file is streamed for as long as it is watched: no overall time limit, only the client's own abort.
      return call(path, { headers: range ? { Range: range } : {}, signal, timeoutMs: null });
    },
  };
}
