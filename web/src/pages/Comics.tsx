import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, Columns2, FileText, Rows3, X } from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ErrorState } from '../components/ErrorState.tsx';
import { PageHeader } from '../components/PageHeader.tsx';
import { Loading } from '../components/Skeleton.tsx';
import { useResource } from '../hooks/useResource.ts';
import { formatBytes } from '../lib/format.ts';

interface Book {
  id: string;
  title: string;
  kind: 'cbz' | 'pdf';
  folder: string;
  sizeBytes: number;
}

/** A series is a folder (the title); its files are the chapters or volumes, in natural order. */
interface Series {
  name: string;
  chapters: Book[];
}

type Mode = 'scroll' | 'pages';

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // the place is simply not remembered
    }
  },
};
const pageKey = (id: string) => `comics:page:${id}`;
const lastKey = (series: string) => `comics:last:${series}`;
const savedPage = (id: string) => Math.max(0, Number(store.get(pageKey(id))) || 0);

function groupSeries(books: Book[]): Series[] {
  const map = new Map<string, Book[]>();
  for (const book of books) {
    const name = book.folder.split(/[\\/]/)[0] || book.title;
    map.set(name, [...(map.get(name) ?? []), book]);
  }
  return [...map.entries()]
    .map(([name, chapters]) => ({
      name,
      chapters: chapters.sort((a, b) =>
        `${a.folder}/${a.title}`.localeCompare(`${b.folder}/${b.title}`, 'ru', { numeric: true }),
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
}

/** The reader: a long ribbon of pages (as manhwa are read) or one page at a time; the place is kept on this device. */
function Reader(props: { series: Series; book: Book; onOpen: (book: Book) => void; onClose: () => void }) {
  const { book, series } = props;
  const [count, setCount] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(() => savedPage(book.id));
  const [mode, setMode] = useState<Mode>(() => (store.get('comics:mode') === 'pages' ? 'pages' : 'scroll'));
  const stage = useRef<HTMLDivElement>(null);
  const index = series.chapters.findIndex((item) => item.id === book.id);
  const next = series.chapters[index + 1] ?? null;
  const previous = series.chapters[index - 1] ?? null;

  useEffect(() => {
    setCount(null);
    setFailed(false);
    setPage(savedPage(book.id));
    store.set(lastKey(series.name), book.id);
    void fetch(`/api/comics/${book.id}/pages`, { credentials: 'same-origin' })
      .then(async (response) => {
        if (!response.ok) throw new Error('bad');
        setCount(((await response.json()) as { pages: number }).pages);
      })
      .catch(() => setFailed(true));
  }, [book.id, series.name]);

  const last = Math.max(0, (count ?? 1) - 1);
  const go = (to: number) => {
    const clamped = Math.min(Math.max(0, to), last);
    setPage(clamped);
    store.set(pageKey(book.id), String(clamped));
    if (mode === 'pages') stage.current?.scrollTo({ top: 0 });
  };

  // The ribbon: the place is the page nearest the top of the screen.
  useEffect(() => {
    if (mode !== 'scroll' || count === null) return;
    const root = stage.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(`[data-page="${savedPage(book.id)}"]`);
    if (target) root.scrollTop = target.offsetTop;
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const n = Number((entry.target as HTMLElement).dataset.page);
          setPage(n);
          store.set(pageKey(book.id), String(n));
        }
      },
      { root, rootMargin: '0px 0px -70% 0px' },
    );
    for (const img of root.querySelectorAll('[data-page]')) watcher.observe(img);
    return () => watcher.disconnect();
  }, [mode, count, book.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') props.onClose();
      else if (mode === 'pages' && (event.key === 'ArrowRight' || event.key === ' ')) {
        event.preventDefault();
        go(page + 1);
      } else if (mode === 'pages' && event.key === 'ArrowLeft') go(page - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const switchMode = () => {
    const nextMode: Mode = mode === 'scroll' ? 'pages' : 'scroll';
    store.set('comics:mode', nextMode);
    setMode(nextMode);
  };
  const src = (n: number) => `/api/comics/${book.id}/page/${n}`;

  return (
    <div class="reader" role="dialog" aria-modal="true" aria-label={`Чтение: ${book.title}`}>
      <header class="reader__bar">
        <button type="button" class="reader__icon" onClick={props.onClose} aria-label="Закрыть">
          <X size={22} aria-hidden="true" />
        </button>
        <div class="reader__titles">
          <strong class="reader__title">{series.name}</strong>
          <label class="visually-hidden" htmlFor="reader-chapter">
            Глава
          </label>
          <select
            id="reader-chapter"
            class="reader__chapter"
            value={book.id}
            onChange={(event) => {
              const chosen = series.chapters.find((item) => item.id === event.currentTarget.value);
              if (chosen) props.onOpen(chosen);
            }}
          >
            {series.chapters.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </div>
        <span class="reader__count" aria-live="polite">
          {count === null ? '' : `${page + 1} / ${count}`}
        </span>
        <button
          type="button"
          class="reader__icon"
          onClick={switchMode}
          aria-label={mode === 'scroll' ? 'Листать по одной странице' : 'Читать лентой'}
          title={mode === 'scroll' ? 'По одной странице' : 'Лентой'}
        >
          {mode === 'scroll' ? (
            <Columns2 size={20} aria-hidden="true" />
          ) : (
            <Rows3 size={20} aria-hidden="true" />
          )}
        </button>
      </header>
      <div ref={stage} class={mode === 'scroll' ? 'reader__stage reader__stage--ribbon' : 'reader__stage'}>
        {failed ? (
          <p class="reader__message">Этот файл не открывается: он повреждён или это не архив комикса.</p>
        ) : count === null ? (
          <p class="reader__message">Открываю…</p>
        ) : count === 0 ? (
          <p class="reader__message">В этом файле нет картинок.</p>
        ) : mode === 'scroll' ? (
          <div class="reader__ribbon">
            {Array.from({ length: count }, (_, n) => (
              <img
                key={n}
                data-page={n}
                class="reader__strip"
                src={src(n)}
                alt={`Страница ${n + 1} из ${count}`}
                loading={Math.abs(n - savedPage(book.id)) < 3 ? 'eager' : 'lazy'}
                draggable={false}
              />
            ))}
            <div class="reader__end">
              <p>Конец: {book.title}</p>
              {next ? (
                <button type="button" class="button button--primary" onClick={() => props.onOpen(next)}>
                  Следующая: {next.title}
                </button>
              ) : (
                <p class="meta">Это последняя глава в папке.</p>
              )}
            </div>
          </div>
        ) : (
          <>
            <img
              class="reader__page"
              src={src(page)}
              alt={`Страница ${page + 1} из ${count}`}
              draggable={false}
            />
            <button
              type="button"
              class="reader__tap reader__tap--prev"
              onClick={() => (page > 0 ? go(page - 1) : previous ? props.onOpen(previous) : undefined)}
              aria-label="Предыдущая страница"
            >
              <ChevronLeft size={28} aria-hidden="true" />
            </button>
            <button
              type="button"
              class="reader__tap reader__tap--next"
              onClick={() => (page < last ? go(page + 1) : next ? props.onOpen(next) : undefined)}
              disabled={page >= last && !next}
              aria-label={page >= last && next ? `Следующая глава: ${next.title}` : 'Следующая страница'}
            >
              <ChevronRight size={28} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** One title: the cover, «Продолжить» / «Начать читать» and the list of chapters, as on manga sites. */
function SeriesView(props: { series: Series; onBack: () => void; onOpen: (book: Book) => void }) {
  const { series } = props;
  const lastId = store.get(lastKey(series.name));
  const last = series.chapters.find((item) => item.id === lastId) ?? null;
  const first = series.chapters[0];
  const [reverse, setReverse] = useState(false);
  const list = reverse ? [...series.chapters].reverse() : series.chapters;
  return (
    <div class="page">
      <button type="button" class="button button--quiet title__back" onClick={props.onBack}>
        <ArrowLeft size={18} aria-hidden="true" />
        Все тайтлы
      </button>
      <section class="title">
        <div class="title__cover">
          {first?.kind === 'cbz' ? (
            <img src={`/api/comics/${first.id}/page/0`} alt="" />
          ) : (
            <FileText size={48} aria-hidden="true" />
          )}
        </div>
        <div class="title__info">
          <h1 class="title__name">{series.name}</h1>
          <p class="meta">
            Глав и томов: {series.chapters.length} ·{' '}
            {formatBytes(series.chapters.reduce((sum, item) => sum + item.sizeBytes, 0))}
          </p>
          <div class="action-row">
            {last ? (
              <button type="button" class="button button--primary" onClick={() => props.onOpen(last)}>
                Продолжить: {last.title}
                {savedPage(last.id) > 0 ? `, стр. ${savedPage(last.id) + 1}` : ''}
              </button>
            ) : null}
            {first ? (
              <button
                type="button"
                class={last ? 'button button--secondary' : 'button button--primary'}
                onClick={() => props.onOpen(first)}
              >
                Читать с начала
              </button>
            ) : null}
          </div>
        </div>
      </section>
      <section class="page-section" aria-labelledby="chapters-title">
        <div class="section-head">
          <h2 id="chapters-title" class="section-title">
            Главы
          </h2>
          <button type="button" class="button button--quiet" onClick={() => setReverse(!reverse)}>
            {reverse ? 'Сначала первые' : 'Сначала новые'}
          </button>
        </div>
        <ul class="chapters">
          {list.map((item) => (
            <li key={item.id}>
              {item.kind === 'pdf' ? (
                <a
                  class="chapters__row"
                  href={`/api/comics/${item.id}/file`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>{item.title}</span>
                  <span class="meta">PDF · {formatBytes(item.sizeBytes)}</span>
                </a>
              ) : (
                <button type="button" class="chapters__row" onClick={() => props.onOpen(item)}>
                  <span>
                    {item.title}
                    {item.id === lastId ? <span class="chapters__mark"> · вы здесь</span> : null}
                  </span>
                  <span class="meta">
                    {savedPage(item.id) > 0 ? `стр. ${savedPage(item.id) + 1} · ` : ''}
                    {formatBytes(item.sizeBytes)}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** «Комиксы и манга»: a catalogue of titles, a page of each title with chapters, and a reader — all in the portal. */
export function ComicsPage() {
  const data = useResource<{ folder: string; books: Book[] }>('/api/comics');
  const [seriesName, setSeriesName] = useState<string | null>(null);
  const [open, setOpen] = useState<Book | null>(null);
  const [query, setQuery] = useState('');
  const d = data.data;
  const all = useMemo(() => groupSeries(d?.books ?? []), [d]);
  const series = all.find((item) => item.name === seriesName) ?? null;
  const shown = all.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));

  if (series) {
    return (
      <>
        <SeriesView series={series} onBack={() => setSeriesName(null)} onOpen={setOpen} />
        {open ? <Reader series={series} book={open} onOpen={setOpen} onClose={() => setOpen(null)} /> : null}
      </>
    );
  }
  return (
    <div class="page">
      <PageHeader
        title="Комиксы, манга и манхва"
        icon={BookOpen}
        lead="Читалка прямо в портале: лентой, как манхву, или по страницам. Место, где вы остановились, запоминается на этом устройстве."
      />
      {data.error && !d ? (
        <ErrorState failure={data.error} onRetry={data.reload} busy={data.loading} level={3} />
      ) : null}
      {!d && !data.error ? <Loading label="Загружаем…" /> : null}
      {d && all.length === 0 ? (
        <section class="page-section">
          <h2 class="section-title">Пока здесь пусто</h2>
          <p class="section-lead">
            Добавить можно тремя способами: «Загрузки» → вставьте ссылку на файл и выберите «Комиксы и манга»;
            «Файлы» → «Комиксы» → загрузите с телефона или компьютера; или положите файлы в папку «{d.folder}»
            на сервере. Каждая папка — один тайтл, файлы внутри (.cbz, .zip, .pdf) — главы или тома.
          </p>
        </section>
      ) : null}
      <p class="action-row">
        <a class="button button--secondary" href="/files?space=comics">
          Добавить файлы
        </a>
        <a class="button button--quiet" href="/downloads">
          Скачать по ссылке
        </a>
      </p>
      {all.length > 0 ? (
        <>
          <label class="visually-hidden" htmlFor="comics-search">
            Найти тайтл
          </label>
          <input
            id="comics-search"
            class="field__input"
            placeholder="Найти тайтл"
            value={query}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
          <ul class="shelf">
            {shown.map((item) => {
              const cover = item.chapters.find((chapter) => chapter.kind === 'cbz');
              return (
                <li key={item.name} class="shelf__item">
                  <button type="button" class="shelf__card" onClick={() => setSeriesName(item.name)}>
                    <span class="shelf__cover">
                      {cover ? (
                        <img src={`/api/comics/${cover.id}/page/0`} alt="" loading="lazy" />
                      ) : (
                        <FileText size={36} aria-hidden="true" />
                      )}
                    </span>
                    <span class="shelf__title">{item.name}</span>
                    <span class="shelf__meta">
                      {item.chapters.length === 1 ? '1 файл' : `${item.chapters.length} глав и томов`}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </div>
  );
}
