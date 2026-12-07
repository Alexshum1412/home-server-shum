/**
 * «В этот день»: photos of this same month in earlier years, as the gallery of a phone shows memories.
 * Photos are kept by month (2024-12 …), so the nearest earlier year with photos of this month is shown.
 * Nothing is shown when there are none: an empty block would only take room on the first screen.
 */
import { Images } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import type { FileEntry, FileListResponse } from '../../../shared/api.ts';
import { apiGet } from '../api.ts';
import { storageQuery } from '../lib/upload.ts';

const SHOWN = 8;

interface Memory {
  month: string;
  years: number;
  photos: FileEntry[];
}

export function HomeMemories(props: { now: number }) {
  const [memory, setMemory] = useState<Memory | null>(null);
  const today = new Date(props.now);
  const year = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const top = await apiGet<FileListResponse>(
          `/api/storage/photos/list?${storageQuery({ root: 'photos', space: 'personal', path: '' })}`,
        );
        const months = top.entries
          .filter((entry) => entry.type === 'dir' && new RegExp(`^\\d{4}-${mm}$`).test(entry.name))
          .map((entry) => entry.name)
          .filter((name) => Number(name.slice(0, 4)) < year)
          .sort()
          .reverse();
        for (const month of months) {
          const list = await apiGet<FileListResponse>(
            `/api/storage/photos/list?${storageQuery({ root: 'photos', space: 'personal', path: month })}`,
          );
          const photos = list.entries
            .filter((entry) => entry.type === 'file' && entry.hasThumb)
            .slice(0, SHOWN);
          if (photos.length > 0) {
            if (alive) setMemory({ month, years: year - Number(month.slice(0, 4)), photos });
            return;
          }
        }
      } catch {
        // no photos, no access, no connection: the block simply stays away
      }
    })();
    return () => {
      alive = false;
    };
  }, [year, mm]);

  if (!memory) return null;
  const thumb = (entry: FileEntry) =>
    `/api/storage/photos/thumb?${storageQuery({ root: 'photos', space: 'personal', path: `${memory.month}/${entry.name}` })}`;
  const href = `/photos?month=${encodeURIComponent(memory.month)}`;
  return (
    <section class="home-section" aria-labelledby="memories-title">
      <h2 id="memories-title" class="section-title">
        <Images class="section-title__icon" size={20} aria-hidden="true" />В этот день{' '}
        {yearsAgo(memory.years)}
      </h2>
      <ul class="memories">
        {memory.photos.map((entry) => (
          <li key={entry.name}>
            <a class="memories__item" href={href}>
              <img src={thumb(entry)} alt={entry.name} loading="lazy" decoding="async" />
            </a>
          </li>
        ))}
      </ul>
      <a class="text-link" href={href}>
        Все фото того месяца
      </a>
    </section>
  );
}

function yearsAgo(n: number): string {
  if (n === 1) return 'год назад';
  const tail = n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'года' : 'лет';
  return `${n} ${tail} назад`;
}
