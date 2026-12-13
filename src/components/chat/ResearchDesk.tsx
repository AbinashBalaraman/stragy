import React from 'react';
import { ChartNoAxesCombined, ChevronDown, ChevronUp, History, Layers3, MoveUpRight, ScanLine, ShieldCheck, Trash2, Library } from 'lucide-react';

type DataMode = 'demo' | 'real' | 'unknown';

/** A small, original sunrise mark for the chat, also used on replies. */
export function ResearchMark() {
  return <svg className="chat-mark" viewBox="0 0 64 56" fill="none" aria-hidden="true">
    <g stroke="currentColor" strokeWidth="4.2" strokeLinecap="round">
      <path d="M32 4v5M11 13l4 4M5 31h4M53 13l-4 4M59 31h-4" />
    </g>
    <path fill="currentColor" d="M13 33c0-11 8-19 19-19s19 8 19 19c0 11-8 19-19 19-4 0-8-1-11-3l-8 2 2-9c-1-2-2-6-2-9Z" />
    <rect x="24" y="27.5" width="4" height="9" rx="2" fill="white"/>
    <rect x="36" y="25" width="4" height="11.5" rx="2" fill="white"/>
    <path d="M27.5 41c3 2.75 6 2.75 9 0" stroke="white" strokeWidth="2" strokeLinecap="round" />
  </svg>;
}

export function ResearchWelcome() {
  return <header className="chat-welcome">
    <ResearchMark/>
    <h1>What should we test?</h1>
  </header>;
}

const starters = [
  {icon: ChartNoAxesCombined, title: 'Review my strategy', prompt: 'Backtest my strategy'},
  {icon: ScanLine, title: 'Find Nifty 50 RSI reversals', prompt: 'Find Nifty 50 RSI oversold stocks after recently overbought'},
  {icon: ShieldCheck, title: 'Set my stop loss to 3%', prompt: 'Set my stop loss to 3%'},
  {icon: Library, title: 'Explore templates', prompt: 'List template categories'},
];

export function ResearchStarters({dataMode, onSubmit, disabled}: {
  dataMode: DataMode; onSubmit: (text: string) => void; disabled: boolean;
}) {
  return <div className="chat-starters">
    <div>
      {starters.map(({icon: Icon, title, prompt}) =>
        <button type="button" key={title}
          title={prompt} disabled={disabled} onClick={() => onSubmit(prompt)}>
          <Icon size={16} aria-hidden="true" /> {title}
        </button>)}
    </div>
    <p>{dataMode === 'demo' ? 'Demo workspace · Prices are generated. The stock list is illustrative.'
      : dataMode === 'real' ? 'Public data mode · Check the source and cutoff of each result.'
      : 'Market data is unconfirmed. You can still work on a strategy draft.'}</p>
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
      onClick={onInspect}>
      <span className="sr-only">{expanded ? 'Hide context' : 'Inspect context'}</span>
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
