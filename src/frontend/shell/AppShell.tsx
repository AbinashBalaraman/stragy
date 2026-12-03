import type { ReactNode } from 'react';
import { BarChart3, MessageSquare } from 'lucide-react';
import { useLang } from '../lang';
import { t } from '../i18n';
import type { Key } from '../i18n';
import type { CacheStats } from '../stragy/client';

export type Screen = 'chat' | 'scanner';

type Props = {
  screen: Screen;
  onNavigate: (screen: Screen) => void;
  cache: CacheStats | null;
  /** False until the first cache request settles; never cry "unavailable" while loading. */
  cacheLoaded?: boolean;
  mode: string;
  connected: boolean;
  /** Live SSE link state; a dropped stream must not keep saying "Connected". */
  connection?: 'connecting' | 'connected' | 'reconnecting' | 'stopped';
  children: ReactNode;
};

function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="1" y="1" width="22" height="22" rx="5" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M5 16.5 9.5 10l3 3.5L19 6" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="19" cy="6" r="1.6" fill="var(--accent)" />
    </svg>
  );
}

const NAV: Array<{ id: Screen; icon: typeof MessageSquare; key: Key }> = [
  { id: 'chat', icon: MessageSquare, key: 'navChat' },
  { id: 'scanner', icon: BarChart3, key: 'navScanner' },
];

/** Ribbon cache line. A missing snapshot is reported as missing: "0 symbols" reads
 *  like a healthy empty cache and hides a failed /api/v2/market/cache call. */
export function cacheSummary(cache: CacheStats | null, loaded = true): string {
  if (!cache) return loaded ? 'cache unavailable' : 'loading cache…';
  return `${cache.symbols} symbols · EOD ${cache.lastDate || '—'}`;
}

export function AppShell({ screen, onNavigate, cache, cacheLoaded = true, mode, connected, connection, children }: Props) {
  const lang = useLang().lang;
  const cacheLabel = cacheSummary(cache, cacheLoaded);
  const link = connection === 'reconnecting' ? t(lang, 'reconnecting')
    : connected || connection === 'connected' ? t(lang, 'connected')
      : t(lang, 'connecting');
  const linkDown = connection === 'reconnecting' || connection === 'stopped';

  return (
    <div className="app" data-screen={screen}>
      <header className="ribbon">
        <div className="brand">
          <BrandMark />
          <div>
            <div className="brand-name">STRAGY<span>.</span></div>
            <div className="brand-sub">{t(lang, 'brandSub')}</div>
          </div>
        </div>
        <div className="rib-cache" aria-label={`Cache coverage: ${cacheLabel}`}>
          <span className="rib-label">CACHE</span>
          <b className="tnum">
            {cache
              ? <><span className="cache-count">{cache.symbols} symbols · </span>EOD {cache.lastDate || '—'}</>
              : cacheLabel}
          </b>
        </div>
        <div className={`rib-engine${linkDown ? ' is-reconnecting' : ''}`}>
          <span className={`dot ${linkDown || !connected ? 'muted' : ''}`} />
          <span><span className="eng-connected">{link} · </span><b>{mode === 'real' ? t(lang, 'modeReal') : t(lang, 'modeDemo')}</b></span>
        </div>
      </header>

      <nav className="rail" aria-label="Main navigation">
        {NAV.map(({ id, icon: Icon, key }) => (
          <button key={id} type="button" className={`rail-item ${screen === id ? 'active' : ''}`} aria-current={screen === id ? 'page' : undefined} data-testid={`nav-${id}`} onClick={() => onNavigate(id)}>
            <Icon aria-hidden /> {t(lang, key)}
          </button>
        ))}
        <div className="rail-sep" />
        <div className="rail-foot">
          <b>Observed, not modeled</b>
          Research only. Nothing is saved or traded without an explicit action.
          <div className="rail-disclaimer">{t(lang, 'footerDisclaimer')}</div>
        </div>
      </nav>

      <main className="main">{children}</main>

      <footer className="app-disclaimer" data-testid="app-disclaimer">{t(lang, 'footerDisclaimer')}</footer>

      <nav className="mobile-nav" aria-label="Main navigation">
        {NAV.map(({ id, icon: Icon, key }) => (
          <button key={id} type="button" className={screen === id ? 'active' : ''} aria-current={screen === id ? 'page' : undefined} data-testid={`nav-${id}`} onClick={() => onNavigate(id)}>
            <Icon aria-hidden /> <span>{t(lang, key)}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
