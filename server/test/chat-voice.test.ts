import { describe, expect, it } from 'vitest';
import { classifyAttachment } from '../src/chat/service.ts';

const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]);
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A ', 'latin1')]);

describe('voice messages', () => {
  it('a recording from the browser is audio, though WebM and MP4 look like video inside', () => {
    expect(classifyAttachment('Голосовое-2026-12-07.weba', webm)).toEqual({
      kind: 'audio',
      mime: 'audio/webm',
    });
    expect(classifyAttachment('Голосовое-2026-12-07.m4a', mp4)).toEqual({ kind: 'audio', mime: 'audio/mp4' });
  });

  it('a real video stays a video', () => {
    expect(classifyAttachment('clip.webm', webm).kind).toBe('video');
    expect(classifyAttachment('clip.mp4', mp4).kind).toBe('video');
  });
});
