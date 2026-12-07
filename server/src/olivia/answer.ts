/**
 * What a model wrote, made fit to show a person. Free models often «think aloud»: in <think> tags, in a «Thinking
 * Process:» list, or in plain prose («Хм, пользователь просит…»). Only the answer itself is kept; an answer that is
 * nothing but reasoning, mostly English when Russian was asked, or cut off in the middle of a word is refused, so the
 * caller asks another model instead of showing rubbish.
 */

/** Phrases that only a model talking to itself writes. */
const REASONING = [
  /\bthinking process\b/i,
  /\banaly[sz]e the request\b/i,
  /\b(?:the )?user (?:is asking|wants|asks|requests)\b/i,
  /\b(?:let me|i need to|i should|i will|i'll)\b/i,
  /\bconstraints?\s*:/i,
  /\bdraft(?:ing)?\b.*:/i,
  /пользовател[ья]\s+(?:просит|хочет|спрашивает|интересует)/i,
  /(?:^|\s)(?:нужно|надо|следует)\s+(?:сделать|написать|ответить|упомянуть|начать|передать|учесть)/i,
  /(?:^|\s)(?:можно|лучше(?:\s+всего)?)\s+(?:добавить|упомянуть|объединить|начать|написать)/i,
  /^\s*(?:вижу|понимаю|думаю|подумаю),?\s+(?:что|как)/i,
  /^\s*\d+\.\s+(?:analy[sz]e|identify|determine|draft|check|review)\b/im,
  /^\s*(?:хм|итак|так,|окей|ok|okay|hmm)[,.\s]/i,
];

/** «Ответ:», «Итог:», «Final answer:» — after them the answer starts. */
const ANSWER_MARK =
  /(?:^|\n)\s*(?:\*\*)?(?:итоговый ответ|ответ|итог|final answer|answer|результат)(?:\*\*)?\s*[:：]\s*/i;

export function isReasoning(paragraph: string): boolean {
  return REASONING.some((re) => re.test(paragraph));
}

function letters(text: string): { latin: number; cyrillic: number } {
  return {
    latin: (text.match(/[A-Za-z]/g) ?? []).length,
    cyrillic: (text.match(/[А-Яа-яЁё]/g) ?? []).length,
  };
}

export interface CleanOptions {
  /** The answer must be Russian (the digest, Olivia by default): a mostly English text is refused. */
  russian?: boolean;
  /** The text was cut by the token limit: drop an unfinished last sentence. */
  maybeCut?: boolean;
}

/** The answer alone, or '' when there is none worth showing. */
export function cleanAnswer(raw: string, options: CleanOptions = {}): string {
  let text = raw.replace(/\r/g, '');
  // <think>…</think>, and a lone closing tag (everything before it is reasoning).
  text = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
  const closing = text.search(/<\/think(?:ing)?>/i);
  if (closing >= 0) text = text.slice(closing).replace(/<\/think(?:ing)?>/gi, '');
  text = text.replace(/<\/?think(?:ing)?>/gi, '');
  // An explicit «Ответ:» after the reasoning.
  const mark = ANSWER_MARK.exec(text);
  if (mark && isReasoning(text.slice(0, mark.index))) text = text.slice(mark.index + mark[0].length);
  // Paragraphs of reasoning are dropped; the answer is what is left.
  const paragraphs = text.split(/\n\s*\n/).filter((p) => p.trim() !== '');
  // A paragraph that stops in the middle of a sentence before the answer goes on is a leftover of the reasoning.
  const kept = paragraphs.filter(
    (p, i) => !isReasoning(p) && (i === paragraphs.length - 1 || /[.!?…:»)]"]s*$/.test(p.trim())),
  );
  if (kept.length === 0) return '';
  text = kept.join('\n\n').trim();
  text = text.replace(/^(?:Оливия|Olivia)\s*:\s*/i, '').trim();
  if (options.russian) {
    const { latin, cyrillic } = letters(text);
    if (cyrillic === 0 || latin > cyrillic) return '';
  }
  if (options.maybeCut && !/[.!?…»)"\]]\s*$/.test(text)) {
    const end = Math.max(
      text.lastIndexOf('. '),
      text.lastIndexOf('! '),
      text.lastIndexOf('? '),
      text.lastIndexOf('.\n'),
    );
    text = end > 0 ? text.slice(0, end + 1).trim() : '';
  }
  return text;
}

/** Markdown a model writes, as plain text for places that cannot show it (Telegram plain messages, SMS-like lines). */
export function markdownToPlain(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s*[*-]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Markdown of a model as Telegram HTML: headings and **bold** in bold, lists as bullets, everything else escaped. */
export function markdownToTelegramHtml(text: string): string {
  return esc(text)
    .replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/__([^_\n]+)__/g, '<i>$1</i>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<i>$2</i>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/^\s*[*-]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
