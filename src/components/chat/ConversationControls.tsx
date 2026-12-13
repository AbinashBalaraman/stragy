import React, { useEffect, useRef, useState } from 'react';
import {ArrowDown, ArrowUp, ArrowUpLeft, Check, ChevronDown, CircleHelp, Copy, FileSliders, Search, X} from 'lucide-react';
import type {ChatMessage} from '../../client/researchMemory';
import type {StrategyAST} from '../../shared/strategy/types';
import {validateStrategy} from '../../shared/strategy/schema';
import {renderRuleInPlainLanguage} from '../../shared/strategy/renderPlainLanguage';

export function BuilderSnapshot({strategy, ticker, sharing}: {
  strategy: StrategyAST; ticker?: string; sharing: boolean;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [visible, setVisible] = useState(false);
  const {stopLoss, takeProfit, trailingStop} = strategy.risk;
  const distance = (item: {type:string;value:number}|null) => !item ? 'Off'
    : item.value + ({percent:'%', rr:' × stop distance', atr:' × ATR', points:' points'}[item.type] ?? ' ' + item.type);
  return <>
    <button className="chat-action chat-builder" type="button" aria-haspopup="dialog"
      title="Inspect current strategy"
      onClick={() => {setVisible(true); modal.current?.showModal();}}>
      <FileSliders size={17} aria-hidden="true"/><span>Builder</span>
      <strong>{ticker || 'Unverified'}</strong><span className="sr-only">Inspect current strategy</span><ChevronDown size={14} aria-hidden="true"/>
    </button>
    <dialog className="chat-dialog" ref={modal} aria-label="Builder context" onClose={() => setVisible(false)}>
      {visible && <>
        <header><h2>Builder context</h2><button type="button" aria-label="Close Builder context" onClick={() => modal.current?.close()}><X size={18}/></button></header>
        <p>Your current Builder settings. Drafts, screens and completed runs may use different rules or instruments.</p>
        <h3>{ticker || 'Instrument not verified'} · {strategy.universe.timeframe}</h3>
        <p>{strategy.name}</p>
        {validateStrategy(strategy).success ? <>
          {(['entry','exit'] as const).map(group =>
            <section key={group}>
              <h3>{group === 'entry' ? 'Entry conditions' : 'Exit conditions'}</h3>
              {strategy.rules[group].length ? <ul>{strategy.rules[group].map((rule,i) =>
                <li key={i}>{renderRuleInPlainLanguage(rule, strategy.indicators)}</li>)}</ul> : <p>No rules set.</p>}
            </section>)}
          <h3>Risk controls</h3>
          <p>Stop {distance(stopLoss)} · Target {distance(takeProfit)} · Trailing stop {distance(trailingStop)}</p>
        </> : <p role="status">Resolve invalid inputs in Builder to see a reliable summary.</p>}
        <footer>Chat history is local to this browser. {sharing
          ? 'Extra context is enabled for configured AI. Check Request options before sending.'
          : 'Extra context sharing is off. If external AI is configured it may still receive your request and current strategy.'}</footer>
      </>}
    </dialog>
  </>;
}

const commands = [
  ['Builder', 'What are we testing?', 'Show my indicators', 'Add EMA(20) as demoEma', 'Set allocation to 25%', 'Set my trailing stop to 2%', 'Set slippage to 4 basis points'],
  ['Scanner', 'Open sector heatmap in Scanner for NIFTY IT', 'Open scanner calendar', 'Filter scanner trends to bullish'],
  ['Backtests', 'Backtest my strategy on TCS', 'Open my latest backtest', 'Compare my last two backtests', 'Show winning trades', 'Show fee explanations', 'Download my last run as JSON'],
  ['Strategies', 'List template categories', 'List saved strategies', 'Save my strategy as Sandstone', 'Open my saved strategies'],
  ['Help', 'Show chat commands'],
];

/** Examples are inserted for editing. Choosing one is not permission to send it. */
export function CommandBrowser({disabled, insert}: {disabled: boolean; insert: (text:string) => void}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const groups = commands.map(([label, ...items]) => ({label, items:items.filter(item => (label + ' ' + item).toLowerCase().includes(q))})).filter(group => group.items.length);
  return <>
    <button type="button" aria-label="Chat commands" title="Browse chat commands" className="chat-action chat-command"
      aria-haspopup="dialog" disabled={disabled} onClick={() => {
        setQuery(''); setVisible(true); modal.current?.showModal();
      }}><CircleHelp size={17} aria-hidden="true"/><span>Commands</span></button>
    <dialog className="chat-dialog chat-command-panel" ref={modal} aria-label="Chat commands" onClose={() => setVisible(false)}>
      {visible && <>
        <header><h2>Chat commands</h2><button type="button" aria-label="Close commands" onClick={() => modal.current?.close()}><X size={18}/></button></header>
        <p>Choose an example to edit. Nothing runs until you send it.</p>
        <input type="search" autoFocus maxLength={120} aria-label="Find a command" placeholder="Find a command" value={query}
          onChange={event => setQuery(event.target.value)} onKeyDown={event => {if (event.key === 'Enter') event.preventDefault();}}/>
        {!groups.length && <p role="status">No matches. Try “strategy” or “scanner”.</p>}
        {groups.map(({label,items}) => <section key={label}>
          <h3>{label}</h3>
          {items.map(text => <button type="button" key={text} onClick={() => {modal.current?.close(); insert(text);}}>
            {text}<ArrowUpLeft size={16} aria-hidden="true"/>
          </button>)}
        </section>)}
      </>}
    </dialog>
  </>;
}

/** Literal search is deliberately tab-only: neither the query nor its results
 * are appended to the conversation or included in requests. */
export function useChatFind(messages: readonly ChatMessage[]) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const term = query.trim().toLowerCase();
  const matches = open && term ? messages.filter(m => m.text.toLowerCase().includes(term)) : [];
  const selected = matches[position % matches.length];
  const mark = useRef<HTMLElement>(null);
  const move = (direction:number) => {
    if (matches.length) setPosition(index => (index + direction + matches.length) % matches.length);
  };
  function clear() {
    setOpen(false);
    setQuery('');
    setPosition(0);
  }
  function close() {
    clear();
    toggle.current?.focus();
  }
  useEffect(() => { if (open) field.current?.focus(); }, [open]);
  useEffect(() => { mark.current?.scrollIntoView?.({block:'center'}); }, [selected, term]);
  return {
    clear,
    button: messages.length > 0 && <button type="button" className="chat-action" ref={toggle} title="Find in this chat"
      aria-label="Find in this chat" aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
      <Search size={17} aria-hidden="true"/><span>Find</span>
    </button>,
    bar: open && <div className="chat-find" role="search" aria-label="Search this chat" onKeyDown={event => {
      if (event.key === 'Escape') {event.stopPropagation(); close();}
    }}>
      <input type="text" ref={field} value={query} placeholder="Find in this chat" aria-label="Search messages" maxLength={180}
        onChange={event => {setQuery(event.target.value); setPosition(0);}}
        onKeyDown={event => {if (event.key === 'Enter' && !event.nativeEvent.isComposing) {event.preventDefault(); move(event.shiftKey ? -1 : 1);}}}/>
      <span role="status">{term && (matches.length ? (position % matches.length + 1) + ' / ' + matches.length : 'No matches')}</span>
      <button type="button" aria-label="Previous matching message" disabled={!matches.length} onClick={() => move(-1)}><ArrowUp size={16}/></button>
      <button type="button" aria-label="Next matching message" disabled={!matches.length} onClick={() => move(1)}><ArrowDown size={16}/></button>
      <button type="button" aria-label="Close search" onClick={close}><X size={16}/></button>
    </div>,
    render: (message: ChatMessage) => {
      if (message !== selected) return message.text;
      const i = message.text.toLowerCase().indexOf(term);
      return <>{message.text.slice(0,i)}<mark ref={mark}>{message.text.slice(i,i+term.length)}</mark>{message.text.slice(i+term.length)}</>;
    },
  };
}

export function CopyReply({text}: {text:string}) {
  const [label, setLabel] = useState('');
  const id = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => {++id.current; clearTimeout(timer.current);}, []);
  async function copy() {
    const ticket = ++id.current;
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      if (ticket === id.current) setLabel('Copied');
    } catch {
      if (ticket === id.current) setLabel('Copy unavailable');
    }
    if (ticket === id.current) timer.current = setTimeout(() => setLabel(''), 2200);
  }
  return <button type="button" className="chat-msg-action" aria-label="Copy reply" title="Copy reply" onClick={() => void copy()}>
    {label === 'Copied' ? <Check size={14} aria-hidden="true"/> : <Copy size={14} aria-hidden="true"/>}
    <span role="status">{label}</span>
  </button>;
}
