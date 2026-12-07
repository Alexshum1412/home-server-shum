/**
 * A voice message: the browser's own recorder (MediaRecorder), no plug-ins. Chrome and Android record Opus in WebM,
 * Safari and iPhone record AAC in MP4; the file name tells the server it is a voice message (.weba / .m4a),
 * because by content alone a WebM or MP4 file looks like a video.
 */
import { useEffect, useRef, useState } from 'preact/hooks';

export const VOICE_MAX_SECONDS = 300;

export type VoiceState =
  | { phase: 'idle' }
  | { phase: 'recording'; seconds: number }
  | { phase: 'denied'; message: string };

function pickType(): { mime: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const [mime, ext] of [
    ['audio/webm;codecs=opus', 'weba'],
    ['audio/webm', 'weba'],
    ['audio/mp4', 'm4a'],
    ['audio/ogg;codecs=opus', 'ogg'],
  ] as const) {
    if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  }
  return null;
}

export const voiceSupported = (): boolean =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && pickType() !== null;

export function useVoiceRecorder(onDone: (file: File) => void) {
  const [state, setState] = useState<VoiceState>({ phase: 'idle' });
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const keep = useRef(true);
  const timer = useRef(0);
  const started = useRef(0);

  const stopTracks = () => {
    for (const track of recorder.current?.stream.getTracks() ?? []) track.stop();
    clearInterval(timer.current);
  };

  useEffect(
    () => () => {
      keep.current = false;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      stopTracks();
    },
    [],
  );

  async function start() {
    const type = pickType();
    if (!type) {
      setState({ phase: 'denied', message: 'Этот браузер не умеет записывать голос.' });
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      setState({
        phase: 'denied',
        message: 'Нет доступа к микрофону. Разрешите его в настройках браузера для этого сайта.',
      });
      return;
    }
    chunks.current = [];
    keep.current = true;
    const rec = new MediaRecorder(stream, { mimeType: type.mime, audioBitsPerSecond: 32_000 });
    rec.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.current.push(event.data);
    };
    rec.onstop = () => {
      stopTracks();
      setState({ phase: 'idle' });
      const seconds = (Date.now() - started.current) / 1000;
      if (!keep.current || seconds < 0.7 || chunks.current.length === 0) return;
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const blob = new Blob(chunks.current, { type: type.mime.split(';')[0] });
      onDone(new File([blob], `Голосовое-${stamp}.${type.ext}`, { type: blob.type }));
    };
    recorder.current = rec;
    started.current = Date.now();
    rec.start(1000);
    navigator.vibrate?.(10);
    setState({ phase: 'recording', seconds: 0 });
    timer.current = window.setInterval(() => {
      const seconds = Math.floor((Date.now() - started.current) / 1000);
      if (seconds >= VOICE_MAX_SECONDS) finish(true);
      else setState({ phase: 'recording', seconds });
    }, 250);
  }

  function finish(send: boolean) {
    keep.current = send;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    else stopTracks();
  }

  return {
    state,
    start,
    send: () => finish(true),
    cancel: () => finish(false),
    dismiss: () => setState({ phase: 'idle' }),
  };
}

export const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
