import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, Copy, FileImage, LoaderCircle, Paperclip, Plus, Trash2, X } from 'lucide-react';
import {
  AgentChatRequestSchema,
  AgentChatResponseSchema,
  type AgentAction,
  type AgentChatRequest,
  type AgentDisplayMessage,
  type AgentThread,
  type AgentThreadSummary,
} from '../../shared/contracts/agent-chat';
import type { BacktestResponse, StrategyAST, SymbolMeta } from '../../shared/strategy/types';
import type { VisitorAction } from '../../client/visitorActions';
import { decodeChartImage } from '../../client/chartImage';
import { getSavedStrategy, readStrategyLibrary } from '../../client/strategyLibrary';
import { snapshotStrategy } from '../../client/workspace';
import { ResearchMark, ResearchStarters, ResearchWelcome } from './ResearchDesk';
import type { AppView } from '../layout/AppShell';

interface Props {
  strategy: StrategyAST;
  symbols?: SymbolMeta[];
  dataMode?: 'real' | 'demo' | 'unknown';
  lastResult?: BacktestResponse | null;
  recentRuns?: BacktestResponse[];
  newConversationSignal?: number;
  onApplyStrategy?: (strategy: StrategyAST) => boolean | void | Promise<boolean | void>;
  onShowRun?: (runId: string) => Promise<{ ticker?: string; asOf?: string } | void>;
  onSaveStrategy?: (strategy: StrategyAST, name?: string) => Promise<{ name: string } | void>;
  onVisitorAction?: (action: VisitorAction) => Promise<string>;
  onNavigate?: (view: AppView) => void;
  onClose?: () => void;
}

const CLIENT_KEY = 'stragy_agent_client_v1';
const THREAD_KEY = 'stragy_agent_thread_v1';

function readClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const created = 'c-' + (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14));
    localStorage.setItem(CLIENT_KEY, created);
    return created;
  } catch {
    return 'c-temporary-' + Date.now().toString(36);
  }
}

async function api<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    mode: 'same-origin', redirect: 'error', cache: 'no-store', ...init,
    ...(signal ? { signal } : {}),
    headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.error?.message ?? body?.message ?? 'Request failed (HTTP ' + response.status + ').';
    throw new Error(message);
  }
  return body as T;
}

function safeStrategyJson(strategy: StrategyAST): string {
  try { return JSON.stringify(snapshotStrategy(strategy)); } catch { return JSON.stringify(strategy); }
}

function workspaceState(props: Props) {
  let library: { name: string; revisions: number; deleted?: boolean }[] = [];
  try {
    const state = readStrategyLibrary(localStorage);
    if (!state.corrupt) {
      library = state.entries.slice(0, 60).map(entry => ({
        name: getSavedStrategy(entry).name,
        revisions: entry.revisions.length,
        ...(entry.deletedAt ? { deleted: true } : {}),
      }));
    }
  } catch { library = []; }
  const result = props.lastResult;
  const lastResult = result ? {
    runId: result.backtestId,
    ticker: result.symbol.ticker,
    ...(result.bars.at(-1)?.date ? { asOf: result.bars.at(-1)!.date } : {}),
    closedTrades: result.trades.length,
    ...(typeof result.metrics.totalReturnPercent === 'number' ? { totalReturnPercent: result.metrics.totalReturnPercent } : {}),
    ...(typeof result.metrics.finalEquity === 'number' ? { finalEquity: result.metrics.finalEquity } : {}),
    strategy: result.strategy,
    metrics: {
      initialCapital: result.metrics.initialCapital,
      finalEquity: result.metrics.finalEquity,
      netPnl: result.metrics.netPnl,
      totalReturnPercent: result.metrics.totalReturnPercent,
      maxDrawdownPercent: result.metrics.maxDrawdownPercent,
      totalTrades: result.metrics.totalTrades,
      winRate: result.metrics.winRate,
      profitFactor: result.metrics.profitFactor,
      sharpeRatio: result.metrics.sharpeRatio,
      cagr: result.metrics.cagr,
    },
  } : undefined;
  const recentRuns = (props.recentRuns ?? [])
    .filter((run, index, list) => run && list.findIndex(row => row.backtestId === run.backtestId) === index)
    .slice(0, 8)
    .map(run => ({
      runId: run.backtestId,
      ticker: run.symbol.ticker,
      ...(run.bars.at(-1)?.date ? { asOf: run.bars.at(-1)!.date } : {}),
      closedTrades: run.trades.length,
      ...(typeof run.metrics.totalReturnPercent === 'number' ? { totalReturnPercent: run.metrics.totalReturnPercent } : {}),
      ...(typeof run.metrics.finalEquity === 'number' ? { finalEquity: run.metrics.finalEquity } : {}),
    }));
  const ticker = props.symbols?.find(symbol => symbol.id === props.strategy.universe.symbolId)?.ticker
    ?? props.strategy.universe.ticker;
  return {
    view: 'chat' as const,
    dataMode: props.dataMode ?? 'unknown',
    strategy: snapshotStrategy(props.strategy),
    ...(ticker ? { ticker } : {}),
    ...(lastResult ? { lastResult } : {}),
    recentRuns,
    library,
    symbols: (props.symbols ?? []).slice(0, 300).map(symbol => ({
      id: symbol.id, ticker: symbol.ticker, name: symbol.name, exchange: symbol.exchange,
    })),
  };
}

function inline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0, match: RegExpExecArray | null, key = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('**')) parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    else parts.push(<code key={key++}>{token.slice(1, -1)}</code>);
    last = match.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function RichText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let list: string[] | null = null;
  const flush = (key: string) => {
    if (!list) return;
    nodes.push(<ul key={key}>{list.map((item, index) => <li key={index}>{inline(item)}</li>)}</ul>);
    list = null;
  };
  lines.forEach((raw, index) => {
    const line = raw.trimEnd();
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      if (!list) list = [];
      list.push(bullet[1]);
      return;
    }
    flush('list-' + index);
    if (!line.trim()) nodes.push(<div key={'space-' + index} className="agent-space" />);
    else if (/^#{1,4}\s+/.test(line)) nodes.push(<h4 key={'h-' + index}>{inline(line.replace(/^#{1,4}\s+/, ''))}</h4>);
    else nodes.push(<p key={'p-' + index}>{inline(line)}</p>);
  });
  flush('list-end');
  return <>{nodes}</>;
}

type AttachedImage = { mime: 'image/png' | 'image/jpeg'; dataBase64: string; preview: string; width: number; height: number };

async function prepareImage(file: File): Promise<AttachedImage> {
  if (!['image/png', 'image/jpeg'].includes(file.type)) throw new Error('Attach one still PNG or JPEG chart.');
  if (!file.size || file.size > 5 * 1024 * 1024) throw new Error('Attach one chart up to 5 MiB.');
  const bitmap = await decodeChartImage(file);
  try {
    const scale = Math.min(1, 1600 / bitmap.width, 1600 / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not prepare this chart image.');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    const base64 = dataUrl.split(',')[1] ?? '';
    if (!base64 || base64.length > 7_000_000) throw new Error('The chart image is too large after preparation.');
    return { mime: 'image/jpeg', dataBase64: base64, preview: dataUrl, width, height };
  } finally {
    bitmap.close();
  }
}

type ActionNote = { text: string; ok: boolean };
type ModelOption = { provider: 'openrouter' | 'opencode-go'; id: string; label: string; vision: boolean; available: boolean };

export function AgentChatDock(props: Props) {
  const { strategy, symbols = [], dataMode = 'unknown', lastResult = null, recentRuns = [] } = props;
  const [clientId] = useState(readClientId);
  const [threadId, setThreadId] = useState<string | undefined>();
  const [threads, setThreads] = useState<AgentThreadSummary[]>([]);
  const [messages, setMessages] = useState<AgentDisplayMessage[]>([]);
  const [prompt, setPrompt] = useState('');
  const [image, setImage] = useState<AttachedImage>();
  const [imageProblem, setImageProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionNotes, setActionNotes] = useState<Record<string, ActionNote[]>>({});
  const [models, setModels] = useState<ModelOption[]>([]);
  const [modelChoice, setModelChoice] = useState('');
  const [providerChoice, setProviderChoice] = useState('');
  const [modelNote, setModelNote] = useState('');
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [copyNote, setCopyNote] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const lastSignal = useRef(props.newConversationSignal ?? 0);
  const strategyRef = useRef(strategy);
  const propsRef = useRef(props);
  strategyRef.current = strategy;
  propsRef.current = props;
  const activeModel = models.find(model => model.provider === providerChoice && model.id === modelChoice);
  const activeModelKey = providerChoice && modelChoice ? providerChoice + '::' + modelChoice : '';
  const imageNeedsVision = Boolean(image && activeModel && !activeModel.vision);

  const scrollToEnd = useCallback(() => {
    requestAnimationFrame(() => endRef.current?.scrollIntoView?.({ block: 'end' }));
  }, []);

  const refreshThreads = useCallback(async () => {
    setThreadsLoading(true);
    try {
      const data = await api<{ threads: AgentThreadSummary[] }>('/api/v2/agent/threads?clientId=' + encodeURIComponent(clientId));
      setThreads(data.threads);
      return data.threads;
    } catch {
      return [];
    } finally { setThreadsLoading(false); }
  }, [clientId]);

  const loadThread = useCallback(async (id: string) => {
    abortRef.current?.abort();
    setBusy(false); setError(''); setImage(undefined); setImageProblem('');
    try {
      const data = await api<{ thread: AgentThread }>('/api/v2/agent/threads/' + encodeURIComponent(id) + '?clientId=' + encodeURIComponent(clientId));
      setThreadId(data.thread.id);
      setMessages(data.thread.messages);
      setActionNotes({});
      try { localStorage.setItem(THREAD_KEY, data.thread.id); } catch { /* ignore */ }
      scrollToEnd();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load that conversation.');
    }
  }, [clientId, scrollToEnd]);

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    setBusy(false); setThreadId(undefined); setMessages([]); setError(''); setPrompt('');
    setActionNotes({}); setImage(undefined); setImageProblem('');
    try { localStorage.removeItem(THREAD_KEY); } catch { /* ignore */ }
    fieldRef.current?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const listed = await refreshThreads();
      if (!active) return;
      let saved: string | null = null;
      try { saved = localStorage.getItem(THREAD_KEY); } catch { /* ignore */ }
      const target = listed.find(thread => thread.id === saved) ?? listed[0];
      if (target) await loadThread(target.id);
    })();
    return () => { active = false; abortRef.current?.abort(); };
  }, [refreshThreads, loadThread]);

  useEffect(() => {
    const signal = props.newConversationSignal ?? 0;
    if (signal !== lastSignal.current) {
      lastSignal.current = signal;
      newConversation();
      void refreshThreads();
    }
  }, [props.newConversationSignal, newConversation, refreshThreads]);

  const applySettings = useCallback((settings: any) => {
    const byProvider = settings?.keys?.byProvider ?? {};
    const toOption = (provider: 'openrouter' | 'opencode-go', pin: any): ModelOption => ({
      provider, id: String(pin.id), label: String(pin.label ?? pin.id), vision: pin.vision === true,
      available: byProvider[provider] !== 'missing',
    });
    const options: ModelOption[] = [
      ...(Array.isArray(settings?.freePins) ? settings.freePins.map((pin: any) => toOption('openrouter', pin)) : []),
      ...(Array.isArray(settings?.openCodeGoPins) ? settings.openCodeGoPins.map((pin: any) => toOption('opencode-go', pin)) : []),
    ];
    setModels(options);
    setProviderChoice(typeof settings?.provider === 'string' && settings.provider
      ? settings.provider
      : (Array.isArray(settings?.freePins) && settings.freePins.length ? 'openrouter' : (Array.isArray(settings?.openCodeGoPins) && settings.openCodeGoPins.length ? 'opencode-go' : '')));
    if (typeof settings?.model === 'string') setModelChoice(settings.model);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const status = await api<any>('/api/ai/status');
        if (!active) return;
        if (status.privateChatAvailable === true) {
          const settings = await api<any>('/api/v2/ai/settings');
          if (!active) return;
          applySettings(settings);
        }
      } catch { /* the parent only mounts this dock when agent AI is available */ }
    })();
    return () => { active = false; };
  }, [applySettings]);

  useEffect(() => { scrollToEnd(); }, [messages, busy, scrollToEnd]);

  const chooseModel = async (key: string) => {
    const at = key.indexOf('::');
    if (at <= 0) return;
    const provider = key.slice(0, at);
    const id = key.slice(at + 2);
    if (!id || (provider === providerChoice && id === modelChoice)) return;
    setModelNote('');
    try {
      const saved = await api<{ provider: string; model: string }>('/api/v2/ai/model', {
        method: 'PUT', body: JSON.stringify({ provider, model: id }),
      });
      setProviderChoice(saved.provider ?? provider);
      setModelChoice(saved.model ?? id);
      setModelNote('Saved. Applies to the whole workspace.');
    } catch (caught) {
      setModelNote(caught instanceof Error ? caught.message : 'Could not save the model choice.');
    }
  };

  const attach = async (file: File | undefined) => {
    if (!file) return;
    setImageProblem('');
    try {
      const prepared = await prepareImage(file);
      setImage(prepared);
      setError('');
    } catch (caught) {
      setImage(undefined);
      setImageProblem(caught instanceof Error ? caught.message : 'Could not read this chart image.');
    }
  };

  const executeAction = async (action: AgentAction, baseJson: string, chainedWorkspaceChange = false): Promise<ActionNote> => {
    const live = propsRef.current;
    try {
      switch (action.type) {
        case 'apply_strategy': {
          const currentJson = safeStrategyJson(strategyRef.current);
          if (!chainedWorkspaceChange && currentJson !== baseJson) {
            return { ok: false, text: 'Workspace changed while the agent was working, so the draft edit was not applied.' };
          }
          const applied = await live.onApplyStrategy?.(action.strategy);
          if (applied === false) return { ok: false, text: 'The edited strategy could not be applied. Builder is unchanged.' };
          return { ok: true, text: 'Applied to Builder draft: ' + action.summary };
        }
        case 'show_run': {
          if (!live.onShowRun) return { ok: false, text: 'Run viewer is unavailable; the run is stored on the server.' };
          const loaded = await live.onShowRun(action.runId);
          const label = loaded?.ticker ?? action.ticker ?? 'run';
          const date = loaded?.asOf ?? action.asOf ? ' through ' + (loaded?.asOf ?? action.asOf) : '';
          return { ok: true, text: 'Backtest result for ' + label + date + ' is ready in Analytics.' };
        }
        case 'navigate': {
          if (live.onVisitorAction) {
            const note = await live.onVisitorAction({ kind: 'navigate', view: action.view, ...(action.resultTab ? { resultTab: action.resultTab } : {}), ...(action.section ? { section: action.section } : {}) } as VisitorAction);
            return { ok: true, text: note };
          }
          live.onNavigate?.(action.view);
          return { ok: true, text: 'Opened ' + action.view + '.' };
        }
        case 'save_strategy': {
          if (!live.onSaveStrategy) return { ok: false, text: 'Saving is unavailable here. Nothing was saved.' };
          const saved = await live.onSaveStrategy(action.strategy, action.name);
          return { ok: true, text: 'Saved to My Strategies as “' + (saved?.name ?? action.name ?? action.strategy.name) + '”.' };
        }
        case 'save_tested': {
          if (!live.onVisitorAction) return { ok: false, text: 'Saving tested strategies is unavailable here.' };
          const note = await live.onVisitorAction({ kind: 'save-tested', ...(action.name ? { name: action.name } : {}) });
          return { ok: true, text: note };
        }
        case 'library': {
          if (!live.onVisitorAction) return { ok: false, text: 'Saved strategies are unavailable here.' };
          const note = await live.onVisitorAction({ kind: 'library', operation: action.operation, name: action.name, ...(action.revision ? { revision: action.revision } : {}), ...(action.newName ? { newName: action.newName } : {}) });
          return { ok: true, text: note };
        }
        case 'load_template': {
          if (!live.onVisitorAction) return { ok: false, text: 'Templates are unavailable here.' };
          return { ok: true, text: await live.onVisitorAction({ kind: 'load-template', templateId: action.templateId }) };
        }
        case 'undo': {
          if (!live.onVisitorAction) return { ok: false, text: 'Undo is unavailable here.' };
          return { ok: true, text: await live.onVisitorAction({ kind: 'undo' }) };
        }
        case 'download': {
          if (!live.onVisitorAction) return { ok: false, text: 'Downloads are unavailable here.' };
          return { ok: true, text: await live.onVisitorAction({ kind: 'download', file: action.file }) };
        }
        case 'compare_recent': {
          if (!live.onVisitorAction) return { ok: false, text: 'Comparison is unavailable here.' };
          return { ok: true, text: await live.onVisitorAction({ kind: 'compare-recent' }) };
        }
        default:
          return { ok: false, text: 'Unsupported action; nothing changed.' };
      }
    } catch (caught) {
      return { ok: false, text: caught instanceof Error ? caught.message : 'That action failed; nothing was changed.' };
    }
  };

  const send = async (override?: string) => {
    const text = (override ?? prompt).trim();
    if (!text || busy || imageNeedsVision) return;
    if (text.length > 4000) { setError('Keep one request under 4,000 characters.'); return; }
    setError(''); setImageProblem('');
    const baseJson = safeStrategyJson(strategy);
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    const pendingUser: AgentDisplayMessage = {
      id: 'local-' + Date.now(), role: 'user', text, createdAt: new Date().toISOString(),
      ...(image ? { hasImage: true } : {}),
    };
    setMessages(previous => [...previous, pendingUser]);
    setPrompt('');
    const attached = image;
    setImage(undefined);
    scrollToEnd();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const request: AgentChatRequest = {
        clientId,
        ...(threadId ? { threadId } : {}),
        message: text,
        ...(attached ? { image: { mime: attached.mime, dataBase64: attached.dataBase64 } } : {}),
        state: workspaceState({ ...propsRef.current, strategy: snapshotStrategy(strategy) }),
      };
      const input = AgentChatRequestSchema.parse(request);
      timeout = setTimeout(() => controller.abort(new DOMException('Chat deadline exceeded.', 'AbortError')), 360_000);
      const response = AgentChatResponseSchema.parse(await api('/api/v2/agent/chat', {
        method: 'POST', body: JSON.stringify(input),
      }, controller.signal));
      if (controller.signal.aborted) return;
      setThreadId(response.threadId);
      try { localStorage.setItem(THREAD_KEY, response.threadId); } catch { /* ignore */ }
      setMessages(previous => [
        ...previous.filter(message => message.id !== pendingUser.id),
        response.userMessage,
        response.assistantMessage,
      ]);
      const notes: ActionNote[] = [];
      let expectedJson = baseJson;
      let chainedWorkspaceChange = false;
      for (const action of response.assistantMessage.actions ?? []) {
        const note = await executeAction(action, expectedJson, chainedWorkspaceChange);
        notes.push(note);
        if (action.type === 'apply_strategy' && note.ok) {
          expectedJson = safeStrategyJson(action.strategy);
          chainedWorkspaceChange = true;
        } else if (action.type === 'load_template' && note.ok) {
          chainedWorkspaceChange = true;
        }
      }
      if (notes.length) setActionNotes(previous => ({ ...previous, [response.assistantMessage.id]: notes }));
      if (response.assistantMessage.toolTrace?.some(item => item.name === 'change_model' && item.status === 'ok')) {
        try { applySettings(await api<any>('/api/v2/ai/settings')); } catch { /* next message still uses the saved server model */ }
      }
      const updated = await refreshThreads();
      if (!updated.some(thread => thread.id === response.threadId)) setThreads(previous => [response.thread, ...previous]);
      const hasToolOutcome = Boolean(response.assistantMessage.toolTrace?.length || response.assistantMessage.actions?.length);
      if (response.provider.aiGenerated === false && response.assistantMessage.warnings?.length && !hasToolOutcome) {
        setError(response.assistantMessage.text);
      }
    } catch (caught) {
      // Restore the exact prompt and image so a failed or cancelled request loses nothing.
      setMessages(previous => previous.filter(message => message.id !== pendingUser.id));
      setPrompt(text);
      if (attached) setImage(attached);
      if ((caught as Error)?.name === 'AbortError') setError('Request cancelled. Nothing from that attempt was kept.');
      else setError(caught instanceof Error ? caught.message : 'The research agent could not be reached. Nothing was sent.');
    } finally {
      if (timeout) clearTimeout(timeout);
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
      scrollToEnd();
    }
  };

  const deleteThread = async () => {
    if (!threadId) { newConversation(); return; }
    setBusy(true); setError('');
    try {
      await api('/api/v2/agent/threads/' + encodeURIComponent(threadId) + '?clientId=' + encodeURIComponent(clientId), { method: 'DELETE' });
      newConversation();
      await refreshThreads();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete that conversation.');
    } finally { setBusy(false); }
  };

  const copyMessage = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyNote('Reply copied.');
      setTimeout(() => setCopyNote(''), 1500);
    } catch { setCopyNote('Copy unavailable.'); }
  };

  const welcome = messages.length === 0;
  const grouped = useMemo(() => messages, [messages]);

  return <section aria-label="Research conversation" data-welcome={welcome} className="research-desk flex min-h-0 flex-col bg-[#111113]">
    <div className="chat-shell">
      <div className="chat-toolbar">
        <div className="chat-actions">
          <span className="chat-action chat-builder" title="Current Builder draft">
            <span>Builder</span>
            <strong>{symbols.find(symbol => symbol.id === strategy.universe.symbolId)?.ticker ?? strategy.universe.ticker ?? 'Draft'}</strong>
          </span>
          <select aria-label="Conversation threads" className="agent-thread-select" value={threadId ?? ''} disabled={busy || threadsLoading}
            onChange={event => {
              const id = event.target.value;
              if (!id) newConversation(); else void loadThread(id);
            }}>
            <option value="">New conversation</option>
            {threads.map(thread => <option key={thread.id} value={thread.id}>{thread.title}{thread.messageCount ? ' · ' + thread.messageCount : ''}</option>)}
          </select>
        </div>
        <div className="chat-actions">
          <button type="button" aria-label="New chat" title="New chat" className="chat-action chat-new" disabled={busy} onClick={newConversation}>
            <Plus size={17} aria-hidden="true"/><span>New chat</span>
          </button>
          <button type="button" aria-label="Delete this conversation" title="Delete this conversation" className="chat-action chat-delete" disabled={busy || !threadId} onClick={() => void deleteThread()}>
            <Trash2 size={16} aria-hidden="true"/>
          </button>
          {props.onClose && <button type="button" aria-label="Close chat" title="Close chat" className="chat-action" onClick={props.onClose}><X size={16} aria-hidden="true"/></button>}
        </div>
      </div>
      <div className="chat-stage">
        {welcome && <ResearchWelcome/>}
        <div role="log" hidden={welcome} aria-live="polite" aria-label="Conversation" className="research-thread">
          <div className="chat-messages">
            {grouped.map(message => message.role === 'user' ? (
              <article key={message.id} className="chat-question">
                <div>
                  {message.hasImage && <span className="agent-image-chip"><FileImage size={14} aria-hidden="true"/> Chart attached</span>}
                  {message.text}
                </div>
              </article>
            ) : (
              <article key={message.id} className="chat-answer">
                <h2><ResearchMark/>Stragy <button type="button" className="chat-msg-action" aria-label="Copy reply" title="Copy reply" onClick={() => void copyMessage(message.text)}><Copy size={15} aria-hidden="true"/></button></h2>
                <div className="chat-prose agent-prose"><RichText text={message.text}/></div>
                {message.methodLabel && <p className="chat-method">{message.methodLabel}</p>}
                {message.toolTrace && message.toolTrace.length > 0 && (
                  <details className="chat-receipt">
                    <summary>Tools used ({message.toolTrace.length}) <ChevronDown size={14} aria-hidden="true"/></summary>
                    <ul className="agent-tool-list">{message.toolTrace.map((item, index) => <li key={index} data-status={item.status}><strong>{item.name}</strong> · {item.status} · {item.summary}</li>)}</ul>
                  </details>
                )}
                {(actionNotes[message.id] ?? []).length > 0 && (
                  <div className="agent-action-log" aria-label="Actions taken">
                    {(actionNotes[message.id] ?? []).map((note, index) => <p key={index} role={note.ok ? 'status' : 'alert'} data-ok={note.ok}>{note.ok ? '✓ ' : '! '}{note.text}</p>)}
                  </div>
                )}
                {message.warnings && message.warnings.length > 0 && (
                  <details className="chat-warnings">
                    <summary>Warnings ({message.warnings.length})</summary>
                    <ul>{message.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
                  </details>
                )}
              </article>
            ))}
            {busy && <p role="status" className="chat-working"><LoaderCircle size={15} aria-hidden="true" className="chat-spinner"/>Working with tools…</p>}
            <div ref={endRef}/>
          </div>
        </div>
      </div>
      <div className="research-composer">
        <div className="chat-input-wrap">
          {error && <p role="alert">{error}</p>}
          {copyNote && <p role="status">{copyNote}</p>}
          {modelNote && <p role="status">{modelNote}</p>}
          {imageProblem && <p role="alert">{imageProblem}</p>}
          {imageNeedsVision && <p role="alert">{activeModel?.label} cannot read images. Choose a vision model in the model picker before sending this chart.</p>}
          <form onSubmit={event => { event.preventDefault(); void send(); }}>
            <label htmlFor="copilot-prompt" className="sr-only">Research request</label>
            <div className="chat-field">
              {image && <div className="agent-image-preview">
                <img src={image.preview} alt="Attached chart preview"/>
                <div><strong>Chart attached <span>{image.width} × {image.height}</span></strong><p>Sent directly to the selected vision model with this message. Not stored in the thread.</p></div>
                <button type="button" aria-label="Remove chart" onClick={() => setImage(undefined)}><X size={16} aria-hidden="true"/></button>
              </div>}
              <textarea id="copilot-prompt" ref={fieldRef} rows={2} maxLength={4000} value={prompt}
                onChange={event => setPrompt(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault(); void send();
                  }
                }}
                placeholder={image ? 'Ask about this chart or say what to do next…' : 'Talk to Stragy — edit the strategy, run research, or attach a chart…'}/>
              <div className="chat-input-actions">
                <input ref={fileRef} type="file" hidden accept="image/png,image/jpeg" aria-label="Attach chart image"
                  onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void attach(file); }}/>
                <button type="button" className="chat-action chat-attach" aria-label={image ? 'Replace attached chart' : 'Attach chart'} title="Attach a PNG or JPEG chart, up to 5 MiB"
                  disabled={busy} onClick={() => fileRef.current?.click()}>
                  <Paperclip size={17} aria-hidden="true"/><span>{image ? 'Replace' : 'Attach chart'}</span>
                </button>
                <label className="agent-model-picker">
                  <span>Model</span>
                  <select aria-label="Model" value={activeModelKey} disabled={busy || models.length === 0}
                    onChange={event => void chooseModel(event.target.value)}>
                    {!models.some(model => model.provider + '::' + model.id === activeModelKey) && <option value={activeModelKey}>{activeModelKey || 'Loading models…'}</option>}
                    {(['openrouter', 'opencode-go'] as const).map(provider => {
                      const list = models.filter(model => model.provider === provider);
                      if (!list.length) return null;
                      return <optgroup key={provider} label={provider === 'opencode-go' ? 'OpenCode Go' : 'OpenRouter'}>
                        {list.map(model => <option key={model.provider + '::' + model.id} value={model.provider + '::' + model.id}>
                          {model.label}{model.vision ? ' · reads charts' : ' · text only'}{model.available ? '' : ' · key missing'}
                        </option>)}
                      </optgroup>;
                    })}
                  </select>
                </label>
                <div className="chat-send">
                  {busy && <button type="button" onClick={() => abortRef.current?.abort()}>Cancel</button>}
                  <button type="submit" aria-label="Send request" title="Send request (Enter)" disabled={busy || !prompt.trim() || imageNeedsVision}>
                    <ArrowUp size={21} aria-hidden="true"/>
                  </button>
                </div>
              </div>
            </div>
          </form>
        </div>
      </div>
      {welcome && !image && <ResearchStarters dataMode={dataMode} disabled={busy}
        onSubmit={text => { fieldRef.current?.focus(); void send(text); }}/>}
    </div>
  </section>;
}

export default AgentChatDock;
