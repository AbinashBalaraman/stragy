import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { StrategyAST, StockTrendData, MarketMoversData } from '../../shared/strategy/types';
import { ScannerStatus, type Snapshot } from './ScannerStatus';
import { requestMarketSnapshot, requestScan } from '../../client/api';
import { applyVisitorScannerView, DEFAULT_VISITOR_SCANNER_SCOPE, hasVisitorModelIntent, scannerVisitorModel, type VisitorModelSelection, type VisitorScannerFocus, type VisitorScannerScope,
  type VisitorScannerRow, type VisitorScannerSelection, type VisitorScannerUniverse } from '../../client/visitorScanner';
import { actualDataCutoff, scannerContextKey, ScannerRequestOwner } from './scannerRequestContext';
import { OptionChainScanner } from './OptionChainScanner';
import { VolumeProfileScanner } from './VolumeProfileScanner';
import { GttBracketCalculator } from './GttBracketCalculator';
import { BasisSpreadScanner } from './BasisSpreadScanner';
import { TradingCalendarModal, TradingSessionDate } from './TradingCalendarModal';
import {
  Search,
  CheckCircle2,
  TrendingUp,
  TrendingDown,
  ArrowRight,
  Zap,
  Activity,
  Flame,
  BarChart2,
  RefreshCw,
  Gauge,
  Layers,
  ShieldAlert,
  Clock,
  Sparkles,
  Info,
  ChevronLeft,
  ChevronRight,
  TrendingUpDown,
  Compass,
  FileCode2,
  Server,
  Calculator,
  Calendar
} from 'lucide-react';

interface MarketScannerViewProps {
  strategy: StrategyAST;
  onSelectStockAndBacktest: (symbolId: number, asOf: string) => void;
  visitorSelection?: VisitorScannerSelection;
  /** Explicit trusted workspace mode; an unavailable or real mode cannot start a chat-selected model. */
  visitorDemoMode?: boolean;
  visitorInitialScope?: VisitorScannerScope;
  onScannerScopeChange?: (scope: VisitorScannerScope) => void;
  onVisitorReviewRow?: (row: VisitorScannerRow) => void;
}

export type MarketUniverseType = VisitorScannerUniverse;

interface UniverseConfig {
  id: MarketUniverseType;
  label: string;
  shortLabel: string;
  category: 'Exchange' | 'Benchmark & Sector Indices' | 'All';
  description: string;
  badge: string;
  icon: string;
}

export const UNIVERSE_LIST: UniverseConfig[] = [
  { id: 'ALL', label: 'All configured markets (NSE + BSE)', shortLabel: 'All (NSE+BSE)', category: 'All', description: 'Configured NSE/BSE universe; current membership and partial data coverage', badge: 'NSE + BSE', icon: '🌐' },
  { id: 'NSE', label: 'Configured NSE Stocks', shortLabel: 'NSE universe', category: 'Exchange', description: 'Configured National Stock Exchange equities; partial coverage', badge: 'NSE', icon: '📈' },
  { id: 'BSE', label: 'All BSE Stocks (SENSEX & Large-Caps)', shortLabel: 'All BSE', category: 'Exchange', description: 'Bombay Stock Exchange (BSE) listed equities', badge: 'BSE', icon: '🏛️' },
  { id: 'NIFTY_50', label: 'Configured NIFTY 50-labelled pool', shortLabel: 'NIFTY 50', category: 'Benchmark & Sector Indices', description: 'Bounded configured pool; current NIFTY 50 membership and count are unverified', badge: 'NIFTY 50', icon: '💎' },
  { id: 'BANK_NIFTY', label: 'Bank NIFTY', shortLabel: 'Bank Nifty', category: 'Benchmark & Sector Indices', description: 'Leading private and PSU banking giants', badge: 'BANK', icon: '🏦' },
  { id: 'NIFTY_IT', label: 'NIFTY IT', shortLabel: 'NIFTY IT', category: 'Benchmark & Sector Indices', description: 'Top technology & software exporters', badge: 'IT', icon: '💻' },
  { id: 'NIFTY_AUTO', label: 'NIFTY Auto', shortLabel: 'NIFTY Auto', category: 'Benchmark & Sector Indices', description: 'Leading automotive, 2-wheeler, EV & commercial vehicle OEMs', badge: 'AUTO', icon: '🚗' },
  { id: 'NIFTY_PHARMA', label: 'NIFTY Pharma', shortLabel: 'NIFTY Pharma', category: 'Benchmark & Sector Indices', description: 'Top pharmaceutical & healthcare leaders', badge: 'PHARMA', icon: '💊' },
  { id: 'NIFTY_METAL', label: 'NIFTY Metal', shortLabel: 'NIFTY Metal', category: 'Benchmark & Sector Indices', description: 'Steel, aluminium, mining & base metal companies', badge: 'METAL', icon: '⛏️' },
  { id: 'NIFTY_FMCG', label: 'NIFTY FMCG', shortLabel: 'NIFTY FMCG', category: 'Benchmark & Sector Indices', description: 'Fast-moving consumer goods & household staples', badge: 'FMCG', icon: '🛒' },
  { id: 'BSE_SENSEX', label: 'BSE SENSEX 30', shortLabel: 'BSE Sensex', category: 'Benchmark & Sector Indices', description: 'BSE flagship 30 well-established companies', badge: 'SENSEX', icon: '🏢' },
  { id: 'POPULAR_INDICES', label: 'Popular Indices', shortLabel: 'Major Indices', category: 'Benchmark & Sector Indices', description: 'All major benchmark & sectoral market indices (^NSEI, ^NSEBANK, ^BSESN, etc.)', badge: 'INDICES', icon: '📊' }
];

export const MarketScannerView: React.FC<MarketScannerViewProps> = ({
  strategy,
  onSelectStockAndBacktest, visitorSelection, visitorInitialScope, onScannerScopeChange, onVisitorReviewRow, visitorDemoMode = false,
}) => {
  const initialScope = visitorInitialScope ?? DEFAULT_VISITOR_SCANNER_SCOPE;
  const modelIntent = hasVisitorModelIntent(visitorSelection);
  const [scope, setScope] = useState(() => modelIntent
    ? initialScope : applyVisitorScannerView(initialScope,visitorSelection ?? {kind:'view'}));
  const [visitorModel, setVisitorModel] = useState<VisitorModelSelection | undefined>(undefined);
  const [modelRefreshId,setModelRefreshId] = useState(0);
  const {tab:activeTab, universe:selectedUniverse, date:selectedDate, trendFilter, search:trendSearchQuery, page:trendPage} = scope;
  const changeScope = (change: Omit<Extract<VisitorScannerSelection, {kind:'view'}>,'kind'>) => {
    setDeferInitialLoad(false);
    setScope(previous => applyVisitorScannerView(previous, {kind:'view',...change}));
  };
  const setActiveTab = (tab: VisitorScannerScope['tab']) => {
    setVisitorModel(undefined);
    changeScope({tab});
  };
  const setTrendFilter = (trendFilter: VisitorScannerScope['trendFilter']) => changeScope({trendFilter});
  const setTrendSearchQuery = (search: string) => changeScope({search});
  const setTrendPage = (page: number | ((page:number)=>number)) => setScope(previous =>
    applyVisitorScannerView(previous, {kind:'view',page:typeof page === 'number' ? page : page(previous.page)}));
  const [isCalendarModalOpen, setIsCalendarModalOpen] = useState<boolean>(false);
  const [availableTradingDates, setAvailableTradingDates] = useState<TradingSessionDate[]>([]);
  const [deferInitialLoad, setDeferInitialLoad] = useState(visitorSelection?.kind === 'row' || modelIntent);
  const [visitorCalendar, setVisitorCalendar] = useState(false);
  const [visitorFocus, setVisitorFocus] = useState<{section:VisitorScannerFocus}|null>(null);
  const [visitorNotice, setVisitorNotice] = useState('');
  const [stagedRow, setStagedRow] = useState<{row:VisitorScannerRow;viewKey:string}|null>(null);
  const handledSelection = useRef<VisitorScannerSelection | undefined>(undefined);
  const seededSelection = useRef(visitorSelection);
  const scopeListener = useRef(onScannerScopeChange);
  useLayoutEffect(() => { scopeListener.current = onScannerScopeChange; });
  useEffect(() => { scopeListener.current?.(scope); }, [scope]);
  const TREND_ITEMS_PER_PAGE = 40;
  const [isScanning, setIsScanning] = useState(false);
  const [isLoadingTrends, setIsLoadingTrends] = useState(false);
  const [scanResult, setScanResult] = useState<Awaited<ReturnType<typeof requestScan>> | null>(null);
  const [trends, setTrends] = useState<StockTrendData[]>([]);
  const [movers, setMovers] = useState<MarketMoversData | null>(null);

  const displayedContext = useRef<string|null>(null);
  const resultsRegion = useRef<HTMLDivElement>(null);
  const marketOwner = useRef(new ScannerRequestOwner());
  const scanOwner = useRef(new ScannerRequestOwner());
  const isStrategyView = activeTab === 'strategy_matches';
  const isolatedModel = !!visitorModel && activeTab === visitorModel.tab && !selectedDate;
  const modelSymbol = isolatedModel && visitorDemoMode ? visitorModel.symbol : undefined;
  // Displaying an observed cutoff must not change the requested context.
  const contextKey = isStrategyView
    ? scannerContextKey(strategy, selectedUniverse, selectedDate)
    : JSON.stringify(['market', selectedUniverse, selectedDate]);
  // Same-ticker refresh must replace the model request owner (including any
  // in-flight fetch), but showing it again or re-rendering must not refetch.
  const modelKey = isolatedModel ? contextKey + '|model-only|' + modelRefreshId : contextKey;
  const currentContext = useRef(contextKey);
  currentContext.current = contextKey;
  const [dataCutoff, setDataCutoff] = useState('');
  const [latestDataCutoff, setLatestDataCutoff] = useState('');
  const [scannerError, setScannerError] = useState('');
  const [marketError, setMarketError] = useState('');
  const [scanError, setScanError] = useState('');
  const [dataEvidence, setDataEvidence] = useState<Snapshot | null>(null);
  const marketEvaluated = dataEvidence && 'coverage' in dataEvidence ? dataEvidence.coverage.succeeded : 0;
  const coverage = dataEvidence && 'coverage' in dataEvidence ? dataEvidence.coverage : null;
  const partial = coverage && coverage.succeeded < coverage.requested;
  const breadth = movers?.marketBreadth;
  const ranked = breadth ? breadth.advances + breadth.declines + breadth.unchanged : 0;
  const emptySide = (side: 'gainers' | 'losers') => {
    if (!marketEvaluated) return (side === 'gainers' ? 'Gainers' : 'Losers') + ' unavailable: no evaluated price coverage.';
    if (!ranked) return 'No eligible instruments to rank for this session.';
    return 'No ' + side + ' among the ranked instruments for this session.' +
      (partial ? ' The remaining instruments could not be evaluated.' : '');
  };
  const latestModelsAvailable = dataEvidence?.mode === 'demo' && marketEvaluated > 0 && !!latestDataCutoff && (!selectedDate || selectedDate === latestDataCutoff);
  const launchBacktest = (symbolId: number, observedDate?: string) => {
    if (contextKey !== currentContext.current) return;
    const cutoff = observedDate || dataCutoff;
    if (!cutoff) { setScannerError('Data cutoff unavailable. Reload the scanner.'); return; }
    onSelectStockAndBacktest(symbolId, selectedDate && selectedDate < cutoff ? selectedDate : cutoff);
  };

  const coveredTradingDates = availableTradingDates.filter(session => !latestDataCutoff || session.date <= latestDataCutoff).map(session => ({...session, label: session.date, fullLabel: session.date + ' (calendar session; price coverage may be partial)', isLatest: session.date === latestDataCutoff}));

  const historicalSession = movers && (movers.isHistorical || (selectedDate && selectedDate < latestDataCutoff));
  const dates = dataEvidence?.observationDates;
  const mixedSessions = dates && dates.earliest !== dates.latest;
  const volumeCoverage = movers?.volumeCoverage;
  const volumeRows = movers?.volumeShockers ?? [];

  // Active universe metadata
  const baseUniverseConfig = UNIVERSE_LIST.find(u => u.id === selectedUniverse) || UNIVERSE_LIST[0];
  const officialMembership = dataEvidence?.mode === 'real' && dataEvidence.membership?.source === 'https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv';
  const currentUniverseConfig = selectedUniverse === 'NIFTY_50' && officialMembership ? {...baseUniverseConfig,label:'NIFTY 50 (official constituent feed)',description:'Official NSE constituent feed retrieved '+dataEvidence?.membership?.observedAt+'. Historical research uses current constituents and has survivorship bias.'} : baseUniverseConfig;

  // The snapshot carries sessions for this universe. A separate calendar
  // request would spend provider quota on an unrelated instrument.
  const recordCutoff = (data: unknown) => {
    const cutoff = actualDataCutoff(data);
    if (cutoff) {
      setDataCutoff(cutoff);
      if (!selectedDate) setLatestDataCutoff(cutoff);
    }
  };

  const fetchMarketData = async () => {
    displayedContext.current = null;
    setStagedRow(null);
    const ticket = marketOwner.current.begin(contextKey);
    setIsLoadingTrends(true);
    setMarketError(''); setScannerError('');
    setTrends([]); setMovers(null); setDataCutoff('');
    setDataEvidence(null);
    try {
      const data = await requestMarketSnapshot({ universe: selectedUniverse, asOf: selectedDate || undefined }, ticket.signal);
      if (!marketOwner.current.owns(ticket, currentContext.current)) return;
      if (data.coverage.succeeded > 0) recordCutoff(data);
      displayedContext.current = contextKey;
      setTrends(data.trends);setDataEvidence(data);
      setMovers(data.coverage.succeeded > 0 ? data.movers || null : null);
      if (!selectedDate) setAvailableTradingDates(data.movers?.availableTradingSessions ?? []);
    } catch (e) {
      if (marketOwner.current.owns(ticket, currentContext.current)) setMarketError(e instanceof Error ? e.message : 'Market data unavailable');
    } finally {
      if (marketOwner.current.owns(ticket, currentContext.current)) setIsLoadingTrends(false);
    }
  };

  const runScan = async () => {
    displayedContext.current = null;
    setStagedRow(null);
    const ticket = scanOwner.current.begin(contextKey);
    setIsScanning(true);
    setScanError(''); setScannerError(''); setScanResult(null); setDataCutoff('');
    setDataEvidence(null);
    try {
      const data = await requestScan({ universe: selectedUniverse, strategy, limit: 35, asOf: selectedDate || undefined }, ticket.signal);
      if (!scanOwner.current.owns(ticket, currentContext.current)) return;
      displayedContext.current = contextKey;
      setScanResult(data);setDataEvidence(data);
      if (data.succeeded > 0) recordCutoff(data);
    } catch (e) {
      if (scanOwner.current.owns(ticket, currentContext.current)) setScanError(e instanceof Error ? e.message : 'Scan unavailable');
    } finally {
      if (scanOwner.current.owns(ticket, currentContext.current)) setIsScanning(false);
    }
  };

  useEffect(() => {
    if (deferInitialLoad || isolatedModel) return;
    setTrends([]); setMovers(null); setScanResult(null); setDataCutoff('');
    setScannerError(''); setMarketError(''); setScanError('');
    setIsScanning(false); setIsLoadingTrends(false);
    setDataEvidence(null);
    if (isStrategyView) void runScan();
    else void fetchMarketData();
    return () => { marketOwner.current.cancel(); scanOwner.current.cancel(); };
  }, [contextKey, deferInitialLoad, isolatedModel]);

  const retryActiveView = () => { if (deferInitialLoad) setDeferInitialLoad(false); else if (isStrategyView) void runScan(); else void fetchMarketData(); };
  const activeError = isStrategyView ? scanError : marketError;
  const activePending = isStrategyView ? isScanning : isLoadingTrends;

  const handleUniverseChange = (newUniv: MarketUniverseType) => {
    if (newUniv === selectedUniverse) return;
    marketOwner.current.cancel(); scanOwner.current.cancel();
    setVisitorModel(undefined);
    changeScope({universe:newUniv});
    setLatestDataCutoff('');
    setAvailableTradingDates([]);
    setTrendPage(1);
  };

  const handleDateChange = (newDate: string) => {
    if (newDate === selectedDate) return;
    marketOwner.current.cancel(); scanOwner.current.cancel();
    setVisitorModel(undefined);
    changeScope({date:newDate});
    setTrendPage(1);
  };

  // Filter trends based on active filter chip and search query
  const filteredTrends = trends.filter(t => {
    if (trendSearchQuery.trim()) {
      const q = trendSearchQuery.toLowerCase().trim();
      const match =
        t.ticker.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.sector.toLowerCase().includes(q);
      if (!match) return false;
    }
    if (trendFilter === 'BULLISH') return t.trend === 'STRONG_BULLISH' || t.trend === 'BULLISH';
    if (trendFilter === 'OVERSOLD') return t.trend === 'OVERSOLD_REVERSAL' || t.rsi < 40;
    if (trendFilter === 'BREAKOUT') return t.signal === 'BUY_BREAKOUT';
    if (trendFilter === 'GOLDEN_CROSS') return t.signal === 'GOLDEN_CROSS';
    return true;
  });

  const totalTrendPages = Math.max(1, Math.ceil(filteredTrends.length / TREND_ITEMS_PER_PAGE));
  const currentPageSafe = Math.min(trendPage, totalTrendPages);
  const paginatedTrends = filteredTrends.slice(
    (currentPageSafe - 1) * TREND_ITEMS_PER_PAGE,
    currentPageSafe * TREND_ITEMS_PER_PAGE
  );

  const viewKey = JSON.stringify([contextKey,activeTab,trendFilter,trendSearchQuery,currentPageSafe]);
  const rowsForVisitor = (): VisitorScannerRow[] => {
    if (isolatedModel || displayedContext.current !== contextKey || dataEvidence?.mode !== 'demo' || activePending || activeError) return [];
    const provide = (id:number,ticker:string,date?:string): VisitorScannerRow[] => {
      if (!Number.isSafeInteger(id) || id < 1 || !ticker || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)
          || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date || (selectedDate && date > selectedDate)) return [];
      return [{symbolId:id,ticker,asOf:date}];
    };
    if (activeTab === 'strategy_matches') return scanResult?.matches.flatMap(m =>
      m.provenance.mode === 'demo' && m.provenance.source === 'DETERMINISTIC_DEMO_V1' &&
      m.provenance.symbolId === m.symbolId && m.provenance.actualRange.end === m.lastDate
        ? provide(m.symbolId,m.ticker,m.lastDate) : []) ?? [];
    const deriv = movers?.derivativesBuildup;
    const stocks = activeTab === 'movers' ? [...movers?.topGainers ?? [], ...movers?.topLosers ?? []]
      : activeTab === 'volume_52w' ? [...volumeRows, ...movers?.nearFiftyTwoWeekHigh ?? [], ...movers?.nearFiftyTwoWeekLow ?? []]
      : activeTab === 'derivatives_oi' && deriv ? [deriv.longBuildup,deriv.shortCovering,deriv.shortBuildup,deriv.longUnwinding].flatMap(group => group.slice(0,4))
      : activeTab === 'trends' ? paginatedTrends : [];
    return stocks.flatMap(s => provide(s.id,s.ticker,s.date));
  };
  useLayoutEffect(() => {
    if (visitorSelection === handledSelection.current) return;
    handledSelection.current = visitorSelection;
    if (!visitorSelection) return;
    const seeded = seededSelection.current === visitorSelection;
    seededSelection.current = undefined;
    setStagedRow(null); setVisitorNotice(''); setVisitorCalendar(false); setVisitorFocus(null);
    if (visitorSelection.kind === 'calendar') {
      setDeferInitialLoad(false);
      if (coveredTradingDates.length) setIsCalendarModalOpen(true);
      else if (isolatedModel) setVisitorNotice('This demo model has no trading calendar. Open Market Watch to choose a session.');
      else setVisitorCalendar(true);
      return;
    }
    if (visitorSelection.kind === 'view') {
      if (modelIntent) {
        const model = scannerVisitorModel(visitorSelection);
        if (!visitorDemoMode || !model || selectedDate) {
          setVisitorNotice(!visitorDemoMode ? 'Symbol selection in this panel requires explicit demo mode. No data was requested.'
            : selectedDate ? 'This model is latest-only. Reset the historical cutoff before selecting a model symbol. No data was requested.'
            : 'Choose one exact eligible model symbol. No data was requested.');
          return;
        }
        marketOwner.current.cancel(); scanOwner.current.cancel();
        setIsLoadingTrends(false); setIsScanning(false);
        setIsCalendarModalOpen(false);
        if (model.modelRefresh) setModelRefreshId(id => id + 1);
        setVisitorModel(model);
        changeScope({tab:model.tab});
        return;
      }
      setVisitorModel(undefined);
      if (visitorSelection.universe && visitorSelection.universe !== selectedUniverse) {
        setLatestDataCutoff(''); setAvailableTradingDates([]);
      }
      if (visitorSelection.volumeMeaning === 'surges-only') setVisitorNotice('This panel shows volume surges against each stock’s 20-session average, not a ranking by absolute volume.');
      if (visitorSelection.focus) setVisitorFocus({section:visitorSelection.focus});
      setIsCalendarModalOpen(false);
      if (!seeded) {
        const page = visitorSelection.page;
        const relative = page === 'next' || page === 'previous';
        const boundedPage = relative && displayedContext.current === contextKey
          ? Math.min(totalTrendPages, Math.max(1, currentPageSafe + (page === 'next' ? 1 : -1))) : page;
        changeScope({...visitorSelection,page:boundedPage});
      }
      return;
    }
    const currentRows = rowsForVisitor();
    const options = 'ticker' in visitorSelection
      ? currentRows.filter(row => row.ticker.toUpperCase() === visitorSelection.ticker)
      : activeTab === 'strategy_matches'
        ? currentRows.filter(row => row.symbolId === scanResult?.matches[visitorSelection.match-1]?.symbolId &&
          row.ticker === scanResult?.matches[visitorSelection.match-1]?.ticker &&
          row.asOf === scanResult?.matches[visitorSelection.match-1]?.lastDate) : [];
    const unique = [...new Map(options.map(row => [JSON.stringify(row),row])).values()];
    if (unique.length !== 1) {
      setVisitorNotice(unique.length ? 'Multiple visible rows match. Use the intended row in Market Scanner. Nothing was run.'
        : 'That row is not in the current generated results. Load the intended scanner view and choose a visible row. Nothing was run.');
      return;
    }
    setStagedRow({row:unique[0],viewKey});
  }, [visitorSelection]);
  useEffect(() => {
    if (!visitorCalendar || activePending) return;
    if (coveredTradingDates.length) { setIsCalendarModalOpen(true); setVisitorCalendar(false); }
    else if (activeError || dataEvidence) {
      setVisitorNotice('No trading calendar is loaded for this scope. Switch to Market Watch at the latest available cutoff first.');
      setVisitorCalendar(false);
    }
  }, [visitorCalendar, coveredTradingDates.length, activePending, activeError, dataEvidence]);
  useEffect(() => {
    if (!visitorFocus) return;
    const frame = requestAnimationFrame(() => {
      const section = resultsRegion.current?.querySelector<HTMLElement>('[data-scanner-section="' + visitorFocus.section + '"]');
      section?.scrollIntoView?.({block:'start'});
    });
    return () => cancelAnimationFrame(frame);
  }, [visitorFocus, activeTab]);
  const selectedRow = stagedRow?.viewKey === viewKey ? stagedRow.row : null;
  const reviewRow = () => {
    if (!selectedRow || !rowsForVisitor().some(row => row.symbolId === selectedRow.symbolId &&
      row.ticker === selectedRow.ticker && row.asOf === selectedRow.asOf) || !onVisitorReviewRow) return;
    setStagedRow(null);
    onVisitorReviewRow(selectedRow);
  };

  return (
    <div ref={resultsRegion} className="w-full max-w-6xl mx-auto p-3 sm:p-5 space-y-4 pb-24">
      {visitorNotice && <p role="status" className="text-sm text-amber-300">{visitorNotice}</p>}
      {selectedRow && <section aria-label="Scanner row review" className="rounded-xl border border-amber-500/30 p-3 text-sm space-y-2">
        <p>{selectedRow.ticker} · Generated session {selectedRow.asOf}. Nothing has been run.</p>
        {onVisitorReviewRow ? <button type="button" onClick={reviewRow} className="rounded-md bg-amber-500/20 px-3 py-2">Continue to backtest review</button>
          : <p>Use the visible row to continue in the scanner.</p>}
        <button type="button" onClick={() => setStagedRow(null)} className="ml-2 underline">Dismiss scanner selection</button>
      </section>}
      {scannerError && <div role="alert" className="text-sm text-red-300">{scannerError}</div>}
      <div className="scanner-controls rounded-2xl p-3 sm:p-5 space-y-4">
        {isolatedModel ? <p className="text-xs text-amber-300" role="status">{modelSymbol
          ? 'One fictional demo model. No market universe was loaded for this selection.'
          : 'Demo model unavailable outside explicit demo mode. No market request was started.'}</p>
          : <ScannerStatus data={dataEvidence} error={activeError} pending={activePending}
            strategyView={isStrategyView} cutoff={dataCutoff} officialMembership={officialMembership} onRetry={retryActiveView} />}

        {/* Global Universe & Trading Session Date Filter Bar */}
        <div className="p-3 bg-[#141417] border border-[rgba(236,236,237,0.08)] rounded-xl space-y-3">
          {/* Row 1: Universe Selection */}
          <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
            <label htmlFor="scanner-universe" className="font-medium text-neutral-300">Stock universe</label>
            {/* Quick dropdown for all 12 options */}
            <select
              id="scanner-universe" value={selectedUniverse}
              onChange={(e) => handleUniverseChange(e.target.value as MarketUniverseType)}
              className="bg-[#161619] border border-[rgba(236,236,237,0.12)] text-white text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-amber-500 font-medium"
            >
              <optgroup label="Broad & Exchanges">
                <option value="ALL">🌐 All Markets (NSE + BSE)</option>
                <option value="NSE">📈 All NSE Stocks</option>
                <option value="BSE">🏛️ All BSE Stocks</option>
              </optgroup>
              <optgroup label="Popular Benchmark Indices">
                <option value="NIFTY_50">{officialMembership ? 'NIFTY 50 (official 50-member feed)' : 'NIFTY 50-labelled pool'}</option>
                <option value="BANK_NIFTY">🏦 Bank NIFTY</option>
                <option value="BSE_SENSEX">🏢 BSE SENSEX 30</option>
                <option value="POPULAR_INDICES">📊 Popular Indices Feed</option>
              </optgroup>
              <optgroup label="Sectoral Indices">
                <option value="NIFTY_IT">💻 NIFTY IT</option>
                <option value="NIFTY_AUTO">🚗 NIFTY Auto</option>
                <option value="NIFTY_PHARMA">💊 NIFTY Pharma</option>
                <option value="NIFTY_METAL">⛏️ NIFTY Metal</option>
                <option value="NIFTY_FMCG">🛒 NIFTY FMCG</option>
              </optgroup>
            </select>
          </div>

          {/* Rapid Universe Pill Switchers */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar text-xs">
            {UNIVERSE_LIST.map((u) => {
              const isActive = selectedUniverse === u.id;
              return (
                <button
                  key={u.id}
                  onClick={() => handleUniverseChange(u.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                    isActive
                      ? 'bg-amber-500 text-[#0c0c0e] shadow-sm font-bold scale-[1.02]'
                      : 'bg-[#161619] text-neutral-400 hover:text-white hover:bg-[#1d1d21] border border-[rgba(236,236,237,0.08)]'
                  }`}
                  title={u.description}
                >
                  <span>{u.icon}</span>
                  <span>{u.shortLabel}</span>
                </button>
              );
            })}
          </div>

          {/* Row 2: Date / Session Filter Field & Interactive Calendar */}
          <div className="pt-2 border-t border-[rgba(236,236,237,0.08)] flex items-center justify-between gap-3 flex-wrap text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              {/* Interactive Calendar Trigger Button */}
              <button
                type="button"
                disabled={!coveredTradingDates.length} onClick={() => setIsCalendarModalOpen(true)}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gradient-to-r from-cyan-500/20 to-blue-500/20 hover:from-cyan-500/30 hover:to-blue-500/30 border border-cyan-500/40 text-cyan-300 hover:text-cyan-200 font-bold transition-all shadow-sm group"
                title="Open full interactive trading session calendar"
              >
                <Calendar className="w-4 h-4 text-cyan-400 group-hover:scale-110 transition-transform" />
                <span>{coveredTradingDates.length ? 'Calendar' : 'Calendar unavailable'}</span>

              </button>

              {/* Date Session Dropdown */}
              <select
                aria-label="Trading session" value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="bg-[#161619] border border-[rgba(236,236,237,0.12)] text-cyan-300 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-cyan-500 font-medium max-w-[200px] truncate"
              >
                <option value="">Latest available cutoff</option>
                {coveredTradingDates.map((item) => (
                  <option key={item.date} value={item.date}>
                    {item.label}
                  </option>
                ))}
              </select>

              {/* Direct HTML5 Date Picker Input */}
              <div className="flex items-center gap-1.5 bg-[#161619] border border-[rgba(236,236,237,0.12)] rounded-lg px-2 py-1">
                <span className="text-[10px] text-neutral-400 font-medium hidden sm:inline">Custom Date:</span>
                <input
                  type="date" aria-label="Custom cutoff date"
                  value={selectedDate}
                  max={coveredTradingDates[0]?.date || undefined}
                  min={coveredTradingDates[coveredTradingDates.length - 1]?.date || '2024-01-01'}
                  onChange={(e) => handleDateChange(e.target.value)}
                  className="bg-transparent text-white text-xs focus:outline-none font-mono cursor-pointer"
                />
              </div>

              {/* Quick Reset to Latest Session */}
              {selectedDate && selectedDate !== coveredTradingDates[0]?.date && (
                <button
                  onClick={() => handleDateChange('')}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/10 text-amber-300 hover:bg-amber-500 hover:text-[#0c0c0e] border border-amber-500/30 text-xs font-bold transition-all"
                  title="Reset to latest available data cutoff"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Reset to Latest</span>
                </button>
              )}
            </div>

            {/* Quick Session Date Pills */}
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar text-[11px]">
              {coveredTradingDates.length > 0 && <span className="text-neutral-400 text-[10px] uppercase font-bold mr-1">Recent sessions</span>}
              {coveredTradingDates.slice(0, 5).map((item) => {
                const isSelected = (!selectedDate && item.isLatest) || selectedDate === item.date;
                return (
                  <button
                    key={item.date}
                    onClick={() => handleDateChange(item.isLatest ? '' : item.date)}
                    className={`px-2 py-0.5 rounded-md font-mono transition-all whitespace-nowrap ${
                      isSelected
                        ? 'bg-cyan-500 text-[#0c0c0e] font-bold shadow-sm'
                        : 'bg-[#161619] text-neutral-400 hover:text-neutral-200 border border-[rgba(236,236,237,0.08)]'
                    }`}
                  >
                    {item.date.slice(5)} {item.isLatest ? '(Latest)' : ''}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1.5 bg-[#141417] p-1 rounded-xl border border-[rgba(236,236,237,0.08)] text-xs overflow-x-auto no-scrollbar">
          <button
            aria-pressed={activeTab === 'movers'}
            onClick={() => setActiveTab('movers')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'movers' ? 'bg-amber-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Flame className="w-3.5 h-3.5" />
            <span>Top Gainers & Losers</span>
          </button>

          <button
            aria-pressed={activeTab === 'volume_52w'}
            onClick={() => setActiveTab('volume_52w')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'volume_52w' ? 'bg-amber-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Volume Shockers & 52W Radar</span>
          </button>

          <button
            aria-pressed={activeTab === 'derivatives_oi'}
            onClick={() => setActiveTab('derivatives_oi')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'derivatives_oi' ? 'bg-amber-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Gauge className="w-3.5 h-3.5" />
            <span>Derivatives OI & PCR</span>
          </button>

          <button
            aria-pressed={activeTab === 'option_chain'}
            onClick={() => setActiveTab('option_chain')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'option_chain' ? 'bg-cyan-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Option Chain & Greeks</span>
          </button>

          <button
            aria-pressed={activeTab === 'volume_profile'}
            onClick={() => setActiveTab('volume_profile')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'volume_profile' ? 'bg-purple-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Volume Profile & VWAP</span>
          </button>

          <button
            aria-pressed={activeTab === 'gtt_bracket'}
            onClick={() => setActiveTab('gtt_bracket')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'gtt_bracket' ? 'bg-amber-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            <span>GTT Bracket & Trailing SL</span>
          </button>

          <button
            aria-pressed={activeTab === 'basis_spreads'}
            onClick={() => setActiveTab('basis_spreads')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'basis_spreads' ? 'bg-emerald-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <TrendingUpDown className="w-3.5 h-3.5" />
            <span>Basis & Calendar Spreads</span>
          </button>

          <button
            aria-pressed={activeTab === 'breadth_sectors'}
            onClick={() => setActiveTab('breadth_sectors')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'breadth_sectors' ? 'bg-amber-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <BarChart2 className="w-3.5 h-3.5" />
            <span>Market Breadth & Heatmap</span>
          </button>

          <button
            aria-pressed={activeTab === 'trends'}
            onClick={() => setActiveTab('trends')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'trends' ? 'bg-amber-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Compass className="w-3.5 h-3.5" />
            <span>Technical Regimes</span>
          </button>

          <button
            aria-pressed={activeTab === 'strategy_matches'}
            onClick={() => setActiveTab('strategy_matches')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap transition-all ${
              activeTab === 'strategy_matches' ? 'bg-amber-500 text-[#0c0c0e] shadow-sm' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Strategy Matches ({isScanning ? 'pending' : scanError ? 'unavailable' : scanResult && scanResult.succeeded > 0 ? scanResult.matched : 'not evaluated'})</span>
          </button>
        </div>
      </div>

      {/* TAB 1: TOP GAINERS & TOP LOSERS */}
      {activeTab === 'movers' && (
        <div className="space-y-4">
          {/* Universe Header Banner for Gainers & Losers */}
          <div className="bg-[#161619]/80 border border-[rgba(236,236,237,0.08)] rounded-2xl p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 font-bold">
                {currentUniverseConfig.icon}
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-extrabold text-white">
                    {currentUniverseConfig.label}
                  </h3>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-[#141417] border border-[rgba(236,236,237,0.08)] text-amber-400 font-mono">
                    {movers ? `${movers.totalFilteredCount} ${selectedUniverse === 'POPULAR_INDICES' ? 'indices' : 'stocks'} in rankings` : 'Evaluation pending or unavailable'}
                  </span>
                  <span className={`text-[10px] px-2 py-0.5 rounded border font-mono flex items-center gap-1 ${
                    historicalSession
                      ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300 font-bold'
                      : 'bg-[#141417] border-[rgba(236,236,237,0.08)] text-neutral-300'
                  }`}>
                    <Calendar className="w-2.5 h-2.5 text-cyan-400" />
                    <span>{mixedSessions ? `Mixed sessions: ${dates.earliest} to ${dates.latest}`
                      : historicalSession ? `Historical Session: ${movers?.formattedDate || movers?.asOfDate}`
                      : `Session: ${movers?.formattedDate || movers?.asOfDate || 'Cutoff unavailable'}`}</span>
                  </span>
                </div>
                <p className="text-[11px] text-neutral-400">{currentUniverseConfig.description} {movers && marketEvaluated > (movers.totalFilteredCount ?? marketEvaluated) && 'Stock rankings exclude benchmark indices.'}</p>
              </div>
            </div>

          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Top Gainers Column */}
            <div data-scanner-section="gainers" className="bg-[#161619] border border-emerald-500/30 rounded-2xl p-4 space-y-3 shadow-sm">
              <div className="flex items-center justify-between pb-2 border-b border-[rgba(236,236,237,0.08)]">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">Top Gainers — {currentUniverseConfig.shortLabel}</h3>
                    <p className="text-[10px] text-neutral-400">Largest percentage gains among ranked instruments</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-[#141417] border border-emerald-500/30 text-emerald-400 font-mono font-bold">
                    <Calendar className="w-3 h-3 text-emerald-400" />
                    <span>{mixedSessions ? 'Mixed sessions' : movers?.formattedDate || movers?.asOfDate || coveredTradingDates[0]?.label || 'Cutoff unavailable'}</span>
                  </span>
                </div>
              </div>

              <div className="space-y-2.5">
                {(!movers?.topGainers || movers.topGainers.length === 0) ? (
                  <div className="p-8 text-center text-neutral-400 text-xs border border-dashed border-[rgba(236,236,237,0.08)] rounded-xl">
                    {emptySide('gainers')}
                  </div>
                ) : (
                  movers.topGainers.map((stock, i) => (
                    <div
                      key={`gainer_${stock.id}_${stock.ticker}_${i}`}
                      className="p-3 bg-[#141417] border border-[rgba(236,236,237,0.08)] hover:border-emerald-500/40 rounded-xl flex items-center justify-between gap-3 transition-all"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-xs font-mono font-bold text-neutral-500 w-4">{i + 1}</span>
                        <div className="truncate space-y-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-extrabold text-sm text-white">{stock.ticker}</span>
                            
                            {/* Exchange Badge (NSE / BSE) */}
                            <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${
                              stock.exchange === 'BSE' 
                                ? 'bg-sky-500/10 text-sky-400 border-sky-500/30' 
                                : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                            }`}>
                              {stock.exchange || 'NSE'}
                            </span>

                            <span className="text-[9px] px-1.5 py-0.2 rounded bg-[#1d1d21] text-neutral-300">
                              {stock.sector}
                            </span>
                            
                            {/* Trade Date Badge */}
                            {(stock.formattedDate || stock.date) && (
                              <span className="text-[9px] px-1.5 py-0.2 rounded bg-[#161619] border border-[rgba(236,236,237,0.08)] text-emerald-400/90 font-mono flex items-center gap-0.5">
                                <Calendar className="w-2.5 h-2.5 text-emerald-500" />
                                <span>{stock.formattedDate || stock.date}</span>
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-neutral-400 truncate">{stock.name}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <div className="font-mono font-extrabold text-sm text-white">
                            ₹{stock.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                          </div>
                          <div className="text-xs font-bold text-emerald-400 flex items-center justify-end gap-0.5">
                            <TrendingUp className="w-3 h-3" />
                            <span>+{stock.changePercent}%</span>
                          </div>
                        </div>

                        <button
                          onClick={() => launchBacktest(stock.id, stock.date)}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500 text-emerald-400 hover:text-[#0c0c0e] text-[11px] font-bold border border-emerald-500/30 transition-all flex items-center gap-1"
                          title="Backtest active strategy on this gainer"
                        >
                          <span>Backtest</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Top Losers Column */}
            <div data-scanner-section="losers" className="bg-[#161619] border border-rose-500/30 rounded-2xl p-4 space-y-3 shadow-sm">
              <div className="flex items-center justify-between pb-2 border-b border-[rgba(236,236,237,0.08)]">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-rose-400">
                    <TrendingDown className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">Top Losers — {currentUniverseConfig.shortLabel}</h3>
                    <p className="text-[10px] text-neutral-400">Largest percentage declines among ranked instruments</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-[#141417] border border-rose-500/30 text-rose-400 font-mono font-bold">
                    <Calendar className="w-3 h-3 text-rose-400" />
                    <span>{mixedSessions ? 'Mixed sessions' : movers?.formattedDate || movers?.asOfDate || coveredTradingDates[0]?.label || 'Cutoff unavailable'}</span>
                  </span>
                </div>
              </div>

              <div className="space-y-2.5">
                {(!movers?.topLosers || movers.topLosers.length === 0) ? (
                  <div className="p-8 text-center text-neutral-400 text-xs border border-dashed border-[rgba(236,236,237,0.08)] rounded-xl">
                    {emptySide('losers')}
                  </div>
                ) : (
                  movers.topLosers.map((stock, i) => (
                    <div
                      key={`loser_${stock.id}_${stock.ticker}_${i}`}
                      className="p-3 bg-[#141417] border border-[rgba(236,236,237,0.08)] hover:border-rose-500/40 rounded-xl flex items-center justify-between gap-3 transition-all"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-xs font-mono font-bold text-neutral-500 w-4">{i + 1}</span>
                        <div className="truncate space-y-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-extrabold text-sm text-white">{stock.ticker}</span>
                            
                            {/* Exchange Badge (NSE / BSE) */}
                            <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${
                              stock.exchange === 'BSE' 
                                ? 'bg-sky-500/10 text-sky-400 border-sky-500/30' 
                                : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                            }`}>
                              {stock.exchange || 'NSE'}
                            </span>

                            <span className="text-[9px] px-1.5 py-0.2 rounded bg-[#1d1d21] text-neutral-300">
                              {stock.sector}
                            </span>

                            {/* Trade Date Badge */}
                            {(stock.formattedDate || stock.date) && (
                              <span className="text-[9px] px-1.5 py-0.2 rounded bg-[#161619] border border-[rgba(236,236,237,0.08)] text-rose-400/90 font-mono flex items-center gap-0.5">
                                <Calendar className="w-2.5 h-2.5 text-rose-500" />
                                <span>{stock.formattedDate || stock.date}</span>
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-neutral-400 truncate">{stock.name}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <div className="font-mono font-extrabold text-sm text-white">
                            ₹{stock.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                          </div>
                          <div className="text-xs font-bold text-rose-400 flex items-center justify-end gap-0.5">
                            <TrendingDown className="w-3 h-3" />
                            <span>{stock.changePercent}%</span>
                          </div>
                        </div>

                        <button
                          onClick={() => launchBacktest(stock.id, stock.date)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500 text-rose-400 hover:text-[#0c0c0e] text-[11px] font-bold border border-rose-500/30 transition-all flex items-center gap-1"
                          title="Backtest active strategy on this dip candidate"
                        >
                          <span>Backtest</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: VOLUME SHOCKERS & 52-WEEK HIGH/LOW RADAR */}
      {activeTab === 'volume_52w' && (
        <div className="space-y-4">
          <section data-scanner-section="volume" aria-label="Volume surges" className="bg-[#161619]/80 border border-[rgba(236,236,237,0.08)] rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
              <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                <Zap aria-hidden="true" className="w-4 h-4 text-amber-400" />Volume surges
              </h3>
              <span className="text-xs text-amber-300">Above 1.20× the 20-session average</span>
            </div>
            {volumeCoverage && movers && <div className="text-xs text-neutral-300 space-y-1">
              <p>{movers.asOfDate} · {volumeCoverage.compared} compared
                {volumeCoverage.older > 0 && ` · ${volumeCoverage.older} older quote${volumeCoverage.older === 1 ? '' : 's'} excluded`}
                {volumeCoverage.missing > 0 && ` · ${volumeCoverage.missing} without comparable volume`}</p>
              <p className="text-neutral-400">Up to eight results. The average includes this session. Multiples are rounded to two decimals.</p>
            </div>}
            {!volumeRows.length && <p role="status" className="text-sm text-neutral-300">
              {isLoadingTrends ? 'Checking volume…' : !volumeCoverage?.compared
                ? 'Volume comparison unavailable for this session.'
                : 'No volume surges among the instruments compared.' + (partial ? ' Other instruments could not be evaluated.' : '')}
            </p>}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {volumeRows.map(s => (
                <div
                  key={`vol_${s.id}_${s.ticker}`}
                  className="p-3.5 bg-[#141417] border border-[rgba(236,236,237,0.08)] hover:border-amber-500/40 rounded-xl space-y-2.5 transition-all"
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="font-extrabold text-sm text-white">{s.ticker}</span>
                      <p className="text-[11px] text-neutral-400">{s.sector} · {s.date}</p>
                    </div>
                    <div className="text-right">
                      <span className="font-bold text-xs text-white">₹{s.ltp.toFixed(2)}</span>
                      <div className={`text-[11px] font-bold ${s.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {s.changePercent >= 0 ? '+' : ''}{s.changePercent}%
                      </div>
                    </div>
                  </div>

                  <div className="p-2 bg-[#161619]/80 rounded-lg border border-[rgba(236,236,237,0.08)]/60 flex items-center justify-between text-xs font-mono">
                    <div>
                      <span className="text-neutral-500 block text-[9px]">Volume Surge</span>
                      <span className="font-extrabold text-amber-400">{s.volumeRatio.toFixed(2)}× average</span>
                    </div>
                    <div className="text-right">
                      <span className="text-neutral-500 block text-[9px]">Session volume</span>
                      <span className="text-neutral-300 font-semibold">{(s.volume / 100000).toFixed(1)} Lakhs</span>
                    </div>
                  </div>

                  <button
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="w-full py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500 text-amber-400 hover:text-[#0c0c0e] text-xs font-bold border border-amber-500/30 transition-all flex items-center justify-center gap-1"
                  >
                    <span>Backtest {s.ticker}</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* 52-Week High/Low Radar */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-[#161619] border border-[rgba(236,236,237,0.08)] rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-[rgba(236,236,237,0.08)]">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">Near 52-Week High (proxy)</h3>
                    <p className="text-[10px] text-neutral-400">Within 6% of the highest price in up to 250 daily bars</p>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {movers?.nearFiftyTwoWeekHigh.map(s => (
                  <div key={`high52_${s.id}_${s.ticker}`} className="p-2.5 bg-[#141417] border border-[rgba(236,236,237,0.08)] rounded-xl flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-extrabold text-xs text-white">{s.ticker}</span>
                        <span className="text-[9px] text-cyan-400 font-mono">₹{s.ltp}</span>
                      </div>
                      <span className="text-[10px] text-neutral-400">Window high: ₹{s.fiftyTwoWeekHigh}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-300 font-bold border border-cyan-500/20">
                        -{s.distFrom52WHigh}% away
                      </span>
                      <button
                        onClick={() => launchBacktest(s.id, s.date)}
                        className="p-1 rounded bg-[#1d1d21] hover:bg-[#27272a] text-white"
                        title="Backtest"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-[#161619] border border-[rgba(236,236,237,0.08)] rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-[rgba(236,236,237,0.08)]">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-purple-500/10 border border-purple-500/30 flex items-center justify-center text-purple-400">
                    <TrendingDown className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">Near 52-Week Low (proxy)</h3>
                    <p className="text-[10px] text-neutral-400">Within 6% of the lowest price in up to 250 daily bars</p>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {movers?.nearFiftyTwoWeekLow.map(s => (
                  <div key={`low52_${s.id}_${s.ticker}`} className="p-2.5 bg-[#141417] border border-[rgba(236,236,237,0.08)] rounded-xl flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-extrabold text-xs text-white">{s.ticker}</span>
                        <span className="text-[9px] text-purple-400 font-mono">₹{s.ltp}</span>
                      </div>
                      <span className="text-[10px] text-neutral-400">Window low: ₹{s.fiftyTwoWeekLow}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-purple-500/10 text-purple-300 font-bold border border-purple-500/20">
                        +{s.distFrom52WLow}% off low
                      </span>
                      <button
                        onClick={() => launchBacktest(s.id, s.date)}
                        className="p-1 rounded bg-[#1d1d21] hover:bg-[#27272a] text-white"
                        title="Backtest"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {['option_chain', 'volume_profile', 'gtt_bracket', 'basis_spreads'].includes(activeTab) && !latestModelsAvailable && !isolatedModel && <div role="status" className="text-xs text-amber-300">{dataEvidence?.mode === 'real' ? 'These fictional models are available only in demo mode.' : selectedDate ? 'These latest-only models do not support the selected historical cutoff.' : 'A current demo snapshot is required for this model.'}</div>}
      {/* TAB 3: DERIVATIVES OPEN INTEREST & PCR SENTIMENT */}
      {activeTab === 'derivatives_oi' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Long Build Up */}
            <div className="bg-[#161619] border border-emerald-500/30 rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-400 flex items-center gap-1">
                  <TrendingUp className="w-3.5 h-3.5" /> Long Build-Up
                </span>
                <span className="text-[10px] font-mono text-neutral-400">Price ▲ | OI ▲</span>
              </div>
              <p className="text-[10px] text-neutral-400">Aggressive institutional buying & expanding positions</p>
              <div className="space-y-1.5 pt-1">
                {movers?.derivativesBuildup.longBuildup.slice(0, 4).map(s => (
                  <div
                    key={`long_buildup_${s.id}_${s.ticker}`}
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="p-2 bg-[#141417] rounded-lg border border-[rgba(236,236,237,0.08)] hover:border-emerald-500/40 cursor-pointer flex justify-between text-xs"
                  >
                    <span className="font-bold text-white">{s.ticker}</span>
                    <span className="text-emerald-400 font-mono font-semibold">+{s.changePercent}% (OI +{s.oiChangePercent}%)</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Short Covering */}
            <div className="bg-[#161619] border border-cyan-500/30 rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-cyan-400 flex items-center gap-1">
                  <Zap className="w-3.5 h-3.5" /> Short Covering
                </span>
                <span className="text-[10px] font-mono text-neutral-400">Price ▲ | OI ▼</span>
              </div>
              <p className="text-[10px] text-neutral-400">Bears rushing to buy back & close short contracts</p>
              <div className="space-y-1.5 pt-1">
                {movers?.derivativesBuildup.shortCovering.slice(0, 4).map(s => (
                  <div
                    key={`short_covering_${s.id}_${s.ticker}`}
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="p-2 bg-[#141417] rounded-lg border border-[rgba(236,236,237,0.08)] hover:border-cyan-500/40 cursor-pointer flex justify-between text-xs"
                  >
                    <span className="font-bold text-white">{s.ticker}</span>
                    <span className="text-cyan-400 font-mono font-semibold">+{s.changePercent}% (OI {s.oiChangePercent}%)</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Short Build Up */}
            <div className="bg-[#161619] border border-rose-500/30 rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-rose-400 flex items-center gap-1">
                  <TrendingDown className="w-3.5 h-3.5" /> Short Build-Up
                </span>
                <span className="text-[10px] font-mono text-neutral-400">Price ▼ | OI ▲</span>
              </div>
              <p className="text-[10px] text-neutral-400">Fresh short positions created with downside momentum</p>
              <div className="space-y-1.5 pt-1">
                {movers?.derivativesBuildup.shortBuildup.slice(0, 4).map(s => (
                  <div
                    key={`short_buildup_${s.id}_${s.ticker}`}
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="p-2 bg-[#141417] rounded-lg border border-[rgba(236,236,237,0.08)] hover:border-rose-500/40 cursor-pointer flex justify-between text-xs"
                  >
                    <span className="font-bold text-white">{s.ticker}</span>
                    <span className="text-rose-400 font-mono font-semibold">{s.changePercent}% (OI +{s.oiChangePercent}%)</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Long Unwinding */}
            <div className="bg-[#161619] border border-amber-500/30 rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-amber-400 flex items-center gap-1">
                  <TrendingUpDown className="w-3.5 h-3.5" /> Long Unwinding
                </span>
                <span className="text-[10px] font-mono text-neutral-400">Price ▼ | OI ▼</span>
              </div>
              <p className="text-[10px] text-neutral-400">Profit booking by bullish position holders</p>
              <div className="space-y-1.5 pt-1">
                {movers?.derivativesBuildup.longUnwinding.slice(0, 4).map(s => (
                  <div
                    key={`long_unwind_${s.id}_${s.ticker}`}
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="p-2 bg-[#141417] rounded-lg border border-[rgba(236,236,237,0.08)] hover:border-amber-500/40 cursor-pointer flex justify-between text-xs"
                  >
                    <span className="font-bold text-white">{s.ticker}</span>
                    <span className="text-amber-400 font-mono font-semibold">{s.changePercent}% (OI {s.oiChangePercent}%)</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB: OPTION CHAIN & GREEKS */}
      {activeTab === 'option_chain' && (isolatedModel ? !!modelSymbol : latestModelsAvailable) && (
        <OptionChainScanner key={modelKey} visitorSymbol={modelSymbol} />
      )}

      {/* TAB: VOLUME PROFILE & MICROSTRUCTURE VWAP */}
      {activeTab === 'volume_profile' && (isolatedModel ? !!modelSymbol : latestModelsAvailable) && (
        <VolumeProfileScanner key={modelKey} visitorSymbol={modelSymbol}
          onSelectStockAndBacktest={isolatedModel ? undefined : symbolId => launchBacktest(symbolId)} />
      )}

      {/* TAB: AUTOMATED GTT BRACKET & TRAILING STOP-LOSS ORDER CALCULATOR */}
      {activeTab === 'gtt_bracket' && (isolatedModel ? !!modelSymbol : latestModelsAvailable) && (
        <GttBracketCalculator key={contextKey} visitorSymbol={modelSymbol} visitorPrefill={modelSymbol ? visitorModel?.modelPrefill : undefined}
          onSelectStockAndBacktest={isolatedModel ? undefined : symbolId => launchBacktest(symbolId)} />
      )}

      {/* TAB: CASH VS FUTURES BASIS & CALENDAR SPREAD SCANNER */}
      {activeTab === 'basis_spreads' && latestModelsAvailable && (
        <BasisSpreadScanner key={contextKey} onSelectStockAndBacktest={symbolId => launchBacktest(symbolId)} />
      )}

      {/* TAB 4: MARKET BREADTH & SECTOR HEATMAP */}
      {activeTab === 'breadth_sectors' && (
        <div className="space-y-4">
          {/* Breadth Overview */}
          {breadth && ranked > 0 ? (
            <div className="bg-[#161619]/80 border border-[rgba(236,236,237,0.08)] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">Breadth of ranked instruments</h3>
                {partial && coverage && <span className="text-xs text-amber-300">
                  Partial coverage: {coverage.succeeded} of {coverage.requested} evaluated
                </span>}
              </div>
              <p className="text-xs text-neutral-300">
                {breadth.advances} advanced · {breadth.declines} declined · {breadth.unchanged} unchanged
                {breadth.declines > 0 && <> · A/D ratio: {breadth.advanceDeclineRatio}</>}
              </p>
              <div aria-hidden="true" className="flex h-3 overflow-hidden rounded-full">
                <div style={{ flex: breadth.advances }} className="bg-emerald-400" />
                <div style={{ flex: breadth.declines }} className="bg-rose-500" />
                <div style={{ flex: breadth.unchanged }} className="bg-neutral-500" />
              </div>
            </div>
          ) : coverage && <p role="status" className="text-xs text-neutral-400">Breadth unavailable: no ranked instruments.</p>}

          {/* Sector Heatmap Grid */}
          <div data-scanner-section="sectors" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {movers?.sectorHeatmap.map(sec => (
              <div
                key={sec.sector}
                className="p-4 bg-[#161619] border border-[rgba(236,236,237,0.08)] rounded-2xl space-y-3 hover:border-[rgba(236,236,237,0.12)] transition-all"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <h4 className="font-bold text-sm text-white">{sec.sector}</h4>
                    <span className="text-[11px] text-neutral-400">{sec.count} Constituents</span>
                  </div>
                  <div
                    className={`text-sm font-extrabold font-mono px-2.5 py-1 rounded-lg ${
                      sec.avgChangePercent >= 0
                        ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                        : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                    }`}
                  >
                    {sec.avgChangePercent >= 0 ? '+' : ''}{sec.avgChangePercent}%
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs text-neutral-400 pt-2 border-t border-[rgba(236,236,237,0.08)]">
                  <span className="text-emerald-400 font-semibold">{sec.advances} Advancing</span>
                  <span className="text-rose-400 font-semibold">{sec.declines} Declining</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5: TECHNICAL REGIMES */}
      {activeTab === 'trends' && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-neutral-400 px-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span>
                Showing <strong className="text-white">{filteredTrends.length}</strong> active {currentUniverseConfig.shortLabel} constituents
              </span>
              {filteredTrends.length > TREND_ITEMS_PER_PAGE && (
                <span className="text-[11px] px-2 py-0.5 rounded-md bg-[#1d1d21] text-amber-300 font-mono">
                  Page {currentPageSafe} of {totalTrendPages} ({paginatedTrends.length} shown)
                </span>
              )}
            </div>
            
            {/* Quick Filter Chips */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {(['ALL', 'BULLISH', 'OVERSOLD', 'BREAKOUT', 'GOLDEN_CROSS'] as const).map(f => (
                <button
                  key={f}
                  aria-pressed={trendFilter === f}
                  onClick={() => {
                    setTrendFilter(f);
                    setTrendPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                    trendFilter === f
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-[#141417] text-neutral-400 border border-[rgba(236,236,237,0.08)] hover:text-white'
                  }`}
                >
                  {f === 'ALL' && 'All Regimes'}
                  {f === 'BULLISH' && '🔥 Strong Bullish'}
                  {f === 'OVERSOLD' && '⚡ RSI < 40 Dip'}
                  {f === 'BREAKOUT' && '🚀 Breakout'}
                  {f === 'GOLDEN_CROSS' && '✨ Golden Cross'}
                </button>
              ))}
            </div>
          </div>

          {/* Quick Search across 2000+ Universe */}
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-500" />
            <input
              type="text"
              value={trendSearchQuery}
              onChange={e => {
                setTrendSearchQuery(e.target.value);
                setTrendPage(1);
              }}
              placeholder={trends.length ? `Search ${trends.length} symbols or sectors` : 'Search by symbol or sector'}
              className="w-full pl-9 pr-24 py-2 bg-[#161619] border border-[rgba(236,236,237,0.08)] rounded-xl text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-amber-500/60 focus:ring-1 focus:ring-amber-500/30"
            />
            {trendSearchQuery && (
              <button
                onClick={() => {
                  setTrendSearchQuery('');
                  setTrendPage(1);
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-neutral-400 hover:text-white bg-[#1d1d21] px-2 py-0.5 rounded-md"
              >
                Clear
              </button>
            )}
          </div>

          {isLoadingTrends ? (
            <div className="p-16 text-center border border-dashed border-[rgba(236,236,237,0.08)] rounded-2xl bg-[#161619]/30 text-neutral-400 space-y-3">
              <div className="w-8 h-8 border-2 border-amber-400 border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-xs">Loading available price data and evaluating trends; coverage may be partial.</p>
            </div>
          ) : filteredTrends.length === 0 ? (
            <div className="p-12 text-center border border-[rgba(236,236,237,0.08)] rounded-2xl bg-[#161619]/30 text-neutral-400 space-y-2">
              <Search className="w-6 h-6 text-neutral-500 mx-auto" />
              <p className="text-sm font-semibold text-neutral-300">{marketEvaluated > 0 ? `No matching stocks in the evaluated subset for "${trendSearchQuery}"` : 'Trends unavailable: no evaluated price coverage.'}</p>
              <p className="text-xs text-neutral-500">{marketEvaluated > 0 ? 'Try searching for a different symbol or clear your filter' : 'Reload the snapshot to retry unavailable data.'}</p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {paginatedTrends.map(t => (
                  <div
                    key={`trend_${t.id}_${t.ticker}`}
                    className="p-4 bg-[#161619] border border-[rgba(236,236,237,0.08)] rounded-2xl hover:border-amber-500/40 transition-all space-y-3 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-extrabold text-base text-white">{t.ticker}</span>
                          <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${
                            t.exchange === 'BSE' 
                              ? 'bg-sky-500/10 text-sky-400 border-sky-500/30' 
                              : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                          }`}>
                            {t.exchange || 'NSE'}
                          </span>
                          <span className="text-[10px] px-2 py-0.5 rounded bg-[#1d1d21] text-neutral-300 font-medium">
                            {t.sector}
                          </span>
                          {(t.formattedDate || t.date) && (
                            <span className="text-[10px] px-2 py-0.5 rounded bg-[#141417] border border-[rgba(236,236,237,0.08)] text-neutral-400 font-mono flex items-center gap-1">
                              <Calendar className="w-2.5 h-2.5 text-neutral-500" />
                              {t.formattedDate || t.date}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-neutral-400 mt-0.5">{t.name}</p>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="font-mono font-extrabold text-base text-white">
                          ₹{t.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        </div>
                        <div
                          className={`text-xs font-bold flex items-center justify-end gap-1 ${
                            t.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {t.changePercent >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                          <span>{t.changePercent >= 0 ? '+' : ''}{t.changePercent}%</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-2.5 bg-[#141417] border border-[rgba(236,236,237,0.08)] rounded-xl text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            t.trend === 'STRONG_BULLISH'
                              ? 'bg-emerald-400 animate-pulse'
                              : t.trend === 'BULLISH'
                              ? 'bg-emerald-500'
                              : t.trend === 'OVERSOLD_REVERSAL'
                              ? 'bg-amber-400'
                              : 'bg-rose-400'
                          }`}
                        />
                        <span className="font-semibold text-neutral-200">{t.trendLabel}</span>
                      </div>
                      <span className="font-mono font-bold text-amber-400 text-[10px] uppercase">
                        {t.signalLabel}
                      </span>
                    </div>

                    <div className="grid grid-cols-4 gap-2 text-center text-[10px] font-mono p-2 bg-[#141417]/40 rounded-xl border border-[rgba(236,236,237,0.08)]/60">
                      <div>
                        <span className="text-neutral-500 block text-[9px]">RSI (14)</span>
                        <span className={`font-bold ${t.rsi > 65 ? 'text-emerald-400' : t.rsi < 35 ? 'text-amber-400' : 'text-neutral-300'}`}>
                          {t.rsi}
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block text-[9px]">20 EMA</span>
                        <span className="text-neutral-300 font-semibold">₹{t.ema20}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block text-[9px]">50 SMA</span>
                        <span className="text-neutral-300 font-semibold">₹{t.sma50}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block text-[9px]">Day High/Low</span>
                        <span className="text-neutral-400">{t.high} / {t.low}</span>
                      </div>
                    </div>

                    <button
                      onClick={() => launchBacktest(t.id, t.date)}
                      className="w-full py-2 rounded-xl bg-amber-500/10 hover:bg-amber-500 text-amber-400 hover:text-[#0c0c0e] font-bold text-xs border border-amber-500/30 flex items-center justify-center gap-1.5 transition-all shadow-sm group"
                    >
                      <span>⚡ Backtest Active Strategy on {t.ticker}</span>
                      <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Pagination Controls */}
              {totalTrendPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-[#161619]/80 border border-[rgba(236,236,237,0.08)] rounded-xl text-xs text-neutral-400">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setTrendPage(Math.max(1, currentPageSafe - 1))}
                      disabled={currentPageSafe <= 1}
                      className="px-3 py-1.5 rounded-lg bg-[#1d1d21] hover:bg-[#27272a] disabled:opacity-40 disabled:pointer-events-none text-white font-medium flex items-center gap-1 transition-all"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Previous</span>
                    </button>
                    <button
                      onClick={() => setTrendPage(Math.min(totalTrendPages, currentPageSafe + 1))}
                      disabled={currentPageSafe >= totalTrendPages}
                      className="px-3 py-1.5 rounded-lg bg-[#1d1d21] hover:bg-[#27272a] disabled:opacity-40 disabled:pointer-events-none text-white font-medium flex items-center gap-1 transition-all"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-neutral-400">
                      Page <strong className="text-white">{currentPageSafe}</strong> of <strong className="text-white">{totalTrendPages}</strong>
                    </span>
                    <span className="text-neutral-500">•</span>
                    <span className="text-neutral-400">{filteredTrends.length} total matching stocks</span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 6: STRATEGY SCREENER MATCHES */}
      {activeTab === 'strategy_matches' && (
        <div className="space-y-3">
          {scanResult && !scanError && (
            <div className="flex items-center justify-between text-xs text-neutral-400 px-1">
              <span>
                Evaluated <strong className="text-white">{scanResult.succeeded}</strong> symbols in the requested subset • Found{' '}
                <strong className="text-emerald-400">{scanResult.succeeded > 0 ? scanResult.matched : 'unavailable'}</strong> matching trigger setups. Unavailable: {scanResult.unavailable}; failed: {scanResult.failed}.
              </span>

            </div>
          )}

          {isScanning ? (
            <div className="p-16 text-center border border-dashed border-[rgba(236,236,237,0.08)] rounded-2xl bg-[#161619]/30 text-neutral-400 space-y-3">
              <div className="w-8 h-8 border-2 border-amber-400 border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-xs">Evaluating technical rules against universe...</p>
            </div>
          ) : !scanError && scanResult && scanResult.matches.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {scanResult.matches.map((m, idx) => (
                <div
                  key={`scan_${m.symbolId}_${m.ticker}_${idx}`}
                  className="p-4 bg-[#161619] border border-[rgba(236,236,237,0.08)] rounded-2xl hover:border-amber-500/40 transition-all space-y-3 shadow-sm"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-base text-white">{m.ticker}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#1d1d21] text-neutral-400 font-medium">
                          {m.sector}
                        </span>
                      </div>
                      <p className="text-xs text-neutral-400 mt-0.5">{m.name}</p>
                    </div>

                    <div className="text-right">
                      <div className="font-mono font-bold text-base text-white">₹{m.lastClose.toFixed(2)}</div>
                      <div className={`text-xs font-semibold ${m.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {m.changePercent >= 0 ? '+' : ''}{m.changePercent}%
                      </div>
                    </div>
                  </div>

                  <div className="p-2.5 bg-[#141417]/70 border border-[rgba(236,236,237,0.08)] rounded-xl space-y-1.5 text-[11px]">
                    <span className="text-[10px] font-bold text-emerald-400 flex items-center gap-1 uppercase tracking-wider">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Entry Rule Verified:
                    </span>
                    {m.matchedRules.map((r, idx) => (
                      <div key={idx} className="flex justify-between text-neutral-300">
                        <span className="font-mono text-neutral-400">{r.rule}</span>
                        <span className="font-mono font-semibold text-emerald-400">
                          Actual: {r.actualLeft} vs {r.actualRight}
                        </span>
                      </div>
                    ))}
                  </div>

                  <button
                    onClick={() => launchBacktest(m.symbolId, m.lastDate)}
                    className="w-full py-2.5 rounded-xl bg-amber-500/10 hover:bg-amber-500 text-amber-400 hover:text-[#0c0c0e] font-bold text-xs border border-amber-500/30 flex items-center justify-center gap-1.5 transition-all shadow-sm group"
                  >
                    <span>Load & Run Backtest on {m.ticker}</span>
                    <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-12 text-center border border-dashed border-[rgba(236,236,237,0.08)] rounded-2xl bg-[#161619]/30 text-neutral-500 text-xs space-y-2">
              <p>{scanError ? 'Strategy scan failed. Results are unavailable; retry the scan.' : scanResult && scanResult.succeeded > 0 && scanResult.matched === 0 ? `No matches in the ${scanResult.succeeded} evaluated symbols. This does not establish no matches across the full universe.` : 'Strategy results unavailable: no evaluated coverage was reported.'}</p>
              <button
                onClick={() => setActiveTab('movers')}
                className="px-3 py-1.5 rounded-lg bg-[#1d1d21] text-amber-400 font-semibold text-xs border border-[rgba(236,236,237,0.12)] hover:bg-[#27272a]"
              >
                Switch to Top Gainers / Losers View
              </button>
            </div>
          )}
        </div>
      )}

      {/* Interactive Full Calendar Modal */}
      <TradingCalendarModal
        isOpen={isCalendarModalOpen}
        onClose={() => setIsCalendarModalOpen(false)}
        selectedDate={selectedDate || dataCutoff}
        onSelectDate={(date) => handleDateChange(date)}
        availableDates={coveredTradingDates}
        activeUniverseLabel={currentUniverseConfig.label}
        totalAssetsCount={trends.length}
      />
    </div>
  );
};
