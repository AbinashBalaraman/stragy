import { visitorLibrary } from '../../client/visitorLibrary';
import { comparisonDraftRequest, visitorComparison } from '../../client/visitorComparison';
import { visitorAnalytics } from '../../client/visitorAnalytics';
import { visitorRuleEdit } from '../../client/visitorRules';
import { visitorControlEdit } from '../../client/visitorControls';
import { renderRuleInPlainLanguage } from '../../shared/strategy/renderPlainLanguage';
import { visitorScanner,applyVisitorScannerView,SCANNER_TABS, DEFAULT_VISITOR_SCANNER_SCOPE,type VisitorScannerSelection,type VisitorScannerScope,type VisitorScannerRow } from '../../client/visitorScanner';
import { parseVisitorAction, type VisitorAction } from '../../client/visitorActions';
import { checkedIntent, visitorIntent, readSentence, blockConditionalJob } from '../../client/groundedRead';
import { formatMoverResult, moverSide, type MoverSide } from '../../client/moverIntent';
import { strategyWorkflow } from '../../client/strategyWorkflow';
import { ResearchJournal, type JournalView } from './ResearchJournal';
import { journalRequest, chartRequest, type RequestedInterval } from '../../client/visitorWorkspace';
import { visitorClose } from '../../client/visitorClose';
import { scanHandoff, type ScanHandoff } from '../../client/visitorScan';
import { visitorEdit } from '../../client/visitorEdits';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, CornerUpLeft, FileImage, LoaderCircle, Paperclip, Plus, SlidersHorizontal, Trash2, Wrench, X } from 'lucide-react';
import { AttachmentPreview, useChartAttachment, type SubmittedChart } from './ChartAttachment';
import { BuilderSnapshot, CommandBrowser, CopyReply, useChatFind } from './ConversationControls';
import { PinnedResearch } from './PinnedResearch';
import {
  ARCHIVE_KEY, HISTORY_KEY, contextQuestion, describeScreen, describeStrategy, explainTrades, readConversation, writeConversation,
  type ChatMessage, type Conversation, type ScreenMemory,
} from '../../client/researchMemory';
import { ChartMatcher } from './ChartMatcher';
import { ResearchWelcome, ResearchContext, ResearchMark, ResearchStarters } from './ResearchDesk';
import type { BacktestResponse, StrategyAST, SymbolMeta } from '../../shared/strategy/types';
import { snapshotStrategy } from '../../client/workspace';
import { canonicalStrategySignature, exitRuleCompatibility } from '../../shared/strategy/backtestReview';
import { assertProposalCurrent, parseStrategyProposal, type StrategyProposal } from '../../shared/contracts/ai-proposal';
import { examples, requestMarketTool } from '../../client/marketTools';
import { ApiError, requestScan, type ScanResult } from '../../client/api';
import { requestResearchChat } from '../../client/researchChat';
import type { ResearchScreenPlan } from '../../shared/contracts/research-chat';
import { ScreenResultCard } from './ScreenResultCard';
import { BacktestResultCard } from './BacktestResultCard';
import { BacktestReviewCard } from './BacktestReviewCard';
import type { BacktestReview, ReviewSource } from './types';
import { summarizeRunData } from './runSummary';
import {
  classifyReviewReply,
  isImmediateDemoCommand,
  parseBacktestIntent,
  resolveStock,
  reviewCutoff,
  type ReviewReply,
} from './researchFollowUp';

export type { ChatMessage } from '../../client/researchMemory';

export type CopilotVariant = 'full' | 'dock';

interface Props {
  scannerScope?:VisitorScannerScope;
  scannerRow?:VisitorScannerRow;
  onOpenScanner?:(selection:VisitorScannerSelection)=>void;
  onResetScanner?:()=>void;
  onVisitorAction?: (action:VisitorAction) => Promise<string>;
  onComparisonDraft?: (runId:string)=>BacktestResponse|undefined;
  onCompactBacktest?: () => void;
  recentRuns?: BacktestResponse[];
  strategy: StrategyAST;
  dataMode?: 'real' | 'demo' | 'unknown';
  onApplyVariation?: (strategy: StrategyAST) => boolean | void | Promise<boolean | void>;
  onClose?: () => void;
  onResearchBacktest?: (strategy: StrategyAST, asOf?: string) => Promise<BacktestResponse | null | void>;
  variant?: CopilotVariant;
  symbols?: SymbolMeta[];
  onOpenDetails?: (result: BacktestResponse) => void;
  newConversationSignal?: number;
  onCancelResearch?: () => void;
  onSaveStrategy?: (strategy: StrategyAST) => Promise<{ name: string } | void>;
}

type Proposal = StrategyProposal & { sourceSnapshot: string; validatedCandidate: StrategyAST };

const containsCredential = (text: string) => /\bsk-[a-zA-Z0-9_-]{8,}|\bBearer\s+\S+|\b(?:password|passphrase|api[_ -]?key)\s*[:=]/i.test(text);

const methodLabel = (method: string, provider: { name: string; model: string | null; aiGenerated: boolean }): string => {
  if (method === 'external_ai' && provider.name === 'get_research_context') return 'Read-only context tool · requested by OpenRouter, answered locally';
  if (provider.aiGenerated) return 'AI-generated via ' + provider.name + (provider.model && !provider.name.endsWith(provider.model) ? ' / ' + provider.model : '') + ' · verify factual claims with data';
  if (method === 'local_heuristic') return 'Local keyword rules · not AI';
  if (method === 'rule_parser') return 'Built-in rule parser · not AI';
  return 'Unavailable · no result was invented';
};

/** A run may only complete the exact reviewed strategy on the same instrument and cutoff. */
function isCurrentReviewResult(result: BacktestResponse | null | void | undefined, review: BacktestReview): result is BacktestResponse {
  if (!result || typeof result !== 'object') return false;
  if (typeof result.backtestId !== 'string'
    || !result.metrics || typeof result.metrics !== 'object'
    || !Array.isArray(result.bars) || !Array.isArray(result.trades)) return false;
  if (result.symbol?.ticker !== review.symbol.ticker || result.symbol?.id !== review.symbol.id) return false;
  if (result.strategy?.universe?.symbolId !== review.symbol.id) return false;
  const resultSignature = canonicalStrategySignature(result.strategy);
  if (!resultSignature || resultSignature !== review.strategySignature) return false;
  if (review.asOf && summarizeRunData(result).observedThrough !== review.asOf) return false;
  return true;
}

/**
 * The primary Stragy research conversation. It reuses the validated proposal and
 * screen contracts, keeps apply/save/run separate, and only executes a backtest
 * after an explicit review, except for opt-in, exact local demo requests.
 */
export const AiCopilotDock: React.FC<Props> = ({
  strategy,
  dataMode = 'unknown',
  onApplyVariation,
  onClose,
  onResearchBacktest,
  variant = 'dock',
  symbols = [],
  onOpenDetails,
  newConversationSignal,
  onCancelResearch,
  onSaveStrategy,
  onVisitorAction,
  onComparisonDraft,
  onCompactBacktest,
  recentRuns = [],scannerScope=DEFAULT_VISITOR_SCANNER_SCOPE,scannerRow,onOpenScanner,onResetScanner,
}) => {
  const [initial] = useState(() => readConversation(HISTORY_KEY));
  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages);
  const [archived, setArchived] = useState<Conversation>(() => readConversation(ARCHIVE_KEY));
  const [memory, setMemory] = useState<ScreenMemory | null>(initial.context);
  const [restored, setRestored] = useState(Boolean(initial.context));
  const [expanded, setExpanded] = useState(false);
  const [privateAI, setPrivateAI] = useState(false);
  const [privateAvailable, setPrivateAvailable] = useState(false);
  const [modelPins, setModelPins] = useState<{id:string;label:string}[]>([]);
  const [modelChoice, setModelChoice] = useState('');
  const [modelNote, setModelNote] = useState('');
  const [scannerReview,setScannerReview]=useState<{command:VisitorScannerSelection;description:string;mode:string;draft:string}>();
  const seenScanner=useRef<VisitorScannerRow|undefined>(undefined);
  const journalView=useRef<JournalView>(null),chartCorrection=useRef(false);
  const [chartInterval,setChartInterval]=useState<RequestedInterval>();
  const [chartTickers,setChartTickers]=useState<string>();
  const [chartOpen,setChartOpen]=useState(false);
  const [sentChart, setSentChart] = useState<SubmittedChart>();
  const [chartBusy, setChartBusy] = useState(false);
  const chartSerial = useRef(0);
  const chartStart = useRef<HTMLElement>(null);
  const [replacedPrompt, setReplacedPrompt] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const options = useRef<HTMLDetailsElement>(null);
  const find = useChatFind(messages);
  const [simulationLab,setSimulationLab]=useState(false);
  const [historyLab,setHistoryLab]=useState(false);
  const [calendarLab,setCalendarLab]=useState(false);
  const [sessionLab,setSessionLab]=useState(false);
  const [eventsLab,setEventsLab]=useState(false);
  const [localTools, setLocalTools] = useState(false);
  const [trustedDemo, setTrustedDemo] = useState(false);
  const [toolEvidence, setToolEvidence] = useState('');
  const autoRun = useRef<string | null>(null);
  const [journalDirection,setJournalDirection]=useState<MoverSide>('both');
  const [journalChart,setJournalChart]=useState<unknown>();
  const marketSide=useRef<MoverSide>('both');
  const marketRead = useRef<string|undefined>(undefined);
  const marketScan = useRef<ScanHandoff|null>(null);
  const marketRequest = useRef<AbortController | null>(null);
  const passphrase = useRef<HTMLInputElement>(null);
  const checkPrivateChat = async () => {
    try {
      const response = await fetch('/api/ai/status', { mode: 'same-origin', redirect: 'error', cache: 'no-store' });
      const status = response.ok ? await response.json() : {};
      setPrivateAvailable(status.privateChatAvailable === true);
      if (status.privateChatAvailable === true) {
        const listed = await fetch('/api/v2/ai/settings', { mode: 'same-origin', redirect: 'error', cache: 'no-store' });
        const settings = listed.ok ? await listed.json() : null;
        if (settings && Array.isArray(settings.freePins)) {
          setModelPins(settings.freePins.map((pin: {id:string;label:string}) => ({ id: pin.id, label: pin.label })));
          setModelChoice(settings.model ?? '');
        }
      }
      setLocalTools(status.localToolsAvailable === true);
      setHistoryLab(status.chartHistoryAvailable===true);
      setCalendarLab(status.chartCalendarAvailable===true);
      setSessionLab(status.chartSessionAvailable===true);
      setEventsLab(status.chartEventsAvailable===true);
      setSimulationLab(status.localToolsAvailable===true && status.chartSimulationAvailable===true);
      if (!status.localToolsAvailable) setTrustedDemo(false);
      return status.localToolsAvailable === true;
    } catch {
      setPrivateAvailable(false);
      setTrustedDemo(false);
      setLocalTools(false);
      setSimulationLab(false);
      setHistoryLab(false);
      setCalendarLab(false);
      setSessionLab(false);
      setEventsLab(false);
      return false;
    }
  };
  const [shareContext, setShareContext] = useState(false);
  const [shareTurns, setShareTurns] = useState(false);
  // This optional, in-memory window never includes restored text, local
  // approvals, job responses or account records. It resets with the chat.
  const turns = useRef<{ role: 'user' | 'assistant'; text: string }[]>([]);
  // Per-chat history never crosses an explicit private access boundary, even
  // if a response from the previous window arrives after locking.
  const togglePrivateAI = (allowed: boolean) => {
    marketRead.current = undefined;
    marketScan.current = null;
    turns.current = [];
    setShareTurns(false);
    setShareContext(false);
    if (!allowed) {
      setTrustedDemo(false);
      autoRun.current = null;
      marketRequest.current?.abort();
    }
    setPrivateAI(allowed);
  };
  const saveModel = async (id: string) => {
    if (!id) return;
    const pass = passphrase.current?.value?.trim() ?? '';
    if (!pass) { setModelNote('Paste the passphrase below to change the model.'); return; }
    try {
      const response = await fetch('/api/v2/ai/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Stragy-AI-Access': pass },
        body: JSON.stringify({ provider: 'openrouter', model: id }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        setModelNote(body?.error?.message ?? 'The server refused the model change.');
        return;
      }
      setModelChoice(id);
      setModelNote('Saved. Applies to the whole workspace, not only this chat.');
    } catch { setModelNote('Could not reach the server.'); }
  };
  const privateLocked = privateAvailable && !privateAI;
  const [archiveFailed, setArchiveFailed] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [screenPlan, setScreenPlan] = useState<ResearchScreenPlan | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [scanPending, setScanPending] = useState(false);
  const [scanError, setScanError] = useState('');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [allowLocal, setAllowLocal] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [applied, setApplied] = useState<string | null>(null);
  const [applyStatus, setApplyStatus] = useState('');
  const [clipboardStatus, setClipboardStatus] = useState('');
  const [saveStatus, setSaveStatus] = useState('');
  const [historyStatus, setHistoryStatus] = useState('Chat history stays in this browser.');
  const [review, setReview] = useState<BacktestReview | null>(null);
  const [reviewStatus, setReviewStatus] = useState<'idle' | 'running' | 'complete' | 'cancelled'>('idle');
  const [reviewError, setReviewError] = useState('');
  const completedCutoff = useRef<string | undefined>(undefined);
  const focusConversation = useRef(false);
  const [validatedResult, setValidatedResult] = useState<BacktestResponse | null>(null);
  const [awaitingSymbolFor, setAwaitingSymbolFor] = useState<{source: ReviewSource; asOf?: string} | null>(null);
  const [lastContext, setLastContext] = useState<ReviewSource | null>(null);
  const pendingApply = useRef<{ id: string; snapshot: string } | null>(null);
  const clipboardGeneration = useRef(0);
  const revision = useRef(0);
  const generation = useRef(0);
  const runGeneration = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const seenNewChat = useRef(newConversationSignal ?? 0);
  const reviewRef = useRef<BacktestReview | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const lastReply = useRef<HTMLElement | null>(null);
  const reviewStart = useRef<HTMLDivElement | null>(null);
  const activeCard = useRef<HTMLElement>(null);
  const lastCard = useRef<unknown>(undefined);
  const snapshot = JSON.stringify(strategy);
  const full = variant === 'full';
  const demo = dataMode === 'demo';
  useEffect(() => {
    if (demo && ['127.0.0.1', 'localhost'].includes(window.location.hostname)) void checkPrivateChat();
    else { setTrustedDemo(false); setLocalTools(false); }
  }, [demo]);
  const activeMemory = memory && (memory.mode === dataMode || (!restored && dataMode === 'unknown')) ? memory : null;
  const focusedSymbol = activeMemory?.focus && symbols.find(item =>
    item.id === activeMemory.focus!.id && item.ticker === activeMemory.focus!.ticker);
  const screenDefinition = screenPlan ?? activeMemory;
  const savedScreenOnly = lastContext === 'workspace' && !!activeMemory;
  const busy = loading || scanPending || reviewStatus === 'running';
  const chartsEnabled = demo || dataMode === 'real';
  const attachment = useChartAttachment(chartsEnabled && !busy && !chartOpen, dataMode);
  const inlineChart = sentChart?.mode === dataMode && chartsEnabled ? sentChart : undefined;
  // A late status response cannot elevate an already-open local file review.
  const archiveOnly = demo && (!localTools || !!inlineChart?.archiveOnly);
  const builderTicker = symbols.find(symbol => symbol.id === strategy.universe.symbolId)?.ticker;

  function closeChart() {
    setChartOpen(false);
    setSentChart(undefined);
    setChartBusy(false);
  }
  useEffect(() => {
    if (!chartsEnabled || (sentChart && sentChart.mode !== dataMode)) closeChart();
  }, [dataMode, chartsEnabled, sentChart]);
  useEffect(() => {
    const hide = (event: Event) => {
      const detail = options.current;
      if (detail?.open && event.target instanceof Node && !detail.contains(event.target)) detail.open = false;
    };
    document.addEventListener('pointerdown', hide);
    return () => document.removeEventListener('pointerdown', hide);
  }, []);
  const insertPrompt = (value: string) => {
    setReplacedPrompt(prompt);
    setPrompt(value);
    field.current?.focus();
  };

  useEffect(() => {
    reviewRef.current = review;
  }, [review]);

  useEffect(() => {
    if (pendingApply.current) {
      const pending = pendingApply.current;
      let matches = false;
      try { matches = JSON.stringify(snapshotStrategy(strategy)) === pending.snapshot; } catch { /* Invalid workspaces cannot confirm an apply. */ }
      if (matches) {
        setApplied(pending.id);
        setApplyStatus('Draft applied to the workspace. The assumptions are in the builder; no backtest or broker order was executed.');
      } else {
        setApplyStatus('Workspace changed, but applying this draft was not confirmed.');
      }
      pendingApply.current = null;
    }
    setScannerReview(undefined);
    revision.current++;
    marketRead.current = undefined;
    marketScan.current = null;
    setAwaitingSymbolFor(null);
    generation.current++;
    clipboardGeneration.current++;
    runGeneration.current++;
    if (reviewRef.current) {
      reviewRef.current = null;
      setReview(null);
      setReviewStatus('idle');
      setReviewError('');
      setError('The workspace changed, so the previous backtest review was set aside. Prepare a fresh review. Nothing was run.');
    }
    setValidatedResult(null);
    abort.current?.abort();
    setLoading(false);
    setScanPending(false);
    setScanError('');
    if (!pendingApply.current) setProposal(null);
    setClipboardStatus('');
    setSaveStatus('');
  }, [snapshot]);

  useEffect(() => () => {
    generation.current++;
    clipboardGeneration.current++;
    runGeneration.current++;
    pendingApply.current = null;
    abort.current?.abort();
  }, []);

  useEffect(() => {
    const saved = writeConversation(HISTORY_KEY, { messages, context: memory });
    setHistoryStatus(!saved ? 'Chat history was not saved: browser storage is unavailable or full.'
      : messages.length || memory ? 'Chat history saved in this browser.' : 'Chat history stays in this browser.');
  }, [messages, memory]);

  useEffect(() => {
    if ((newConversationSignal ?? 0) !== seenNewChat.current) {
      seenNewChat.current = newConversationSignal ?? 0;
      clearConversation();
    }
    // clearConversation intentionally reads the latest state through function scope.
  }, [newConversationSignal]);

  useEffect(() => {
    // Land at the heading of a fresh result, not its footnotes. Once it has
    // been read, keep ordinary follow-ups anchored to the latest reply.
    const card = validatedResult ?? proposal ?? scanResult ?? screenPlan;
    const fresh = card && lastCard.current !== card;
    lastCard.current = card;
    if (inlineChart) {
      chartStart.current?.scrollIntoView?.({block:'start'});
      return;
    }
    if (focusConversation.current || messages.at(-1)?.methodLabel === 'From this workspace · no AI call') {
      lastReply.current?.scrollIntoView?.({ block: 'center' });
      return;
    }
    if (review && reviewStart.current) {
      reviewStart.current.scrollIntoView?.({ block: 'start' });
      return;
    }
    if (fresh && activeCard.current) {
      activeCard.current.scrollIntoView?.({ block: 'start' });
      return;
    }
    if (card && lastReply.current) {
      lastReply.current.scrollIntoView?.({ block: 'center' });
      return;
    }
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, review, screenPlan, scanResult, proposal, validatedResult, scanError, error, inlineChart]);

  const append = (sender: ChatMessage['sender'], text: string, extras: Pick<ChatMessage, 'methodLabel' | 'warnings'> = {}, focus = false) => {
    focusConversation.current = focus;
    setMessages(old => [...old, {
      id: Date.now() + '-' + old.length,
      sender,
      text: text.slice(0, 6000),
      timestamp: Date.now(),
      ...extras,
    }].slice(-40));
  };

  const archive = (value: Conversation) => {
    setArchived(value);
    setArchiveFailed(!writeConversation(ARCHIVE_KEY, value));
  };

  const resetConversation = (next: Conversation = { messages: [], context: null }) => {
    setJournalChart(undefined);
    generation.current++;
    runGeneration.current++;
    clipboardGeneration.current++;
    abort.current?.abort();
    onCancelResearch?.();
    setScannerReview(undefined);onResetScanner?.();
    setMessages(next.messages);
    setMemory(next.context);
    setRestored(Boolean(next.context));
    setExpanded(false);
    setShareContext(false);
    setShareTurns(false);
    setPrivateAI(false);
    setTrustedDemo(false);
    setToolEvidence('');
    marketRequest.current = null;
    closeChart();setChartTickers(undefined);setChartInterval(undefined);chartCorrection.current=false;
    attachment.clear();
    find.clear();
    setReplacedPrompt('');
    if (options.current) options.current.open = false;
    completedCutoff.current = undefined;
    autoRun.current = null;
    marketRead.current = undefined;
    marketScan.current = null;
    turns.current = [];
    reviewRef.current = null;
    setPrompt('');
    setLoading(false);
    setScanPending(false);
    setScanResult(null);
    setScanError('');
    setScreenPlan(null);
    setProposal(null);
    setReview(null);
    setReviewStatus('idle');
    setReviewError('');
    setValidatedResult(null);
    setAwaitingSymbolFor(null);
    setLastContext(null);
    setError('');
    setApplied(null);
    setApplyStatus('');
    setClipboardStatus('');
    setSaveStatus('');
    pendingApply.current = null;
  };

  const clearConversation = () => {
    if (messages.length) archive({ messages, context: memory });
    resetConversation();
  };

  const forgetContext = () => resetConversation({ messages, context: null });

  const restorePreviousConversation = () => {
    archive({ messages, context: memory });
    resetConversation(archived);
  };

  const cancelPendingRequest = () => {
    generation.current++;
    abort.current?.abort();
    setLoading(false);
    setScanPending(false);
    setScanError('Cancelled. No results were confirmed.');
  };

  function selectBaseContext(sourceType: ReviewSource): { strategy: StrategyAST; asOf?: string; sourceLabel: string; assumptions: string[] } | null {
    if (sourceType === 'workspace') {
      return {
        strategy,
        sourceLabel: (demo ? 'Generated demo bars · ' : '') + 'Workspace strategy “' + strategy.name + '”',
        assumptions: ['The current builder rules, exits, risk, execution and costs are frozen for this review. Testing another stock does not edit the builder.'],
      };
    }
    if (sourceType === 'screen' && screenDefinition) {
      return {
        strategy: screenDefinition.strategy,
        asOf: activeMemory?.asOf ?? scanResult?.observationDates?.latest ?? scanResult?.asOf ?? screenDefinition.asOf,
        sourceLabel: (demo ? 'Generated demo bars · ' : '') + 'Read-only screen “' + screenDefinition.strategy.name + '” plus your current workspace exits, sizing, execution and costs',
        assumptions: screenDefinition.assumptions,
      };
    }
    if (sourceType === 'draft' && proposal) {
      return {
        strategy: proposal.validatedCandidate,
        sourceLabel: (demo ? 'Generated demo bars · ' : '') + 'Reviewed draft “' + proposal.validatedCandidate.name + '”',
        assumptions: [...proposal.changes, ...proposal.warnings],
      };
    }
    return null;
  }

  const currentBaseType = (): ReviewSource | null => {
    if (lastContext === 'workspace') return 'workspace';
    if (lastContext === 'screen' && screenDefinition) return 'screen';
    if (lastContext === 'draft' && proposal) return 'draft';
    if (screenDefinition) return 'screen';
    if (proposal) return 'draft';
    return null;
  };

  /** A new strategy, screen, change or backtest request supersedes an unapproved review. */
  const supersedeReview = () => {
    if (!reviewRef.current) return;
    runGeneration.current++;
    reviewRef.current = null;
    setReview(null);
    setReviewStatus('idle');
    setReviewError('');
    append('assistant', 'The previous backtest review was set aside because you started a new research request. Nothing was run.');
  };

  const prepareReview = (sourceType: ReviewSource, symbol: SymbolMeta, asOfOverride?: string, requested = false, scanDraft?: StrategyAST) => {
    supersedeReview();
    const base = scanDraft ? { strategy:scanDraft,asOf:asOfOverride,sourceLabel:'Generated demo · exact screen definition',
      assumptions:['The scan’s rules, current match, exits and costs are frozen for this review. Builder is unchanged.'] } : selectBaseContext(sourceType);
    if (!base) {
      append('assistant', 'There is no reviewed screen or draft to test. Describe a screen first, then ask to backtest it on a stock.');
      return;
    }
    try {
      let candidate: StrategyAST;
      if (sourceType === 'screen') {
        const incompatible = exitRuleCompatibility(strategy.rules.exit, base.strategy.indicators, strategy.indicators);
        if (incompatible) throw new Error(incompatible);
        candidate = snapshotStrategy({
          ...base.strategy,
          universe: { ...base.strategy.universe, symbolId: symbol.id, instrumentId: 'legacy:' + symbol.id, ticker: symbol.ticker },
          rules: { ...base.strategy.rules, exit: strategy.rules.exit },
          risk: strategy.risk,
          execution: strategy.execution,
          costs: strategy.costs,
        }, symbol.id);
      } else {
        candidate = snapshotStrategy(base.strategy, symbol.id);
      }
      const strategySignature = canonicalStrategySignature(candidate);
      if (!strategySignature) throw new Error('The reviewed strategy did not pass canonical validation. Nothing was run.');
      // A strategy name may mention a different stock. Only the selected ID
      // identifies the Builder instrument, even when the review targets another.
      let builderNote: string | undefined;
      if (sourceType === 'workspace' && strategy.universe.symbolId !== symbol.id) {
        const builder = symbols.find(item => item.id === strategy.universe.symbolId);
        builderNote = builder
          ? 'Builder stays on ' + builder.ticker + '.'
          : 'Builder stock unverified. Your draft stays unchanged.';
      }
      const next: BacktestReview = {
        id: 'review_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        strategy: candidate,
        symbol,
        asOf: asOfOverride ?? (sourceType === 'screen' ? scanResult?.matches.find(match => match.symbolId === symbol.id)?.lastDate : undefined) ?? base.asOf,
        sourceLabel: base.sourceLabel,
        generated: demo,
        sourceType,
        builderNote,
        assumptions: base.assumptions,
        originSnapshot: JSON.stringify(strategy),
        strategySignature,
      };
      if (sourceType === 'screen' && activeMemory) {
        setMemory({ ...activeMemory, asOf: next.asOf ?? activeMemory.asOf, focus: { id: symbol.id, ticker: symbol.ticker } });
      }
      setValidatedResult(null);
      setLastContext(sourceType);
      setReview(next);
      setReviewStatus('idle');
      setReviewError('');
      setAwaitingSymbolFor(null);
      if (requested && demo && localTools && trustedDemo && onResearchBacktest) {
        autoRun.current = next.id;
        append('assistant', 'Running a generated backtest on ' + symbol.ticker + (next.asOf ? ' through ' + next.asOf : '') + '. Builder and broker accounts stay unchanged.');
        return;
      }
      append('assistant', 'I prepared a backtest review for ' + symbol.ticker + '. Nothing has been applied or run. Review the assumptions, then choose “Use these assumptions and run”.');
    } catch (caught) {
      setReviewError((caught as Error).message);
      setReviewStatus('idle');
      setReview(null);
      append('assistant', 'The backtest review could not be prepared: ' + (caught as Error).message + ' Nothing was run.');
    }
  };

  useEffect(()=>{
    if (!scannerRow || scannerRow===seenScanner.current) return;
    seenScanner.current=scannerRow;
    const target=symbols.find(row=>row.id===scannerRow.symbolId && row.ticker===scannerRow.ticker);
    const date=scannerRow.asOf;
    setScannerReview(undefined);
    if (chartOpen) {
      append('assistant','Close the chart before selecting a scanner result. Nothing was run.',{},true);
      return;
    }
    if (!target || !/^\d{4}-\d{2}-\d{2}$/.test(date) || busy) {
      append('assistant','This scanner row is no longer current. Return to its dated results and choose it again.',{},true);
      return;
    }
    prepareReview('workspace',target,date);
    // Only the explicit scanner-row callback is an interaction, never a re-render.
  },[scannerRow]);

  const askForSymbol = (source: ReviewSource, detail: string, asOf?: string) => {
    setAwaitingSymbolFor({source, asOf});
    append('assistant', detail);
  };

  const clarifyExcludedStock = (sourceType: ReviewSource, asOf?: string) =>
    askForSymbol(sourceType, 'Which stock should I use instead? Reply with one NSE ticker. No review was prepared and nothing was run.', asOf);

  const handleBacktestFollowUp = (text: string, stockQuery: string | null, sourceType = currentBaseType(), asOf?: string) => {
    supersedeReview();
    setAwaitingSymbolFor(null);
    if (!sourceType) {
      append('assistant', 'I do not have a validated screen or draft to test yet. Ask “Backtest my strategy” to review the builder, or describe a screen first (for example, “Find Nifty 50 RSI oversold stocks after recently overbought”), then say “backtest this on RELIANCE”.');
      return;
    }
    if (!symbols.length) {
      append('assistant', 'The NSE symbol list is unavailable, so I cannot safely identify that stock. Choose Retry instruments, then ask again. Nothing was run.');
      return;
    }
    if (asOf && sourceType === 'screen') {
      append('assistant', 'A screen uses its own observation date. To choose a cutoff, ask to backtest your builder strategy through YYYY-MM-DD. Nothing was run.');
      return;
    }
    // A failed or partial ticker parse is never authority to run the default.
    const intent = parseBacktestIntent(text);
    if (sourceType === 'workspace' && intent.kind === 'workspace' && stockQuery === null) {
      const selected = symbols.find(symbol => symbol.id === strategy.universe.symbolId);
      if (selected) prepareReview('workspace', selected, asOf, isImmediateDemoCommand(text));
      else askForSymbol('workspace', 'The builder stock is not in this list. Which available stock should I test? Nothing was run.', asOf);
      return;
    }
    if (sourceType === 'workspace' && stockQuery === '') {
      askForSymbol('workspace', 'Which stock should I test the builder on? Nothing was run.', asOf);
      return;
    }
    const resolution = resolveStock(stockQuery, text, symbols);
    if (resolution.status === 'excluded') return clarifyExcludedStock(sourceType, asOf);
    if (resolution.status === 'resolved') {
      prepareReview(sourceType, resolution.symbol, asOf, isImmediateDemoCommand(text,resolution.symbol.ticker));
      return;
    }
    if (resolution.status === 'ambiguous') {
      askForSymbol(sourceType, 'I found more than one possible stock: ' +
        resolution.candidates.map(candidate => candidate.ticker + ' (' + candidate.name + ')').join(', ') +
        '. Reply with the exact NSE ticker to use. Nothing was run.', asOf);
      return;
    }
    askForSymbol(sourceType, 'Which stock should I test “' + selectBaseContext(sourceType)?.strategy.name + '” on? Reply with an NSE ticker such as RELIANCE. Nothing was run.', asOf);
  };

  const handleAwaitingSymbol = (text: string, override?: string): boolean => {
    if (!awaitingSymbolFor) return false;
    const {source, asOf} = awaitingSymbolFor;
    const date = override ?? asOf;
    if (date && source === 'screen') {
      handleBacktestFollowUp(text, text, source, date);
      return true;
    }
    if (/\b(?:cancel|never\s+mind|stop|forget\s+it)\b/i.test(text) || /^(?:no|nope|nah)\b/i.test(text)) {
      setAwaitingSymbolFor(null);
      append('assistant', 'No backtest was prepared. Nothing was run.');
      return true;
    }
    if (!symbols.length) {
      append('assistant', 'The NSE symbol list is unavailable, so I cannot safely identify that stock.');
      return true;
    }
    const resolution = resolveStock(text, text, symbols);
    if (resolution.status === 'excluded') {
      clarifyExcludedStock(source, date);
      return true;
    }
    if (resolution.status === 'resolved') {
      prepareReview(source, resolution.symbol, date);
      return true;
    }
    if (resolution.status === 'ambiguous') {
      askForSymbol(source, 'Which one did you mean? ' +
        resolution.candidates.map(candidate => candidate.ticker + ' (' + candidate.name + ')').join(', ') +
        '. Reply with the exact NSE ticker. Nothing was run.', date);
      return true;
    }
    setAwaitingSymbolFor(null);
    return false;
  };

  const runReview = async () => {
    if (!review || reviewStatus === 'running' || !onResearchBacktest) return;
    if (review.originSnapshot !== JSON.stringify(strategy)) {
      setReviewError('The workspace changed after this review was prepared. Prepare a fresh review so the assumptions match. Nothing was run.');
      return;
    }
    const owned = ++runGeneration.current;
    setReviewStatus('running');
    setReviewError('');
    setValidatedResult(null);
    try {
      const outcome = await onResearchBacktest(review.strategy, review.asOf);
      if (runGeneration.current !== owned) return;
      if (reviewRef.current?.id !== review.id || !isCurrentReviewResult(outcome, review)
          || (dataMode !== 'unknown' && summarizeRunData(outcome).mode !== dataMode)) {
        setReviewStatus('idle');
        setReviewError('The run did not return a current validated result. Nothing is presented as complete.');
        append('assistant', 'The backtest did not return a current validated result. No headline was shown and nothing was marked complete.');
        return;
      }
      completedCutoff.current = review.sourceType === 'screen' ? undefined : review.asOf;
      setValidatedResult(outcome);
      reviewRef.current = null;
      setReview(null);
      setReviewStatus('complete');
      append('assistant', 'Backtest completed. The headline below comes from the validated run response; open details for trades, costs and provenance.');
    } catch (caught) {
      if (runGeneration.current !== owned) return;
      setReviewStatus('idle');
      setReviewError((caught as Error).message);
      append('assistant', 'The backtest did not complete. Your review is still open. Nothing will retry automatically.');
    }
  };

  useEffect(() => {
    if (review && autoRun.current === review.id && demo && trustedDemo && localTools && reviewStatus === 'idle') {
      autoRun.current = null; // consume once, including under React strict effects
      void runReview();
    }
  });

  const cancelRun = () => {
    if (reviewStatus !== 'running') return;
    runGeneration.current++;
    onCancelResearch?.();
    setReviewStatus('cancelled');
    append('assistant', 'Research cancelled. No completed result was added to this chat.');
  };

  const dismissReview = () => {
    if (reviewStatus === 'running') cancelRun();
    setReview(null);
    setReviewStatus('idle');
    setReviewError('');
    append('assistant', 'Review dismissed. Nothing was run.');
  };

  const handleApproval = (reply: ReviewReply, text: string): boolean => {
    if (reply === 'assumptions') {
      append('assistant', review
        ? 'The assumptions are selected, but nothing was run. Choose “Use these assumptions and run” or reply with that exact instruction to start the backtest.'
        : 'There is no current backtest review. Ask “Backtest my strategy” or choose a screen to review first. Nothing was run.');
      return true;
    }
    if (!review) {
      if (reply === 'approve') {
        append('assistant', 'There is no current backtest review to approve. Ask “Backtest my strategy” or choose a screen to review first. Nothing was run.');
        return true;
      }
      return false;
    }
    if (reply === 'approve') {
      append('assistant', 'Running the reviewed assumptions now.');
      void runReview();
      return true;
    }
    if (reply === 'reject') {
      if (/\b(?:cancel|dismiss|stop|abort|never\s+mind)\b/i.test(text)) {
        dismissReview();
      } else {
        append('assistant', 'Nothing was run. The review is still open; reply with “use these assumptions and run” only when you want to start it.');
      }
      return true;
    }
    return false;
  };

  const stageLocalDraft = (input:StrategyAST,summary:string,prior?:Proposal) => {
    const candidate = snapshotStrategy(input);
    const next = parseStrategyProposal({
      schemaVersion:2,id:crypto.randomUUID(),status:'draft',createdAt:new Date().toISOString(),
      originatingRevision:revision.current,method:'local_heuristic',provider:{name:'Visitor command',model:null,aiGenerated:false},
      candidate,rationale:summary,
      warnings:prior?.warnings ?? ['Review the changes before applying. No broker or trading action.'],
      changes:[...(prior?.changes ?? []),summary],applied:false,executes:false,
    });
    setMemory(null); setRestored(false); setExpanded(false); setValidatedResult(null);
    setProposal({...next,sourceSnapshot:JSON.stringify(strategy),validatedCandidate:next.candidate});
    setScreenPlan(null); setScanResult(null); setScanError('');
    setReview(null); setReviewStatus('idle'); setAwaitingSymbolFor(null);
    setLastContext('draft'); setApplied(null);
  };

  const submitText = async (raw: string) => {
    const text = raw.trim();
    if (!text || loading || reviewStatus === 'running' || pendingApply.current || (marketRequest.current && !marketRequest.current.signal.aborted)) return;
    if (containsCredential(text)) {
      setError('Remove credentials before asking a research question.');
      return;
    }
    // View-only commands never pass filter text, screenshots or ambiguous chart
    // instructions to a provider. No prior permission is inherited from a reply.
    const correcting=chartCorrection.current;chartCorrection.current=false;
    const journal=journalRequest(text);
    const inBrowser={methodLabel:'In this browser · no AI call'};
    if (/^(?:please )?(?:recap (?:my |the |last )?chart(?: (?:results?|review|search|scan|matches))?|what (?:did|was) (?:my |the |last )?chart(?: (?:show|find|scan|setup|pattern))?|how many (?:stocks|rows|symbols) (?:matched|were (?:checked|compared))(?: (?:the|my) chart)?)[?.!]?$/i.test(text)) {
      // Explicit, labelled recall only. Never parse a transcript as instructions,
      // attach old files, or pass transcript content to a model or price API.
      const receipt=[...messages].reverse().find(m=>m.sender==='assistant'&&m.methodLabel==='Chart review · in this browser');
      append('user',text,{},true);
      append('assistant',receipt?'Last chart receipt in this chat (not a new scan): '+receipt.text:
        'There’s no saved chart receipt in this chat. Attach a chart, compare it and return to chat for a summary. No file was opened.',
        {methodLabel:'Local receipt · not rechecked'},true);
      return;
    }
    if(journal){
      setError('');
      if('clarify' in journal)append('assistant',journal.clarify,inBrowser,true);
      else if(!demo||!localTools||!journalView.current)append('assistant','The research journal is available only in the local demo with tools enabled. No records were read.',inBrowser,true);
      else {
        journalView.current.open(journal.filter);
        append('assistant',journal.filter?'Filtered the research journal in this browser. The search text stays out of the chat.':'Opened the research journal in this browser.',inBrowser,true);
      }
      return;
    }
    const chart=chartRequest(text,dataMode==='real'?'observed':!demo||!localTools?'disabled':simulationLab&&sessionLab?'sessions':'demo',correcting);
    if(chart){
      setError('');
      if('clarify' in chart){
        chartCorrection.current=!!chart.retryInterval;
        append('assistant',demo && !localTools
          ? 'Use “Attach chart” to inspect a pattern or compare your own daily CSV in this browser. Server matching is off here. No image was uploaded or sent.'
          : chart.clarify,inBrowser,true);
      }else{
        supersedeReview();setScannerReview(undefined);setAwaitingSymbolFor(null);
        setChartTickers(undefined);setChartInterval(chart.interval);setChartOpen(true);
        append('assistant','Opened chart review'+(chart.interval?' for '+chart.interval:'')+'. Choose your image and check the settings. No search has run.',inBrowser,true);
      }
      return;
    }
    const pendingDraft = proposal && proposal.id !== applied ? proposal : undefined;
    const localDraft = pendingDraft?.method === 'local_heuristic' && !pendingDraft.provider.aiGenerated &&
      pendingDraft.sourceSnapshot === snapshot && pendingDraft.originatingRevision === revision.current ? pendingDraft : undefined;
    const editText = pendingDraft ? text.replace(/^(?:actually|correction|instead|no),\s*(?=(?:set|change|rename|add|switch)\s)/i,'') : text;
    setScannerReview(undefined);
    const baseDraft = localDraft?.validatedCandidate ?? strategy;
    const edit = strategyWorkflow(editText,baseDraft,symbols,!!localDraft) ?? visitorRuleEdit(editText,baseDraft) ?? visitorControlEdit(editText,baseDraft) ?? visitorEdit(editText,baseDraft,symbols,!!localDraft);
    // Preserve the compact tool's typed evidence for generic template lists when
    // available. Exact saved records and revisions are always browser-local.
    const localTemplateList = demo && localTools && /^(?:please )?(?:list|show(?: me)?) (?:the )?(?:(?:strategy|backtest) )?templates[.!?]?$/i.test(text);
    const library = edit || localTemplateList ? null : visitorLibrary(text);
    const comparison = edit || library ? null : visitorComparison(text);
    const analytics = edit || library || comparison || /^(?:show|list|explain)(?: me)? (?:the |my )?(?:(?:builder|draft) )?costs[?.!]?$/i.test(text) ? null : visitorAnalytics(text);
    const visitor:VisitorAction|null = edit || library ? null : comparison
      ? ('clarify' in comparison ? {kind:'clarify',message:comparison.clarify} : {kind:'comparison',selection:comparison.selection})
      : analytics
      ? ('clarify' in analytics ? {kind:'clarify',message:analytics.clarify} : {kind:'analytics',selection:analytics.selection})
      : parseVisitorAction(text);
    if (visitor?.kind === 'new-chat') { clearConversation(); return; }
    if (visitor?.kind === 'forget-context') { forgetContext(); return; }
    if (visitor?.kind === 'restore-chat') {
      if (archived.messages.length) restorePreviousConversation();
      else append('assistant','There is no previous conversation stored in this browser.',{},true);
      return;
    }
    setToolEvidence('');
    append('user', text);
    setError('');
    setApplyStatus('');
    setSaveStatus('');
    setClipboardStatus('');
    clipboardGeneration.current++;

    const local = {methodLabel:'In this browser · no AI call'};
    if (library) {
      append('assistant',library.message,local,true);
      return;
    }
    const previousRead = marketRead.current;
    const previousSide=previousRead?.startsWith('market_movers ')?marketSide.current:'both';
    marketSide.current='both';
    const previousScan = marketScan.current;
    marketRead.current = undefined;
    marketScan.current = null;
    if (/^(?:help|show (?:chat )?commands|what can (?:you|i) do)\??$/i.test(text)) {
      append('assistant',[
        'Ask for one action at a time. Examples:',
        '“Show my indicators” · “Add EMA(20) as demoEma” · “Add entry rule: close crosses above demoEma” · “Set allocation to 25%”.',
        '“Open sector heatmap in Scanner for NIFTY IT” · “Open scanner calendar” · “Filter scanner trends to bullish”.',
        '“Open the risk tab in Builder” · “Set slippage to 4 basis points” · “Apply this draft” · “Undo last change”.',
        '“Save my strategy as Sandstone” · Load saved strategy "Sandstone" revision 1 · “Open my saved strategies”.',
        '“Sort comparison by net return descending” · “Show comparison drawdown chart”. Use a full ID to inspect a row or say “Prepare a draft from comparison run” followed by its ID.',
        demo ? '“Show demo option chain for TCS in Scanner” · “Select INFY for demo volume profile in Scanner”.' : '',
        demo && localTools ? '“Refresh demo option chain for TCS in Scanner” · “Prefill demo GTT calculator for TCS in Scanner with capital 80000, risk 1.2%, reward 2.5R, trail 0.6%”. Preview is manual.' : '',
        demo && localTools ? '“Prepare comparison stop-loss sweep” · “Prepare comparison rerun”. Check the baseline and confirm the batch in Compare.' : '',
        '“List template categories” · “List saved strategies” · “Download saved strategy "Sandstone" revision 1 as JSON”.',
        '“Show winning trades” · “Show fee explanations” · “Open the sensitivity grid” · “Save my last tested strategy as Cedar”.',
        '“Backtest my strategy on TCS” · “Download my last run as JSON” · “Download the trades CSV” · “Compare my last two backtests”.',
        '“Attach a chart” · “New chat” · “Forget context” · “Restore previous chat”.',
        demo && localTools ? '“Attach a weekly chart” · “Open my research journal” · “Search my journal for TCS” · “Filter journal by 2026-07-15”.' : '',
        demo && localTools ? 'Local generated tools: “How did TCS close?” · “Show NIFTY_50 top gainers” · “Scan NIFTY_50 for RSI below 30 on the daily timeframe.”'
          : dataMode==='real' ? '“How did TCS close?” checks one observed instrument. “Compare my chart with TCS and INFY” allows a reviewed shortlist.' : '',
      ].filter(Boolean).join('\n'),local,true);
      return;
    }
    const comparisonDraft=comparisonDraftRequest(text);
    if (comparisonDraft) {
      supersedeReview();setAwaitingSymbolFor(null);
      if ('clarify' in comparisonDraft) { append('assistant',comparisonDraft.clarify,local,true);return; }
      if (pendingDraft) {append('assistant','Apply or dismiss the pending draft before preparing a comparison copy. Nothing changed.',local,true);return;}
      const source=onComparisonDraft?.(comparisonDraft.runId);
      if (!source || source.backtestId!==comparisonDraft.runId || !symbols.some(s=>s.id===source.symbol.id && s.ticker===source.symbol.ticker)) {
        append('assistant','That exact compatible run is unavailable in the current comparison. Check the full run ID. Nothing changed.',local,true);
        return;
      }
      try {
        const description='Copy the tested strategy for '+source.symbol.ticker+' from comparison run '+source.backtestId+'.';
        stageLocalDraft(source.strategy,description);
        append('assistant',description+' Prepared for review only. Say “Apply this draft” to update Builder.',local);
      } catch {append('assistant','The selected strategy could not be validated. Builder is unchanged.',local,true);}
      return;
    }
    const scanner = visitorScanner(text);
    if (scanner) {
      supersedeReview(); setAwaitingSymbolFor(null);
      if ('clarify' in scanner) { append('assistant',scanner.clarify,local,true); return; }
      if (!onOpenScanner || dataMode === 'unknown') {
        append('assistant','The scanner is unavailable until this workspace loads its instruments.',local,true);
        return;
      }
      const command=scanner.selection;
      const scope=applyVisitorScannerView(scannerScope,command);
      if (dataMode==='real' && command.kind==='row') {
        append('assistant','Choose the dated row in the observed scanner itself. Returning to chat releases its data; I won’t silently refetch an observed universe.',local,true);
        return;
      }
      if (!demo && ['volume_profile','option_chain','gtt_bracket','basis_spreads','derivatives_oi'].includes(scope.tab)) {
        append('assistant','That panel uses modeled demo data, not observed derivatives or trading data. No price request was made.',local,true);
        return;
      }
      if (command.kind==='view' && command.modelSymbol) {
        if (!demo || scannerScope.date) {
          append('assistant',demo ? 'That demo panel is latest-only. Ask “Reset scanner to latest available cutoff” first. No requests made.'
            : 'Modeled panels are for the demo only. No requests made.',local,true);
          return;
        }
        if (command.modelRefresh || command.modelPrefill) {
          if (!localTools) {
            append('assistant','Refreshing or prefilling a model by chat requires local demo tools. Nothing was requested.',local,true);
            return;
          }
          onOpenScanner(command);
          append('assistant',command.modelPrefill
            ? 'Prefilled the demo calculator for '+command.modelSymbol.ticker+'. Check the side and inputs, then preview manually. Nothing was calculated or placed.'
            : 'Requested a refresh of the demo '+SCANNER_TABS[scope.tab]+' for '+command.modelSymbol.ticker+'. This is hypothetical, not live data.',local,true);
          return;
        }
        onOpenScanner(command);
        append('assistant','Opened the modeled '+SCANNER_TABS[scope.tab]+' for '+command.modelSymbol.ticker+'. This is a hypothetical demo only.',local,true);
        return;
      }
      const description=SCANNER_TABS[scope.tab]+' · '+scope.universe+' · '+(scope.date?'through '+scope.date:'latest available session');
      if (!demo || scope.tab==='strategy_matches' && (!trustedDemo || !localTools) && command.kind!=='row') {
        setScannerReview({command,description,mode:dataMode,draft:snapshot});
        append('assistant',description+'. Review the scope below before loading this screen.',local,true);
        return;
      }
      onOpenScanner(command);
      append('assistant',command.kind==='row'?'Requested a review of a row from the loaded scanner. No backtest has started.':'Opened the generated scanner: '+description+'.',local,true);
      return;
    }
    const inspect = /^(?:show|list|explain)(?: me)? (?:the |my )?(?:(builder|draft) )?(indicators|entry rules|exit rules|rules|costs|sizing|risk settings)[?.!]?$/i.exec(text);
    if (inspect) {
      const which=inspect[1]?.toLowerCase(),pending=which==='builder'?undefined:pendingDraft;
      if (which==='draft' && !pending) {append('assistant','There is no pending draft to inspect.',local,true);return;}
      const input=pending?.validatedCandidate??strategy, part=inspect[2].toLowerCase();
      const title=(pending?'Pending draft':'Builder')+' · '+input.name;
      const detail:string[]=[];
      if (part==='indicators') {
        for (const item of input.indicators) detail.push(item.id+' · '+item.type+' · '+Object.entries(item.params).map(([key,v])=>key+' '+v).join(', '));
      } else if (part.endsWith('rules')) {
        for (const side of ['entry','exit'] as const) {
          if (part==='rules'||part.startsWith(side)) input.rules[side].forEach((rule,i)=>detail.push(side+' '+(i+1)+': '+renderRuleInPlainLanguage(rule,input.indicators)));
        }
      } else if (part==='costs') {
        detail.push('Slippage '+input.costs.slippageBps+' bps and ₹'+input.costs.brokerageFlat+' flat brokerage per fill. Illustrative fees: '+(input.costs.applyIndianTaxes?'on':'off')+'.');
      } else {
        detail.push(describeStrategy(input,'Risk settings',symbols.find(row=>row.id===input.universe.symbolId)?.ticker));
        const sizing=input.risk.positionSizing;
        detail.push(sizing.type==='fixedQty'?'Fixed quantity '+sizing.quantity:sizing.type==='fixedFraction'?'Allocation '+Number((sizing.fraction!*100).toFixed(4))+'%':'Risk per trade '+Number((sizing.riskPerTrade!*100).toFixed(4))+'%');
      }
      append('assistant',(title+'\n'+(detail.join('\n')||'None configured.')).slice(0,6000),local,true);
      return;
    }
    if (/^(?:scan|sweep|screen)\b.*\b(?:catalog|exchange|whole|full)\b.*\b(?:live|refresh|re-?check)\b/i.test(text)) {
      append('assistant','A current catalog sweep followed by live refresh is not enabled. The staged local demo cannot verify actual quotes. No substitute screen was run.',local,true);
      return;
    }
    if (/^(?:which|what)\b.*52[- ]week (?:high|low)s?\b.*(?:this week|today)[?.!]?$/i.test(text)) {
      append('assistant','Which universe and completed session should I use? Try “Open 52-week lows in Scanner for NIFTY_50 through 2026-07-15”. The radar is a dated snapshot, not an entire week.',local,true);
      return;
    }
    const supertrend = /^backtest (?:the )?supertrend template on ([a-zA-Z0-9&_-]+) for (\d{4})[.!]?$/i.exec(text);
    if (supertrend) {
      append('assistant','Two templates use Supertrend: “Supertrend Trend Surfer” and “Reliance Supertrend + EMA + Volume Expansion”. Specify the intended template and dates, for example “Backtest supertrend_trend_following on '+supertrend[1].toUpperCase()+' from '+supertrend[2]+'-01-01 to '+supertrend[2]+'-12-31”. Nothing was run.',local,true);
      return;
    }
    if (visitor) {
      if (visitor.kind === 'comparison' && visitor.selection.operation === 'batch') {
        if (!demo || !localTools || pendingDraft || reviewStatus === 'idle' && review) {
          append('assistant',!demo || !localTools ? 'Comparison batches by chat require local generated data. No jobs were started.'
            : 'Finish or dismiss the pending draft or review before preparing a comparison batch. Nothing was run.',local,true);
          return;
        }
      }
      if (visitor.kind === 'apply-draft') {
        if (!proposal || !onApplyVariation || applied === proposal.id) append('assistant','There is no current draft to apply. Prepare a fresh change first.',local,true);
        else { supersedeReview(); await apply(); }
        return;
      }
      if (visitor.kind === 'clarify') { append('assistant',visitor.message,local,true); return; }
      supersedeReview();
      setAwaitingSymbolFor(null);
      // A successful Builder replacement invalidates its draft in the snapshot effect.
      // Read-only navigation, lookups, exports and refused actions must retain pending edits.
      const current = ++generation.current;
      setLoading(true);
      try {
        const response = await onVisitorAction?.(visitor);
        if (current === generation.current) append('assistant',response ?? 'This action is unavailable in this view.',local,true);
      } catch {
        if (current === generation.current) append('assistant','That action was not confirmed. Check your latest draft, the saved revision and this browser’s storage permissions.',local,true);
      } finally {
        if (current === generation.current) setLoading(false);
      }
      return;
    }

    const ordinal = /^(?:please )?backtest (?:the )?(first|second|third|fourth|fifth|[1-9]\d?(?:st|nd|rd|th)?) (?:match|result)[.!]?$/i.exec(text);
    if (ordinal && previousScan) {
      supersedeReview();
      const word = ordinal[1].toLowerCase();
      const n = /^\d/.test(word) ? Number.parseInt(word,10)-1 : ['first','second','third','fourth','fifth'].indexOf(word);
      const row = previousScan.rows[n];
      const target = row && symbols.find(s => s.id === row.symbolId && s.ticker === row.ticker);
      if (!row || !target || !demo || !localTools) {
        append('assistant','That match is not available from this screen. Nothing was run.',local,true);
      } else if (row.source !== 'DETERMINISTIC_DEMO_V1') {
        append('assistant','That match uses a staged overlay. A standard Builder run cannot reproduce its dataset, so nothing was run.',local,true);
      } else {
        if (pendingDraft && JSON.stringify(previousScan.strategy) !== JSON.stringify(pendingDraft.validatedCandidate)) {
          append('assistant','That screen uses different rules from your pending draft. Apply or dismiss the draft before reusing the screen.',local,true);
          return;
        }
        const candidate = snapshotStrategy(previousScan.strategy,target.id);
        stageLocalDraft(candidate,'Reused the exact scan rules, exits, risk and costs for match '+(n+1)+', '+target.ticker+'.');
        prepareReview('draft',target,row.through,false,candidate);
      }
      return;
    }
    // Never silently reinterpret an incomplete scan handoff as a Builder run.
    if (/\b(?:first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)?)\s+(?:match|result)\b/i.test(text)
      && /backtest/i.test(text) && !screenDefinition) {
      supersedeReview();
      append('assistant','Run a fresh screen, then ask to backtest one numbered match. Nothing was run.',local,true);
      return;
    }
    if (/^(?:please )?(?:re-?simulate (?:the )?(?:completed|last) backtest(?: exactly)?|rerun (?:my |the )?last backtest(?: exactly)?)[.!]?$/i.test(text)) {
      supersedeReview();
      if (!demo || !localTools || !trustedDemo) {
        append('assistant','To replay without an extra review, enable generated runs in a local demo. Otherwise open Analytics and choose Re-Simulate. No run was started.',local,true);
        return;
      }
      const held = ++generation.current;
      setLoading(true);
      try {
        const replay = await onVisitorAction?.({kind:'replay'});
        if (held === generation.current) append('assistant',replay ?? 'Replay unavailable.',local,true);
      } catch {
        if (held === generation.current) append('assistant','The replay did not return a verified result.',local,true);
      } finally { if (held === generation.current) setLoading(false); }
      return;
    }
    if (dataMode === 'real' && /\b(?:close|closing price)\b/i.test(text)) {
      const held = ++generation.current;
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      setLoading(true);
      try {
        const close = await visitorClose(text,symbols,controller.signal);
        if (held !== generation.current || controller.signal.aborted) return;
        if (close) {
          supersedeReview();
          append('assistant',close.message,{methodLabel:'Verified close lookup · '+close.source,warnings:close.warnings},true);
          return;
        }
      } catch {
        if (held === generation.current && !controller.signal.aborted) append('assistant','I could not verify that close. No substitute price was used.',local,true);
        return;
      } finally { if (held === generation.current) setLoading(false); }
    }
    const draftScan = /^(?:please )?scan (?:this|the|my) draft (?:on|across|in) (NIFTY[ _]50|NIFTY[ _]IT|BANK[ _]NIFTY|NSE|ALL)(?: (?:on|through) (\d{4}-\d{2}-\d{2}))?[.!]?$/i.exec(text);
    if (draftScan && (!proposal || proposal.sourceSnapshot !== snapshot || !demo || !localTools || !trustedDemo)) {
      append('assistant',!proposal || proposal.sourceSnapshot !== snapshot
        ? 'Prepare a current draft before screening it. No scan was run.'
        : 'This command needs the local demo and generated-run permission in Request options. No scan or AI call was made.',local,true);
      return;
    }
    if (!draftScan && /\bscan (?:this|the|my) draft\b/i.test(text)) {
      append('assistant','Use one explicit scope, such as “Scan this draft on NIFTY_50 on 2026-07-15”. Nothing was run.',local,true);
      return;
    }
    const marketText=text.replace(/^\/market\s*/i,'');
    const explicit=/^\/market(?:\s|$)/i.test(text);
    // A stock-level refusal ("backtest my strategy on no TCS") is not a negated
    // request: let it reach the handler that clarifies the excluded instrument.
    const earlyIntent = parseBacktestIntent(text);
    if (blockConditionalJob(marketText) && earlyIntent.kind !== 'workspace' && earlyIntent.kind !== 'backtest' && !review && !edit) {
      append('assistant','No job was started. I won’t run a conditional or negated request.',local,true);
      return;
    }
    const typed = draftScan && proposal
      ? {request:'market_scan '+JSON.stringify({strategy:proposal.validatedCandidate,universe:draftScan[1].toUpperCase().replace(' ','_'),date:draftScan[2],limit:10})}
      : visitorIntent(text,previousRead);
    if(!typed && /^same request (?:for|on)\b/i.test(marketText)){
      append('assistant','There is no verified lookup to reuse. Please give the ticker or group and the full date and count.',local,true);
      return;
    }
    if (typed && 'request' in typed && typed.request.length > 4000) {
      append('assistant','That definition is too long for the compact tool. Use the full Builder and Market Scanner instead.',local,true);
      return;
    }
    if (typed && 'clarify' in typed) { append('assistant',typed.clarify,local,true); return; }
    if (typed && (!demo || !localTools)) {
      append('assistant',typed.request.startsWith('market_quote ')
        ? 'Live broker quotes are unavailable here. A verified daily close is not a live price.'
        : 'This research tool requires the separate local generated-data workspace. No AI or data provider was queried. Open Market Scanner for the configured data source.',local,true);
      return;
    }
    if (edit) {
      supersedeReview();
      if (pendingDraft && (!localDraft || localDraft.changes.length >= 12)) {
        append('assistant','Apply or dismiss the current draft before adding another local change. I did not merge it with this request.',local,true);
        return;
      }
      if ('clarify' in edit) {
        append('assistant',edit.clarify+(localDraft?' Your earlier draft is still pending.':''),local,true);
        return;
      }
      try {
        stageLocalDraft(edit.next,edit.summary,localDraft);
        append('assistant',edit.summary+(localDraft?' Updated the existing draft.':' Prepared for review.')+' Say “Apply this draft” to change Builder.',local);
      } catch { append('assistant','This proposed change failed validation. Builder is unchanged.',local,true); }
      return;
    }
    if (/^(?:do not|don['’]t|never|cancel|stop) (?:set|change|rename|add|apply|save|load|switch|restore|duplicate|remove|delete|run|replay)\b/i.test(text) &&
      /\b(?:draft|builder|strategy|slippage|brokerage|stop loss|fee|indicator|rsi|library)\b/i.test(text) && !review) {
      append('assistant','No change made.'+(pendingDraft?' Review or dismiss the earlier draft separately.':''),local,true);
      return;
    }
    if (pendingDraft && /^(?:please )?(?:set|change|update|adjust|add|remove|enable|disable|rename|make) .*(?:stop loss|take profit|trailing stop|slippage|brokerage|fees?|indicator|entry rule|exit rule|sizing|quantity|allocation)\b/i.test(text)) {
      supersedeReview();
      append('assistant','That edit cannot be combined safely. Apply or dismiss the earlier draft first. Nothing changed or went to AI.',local,true);
      return;
    }
    const compareTickers = /^(?:please )?compare (?:a |this |my )?chart (?:with|against|on) (.{1,150})[.!]?$/i.exec(text);
    if (compareTickers) {
      const names=compareTickers[1].replace(/[.!]$/,'').replace(/ (?:and|&) /i,', ').toUpperCase().split(',').map(value=>value.trim());
      if (dataMode!=='real' || names.length>3 || names.some(name=>! /^(?:(?:NSE|BSE):)?[A-Z0-9][A-Z0-9&._-]{0,35}$/.test(name))) {
        append('assistant',demo?'The selected-stock comparison needs observed data. Choose “Attach chart” for a separate '+(localTools?'generated search.':'comparison against your own daily CSV.')
          :'Name one to three exact tickers, separated by commas. No data was requested.',local,true);
        return;
      }
      supersedeReview();setChartInterval(undefined);setChartTickers(names.join(', '));setChartOpen(true);return;
    }
    if (typed || /^\/market(?:\s|$)/i.test(text)) {
      // An evidence lookup is not permission to discard an unapplied draft.
      supersedeReview();
      setAwaitingSymbolFor(null);
      // An AI opt-in is separate from the recent-turn sharing opt-in.
      // Preserve past fields locally unless that second choice is enabled.
      const resolved = checkedIntent(typed);
      const standalone=checkedIntent(visitorIntent(text));
      const inherited=resolved && JSON.stringify(resolved)!==JSON.stringify(standalone);
      const privateRead=privateAI && privateAvailable && (!inherited || shareTurns) ? readSentence(resolved) : undefined;
      const direct=typed?.request ?? marketText;
      const request=privateRead ?? (explicit && !inherited ? marketText : direct);
      if (!request) {
        append('assistant','Choose a research tool in this chat, or try /market market_status {}.',{},true);
        return;
      }
      const owned = ++generation.current;
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      marketRequest.current = controller;
      setLoading(true);
      try {
        if (!demo || (!localTools && !(await checkPrivateChat()))) {
          if (!controller.signal.aborted) append('assistant','Market tools require the isolated local demo. Nothing was sent to an AI provider.',{},true);
          return;
        }
        if (/^market_backtest\b/i.test(request)) { onCompactBacktest?.(); setValidatedResult(null); completedCutoff.current = undefined; }
        const data = await requestMarketTool(request, trustedDemo, controller.signal,
          privateAI && privateAvailable ? passphrase.current?.value ?? '' : undefined);
        if (generation.current !== owned || controller.signal.aborted) return;
        const result = data.result;
        const ev = result?.evidence;
        if (result?.tool === 'market_backtest') { onCompactBacktest?.(); setValidatedResult(null); completedCutoff.current = undefined; }
        const verified=typed?.request ?? (data.method==='direct'?request:undefined);
        const ranking=formatMoverResult(text,result,verified,previousSide);
        if (ranking && !ranking.includes('Breadth:')) {
          append('assistant',ranking,{methodLabel:'No validated ranking'},true); return;
        }
        if (data.status === 'ok' && result) {
          if (result.tool === 'market_scan' && ev?.mode === 'demo') {
            const checked = scanHandoff.safeParse(result.data);
            if (checked.success) marketScan.current = checked.data;
          } else if (result.tool !== 'market_backtest' && verified?.startsWith(result.tool+' ')) {
            marketRead.current=verified;
            if (result.tool==='market_movers')marketSide.current=moverSide(text,previousSide);
          }
        }
        if (result) {
          setJournalDirection(result.tool==='market_movers'?marketSide.current:'both');
          setToolEvidence(JSON.stringify(result,null,2));
        }
        const label = result ? [
          result.tool, data.method === 'direct' ? 'Direct local tool' : 'Native OpenRouter selection',
          ev?.mode === 'demo' ? 'Generated demo' : undefined, ev?.source, ev?.asOf && 'As of ' + ev.asOf,
        ].filter(Boolean).join(' · ') : 'No research result';
        const handoff = marketScan.current?.rows.length ? ' Say “Backtest the first match” to inspect its rules and cutoff.' : '';
        append('assistant',((ranking ?? data.message) + handoff).slice(0,6000),{methodLabel:label.slice(0,300),warnings:ev?.warnings},true);
      } catch (err) {
        if (generation.current !== owned || controller.signal.aborted) return;
        append('assistant',err instanceof ApiError ? err.message : 'No verified tool response. Nothing was retried.',{},true);
      } finally {
        if (marketRequest.current === controller) marketRequest.current = null;
        if (generation.current === owned) setLoading(false);
      }
      return;
    }
    const cutoff = reviewCutoff(text);
    const intent = parseBacktestIntent(cutoff.command);
    const question = contextQuestion(cutoff.command);
    if (cutoff.invalid && (intent.kind === 'workspace' || intent.kind === 'backtest'
      || question?.kind === 'switch' || awaitingSymbolFor || /^(?:same (?:for|on)|switch to)\b/i.test(text))) {
      supersedeReview();
      setAwaitingSymbolFor(null);
      append('assistant', 'Use one valid cutoff, for example “Backtest my strategy on TCS through 2026-07-15”. No review was prepared and nothing was run.');
      return;
    }
    if (review && /^(?:not|no|except|exclude|skip|avoid)\s+[a-z0-9&.-]+\s*(?:,|instead|use|$)/i.test(text)) {
      supersedeReview();
      clarifyExcludedStock(review.sourceType, review.sourceType === 'screen' ? undefined : cutoff.asOf ?? review.asOf);
      return;
    }
    if (question) {
      const local = { methodLabel: 'From this workspace · no AI call' };
      if (question.kind === 'summary') {
        if (review) {
          const source = review.sourceType === 'screen' ? 'Screen review with workspace risk settings' : review.sourceType === 'workspace' ? 'Workspace review' : 'Draft review';
          const summary = describeStrategy(review.strategy, source, review.symbol.ticker, review.asOf);
          append('assistant', review.builderNote ? summary + '\n' + review.builderNote : summary, local);
        } else if (validatedResult) {
          const data = summarizeRunData(validatedResult);
          const through = validatedResult.bars.at(-1)?.date ?? data.observedThrough;
          append('assistant', describeStrategy(validatedResult.strategy, 'Completed backtest', validatedResult.symbol.ticker, through)
            + '\n' + data.modeLabel + '. The builder was not changed by this run.', local);
        } else if (activeMemory && lastContext !== 'workspace') {
          append('assistant', describeScreen(activeMemory), local);
        } else if (screenPlan && lastContext !== 'workspace') {
          append('assistant', 'This screen has no confirmed observations yet. Check its coverage and source before testing a stock.', local);
        } else {
          const draft = lastContext === 'workspace' ? null : proposal;
          const candidate = draft?.validatedCandidate ?? strategy;
          const ticker = symbols.find(item => item.id === candidate.universe.symbolId)?.ticker;
          const source = draft ? 'Draft proposal, not applied' : 'Workspace strategy';
          try {
            const summary = describeStrategy(snapshotStrategy(candidate), source, ticker);
            if (!draft) setLastContext('workspace');
            append('assistant', summary + (draft ? '' : '\nSay “backtest my strategy” to review it before running.'), local);
          } catch {
            append('assistant', 'The workspace has incomplete settings. Check the strategy builder before preparing a review.', local);
          }
        }
      } else if (question.kind === 'trades') {
        append('assistant', explainTrades(validatedResult), local);
      } else if (activeMemory || proposal || lastContext === 'workspace') {
        const previous = review?.sourceType === 'screen' ? undefined
          : review?.asOf ?? (validatedResult ? completedCutoff.current : undefined);
        handleBacktestFollowUp(cutoff.command, question.query, currentBaseType(), cutoff.asOf ?? previous);
      } else {
        append('assistant', 'No confirmed screen or draft is active. Ask “Backtest my strategy on TCS” to review the builder, or start a new screen.', local);
      }
      return;
    }
    const reply = classifyReviewReply(text);
    if (handleApproval(reply, text)) return;
    if (intent.kind === 'negated') {
      append('assistant', 'Nothing was run. A negative instruction is never treated as approval.');
      return;
    }
    if (intent.kind === 'workspace') {
      handleBacktestFollowUp(cutoff.command, intent.stockQuery, 'workspace', cutoff.asOf);
      return;
    }
    if (intent.kind === 'none' && handleAwaitingSymbol(cutoff.command, cutoff.asOf)) return;
    if (intent.kind === 'backtest') {
      const builder = /^(?:please\s+)?backtest\s+my\s+strategy\b/i.test(cutoff.command);
      handleBacktestFollowUp(cutoff.command, intent.stockQuery, builder ? 'workspace' : currentBaseType(), cutoff.asOf);
      return;
    }

    // Clear an unapproved review before the request is sent, so a later failed
    // request can never leave an obsolete review available for approval.
    supersedeReview();

    if (/^(?:please )?(?:open|download|upload|export|import|rename|replace|restore|save|delete|duplicate|copy|trash|apply|move|undo|load|re-?simulate|rerun)\b/i.test(text) &&
      /\b(?:builder|strategy|strategies|file|import|library|template|market watch|market scanner|analytics|trades|csv|json|ledger|run|draft|copy|chat|report|backtest|results|history)\b/i.test(text)) {
      append('assistant','That exact action is not supported in chat. Use Builder, My Strategies or Analytics to review it. Nothing was changed or sent to AI.',local,true);
      return;
    }
    let current: StrategyAST;
    try { current = snapshotStrategy(strategy); } catch (caught) { setError((caught as Error).message); return; }
    const sourceSnapshot = JSON.stringify(strategy);
    const originatingRevision = revision.current;
    const owned = ++generation.current;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setLoading(true);
    setScanError('');

    const sharedWindow = turns.current;
    try {
      const data = await requestResearchChat({
        message: text,
        currentStrategy: current,
        originatingRevision,
        allowLocalFallback: allowLocal,
        history: shareTurns && !privateLocked ? turns.current : [],
        ...(shareContext && !privateLocked && activeMemory && !savedScreenOnly ? { screenContext: {
          strategy: activeMemory.strategy, universe: activeMemory.universe,
          mode: activeMemory.mode, asOf: activeMemory.asOf, focusSymbolId: focusedSymbol?.id,
        } } : {}),
      }, controller.signal, privateAI && privateAvailable ? passphrase.current?.value ?? '' : undefined);
      if (generation.current !== owned) return;
      if (data.originatingRevision !== originatingRevision) throw new Error('This research response is stale.');
      if (pendingDraft && (data.kind === 'proposal' || data.kind === 'screen')) {
        append('assistant','A new proposal or screen would replace your pending draft. Apply or dismiss that draft, then ask again. No change or scan was made.',local,true);
        return;
      }
      if (shareTurns && !privateLocked && turns.current === sharedWindow
        && data.provider.name !== 'get_research_context'
        && (privateAI ? data.method === 'external_ai' : data.method !== 'unavailable')) {
        turns.current = [
          ...turns.current.slice(-6),
          { role: 'user', text: text.slice(0, 1000) },
          { role: 'assistant', text: data.message.slice(0, 1000) },
        ];
      }
      append('assistant', data.message, {
        methodLabel: methodLabel(data.method, data.provider),
        warnings: data.warnings,
      }, data.kind === 'conversation');
      if (data.method === 'unavailable' && !data.message.startsWith('Private AI is locked.')) setError(data.message);

      if (data.kind === 'proposal' || data.kind === 'screen') {
        setMemory(null);
        setRestored(false);
        setExpanded(false);
        setValidatedResult(null);
      }
      if (data.kind === 'proposal') {
        const parsed = parseStrategyProposal(data.proposal);
        assertProposalCurrent(parsed, originatingRevision, sourceSnapshot, JSON.stringify(strategy));
        setProposal({ ...parsed, sourceSnapshot, validatedCandidate: parsed.candidate });
        setScreenPlan(null);
        setScanResult(null);
        setScanError('');
        setReview(null);
        setReviewStatus('idle');
        setAwaitingSymbolFor(null);
        setLastContext('draft');
        setApplied(null);
      } else if (data.kind === 'screen') {
        setScreenPlan(data);
        setProposal(null);
        setReview(null);
        setReviewStatus('idle');
        setAwaitingSymbolFor(null);
        setLastContext('screen');
        setScanPending(true);
        setScanResult(null);
        setScanError('');
        try {
          const scanned = await requestScan({
            universe: data.universe,
            strategy: data.strategy,
            limit: 100,
            ...(data.asOf ? { asOf: data.asOf } : {}),
          }, controller.signal);
          if (generation.current !== owned) return;
          // Only the server-confirmed demo workspace may display generated matches.
          // A failed symbols request or real-mode outage must never opt a user into demo.
          const sources = [...Object.keys(scanned.sourceCoverage), ...scanned.matches.map(match => match.provenance.source)];
          if (demo && (scanned.mode !== 'demo' || scanned.matches.some(match => match.provenance.mode !== 'demo')
              || sources.some(source => source !== 'DETERMINISTIC_DEMO_V1'))) {
            throw new Error('This screen did not return the expected demo dataset.');
          }
          if (!demo && (scanned.mode !== 'real' || scanned.matches.some(match => match.provenance.mode !== 'real')
              || [scanned.dataSource, ...sources].some(source => /demo/i.test(source)))) {
            throw new Error('Real current data is unavailable. Demo results were not presented as stock matches.');
          }
          setScanResult(scanned);
          const asOf = scanned.observationDates?.latest ?? scanned.matches.map(row => row.lastDate).sort().at(-1);
          if (scanned.succeeded && asOf && scanned.mode && data.method !== 'unavailable') {
            setMemory({ strategy: data.strategy, universe: data.universe, assumptions: data.assumptions,
              method: data.method, mode: scanned.mode, asOf });
          }
        } catch (caught) {
          if (generation.current === owned && !controller.signal.aborted) setScanError((caught as Error).message);
        } finally {
          if (generation.current === owned) setScanPending(false);
        }
      }
    } catch (caught) {
      if (generation.current === owned && !controller.signal.aborted) setError((caught as Error).message);
    } finally {
      if (generation.current === owned) setLoading(false);
    }
  };

  // Image requests never pass through submitText. The raw prompt and file
  // belong only to this review; no archive, AI turn or journal receives them.
  const send = () => {
    if (busy || chartOpen || pendingApply.current || attachment.reading || attachment.problem) return;
    const text = prompt.trim();
    if (attachment.preview) {
      if (!chartsEnabled) return;
      if (containsCredential(text)) {
        setError('Remove credentials before asking a research question.');
        return;
      }
      supersedeReview();
      setError('');
      setToolEvidence('');
      setScannerReview(undefined);
      setAwaitingSymbolFor(null);
      chartCorrection.current = false;
      setChartInterval(undefined);
      setChartTickers(undefined);
      setSentChart({file:attachment.preview.file, id:++chartSerial.current, prompt:text || undefined, mode:dataMode, archiveOnly});
      attachment.clear();
      setChartOpen(true);
      append('user', 'Attached a chart for local review.');
    } else if (text) {
      void submitText(text);
    } else return;
    setPrompt('');
    setReplacedPrompt('');
  };

  const onComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as KeyboardEvent & { isComposing?: boolean };
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (native.isComposing || native.keyCode === 229) return;
    event.preventDefault();
    send();
  };

  const apply = async () => {
    if (!proposal || !onApplyVariation || applied === proposal.id || pendingApply.current) return;
    let candidate: StrategyAST;
    try {
      assertProposalCurrent(proposal, revision.current, proposal.sourceSnapshot, JSON.stringify(strategy));
      candidate = snapshotStrategy(proposal.validatedCandidate);
    } catch (caught) { setError((caught as Error).message); return; }
    const pending = { id: proposal.id, snapshot: JSON.stringify(candidate) };
    pendingApply.current = pending;
    setError('');
    setApplyStatus('Apply requested. Waiting for workspace confirmation.');
    try {
      const accepted = await onApplyVariation(candidate);
      if (accepted === false) throw new Error('The workspace rejected this draft. Nothing was confirmed as applied.');
      if (pendingApply.current === pending && accepted === true) {
        pendingApply.current = null;
        setApplied(pending.id);
        setApplyStatus('Draft applied to the workspace. The assumptions are in the builder; no backtest or broker order was executed.');
      } else if (pendingApply.current === pending && pending.snapshot === JSON.stringify(snapshotStrategy(strategy))) {
        pendingApply.current = null;
        setApplied(pending.id);
        setApplyStatus('Workspace already matches this draft. No backtest or broker order was executed.');
      }
    } catch (caught) {
      if (pendingApply.current === pending) {
        pendingApply.current = null;
        setApplyStatus('Draft was not confirmed as applied.');
        setError((caught as Error).message);
      }
    }
  };

  const save = async () => {
    if (!proposal || !onSaveStrategy) return;
    setSaveStatus('Saving this draft to My Strategies…');
    try {
      const saved = await onSaveStrategy(snapshotStrategy(proposal.validatedCandidate));
      setSaveStatus('Saved to My Strategies' + (saved?.name ? ' as “' + saved.name + '”' : '') + '. Nothing was run.');
    } catch (caught) {
      setSaveStatus('Not saved: ' + (caught as Error).message);
    }
  };

  const copy = async () => {
    if (!proposal) return;
    const owned = ++clipboardGeneration.current;
    setClipboardStatus('Copying draft…');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable. Copy from View complete strategy instead.');
      await navigator.clipboard.writeText(JSON.stringify(proposal.validatedCandidate, null, 2));
      if (clipboardGeneration.current === owned) setClipboardStatus('Draft copied. Nothing was applied or run.');
    } catch (caught) {
      if (clipboardGeneration.current === owned) setClipboardStatus('Copy failed. ' + (caught as Error).message);
    }
  };

  const prepareDraftReviewFromButton = () => {
    if (!proposal || !symbols.length) {
      if (!symbols.length) append('assistant', 'The NSE symbol list is unavailable, so I cannot safely identify the draft stock.');
      return;
    }
    const symbol = symbols.find(candidate => candidate.id === proposal.validatedCandidate.universe.symbolId);
    if (symbol) {
      prepareReview('draft', symbol);
      return;
    }
    askForSymbol('draft', 'Which stock should I test the draft “' + proposal.validatedCandidate.name + '” on? Reply with an NSE ticker. Nothing was run.');
  };

  const welcome = !messages.length && !review && !proposal && !screenPlan && !inlineChart;
  const chartPanel = chartOpen && chartsEnabled && (inlineChart || (!sentChart && !archiveOnly)) && (
              <ChartMatcher archiveOnly={archiveOnly} composerAttachment={inlineChart} onBusyChange={setChartBusy} requestedInterval={chartInterval} calendarLab={demo&&localTools&&simulationLab&&sessionLab&&calendarLab} sessionLab={demo&&localTools&&simulationLab&&sessionLab} eventsLab={simulationLab&&eventsLab} historyLab={simulationLab&&historyLab} simulationLab={demo&&localTools&&simulationLab} onJournal={setJournalChart} strategy={strategy} symbols={symbols} initialTickers={chartTickers} onDraft={(candidate,summary)=>{
                closeChart();
                if (proposal && proposal.id !== applied) {
                  append('assistant','A chart entry would replace your pending draft. Apply or dismiss it first. No changes were made.',{},true);
                  return;
                }
                try {
                  stageLocalDraft(candidate,summary);
                  append('assistant','Prepared an editable draft using the two moves you selected. Builder is unchanged.' +
                    (demo && localTools ? ' To screen it, say “Scan this draft on NIFTY_50”.' : ''),
                    {methodLabel:'Reviewed visual proxy · in this browser · no AI call'});
                } catch { append('assistant','This definition did not validate. Builder is unchanged.',{},true); }
              }} observed={dataMode === 'real' ? recentRuns : undefined} onClose={summary=>{
                closeChart();
                if(summary || inlineChart) append('assistant',summary || 'Chart review closed. No chart image was saved.',{methodLabel:'Chart review · in this browser'},true);
              }} onReview={(id,through)=>{
                closeChart();
                const symbol=symbols.find(s=>s.id===id);
                if(symbol)prepareReview('workspace',symbol,through);
                else append('assistant','The selected instrument is not listed in Builder. No run was started.',{},true);
              }}/>
  );
  const archivedBanner = archived.messages.length > 0 && (
    <div className="chat-archive">
      <span>{archiveFailed ? 'Previous conversation is only in this tab.' : 'A previous conversation is saved in this browser.'}</span>
      <button type="button" onClick={restorePreviousConversation}>Restore previous conversation ({archived.messages.length})</button>
      <button type="button" onClick={() => archive({messages: [], context: null})}>Delete previous chat</button>
    </div>
  );
  const toolKey = /^\/market\s+(market_\w+)\b/i.exec(messages.at(-1)?.text ?? '')?.[1];
  const activeTool = toolKey && Object.hasOwn(examples,toolKey) ? examples[toolKey as keyof typeof examples][0] : undefined;

  return (
    <section
      aria-label="Research conversation"
      data-welcome={welcome}
      className={(full ? 'h-full' : 'h-full border-l border-white/10') + ' research-desk flex min-h-0 flex-col bg-[#111113]'}
      onKeyDown={event => { if (event.key === 'Escape' && onClose) onClose(); }}
    >
      <div className="chat-shell">
        <div className="chat-toolbar">
          <BuilderSnapshot strategy={strategy} ticker={builderTicker} sharing={(shareContext && !savedScreenOnly) || shareTurns}/>
          <div className="chat-actions">
            {find.button}
            <ResearchJournal view={journalView} direction={journalDirection} enabled={demo && localTools} proposal={proposal} scan={scanResult} run={validatedResult} toolEvidence={toolEvidence} symbols={symbols} chart={journalChart} />
            <PinnedResearch conversation={{messages, context: memory}} onRestore={next => {
              if (messages.length) archive({messages, context:memory});
              resetConversation(next);
            }} busy={busy || chartBusy}/>
            <button type="button" aria-label="New chat" title="New chat" onClick={clearConversation} className="chat-action chat-new">
              <Plus size={17} aria-hidden="true"/><span>New chat</span>
            </button>
            {!!messages.length && <button type="button" aria-label="Delete this chat" title="Delete this chat" onClick={() => resetConversation()} className="chat-action chat-delete"><Trash2 size={16} aria-hidden="true"/></button>}
            {onClose && <button type="button" aria-label="Close chat" title="Close chat" onClick={onClose} className="chat-action"><X size={16} aria-hidden="true"/></button>}
          </div>
        </div>
        {find.bar}
        {activeMemory && (
          <ResearchContext savedOnly={savedScreenOnly} title={activeMemory.strategy.name} ticker={activeMemory.focus?.ticker} cutoff={activeMemory.asOf}
            mode={activeMemory.mode} restored={restored} expanded={expanded}
            onInspect={() => setExpanded(value => !value)}
            onForget={forgetContext}
            onReview={focusedSymbol && !busy && !review && !chartOpen ? () => prepareReview('screen', focusedSymbol) : undefined} />
        )}
        {expanded && activeMemory && (
          <section aria-label="Remembered rules" className="max-h-[30vh] overflow-y-auto border-b border-white/10 px-5 py-3 text-sm">
            <p className="whitespace-pre-line">{describeScreen(activeMemory)}</p>
            <p className="mt-2 text-xs">Source: {activeMemory.method === 'external_ai' ? 'AI-assisted rule plan' : 'Built-in rules, not AI'}. No quotes, results or approvals are restored. Forget context removes the remembered rules and stock, not your messages, journal entries or saved strategies.</p>
          </section>
        )}
        {memory && !activeMemory && <p role="status" className="px-4 py-2 text-xs text-amber-200">
          Saved screen inactive: the data mode is different or not confirmed.
          <button className="ml-2 underline" onClick={forgetContext}>Forget context</button>
        </p>}
        <div className="chat-stage">
          {welcome && archivedBanner}
          {welcome && <ResearchWelcome/>}
          <div role="log" hidden={welcome} aria-live="polite" aria-label="Conversation" className="research-thread">
            {!welcome && archivedBanner}
            <div className="chat-messages">
            {messages.map(message => message.sender === 'user' ? (
              <article key={message.id} className="chat-question">
                <div>{find.render(message)}</div>
                {message.text !== 'Attached a chart for local review.' && <button type="button" className="chat-msg-action"
                  disabled={busy || chartOpen || !!attachment.preview} aria-label="Edit and reuse question" title="Edit and reuse question"
                  onClick={() => insertPrompt(message.text)}><CornerUpLeft size={15} aria-hidden="true"/></button>}
              </article>
            ) : (
              <article key={message.id} ref={message === messages.at(-1) ? lastReply : undefined} className="chat-answer">
                <h2><ResearchMark/>Stragy <CopyReply text={message.text}/></h2>
                <div className="chat-prose">{find.render(message)}</div>
                {message.methodLabel && <p className="chat-method">{message.methodLabel}</p>}
                {message === messages.at(-1) && toolEvidence && (
                  <details className="chat-receipt">
                    <summary><Wrench size={14} aria-hidden="true"/>View tool data and source <ChevronDown size={14} aria-hidden="true"/></summary>
                    <pre>{toolEvidence}</pre>
                  </details>
                )}
                {message.warnings && message.warnings.length > 0 && (
                  <details className="chat-warnings">
                    <summary>Warnings ({message.warnings.length})</summary>
                    <ul>{message.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
                  </details>
                )}
              </article>
            ))}

            {inlineChart && <article ref={chartStart} aria-label="Chart analysis" className="chat-review-inline">
              <header><FileImage size={18} aria-hidden="true"/><h2>Chart analysis</h2></header>
              {inlineChart.prompt && <p className="chat-chart-request">{inlineChart.prompt}</p>}
              {chartPanel}
            </article>}

            {screenPlan && !inlineChart && (
              <ScreenResultCard
                articleRef={validatedResult || proposal ? undefined : activeCard}
                plan={screenPlan}
                demoMode={demo}
                result={scanResult}
                pending={scanPending}
                error={scanError}
                busy={busy}
                onPrepareBacktest={(symbolId, matchAsOf) => {
                  const symbol = symbols.find(candidate => candidate.id === symbolId);
                  if (symbol) prepareReview('screen', symbol, matchAsOf);
                  else append('assistant', 'The symbol list is unavailable, so I cannot prepare a backtest for that match.');
                }}
                onCancelScan={scanPending ? cancelPendingRequest : undefined}
              />
            )}

            {review && (
              <div ref={reviewStart} className="scroll-mt-3">
                <BacktestReviewCard
                  review={review}
                  running={reviewStatus === 'running'}
                  error={reviewError}
                  onApprove={() => void runReview()}
                  onCancelReview={dismissReview}
                  onCancelRun={onCancelResearch ? cancelRun : undefined}
                />
              </div>
            )}

            {proposal && !inlineChart && (
              <article ref={validatedResult ? undefined : activeCard} aria-label="Draft proposal" className="rounded-2xl border border-white/10 bg-[#171719] p-4 sm:p-5 space-y-4">
                <header>
                  <p className="text-[11px] uppercase tracking-wide text-neutral-500">Draft · review before use</p>
                  <h3 className="mt-1 text-lg font-semibold text-neutral-100">{proposal.validatedCandidate.name}</h3>
                  <p className="mt-1 text-xs text-neutral-400">
                    {proposal.provider.aiGenerated
                      ? 'AI-generated via ' + proposal.provider.name + (proposal.provider.model ? ' / ' + proposal.provider.model : '') + '. The rules were schema-validated, not performance-verified.'
                      : proposal.provider.name==='Visitor command' ? 'Local draft from your reviewed selection · not AI. Builder is unchanged.'
                      : 'Local keyword rules · not AI. Only explicit edits found in your text are proposed.'}
                  </p>
                </header>
                <div>
                  <h4 className="text-xs font-medium uppercase tracking-wide text-neutral-500">{proposal.changes.length>1 && proposal.provider.name==='Visitor command' ? 'Draft edits in order · later values replace earlier ones' : 'Changes'}</h4>
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-sm text-neutral-300">
                    {proposal.changes.length ? proposal.changes.map((change, index) => <li key={index}>{change}</li>) : <li>No parameter changes proposed.</li>}
                  </ul>
                </div>
                <details className="rounded-lg border border-white/8 p-3 text-xs text-neutral-400">
                  <summary className="cursor-pointer text-neutral-300">Warnings, assumptions and complete strategy</summary>
                  <ul className="mt-2 list-disc space-y-1 pl-4">
                    {proposal.warnings.length ? proposal.warnings.map((warning, index) => <li key={index}>{warning}</li>) : <li>No additional warnings.</li>}
                  </ul>
                  <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-black/20 p-2">{JSON.stringify(proposal.validatedCandidate, null, 2)}</pre>
                </details>
                <p className="text-xs leading-5 text-neutral-300">
                  {demo && localTools ? 'The journal automatically saves a snapshot in this browser after display, if space allows.' : 'Journal autosave is off here.'}
                  {' '}Apply draft updates Builder, which saves locally.{onSaveStrategy ? ' Save to My Strategies makes a separate copy. Neither starts a backtest.' : ' Applying does not start a backtest.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    className="rounded-lg bg-sky-200 px-3.5 py-2 text-sm font-semibold text-[#101012] hover:bg-sky-100 disabled:opacity-40"
                    type="button"
                    disabled={!onApplyVariation || !!pendingApply.current || applied === proposal.id || proposal.sourceSnapshot !== snapshot}
                    onClick={() => void apply()}
                  >
                    Apply draft
                  </button>
                  <button
                    type="button"
                    disabled={!onResearchBacktest || reviewStatus === 'running'}
                    onClick={prepareDraftReviewFromButton}
                    className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-neutral-200 hover:bg-white/5 disabled:opacity-40"
                  >
                    Prepare backtest
                  </button>
                  {onSaveStrategy && (
                    <button type="button" onClick={() => void save()} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-neutral-200 hover:bg-white/5">
                      Save to My Strategies
                    </button>
                  )}
                  <button type="button" onClick={() => void copy()} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-neutral-200 hover:bg-white/5">
                    Copy draft JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => { setProposal(null); setClipboardStatus(''); setSaveStatus(''); clipboardGeneration.current++; }}
                    className="rounded-lg border border-transparent px-3 py-1.5 text-xs text-neutral-400 hover:text-neutral-200"
                  >
                    Dismiss
                  </button>
                </div>
                {proposal.sourceSnapshot !== snapshot && <p className="text-xs text-amber-200">The workspace changed after this draft was prepared. Generate a fresh draft before applying.</p>}
              </article>
            )}

            {validatedResult && !inlineChart && <BacktestResultCard articleRef={activeCard} key={validatedResult.backtestId} result={validatedResult} journalEnabled={demo && localTools}
              onOpenDetails={onOpenDetails ? () => onOpenDetails(validatedResult) : undefined}
              onSaveStrategy={onSaveStrategy} />}
            <div ref={endRef} />
          </div>
        </div>

        {!inlineChart && chartPanel}
        {inlineChart && <div className="chat-back">
          <span role="status">{chartBusy ? 'Working on the chart…' : 'Close the chart to continue chatting.'}</span>
          <button type="button" onClick={() => chartStart.current?.scrollIntoView({block:'start'})}><ArrowUp size={14}/>Back to chart</button>
        </div>}
        <div className="research-composer" hidden={!!inlineChart}>
          <div className="chat-input-wrap">
            {applyStatus && <p role="status" className="text-xs text-neutral-400">{applyStatus}</p>}
            {clipboardStatus && <p role="status" className="text-xs text-neutral-400">{clipboardStatus}</p>}
            {saveStatus && <p role="status" className="text-xs text-neutral-400">{saveStatus}</p>}
            {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
            {loading && !scanPending && <p role="status" className="chat-working"><LoaderCircle size={15} aria-hidden="true" className="chat-spinner"/>{activeTool ? 'Running: ' + activeTool + '…' : 'Preparing a response with validated tools…'}</p>}
            {reviewStatus === 'running' && <p role="status" className="text-xs text-neutral-400">Backtest running on the reviewed assumptions…</p>}

            {scannerReview && <section aria-label="Review scanner request" className="rounded-xl border border-amber-300/30 bg-amber-200/5 p-3 text-xs leading-5 text-neutral-200">
              <strong>{scannerReview.description}</strong>
              <p>{scannerReview.mode==='real'
                ? 'This opens the observed scanner. Its normal data request may cover many stocks in the selected universe, not a three-stock shortlist.'
                : 'This evaluates the current Builder strategy on the selected generated universe.'} No order or AI call.</p>
              <button type="button" disabled={busy} className="mr-3 rounded-lg border border-amber-200/40 px-3 py-1" onClick={()=>{
                setScannerReview(undefined);
                if (scannerReview.draft===snapshot && scannerReview.mode===dataMode) onOpenScanner?.(scannerReview.command);
                else append('assistant','The workspace changed. Request a fresh scanner review.',{},true);
              }}>Load {scannerReview.mode==='real'?'observed':'generated'} scanner</button>
              <button type="button" className="underline" onClick={()=>setScannerReview(undefined)}>Cancel</button>
            </section>}
            <form onSubmit={event => {event.preventDefault(); send();}} {...attachment.dropZone} data-dragging={attachment.dragging}>
              <label htmlFor="copilot-prompt" className="sr-only">Research request</label>
              <div className="chat-field">
                {chartsEnabled && attachment.picker}
                {attachment.dragging && <span className="chat-drop">Drop one chart here · PNG or JPEG</span>}
                <AttachmentPreview {...attachment}/>
                <textarea id="copilot-prompt" ref={field} rows={2} maxLength={4000} value={prompt}
                  onPaste={chartsEnabled ? attachment.onPaste : undefined}
                  onChange={event => {
                    setPrompt(event.target.value);
                    setReplacedPrompt('');
                    if (scanPending) cancelPendingRequest();
                  }}
                  onKeyDown={onComposerKeyDown}
                  placeholder={attachment.preview ? 'Describe the setup or choose a market…'
                    : chartsEnabled ? 'Ask about a strategy or drop a chart here…' : 'Ask about a strategy or describe a setup…'}/>
                <div className="chat-input-actions">
                  {chartsEnabled && <button type="button" className="chat-action chat-attach" title="Attach a PNG or JPEG chart, up to 5 MiB" disabled={busy || attachment.reading}
                    aria-label={attachment.preview ? 'Replace attached chart' : 'Attach chart'} onClick={attachment.choose}>
                    <Paperclip size={17} aria-hidden="true"/><span>{attachment.preview ? 'Replace' : 'Attach chart'}</span>
                  </button>}
                  {!attachment.preview && demo && localTools && <label className="chat-action chat-tools">
                    <Wrench size={16} aria-hidden="true"/><span>{Object.keys(examples).length} tools</span><ChevronDown size={12} aria-hidden="true"/>
                    <select aria-label="Research tools" disabled={busy} value="" onChange={event => {
                      const key = event.target.value as keyof typeof examples;
                      if (Object.hasOwn(examples,key)) insertPrompt('/market ' + key + ' ' + JSON.stringify(examples[key][1]));
                    }}>
                      <option disabled value="">{Object.keys(examples).length} research tools</option>
                      {Object.entries(examples).map(([key,[label]]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                  </label>}
                  {!attachment.preview && <CommandBrowser disabled={busy} insert={insertPrompt}/>}
                  <details ref={options} className="chat-options" onKeyDown={event => {
                    if (event.key === 'Escape' && options.current?.open) {
                      event.stopPropagation(); options.current.open = false; options.current.querySelector('summary')?.focus();
                    }
                  }}>
                    <summary aria-label="Request options" title="Request options" onClick={() => {if (!privateAI && !options.current?.open) void checkPrivateChat();}}>
                      <SlidersHorizontal size={17} aria-hidden="true"/><span>Request options</span>
                    </summary>
                    <div className="chat-options-panel">
                      <header><h2>Data &amp; permissions</h2><button type="button" aria-label="Close request options" onClick={() => {
                        if (options.current) {options.current.open = false; options.current.querySelector('summary')?.focus();}
                      }}><X size={16}/></button></header>
                      {demo && localTools && <div className="mb-3 space-y-1 text-xs text-neutral-200">
                        <label className="flex gap-2">
                          <input type="checkbox" checked={trustedDemo} disabled={busy} onChange={event => setTrustedDemo(event.target.checked)} />
                          Run generated scans and backtests immediately
                        </label>
                        <p className="text-neutral-400">This chat only. No orders. Use /market with a tool name for local research, or plain English with private AI.</p>
                      </div>}
                      {privateAvailable && <div className="mb-3 space-y-2 text-xs text-neutral-200">
                        <label className="block">Model
                          <select aria-label="Model" className="mt-1 w-full rounded bg-black/30 p-2" value={modelChoice}
                            onChange={event => void saveModel(event.target.value)}>
                            {modelPins.length === 0 && <option value={modelChoice}>{modelChoice || 'Loading approved models…'}</option>}
                            {modelPins.map(pin => <option key={pin.id} value={pin.id}>{pin.label}</option>)}
                          </select>
                        </label>
                        {modelNote && <p role="status" className={modelNote.startsWith('Saved') ? 'text-emerald-300' : 'text-amber-300'}>{modelNote}</p>}
                        <label className="flex gap-2">
                          <input type="checkbox" checked={privateAI} onChange={event => togglePrivateAI(event.target.checked)} />
                          Allow OpenRouter to receive my requests and current strategy in this chat.
                        </label>
                        {privateAI && <label className="block">Stragy passphrase (not an API key)
                          <input ref={passphrase} type="password" autoComplete="off" maxLength={128} spellCheck={false}
                            className="mt-1 w-full rounded bg-black/30 p-2" />
                        </label>}
                      </div>}
                      <label className="flex gap-2 text-xs text-neutral-300">
                        <input type="checkbox" checked={allowLocal} onChange={event => setAllowLocal(event.target.checked)} />
                        Allow local keyword fallback (not AI)
                      </label>
                      <details className="mt-2 text-xs text-neutral-300">
                        <summary className="cursor-pointer text-neutral-400">What gets shared</summary>
                        <label className="mt-2 flex gap-2">
                          <input type="checkbox" disabled={savedScreenOnly || privateLocked} checked={shareContext && !savedScreenOnly && !privateLocked} onChange={event => setShareContext(event.target.checked)} />
                          Include active screen rules, ticker and cutoff with follow-ups.
                        </label>
                        <label className="mt-2 flex gap-2">
                          <input type="checkbox" disabled={privateLocked} checked={shareTurns && !privateLocked} onChange={event => {
                            marketRead.current = undefined;
                            marketScan.current = null;
                            turns.current = [];
                            setShareTurns(event.target.checked);
                          }} />
                          Share up to four subsequent exchanges in this chat.
                        </label>
                        <p className="mt-2 text-[11px] text-neutral-500">Local tools can explain your rules, switch stocks and draft explicit risk changes without an AI call.</p>
                      </details>
                    </div>
                  </details>
                  <div className="chat-send">
                    {busy && (
                      <button type="button" onClick={reviewStatus === 'running' ? cancelRun : cancelPendingRequest} aria-label="Cancel research">
                        Cancel
                      </button>
                    )}
                    <button type="submit" aria-label="Send request" title={attachment.preview ? 'Review chart in this tab' : 'Send request (Enter)'}
                      disabled={busy || !!pendingApply.current || attachment.reading || !!attachment.problem || (!prompt.trim() && !attachment.preview)}>
                      <ArrowUp size={21} aria-hidden="true"/>
                    </button>
                  </div>
                </div>
              </div>
            </form>
            {replacedPrompt && <div className="chat-extra">Previous text replaced. <button type="button" onClick={() => {
              setPrompt(replacedPrompt); setReplacedPrompt(''); field.current?.focus();
            }}>Undo</button></div>}
            {trustedDemo && <p role="status" className="chat-extra">Immediate demo scans and backtests are enabled.</p>}
            {privateAI && privateAvailable && <p role="status" className="text-xs text-amber-200">
              OpenRouter allowed. Type /context for a read-only tool check. <button type="button" className="underline" onClick={() => togglePrivateAI(false)}>Lock private AI</button>
            </p>}
            {((shareContext && !savedScreenOnly) || shareTurns) && <p role="status" className="text-xs text-amber-200">
              Extra context enabled for configured AI: {[shareContext && !savedScreenOnly && 'screen rules', shareTurns && 'recent exchanges'].filter(Boolean).join(' and ')}.
            </p>}
            {!welcome && <p className="chat-disclosure">{historyStatus} Research only, no broker orders.</p>}
          </div>
        </div>
        {welcome && !attachment.preview && <ResearchStarters dataMode={dataMode}
          disabled={busy || attachment.reading || !!attachment.problem}
          onSubmit={text => {
            if (prompt.trim() || (dataMode !== 'demo' && text.startsWith('Find')) || (trustedDemo && text.startsWith('Backtest'))) {
              insertPrompt(text);
            } else void submitText(text);
          }}/>}
        </div>
      </div>
    </section>
  );
};
