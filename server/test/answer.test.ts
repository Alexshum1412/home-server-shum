import { describe, expect, it } from 'vitest';
import { cleanAnswer, markdownToTelegramHtml } from '../src/olivia/answer.ts';

describe('what a model wrote, made fit to show', () => {
  it('drops a paragraph of Russian reasoning before the greeting (as seen in the digest)', () => {
    const raw =
      'Хм, пользователь просит тёплое утреннее приветствие для Алекса с учётом текущих фактов. Нужно сделать 1-2 коротких предложения.\n\n' +
      'Вижу, что сегодня пасмурно. Лучше всего объединить это в\n\n' +
      'Доброе утро, Алекс! Возьми зонт — день будет пасмурным.';
    expect(cleanAnswer(raw, { russian: true })).toBe(
      'Доброе утро, Алекс! Возьми зонт — день будет пасмурным.',
    );
  });

  it('refuses an answer that is only reasoning', () => {
    const raw =
      'хм, пользователь просит тёплое утреннее приветствие для Виталика. нужно сделать 1-2 коротких предложения.\n\n' +
      'важно передать бодрое настроение, можно добавить про зонт как про practical advice, но без';
    expect(cleanAnswer(raw, { russian: true, maybeCut: true })).toBe('');
  });

  it('refuses an English «Thinking Process» list', () => {
    const raw =
      'Thinking Process:\n1. Analyze the Request:\n* Date: 2026-11-03\n* Topic: "Philosophy"\n* Constraints: Only what is known';
    expect(cleanAnswer(raw, { russian: true })).toBe('');
  });

  it('cuts an unfinished last sentence', () => {
    expect(cleanAnswer('Лев Толстой. Это простое и глубокое наб', { russian: true, maybeCut: true })).toBe(
      'Лев Толстой.',
    );
    expect(cleanAnswer('Самая яр', { russian: true, maybeCut: true })).toBe('');
  });

  it('keeps an ordinary answer as it is', () => {
    expect(cleanAnswer('<think>думаю</think>Осень — время уюта.', { russian: true })).toBe(
      'Осень — время уюта.',
    );
  });

  it('turns the Markdown of a model into Telegram HTML', () => {
    expect(markdownToTelegramHtml('### 1. **«Фильм» (2007)**\n* **Жанр:** драма')).toBe(
      '<b>1. <b>«Фильм» (2007)</b></b>\n• <b>Жанр:</b> драма',
    );
  });
});
