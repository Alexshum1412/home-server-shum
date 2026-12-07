/**
 * «Что нового»: after an update of the portal the home page shows a short card with what changed, in plain words.
 * «Понятно» hides it until the next update (remembered in this browser). The whole history is in «Подключение» →
 * «Что нового в портале» for those who missed it.
 */
import { Sparkles, X } from 'lucide-preact';
import { useState } from 'preact/hooks';

export interface Release {
  id: string;
  date: string;
  items: string[];
}

/** Newest first. Only what a family member notices: no internal changes. */
export const RELEASES: Release[] = [
  {
    id: '2026-12-07',
    date: '7 декабря 2026',
    items: [
      'Чат: реакции 👍 ❤️ 😂 — долгое нажатие на сообщение.',
      'Чат: закреплённое сообщение вверху беседы и поиск по переписке.',
      'Чат: голосовые сообщения — кнопка микрофона, когда поле пустое.',
      'Оливии можно задать вопрос голосом.',
      'Фото: выберите несколько или «Скачать всё» одним архивом.',
      'На главной — «В этот день»: фото этого месяца прошлых лет.',
      'В кинотеатре появился раздел «Аниме».',
    ],
  },
];

const KEY = 'fs-whatsnew-seen';

function seen(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function WhatsNewCard() {
  const latest = RELEASES[0];
  const [hidden, setHidden] = useState(() => !latest || (seen() ?? '') >= latest.id);
  if (!latest || hidden) return null;
  const close = () => {
    try {
      localStorage.setItem(KEY, latest.id);
    } catch {
      // no storage: it simply shows again next time
    }
    setHidden(true);
  };
  return (
    <section class="whatsnew" aria-labelledby="whatsnew-title">
      <div class="whatsnew__head">
        <Sparkles class="whatsnew__icon" size={20} aria-hidden="true" />
        <h2 id="whatsnew-title" class="whatsnew__title">
          Что нового
        </h2>
        <button type="button" class="whatsnew__close" onClick={close}>
          <X size={18} aria-hidden="true" />
          <span class="visually-hidden">Скрыть</span>
        </button>
      </div>
      <ul class="whatsnew__list">
        {latest.items.slice(0, 5).map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <div class="whatsnew__foot">
        <a class="text-link" href="/help#whatsnew">
          Всё о последних изменениях
        </a>
        <button type="button" class="button button--secondary" onClick={close}>
          Понятно
        </button>
      </div>
    </section>
  );
}

export function WhatsNewHistory() {
  return (
    <section class="prose-block" id="whatsnew" aria-labelledby="whatsnew-history">
      <h2 id="whatsnew-history" class="section-title">
        <Sparkles class="section-title__icon" size={20} aria-hidden="true" />
        Что нового в портале
      </h2>
      {RELEASES.map((release) => (
        <div key={release.id}>
          <h3 class="subsection-title">{release.date}</h3>
          <ul>
            {release.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
