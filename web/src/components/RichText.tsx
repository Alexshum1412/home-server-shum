import type { ComponentChildren } from 'preact';

/**
 * The little Markdown a model writes (headings, **bold**, *italic*, `code`, lists, numbered lists), shown as text with
 * emphasis. No HTML is ever taken from the text: everything is built as elements, so nothing in an answer can run.
 */
function inline(text: string, key: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  const re = /\*\*([^*\n]+)\*\*|__([^_\n]+)__|`([^`\n]+)`|(^|[\s(«])\*([^*\n]+)\*(?=[\s).,!?»:;]|$)/g;
  let last = 0;
  let n = 0;
  for (let match = re.exec(text); match; match = re.exec(text)) {
    const lead = match[4] ?? '';
    out.push(text.slice(last, match.index) + lead);
    const k = `${key}-${n++}`;
    if (match[1] !== undefined) out.push(<strong key={k}>{match[1]}</strong>);
    else if (match[2] !== undefined) out.push(<strong key={k}>{match[2]}</strong>);
    else if (match[3] !== undefined) out.push(<code key={k}>{match[3]}</code>);
    else out.push(<em key={k}>{match[5]}</em>);
    last = match.index + match[0].length;
  }
  out.push(text.slice(last));
  return out;
}

export function RichText(props: { text: string }) {
  const blocks: ComponentChildren[] = [];
  const lines = props.text.replace(/\r/g, '').split('\n');
  let list: { ordered: boolean; items: string[] } | null = null;
  let paragraph: string[] = [];
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const k = `p${blocks.length}`;
    blocks.push(
      <p key={k} class="rich__p">
        {paragraph.flatMap((line, i) =>
          i === 0 ? inline(line, `${k}${i}`) : [<br key={`${k}b${i}`} />, ...inline(line, `${k}${i}`)],
        )}
      </p>,
    );
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    const k = `l${blocks.length}`;
    const items = list.items.map((item, i) => <li key={`${k}${i}`}>{inline(item, `${k}${i}`)}</li>);
    blocks.push(
      list.ordered ? (
        <ol key={k} class="rich__list">
          {items}
        </ol>
      ) : (
        <ul key={k} class="rich__list">
          {items}
        </ul>
      ),
    );
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const bullet = /^\s*[*•-]\s+(.+)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (line.trim() === '') {
      flushParagraph();
      flushList();
    } else if (heading) {
      flushParagraph();
      flushList();
      const k = `h${blocks.length}`;
      blocks.push(
        <p key={k} class="rich__h">
          {inline(heading[1] ?? '', k)}
        </p>,
      );
    } else if (bullet || numbered) {
      flushParagraph();
      const ordered = !bullet;
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet?.[1] ?? numbered?.[1] ?? '').trim());
    } else {
      flushList();
      paragraph.push(line);
    }
  }
  flushParagraph();
  flushList();
  return <div class="rich">{blocks}</div>;
}
