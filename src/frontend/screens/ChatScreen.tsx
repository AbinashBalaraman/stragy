import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowDown, MessageSquarePlus, PanelLeft, Search, Trash2, X } from 'lucide-react';
import { opencode, type Message, type ModelRef, type SessionInfo } from '../opencode/client';
import { baseTitle, provisionalTitle } from '../sessionTitle';
import { groupSessions } from '../sessionGroups';
import { formatDaySeparator, formatMessageTime, marketDayIndex } from '../timeLabel';
import { EventBridge } from '../opencode/events';
import {
  cleanStreamingNarration, deriveMessages, mergeLiveText, sameViewMessages, sortSessions,
  turnFailureFrom, turnInterrupted, type ViewMessage,
} from '../opencode/sessionStore';
import { useLang, readSessionLang } from '../lang';
import { t, prefixedPrompt } from '../i18n';
import { friendlyError } from '../errors';
import { Composer, type Attachment } from '../components/Composer';
import { ImageCard } from '../components/ImageCard';
import { AnswerCard } from '../components/AnswerCard';
import { useVoiceController } from '../voice/useVoiceController';
import { useLiveVoice } from '../voice/useLiveVoice';

type Option = { value: string; label: string };

type Props = {
  session: SessionInfo | null;
  sessions: SessionInfo[];
  onSessionCreated: (session: SessionInfo) => void;
  onSessionUpdated?: (session: SessionInfo) => void;
  onNewChat: () => void;
  onOpenSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  models: Option[];
  agents: Option[];
  commands: Option[];
  lang: 'en' | 'ta';
  onLangChange: (lang: 'en' | 'ta') => void;
  events: EventBridge | null;
  initialPrompt?: string | null;
  onInitialPromptConsumed?: () => void;
};

type Queued = { text: string; attachments: Attachment[]; sessionId: string | null };
type Stopped = { sessionId: string; id: string; text: string; at: number };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function ChatScreen({
  session, sessions, onSessionCreated, onSessionUpdated, onNewChat, onOpenSession, onDeleteSession,
  models, agents, commands, lang, onLangChange, events, initialPrompt, onInitialPromptConsumed,
}: Props) {
  const { setLang } = useLang();
  const [messages, setMessages] = useState<ViewMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [busyStartedAt, setBusyStartedAt] = useState(0);
  const [busySeconds, setBusySeconds] = useState(0);
  const [error, setError] = useState('');
  const [turnFailure, setTurnFailure] = useState<{ message: string; at: number } | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const [stopped, setStopped] = useState<Stopped | null>(null);
  const [queued, setQueued] = useState<Queued | null>(null);
  const [selectedModel, setSelectedModel] = useState(models[0]?.value || '');
  const [selectedAgent] = useState('stragy');
  const [selectedCommand, setSelectedCommand] = useState('');
  const [showJump, setShowJump] = useState(false);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [focusedSessionId, setFocusedSessionId] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollRaf = useRef(0);
  const turnRef = useRef(0);
  const voiceTurnRef = useRef(false);
  const idleAtRef = useRef(0);
  const sessionRef = useRef<SessionInfo | null>(session);
  sessionRef.current = session;
  const busyRef = useRef(false);
  const busySessionIdRef = useRef<string | null>(null);
  const loadSeq = useRef(0);
  const loadTimer = useRef<number | undefined>(undefined);
  const nearBottom = useRef(true);
  const langSessionRef = useRef<string | undefined>(undefined);
  const [streaming, setStreaming] = useState<{ id: string; text: string } | null>(null);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  const [resolvedApprovals, setResolvedApprovals] = useState<Record<string, 'approved' | 'rejected'>>({});
  // A message animates once, when it first appears. Optimistic rows keep their
  // local id when the server transcript lands, so a refetch never replays it.
  const seenIdsRef = useRef<Set<string>>(new Set());
  const hydratedRef = useRef(false);
  const [animatedIds, setAnimatedIds] = useState<Set<string>>(() => new Set());
  const uiIdsRef = useRef<Map<string, string>>(new Map());
  const optimisticRef = useRef<{ id: string; text: string; time: number; imageUris: string[]; sessionId?: string; userCount: number } | null>(null);
  const localSeqRef = useRef(0);
  const messagesSessionRef = useRef<string | undefined>(undefined);
  const queuedRef = useRef<Queued | null>(null);
  const turnFailedRef = useRef(0);
  const dismissedFailureRef = useRef(0);
  const lastPromptRef = useRef<{ text: string; attachments: Attachment[] } | null>(null);
  const sendRef = useRef<(text: string, attachments: Attachment[]) => void>(() => {});
  // SSE deltas and the provisional row must show the same cleaned text as the
  // final transcript; raw narration used to flash while the model was "thinking".
  const cleanedStreaming = useMemo(
    () => (streaming ? cleanStreamingNarration(streaming.text).trim() : ''),
    [streaming?.text],
  );

  // Voice turn: the composer mic drives browser STT; the final transcript is
  // inserted and sent with the language prefix; the reply is spoken via TTS.
  const voice = useVoiceController(lang, {
    onFinalTranscript: (text) => { voiceTurnRef.current = true; setDraft(text); void sendRef.current(text, []); },
  });
  const live = useLiveVoice();

  useEffect(() => {
    if (session?.model) setSelectedModel(`${session.model.providerID}/${session.model.id}`);
  }, [session?.id, session?.model?.id]);

  const loadFor = useCallback(async (id: string): Promise<ViewMessage[]> => {
    const seq = ++loadSeq.current;
    try {
      const raw = await opencode.getMessages(id);
      const list = deriveMessages(raw);
      const failure = turnFailureFrom(raw);
      if (failure) turnFailedRef.current = failure.at;
      const wasInterrupted = turnInterrupted(raw);
      // Reconcile the optimistic prompt row with the server transcript. The
      // local id becomes the stable UI id for that message, so React updates
      // the existing bubble instead of remounting (and replaying) it.
      const pending = optimisticRef.current;
      if (pending && (pending.sessionId == null || pending.sessionId === id)) {
        const epoch = (value?: number): number | null =>
          (typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : null);
        const nearInTime = (m: ViewMessage): boolean => {
          const stamp = epoch(m.time);
          return stamp == null || (stamp >= pending.time - 2 * 60_000 && stamp <= pending.time + 10 * 60_000);
        };
        const userMessages = list.filter((m) => m.role === 'user');
        let match: ViewMessage | undefined;
        // Only look for a new row once the server has stored one more user
        // message than we had locally. This stops a repeated prompt from
        // reconciling against the previous turn's identical text.
        if (userMessages.length > pending.userCount) {
          match = [...userMessages].reverse().find((m) => {
            const serverText = m.text.trim();
            const localText = pending.text.trim();
            return (serverText === localText || (serverText.length > localText.length && serverText.includes(localText)))
              && nearInTime(m);
          });
        }
        if (match) {
          if (!uiIdsRef.current.has(match.id)) uiIdsRef.current.set(match.id, pending.id);
          optimisticRef.current = null;
        } else {
          // Session creation can beat the prompt POST. Keep the local row
          // visible rather than blinking it out on an empty transcript.
          const optimistic: ViewMessage = {
            id: pending.id, role: 'user', text: pending.text,
            imageUris: pending.imageUris, tools: [], time: pending.time,
          };
          const index = list.findIndex((m) => (m.time ?? 0) > pending.time);
          if (index >= 0) list.splice(index, 0, optimistic);
          else list.push(optimistic);
        }
      }
      const keyed = list.map((m) => {
        const localId = uiIdsRef.current.get(m.id);
        return localId ? { ...m, id: localId } : m;
      });
      const idle = raw.find((m) => m.type === 'idle' && typeof m.time?.created === 'number');
      if (idle?.time?.created) idleAtRef.current = Math.max(idleAtRef.current, idle.time.created);
      // A slower older fetch must never overwrite a newer transcript, and a
      // background turn must never paint the thread the reader is looking at.
      const isActive = sessionRef.current?.id === id;
      if (seq === loadSeq.current && isActive) {
        messagesSessionRef.current = id;
        setMessages((prev) => (sameViewMessages(prev, keyed) ? prev : keyed));
        setError('');
        setTurnFailure(failure && failure.at > dismissedFailureRef.current ? failure : null);
        setInterrupted(wasInterrupted);
      }
      return keyed;
    } catch (e) {
      if (seq === loadSeq.current && sessionRef.current?.id === id) setError(friendlyError(e));
      return [];
    }
  }, []);

  const load = useCallback(async (): Promise<ViewMessage[]> => {
    if (!session) { messagesSessionRef.current = undefined; setMessages([]); return []; }
    return loadFor(session.id);
  }, [session?.id, loadFor]);

  useEffect(() => { void load(); }, [load]);
  // A newly opened thread draws its history in place; only later arrivals animate.
  useEffect(() => {
    hydratedRef.current = false;
    setStreaming(null);
    setStopped(null);
    setTurnFailure(null);
    setInterrupted(false);
    setError('');
  }, [session?.id]);

  // SSE reconnect/resume: re-fetch authoritative messages; dedup is by message
  // and tool id, so a replayed event cannot create a duplicate tool card.
  // Text deltas stream into a live overlay and only schedule a throttled
  // re-fetch — one full GET per delta used to flood the gate on long answers.
  useEffect(() => {
    if (!events || !session) return;
    setStreaming(null);
    const scheduleLoad = () => {
      if (loadTimer.current !== undefined) return;
      loadTimer.current = window.setTimeout(() => {
        loadTimer.current = undefined;
        void load();
      }, 600);
    };
    const unsubscribe = events.subscribe((event) => {
      const data = event.data || {};
      const sid = String(data.sessionID || '');
      if (sid && sid !== session.id) return;
      if (event.type === 'session.text.delta') {
        const mid = String(data.assistantMessageID || '');
        const delta = typeof data.delta === 'string' ? data.delta : '';
        if (mid && delta) setStreaming((prev) => (prev && prev.id === mid ? { id: mid, text: prev.text + delta } : { id: mid, text: delta }));
        scheduleLoad();
        return;
      }
      if (event.type === 'session.resumed' || event.type === 'session.idle'
        || event.type === 'session.execution.succeeded' || event.type === 'session.execution.failed'
        || event.type === 'session.execution.interrupted'
        || event.type.startsWith('session.tool.') || event.type.startsWith('session.text.')) {
        // Keep the last streaming text visible until the turn settles. Clearing
      // it here makes the pending dots flash back in while busy is still true
      // and the final transcript has not landed yet.
      if (loadTimer.current !== undefined) { window.clearTimeout(loadTimer.current); loadTimer.current = undefined; }
      void load();
      }
    });
    return () => {
      unsubscribe();
      if (loadTimer.current !== undefined) { window.clearTimeout(loadTimer.current); loadTimer.current = undefined; }
    };
  }, [events, session?.id, load]);

  // Catch a final answer that lands after the prompt POST returns.
  useEffect(() => {
    if (busy || !session) return;
    void load();
  }, [busy, session?.id, load]);

  // Follow the conversation while the reader is at the bottom. A ResizeObserver
  // catches tool rows and detail blocks that grow without a message update —
  // the old text-length dependency let 400+px of new content land below the
  // fold on tool turns.
  useEffect(() => {
    const el = logRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const follow = () => {
      if (!nearBottom.current) return;
      window.cancelAnimationFrame(scrollRaf.current);
      scrollRaf.current = window.requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
    };
    const observer = new ResizeObserver(follow);
    observer.observe(content);
    follow();
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(scrollRaf.current);
    };
  }, [session?.id, messages, cleanedStreaming.length, busy, stopped?.id]);

  useEffect(() => {
    if (!busy) setStreaming(null);
  }, [busy]);

  const currentSessionId = session?.id ?? sessionRef.current?.id ?? null;
  // A turn that has not created its session yet may only own the empty desk;
  // it must never paint "working" over a thread the reader switched to.
  const viewBusy = busy && (busySessionId ? busySessionId === currentSessionId : session == null);
  const busyElsewhere = busy && !viewBusy;

  useEffect(() => {
    if (!viewBusy) { setBusySeconds(0); return; }
    const started = busyStartedAt || Date.now();
    const tick = () => setBusySeconds(Math.max(0, Math.round((Date.now() - started) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [viewBusy, busyStartedAt]);

  const onScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottom.current = distance <= 160;
    setShowJump(distance > 160);
  };

  // Restore the reply language stored for this session when it is opened.
  useEffect(() => {
    if (!session?.id || langSessionRef.current === session.id) return;
    langSessionRef.current = session.id;
    const stored = readSessionLang(lang, session.id);
    if (stored !== lang) onLangChange(stored);
  }, [session?.id]);

  useEffect(() => {
    if (!threadsOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setThreadsOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [threadsOpen]);

  const handleLang = async (next: 'en' | 'ta') => {
    onLangChange(next);
    if (session) {
      setLang(next, session.id);
      try { await opencode.setLanguageInstruction(session.id, next); } catch { /* experimental, non-fatal */ }
    }
  };

  /** Stop the active server turn and return the desk to idle. */
  const stopActiveTurn = useCallback(async (opts?: { keepQueue?: boolean }) => {
    const id = busySessionIdRef.current || sessionRef.current?.id || session?.id;
    turnRef.current++;
    busyRef.current = false;
    if (id) { try { await opencode.interrupt(id); } catch { /* the turn may have already settled */ } }
    if (!opts?.keepQueue) { queuedRef.current = null; setQueued(null); }
    setBusy(false);
    setBusySessionId(null);
    busySessionIdRef.current = null;
    setStreaming(null);
    voice.stopSpeaking();
  }, [session?.id, voice]);

  const stop = async () => {
    const id = sessionRef.current?.id || session?.id;
    if (!id) return;
    // Freeze the already-arrived text. A server transcript fetch can take a
    // beat; blanking the row and then repainting the full answer was the
    // "Stop does nothing" report.
    if (cleanedStreaming) {
      setStopped({ sessionId: id, id: streaming?.id || `stopped-${Date.now()}`, text: cleanedStreaming, at: Date.now() });
    }
    await stopActiveTurn();
    await loadFor(id);
  };

  const send = async (text: string, attachments: Attachment[]) => {
    const targetId = sessionRef.current?.id ?? session?.id ?? null;
    if (busyRef.current) {
      // Same thread: queue exactly one follow-up and show it. Another thread:
      // the reader has clearly moved on, so stop the old turn and take over.
      if (targetId && busySessionIdRef.current === targetId) {
        const next: Queued = { text, attachments, sessionId: targetId };
        queuedRef.current = next;
        setQueued(next);
        return;
      }
      await stopActiveTurn();
    }
    const turn = ++turnRef.current;
    busyRef.current = true;
    setBusy(true);
    setBusySessionId(targetId);
    busySessionIdRef.current = targetId;
    setBusyStartedAt(Date.now());
    setTurnFailure(null);
    setInterrupted(false);
    setStopped(null);
    turnFailedRef.current = 0;
    dismissedFailureRef.current = 0;
    lastPromptRef.current = { text, attachments };
    let localId = '';
    let accepted = false;
    try {
      setError('');
      setDraft('');
      const optimisticText = text || 'Read this chart and describe what you see.';
      const imageUris = attachments.map((a) => a.uri);
      const body: { text: string; files?: Array<{ uri: string; source: { type: 'inline' }; name: string; description: string }> } = {
        text: prefixedPrompt(
          lang,
          voiceTurnRef.current ? `${optimisticText}\n\nThis is a spoken turn: answer in at most two short sentences.` : optimisticText,
        ),
      };
      if (attachments.length) {
        body.files = attachments.map((a) => ({ uri: a.uri, source: { type: 'inline' }, name: a.name, description: 'User-attached chart image' }));
      }
      // Render the user's turn before any network wait. Creating the first
      // session can take seconds under load; the reader must not stare at an
      // empty screen in the meantime. The local id is kept as the UI id when
      // the server transcript lands, so the bubble never remounts.
      const optimisticAt = Date.now();
      localId = `local-${optimisticAt}-${++localSeqRef.current}`;
      const sameSession = messagesSessionRef.current === sessionRef.current?.id;
      optimisticRef.current = {
        id: localId, text: optimisticText, time: optimisticAt,
        imageUris, sessionId: sessionRef.current?.id,
        userCount: sameSession ? messages.filter((m) => m.role === 'user').length : 0,
      };
      const optimistic: ViewMessage = {
        id: localId,
        role: 'user',
        text: optimisticText,
        imageUris,
        tools: [],
        time: optimisticAt,
      };
      setMessages((prev) => [...prev, optimistic]);

      let current = sessionRef.current || session;
      if (!current) {
        current = await opencode.createSession();
        // Select the created session immediately. Using the created object (not
        // a stale sessions lookup) is what makes a first message render.
        sessionRef.current = current;
        setBusySessionId(current.id);
        busySessionIdRef.current = current.id;
        const pendingOptimistic = optimisticRef.current;
        if (pendingOptimistic?.id === localId) pendingOptimistic.sessionId = current.id;
        onSessionCreated(current);
      }
      // Apply a model chosen before the first message created the session.
      if (selectedModel) {
        const [providerID, ...rest] = selectedModel.split('/');
        const id = rest.join('/');
        const active = current.model ? `${current.model.providerID}/${current.model.id}` : '';
        if (providerID && id && selectedModel !== active) {
          try { await opencode.setModel(current.id, { providerID, id }); } catch { /* keep the session default */ }
        }
      }
      const turnStartedAt = Date.now();
      if (selectedCommand) await opencode.command(current.id, { name: selectedCommand, text: body.text, files: body.files || [] });
      else await opencode.prompt(current.id, body);
      accepted = true;
      if (turnRef.current !== turn) return;

      await loadFor(current.id);
      // OpenCode v2 returns from /prompt before the model answers. A turn is
      // finished only when the transcript contains an `idle` message created
      // after this prompt; tool calls produce interim assistant text, so
      // waiting on text alone ended multi-step scans after their first tool.
      const deadline = Date.now() + 300_000;
      let reply = '';
      while (Date.now() < deadline && turnRef.current === turn) {
        const list = await loadFor(current.id);
        const last = list.filter((m) => m.role === 'assistant').at(-1);
        if (last?.text) reply = last.text;
        // A provider failure settles the turn immediately; do not leave the
        // Stop button and working dots running next to a failure banner.
        if (idleAtRef.current >= turnStartedAt || turnFailedRef.current >= turnStartedAt) break;
        // SSE deltas carry the live text; this loop is only the idle watchdog,
        // so it polls gently instead of flooding the gate with full GETs.
        await sleep(1000);
      }
      if (turnRef.current !== turn) return;
      const finalList = await loadFor(current.id);
      const finalReply = finalList.filter((m) => m.role === 'assistant').at(-1)?.text;
      if (finalReply) reply = finalReply;
      // A generated session title lands after creation; refresh the metadata
      // without hijacking the thread the reader may have switched to.
      try {
        const fresh = await opencode.getSession(current.id);
        if (turnRef.current === turn) {
          if (sessionRef.current?.id === current.id) onSessionCreated(fresh);
          else onSessionUpdated?.(fresh);
        }
      } catch { /* title refresh is cosmetic */ }
      if (reply && voiceTurnRef.current && voice.mode !== 'text') {
        voice.setLastReply(reply);
        if (!(await voice.speak(reply, lang))) voice.setState('idle');
      } else voice.setState('idle');
    } catch (e) {
      if (turnRef.current !== turn) return;
      // A prompt rejected before the server stored it leaves an orphan bubble;
      // remove it and put the words back in the composer instead.
      if (!accepted && localId) {
        setMessages((prev) => prev.filter((m) => m.id !== localId));
        optimisticRef.current = null;
        setDraft(text);
      }
      setError(friendlyError(e));
      if (voiceTurnRef.current) voice.setState('unavailable');
    } finally {
      if (turnRef.current === turn) {
        busyRef.current = false;
        setBusy(false);
        setBusySessionId(null);
        busySessionIdRef.current = null;
        const next = queuedRef.current;
        if (next) {
          queuedRef.current = null;
          setQueued(null);
          if (sessionRef.current?.id === next.sessionId) {
            window.setTimeout(() => sendRef.current(next.text, next.attachments), 0);
          } else {
            // The reader moved to another thread; never send their words into
            // the wrong conversation.
            setDraft(next.text);
          }
        }
      }
    }
  };
  sendRef.current = (text, attachments) => { void send(text, attachments); };

  // The approval card resolves the operator gate inline; an approval hands the
  // agent a follow-up turn so the backtest starts without retyping anything.
  const handleApprovalResolved = (approvalId: string, decision: 'approved' | 'rejected', followUp: string) => {
    setResolvedApprovals((prev) => ({ ...prev, [approvalId]: decision }));
    if (decision === 'approved' && followUp) void send(followUp, []);
  };

  useEffect(() => {
    if (!initialPrompt) return;
    setDraft(initialPrompt);
    onInitialPromptConsumed?.();
    void send(initialPrompt, []);
  }, [initialPrompt]);

  const setModel = async (value: string) => {
    setSelectedModel(value);
    if (!session) return;
    const [providerID, ...rest] = value.split('/');
    try { await opencode.setModel(session.id, { providerID, id: rest.join('/') }); } catch { /* ignore */ }
  };

  const ordered = sortSessions(sessions).filter((s) => baseTitle(s).toLowerCase().includes(search.toLowerCase()));
  // Recency buckets keep the existing sort order inside each group. Titles stay
  // as written; the meta line carries the time and disambiguates exact twins.
  const groups = groupSessions(ordered, Date.now(), lang);
  const label = (s: SessionInfo) => baseTitle(s);
  // Live streaming overlay: SSE deltas render into the authoritative row (or a
  // provisional one) with overlap folded in, so the handoff at settle is
  // height-neutral. Both sides are cleaned, so raw narration never wins.
  const lastMessage = messages[messages.length - 1];
  const liveAttachId = streaming && viewBusy && cleanedStreaming
    && lastMessage?.role === 'assistant'
    && !messages.some((m) => m.id === streaming.id)
    ? lastMessage.id
    : null;
  const overlaidBase = liveAttachId
    ? messages.map((m) => (m.id === liveAttachId
      ? { ...m, text: mergeLiveText(m.text, cleanedStreaming) }
      : m))
    : messages;
  const overlaid = streaming && cleanedStreaming
    ? overlaidBase.map((m) => (m.id === streaming.id ? { ...m, text: mergeLiveText(m.text, cleanedStreaming) } : m))
    : overlaidBase;
  // A tool-only assistant turn has no prose yet; rendering it paints an empty
  // answer frame. Hide it until text or a tool row exists.
  const shown = overlaid.filter((m) => m.role !== 'assistant' || m.text.trim() !== '' || m.tools.length > 0 || m.imageUris.length > 0);
  // The streaming row uses the same id as the message the server will return,
  // so React updates it in place when the transcript catches up.
  const provisional: ViewMessage | null = streaming && viewBusy && cleanedStreaming && !messages.some((m) => m.id === streaming.id) && !liveAttachId
    ? { id: streaming.id, role: 'assistant', text: cleanedStreaming, imageUris: [], tools: [], time: Date.now() }
    : null;
  // Keep the arrived prefix after Stop until the server transcript has an
  // answer of its own; never repaint an empty turn.
  const lastUserIndex = shown.map((m) => m.role).lastIndexOf('user');
  const answeredAfterLastUser = lastUserIndex >= 0
    && shown.slice(lastUserIndex + 1).some((m) => m.role === 'assistant' && m.text.trim() !== '');
  const stoppedRow: ViewMessage | null = stopped && stopped.sessionId === session?.id
    && !answeredAfterLastUser && !streaming
    ? { id: stopped.id, role: 'assistant', text: stopped.text, imageUris: [], tools: [], time: stopped.at, stopped: true }
    : null;
  // Fold the frozen prefix into a trailing tool-only assistant row; two
  // consecutive assistant blocks would read as two answers to one question.
  const lastShown = shown[shown.length - 1];
  const withStopped = stoppedRow
    ? (lastShown?.role === 'assistant' && !lastShown.text.trim()
      ? [...shown.slice(0, -1), { ...lastShown, text: stoppedRow.text, time: stoppedRow.time, stopped: true }]
      : [...shown, stoppedRow])
    : shown;
  const displayed = provisional ? [...withStopped, provisional] : withStopped;
  const streamingRowId = liveAttachId ?? streaming?.id ?? null;
  const lastDisplayed = displayed[displayed.length - 1];
  const showPending = viewBusy && !provisional && !displayed.some((m) => m.id === streamingRowId)
    && lastDisplayed?.role !== 'assistant';

  // Animate only the first appearance of a message. The provisional row is
  // marked seen without animating, so the handoff to the real answer is quiet.
  useLayoutEffect(() => {
    const seen = seenIdsRef.current;
    const fresh = displayed.filter((m) => !seen.has(m.id)).map((m) => m.id);
    if (!fresh.length) return;
    for (const id of fresh) seen.add(id);
    // Existing history is already there when a thread opens; fading every row
    // in again reads as a flicker. Only messages that arrive later animate.
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      return;
    }
    const animate = fresh.filter((id) => id !== provisional?.id);
    if (!animate.length) return;
    setAnimatedIds((prev) => {
      const next = new Set(prev);
      for (const id of animate) next.add(id);
      return next;
    });
  }, [displayed, provisional?.id]);

  const title = session?.title?.trim()
    || (session
      ? provisionalTitle(messages.find((m) => m.role === 'user')?.text || '') || t(lang, 'untitledResearch')
      : t(lang, 'newChat'));
  const turnCount = messages.filter((m) => m.role === 'user').length;
  const turnsLabel = `${turnCount} ${turnCount === 1 ? t(lang, 'turnOne') : t(lang, 'turnMany')}`;
  const modelLabel = session?.model ? `${session.model.providerID} / ${session.model.id}` : (selectedModel ? `default · ${selectedModel}` : 'Select a model');
  const latestSteps = [...displayed].reverse().find((m) => m.role === 'assistant')?.tools.length || 0;
  const failure = turnFailure || (error ? { message: error, at: 0 } : null);
  const stoppedActive = !!stopped && !answeredAfterLastUser;
  const statusLabel = viewBusy
    ? (busySeconds >= 2 ? `${t(lang, 'deskReading')}…` : t(lang, 'thinking'))
    : failure ? t(lang, 'deskError')
      : stoppedActive || interrupted ? t(lang, 'deskStopped')
        : t(lang, 'deskReady');
  const statusTone: 'ready' | 'working' | 'stopped' | 'error' = viewBusy ? 'working'
    : failure ? 'error' : stoppedActive || interrupted ? 'stopped' : 'ready';
  const elsewhere = busyElsewhere ? sessions.find((s) => s.id === busySessionId) : undefined;

  const focusModelPicker = () => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="model-select"]');
    button?.focus();
    button?.click();
  };
  // A free model can run out of quota without the desk being broken. Offer the
  // one free router in the catalog as a single action, then resend the question.
  const freeFallback = models.find((m) => m.value === 'openrouter/openrouter/free')?.value || '';
  const retryWithFallback = async () => {
    const last = lastPromptRef.current;
    if (!freeFallback) return;
    await setModel(freeFallback);
    if (last) void send(last.text, last.attachments);
  };

  const rovingId = focusedSessionId ?? session?.id ?? ordered[0]?.id ?? null;
  const focusRelativeRow = (from: string, delta: number) => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="session-row"]'));
    const index = rows.findIndex((row) => row.getAttribute('data-session-id') === from);
    const next = rows[index + delta];
    next?.focus();
  };
  const sessionRow = (s: SessionInfo) => {
    const meta = formatMessageTime(s.time?.updated) || '—';
    // Exact title+minute twins get an ordinal so the row pair stays readable
    // without lengthening every normal title with a date suffix.
    const key = `${baseTitle(s)}|${meta}`;
    const twins = ordered.filter((o) => `${baseTitle(o)}|${formatMessageTime(o.time?.updated) || '—'}` === key);
    const ordinal = twins.length > 1 ? twins.findIndex((o) => o.id === s.id) + 1 : 0;
    const metaText = ordinal ? `${meta} · ${ordinal} of ${twins.length}` : meta;
    // The server generates a title at the end of a turn. Until then the active
    // thread uses the first question in its own log, not "Untitled research".
    const fallback = s.id === session?.id && !s.title?.trim()
      ? provisionalTitle(messages.find((m) => m.role === 'user')?.text || '')
      : '';
    const rowLabel = fallback || label(s);
    return (
    <div
      key={s.id}
      className={`session-row ${s.id === session?.id ? 'active' : ''}`}
      data-testid="session-row"
      data-session-id={s.id}
      role="option"
      aria-selected={s.id === session?.id}
      tabIndex={rovingId === s.id ? 0 : -1}
      title={s.model?.id || baseTitle(s)}
      onClick={() => { setFocusedSessionId(s.id); onOpenSession(s.id); setThreadsOpen(false); }}
      onFocus={() => setFocusedSessionId(s.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setFocusedSessionId(s.id);
          onOpenSession(s.id);
          setThreadsOpen(false);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          focusRelativeRow(s.id, 1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          focusRelativeRow(s.id, -1);
        }
      }}
    >
      <span className="session-row-title">{rowLabel}</span>
      <span className="session-row-meta">
        {metaText}
        {s.outcome === 'failed' && <span className="session-failed" aria-label="needs attention"> · needs attention</span>}
      </span>
      {busySessionId === s.id && <span className="session-working" aria-label="working" />}
      <button
        type="button"
        className={`session-row-del ${armedDelete === s.id ? 'armed' : ''}`}
        aria-label={armedDelete === s.id ? t(lang, 'remove') : t(lang, 'deleteSession')}
        data-testid="delete-session"
        tabIndex={focusedSessionId === s.id || rovingId === s.id ? 0 : -1}
        onClick={(e) => {
          e.stopPropagation();
          // Two-tap delete: one mis-tap must not destroy a research session.
          if (armedDelete === s.id) { setArmedDelete(null); onDeleteSession(s.id); }
          else {
            setArmedDelete(s.id);
            window.setTimeout(() => setArmedDelete((cur) => (cur === s.id ? null : cur)), 2600);
          }
        }}
      >{armedDelete === s.id ? t(lang, 'remove') : <Trash2 size={13} />}</button>
    </div>
    );
  };

  return (
    <div className="screen active chat-screen-layout" data-testid="chat-screen">
      <aside className={`session-panel${threadsOpen ? ' open' : ''}`} data-testid="session-panel" aria-label={t(lang, 'researchLog')}>
        <div className="session-panel-head">
          <b>{t(lang, 'researchLog')}</b>
          <span className="session-total" aria-label={`${sessions.length} threads`}>{sessions.length}</span>
          <button type="button" className="icon-btn panel-close" data-testid="threads-close" aria-label={t(lang, 'closeThreads')} onClick={() => setThreadsOpen(false)}><X /></button>
          <button type="button" className="icon-btn" data-testid="new-chat-side" aria-label={t(lang, 'newSession')} title={t(lang, 'newSession')} onClick={() => { onNewChat(); setThreadsOpen(false); }}><MessageSquarePlus /></button>
        </div>
        <label className="search"><Search size={13} /><input data-testid="session-search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label={t(lang, 'searchThreads')} placeholder={t(lang, 'searchThreads')} /></label>
        <div className="session-list" data-testid="session-list" role="listbox" aria-label={t(lang, 'researchLog')}>
          {groups.map((group) => (
            <Fragment key={group.key}>
              <div className="session-group-label" data-testid="session-group" role="presentation">{group.label}</div>
              {group.sessions.map(sessionRow)}
            </Fragment>
          ))}
          {!ordered.length && (
            <div className="session-empty" data-testid="session-empty">
              {search ? `${t(lang, 'noThreadMatch')} “${search}”` : t(lang, 'noSessions')}
            </div>
          )}
        </div>
      </aside>
      <button type="button" className={`panel-scrim${threadsOpen ? ' show' : ''}`} aria-label={t(lang, 'closeThreads')} tabIndex={threadsOpen ? 0 : -1} onClick={() => setThreadsOpen(false)} />

      <div className="chat-main">
        <div className={`chat-head${!session && !messages.length ? ' is-empty' : ''}`}>
          <div className="chat-head-main">
            <h1 className={lang === 'ta' ? 'ta-text' : undefined}>{title}</h1>
            <div className="sub">{session ? `${modelLabel} · ${turnsLabel}` : modelLabel}</div>
          </div>
          <div className="chat-head-actions">
            <button type="button" className="btn ghost threads-btn" data-testid="threads-button" onClick={() => setThreadsOpen(true)}><PanelLeft size={15} /> {t(lang, 'threads')}</button>
            <button type="button" className="icon-btn head-new" data-testid="new-chat" aria-label={t(lang, 'newResearch')} title={t(lang, 'newResearch')} onClick={onNewChat}><MessageSquarePlus /></button>
          </div>
        </div>

        {failure && (
          <div className="chat-alert" role="alert" data-testid="chat-alert">
            <AlertTriangle size={16} aria-hidden />
            <div className="chat-alert-body">
              <b>{t(lang, 'errorTitle')}</b>
              <p>{failure.message}</p>
            </div>
            <div className="chat-alert-actions">
              {turnFailure && freeFallback && selectedModel !== freeFallback && (
                <button type="button" className="btn primary" onClick={() => void retryWithFallback()}>{t(lang, 'useFreeFallback')}</button>
              )}
              {lastPromptRef.current && (
                <button type="button" className="btn" onClick={() => { const last = lastPromptRef.current; if (last) void send(last.text, last.attachments); }}>{t(lang, 'retryQuestion')}</button>
              )}
              <button type="button" className="btn" onClick={focusModelPicker}>{t(lang, 'chooseModel')}</button>
              <button type="button" className="icon-btn" aria-label={t(lang, 'dismiss')} title={t(lang, 'dismiss')} onClick={() => { dismissedFailureRef.current = failure?.at || Date.now(); setError(''); setTurnFailure(null); }}><X size={15} /></button>
            </div>
          </div>
        )}

        {busyElsewhere && (
          <div className="turn-elsewhere" data-testid="turn-elsewhere">
            <span className="dot working" />
            <span>{t(lang, 'workingElsewhere')} <b>{elsewhere ? label(elsewhere) : 'another thread'}</b></span>
            <button type="button" className="mini-btn" onClick={() => { if (busySessionId) onOpenSession(busySessionId); }}>{t(lang, 'viewThread')}</button>
            <button type="button" className="mini-btn" onClick={() => void stopActiveTurn()}>{t(lang, 'stop')}</button>
          </div>
        )}

        <div className="chat-log" ref={logRef} onScroll={onScroll} role="log" aria-busy={viewBusy} data-testid="chat-log">
          <div className="col" ref={contentRef}>
            {displayed.map((m, i) => {
              // A quiet centered marker whenever the market calendar day
              // changes; messages without a stamp never produce a marker.
              const day = m.time ? marketDayIndex(m.time) : null;
              const prev = i > 0 && displayed[i - 1].time ? marketDayIndex(displayed[i - 1].time) : null;
              const separator = day !== null && day !== prev ? formatDaySeparator(m.time) : '';
              const isStreamingRow = viewBusy && streamingRowId === m.id && !!cleanedStreaming;
              return (
                <Fragment key={m.id}>
                  {separator && <div className="day-sep" data-testid="day-sep"><span>{separator}</span></div>}
                  <div
                    className={`msg ${m.role}${isStreamingRow ? ' streaming' : ''}${!isStreamingRow && animatedIds.has(m.id) ? ' msg-new' : ''}${m.stopped ? ' is-stopped' : ''}`}
                    key={m.id}
                    data-testid={isStreamingRow ? 'message-assistant-streaming' : `message-${m.role}`}
                    onAnimationEnd={(event) => {
                      if (event.target !== event.currentTarget || event.animationName !== 'msg-in') return;
                      setAnimatedIds((prev) => {
                        if (!prev.has(m.id)) return prev;
                        const next = new Set(prev);
                        next.delete(m.id);
                        return next;
                      });
                    }}
                  >
                    {m.role === 'user' ? (
                      <>
                        <div className={`ububble ${lang === 'ta' ? 'ta-text' : ''}`} lang={lang}>
                          <div className="question-text">{m.text}</div>
                          {formatMessageTime(m.time) && <div className="ts" data-testid="user-time">{formatMessageTime(m.time)}</div>}
                        </div>
                        {m.imageUris.map((uri, i) => <ImageCard key={i} uri={uri} compact />)}
                        {m.imageUris.length > 0 && <div className="chip tamil image-sent"><span className="cdot" />{t(lang, 'imageSent')}</div>}
                      </>
                    ) : (
                      <AnswerCard
                        message={m}
                        sessionId={session?.id}
                        resolvedApprovals={resolvedApprovals}
                        onApprovalResolved={handleApprovalResolved}
                        onSend={(text) => { void send(text, []); }}
                        onRegenerate={() => {
                          if (busy) return;
                          const idx = shown.findIndex(item => item.id === m.id);
                          const previous = [...shown.slice(0, idx)].reverse().find(item => item.role === 'user');
                          if (previous) void send(previous.text, []);
                        }}
                        busy={viewBusy}
                        lang={lang}
                        time={formatMessageTime(m.time)}
                        streaming={isStreamingRow}
                      />
                    )}
                  </div>
                </Fragment>
              );
            })}

            {interrupted && !viewBusy && !answeredAfterLastUser && (
              <div className="turn-note" data-testid="turn-note">
                <span className="dot" />
                <span>{t(lang, 'interruptedNote')}</span>
              </div>
            )}
            {showPending && (
              <div className="msg assistant pending" data-testid="pending-indicator">
                <div className="thinking-dots" role="status" aria-label={t(lang, 'thinking')}>
                  <span /><span /><span />
                </div>
              </div>
            )}
            {!session && !messages.length && !viewBusy && (
              <div className="desk-empty" data-testid="empty-state">
                <h2 className={lang === 'ta' ? 'ta-text' : undefined}>{t(lang, 'startQuestion')}</h2>
                <p>{t(lang, 'startHint')}</p>
                <div className="starters">
                  <button type="button" className="starter" data-testid="starter" onClick={() => void send(t(lang, 'starterScreen'), [])}><span>{t(lang, 'starterLabelScreen')}</span>{t(lang, 'starterScreen')}</button>
                  <button type="button" className="starter" data-testid="starter" onClick={() => void send(t(lang, 'starterExplain'), [])}><span>{t(lang, 'starterLabelExplain')}</span>{t(lang, 'starterExplain')}</button>
                  <button type="button" className="starter" data-testid="starter" onClick={() => void send(t(lang, 'starterCompare'), [])}><span>{t(lang, 'starterLabelCompare')}</span>{t(lang, 'starterCompare')}</button>
                  <button type="button" className="starter" data-testid="starter" onClick={() => void send(t(lang, 'starterDesk'), [])}><span>{t(lang, 'starterLabelLookup')}</span>{t(lang, 'starterDesk')}</button>
                </div>
              </div>
            )}
          </div>
          {showJump && (
            <div className="jump-wrap">
              <button type="button" className="jump" onClick={() => { nearBottom.current = true; setShowJump(false); logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' }); }}><ArrowDown size={13} /> Latest</button>
            </div>
          )}
        </div>

        {live.state !== 'off' && (
          <div className={`voice-strip live ${live.state}`} data-testid="live-strip" aria-label="Live voice conversation">
            <span className={`chip ${live.state === 'speaking' ? 'running' : live.state === 'listening' ? 'ready' : live.state === 'error' ? 'failed' : 'queued'}`} data-testid="live-state">
              <span className="cdot" />{live.state}
            </span>
            <span className="voice-strip-text" data-testid="live-transcript">
              {live.transcript || live.detail || t(lang, 'liveHint')}
            </span>
            <button type="button" className="btn" data-testid="live-end" onClick={live.stop}>{t(lang, 'endLive')}</button>
          </div>
        )}

        <Composer
          lang={lang}
          onLangChange={handleLang}
          busy={viewBusy}
          models={models}
          agents={agents}
          commands={commands}
          selectedModel={selectedModel}
          selectedAgent={selectedAgent}
          selectedCommand={selectedCommand}
          onModelChange={setModel}
          onAgentChange={() => {}}
          onCommandChange={setSelectedCommand}
          onSend={(text, attachments) => { void send(text, attachments); }}
          onStop={() => { void stop(); }}
          onVoice={() => void voice.toggle()}
          value={draft}
          onValueChange={setDraft}
          voice={voice}
          liveState={live.state}
          onLiveToggle={() => { if (live.state === 'off' || live.state === 'error') void live.start(lang); else live.stop(); }}
          queuedText={queued?.text}
          onCancelQueued={() => { queuedRef.current = null; setQueued(null); }}
          statusLabel={statusLabel}
          statusTone={statusTone}
          steps={viewBusy ? latestSteps : 0}
          busySeconds={busySeconds}
        />
      </div>
    </div>
  );
}
