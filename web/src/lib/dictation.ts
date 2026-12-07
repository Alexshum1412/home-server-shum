/**
 * Dictation: the browser turns speech into text (Web Speech API). Chrome and Android send the sound to Google for this,
 * Safari to Apple — the button says so in its hint; nothing goes through the family server.
 * Words appear in the field while the person speaks; sending stays a separate tap, so a misheard word can be fixed.
 */
import { useEffect, useRef, useState } from 'preact/hooks';

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
      }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const dictationSupported = (): boolean => ctor() !== null;

export const DICTATION_HINT =
  'Сказать голосом (речь распознаёт браузер: Chrome — через Google, Safari — через Apple)';

/** `onText(text)` gets the whole dictated text so far (what was in the field before + what was said). */
export function useDictation(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const rec = useRef<Recognition | null>(null);

  useEffect(() => () => rec.current?.abort(), []);

  function start(before: string) {
    const Ctor = ctor();
    if (!Ctor) return;
    setError('');
    const r = new Ctor();
    r.lang = 'ru-RU';
    r.interimResults = true;
    r.continuous = false;
    const prefix = before.trim() === '' ? '' : `${before.trimEnd()} `;
    r.onresult = (event) => {
      let said = '';
      for (let i = 0; i < event.results.length; i += 1) said += event.results[i]?.[0].transcript ?? '';
      const text = said.trim();
      onText(prefix + (text ? text.charAt(0).toUpperCase() + text.slice(1) : ''));
    };
    r.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed')
        setError('Нет доступа к микрофону. Разрешите его в настройках браузера для этого сайта.');
      else if (event.error === 'network') setError('Распознавание речи не работает без интернета.');
      else if (event.error !== 'no-speech' && event.error !== 'aborted')
        setError('Не получилось распознать речь.');
    };
    r.onend = () => setListening(false);
    rec.current = r;
    try {
      r.start();
      navigator.vibrate?.(8);
      setListening(true);
    } catch {
      setListening(false);
    }
  }

  return {
    listening,
    error,
    start,
    stop: () => rec.current?.stop(),
    clearError: () => setError(''),
  };
}
