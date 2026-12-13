import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight, BookMarked, ChartNoAxesCombined, Check, CloudOff, Database,
  FlaskConical, Menu, MessagesSquare, PanelLeft, Plus, ScanLine, Settings, SlidersHorizontal, X,
} from 'lucide-react';

export type AppView = 'chat' | 'builder' | 'results' | 'scanner' | 'library' | 'settings';

interface Props {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  onNewChat: () => void;
  dataMode: 'real' | 'demo' | 'unknown';
  children: React.ReactNode;
  footer?: React.ReactNode;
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
      <path fill="currentColor" d="M3 12.1 16.5 4h15L18 12.1zM3 24 16.5 16h15L18 24z" />
      <path fill="currentColor" d="M3 12.1h15L31.5 20h-15zM3 24h15l13.5 8h-15z" opacity=".52" />
    </svg>
    Stragy
  </span>;
}

type NavigationProps = Pick<Props, 'activeView' | 'onNavigate' | 'onNewChat'>;

function Navigation({ activeView, onNavigate, onNewChat }: NavigationProps) {
  return <nav aria-label="Primary" className="desk-navigation">
    <button type="button" className="desk-new" onClick={onNewChat}>
      <Plus size={18} aria-hidden="true" /> New chat
    </button>
    <span className="desk-overline">Workspace</span>
    {destinations.map(({ view, name, icon: Icon }) =>
      <button key={view} type="button" onClick={() => onNavigate(view)}
        aria-current={activeView === view ? 'page' : undefined} className="desk-link">
        <Icon size={18} aria-hidden="true" /> {name}
      </button>
    )}
  </nav>;
}

function Source({ mode }: { mode: Props['dataMode'] }) {
  const { icon: Icon, label, short } = sources[mode];
  return <span className="desk-source" data-mode={mode} aria-label={label}>
    <Icon size={14} aria-hidden="true" />
    <span className="desk-wide">{label}</span>
    <span className="desk-small">{short}</span>
  </span>;
}

export function AppShell({ activeView, onNavigate, onNewChat, dataMode, children, footer }: Props) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef(false);
  const active = destinations.find(item => item.view === activeView)!;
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

  const nav = <Navigation activeView={activeView} onNavigate={navigate} onNewChat={newChat} />;
  const status = <div className="desk-status">
    <div className="desk-status-row">
      <Source mode={dataMode} />
      <p>{sources[dataMode].note}</p>
    </div>
    {footer && <div className="desk-save">{footer}</div>}
    <div className="desk-assurance"><Check size={14} aria-hidden="true" /> Research only · no orders</div>
  </div>;

  return <div className="stragy-shell" data-view={activeView} data-collapsed={collapsed}>
    <div className="desk-frame" inert={drawerOpen}>
      <a href="#workspace-content" className="desk-skip">Skip to workspace</a>
      {!collapsed && <aside className="desk-rail" aria-label="Workspace navigation">
        <button className="desk-home" type="button" aria-label="Stragy" onClick={() => navigate('chat')}><Wordmark /></button>
        {nav}
        {status}
      </aside>}
      <div className="desk-stage">
        <header className="desk-topbar">
          <button className="desk-icon desk-small" ref={triggerRef} type="button" aria-label="Open navigation"
            aria-expanded={drawerOpen} aria-controls="mobile-navigation" onClick={() => setDrawerOpen(true)}>
            <Menu size={20} aria-hidden="true" />
          </button>
          <button type="button" className="desk-icon desk-wide" aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
            aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
            <PanelLeft size={17} aria-hidden="true" />
          </button>
          <div className="desk-location">
            <span className="desk-wide">Workspace</span>
            <span className="desk-slash desk-wide" aria-hidden="true">/</span>
            <span className="desk-wide">{active.name}</span>
            <span className="desk-small">{activeView === 'chat' ? <Wordmark /> : active.short}</span>
          </div>
          <div className="desk-top-actions">
            <Source mode={dataMode} />
            <button type="button" className="desk-small desk-icon" aria-label="New chat" onClick={newChat}>
              <Plus size={19} aria-hidden="true" />
            </button>
            <button type="button" className="desk-wide desk-ask" onClick={ask}
              aria-keyshortcuts={activeView === 'chat' ? '/' : undefined}>
              {activeView === 'chat' ? <>Focus prompt <kbd aria-hidden="true">/</kbd></> : <>Ask in chat <ArrowUpRight size={15} aria-hidden="true" /></>}
            </button>
          </div>
        </header>
        <main id="workspace-content" tabIndex={-1} ref={mainRef} className="desk-content">{children}</main>
        <nav aria-label="Quick navigation" className="desk-mobile-tabs">
          {destinations.map(({ view, short, icon: Icon }) =>
            <button key={view} type="button" onClick={() => navigate(view)} aria-current={activeView === view ? 'page' : undefined}>
              <Icon size={18} aria-hidden="true" /> {short}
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
        {nav}
        {status}
      </div>
    </div>}
  </div>;
}
