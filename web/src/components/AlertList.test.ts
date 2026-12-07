import { h } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Alert } from '../../../shared/api.ts';
import { byTag, click, getButton, installDocument, type Mounted, mount, textOf } from '../testing/dom.ts';
import { AlertList, splitNextStep } from './AlertList.tsx';

let view: Mounted | null = null;

beforeEach(() => {
  installDocument();
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  vi.unstubAllGlobals();
});

const LONG =
  'Фотографии и документы на домашнем сервере пока хранятся в одном экземпляре — копии нет. Если диск выйдет из строя, их не удастся восстановить.';

const alert = (id: string, level: Alert['level'], text = LONG): Alert => ({
  id,
  level,
  title: `Сообщение ${id}`,
  text,
});

function items(): ReturnType<typeof byTag> {
  return byTag(view?.container as Parameters<typeof byTag>[0], 'li');
}

describe('alert list', () => {
  it('shows the full text of every alert when not compact', async () => {
    view = await mount(h(AlertList, { alerts: [alert('a', 'warning')] }));
    // the last sentence (the next step) is never folded away: it sits after the button
    for (const part of splitNextStep(LONG).lead.split(' — ')) expect(textOf(view.container)).toContain(part);
    expect(textOf(view.container)).toContain(splitNextStep(LONG).step);
    expect(byTag(view.container, 'button')).toEqual([]);
  });

  it('lets a long warning be collapsed on phones and expanded with a button', async () => {
    view = await mount(h(AlertList, { alerts: [alert('a', 'warning')], compact: true }));
    const item = items()[0];
    expect(item?.getAttribute('class')).toContain('alert--clampable');
    expect(item?.getAttribute('class')).not.toContain('alert--expanded');
    // The full text stays in the page (screen readers read it); only the visual height is limited.
    // The last sentence (the next step) is never folded away: it comes after the «Подробнее» button.
    const { lead, step } = splitNextStep(LONG);
    expect(step).not.toBe('');
    expect(textOf(view.container)).toContain(lead);
    expect(textOf(view.container)).toContain(step);

    const more = getButton(view.container, 'Подробнее');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await click(more);
    expect(items()[0]?.getAttribute('class')).toContain('alert--expanded');
    expect(getButton(view.container, 'Свернуть').getAttribute('aria-expanded')).toBe('true');
  });

  it('never collapses critical alerts or short texts', async () => {
    view = await mount(
      h(AlertList, {
        alerts: [alert('c', 'critical'), alert('s', 'warning', 'Коротко и ясно.')],
        compact: true,
      }),
    );
    for (const item of items()) expect(item.getAttribute('class')).not.toContain('alert--clampable');
    expect(byTag(view.container, 'button')).toEqual([]);
  });

  it('folds two or more warnings on the home page into one line that opens the list', async () => {
    view = await mount(
      h(AlertList, {
        alerts: [alert('a', 'warning', 'Первое.'), alert('b', 'info', 'Второе.')],
        compact: true,
      }),
    );
    expect(textOf(view.container)).toContain('2 предупреждения');
    expect(items()).toEqual([]);
    const toggle = byTag(view.container, 'button')[0];
    if (!toggle) throw new Error('no toggle');
    await click(toggle);
    expect(items().length).toBe(2);
  });
});
