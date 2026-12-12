import React, { useEffect, useRef, useState } from 'react';
import { Send, RotateCcw, X, Plus } from 'lucide-react';
import {
  ARCHIVE_KEY, HISTORY_KEY, contextQuestion, describeScreen, describeStrategy, explainTrades, readConversation, writeConversation,
  type ChatMessage, type Conversation, type ScreenMemory,
} from '../../client/researchMemory';
import { ResearchWelcome, ResearchContext } from './ResearchDesk';
import type { BacktestResponse, StrategyAST, SymbolMeta } from '../../shared/strategy/types';
import { snapshotStrategy } from '../../client/workspace';
import { canonicalStrategySignature, exitRuleCompatibility } from '../../shared/strategy/backtestReview';
import { assertProposalCurrent, parseStrategyProposal, type StrategyProposal } from '../../shared/contracts/ai-proposal';
import { requestScan, type ScanResult } from '../../client/api';
import { requestResearchChat } from '../../client/researchChat';
import type { ResearchScreenPlan } from '../../shared/contracts/research-chat';
import { ScreenResultCard } from './ScreenResultCard';
import { BacktestResultCard } from './BacktestResultCard';
import { BacktestReviewCard } from './BacktestReviewCard';
import type { BacktestReview, ReviewSource } from './types';
import { summarizeRunData } from './runSummary';
import {
  classifyReviewReply,
  parseBacktestIntent,
  resolveStock,
  type ReviewReply,
} from './researchFollowUp';

export type { ChatMessage } from '../../client/researchMemory';

export type CopilotVariant = 'full' | 'dock';

interface Props {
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

const methodLabel = (method: string, provider: { name: string; model: string | null; aiGenerated: boolean }): string => {
  if (provider.aiGenerated) return 'AI-generated via ' + provider.name + (provider.model ? ' / ' + provider.model : '') + ' · verify factual claims with data';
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
 * after an explicit review of the exact frozen assumptions.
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
}) => {
  const [initial] = useState(() => readConversation(HISTORY_KEY));
  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages);
  const [archived, setArchived] = useState<Conversation>(() => readConversation(ARCHIVE_KEY));
  const [memory, setMemory] = useState<ScreenMemory | null>(initial.context);
  const [restored, setRestored] = useState(Boolean(initial.context));
  const [expanded, setExpanded] = useState(false);
  const [shareContext, setShareContext] = useState(false);
  const [shareTurns, setShareTurns] = useState(false);
  // This optional, in-memory window never includes restored text, local
  // approvals, job responses or account records. It resets with the chat.
  const turns = useRef<{ role: 'user' | 'assistant'; text: string }[]>([]);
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
  const [historyStatus, setHistoryStatus] = useState('History stays in this browser.');
  const [review, setReview] = useState<BacktestReview | null>(null);
  const [reviewStatus, setReviewStatus] = useState<'idle' | 'running' | 'complete' | 'cancelled'>('idle');
  const [reviewError, setReviewError] = useState('');
  const [validatedResult, setValidatedResult] = useState<BacktestResponse | null>(null);
  const [awaitingSymbolFor, setAwaitingSymbolFor] = useState<ReviewSource | null>(null);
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
  const snapshot = JSON.stringify(strategy);
  const full = variant === 'full';
  const demo = dataMode === 'demo';
  const activeMemory = memory && (memory.mode === dataMode || (!restored && dataMode === 'unknown')) ? memory : null;
  const focusedSymbol = activeMemory?.focus && symbols.find(item =>
    item.id === activeMemory.focus!.id && item.ticker === activeMemory.focus!.ticker);
  const screenDefinition = screenPlan ?? activeMemory;
  const savedScreenOnly = lastContext === 'workspace' && !!activeMemory;
  const busy = loading || scanPending || reviewStatus === 'running';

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
    revision.current++;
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
    setHistoryStatus(saved ? 'Saved in this browser.' : 'History was not saved: browser storage is unavailable or full.');
  }, [messages, memory]);

  useEffect(() => {
    if ((newConversationSignal ?? 0) !== seenNewChat.current) {
      seenNewChat.current = newConversationSignal ?? 0;
      clearConversation();
    }
    // clearConversation intentionally reads the latest state through function scope.
  }, [newConversationSignal]);

  useEffect(() => {
    if (messages.at(-1)?.methodLabel === 'From this workspace · no AI call') {
      lastReply.current?.scrollIntoView?.({ block: 'center' });
      return;
    }
    if (review && reviewStart.current) {
      reviewStart.current.scrollIntoView?.({ block: 'start' });
      return;
    }
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, review, screenPlan, scanResult, proposal, validatedResult, scanError, error]);

  const append = (sender: ChatMessage['sender'], text: string, extras: Pick<ChatMessage, 'methodLabel' | 'warnings'> = {}) => {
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
    generation.current++;
    runGeneration.current++;
    clipboardGeneration.current++;
    abort.current?.abort();
    onCancelResearch?.();
    setMessages(next.messages);
    setMemory(next.context);
    setRestored(Boolean(next.context));
    setExpanded(false);
    setShareContext(false);
    setShareTurns(false);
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

  const prepareReview = (sourceType: ReviewSource, symbol: SymbolMeta, asOfOverride?: string) => {
    supersedeReview();
    const base = selectBaseContext(sourceType);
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
      append('assistant', 'I prepared a backtest review for ' + symbol.ticker + '. Nothing has been applied or run. Review the assumptions, then choose “Use these assumptions and run”.');
    } catch (caught) {
      setReviewError((caught as Error).message);
      setReviewStatus('idle');
      setReview(null);
      append('assistant', 'The backtest review could not be prepared: ' + (caught as Error).message + ' Nothing was run.');
    }
  };

  const askForSymbol = (sourceType: ReviewSource, detail: string) => {
    setAwaitingSymbolFor(sourceType);
    append('assistant', detail);
  };

  const clarifyExcludedStock = (sourceType: ReviewSource) =>
    askForSymbol(sourceType, 'Which stock should I use instead? Reply with one NSE ticker. No review was prepared and nothing was run.');

  const handleBacktestFollowUp = (text: string, stockQuery: string | null, sourceType = currentBaseType()) => {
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
    if (sourceType === 'workspace' && stockQuery === null) {
      const selected = symbols.find(symbol => symbol.id === strategy.universe.symbolId);
      if (selected) prepareReview('workspace', selected);
      else askForSymbol('workspace', 'The builder stock is not in this list. Which available stock should I test? Nothing was run.');
      return;
    }
    if (sourceType === 'workspace' && !stockQuery) {
      askForSymbol('workspace', 'Which stock should I test the builder on? Nothing was run.');
      return;
    }
    const resolution = resolveStock(stockQuery, text, symbols);
    if (resolution.status === 'excluded') return clarifyExcludedStock(sourceType);
    if (resolution.status === 'resolved') {
      prepareReview(sourceType, resolution.symbol);
      return;
    }
    if (resolution.status === 'ambiguous') {
      askForSymbol(sourceType, 'I found more than one possible stock: ' +
        resolution.candidates.map(candidate => candidate.ticker + ' (' + candidate.name + ')').join(', ') +
        '. Reply with the exact NSE ticker to use. Nothing was run.');
      return;
    }
    askForSymbol(sourceType, 'Which stock should I test “' + selectBaseContext(sourceType)?.strategy.name + '” on? Reply with an NSE ticker such as RELIANCE. Nothing was run.');
  };

  const handleAwaitingSymbol = (text: string): boolean => {
    if (!awaitingSymbolFor) return false;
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
      clarifyExcludedStock(awaitingSymbolFor);
      return true;
    }
    if (resolution.status === 'resolved') {
      prepareReview(awaitingSymbolFor, resolution.symbol);
      return true;
    }
    if (resolution.status === 'ambiguous') {
      askForSymbol(awaitingSymbolFor, 'Which one did you mean? ' +
        resolution.candidates.map(candidate => candidate.ticker + ' (' + candidate.name + ')').join(', ') +
        '. Reply with the exact NSE ticker. Nothing was run.');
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

  const cancelRun = () => {
    if (reviewStatus !== 'running') return;
    runGeneration.current++;
    onCancelResearch?.();
    setReviewStatus('cancelled');
    append('assistant', 'Research cancelled. No result was applied or saved.');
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

  const submitText = async (raw: string) => {
    const text = raw.trim();
    if (!text || loading || reviewStatus === 'running' || pendingApply.current) return;
    append('user', text);
    setError('');
    setApplyStatus('');
    setSaveStatus('');
    setClipboardStatus('');
    clipboardGeneration.current++;

    const question = contextQuestion(text);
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
        handleBacktestFollowUp(text, question.query);
      } else {
        append('assistant', 'No confirmed screen or draft is active. Ask “Backtest my strategy on TCS” to review the builder, or start a new screen.', local);
      }
      return;
    }
    const reply = classifyReviewReply(text);
    if (handleApproval(reply, text)) return;
    const intent = parseBacktestIntent(text);
    if (intent.kind === 'negated') {
      append('assistant', 'Nothing was run. A negative instruction is never treated as approval.');
      return;
    }
    if (intent.kind === 'workspace') {
      handleBacktestFollowUp(text, intent.stockQuery, 'workspace');
      return;
    }
    if (intent.kind === 'none' && handleAwaitingSymbol(text)) return;
    if (intent.kind === 'backtest') {
      handleBacktestFollowUp(text, intent.stockQuery);
      return;
    }

    // Clear an unapproved review before the request is sent, so a later failed
    // request can never leave an obsolete review available for approval.
    supersedeReview();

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
        history: shareTurns ? turns.current : [],
        ...(shareContext && activeMemory && !savedScreenOnly ? { screenContext: {
          strategy: activeMemory.strategy, universe: activeMemory.universe,
          mode: activeMemory.mode, asOf: activeMemory.asOf, focusSymbolId: focusedSymbol?.id,
        } } : {}),
      }, controller.signal);
      if (generation.current !== owned) return;
      if (data.originatingRevision !== originatingRevision) throw new Error('This research response is stale.');
      if (shareTurns && turns.current === sharedWindow && data.method !== 'unavailable') {
        turns.current = [
          ...turns.current.slice(-6),
          { role: 'user', text: text.slice(0, 1000) },
          { role: 'assistant', text: data.message.slice(0, 1000) },
        ];
      }
      append('assistant', data.message, {
        methodLabel: methodLabel(data.method, data.provider),
        warnings: data.warnings,
      });
      if (data.method === 'unavailable') setError(data.message);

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

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!prompt.trim()) return;
    const text = prompt;
    setPrompt('');
    await submitText(text);
  };

  const onComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as KeyboardEvent & { isComposing?: boolean };
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (native.isComposing || native.keyCode === 229) return;
    event.preventDefault();
    if (!prompt.trim() || loading || reviewStatus === 'running') return;
    const text = prompt;
    setPrompt('');
    void submitText(text);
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

  const welcome = !messages.length && !review && !proposal && !screenPlan;

  return (
    <section
      aria-label="Research conversation"
      data-welcome={welcome}
      className={(full ? 'h-full' : 'h-full border-l border-white/10') + ' research-desk flex min-h-0 flex-col bg-[#111113]'}
      onKeyDown={event => { if (event.key === 'Escape' && onClose) onClose(); }}
    >
      <div className={(full ? 'max-w-[820px]' : 'max-w-[760px]') + ' mx-auto flex h-full min-h-0 w-full flex-col'}>
        {activeMemory && (
          <ResearchContext savedOnly={savedScreenOnly} title={activeMemory.strategy.name} ticker={activeMemory.focus?.ticker} cutoff={activeMemory.asOf}
            mode={activeMemory.mode} restored={restored} expanded={expanded}
            onInspect={() => setExpanded(value => !value)}
            onForget={forgetContext}
            onReview={focusedSymbol && !busy && !review ? () => prepareReview('screen', focusedSymbol) : undefined} />
        )}
        {expanded && activeMemory && (
          <section aria-label="Remembered rules" className="max-h-[30vh] overflow-y-auto border-b border-white/10 px-5 py-3 text-sm">
            <p className="whitespace-pre-line">{describeScreen(activeMemory)}</p>
            <p className="mt-2 text-xs">Source: {activeMemory.method === 'external_ai' ? 'AI-assisted rule plan' : 'Built-in rules, not AI'}. No quotes, results or approvals are restored. Forget context removes the remembered rules and stock, not your messages or saved strategies.</p>
          </section>
        )}
        {memory && !activeMemory && <p role="status" className="px-4 py-2 text-xs text-amber-200">
          Saved screen inactive: the data mode is different or not confirmed.
          <button className="ml-2 underline" onClick={forgetContext}>Forget context</button>
        </p>}
        <div role="log" aria-live="polite" aria-label="Conversation" className="research-thread min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 sm:py-10">
          {archived.messages.length > 0 && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-neutral-400">
              <span>{archiveFailed ? 'Previous conversation is only in this tab.' : 'A previous conversation is saved in this browser.'}</span>
              <button type="button" onClick={() => archive({messages: [], context: null})} className="underline">Delete previous chat</button>
              <button type="button" onClick={restorePreviousConversation} className="underline decoration-neutral-600 underline-offset-2 hover:text-neutral-200">
                Restore previous conversation ({archived.messages.length})
              </button>
            </div>
          )}

          {welcome && <ResearchWelcome dataMode={dataMode} onSubmit={text => { setPrompt(''); void submitText(text); }} />}

          <div className="space-y-6">
            {messages.map(message => message.sender === 'user' ? (
              <article key={message.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[#24262c] px-4 py-2.5 text-sm leading-6 text-neutral-100 whitespace-pre-wrap break-words">
                  {message.text}
                </div>
              </article>
            ) : (
              <article key={message.id} ref={message === messages.at(-1) ? lastReply : undefined} className="max-w-[92%] space-y-1.5">
                <p className="text-[11px] uppercase tracking-wide text-neutral-500">Stragy</p>
                <div className="text-sm leading-7 text-neutral-200 whitespace-pre-wrap break-words">{message.text}</div>
                {message.methodLabel && <p className="text-[11px] text-neutral-500">{message.methodLabel}</p>}
                {message.warnings && message.warnings.length > 0 && (
                  <details className="text-[11px] text-neutral-500">
                    <summary className="cursor-pointer">Warnings ({message.warnings.length})</summary>
                    <ul className="mt-1 list-disc space-y-1 pl-4">{message.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
                  </details>
                )}
              </article>
            ))}

            {screenPlan && (
              <ScreenResultCard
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

            {proposal && (
              <article aria-label="Draft proposal" className="rounded-2xl border border-white/10 bg-[#171719] p-4 sm:p-5 space-y-4">
                <header>
                  <p className="text-[11px] uppercase tracking-wide text-neutral-500">Draft · review before use</p>
                  <h3 className="mt-1 text-lg font-semibold text-neutral-100">{proposal.validatedCandidate.name}</h3>
                  <p className="mt-1 text-xs text-neutral-400">
                    {proposal.provider.aiGenerated
                      ? 'AI-generated via ' + proposal.provider.name + (proposal.provider.model ? ' / ' + proposal.provider.model : '') + '. The rules were schema-validated, not performance-verified.'
                      : 'Local keyword rules · not AI. Only explicit edits found in your text are proposed.'}
                  </p>
                </header>
                <div>
                  <h4 className="text-xs font-medium uppercase tracking-wide text-neutral-500">Changes</h4>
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
                <p className="text-xs text-neutral-500">Apply changes the workspace draft only. Prepare a separate backtest review to run it. Nothing is saved automatically.</p>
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

            {validatedResult && <BacktestResultCard key={validatedResult.backtestId} result={validatedResult}
              onOpenDetails={onOpenDetails ? () => onOpenDetails(validatedResult) : undefined}
              onSaveStrategy={onSaveStrategy} />}
            <div ref={endRef} />
          </div>
        </div>

        <div className="research-composer shrink-0 border-t border-white/8 bg-[#111113] px-4 py-3 sm:px-6 sm:py-4">
          <div className={(full ? 'max-w-[820px]' : 'max-w-[760px]') + ' mx-auto space-y-2'}>
            {applyStatus && <p role="status" className="text-xs text-neutral-400">{applyStatus}</p>}
            {clipboardStatus && <p role="status" className="text-xs text-neutral-400">{clipboardStatus}</p>}
            {saveStatus && <p role="status" className="text-xs text-neutral-400">{saveStatus}</p>}
            {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
            {loading && !scanPending && <p role="status" className="text-xs text-neutral-400">Preparing a response with validated tools…</p>}
            {reviewStatus === 'running' && <p role="status" className="text-xs text-neutral-400">Backtest running on the reviewed assumptions…</p>}

            <form onSubmit={send}>
              <label htmlFor="copilot-prompt" className="sr-only">Research request</label>
              <div className="rounded-2xl border border-white/12 bg-[#18181b] px-3 py-2 shadow-lg shadow-black/20 transition focus-within:border-sky-300/50">
                <textarea
                  id="copilot-prompt"
                  rows={2}
                  maxLength={4000}
                  value={prompt}
                  onChange={event => {
                    setPrompt(event.target.value);
                    if (scanPending) cancelPendingRequest();
                  }}
                  onKeyDown={onComposerKeyDown}
                  placeholder="Describe what you want to research…"
                  className="max-h-40 min-h-[48px] w-full resize-none bg-transparent px-1 py-1.5 text-sm leading-6 text-neutral-100 outline-none placeholder:text-neutral-600"
                />
                <div className="flex items-center justify-between gap-2">
                  <details className="relative text-[11px] text-neutral-500">
                    <summary className="cursor-pointer select-none rounded px-1 py-1 hover:text-neutral-300">Request options</summary>
                    <div className="absolute bottom-full left-0 z-10 mb-2 max-h-[45vh] w-64 overflow-y-auto rounded-xl border border-white/10 bg-[#1d1d20] p-3 shadow-xl">
                      <p className="mb-2 text-xs text-neutral-300">If external AI is configured, it can receive your request and current strategy. Extra context is optional.</p>
                      <label className="flex gap-2 text-xs text-neutral-300">
                        <input type="checkbox" checked={allowLocal} onChange={event => setAllowLocal(event.target.checked)} />
                        Allow local keyword fallback (not AI)
                      </label>
                      <label className="mt-2 flex gap-2 text-xs text-neutral-300">
                        <input type="checkbox" disabled={savedScreenOnly} checked={shareContext && !savedScreenOnly} onChange={event => setShareContext(event.target.checked)} />
                        Include active screen rules, ticker and cutoff with follow-ups to the configured provider.
                      </label>
                      <label className="mt-2 flex gap-2 text-xs text-neutral-300">
                        <input type="checkbox" checked={shareTurns} onChange={event => {
                          turns.current = [];
                          setShareTurns(event.target.checked);
                        }} />
                        Share up to four subsequent exchanges in this chat with the configured provider. No restored history or local approvals.
                      </label>
                      <p className="mt-2 text-[11px] text-neutral-400">Local tools can explain your rules, switch stocks and draft explicit risk changes without an AI call.</p>
                    </div>
                  </details>
                  <div className="flex items-center gap-2">
                    {busy && (
                      <button type="button" onClick={reviewStatus === 'running' ? cancelRun : cancelPendingRequest} className="rounded-lg px-2 py-1 text-[11px] text-neutral-400 hover:text-neutral-200">
                        Cancel research
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={loading || reviewStatus === 'running' || !!pendingApply.current || !prompt.trim()}
                      className="flex items-center gap-1.5 rounded-xl bg-sky-200 px-3 py-1.5 text-xs font-semibold text-[#101012] hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Send size={13} />
                      Send request
                    </button>
                  </div>
                </div>
              </div>
            </form>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-600">
              <span>Enter to send · Shift+Enter for a new line · no broker orders</span>
              <button type="button" onClick={clearConversation} className="flex items-center gap-1 hover:text-neutral-400">
                <RotateCcw size={11} />
                New chat
              </button>
            </div>
            {((shareContext && !savedScreenOnly) || shareTurns) && <p role="status" className="text-xs text-amber-200">
              Extra context enabled for configured AI: {[shareContext && !savedScreenOnly && 'screen rules', shareTurns && 'recent exchanges'].filter(Boolean).join(' and ')}.
            </p>}
            <p className="text-[10px] text-neutral-700">{historyStatus} Research output is not investment advice.</p>
            <div className="flex flex-wrap gap-3 text-[11px] text-neutral-500">
              {messages.length > 0 && <button type="button" onClick={() => resetConversation()} className="underline">Delete this chat</button>}
              {onClose && <button type="button" onClick={onClose} className="flex items-center gap-1 hover:text-neutral-300"><X size={12} /> Close chat</button>}
              {archived.messages.length > 0 && <button type="button" onClick={restorePreviousConversation} className="flex items-center gap-1 hover:text-neutral-300"><Plus size={12} /> Restore previous</button>}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
