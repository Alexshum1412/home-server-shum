import {
  AlarmClock,
  ArrowDown,
  ArrowLeft,
  Copy,
  Download,
  FileText,
  Forward,
  Mic,
  Paperclip,
  Pencil,
  Phone,
  Pin,
  PinOff,
  Reply,
  RotateCw,
  Search,
  SendHorizontal,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  CHAT_REACTIONS,
  type ChatConversation,
  type ChatMessage,
  type ChatMessagesResponse,
  type ChatPerson,
  type ChatPinned,
} from '../../../shared/api.ts';
import { type ApiFailure, apiGet, apiPost, NO_CONNECTION, toFailure } from '../api.ts';
import { useCalls } from '../calls/CallProvider.tsx';
import { ErrorState } from '../components/ErrorState.tsx';
import { Loading } from '../components/Skeleton.tsx';
import { formatBytes } from '../lib/format.ts';
import { useRealtime } from '../lib/realtime.ts';
import { putRaw } from '../lib/upload.ts';
import { Avatar } from './Avatar.tsx';
import { useChat } from './ChatProvider.tsx';
import { GroupDialog } from './Dialogs.tsx';
import { dayLabel, formatClock, sameDay, splitLinks } from './format.ts';
import { clock, useVoiceRecorder, voiceSupported } from './VoiceRecorder.ts';

const PAGE = 40;
const NEAR_BOTTOM_PX = 140;

interface Pending {
  clientId: string;
  text: string;
  replyTo: ChatMessage | null;
  file: File | null;
  progress: number | null;
  failed: string | null;
  at: string;
}

function newClientId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function explain(error: unknown): string {
  const failure = toFailure(error);
  return failure.unreachable ? `${NO_CONNECTION}. Сообщение не отправлено.` : failure.message;
}

function Text(props: { text: string }) {
  return (
    <>
      {splitLinks(props.text).map((part, index) =>
        part.kind === 'link' ? (
          <a
            key={index}
            href={part.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            class="text-link"
          >
            {part.text}
          </a>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

function AttachmentView(props: { message: ChatMessage }) {
  const { message } = props;
  const [broken, setBroken] = useState(false);
  const attachment = message.attachment;
  if (!attachment) return null;
  const url = `/api/chat/conversations/${message.conversationId}/messages/${message.id}/file`;
  const inline = `${url}?inline=1`;
  if (!broken && attachment.kind === 'image') {
    return (
      <a class="msg__media" href={inline} target="_blank" rel="noopener noreferrer">
        <img
          class="msg__image"
          src={inline}
          alt={`Фото «${attachment.name}»`}
          loading="lazy"
          onError={() => setBroken(true)}
        />
      </a>
    );
  }
  if (!broken && attachment.kind === 'video') {
    return (
      // biome-ignore lint/a11y/useMediaCaption: a family video message has no captions
      <video
        class="msg__video"
        src={inline}
        controls
        preload="metadata"
        playsInline
        onError={() => setBroken(true)}
      />
    );
  }
  if (!broken && attachment.kind === 'audio') {
    return (
      // biome-ignore lint/a11y/useMediaCaption: a family audio message has no captions
      <audio class="msg__audio" src={inline} controls preload="none" onError={() => setBroken(true)} />
    );
  }
  return (
    <a class="msg__file" href={url} download={attachment.name}>
      <FileText size={22} aria-hidden="true" />
      <span class="msg__file-name">{attachment.name}</span>
      <span class="msg__file-size">{formatBytes(attachment.sizeBytes)}</span>
      <Download size={18} aria-hidden="true" />
      <span class="visually-hidden">Скачать</span>
    </a>
  );
}

export function Thread(props: {
  conversation: ChatConversation;
  me: ChatPerson;
  people: ChatPerson[];
  maxAttachmentBytes: number;
  onBack: () => void;
  onListChanged: () => void;
  onLeft: () => void;
}) {
  const { conversation, me } = props;
  const calls = useCalls();
  const id = conversation.id;
  const base = `/api/chat/conversations/${id}`;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [more, setMore] = useState(false);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [text, setText] = useState('');
  const [unseen, setUnseen] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showGroup, setShowGroup] = useState(false);
  const [notice, setNotice] = useState('');
  /** The message whose menu is open (a long press on a phone, a right click on a computer). */
  const [menu, setMenu] = useState<{ message: ChatMessage; x: number; y: number } | null>(null);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [forwarding, setForwarding] = useState<ChatMessage | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [pinned, setPinned] = useState<ChatPinned | null>(null);
  /** «Напомнить»: the message to be reminded about. */
  const [reminding, setReminding] = useState<ChatMessage | null>(null);
  /** «Поиск по чату»: null — closed. */
  const [search, setSearch] = useState<{ q: string; results: ChatMessage[] | null; busy: boolean } | null>(
    null,
  );
  const searchSeq = useRef(0);
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const chatList = useChat().list;
  const voice = useVoiceRecorder((file) => {
    const item: Pending = {
      clientId: newClientId(),
      text: '',
      replyTo: null,
      file,
      progress: 0,
      failed: null,
      at: new Date().toISOString(),
    };
    setPending((current) => [...current, item]);
    stick.current = true;
    void deliver(item);
  });
  const canVoice = voiceSupported();

  // Escape closes the menu and the forward window.
  useEffect(() => {
    if (!menu && !forwarding && !reminding) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenu(null);
      setForwarding(null);
      setReminding(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu, forwarding, reminding]);
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const readSent = useRef(0);
  const touchOnly = useRef(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);

  /** Puts messages in order, once each; a changed message (deleted) replaces the old one. */
  const merge = useCallback((incoming: ChatMessage[]) => {
    setMessages((current) => {
      const byId = new Map(current.map((message) => [message.id, message]));
      for (const message of incoming) byId.set(message.id, message);
      return [...byId.values()].sort((a, b) => a.seq - b.seq);
    });
    const done = new Set(
      incoming.map((message) => message.clientId).filter((value): value is string => !!value),
    );
    if (done.size > 0) setPending((current) => current.filter((item) => !done.has(item.clientId)));
  }, []);

  const messagesCountRef = useRef(0);
  messagesCountRef.current = messages.length;
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;

  const load = useCallback(async () => {
    try {
      const data = await apiGet<ChatMessagesResponse>(`${base}/messages?limit=${PAGE}`);
      merge(data.messages);
      setPinned(data.pinned ?? null);
      setMore((previous) => (messagesCountRef.current === 0 ? data.more : previous || data.more));
      setStatus('ready');
      setFailure(null);
    } catch (error) {
      setFailure(toFailure(error));
      setStatus((previous) => (previous === 'ready' ? 'ready' : 'error'));
    }
  }, [base, merge]);

  useEffect(() => {
    stick.current = true;
    readSent.current = 0;
    void load();
  }, [load]);

  useRealtime((event) => {
    if (event.type === 'message' && event.message.conversationId === id) {
      const mine = event.message.senderId === me.id;
      merge([event.message]);
      if (!stick.current && !mine) setUnseen((count) => count + 1);
    } else if (event.type === 'pinned' && event.conversationId === id) {
      setPinned(event.pinned);
    } else if (event.type === 'hello') {
      void load();
    }
  });

  // Keep the bottom in view while the person is at the bottom.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && stick.current) element.scrollTop = element.scrollHeight;
  }, [messages.length, pending.length, status]);

  function onScroll() {
    const element = scroller.current;
    if (!element) return;
    stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    if (stick.current && unseen > 0) setUnseen(0);
  }

  function jumpDown() {
    const element = scroller.current;
    stick.current = true;
    setUnseen(0);
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
  }

  // Tell the server how far this person has read, while the window is in front.
  const lastSeq = messages[messages.length - 1]?.seq ?? 0;
  const myRead = conversation.reads[me.id] ?? 0;
  useEffect(() => {
    if (lastSeq === 0 || lastSeq <= myRead || lastSeq <= readSent.current) return;
    const send = () => {
      if (document.visibilityState !== 'visible') return;
      readSent.current = lastSeq;
      apiPost(`${base}/read`, { seq: lastSeq }).catch(() => {
        readSent.current = 0;
      });
    };
    send();
    document.addEventListener('visibilitychange', send);
    return () => document.removeEventListener('visibilitychange', send);
  }, [lastSeq, myRead, base]);

  async function showOlder() {
    const first = messages[0];
    const element = scroller.current;
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    const heightBefore = element?.scrollHeight ?? 0;
    try {
      const data = await apiGet<ChatMessagesResponse>(`${base}/messages?limit=${PAGE}&before=${first.seq}`);
      stick.current = false;
      merge(data.messages);
      setMore(data.more);
      requestAnimationFrame(() => {
        if (element) element.scrollTop = element.scrollHeight - heightBefore;
      });
    } catch (error) {
      setNotice(explain(error));
    } finally {
      setLoadingOlder(false);
    }
  }

  const update = (clientId: string, patch: Partial<Pending>) =>
    setPending((current) =>
      current.map((item) => (item.clientId === clientId ? { ...item, ...patch } : item)),
    );

  async function deliver(item: Pending) {
    update(item.clientId, { failed: null, progress: item.file ? 0 : null });
    try {
      if (item.file) {
        const query = new URLSearchParams({
          name: item.file.name,
          size: String(item.file.size),
          text: item.text,
          clientId: item.clientId,
        });
        const body = await putRaw(`${base}/attachment?${query.toString()}`, item.file, (loaded, total) =>
          update(item.clientId, { progress: total > 0 ? loaded / total : null }),
        );
        stick.current = true;
        merge([JSON.parse(body) as ChatMessage]);
      } else {
        const sent = await apiPost<ChatMessage>(`${base}/messages`, {
          text: item.text,
          clientId: item.clientId,
          replyTo: item.replyTo?.id ?? null,
        });
        stick.current = true;
        merge([sent]);
      }
      props.onListChanged();
    } catch (error) {
      update(item.clientId, { failed: explain(error), progress: null });
    }
  }

  function submit(event?: Event) {
    event?.preventDefault();
    const body = text.trim();
    if (body === '') return;
    setText('');
    if (field.current) field.current.style.height = 'auto';
    if (editing) {
      const target = editing;
      setEditing(null);
      apiPost<ChatMessage>(`${base}/messages/${target.id}/edit`, { text: body })
        .then((changed) => merge([changed]))
        .catch((error: unknown) => setNotice(explain(error)));
      return;
    }
    const quoted = replyTo;
    setReplyTo(null);
    const item: Pending = {
      clientId: newClientId(),
      text: body,
      replyTo: quoted,
      file: null,
      progress: null,
      failed: null,
      at: new Date().toISOString(),
    };
    stick.current = true;
    setPending((current) => [...current, item]);
    void deliver(item);
    field.current?.focus();
  }

  function chooseFiles(list: FileList | null) {
    const chosen = Array.from(list ?? []);
    if (files.current) files.current.value = '';
    setNotice('');
    for (const [index, file] of chosen.entries()) {
      if (file.size > props.maxAttachmentBytes) {
        setNotice(
          `Файл «${file.name}» слишком большой: можно не больше ${formatBytes(props.maxAttachmentBytes)}.`,
        );
        continue;
      }
      if (file.size === 0) {
        setNotice(`Файл «${file.name}» пустой.`);
        continue;
      }
      const item: Pending = {
        clientId: newClientId(),
        // The typed text goes with the first file only.
        text: index === 0 ? text.trim() : '',
        replyTo: null,
        file,
        progress: 0,
        failed: null,
        at: new Date().toISOString(),
      };
      if (index === 0) setText('');
      stick.current = true;
      setPending((current) => [...current, item]);
      void deliver(item);
    }
  }

  async function remove(message: ChatMessage) {
    if (!window.confirm('Удалить это сообщение у всех?')) return;
    try {
      await apiPost(`${base}/messages/${message.id}/delete`);
      props.onListChanged();
    } catch (error) {
      setNotice(explain(error));
    }
  }

  async function react(message: ChatMessage, emoji: string) {
    setMenu(null);
    try {
      merge([await apiPost<ChatMessage>(`${base}/messages/${message.id}/react`, { emoji })]);
    } catch (error) {
      setNotice(toFailure(error).message);
    }
  }

  /** A private task in «Дела» with a reminder: the tasks already know how to remind on the phone and in Telegram. */
  async function remindAt(message: ChatMessage, at: Date) {
    setReminding(null);
    const pad = (n: number) => String(n).padStart(2, '0');
    const words = (message.text || message.attachment?.name || 'вложение').replace(/\s+/g, ' ');
    try {
      await apiPost('/api/tasks', {
        title: `Чат «${conversation.title}»: ${message.senderName} — ${words}`.slice(0, 120),
        note: `${message.text}\n\nОткрыть: ${window.location.origin}/chat?c=${encodeURIComponent(id)}`
          .trim()
          .slice(-1000),
        due: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
        dueTime: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
        repeat: 'none',
        assignee: null,
        remindBefore: 0,
        private: true,
        listId: null,
      });
      setNotice(
        `Напомню ${at.toLocaleString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} — это дело в «Делах».`,
      );
    } catch (error) {
      setNotice(explain(error));
    }
  }

  function remindChoices(): Array<{ label: string; at: Date }> {
    const now = new Date();
    const inHour = new Date(now.getTime() + 60 * 60_000);
    inHour.setSeconds(0, 0);
    const evening = new Date(now);
    evening.setHours(19, 0, 0, 0);
    const morning = new Date(now);
    morning.setDate(morning.getDate() + 1);
    morning.setHours(9, 0, 0, 0);
    const weekend = new Date(now);
    weekend.setDate(weekend.getDate() + ((6 - weekend.getDay() + 7) % 7 || 7));
    weekend.setHours(10, 0, 0, 0);
    return [
      { label: 'Через час', at: inHour },
      ...(evening.getTime() - now.getTime() > 90 * 60_000 ? [{ label: 'Сегодня в 19:00', at: evening }] : []),
      { label: 'Завтра в 9:00', at: morning },
      { label: 'В субботу в 10:00', at: weekend },
    ];
  }

  async function pinMessage(message: ChatMessage | null) {
    setMenu(null);
    try {
      const result = await apiPost<{ pinned: ChatPinned | null }>(`${base}/pin`, {
        messageId: message?.id ?? null,
      });
      setPinned(result.pinned);
    } catch (error) {
      setNotice(toFailure(error).message);
    }
  }

  function openMenu(message: ChatMessage, x: number, y: number) {
    if (message.deleted || message.system) return;
    // a short vibration on phones that allow it: the press was heard
    navigator.vibrate?.(8);
    setMenu({ message, x, y });
  }

  function startPress(message: ChatMessage, event: PointerEvent) {
    if (event.pointerType === 'mouse') return;
    const x = event.clientX;
    const y = event.clientY;
    press.current = { x, y, timer: window.setTimeout(() => openMenu(message, x, y), 420) };
  }

  function movePress(event: PointerEvent) {
    const p = press.current;
    if (p && Math.hypot(event.clientX - p.x, event.clientY - p.y) > 10) endPress();
  }

  function endPress() {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  }

  async function copy(message: ChatMessage) {
    setMenu(null);
    try {
      await navigator.clipboard.writeText(message.text);
      setNotice('');
      setFlash('Текст скопирован');
      window.setTimeout(() => setFlash(null), 1600);
    } catch {
      setNotice('Не получилось скопировать: браузер не дал доступ к буферу обмена.');
    }
  }

  function answer(message: ChatMessage) {
    setMenu(null);
    setEditing(null);
    setReplyTo(message);
    field.current?.focus();
  }

  function startEdit(message: ChatMessage) {
    setMenu(null);
    setReplyTo(null);
    setEditing(message);
    setText(message.text);
    requestAnimationFrame(() => {
      const element = field.current;
      if (!element) return;
      element.focus();
      grow(element);
    });
  }

  async function forwardTo(targetId: string) {
    const message = forwarding;
    setForwarding(null);
    if (!message) return;
    try {
      await apiPost(`${base}/messages/${message.id}/forward`, { to: targetId });
      props.onListChanged();
      setFlash('Переслано');
      window.setTimeout(() => setFlash(null), 1600);
    } catch (error) {
      setNotice(explain(error));
    }
  }

  async function runSearch(q: string) {
    const ticket = ++searchSeq.current;
    setSearch({ q, results: null, busy: q.trim() !== '' });
    if (q.trim() === '') return;
    try {
      const found = await apiGet<{ messages: ChatMessage[] }>(
        `${base}/search?q=${encodeURIComponent(q.trim())}`,
      );
      if (ticket === searchSeq.current) setSearch({ q, results: found.messages, busy: false });
    } catch (error) {
      if (ticket === searchSeq.current) {
        setSearch({ q, results: [], busy: false });
        setNotice(explain(error));
      }
    }
  }

  /** Loads earlier pages until the message is on the screen, then scrolls to it (search, pinned, quotes). */
  async function jumpTo(messageId: string) {
    let element = scroller.current?.querySelector<HTMLElement>(`[data-id="${messageId}"]`);
    for (let page = 0; !element && page < 50; page += 1) {
      const first = messagesRef.current[0];
      if (!first) break;
      const data = await apiGet<ChatMessagesResponse>(`${base}/messages?limit=${PAGE}&before=${first.seq}`);
      stick.current = false;
      merge(data.messages);
      setMore(data.more);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      element = scroller.current?.querySelector<HTMLElement>(`[data-id="${messageId}"]`);
      if (!data.more) break;
    }
    if (!element) return;
    stick.current = false;
    element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    element.classList.add('msg--highlight');
    window.setTimeout(() => element.classList.remove('msg--highlight'), 1200);
  }

  const canEdit = (message: ChatMessage) =>
    message.senderId === me.id && !message.deleted && Date.now() - Date.parse(message.at) < 48 * 3_600_000;

  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape' && (replyTo || editing)) {
      setReplyTo(null);
      if (editing) setText('');
      setEditing(null);
      return;
    }
    // On a phone Enter is a new line (the arrow sends); on a computer Enter sends, Shift+Enter is a new line.
    if (event.key === 'Enter' && !event.shiftKey && !touchOnly.current && !event.isComposing) submit(event);
  }

  function grow(element: HTMLTextAreaElement) {
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }

  const isDirect = conversation.kind === 'direct';
  const memberLine = isDirect
    ? ''
    : conversation.members.map((member) => (member.id === me.id ? 'вы' : member.displayName)).join(', ');
  const other = isDirect ? conversation.members.find((member) => member.id !== me.id) : undefined;
  const busyCall = calls.state.phase !== 'idle' && calls.state.phase !== 'ended';
  const lastMine = [...messages].reverse().find((message) => message.senderId === me.id && !message.deleted);
  const othersRead = Object.entries(conversation.reads).filter(([user]) => user !== me.id);

  function readLabel(message: ChatMessage): string {
    if (message.id !== lastMine?.id) return '';
    const readBy = othersRead.filter(([, seq]) => seq >= message.seq).length;
    const total = conversation.members.length - 1;
    if (isDirect) return readBy > 0 ? 'Прочитано' : 'Доставлено';
    return readBy > 0 ? `Прочитали: ${readBy} из ${total}` : 'Доставлено';
  }

  return (
    <section class="thread" aria-label={`Чат: ${conversation.title}`}>
      <header class="thread__head">
        <button type="button" class="button button--quiet thread__back" onClick={props.onBack}>
          <ArrowLeft size={20} aria-hidden="true" />
          <span class="visually-hidden">К списку чатов</span>
        </button>
        <Avatar id={other?.id ?? conversation.id} name={conversation.title} group={!isDirect} />
        <div class="thread__title">
          <h2 class="thread__name">{conversation.title}</h2>
          {memberLine ? <p class="thread__members">{memberLine}</p> : null}
        </div>
        <div class="thread__actions">
          <button
            type="button"
            class="button button--quiet"
            aria-pressed={search !== null}
            onClick={() => setSearch(search ? null : { q: '', results: null, busy: false })}
          >
            <Search size={20} aria-hidden="true" />
            <span class="visually-hidden">Поиск по чату</span>
          </button>
          <button
            type="button"
            class="button button--quiet"
            disabled={busyCall}
            onClick={() => calls.start(id, false)}
          >
            <Phone size={20} aria-hidden="true" />
            <span class="thread__action-text">Позвонить</span>
          </button>
          <button
            type="button"
            class="button button--quiet"
            disabled={busyCall}
            onClick={() => calls.start(id, true)}
          >
            <Video size={20} aria-hidden="true" />
            <span class="thread__action-text">Видео</span>
          </button>
          {!isDirect ? (
            <button type="button" class="button button--quiet" onClick={() => setShowGroup(true)}>
              <Users size={20} aria-hidden="true" />
              <span class="thread__action-text">
                {conversation.kind === 'group' ? 'Группа' : 'Участники'}
              </span>
            </button>
          ) : null}
        </div>
      </header>

      {search ? (
        <div class="chat-search">
          <div class="chat-search__bar">
            <Search size={18} aria-hidden="true" />
            <input
              class="chat-search__input"
              type="search"
              placeholder="Поиск по чату"
              aria-label="Поиск по чату"
              // biome-ignore lint/a11y/noAutofocus: the person just pressed «Поиск»
              autoFocus
              value={search.q}
              onInput={(event) => void runSearch(event.currentTarget.value)}
              onKeyDown={(event) => event.key === 'Escape' && setSearch(null)}
            />
            <button type="button" class="chat-search__close" onClick={() => setSearch(null)}>
              <X size={18} aria-hidden="true" />
              <span class="visually-hidden">Закрыть поиск</span>
            </button>
          </div>
          {search.results !== null || search.busy ? (
            <ul class="chat-search__results" aria-live="polite">
              {search.busy ? <li class="chat-search__empty">Ищем…</li> : null}
              {search.results?.length === 0 && !search.busy ? (
                <li class="chat-search__empty">Ничего не нашлось</li>
              ) : null}
              {search.results?.map((found) => (
                <li key={found.id}>
                  <button
                    type="button"
                    class="chat-search__hit"
                    onClick={() => {
                      setSearch(null);
                      void jumpTo(found.id);
                    }}
                  >
                    <span class="chat-search__who">
                      {found.senderName} · {formatClock(found.at)} {dayLabel(found.at)}
                    </span>
                    <span class="chat-search__text">{found.text || found.attachment?.name || ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {pinned ? (
        <div class="thread__pinned">
          <button type="button" class="thread__pinned-main" onClick={() => void jumpTo(pinned.id)}>
            <Pin size={16} aria-hidden="true" />
            <span class="thread__pinned-text">
              <span class="thread__pinned-label">Закреплено · {pinned.senderName}</span>
              <span class="thread__pinned-body">{pinned.text}</span>
            </span>
          </button>
          <button type="button" class="thread__pinned-off" onClick={() => void pinMessage(null)}>
            <X size={16} aria-hidden="true" />
            <span class="visually-hidden">Открепить</span>
          </button>
        </div>
      ) : null}
      <div class="thread__scroll" ref={scroller} onScroll={onScroll}>
        {status === 'loading' ? <Loading label="Загружаем сообщения…" /> : null}
        {status === 'error' && failure ? <ErrorState failure={failure} onRetry={() => void load()} /> : null}
        {status === 'ready' ? (
          <>
            {more ? (
              <button
                type="button"
                class="button button--secondary thread__older"
                disabled={loadingOlder}
                onClick={() => void showOlder()}
              >
                {loadingOlder ? 'Загружаем…' : 'Показать более ранние'}
              </button>
            ) : null}
            <ol class="msgs" aria-label="Сообщения">
              {messages.map((message, index) => {
                const previous = messages[index - 1];
                const newDay = !previous || !sameDay(previous.at, message.at);
                const mine = message.senderId === me.id;
                const groupedWithPrevious =
                  !!previous &&
                  !newDay &&
                  previous.senderId === message.senderId &&
                  previous.system === null &&
                  message.system === null;
                return (
                  <li key={message.id} class="msgs__item">
                    {newDay ? <p class="msg-day">{dayLabel(message.at)}</p> : null}
                    {message.system ? (
                      <p class="msg msg--system">{message.text}</p>
                    ) : (
                      // biome-ignore lint/a11y/noStaticElementInteractions: a long press and a right click open the menu; the «⋯» button opens it from the keyboard
                      <div
                        class={`msg${mine ? ' msg--mine' : ''}${groupedWithPrevious ? ' msg--grouped' : ''}`}
                        data-id={message.id}
                        onContextMenu={(event) => {
                          if (message.deleted) return;
                          event.preventDefault();
                          openMenu(message, event.clientX, event.clientY);
                        }}
                        onPointerDown={(event) => startPress(message, event)}
                        onPointerMove={movePress}
                        onPointerUp={endPress}
                        onPointerCancel={endPress}
                        onDblClick={() => !message.deleted && answer(message)}
                      >
                        {!mine && !isDirect && !groupedWithPrevious ? (
                          <p class="msg__author">{message.senderName}</p>
                        ) : null}
                        <div class="msg__bubble">
                          {message.deleted ? (
                            <p class="msg__deleted">Сообщение удалено</p>
                          ) : (
                            <>
                              {message.forwardedFrom ? (
                                <p class="msg__forwarded">Переслано от {message.forwardedFrom}</p>
                              ) : null}
                              {message.replyTo ? (
                                <button
                                  type="button"
                                  class="msg__quote"
                                  onClick={() => message.replyTo && void jumpTo(message.replyTo.id)}
                                >
                                  <span class="msg__quote-name">{message.replyTo.senderName}</span>
                                  <span class="msg__quote-text">{message.replyTo.text}</span>
                                </button>
                              ) : null}
                              <AttachmentView message={message} />
                              {message.text ? (
                                <p class="msg__text">
                                  <Text text={message.text} />
                                </p>
                              ) : null}
                            </>
                          )}
                          {!message.deleted && message.reactions && message.reactions.length > 0 ? (
                            <ul class="msg__reactions" aria-label="Реакции">
                              {message.reactions.map((r) => (
                                <li key={r.emoji}>
                                  <button
                                    type="button"
                                    class={r.userIds.includes(me.id) ? 'reaction reaction--mine' : 'reaction'}
                                    aria-pressed={r.userIds.includes(me.id)}
                                    title={r.names.join(', ')}
                                    onClick={() => void react(message, r.emoji)}
                                  >
                                    <span aria-hidden="true">{r.emoji}</span>
                                    <span class="visually-hidden">{r.names.join(', ')}: </span>
                                    {r.userIds.length}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <p class="msg__meta">
                            {message.editedAt && !message.deleted ? <span>изменено</span> : null}
                            <time dateTime={message.at}>{formatClock(message.at)}</time>
                            {mine && !message.deleted ? <span>{readLabel(message)}</span> : null}
                            {!message.deleted ? (
                              <button
                                type="button"
                                class="msg__more"
                                aria-label="Действия с сообщением"
                                onClick={(event) => {
                                  const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
                                  openMenu(message, r.left, r.bottom);
                                }}
                              >
                                ⋯
                              </button>
                            ) : null}
                          </p>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
              {pending.map((item) => (
                <li key={item.clientId} class="msgs__item">
                  <div class="msg msg--mine msg--pending">
                    <div class="msg__bubble">
                      {item.file ? (
                        <p class="msg__file msg__file--pending">
                          <Paperclip size={20} aria-hidden="true" />
                          <span class="msg__file-name">{item.file.name}</span>
                          <span class="msg__file-size">{formatBytes(item.file.size)}</span>
                        </p>
                      ) : null}
                      {item.text ? <p class="msg__text">{item.text}</p> : null}
                      {item.progress !== null && !item.failed ? (
                        <progress
                          class="msg__progress"
                          max={100}
                          value={Math.round(item.progress * 100)}
                          aria-label={`Отправка «${item.file?.name ?? 'сообщения'}»: ${Math.round(item.progress * 100)} %`}
                        />
                      ) : null}
                      <p class="msg__meta">
                        {item.failed ? (
                          <>
                            <span class="msg__failed" role="alert">
                              {item.failed}
                            </span>
                            <button
                              type="button"
                              class="button button--quiet msg__retry"
                              onClick={() => void deliver(item)}
                            >
                              <RotateCw size={16} aria-hidden="true" />
                              Повторить
                            </button>
                            <button
                              type="button"
                              class="button button--quiet msg__retry"
                              onClick={() =>
                                setPending((current) => current.filter((p) => p.clientId !== item.clientId))
                              }
                            >
                              Убрать
                            </button>
                          </>
                        ) : (
                          <span>Отправляется…</span>
                        )}
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            {messages.length === 0 && pending.length === 0 ? (
              <p class="thread__empty">Здесь пока нет сообщений. Напишите первое.</p>
            ) : null}
          </>
        ) : null}
      </div>

      {unseen > 0 ? (
        <button type="button" class="button button--primary thread__jump" onClick={jumpDown}>
          <ArrowDown size={18} aria-hidden="true" />
          Новые сообщения: {unseen}
        </button>
      ) : null}

      {notice ? (
        <p class="thread__notice" role="alert">
          {notice}
        </p>
      ) : null}
      {flash ? (
        <p class="thread__flash" role="status">
          {flash}
        </p>
      ) : null}
      {replyTo || editing ? (
        <div class="composer__context">
          {editing ? <Pencil size={18} aria-hidden="true" /> : <Reply size={18} aria-hidden="true" />}
          <div class="composer__context-body">
            <p class="composer__context-title">
              {editing ? 'Изменение сообщения' : `Ответ: ${replyTo?.senderName}`}
            </p>
            <p class="composer__context-text">{(editing ?? replyTo)?.text || 'Вложение'}</p>
          </div>
          <button
            type="button"
            class="composer__context-close"
            aria-label={editing ? 'Не изменять' : 'Не отвечать'}
            onClick={() => {
              if (editing) setText('');
              setEditing(null);
              setReplyTo(null);
            }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <form class="composer" onSubmit={submit}>
        <label class="button button--quiet composer__attach" htmlFor={`${id}-file`}>
          <Paperclip size={22} aria-hidden="true" />
          <span class="visually-hidden">Прикрепить фото или файл</span>
        </label>
        <input
          ref={files}
          class="visually-hidden"
          type="file"
          multiple
          id={`${id}-file`}
          tabIndex={-1}
          onChange={(e) => chooseFiles(e.currentTarget.files)}
        />
        <textarea
          ref={field}
          class="field__input composer__input"
          rows={1}
          maxLength={4000}
          placeholder="Сообщение"
          aria-label="Сообщение"
          value={text}
          onInput={(e) => {
            setText(e.currentTarget.value);
            grow(e.currentTarget);
          }}
          onKeyDown={onKey}
        />
        {text.trim() === '' && canVoice && !editing ? (
          <button
            type="button"
            class="button button--primary composer__send composer__mic"
            onClick={() => void voice.start()}
          >
            <Mic size={22} aria-hidden="true" />
            <span class="visually-hidden">Записать голосовое сообщение</span>
          </button>
        ) : (
          <button type="submit" class="button button--primary composer__send" disabled={text.trim() === ''}>
            <SendHorizontal size={22} aria-hidden="true" />
            <span class="visually-hidden">Отправить</span>
          </button>
        )}
        {voice.state.phase === 'recording' ? (
          <div class="voice-bar" role="status">
            <span class="voice-bar__dot" aria-hidden="true" />
            <span class="voice-bar__time">{clock(voice.state.seconds)}</span>
            <span class="voice-bar__hint">Идёт запись</span>
            <button type="button" class="button button--quiet" onClick={voice.cancel}>
              Отмена
            </button>
            <button type="button" class="button button--primary composer__send" onClick={voice.send}>
              <SendHorizontal size={22} aria-hidden="true" />
              <span class="visually-hidden">Отправить голосовое</span>
            </button>
          </div>
        ) : null}
      </form>
      {voice.state.phase === 'denied' ? (
        <p class="composer__notice" role="alert">
          {voice.state.message}{' '}
          <button type="button" class="text-link" onClick={voice.dismiss}>
            Понятно
          </button>
        </p>
      ) : null}
      {menu ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: a tap outside closes the menu; Escape closes it from the keyboard
        // biome-ignore lint/a11y/useKeyWithClickEvents: a tap outside closes the menu; Escape closes it from the keyboard
        <div class="msg-menu-scrim" onClick={() => setMenu(null)} onContextMenu={(e) => e.preventDefault()}>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops a click from reaching the backdrop */}
          <div
            class="msg-menu"
            role="menu"
            style={{
              left: `${Math.max(8, Math.min(menu.x, window.innerWidth - 248))}px`,
              top: `${Math.max(8, Math.min(menu.y, window.innerHeight - 340))}px`,
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <fieldset class="msg-menu__reactions" aria-label="Реакция">
              {CHAT_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  class={
                    menu.message.reactions?.some((r) => r.emoji === emoji && r.userIds.includes(me.id))
                      ? 'msg-menu__emoji msg-menu__emoji--on'
                      : 'msg-menu__emoji'
                  }
                  onClick={() => void react(menu.message, emoji)}
                >
                  {emoji}
                </button>
              ))}
            </fieldset>
            <button type="button" role="menuitem" class="msg-menu__item" onClick={() => answer(menu.message)}>
              <Reply size={18} aria-hidden="true" />
              Ответить
            </button>
            {menu.message.text ? (
              <button
                type="button"
                role="menuitem"
                class="msg-menu__item"
                onClick={() => void copy(menu.message)}
              >
                <Copy size={18} aria-hidden="true" />
                Копировать
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              class="msg-menu__item"
              onClick={() => {
                setForwarding(menu.message);
                setMenu(null);
              }}
            >
              <Forward size={18} aria-hidden="true" />
              Переслать
            </button>
            <button
              type="button"
              role="menuitem"
              class="msg-menu__item"
              onClick={() => {
                setReminding(menu.message);
                setMenu(null);
              }}
            >
              <AlarmClock size={18} aria-hidden="true" />
              Напомнить
            </button>
            <button
              type="button"
              role="menuitem"
              class="msg-menu__item"
              onClick={() => void pinMessage(pinned?.id === menu.message.id ? null : menu.message)}
            >
              {pinned?.id === menu.message.id ? (
                <PinOff size={18} aria-hidden="true" />
              ) : (
                <Pin size={18} aria-hidden="true" />
              )}
              {pinned?.id === menu.message.id ? 'Открепить' : 'Закрепить'}
            </button>
            {canEdit(menu.message) && menu.message.text ? (
              <button
                type="button"
                role="menuitem"
                class="msg-menu__item"
                onClick={() => startEdit(menu.message)}
              >
                <Pencil size={18} aria-hidden="true" />
                Изменить
              </button>
            ) : null}
            {menu.message.senderId === me.id ? (
              <button
                type="button"
                role="menuitem"
                class="msg-menu__item msg-menu__item--danger"
                onClick={() => {
                  const target = menu.message;
                  setMenu(null);
                  void remove(target);
                }}
              >
                <Trash2 size={18} aria-hidden="true" />
                Удалить
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {forwarding ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: a click outside closes the window; Escape and «Отмена» do the same from the keyboard
        // biome-ignore lint/a11y/useKeyWithClickEvents: a click outside closes the window; Escape and «Отмена» do the same from the keyboard
        <div class="msg-menu-scrim msg-menu-scrim--dim" onClick={() => setForwarding(null)}>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops a click from reaching the backdrop */}
          <div
            class="forward"
            role="dialog"
            aria-modal="true"
            aria-label="Переслать сообщение"
            onClick={(event) => event.stopPropagation()}
          >
            <p class="forward__title">Переслать в…</p>
            <ul class="forward__list">
              {(chatList?.conversations ?? []).map((target) => (
                <li key={target.id}>
                  <button type="button" class="forward__item" onClick={() => void forwardTo(target.id)}>
                    <Avatar id={target.id} name={target.title} group={target.kind !== 'direct'} />
                    <span>{target.id === id ? `${target.title} (этот чат)` : target.title}</span>
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" class="button button--quiet" onClick={() => setForwarding(null)}>
              Отмена
            </button>
          </div>
        </div>
      ) : null}
      {reminding ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: a click outside closes the window; Escape and «Отмена» do the same from the keyboard
        // biome-ignore lint/a11y/useKeyWithClickEvents: a click outside closes the window; Escape and «Отмена» do the same from the keyboard
        <div class="msg-menu-scrim msg-menu-scrim--dim" onClick={() => setReminding(null)}>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops a click from reaching the backdrop */}
          <div
            class="forward"
            role="dialog"
            aria-modal="true"
            aria-label="Напомнить о сообщении"
            onClick={(event) => event.stopPropagation()}
          >
            <p class="forward__title">Напомнить о сообщении</p>
            <ul class="forward__list">
              {remindChoices().map((choice) => (
                <li key={choice.label}>
                  <button
                    type="button"
                    class="forward__item"
                    onClick={() => void remindAt(reminding, choice.at)}
                  >
                    <AlarmClock size={20} aria-hidden="true" />
                    <span>{choice.label}</span>
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" class="button button--quiet" onClick={() => setReminding(null)}>
              Отмена
            </button>
          </div>
        </div>
      ) : null}
      {showGroup ? (
        <GroupDialog
          conversation={conversation}
          people={props.people}
          me={me}
          onChanged={props.onListChanged}
          onLeft={props.onLeft}
          onClose={() => setShowGroup(false)}
        />
      ) : null}
    </section>
  );
}
