import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, ArrowDown, ArrowUp, Ban, CalendarDays, Database, Download, LoaderCircle, RefreshCw, Search } from 'lucide-react';
import { requestMarketSnapshot, requestScan, type MarketSnapshotResult, type ResearchJobProgress, type ScanResult } from '../../client/api';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import { plainRule, plainRuleId } from '../../client/plainRules';
import { UNIVERSE_OPTIONS } from '../../shared/data/symbols';
import { useLang } from '../lang';
import { t, type Lang } from '../i18n';
import type { CacheStats } from '../stragy/client';

type Props = { cache: CacheStats | null };
type Mode = 'strategy' | 'movers';
type SortKey = 'ticker' | 'lastClose' | 'changePercent' | 'score' | 'date';
type Match = ScanResult['matches'][number];
type Movers = NonNullable<MarketSnapshotResult['movers']>;
type TrendRow = Movers['topGainers'][number];
type TradingSession = NonNullable<Movers['availableTradingSessions']>[number];

const money = (v: number) => `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
const day = (iso?: string) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'date unavailable');

/** Only reported numbers are shown; a missing field is an honest dash. */
const moneyOrDash = (v?: number | null) => typeof v === 'number' && Number.isFinite(v) ? money(v) : '—';
const pctOrDash = (v?: number | null) => typeof v === 'number' && Number.isFinite(v) ? pct(v) : '—';
const numOrDash = (v?: number | null, digits = 2) => typeof v === 'number' && Number.isFinite(v)
  ? v.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
const ratioOrDash = (v?: number | null) => typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)}×` : '—';
const volumeOrDash = (v?: number | null) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`;
  if (Math.abs(v) >= 1e5) return `${(v / 1e5).toFixed(2)} L`;
  return numOrDash(v, 0);
};
const changeCell = (v?: number | null) => (
  <span className={typeof v === 'number' && v >= 0 ? 'up' : 'down'}>{pctOrDash(v)}</span>
);

/** Merge background batches into ONE honest result: no silent truncation. */
function mergeScans(parts: ScanResult[], requested: number): ScanResult {
  const first = parts[0];
  const matches: Match[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    for (const match of part.matches) {
      const key = match.ticker || String(match.symbolId);
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push(match);
    }
  }
  matches.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.ticker.localeCompare(b.ticker));
  const sum = (key: 'scanned' | 'attempted' | 'succeeded' | 'unavailable' | 'failed') =>
    parts.reduce((total, part) => total + (part[key] ?? 0), 0);
  const sourceCoverage: Record<string, number> = {};
  for (const part of parts) for (const [source, count] of Object.entries(part.sourceCoverage ?? {})) sourceCoverage[source] = (sourceCoverage[source] ?? 0) + count;
  return {
    ...first,
    matches,
    matched: matches.length,
    requested,
    scanned: sum('scanned'), attempted: sum('attempted'), succeeded: sum('succeeded'),
    unavailable: sum('unavailable'), failed: sum('failed'),
    sourceCoverage,
    warnings: [...new Set(parts.flatMap(part => part.warnings ?? []))].slice(0, 20),
    errors: parts.flatMap(part => part.errors ?? []).slice(0, 100),
  };
}

/** TradingView-style sorting: one click sorts, the next reverses. */
function sortMatches(matches: Match[], key: SortKey, dir: 'asc' | 'desc'): Match[] {
  const value = (m: Match): string | number => {
    switch (key) {
      case 'ticker': return m.ticker;
      case 'lastClose': return m.lastClose;
      case 'changePercent': return m.changePercent;
      case 'score': return m.score ?? 0;
      case 'date': return m.lastDate;
    }
  };
  return [...matches].sort((a, b) => {
    const av = value(a), bv = value(b);
    const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
    return dir === 'asc' ? cmp : -cmp;
  });
}

function exportCsv(matches: Match[], label: (rule: Match['matchedRules'][number]) => string = (r) => plainRuleId(r.rule)): void {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    ['Ticker', 'Name', 'Sector', 'Date', 'Close (INR)', 'Change %', 'Score', 'Matched rules'].join(','),
    ...matches.map(m => [m.ticker, m.name, m.sector, m.lastDate, m.lastClose, m.changePercent, m.score ?? '', (m.matchedRules ?? []).map(label).join(' | ')].map(esc).join(',')),
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `stragy-scan-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

type TableColumn = { key: string; header: string; cell: (row: TrendRow) => ReactNode; numeric?: boolean };

/** One honest movers table: reported numbers, dashes for missing fields. */
function TrendTable({ rows, title, testId, columns, lang }: {
  rows: TrendRow[]; title: string; testId: string; columns: TableColumn[]; lang: Lang;
}) {
  return (
    <section className="panel" data-testid={testId}>
      <div className="panel-head">
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div className="chiprow" style={{ margin: 0, marginLeft: 'auto' }}>
          <span className="chip" data-testid={`${testId}-count`}><span className="cdot" />{rows.length}</span>
        </div>
      </div>
      <div className="panel-body">
        {rows.length === 0 ? (
          <div className="empty" style={{ padding: 22 }} data-testid={`${testId}-empty`}>{t(lang, 'noRowsInSession')}</div>
        ) : (
          <div className="scan-table-wrap" role="region" aria-label={title} tabIndex={0}>
            <table className="scan-table">
              <caption className="sr-only">{title}</caption>
              <thead><tr>
                <th scope="col">{t(lang, 'ticker')}</th>
                <th scope="col">{t(lang, 'name')}</th>
                {columns.map((c) => <th scope="col" key={c.key} className={c.numeric ? 'tnum' : undefined}>{c.header}</th>)}
              </tr></thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={`${row.ticker || 'row'}-${i}`} data-testid={`${testId}-row`}>
                    <td><b>{row.ticker || '—'}</b><div className="muted mono" style={{ fontSize: 'var(--fs-xs)' }}>{row.sector || '—'}</div></td>
                    <td>{row.name || '—'}</td>
                    {columns.map((c) => <td key={c.key} className={c.numeric ? 'tnum' : undefined}>{c.cell(row)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * A quiet, data-first scanner: bounded universe selection, background batches
 * for large requests, sortable results, honest coverage and CSV export.
 */
export function MarketScannerScreen({ cache }: Props) {
  const lang = useLang().lang;
  const [universe, setUniverse] = useState('NIFTY_50');
  const [limit, setLimit] = useState(20);
  const [templateIndex, setTemplateIndex] = useState(0);
  const [mode, setMode] = useState<Mode>('strategy');
  const [asOf, setAsOf] = useState('');
  const [sessions, setSessions] = useState<TradingSession[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ResearchJobProgress | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState('');
  const [snapshot, setSnapshot] = useState<MarketSnapshotResult | null>(null);
  const [snapshotRunning, setSnapshotRunning] = useState(false);
  const [snapshotError, setSnapshotError] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'score', dir: 'desc' });
  const controller = useRef<AbortController | null>(null);
  const hasRunRef = useRef(false);
  const template = STRATEGY_TEMPLATES[templateIndex] ?? STRATEGY_TEMPLATES[0];
  // The engine reports rule ids ("close gt ema200"); ruleIndex points back at the
  // template node, so the table can say "Close above 200-day EMA" instead.
  const ruleLabel = useCallback((r: Match['matchedRules'][number]) => {
    const node = typeof r.ruleIndex === 'number' ? template.strategy.rules.entry[r.ruleIndex] : undefined;
    return node ? plainRule(node, template.strategy.indicators) : plainRuleId(r.rule);
  }, [template]);

  const run = useCallback(async (override?: string) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    hasRunRef.current = true;
    const effectiveAsOf = override ?? asOf;
    setRunning(true);
    setError('');
    setResult(null);
    setProgress(null);
    try {
      const total = Math.min(2000, Math.max(1, limit));
      const parts: ScanResult[] = [];
      for (let offset = 0; offset < total; offset += 200) {
        if (abort.signal.aborted) return;
        const batchSize = Math.min(200, total - offset);
        const batchNo = Math.floor(offset / 200) + 1;
        const batches = Math.ceil(total / 200);
        parts.push(await requestScan(
          { universe, strategy: template.strategy, maxSymbols: batchSize, symbolOffset: offset, limit: 100, asOf: effectiveAsOf || undefined },
          abort.signal,
          undefined,
          (p) => { if (!abort.signal.aborted) setProgress({ ...p, stage: (batches > 1 ? `batch ${batchNo}/${batches} · ` : '') + (p.stage || 'running') }); },
        ));
      }
      if (!abort.signal.aborted) setResult(mergeScans(parts, total));
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'The scan did not complete.');
    } finally {
      if (!abort.signal.aborted) setRunning(false);
    }
  }, [universe, limit, template, asOf]);

  const loadMovers = useCallback(async (override?: string) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const effectiveAsOf = override ?? asOf;
    setSnapshotRunning(true);
    setSnapshotError('');
    setSnapshot(null);
    try {
      const data = await requestMarketSnapshot({ universe, ...(effectiveAsOf ? { asOf: effectiveAsOf } : {}) }, abort.signal);
      if (abort.signal.aborted) return;
      setSnapshot(data);
      // The calendar comes from the snapshot itself; keep it for later pickers.
      const loaded = data.movers?.availableTradingSessions;
      if (loaded?.length) setSessions(loaded);
    } catch (e) {
      if (!abort.signal.aborted) setSnapshotError(e instanceof Error ? e.message : 'The market snapshot did not complete.');
    } finally {
      if (!abort.signal.aborted) setSnapshotRunning(false);
    }
  }, [universe, asOf]);

  // Keep the latest callbacks without making the request effect depend on their
  // identity: a mode, universe or date change re-runs the active view exactly once.
  const runRef = useRef(run); runRef.current = run;
  const loadMoversRef = useRef(loadMovers); loadMoversRef.current = loadMovers;
  useEffect(() => {
    if (mode === 'movers') void loadMoversRef.current(asOf);
    else if (asOf && hasRunRef.current) void runRef.current(asOf);
    return () => controller.current?.abort();
  }, [mode, universe, asOf]);

  const cancel = () => {
    controller.current?.abort();
    controller.current = null;
    setRunning(false);
    setError('Scan cancelled by you.');
  };

  const rows = useMemo(() => result ? sortMatches(result.matches, sort.key, sort.dir) : [], [result, sort]);
  const toggleSort = (key: SortKey) => setSort(current => ({ key, dir: current.key === key && current.dir === 'desc' ? 'asc' : 'desc' }));
  const sortIcon = (key: SortKey) => sort.key === key ? (sort.dir === 'desc' ? <ArrowDown size={11} /> : <ArrowUp size={11} />) : null;
  const progressText = progress
    ? `${progress.stage || 'running'}${progress.progress ? ` · ${progress.progress.processed} / ${progress.progress.total}` : ''}${progress.queuedBehind ? ` · ${progress.queuedBehind} ahead` : ''}`
    : '';

  const coverage = snapshot?.coverage ?? null;
  const movers: Movers | null = coverage && coverage.succeeded > 0 ? snapshot?.movers ?? null : null;
  const asOfLabel = asOf ? day(asOf) : (cache?.lastDate ? day(cache.lastDate) : 'latest');
  const snapshotDate = movers?.asOfDate || asOf || undefined;
  const priceColumns: TableColumn[] = [
    { key: 'price', header: t(lang, 'lastPrice'), cell: (r) => moneyOrDash(r.ltp), numeric: true },
    { key: 'change', header: t(lang, 'dayChange'), cell: (r) => changeCell(r.changePercent), numeric: true },
    { key: 'ratio', header: t(lang, 'volumeRatio'), cell: (r) => ratioOrDash(r.volumeRatio), numeric: true },
  ];
  const volumeColumns: TableColumn[] = [
    { key: 'ratio', header: t(lang, 'volumeRatio'), cell: (r) => ratioOrDash(r.volumeRatio), numeric: true },
    { key: 'volume', header: t(lang, 'volume'), cell: (r) => volumeOrDash(r.volume), numeric: true },
    { key: 'change', header: t(lang, 'dayChange'), cell: (r) => changeCell(r.changePercent), numeric: true },
  ];
  const highColumns: TableColumn[] = [
    { key: 'distance', header: t(lang, 'distance'), cell: (r) => r.distFrom52WHigh === undefined || r.distFrom52WHigh === null ? '—' : `${numOrDash(r.distFrom52WHigh)}%`, numeric: true },
    { key: 'price', header: t(lang, 'lastPrice'), cell: (r) => moneyOrDash(r.ltp), numeric: true },
  ];
  const lowColumns: TableColumn[] = [
    { key: 'distance', header: t(lang, 'distance'), cell: (r) => r.distFrom52WLow === undefined || r.distFrom52WLow === null ? '—' : `${numOrDash(r.distFrom52WLow)}%`, numeric: true },
    { key: 'price', header: t(lang, 'lastPrice'), cell: (r) => moneyOrDash(r.ltp), numeric: true },
  ];
  const breadth = movers?.marketBreadth;
  const breadthTotal = breadth ? breadth.advances + breadth.declines + breadth.unchanged : 0;
  const advancePct = breadthTotal > 0 ? (breadth!.advances / breadthTotal) * 100 : 0;
  const declinePct = breadthTotal > 0 ? (breadth!.declines / breadthTotal) * 100 : 0;
  const sectors = useMemo(
    () => [...(movers?.sectorHeatmap ?? [])].sort((a, b) => b.avgChangePercent - a.avgChangePercent),
    [movers],
  );

  return (
    <div className="screen active scroll-screen" data-testid="scanner-screen">
      <div className="wrap">
        <div className="scanner-head">
          <div>
            <h1 className="h-sec">{t(lang, 'scannerTitle')}</h1>
            <p className="h-sub">{t(lang, 'scannerLede')}</p>
          </div>
          <span className="chip ready" data-testid="scanner-cache-chip"><span className="cdot" />{t(lang, 'cacheStatus')}: {cache?.symbols ?? '—'} symbols · EOD {cache?.lastDate || '—'}</span>
        </div>

        <section className="panel scanner-controls" data-testid="scanner-controls">
          <div className="panel-body" style={{ display: 'grid', gap: 12 }}>
            <div className="seg" role="radiogroup" aria-label={t(lang, 'scannerMode')} data-testid="scanner-mode">
              <button type="button" role="radio" aria-checked={mode === 'strategy'} data-testid="scanner-mode-strategy" onClick={() => setMode('strategy')}>{t(lang, 'strategyScan')}</button>
              <button type="button" role="radio" aria-checked={mode === 'movers'} data-testid="scanner-mode-movers" onClick={() => setMode('movers')}>{t(lang, 'marketMovers')}</button>
            </div>
            <div className="scanner-grid">
              <label className="field">
                <span>{t(lang, 'universe')}</span>
                <select className="sel" data-testid="scanner-universe" value={universe} onChange={(e) => setUniverse(e.target.value)} disabled={running || snapshotRunning}>
                  {UNIVERSE_OPTIONS.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
                </select>
              </label>
              <label className="field">
                <span>{t(lang, 'tradingDate')}</span>
                <select className="sel" data-testid="scanner-date" value={asOf} onChange={(e) => setAsOf(e.target.value)} disabled={running || snapshotRunning}>
                  <option value="">{t(lang, 'latestSession')}</option>
                  {sessions.map((s) => <option key={s.date} value={s.date}>{s.label || day(s.date)}</option>)}
                </select>
              </label>
              <label className="field">
                <span>{t(lang, 'maxSymbols')}</span>
                <input className="sel" type="number" min={1} max={2000} value={limit} data-testid="scanner-limit" onChange={(e) => setLimit(Number(e.target.value))} disabled={running || snapshotRunning} />
              </label>
              <label className="field">
                <span>{t(lang, 'strategy')}</span>
                <select className="sel" data-testid="scanner-strategy" value={templateIndex} onChange={(e) => setTemplateIndex(Number(e.target.value))} disabled={running || snapshotRunning}>
                  {STRATEGY_TEMPLATES.map((s, i) => <option key={s.id} value={i}>{s.name}</option>)}
                </select>
              </label>
            </div>
            <div className="scanner-rule" data-testid="scanner-session-line">
              <CalendarDays size={12} style={{ verticalAlign: 'middle' }} /> <b>{t(lang, 'selectedSession')}: {asOf ? day(asOf) : `${t(lang, 'latestSession')} (EOD ${cache?.lastDate || '—'})`}</b>
              <span className="muted"> · {t(lang, 'eodDelayed')}</span>
            </div>
            {mode === 'strategy' && (
              <div className="scanner-rule" data-testid="scanner-rule">
                <b>{template.name}</b>
                <span className="muted"> · {template.strategy.rules.entry.map((r) => plainRule(r, template.strategy.indicators)).join(' AND ')}</span>
              </div>
            )}
            <div className="scanner-actions">
              {mode === 'strategy' ? (
                running ? (
                  <button type="button" className="btn" data-testid="scanner-cancel" onClick={cancel}><Ban size={14} /> {t(lang, 'cancelScan')}</button>
                ) : (
                  <button type="button" className="btn primary" data-testid="scanner-run" onClick={() => void run()}><Search size={14} /> {t(lang, 'runScan')}</button>
                )
              ) : (
                <button type="button" className="btn primary" data-testid="movers-refresh" onClick={() => void loadMovers()} disabled={snapshotRunning}><RefreshCw size={14} /> {t(lang, 'refreshSnapshot')}</button>
              )}
              <span className="muted" style={{ fontSize: 'var(--fs-xs)' }}>
                {mode === 'strategy'
                  ? `${Math.min(2000, Math.max(1, limit))} symbols · ${universe}${limit > 200 ? ' · runs in background batches of 200' : ''}`
                  : `${universe} · ${t(lang, 'eodDelayed')}`}
              </span>
            </div>
            {mode === 'strategy' && running && (
              <div className="scanner-progress" role="status" data-testid="scanner-progress">
                <LoaderCircle size={14} className="spinner" />
                <span>{t(lang, 'scanProgress')}: {progressText || 'queued…'}</span>
              </div>
            )}
            {mode === 'strategy' && error && (
              <div className="scanner-error" role="alert" data-testid="scanner-error">{error} <button type="button" className="btn" onClick={() => void run()}><RefreshCw size={12} /> {t(lang, 'retry')}</button></div>
            )}
          </div>
        </section>

        {mode === 'movers' && (
          <section data-testid="movers-view" style={{ display: 'grid', gap: 14 }}>
            {snapshotRunning && (
              <div className="empty panel" role="status" data-testid="movers-loading" style={{ padding: 36 }}>
                <div><LoaderCircle size={20} className="spinner" style={{ margin: '0 auto 12px' }} /><p>{t(lang, 'moversLoading')}</p><p className="muted" style={{ fontSize: 'var(--fs-xs)' }}>{t(lang, 'eodDelayed')}</p></div>
              </div>
            )}
            {!snapshotRunning && snapshotError && (
              <div className="scanner-error" role="alert" data-testid="movers-error">{snapshotError} <button type="button" className="btn" onClick={() => void loadMovers()}><RefreshCw size={12} /> {t(lang, 'retry')}</button></div>
            )}
            {!snapshotRunning && !snapshotError && snapshot && (
              <>
                <div className="panel" data-testid="movers-summary">
                  <div className="panel-head">
                    <div style={{ fontWeight: 600 }}>{t(lang, 'marketMovers')}</div>
                    <div className="chiprow" style={{ margin: 0, marginLeft: 'auto' }}>
                      <span className="chip" data-testid="movers-coverage"><span className="cdot" />{t(lang, 'coverage')}: {coverage?.succeeded ?? 0}/{coverage?.requested ?? 0}</span>
                      <span className="chip" data-testid="movers-asof"><span className="cdot" />{t(lang, 'asOf')}: {movers?.formattedDate || (snapshotDate ? day(snapshotDate) : '—')}</span>
                    </div>
                  </div>
                  <div className="panel-body">
                    <p className="disclaimer" style={{ marginTop: 0 }} data-testid="movers-note">
                      {t(lang, 'eodDelayed')}. {movers?.totalFilteredCount !== undefined ? `${movers.totalFilteredCount} ${t(lang, 'symbols')}` : '—'} · {universe}.
                    </p>
                  </div>
                </div>
                {!movers ? (
                  <div className="empty panel" style={{ padding: 36 }} data-testid="movers-empty">
                    <div><Activity size={22} color="var(--accent)" style={{ margin: '0 auto 12px' }} />
                      <p>{t(lang, 'moversEmpty')}</p>
                      <p className="muted" style={{ fontSize: 'var(--fs-xs)' }}>{t(lang, 'moversEmptyDetail')}</p>
                      <button type="button" className="btn" style={{ marginTop: 12 }} onClick={() => void loadMovers()}><RefreshCw size={12} /> {t(lang, 'retry')}</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
                      <TrendTable testId="movers-gainers" title={t(lang, 'moversGainers')} rows={movers.topGainers ?? []} columns={priceColumns} lang={lang} />
                      <TrendTable testId="movers-losers" title={t(lang, 'moversLosers')} rows={movers.topLosers ?? []} columns={priceColumns} lang={lang} />
                    </div>
                    <TrendTable testId="movers-volume" title={t(lang, 'moversVolume')} rows={movers.volumeShockers ?? []} columns={volumeColumns} lang={lang} />
                    <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
                      <TrendTable testId="movers-high" title={t(lang, 'moversNearHigh')} rows={movers.nearFiftyTwoWeekHigh ?? []} columns={highColumns} lang={lang} />
                      <TrendTable testId="movers-low" title={t(lang, 'moversNearLow')} rows={movers.nearFiftyTwoWeekLow ?? []} columns={lowColumns} lang={lang} />
                    </div>
                    <section className="panel" data-testid="movers-breadth">
                      <div className="panel-head"><div style={{ fontWeight: 600 }}>{t(lang, 'moversBreadth')}</div></div>
                      <div className="panel-body">
                        {breadth ? (
                          <>
                            <div role="img" aria-label={`${breadth.advances} ${t(lang, 'advances')}, ${breadth.declines} ${t(lang, 'declines')}, ${breadth.unchanged} ${t(lang, 'unchanged')}`}
                              style={{ display: 'flex', height: 8, borderRadius: 999, overflow: 'hidden', background: 'var(--surface-2)' }}>
                              <div style={{ width: `${advancePct}%`, background: 'var(--up)' }} />
                              <div style={{ width: `${declinePct}%`, background: 'var(--down)' }} />
                            </div>
                            <div className="chiprow">
                              <span className="chip"><span className="cdot" />{t(lang, 'advances')}: {breadth.advances}</span>
                              <span className="chip"><span className="cdot" />{t(lang, 'declines')}: {breadth.declines}</span>
                              <span className="chip"><span className="cdot" />{t(lang, 'unchanged')}: {breadth.unchanged}</span>
                              <span className="chip"><span className="cdot" />A/D: {numOrDash(breadth.advanceDeclineRatio)}</span>
                              <span className="chip"><span className="cdot" />{t(lang, 'bullishPercent')}: {numOrDash(breadth.bullishPercent, 1)}%</span>
                            </div>
                          </>
                        ) : (
                          <p className="muted" style={{ fontSize: 'var(--fs-xs)' }}>{t(lang, 'breadthUnavailable')}</p>
                        )}
                      </div>
                    </section>
                    <section className="panel" data-testid="movers-sectors">
                      <div className="panel-head"><div style={{ fontWeight: 600 }}>{t(lang, 'moversSectors')}</div></div>
                      <div className="panel-body">
                        {sectors.length === 0 ? (
                          <div className="empty" style={{ padding: 22 }}>{t(lang, 'sectorsUnavailable')}</div>
                        ) : (
                          <div className="scan-table-wrap" role="region" aria-label={t(lang, 'moversSectors')} tabIndex={0}>
                            <table className="scan-table">
                              <caption className="sr-only">{t(lang, 'moversSectors')}</caption>
                              <thead><tr>
                                <th scope="col">{t(lang, 'sector')}</th>
                                <th scope="col">{t(lang, 'avgChange')}</th>
                                <th scope="col" className="tnum">{t(lang, 'constituents')}</th>
                                <th scope="col" className="tnum">{t(lang, 'advances')}</th>
                                <th scope="col" className="tnum">{t(lang, 'declines')}</th>
                              </tr></thead>
                              <tbody>
                                {sectors.map((s) => (
                                  <tr key={s.sector} data-testid="movers-sector-row">
                                    <td><b>{s.sector}</b></td>
                                    <td className="tnum">{changeCell(s.avgChangePercent)}</td>
                                    <td className="tnum">{s.count}</td>
                                    <td className="tnum">{s.advances}</td>
                                    <td className="tnum">{s.declines}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </section>
                  </>
                )}
              </>
            )}
          </section>
        )}

        {mode === 'strategy' && result && (
          <section className="panel scanner-results" data-testid="scanner-results">
            <div className="panel-head">
              <div style={{ fontWeight: 600 }}>{t(lang, 'scanResults')}</div>
              <div className="chiprow" style={{ margin: 0, marginLeft: 'auto' }}>
                <span className="chip ready" data-testid="scan-matched"><span className="cdot" />{result.matched} matched</span>
                <span className="chip" data-testid="scan-coverage"><span className="cdot" />{t(lang, 'coverage')}: {result.succeeded}/{result.requested}</span>
                <span className={`chip ${result.mode === 'real' ? 'ready' : 'caveat'}`} data-testid="scan-mode"><span className="cdot" />{result.mode === 'real' ? t(lang, 'sourceObserved') : t(lang, 'sourceDemo')}</span>
                {result.matches.length > 0 && <button type="button" className="btn ghost" data-testid="scan-export" onClick={() => exportCsv(rows, ruleLabel)}><Download size={13} /> CSV</button>}
              </div>
            </div>
            <div className="panel-body">
              <p className="disclaimer" style={{ marginTop: 0 }} data-testid="scan-summary">
                Evaluated {result.attempted} of {result.requested} requested symbols · {result.succeeded} succeeded · {result.unavailable} unavailable · {result.failed} failed · showing all {result.matches.length} matches · EOD {result.asOf ? day(result.asOf) : (result.observationDates?.latest ? day(result.observationDates.latest) : 'not reported')}.
                {Object.keys(result.sourceCoverage || {}).length > 0 && ` Sources: ${Object.entries(result.sourceCoverage).filter(([, n]) => n > 0).map(([k, v]) => `${k} (${v})`).join(', ')}.`}
                {result.warnings?.length ? ` ${result.warnings.slice(0, 2).join(' ')}` : ''}
              </p>
              {result.errors?.length > 0 && (
                <p className="disclaimer" style={{ color: 'var(--warn)' }} data-testid="scan-failures">
                  Failures: {result.errors.slice(0, 4).map((e) => `${e.ticker || `symbol ${e.symbolId}`} (${e.code})`).join(', ')}{result.errors.length > 4 ? ` +${result.errors.length - 4} more` : ''}.
                </p>
              )}
              {result.matches.length === 0 ? (
                <div className="empty" style={{ padding: 30 }} data-testid="scan-no-matches">{t(lang, 'noMatches')}</div>
              ) : (
                <div className="scan-table-wrap" role="region" aria-label="Scan results" tabIndex={0}>
                  <table className="scan-table" data-testid="scan-table">
                    <caption className="sr-only">Market scan results — click a header to sort</caption>
                    <thead><tr>
                      <th scope="col"><button type="button" className="sort-btn" onClick={() => toggleSort('ticker')}>{t(lang, 'ticker')}{sortIcon('ticker')}</button></th>
                      <th scope="col"><button type="button" className="sort-btn" onClick={() => toggleSort('score')}>Score{sortIcon('score')}</button></th>
                      <th scope="col"><button type="button" className="sort-btn" onClick={() => toggleSort('lastClose')}>{t(lang, 'lastClose')}{sortIcon('lastClose')}</button></th>
                      <th scope="col"><button type="button" className="sort-btn" onClick={() => toggleSort('changePercent')}>{t(lang, 'dayChange')}{sortIcon('changePercent')}</button></th>
                      <th scope="col"><button type="button" className="sort-btn" onClick={() => toggleSort('date')}>Date{sortIcon('date')}</button></th>
                      <th scope="col">{t(lang, 'rule')}</th>
                    </tr></thead>
                    <tbody>
                      {rows.map((m) => (
                        <tr key={`${m.symbolId}-${m.lastDate}`} data-testid="scan-row">
                          <td><b>{m.ticker}</b><div className="muted mono" style={{ fontSize: 'var(--fs-xs)' }}>{m.name || m.sector || '—'}</div></td>
                          <td className="tnum">{m.score ?? '—'}</td>
                          <td className="tnum">{money(m.lastClose)}</td>
                          <td className={`tnum ${m.changePercent >= 0 ? 'up' : 'down'}`}>{pct(m.changePercent)}</td>
                          <td className="tnum" style={{ fontSize: 'var(--fs-xs)' }}>{day(m.lastDate)}</td>
                          <td className="scan-rule-cell">{(m.matchedRules ?? []).map(ruleLabel).slice(0, 2).join(' · ') || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        {mode === 'strategy' && !result && !running && !error && (
          <div className="empty panel" style={{ padding: 40 }} data-testid="scanner-empty">
            <div><Activity size={24} color="var(--accent)" style={{ margin: '0 auto 12px' }} /><p>Choose a universe and strategy, then run a scan.</p><p className="muted" style={{ fontSize: 'var(--fs-xs)' }}><Database size={12} style={{ display: 'inline', verticalAlign: 'middle' }} /> Cache {cache?.symbols ?? '—'} symbols · EOD {cache?.lastDate || '—'}</p></div>
          </div>
        )}
      </div>
    </div>
  );
}
