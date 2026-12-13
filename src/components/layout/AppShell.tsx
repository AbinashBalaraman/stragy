import React, { useEffect, useRef, useState } from 'react';
import {
  BookMarked, ChartNoAxesCombined, ShieldCheck, CloudOff, Database,
  FlaskConical, Menu, MessagesSquare, Plus, ScanLine, Settings, SlidersHorizontal, X,
} from 'lucide-react';

export type AppView = 'chat' | 'builder' | 'results' | 'scanner' | 'library' | 'settings';

interface Props {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  onNewChat: () => void;
  dataMode: 'real' | 'demo' | 'unknown';
  children: React.ReactNode;
  footer?: React.ReactNode;
  recent?: React.ReactNode;
}

const destinations = [
  { view: 'chat', name: 'Conversation', short: 'Chat', icon: MessagesSquare },
  { view: 'scanner', name: 'Market scanner', short: 'Scan', icon: ScanLine },
  { view: 'builder', name: 'Strategy builder', short: 'Build', icon: SlidersHorizontal },
  { view: 'results', name: 'Backtest analytics', short: 'Results', icon: ChartNoAxesCombined },
  { view: 'library', name: 'Saved strategies', short: 'Saved', icon: BookMarked },
  { view: 'settings', name: 'Settings', short: 'Settings', icon: Settings },
] as const;

const sources = {
  real: { icon: Database, label: 'Public data mode', short: 'Public', note: 'Prices are checked per request. No live quotes.' },
  demo: { icon: FlaskConical, label: 'Generated demo data', short: 'Demo', note: 'Generated prices and an illustrative stock list. Not market observations.' },
  unknown: { icon: CloudOff, label: 'Data not confirmed', short: 'Unverified', note: 'Check the instrument list before running research.' },
};

function Wordmark() {
  return <span className="desk-brand">
    <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="34" height="34" rx="10" fill="#ff6a3a"/>
      <path d="M26.5 9.5H14a5 5 0 0 0 0 10h8a3.5 3.5 0 0 1 0 7H9.5" stroke="white" strokeWidth="4" strokeLinecap="round"/>
      <path d="M18 5.5v24" stroke="white" strokeWidth="1.6" strokeLinecap="round"/>
    </svg>
    Stragy
  </span>;
}

type NavigationProps = Pick<Props, 'activeView' | 'onNavigate' | 'onNewChat'>;
const shortNames:Record<AppView,string> = {builder:'Builder',scanner:'Scanner',results:'Analytics',library:'Saved',chat:'Conversation',settings:'Settings'};
const order = [destinations[2],destinations[1],destinations[3],destinations[4],destinations[0],destinations[5]];

function Navigation({ activeView, onNavigate, onNewChat, mobile }: NavigationProps & { mobile?:boolean }) {
  return <nav aria-label="Primary" className="studio-nav">
    {mobile && <button type="button" className="desk-new" onClick={onNewChat}>
      <Plus size={18} aria-hidden="true" /> New chat
    </button>}
    {(mobile?destinations:order).map(({ view, name, icon: Icon }) =>
      <button key={view} type="button" onClick={() => onNavigate(view)} aria-label={name} title={view==='settings'?name:undefined}
        aria-current={activeView === view ? 'page' : undefined} data-page={view}>
        <Icon size={17} aria-hidden="true" /> {mobile?name:shortNames[view]}
      </button>
    )}
  </nav>;
}

function Source({ mode }: { mode: Props['dataMode'] }) {
  const { icon: Icon, label, short } = sources[mode];
  return <span className="desk-source" data-mode={mode} title={label}>
    <Icon size={14} aria-hidden="true" />
    <span className="desk-wide">{label}</span>
    <span className="desk-small">{short}</span>
  </span>;
}

export function AppShell({ activeView, onNavigate, onNewChat, dataMode, children, footer, recent }: Props) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef(false);
  const closeDrawer = () => setDrawerOpen(false);
  const navigate = (view: AppView) => {
    onNavigate(view);
    closeDrawer();
  };
  const newChat = () => {
    onNewChat();
    closeDrawer();
  };
  const focusPrompt = () => {
    mainRef.current?.querySelector<HTMLTextAreaElement>('#copilot-prompt')?.focus();
  };
  const ask = () => {
    if (activeView === 'chat') focusPrompt();
    else {
      pendingFocus.current = true;
      navigate('chat');
    }
  };

  useEffect(() => {
    if (activeView === 'chat' && pendingFocus.current) {
      pendingFocus.current = false;
      focusPrompt();
    }
  }, [activeView]);

  useEffect(() => {
    if (drawerOpen || activeView !== 'chat') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.isComposing || event.defaultPrevented ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
      if (!mainRef.current?.querySelector('#copilot-prompt')) return;
      event.preventDefault();
      focusPrompt();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [activeView, drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const panel = drawerRef.current;
    const trigger = triggerRef.current;
    const items = () => Array.from(panel?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ) ?? []);
    items()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setDrawerOpen(false);
      }
      if (event.key !== 'Tab') return;
      const focusable = items();
      const first = focusable[0], last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const wide = window.matchMedia?.('(min-width: 1024px)');
    const resize = () => { if (wide?.matches) setDrawerOpen(false); };
    wide?.addEventListener?.('change', resize);
    document.addEventListener('keydown', onKey);
    return () => {
      wide?.removeEventListener?.('change', resize);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = originalOverflow;
      trigger?.focus();
    };
  }, [drawerOpen]);

  const status = <div className="studio-status">
    <div className="studio-disclosure">
      <Source mode={dataMode}/><p>{sources[dataMode].note}</p>
    </div>
    {footer && <div className="desk-save">{footer}</div>}
    <div className="studio-assurance"><ShieldCheck size={15} aria-hidden/> Research only · no orders</div>
  </div>;

  return <div className="stragy-shell" data-view={activeView}>
    <div className="desk-frame" inert={drawerOpen}>
      <a href="#workspace-content" className="desk-skip">Skip to workspace</a>
      <div className="desk-stage">
        <header className="studio-mast">
          <div className="studio-bar">
            <button className="studio-menu" ref={triggerRef} type="button" aria-label="Open navigation"
              aria-expanded={drawerOpen} aria-controls="mobile-navigation" onClick={() => setDrawerOpen(true)}>
              <Menu size={20} aria-hidden="true" />
            </button>
            <button className="studio-brand" type="button" aria-label="Stragy" title="Open conversation" onClick={ask}><Wordmark /></button>
            <Navigation activeView={activeView} onNavigate={navigate} onNewChat={newChat}/>
            <div className="studio-tools">
              <Source mode={dataMode}/>
              {recent}
              {activeView==='chat'&&<button type="button" className="studio-focus" onClick={ask}
                aria-keyshortcuts="/" aria-label="Focus prompt" title="Focus prompt (/)"><kbd>/</kbd></button>}
              {activeView!=='chat' && <button type="button" className="studio-new" aria-label="New chat" title="New chat" onClick={newChat}>
                <Plus size={18} aria-hidden="true" /><span>New chat</span>
              </button>}
            </div>
          </div>
        </header>
        <main id="workspace-content" tabIndex={-1} ref={mainRef} className="desk-content">{children}</main>
        <footer className="studio-foot">{status}</footer>
        <nav aria-label="Quick navigation" className="desk-mobile-tabs">
          {order.map(({ view, short, icon: Icon }) =>
            <button key={view} type="button" onClick={() => navigate(view)} aria-current={activeView === view ? 'page' : undefined}>
              <Icon size={19} aria-hidden="true" /> {short}
            </button>
          )}
        </nav>
      </div>
    </div>
    {drawerOpen && <div className="desk-drawer">
      <button type="button" aria-label="Close navigation overlay" className="desk-overlay" onClick={closeDrawer} tabIndex={-1} />
      <div ref={drawerRef} id="mobile-navigation" role="dialog" aria-modal="true" aria-label="Navigation menu" className="desk-drawer-panel">
        <div className="desk-drawer-header"><Wordmark />
          <button type="button" aria-label="Close navigation" className="desk-icon" onClick={closeDrawer}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <Navigation activeView={activeView} onNavigate={navigate} onNewChat={newChat} mobile/>
        {status}
      </div>
    </div>}
  </div>;
}
