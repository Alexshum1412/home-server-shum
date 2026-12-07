/**
 * Where a download goes: the person's own folder or one of the family libraries. The same list for links and torrents,
 * so the page always asks the same question («что это и куда положить») before anything starts.
 */
import path from 'node:path';
import type { DownloadDestination } from '../../../shared/api.ts';

export const DOWNLOADS_FOLDER = 'Загрузки';

export const DESTINATIONS: Record<
  DownloadDestination,
  { label: string; what: string; root: 'personal' | 'media' | 'comics'; folder: string }
> = {
  personal: {
    label: 'Файлы → Личное → Загрузки',
    what: 'просто файл для себя',
    root: 'personal',
    folder: '',
  },
  movies: { label: 'Общая медиатека → Фильмы', what: 'фильм', root: 'media', folder: 'Фильмы' },
  series: { label: 'Общая медиатека → Сериалы', what: 'сериал', root: 'media', folder: 'Сериалы' },
  anime: { label: 'Общая медиатека → Аниме', what: 'аниме-сериал', root: 'media', folder: 'Аниме' },
  cartoons: {
    label: 'Общая медиатека → Мультфильмы',
    what: 'мультфильм',
    root: 'media',
    folder: 'Мультфильмы',
  },
  music: { label: 'Общая медиатека → Музыка', what: 'музыка', root: 'media', folder: 'Музыка' },
  books: {
    label: 'Общая медиатека → Аудиокниги',
    what: 'книга или аудиокнига',
    root: 'media',
    folder: 'Аудиокниги',
  },
  comics: {
    label: 'Комиксы и манга',
    what: 'комикс, манга, манхва (.cbz, .zip, .pdf)',
    root: 'comics',
    folder: '',
  },
};

export const DESTINATION_IDS = Object.keys(DESTINATIONS) as DownloadDestination[];

export const destinationOptions = (): Array<{ id: DownloadDestination; label: string; what: string }> =>
  DESTINATION_IDS.map((id) => ({ id, label: DESTINATIONS[id].label, what: DESTINATIONS[id].what }));

export interface DestinationRoots {
  filesRoot: string;
  mediaRoot: string;
  /** The comics folder (the reader in the portal); null → a «Комиксы» folder of the media library. */
  comicsRoot?: string | null;
}

export function destinationDir(
  roots: DestinationRoots,
  owner: string,
  destination: DownloadDestination,
): string {
  const target = DESTINATIONS[destination] ?? DESTINATIONS.personal;
  if (target.root === 'personal') return path.join(roots.filesRoot, 'users', owner, DOWNLOADS_FOLDER);
  if (target.root === 'comics') return roots.comicsRoot ?? path.join(roots.mediaRoot, 'Комиксы');
  return path.join(roots.mediaRoot, target.folder);
}
