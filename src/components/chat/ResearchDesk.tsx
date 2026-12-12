import React from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, History, Layers3, MoveUpRight, ScanLine, ShieldCheck, Trash2, TrendingUp } from 'lucide-react';

type DataMode = 'demo' | 'real' | 'unknown';
interface WelcomeProps {
  dataMode: DataMode;
  onSubmit: (text: string) => void;
}

const screenRequest = 'Find Nifty 50 RSI oversold stocks after recently overbought';

/** A diagram of the actual RSI rule, not an invented price or performance chart. */
function RuleDiagram() {
  return <svg className="research-rule" viewBox="0 0 340 82" aria-hidden="true" fill="none">
    <g stroke="currentColor" opacity=".23" strokeDasharray="3 5">
      <path d="M0 19H302 M0 62H302" />
    </g>
    <g stroke="currentColor" opacity=".16">
      {Array.from({ length: 21 }, (_, i) => <path key={i} d={'M' + (i * 14 + 4) + ' 4v72'} />)}
    </g>
    <path d="M4 35 18 26 32 37 46 25 60 30 74 22 88 11 102 26 116 23 130 34 144 30 158 47 172 41 186 47 200 53 214 42 228 46 242 58 256 49 270 56 284 69"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    <g fill="currentColor">
      <circle cx="88" cy="11" r="9" opacity=".13" />
      <circle cx="88" cy="11" r="3.5" />
      <circle cx="284" cy="69" r="9" opacity=".13" />
      <circle cx="284" cy="69" r="3.5" />
      <text x="311" y="23" fontSize="12">70</text>
      <text x="311" y="66" fontSize="12">30</text>
    </g>
  </svg>;
}

export function ResearchWelcome({ dataMode, onSubmit }: WelcomeProps) {
  return <div className="research-welcome">
    <div className="research-intro">
      <p className="desk-overline"><span aria-hidden="true" /> Strategy research</p>
      <h1>What would you like to research?</h1>
      <p className="research-deck">Ask “Backtest my strategy” to review the builder, or start a market screen. Nothing runs without your approval.</p>
    </div>
    <div className="research-starters">
      <button type="button" className="research-screen" aria-label={screenRequest} onClick={() => onSubmit(screenRequest)}>
        <span className="research-tool"><ScanLine size={17} aria-hidden="true" /> Screen stocks <ArrowUpRight size={17} aria-hidden="true" /></span>
        <span className="research-question">Find Nifty 50 RSI reversals</span>
        <span className="research-explain">Below 30 now, after reaching 70 in the previous 20 sessions.</span>
        <RuleDiagram />
        <span className="research-caption">RSI (14) · Rule illustration, not market data</span>
      </button>
      <button type="button" className="research-example" onClick={() => onSubmit('Set my stop loss to 3%')}>
        <span className="research-tool"><ShieldCheck size={17} aria-hidden="true" /> Draft an exit <ArrowUpRight size={17} aria-hidden="true" /></span>
        <span className="research-question">Set my stop loss to 3%</span>
      </button>
      <button type="button" className="research-example" onClick={() => onSubmit('Set my trailing stop to 2%')}>
        <span className="research-tool"><TrendingUp size={17} aria-hidden="true" /> Adjust risk <ArrowUpRight size={17} aria-hidden="true" /></span>
        <span className="research-question">Use a 2% trailing stop</span>
      </button>
    </div>
    <p className="research-source-note">
      {dataMode === 'demo' ? 'Demo workspace · Prices are generated and the stock list is illustrative.'
        : dataMode === 'real' ? 'Public data mode · Price history is checked per request. Check each result for coverage and cutoff.'
        : 'Market data is unconfirmed. You can still work on a strategy draft.'}
    </p>
  </div>;
}

interface ContextProps {
  title: string;
  ticker?: string;
  cutoff?: string;
  mode: 'demo' | 'real';
  restored: boolean;
  savedOnly?: boolean;
  expanded?: boolean;
  onForget: () => void;
  onReview?: () => void;
  onInspect: () => void;
}

export function ResearchContext({ title, ticker, cutoff, mode, restored, savedOnly, expanded = false, onForget, onReview, onInspect }: ContextProps) {
  const Symbol = restored ? History : Layers3;
  const Disclosure = expanded ? ChevronUp : ChevronDown;
  return <section aria-label="Research context" className="research-context">
    <button type="button" className="research-inspect" aria-expanded={expanded}
      aria-label={expanded ? 'Hide context' : 'Inspect context'} onClick={onInspect}>
      <Symbol size={18} aria-hidden="true" />
      <span className="research-context-label">
        <span>{savedOnly ? 'Saved screen' : restored ? 'Restored' : 'In context'} · {mode === 'demo' ? 'Demo' : 'Daily data'}{cutoff ? ' · ' + cutoff : ''}</span>
        <strong title={title}>{ticker ? ticker + ' · ' : ''}{title}</strong>
      </span>
      <Disclosure size={16} aria-hidden="true" />
    </button>
    {onReview && <button type="button" className="research-revisit" onClick={onReview}>
      Review again <MoveUpRight size={14} aria-hidden="true" />
    </button>}
    <button type="button" aria-label="Forget context" title="Forget context" className="research-forget" onClick={onForget}>
      <Trash2 size={16} aria-hidden="true" />
    </button>
  </section>;
}
