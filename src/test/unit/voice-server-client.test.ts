// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerVoice } from '../../frontend/voice/server';
import { recognitionLang } from '../../frontend/voice/speech';

/**
 * The custom frontend's server fallback is the only path that sends audio to
 * /api/v2/voice/transcribe. Its language tag decides which local Whisper model
 * runs, so it must travel with the clip (Tamil was transcribed as English when
 * the field was omitted).
 */
class FakeRecorder {
  static last: FakeRecorder | null = null;
  static isTypeSupported = () => true;
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_stream: unknown, options?: { mimeType?: string }) {
    if (options?.mimeType) this.mimeType = options.mimeType;
    FakeRecorder.last = this;
  }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.onstop?.(); }
  chunk() { this.ondataavailable?.({ data: new Blob(['voice'], { type: this.mimeType }) }); }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('server voice fallback', () => {
  it('sends the selected Tamil language with the recorded clip', async () => {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
    });
    const sent: Array<{ url: string; body?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/api/v2/voice/status')) {
        return new Response(JSON.stringify({ configured: true, model: 'faster-whisper-local' }), { status: 200 });
      }
      sent.push({ url: String(url), body: String(init?.body) });
      return new Response(JSON.stringify({ text: 'இன்று சந்தை உயர்வில் முடிந்தது' }), { status: 200 });
    }));

    const voice = new ServerVoice();
    const onTranscript = vi.fn();
    await voice.start({ sessionId: '', lang: 'ta', onTranscript, onState: vi.fn() });
    FakeRecorder.last!.chunk();
    voice.stop();

    await vi.waitFor(() => expect(onTranscript).toHaveBeenCalledWith('இன்று சந்தை உயர்வில் முடிந்தது', true));
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain('/api/v2/voice/transcribe');
    expect(JSON.parse(sent[0].body!)).toMatchObject({ format: 'webm', lang: 'ta' });
    expect(JSON.parse(sent[0].body!).audio).toMatch(/^data:audio\/webm(;[^,;]+)?;base64,/);
    voice.dispose();
  });

  it('asks the browser recognizer for the Tamil locale', () => {
    expect(recognitionLang('ta')).toBe('ta-IN');
    expect(recognitionLang('en')).toBe('en-IN');
  });
});
