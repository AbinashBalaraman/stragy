import type { Message, SessionInfo, ToolPart } from './client';

export type ToolState = {
  id: string;
  name: string;
  status: 'called' | 'running' | 'success' | 'failed' | 'pending';
  input?: unknown;
  output?: unknown;
  error?: string;
};

export type ViewMessage = {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  imageUris: string[];
  tools: ToolState[];
  /** Epoch milliseconds from the OpenCode message, when present. */
  time?: number;
  /** Frozen partial text after the reader pressed Stop. */
  stopped?: boolean;
};

/** Hide the transport instructions the UI adds from the user's own bubble. */
function withoutPromptScaffolding(text: string): string {
  return text
    .replace(/^Reply in (?:English|Tamil \(தமிழ்\))\.(?: Keep tickers[^\n]*)?\n\n/, '')
    .replace(/\n\nThis is a spoken turn: answer in at most two short sentences\.\s*$/, '')
    .trim();
}

/**
 * Normalize an image reference to something an <img> can load.
 * Raw base64 is NOT a URL: JPEG base64 starts with "/9j/", so a naive
 * startsWith('/') check turns every stored JPEG into a broken relative
 * request (GET /9j/4AAQ...). Only short, route-like paths pass through.
 */
export function normalizeImageUri(uri: string, mime?: string): string {
  if (uri.startsWith('data:') || uri.startsWith('blob:')) return uri;
  const isRoute = uri.startsWith('/') && uri.length < 512
    && (/^\/(api|opencode|assets|tts)\//.test(uri) || /\.[a-z0-9]{2,5}$/i.test(uri));
  if (isRoute) return uri;
  return `data:${mime || 'image/png'};base64,${uri}`;
}

/** Never print "[object Object]": objects become readable JSON, not a String() cast. */
function safeText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

/* Models narrate their process ("Let me check…", "I'll search…") before the
 * answer. The transcript is the product, so drop that scaffolding — but keep
 * short real answers and any sentence that carries figures. */
const EN_BASE_VERB = String.raw`(?:check|look(?:\s+(?:up|into|at|for))?|search(?:\s+for)?|find|fetch|get|retrieve|scan|pull(?:\s+up)?|gather|collect|query|verify|validate|examine|inspect|review|analy[sz]e|compute|calculate|run|build|prepare|compile|summari[sz]e|compare|take\s+a\s+look|help|show|walk\s+you\s+through|outline|provide|give\s+you|start|begin|think|see|confirm|figure\s+out|determine|assess|evaluate|retry|try(?:\s+to|\s+again)?|set(?:\s+(?:this|it|that))?\s+up|request|re-?call)`;
const EN_ING_VERB = String.raw`(?:checking|looking\s+(?:up|into|for)|searching(?:\s+for)?|finding|fetching|getting|retrieving|scanning|pulling(?:\s+up)?|gathering|collecting|querying|verifying|validating|computing|calculating|running|building|preparing|compiling)`;

const EN_NARRATION_START = new RegExp(
  '^'
  + String.raw`(?:(?:ok(?:ay)?|sure|certainly|alright|all right|great|good|perfect|got it|understood|of course|noted|sounds good)\s*[.!?,:;-]*\s*)?`
  + String.raw`(?:(?:now|first|next|then|so|also)\b[,:\s-]*)?`
  + String.raw`(?:(?:let(?:'s| me| us)|i(?:'ll| will| am going to|'m going to|'m| am| need to| have to| should| can|'d)|we(?:'ll| will| need to| should| can|'d))\s+)`
  + String.raw`(?:just\s+|quickly\s+|briefly\s+|also\s+|first\s+|now\s+|go ahead and\s+)?`
  + String.raw`(?:need to\s+|have to\s+|want to\s+|plan to\s+|intend to\s+)?`
  + `(?:${EN_BASE_VERB})\\b`,
  'i',
);

const EN_BARE_NARRATION_START = new RegExp(
  '^'
  + String.raw`(?:(?:ok(?:ay)?|sure|certainly|alright|all right|great|good|perfect|got it|understood|of course|noted|sounds good)\s*[.!?,:;-]*\s*)?`
  + String.raw`(?:(?:now|first|next|then|so|also)\b[,:\s-]*)?`
  + String.raw`(?:${EN_ING_VERB}|one moment|just a moment|please wait|hang on|hold on|working on it|i['’]m on it|give me a moment|bear with me)\b`,
  'i',
);

/** "Now I check…" (present-tense process), without treating "I think…" as narration. */
const EN_SEQUENCE_PRESENT_START = new RegExp(
  String.raw`^(?:now|first|next|then|so|also)\b[,:\s-]*(?:i|we)\s+`
  + String.raw`(?:just\s+|quickly\s+|briefly\s+)?(?:check|look(?:\s+(?:up|into|at|for))?|search(?:\s+for)?|find|fetch|get|retrieve|scan|pull(?:\s+up)?|gather|collect|query|verify|validate|examine|inspect|review|analy[sz]e|compute|calculate|run|build|prepare|compile|summari[sz]e|compare|retry|try\s+again)\b`,
  'i',
);

/** A message that is only an unfinished lead-in ("Let me…", "Now I…"). */
const INCOMPLETE_NARRATION_RE = /^(?:let(?:'s| me| us)|i(?:'ll| will| am|'m)|we(?:'ll| will))\s*[.…]*$|^(?:now|first|next|then|so|also)\b[,:\s-]+(?:i(?:'ll| will| am|'m)?|we(?:'ll| will)?)\s*[.…]*$/i;

/** Status preambles that are narration even though they name no action verb:
 *  "I have the names, now I need the prices." */
const EN_STATE_NARRATION_START = new RegExp(
  '^'
  + String.raw`(?:(?:ok(?:ay)?|sure|certainly|alright|all right|great|good|perfect|got it|understood|of course|noted|sounds good)\s*[.!?,:;-]*\s*)?`
  + String.raw`(?:(?:now|first|next|then|so|also)\b[,:\s-]*)?`
  + String.raw`(?:i|we)\s+(?:need|have|want|plan|intend)\b`,
  'i',
);

const FILLER_RE = /^(?:ok(?:ay)?|sure(?: thing)?|certainly|alright|all right|great|good|perfect|got it|understood|of course|noted|sounds good|nice|awesome|excellent)[.!,\s\-–—]*$/i;

const STREAM_PREFIX_RE = /^(?:(?:ok(?:ay)?|sure|certainly|alright|all right|great|good|perfect|got it|understood|of course|noted|sounds good)\b[,:;\s.!-]*)?(?:(?:now|first|next|then|so|also)\b[,:\s-]*)?(?:(?:let(?:'s| me| us)?|i(?:'ll| will| am|'m| need to| have to| should| can|'d)?|we(?:'ll| will| need to| should| can|'d)?)\b|checking|looking|searching|finding|fetching|getting|retrieving|scanning|pulling|gathering|collecting|querying|verifying|validating|computing|calculating|running|building|preparing|compiling|one moment|just a moment|please wait|hang on|hold on|working on|i['’]m on it|give me a moment|bear with me)/i;

const OTHER_NARRATION_RE = new RegExp([
  // Tamil first-person process verbs and wait phrases.
  'கண்டுபிடிக்கிறேன்', 'பெறுகிறேன்', 'தேடுகிறேன்', 'பார்க்கிறேன்', 'சரிபார்க்கிறேன்', 'பெற்று வருகிறேன்', 'தேடப் போகிறேன்',
  'பார்க்கப் போகிறேன்', 'சரிபார்க்கப் போகிறேன்', 'சேகரிக்கிறேன்', 'எடுக்கிறேன்', 'இயக்குகிறேன்', 'கணக்கிடுகிறேன்', 'ஆராய்கிறேன்',
  'காட்டுகிறேன்', 'விளக்குகிறேன்', 'தொடங்குகிறேன்', 'தயார் செய்கிறேன்', 'பகுப்பாய்வு செய்கிறேன்', 'ஒரு நிமிடம்', 'காத்திருங்கள்',
  // Hindi first-person process verbs and wait phrases.
  'ढूंढ रहा', 'ढूँढ रहा', 'खोज रहा', 'देख रहा', 'चेक कर रहा', 'प्राप्त कर रहा', 'लोड कर रहा', 'निकाल रहा', 'विश्लेषण कर रहा',
  'गणना कर रहा', 'चला रहा', 'बना रहा', 'तैयार कर रहा', 'जाँच कर रहा', 'मैं देखता हूँ', 'मैं देखता हूं', 'मैं जाँच करूँगा',
  'एक क्षण', 'कृपया प्रतीक्षा करें',
].join('|'));

/** Lists, tables, headings and code are answer structure, never narration. */
function looksStructural(block: string): boolean {
  return /(^|\n)\s*(?:#{1,6}\s|```|~~~|>|\||[-*+]\s+\S|\d+[.)]\s+\S)/.test(block);
}

function sentenceHasEnd(sentence: string): boolean {
  return /[.!?।]["')\]]?$/.test(sentence.trim());
}

function isNarrationSentence(sentence: string, streaming: boolean): boolean {
  const t = sentence.trim();
  if (!t) return true;
  if (t.length > 320) return false;
  if (OTHER_NARRATION_RE.test(t)) return true;
  if (INCOMPLETE_NARRATION_RE.test(t)) return true;

  const lead = EN_NARRATION_START.exec(t);
  const sequence = lead ? null : EN_SEQUENCE_PRESENT_START.exec(t);
  const bare = lead || sequence ? null : EN_BARE_NARRATION_START.exec(t);
  const state = lead || sequence || bare ? null : EN_STATE_NARRATION_START.exec(t);
  const match = lead ?? sequence ?? bare ?? state;
  if (!match) return false;

  const rest = t.slice(match[0].length).replace(/^[\s,;:–—-]+/, '').trim();
  // "Looking at the data, the top gainer is INFY" is an answer intro, not a
  // status line. Keep a comma-led participle when real content follows it.
  if (bare && /,/.test(rest) && (rest.split(/\s+/).length > 6 || /\d/.test(rest))) return false;
  // A real result figure (price, percentage, decimal) means this sentence
  // carries the answer. Counts and entity numbers ("NIFTY 50", "22 Nov",
  // "top 3") are not enough: "Let me get the NIFTY 50 level" is still a plan.
  const hasFigures = /[₹$€£%]/.test(rest) || /\d+[.,]\d+/.test(rest);
  if (sentenceHasEnd(t)) {
    // "I'll check INFY at ₹1,103." carries the answer; do not erase it.
    return !(rest && hasFigures);
  }
  if (streaming) return true;
  // A fragment without a full stop is narration only when little is left
  // after the lead-in. This keeps "Let me check the data INFY is ..." safe.
  return rest.length === 0 || (rest.split(/\s+/).length <= 4 && !hasFigures);
}

function hideStreamingPrefix(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length <= 2 && (STREAM_PREFIX_RE.test(t) || FILLER_RE.test(t));
}

/** Cheap gate so ordinary answer text skips the paragraph scan on every delta. */
const NARRATION_HEAD_RE = /^(?:ok|sure|certainly|alright|all right|great|good|perfect|got it|understood|of course|noted|sounds good|nice|awesome|excellent|now|first|next|then|so|also|let|i(?:$|['’ ])|we(?:$|['’ ])|checking|looking|searching|finding|fetching|getting|retrieving|scanning|pulling|gathering|collecting|querying|verifying|validating|computing|calculating|running|building|preparing|compiling|one moment|just a moment|please wait|hang on|hold on|working on|give me|bear with)/i;
/** A cue anywhere still means the leading blocks deserve a scan. The first
 *  paragraph can be a tool-status line while the narration follows it. */
const NARRATION_ANY_RE = /\b(?:let me|let['’]s|i['’]ll|i will|i am going to|i['’]m going to|now i|first[,]? (?:let me|i)|next[,]? (?:let me|i)|checking|looking up|searching|fetching|retrieving|scanning|pulling up|need to|have to|i (?:need|have|want|plan|intend)|one moment|please wait|hang on|hold on|working on)\b/i;
const OTHER_SCRIPT_RE = /[\u0B80-\u0BFF\u0900-\u097F]/;

/** Some models wrap chain-of-thought in the text stream; the UI must never
 *  paint it as an answer. */
function withoutThinkingBlocks(text: string): string {
  return text
    .replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, '')
    .replace(/<\/?think(?:ing)?>/gi, '');
}

/** A short tool-failure status wrapped in retry narration is process noise. */
function isProcessStatusBlock(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 220) return false;
  return /\b(?:job|tool|call|request|scan|fetch|attempt|snapshot|quote|cache)\b/i.test(t)
    && /\b(?:fail(?:ed|ure)?|error(?:ed)?|timed out|crash(?:ed)?|retry|retrying|queue full)\b/i.test(t)
    && !/[₹$€£%]|\d+[.,]\d+/.test(t);
}

/**
 * Remove leading process narration from an assistant turn. Returns an empty
 * string when the whole message is narration, so the caller can drop it.
 *
 * `streaming` is deliberately more aggressive: partial sentences have no
 * punctuation yet, and a live overlay must never flash "Let me search…".
 */
export function stripLeadingNarration(text: string, streaming = false): string {
  const trimmed = withoutThinkingBlocks(text).trim();
  if (!trimmed) return '';
  // Only the opening of a message can be leading narration. Scanning the
  // whole answer on every streaming token made long replies do needless work.
  const head = trimmed.slice(0, 600);
  if (!NARRATION_HEAD_RE.test(head) && !NARRATION_ANY_RE.test(head) && !OTHER_SCRIPT_RE.test(head)) return trimmed;
  const paragraphs = trimmed.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  const kept: string[] = [];
  let contentSeen = false;
  let narrationRemoved = false;
  let changed = false;

  for (let p = 0; p < paragraphs.length; p++) {
    const block = paragraphs[p];
    if (contentSeen) { kept.push(block); continue; }
    if (looksStructural(block)) { kept.push(block); contentSeen = true; continue; }

    const hasMoreParagraphs = p < paragraphs.length - 1;
    const sentences = block.split(/(?<=[.!?।])\s+|\n+|(?<=[A-Za-z]{2}[.!?])(?=[A-Z])/).map((sentence) => sentence.trim()).filter(Boolean);
    const remainder: string[] = [];
    let blockContent = false;
    let blockNarration = false;

    for (let i = 0; i < sentences.length; i++) {
      const sentence = sentences[i];
      const narration = isNarrationSentence(sentence, streaming);
      if (blockContent) {
        if (narration) { blockNarration = true; narrationRemoved = true; }
        remainder.push(sentence);
        continue;
      }
      if (FILLER_RE.test(sentence)) {
        const hasMoreSentences = i < sentences.length - 1;
        if (hasMoreSentences || hasMoreParagraphs || narrationRemoved || streaming) {
          changed = true;
          continue;
        }
        remainder.push(sentence);
        blockContent = true;
        continue;
      }
      if (narration) {
        blockNarration = true;
        narrationRemoved = true;
        changed = true;
        continue;
      }
      remainder.push(sentence);
      blockContent = true;
    }

    const blockText = remainder.join(' ').trim();
    // "The quote job failed. Let me retry it." is a status log, not an answer.
    if (blockText && blockNarration && isProcessStatusBlock(blockText)) {
      narrationRemoved = true;
      changed = true;
      continue;
    }
    if (blockText) {
      kept.push(blockText);
      contentSeen = true;
    }
  }

  if (!contentSeen) {
    if (narrationRemoved || streaming) return '';
    return trimmed;
  }

  const result = changed ? kept.join('\n\n').trim() : trimmed;
  if (!result) return narrationRemoved || streaming ? '' : trimmed;
  return streaming && hideStreamingPrefix(result) ? '' : result;
}

/** Streaming overlay: same rules, but never show an unfinished narration lead. */
export function cleanStreamingNarration(text: string): string {
  return stripLeadingNarration(text, true);
}

/** OpenCode tool parts carry results in state.content[].text, not state.output. */
function toolOutput(st: Record<string, unknown> | undefined): unknown {
  if (!st) return undefined;
  if (st.output != null) return st.output;
  if (Array.isArray(st.content)) {
    const texts = (st.content as Array<Record<string, unknown>>)
      .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text as string);
    if (texts.length) return texts.join('\n');
  }
  return undefined;
}

/** Derive a flat, renderable message list from OpenCode message parts. */
export function deriveMessages(messages: Message[]): ViewMessage[] {
  const list = messages
    .filter((m) => m.type === 'user' || m.type === 'assistant')
    .map((m) => {
      const imageUris: string[] = [];
      const tools: ToolState[] = [];
      let text = m.text || m.metadata?.displayText || '';

      const parts = m.content || [];
      const texts: string[] = [];
      for (const part of parts) {
        const p = part as Record<string, unknown>;
        switch (p.type) {
          case 'text':
            if (typeof p.text === 'string') texts.push(p.text);
            break;
          case 'file': {
            const uri = (p.uri as string) || (p.data as string);
            if (uri) imageUris.push(normalizeImageUri(uri, p.mime as string | undefined));
            break;
          }
          case 'tool': {
            const st = p.state as Record<string, unknown> | undefined;
            const raw = String(st?.status || 'pending').toLowerCase();
            // OpenCode uses "completed"; the plan/UI vocabulary uses "success".
            const status: ToolState['status'] =
              raw === 'completed' || raw === 'success' ? 'success'
              : raw === 'failed' || raw === 'error' ? 'failed'
              : raw === 'running' || raw === 'in_progress' || raw === 'called' ? 'running'
              : 'pending';
            tools.push({
              id: String(p.id || p.name || 'tool'),
              name: String(p.name || 'tool'),
              status,
              input: st?.input,
              output: toolOutput(st),
              error: st?.error ? safeText(st.error) : undefined,
            });
            break;
          }
          case 'reasoning':
            break;
          default:
            break;
        }
      }
      if (texts.length) text = texts.join('\n');
      // user messages carry files separately from content
      for (const f of m.files || []) {
        const uri = f.uri || f.data;
        if (uri) imageUris.push(normalizeImageUri(uri, f.mime));
      }
      return {
        id: m.id,
        role: m.type === 'user' ? 'user' as const : 'assistant' as const,
        text: m.type === 'user' ? withoutPromptScaffolding(text) : stripLeadingNarration(text),
        imageUris,
        tools,
        time: m.time?.created,
      };
    });
  // OpenCode returns newest-first; the transcript is chronological.
  list.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  // One turn is one answer. The gate emits a separate assistant message per tool
  // step; rendering each as its own card turned a single reply into a log of
  // fragments with repeated clocks and action rows. Merge consecutive assistant
  // messages, keeping the last clock (when the turn finished).
  const merged: ViewMessage[] = [];
  for (const m of list) {
    const prev = merged[merged.length - 1];
    if (m.role === 'assistant' && prev?.role === 'assistant') {
      prev.text = stripLeadingNarration([prev.text, m.text].filter((part) => part.trim()).join('\n\n'));
      prev.tools = [...prev.tools, ...m.tools];
      prev.imageUris = [...prev.imageUris, ...m.imageUris];
      if (m.time) prev.time = m.time;
      continue;
    }
    merged.push({ ...m, tools: [...m.tools], imageUris: [...m.imageUris] });
  }
  for (const m of merged) {
    if (m.role === 'assistant') m.text = stripLeadingNarration(m.text);
  }
  // A turn made only of narration has nothing to render. Tool-only turns stay:
  // the timeline is the honest record of what ran.
  return merged.filter((m) => m.role !== 'assistant'
    || m.text.trim() !== ''
    || m.tools.length > 0
    || m.imageUris.length > 0);
}

/**
 * Structural equality for the polling refresh. The watchdog re-fetches every
 * second while a turn runs; identical data must not re-render the transcript
 * (and re-run the scroll effect).
 */
export function sameViewMessages(a: ViewMessage[], b: ViewMessage[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || x.role !== y.role || x.text !== y.text || x.time !== y.time) return false;
    if (x.imageUris.length !== y.imageUris.length) return false;
    for (let k = 0; k < x.imageUris.length; k++) {
      if (x.imageUris[k] !== y.imageUris[k]) return false;
    }
    if (x.tools.length !== y.tools.length) return false;
    for (let k = 0; k < x.tools.length; k++) {
      const tx = x.tools[k];
      const ty = y.tools[k];
      // Outputs are large and only change alongside a status transition.
      if (tx.id !== ty.id || tx.name !== ty.name || tx.status !== ty.status || tx.error !== ty.error) return false;
    }
  }
  return true;
}

/** Merge an SSE tool event into an existing message list without duplicates. */
export function upsertTool(messages: ViewMessage[], toolId: string, patch: Partial<ToolState>): ViewMessage[] {
  let touched = false;
  const next = messages.map((m) => {
    const idx = m.tools.findIndex((t) => t.id === toolId);
    if (idx < 0) return m;
    touched = true;
    const tools = m.tools.slice();
    tools[idx] = { ...tools[idx], ...patch };
    return { ...m, tools };
  });
  return touched ? next : messages;
}

/**
 * Fold SSE text into the transcript row it belongs to without duplicating the
 * overlap. The old append of "row text + full live text" doubled a paragraph
 * during tool turns and then collapsed ~450px when the turn settled.
 */
export function mergeLiveText(existing: string, live: string): string {
  const a = existing.trimEnd();
  const b = live.trim();
  if (!a) return b;
  if (!b) return a;
  if (b.startsWith(a)) return b;
  if (a.startsWith(b)) return a;
  if (a.slice(0, 80) === b.slice(0, 80)) return a.length >= b.length ? a : b;
  const max = Math.min(a.length, b.length, 600);
  for (let k = max; k >= 24; k--) {
    if (a.endsWith(b.slice(0, k))) return a + b.slice(k);
  }
  return `${a}\n\n${b}`;
}

/** Answer text can live in `text` or in content text parts (OpenCode v2). */
function messageText(message: Message): string {
  if ((message.text || '').trim()) return message.text || '';
  const parts = message.content || [];
  return parts
    .filter((part) => (part as { type?: string }).type === 'text')
    .map((part) => String((part as { text?: string }).text || ''))
    .join('\n');
}

/**
 * A stopped turn can leave a question with no answer in the transcript. Say so
 * instead of showing an empty thread; ignore it once the reader asks something
 * newer or a real answer landed.
 */
export function turnInterrupted(messages: Message[]): boolean {
  const idle = messages
    .filter((m) => m.type === 'idle' && typeof m.time?.created === 'number')
    .sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
    .at(-1);
  if (idle?.outcome !== 'interrupted') return false;
  const idleAt = idle.time?.created ?? 0;
  if (messages.some((m) => m.type === 'user' && (m.time?.created ?? 0) > idleAt)) return false;
  const lastUserAt = Math.max(0, ...messages
    .filter((m) => m.type === 'user')
    .map((m) => m.time?.created ?? 0));
  // Any arrived text means the desk did answer something; the "before it
  // answered" note would be false even for a short or partial reply.
  const answered = messages.some((m) => m.type === 'assistant'
    && messageText(m).trim().length > 0 && (m.time?.created ?? 0) >= lastUserAt);
  return !answered;
}

/** The latest turn failure is displayable only if no answer text landed after it. */
export function turnFailureFrom(messages: Message[]): { message: string; at: number } | null {
  const failed = messages
    .filter((m) => m.type === 'idle' && m.outcome === 'failed')
    .sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
    .at(-1);
  if (!failed) return null;
  const at = failed.time?.created ?? 0;
  const latestUserAt = Math.max(0, ...messages
    .filter((m) => m.type === 'user')
    .map((m) => m.time?.created ?? 0));
  // A failure before the latest question is history; only the current turn
  // gets a banner.
  if (latestUserAt > at) return null;
  const answeredLater = messages.some((m) => m.type === 'assistant'
    && messageText(m).trim().length > 0 && (m.time?.created ?? 0) > at);
  if (answeredLater) return null;
  const raw = failed.error;
  const detail = typeof raw === 'string' ? raw : raw?.message;
  return { message: detail?.trim() || 'The model did not return an answer.', at };
}

export function sortSessions(sessions: SessionInfo[]): SessionInfo[] {
  return sessions.slice().sort((a, b) => (b.time?.updated || 0) - (a.time?.updated || 0));
}

export function toolTitle(tool: ToolState): string {
  return tool.name.replace(/_/g, ' ');
}

export function toolOutputPreview(output: unknown): string {
  if (output == null) return '';
  if (typeof output === 'string') return output;
  try { return JSON.stringify(output); } catch { return String(output); }
}

/** Tool output arrives as an object or as JSON text (OpenCode content parts). */
export function parseToolOutput(output: unknown): Record<string, unknown> | null {
  if (output && typeof output === 'object' && !Array.isArray(output)) return output as Record<string, unknown>;
  if (typeof output === 'string') {
    const trimmed = output.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      } catch { /* not JSON */ }
    }
  }
  return null;
}

export type ApprovalRequest = { approvalId: string; title: string; summary: string[] };

/** Detect a gated run_backtest result so the chat can offer a real approval card. */
export function approvalFromTool(tool: ToolState): ApprovalRequest | null {
  const out = parseToolOutput(tool.output);
  if (!out || out.status !== 'approval_required' || typeof out.approvalId !== 'string') return null;
  const approval = (out.approval && typeof out.approval === 'object' ? out.approval : {}) as Record<string, unknown>;
  const rawSummary = Array.isArray(out.assumptions) ? out.assumptions : Array.isArray(approval.summary) ? approval.summary : [];
  const summary = rawSummary.filter((line): line is string => typeof line === 'string');
  return {
    approvalId: out.approvalId,
    title: typeof approval.title === 'string' ? approval.title : 'Operator approval required',
    summary,
  };
}

/**
 * One quiet human line per tool call. The transcript — not the raw JSON — is
 * the product; details stay one click away.
 */
export function toolSummary(tool: ToolState): string {
  if (tool.status === 'failed') return (tool.error || 'failed').split('\n')[0].slice(0, 140);
  if (tool.status !== 'success') return 'working…';
  const out = parseToolOutput(tool.output);
  if (!out) {
    if (typeof tool.output === 'string' && tool.output.trim()) return tool.output.trim().split('\n')[0].slice(0, 140);
    return 'done';
  }
  const status = typeof out.status === 'string' ? out.status : '';
  if (status === 'approval_required') return 'awaiting your approval';
  if (status === 'failed' || out.success === false) {
    const err = (out.error && typeof out.error === 'object' ? out.error : {}) as Record<string, unknown>;
    const message = typeof err.message === 'string' ? err.message : typeof out.code === 'string' ? out.code : 'failed';
    return message.split('\n')[0].slice(0, 140);
  }
  const stats = (out.stats && typeof out.stats === 'object' ? out.stats : out) as Record<string, unknown>;
  if (typeof stats.symbols === 'number' && typeof stats.lastDate === 'string') return `${stats.symbols} symbols · EOD ${stats.lastDate}`;
  if (Array.isArray(out.matches)) {
    const evaluated = typeof out.evaluated === 'number' ? ` of ${out.evaluated}` : '';
    return `${out.matches.length} match${out.matches.length === 1 ? '' : 'es'}${evaluated}`;
  }
  if (typeof out.valid === 'boolean') return out.valid ? 'validated' : 'invalid — see details';
  if (status === 'queued' && typeof out.jobId === 'string') return `job ${out.jobId.slice(0, 14)} queued`;
  if (typeof out.jobId === 'string' && status) return `job ${status}`;
  if (Array.isArray(out.results)) return `${out.results.length} result${out.results.length === 1 ? '' : 's'}`;
  if (Array.isArray(out.rows)) return `${out.rows.length} rows`;
  const facts: string[] = [];
  for (const [key, value] of Object.entries(out)) {
    if (facts.length >= 3) break;
    if (typeof value === 'string' && value.length <= 40) facts.push(`${key}: ${value}`);
    else if (typeof value === 'number' || typeof value === 'boolean') facts.push(`${key}: ${value}`);
  }
  return facts.length ? facts.join(' · ').slice(0, 140) : 'done';
}

export type { ToolPart };
