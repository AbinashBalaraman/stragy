import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { StrategyAST, StockTrendData, MarketMoversData } from '../../shared/strategy/types';
import { MoversBoard, ScannerViews, TrendList } from './ScannerViews';
import { SectorHeatmap, VolumeRadar } from './ScannerScreens';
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
  Search, CheckCircle2, TrendingUp, TrendingDown, ArrowRight, Zap, ChevronLeft, ChevronRight, TrendingUpDown, Calendar,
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
}

export const UNIVERSE_LIST: UniverseConfig[] = [
  { id: 'ALL', label: 'All configured markets (NSE + BSE)', shortLabel: 'All (NSE+BSE)', category: 'All', description: 'Configured NSE/BSE universe; current membership and partial data coverage', badge: 'NSE + BSE' },
  { id: 'NSE', label: 'Configured NSE Stocks', shortLabel: 'NSE universe', category: 'Exchange', description: 'Configured National Stock Exchange equities; partial coverage', badge: 'NSE' },
  { id: 'BSE', label: 'Configured BSE stocks (SENSEX & large caps)', shortLabel: 'All BSE', category: 'Exchange', description: 'Bombay Stock Exchange (BSE) listed equities', badge: 'BSE' },
  { id: 'NIFTY_50', label: 'Configured NIFTY 50-labelled pool', shortLabel: 'NIFTY 50', category: 'Benchmark & Sector Indices', description: 'Bounded configured pool; current NIFTY 50 membership and count are unverified', badge: 'NIFTY 50' },
  { id: 'BANK_NIFTY', label: 'Bank NIFTY', shortLabel: 'Bank Nifty', category: 'Benchmark & Sector Indices', description: 'Leading private and PSU banking giants', badge: 'BANK' },
  { id: 'NIFTY_IT', label: 'NIFTY IT', shortLabel: 'NIFTY IT', category: 'Benchmark & Sector Indices', description: 'Top technology & software exporters', badge: 'IT' },
  { id: 'NIFTY_AUTO', label: 'NIFTY Auto', shortLabel: 'NIFTY Auto', category: 'Benchmark & Sector Indices', description: 'Leading automotive, 2-wheeler, EV & commercial vehicle OEMs', badge: 'AUTO' },
  { id: 'NIFTY_PHARMA', label: 'NIFTY Pharma', shortLabel: 'NIFTY Pharma', category: 'Benchmark & Sector Indices', description: 'Top pharmaceutical & healthcare leaders', badge: 'PHARMA' },
  { id: 'NIFTY_METAL', label: 'NIFTY Metal', shortLabel: 'NIFTY Metal', category: 'Benchmark & Sector Indices', description: 'Steel, aluminium, mining & base metal companies', badge: 'METAL' },
  { id: 'NIFTY_FMCG', label: 'NIFTY FMCG', shortLabel: 'NIFTY FMCG', category: 'Benchmark & Sector Indices', description: 'Fast-moving consumer goods & household staples', badge: 'FMCG' },
  { id: 'BSE_SENSEX', label: 'BSE SENSEX 30', shortLabel: 'BSE Sensex', category: 'Benchmark & Sector Indices', description: 'BSE flagship 30 well-established companies', badge: 'SENSEX' },
  { id: 'POPULAR_INDICES', label: 'Popular Indices', shortLabel: 'Major Indices', category: 'Benchmark & Sector Indices', description: 'All major benchmark & sectoral market indices (^NSEI, ^NSEBANK, ^BSESN, etc.)', badge: 'INDICES' }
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
  const volumeRows = movers?.volumeShockers ?? [];

  // Active universe metadata
  const baseUniverseConfig = UNIVERSE_LIST.find(u => u.id === selectedUniverse) || UNIVERSE_LIST[0];
  const officialMembership = dataEvidence?.mode === 'real' && dataEvidence.membership?.source === 'https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv';
  const currentUniverseConfig = selectedUniverse === 'NIFTY_50' && officialMembership ? {...baseUniverseConfig,label:'NIFTY 50 (official constituent feed)',description:'Official NSE constituent feed retrieved '+dataEvidence?.membership?.observedAt+'. Historical research uses current constituents and has survivorship bias.'} : baseUniverseConfig;

  // Explain why the configured demo pool need not contain 50 stocks. Only
  // report a split when every evaluated instrument has a corresponding row.
  const demoNifty = selectedUniverse === 'NIFTY_50' && dataEvidence?.mode === 'demo';
  const indexCount = trends.filter(row => row.ticker.startsWith('^')).length;
  const equityCount = trends.length - indexCount;
  const poolBreakdown = demoNifty && !isStrategyView && marketEvaluated > 0 && trends.length === marketEvaluated
    ? ' · ' + equityCount + (equityCount === 1 ? ' stock' : ' stocks') +
      (indexCount ? ' + ' + indexCount + (indexCount === 1 ? ' index' : ' indices') : '')
    : '';
  const membershipNote = demoNifty
    ? { title: 'Demo pool' + poolBreakdown, detail: 'Not current NIFTY 50 membership.', compact: activeTab === 'movers' }
    : selectedUniverse === 'NIFTY_50' && dataEvidence?.mode === 'real' && !officialMembership
      ? { title: 'Configured pool', detail: 'Current NIFTY 50 membership is unverified.', compact: activeTab === 'movers' }
      : undefined;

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
  const query = trendSearchQuery.trim().toLowerCase();
  const sectorQuery = query.startsWith('sector:') ? query.slice(7).trim() : null;
  const filteredTrends = trends.filter(t => {
    if (sectorQuery !== null) {
      if (t.sector.trim().toLowerCase() !== sectorQuery) return false;
    } else if (query && ![t.ticker, t.name, t.sector].some(field => field.toLowerCase().includes(query))) {
      return false;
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

  const jumpToRanking = (section: VisitorScannerFocus) => {
    const target = resultsRegion.current?.querySelector<HTMLElement>('[data-scanner-section="' + section + '"]');
    target?.focus({preventScroll:true});
    target?.scrollIntoView?.({block:'start'});
  };
  const showTrendPage = (page: number) => {
    setTrendPage(page);
    const summary = resultsRegion.current?.querySelector<HTMLElement>('#trend-count');
    summary?.focus({ preventScroll:true });
    summary?.scrollIntoView?.({ block:'start' });
  };
  const searchSnapshot = (search: string) => {
    // Same market context: no new snapshot, scan or provider request.
    setVisitorModel(undefined);
    setVisitorFocus(null);
    setVisitorNotice('');
    setStagedRow(null);
    changeScope({ tab:'trends', search, trendFilter:'ALL', page:1 });
    requestAnimationFrame(() => {
      const input = resultsRegion.current?.querySelector<HTMLInputElement>('#snapshot-search');
      input?.focus({preventScroll:true});
      input?.scrollIntoView?.({block:'center'});
    });
  };

  return (
    <div ref={resultsRegion} className="insight-workspace scan-workspace">
      {visitorNotice && <p role="status" className="text-sm text-amber-300">{visitorNotice}</p>}
      {selectedRow && <section aria-label="Scanner row review" className="rounded-xl border border-amber-500/30 p-3 text-sm space-y-2">
        <p>{selectedRow.ticker} · Generated session {selectedRow.asOf}. Nothing has been run.</p>
        {onVisitorReviewRow ? <button type="button" onClick={reviewRow} className="rounded-md bg-amber-500/20 px-3 py-2">Continue to backtest review</button>
          : <p>Use the visible row to continue in the scanner.</p>}
        <button type="button" onClick={() => setStagedRow(null)} className="ml-2 underline">Dismiss scanner selection</button>
      </section>}
      {scannerError && <div role="alert" className="text-sm text-red-300">{scannerError}</div>}
      <div className="scanner-controls">
        {isolatedModel ? <p className="text-xs text-amber-300" role="status">{modelSymbol
          ? 'One fictional demo model. No market universe was loaded for this selection.'
          : 'Demo model unavailable outside explicit demo mode. No market request was started.'}</p>
          : <ScannerStatus data={dataEvidence} error={activeError} pending={activePending}
            membershipNote={membershipNote} strategyView={isStrategyView} cutoff={dataCutoff} officialMembership={officialMembership} onRetry={retryActiveView} />}

        <div className="scan-filters">
          <div className="scan-fields">
            <label htmlFor="scanner-universe">
              Stock universe
              <select id="scanner-universe" value={selectedUniverse}
                onChange={event => handleUniverseChange(event.target.value as MarketUniverseType)}>
                <optgroup label="Broad & Exchanges">
                  <option value="ALL">NSE + BSE</option>
                  <option value="NSE">NSE stocks</option>
                  <option value="BSE">BSE stocks</option>
                </optgroup>
                <optgroup label="Popular Benchmark Indices">
                  <option value="NIFTY_50" aria-label={officialMembership ? 'NIFTY 50 (official 50-member feed)' : undefined}>{officialMembership ? 'NIFTY 50 (NSE)' : demoNifty ? 'NIFTY 50 demo' : 'NIFTY 50 pool'}</option>
                  <option value="BANK_NIFTY">Bank NIFTY</option>
                  <option value="BSE_SENSEX">BSE SENSEX 30</option>
                  <option value="POPULAR_INDICES">Popular indices</option>
                </optgroup>
                <optgroup label="Sectoral Indices">
                  <option value="NIFTY_IT">NIFTY IT</option>
                  <option value="NIFTY_AUTO">NIFTY Auto</option>
                  <option value="NIFTY_PHARMA">NIFTY Pharma</option>
                  <option value="NIFTY_METAL">NIFTY Metal</option>
                  <option value="NIFTY_FMCG">NIFTY FMCG</option>
                </optgroup>
              </select>
            </label>
            <label>
              Trading session
              <select aria-label="Trading session" value={selectedDate} onChange={event => handleDateChange(event.target.value)}>
                <option value="">Latest cutoff</option>
                {selectedDate && !coveredTradingDates.some(day => day.date === selectedDate) &&
                  <option value={selectedDate}>{selectedDate} (custom)</option>}
                {coveredTradingDates.map(day => <option key={day.date} value={day.date}>{day.label}</option>)}
              </select>
            </label>
            <label>Custom cutoff
              <input type="date" aria-label="Custom cutoff date" value={selectedDate}
                max={coveredTradingDates[0]?.date || undefined}
                min={coveredTradingDates.at(-1)?.date || '2024-01-01'}
                onChange={event => handleDateChange(event.target.value)} />
            </label>
            <div className="scan-field-actions">
              <button type="button" disabled={!coveredTradingDates.length}
                onClick={() => setIsCalendarModalOpen(true)} title="Open full interactive trading session calendar">
                <Calendar size={16} aria-hidden="true" />
                {coveredTradingDates.length ? 'Calendar' : 'Calendar unavailable'}
              </button>
              {selectedDate && <button type="button" onClick={() => handleDateChange('')}>Reset to Latest</button>}
            </div>
          </div>
          <details className="scan-quick">
            <summary aria-label="Quick picks"><span>Quick </span>picks</summary>
            <div className="scan-picks">
              <div role="group" aria-label="Quick universe options">
                {UNIVERSE_LIST.map(universe =>
                  <button type="button" key={universe.id} title={universe.description}
                    aria-pressed={universe.id === selectedUniverse} onClick={() => handleUniverseChange(universe.id)}>
                    {universe.shortLabel}
                  </button>)}
              </div>
              {coveredTradingDates.length > 0 && <div role="group" aria-label="Recent sessions">
                {coveredTradingDates.slice(0, 5).map(day =>
                  <button type="button" key={day.date} onClick={() => handleDateChange(day.isLatest ? '' : day.date)}
                    aria-pressed={(!selectedDate && day.isLatest) || selectedDate === day.date}>
                    {day.date}{day.isLatest ? ' (Latest)' : ''}
                  </button>)}
              </div>}
            </div>
          </details>
        </div>
      </div>

      <div className="scan-layout">
        <ScannerViews current={activeTab} onSelect={setActiveTab}
          matchesLabel={isScanning ? 'pending' : scanError ? 'unavailable'
            : scanResult && scanResult.succeeded > 0 ? String(scanResult.matched) : 'not evaluated'} />
        <div className="scan-output">
          {activeTab === 'movers' && (
            <MoversBoard
              title={demoNifty ? 'Demo pool' + poolBreakdown : currentUniverseConfig.label}
              description={currentUniverseConfig.description}
              equities={selectedUniverse !== 'POPULAR_INDICES'}
              session={mixedSessions ? 'Mixed sessions: ' + dates.earliest + ' to ' + dates.latest
                : historicalSession ? 'Historical Session: ' + (movers?.formattedDate || movers?.asOfDate)
                : 'Session: ' + (movers?.formattedDate || movers?.asOfDate || 'Cutoff unavailable')}
              movers={movers} pending={activePending} evaluated={marketEvaluated}
              searchCount={trends.length} search={searchSnapshot} jump={jumpToRanking}
              empty={emptySide} launch={launchBacktest} />
          )}


          {activeTab === 'volume_52w' && (
            <VolumeRadar movers={movers} pending={isLoadingTrends} ranked={ranked} partial={!!partial}
              launch={launchBacktest} jump={jumpToRanking} />
          )}

      {['option_chain', 'volume_profile', 'gtt_bracket', 'basis_spreads'].includes(activeTab) && !latestModelsAvailable && !isolatedModel && <div role="status" className="text-xs text-amber-300">{dataEvidence?.mode === 'real' ? 'These fictional models are available only in demo mode.' : selectedDate ? 'These latest-only models do not support the selected historical cutoff.' : 'A current demo snapshot is required for this model.'}</div>}
      {/* TAB 3: DERIVATIVES OPEN INTEREST & PCR SENTIMENT */}
      {activeTab === 'derivatives_oi' && (
        <div className="space-y-4">
          <p className="scan-model-note">Open interest and PCR are model-only, not observed derivatives data. Select a row to backtest the draft on that stock.</p>
          <div className="scan-oi grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Long Build Up */}
            <div className="bg-[#161619] border border-emerald-500/30 rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-400 flex items-center gap-1">
                  <TrendingUp className="w-3.5 h-3.5" /> Long Build-Up
                </span>
                <span className="text-[10px] font-mono text-neutral-400">Price ▲ | OI ▲</span>
              </div>
              <p className="text-[10px] text-neutral-400">Rising price and open interest</p>
              <div className="space-y-1.5 pt-1">
                {movers?.derivativesBuildup.longBuildup.slice(0, 4).map(s => (
                  <button type="button" aria-label={"Backtest " + s.ticker + " through " + s.date}
                    key={`long_buildup_${s.id}_${s.ticker}`}
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="p-2 bg-[#141417] rounded-lg border border-[rgba(236,236,237,0.08)] hover:border-emerald-500/40 cursor-pointer flex justify-between text-xs"
                  >
                    <span className="font-bold text-white">{s.ticker}</span>
                    <span className="text-emerald-400 font-mono font-semibold">+{s.changePercent}% (OI +{s.oiChangePercent}%)</span>
                  </button>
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
              <p className="text-[10px] text-neutral-400">Rising price, falling open interest</p>
              <div className="space-y-1.5 pt-1">
                {movers?.derivativesBuildup.shortCovering.slice(0, 4).map(s => (
                  <button type="button" aria-label={"Backtest " + s.ticker + " through " + s.date}
                    key={`short_covering_${s.id}_${s.ticker}`}
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="p-2 bg-[#141417] rounded-lg border border-[rgba(236,236,237,0.08)] hover:border-cyan-500/40 cursor-pointer flex justify-between text-xs"
                  >
                    <span className="font-bold text-white">{s.ticker}</span>
                    <span className="text-cyan-400 font-mono font-semibold">+{s.changePercent}% (OI {s.oiChangePercent}%)</span>
                  </button>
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
              <p className="text-[10px] text-neutral-400">Falling price, rising open interest</p>
              <div className="space-y-1.5 pt-1">
                {movers?.derivativesBuildup.shortBuildup.slice(0, 4).map(s => (
                  <button type="button" aria-label={"Backtest " + s.ticker + " through " + s.date}
                    key={`short_buildup_${s.id}_${s.ticker}`}
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="p-2 bg-[#141417] rounded-lg border border-[rgba(236,236,237,0.08)] hover:border-rose-500/40 cursor-pointer flex justify-between text-xs"
                  >
                    <span className="font-bold text-white">{s.ticker}</span>
                    <span className="text-rose-400 font-mono font-semibold">{s.changePercent}% (OI +{s.oiChangePercent}%)</span>
                  </button>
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
              <p className="text-[10px] text-neutral-400">Falling price and open interest</p>
              <div className="space-y-1.5 pt-1">
                {movers?.derivativesBuildup.longUnwinding.slice(0, 4).map(s => (
                  <button type="button" aria-label={"Backtest " + s.ticker + " through " + s.date}
                    key={`long_unwind_${s.id}_${s.ticker}`}
                    onClick={() => launchBacktest(s.id, s.date)}
                    className="p-2 bg-[#141417] rounded-lg border border-[rgba(236,236,237,0.08)] hover:border-amber-500/40 cursor-pointer flex justify-between text-xs"
                  >
                    <span className="font-bold text-white">{s.ticker}</span>
                    <span className="text-amber-400 font-mono font-semibold">{s.changePercent}% (OI {s.oiChangePercent}%)</span>
                  </button>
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

          {!!movers?.sectorHeatmap.length && <SectorHeatmap sectors={movers.sectorHeatmap}
            search={trends.length ? searchSnapshot : undefined} />}
        </div>
      )}

      {/* TAB 5: TECHNICAL REGIMES */}
      {activeTab === 'trends' && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-neutral-400 px-1">
            <div tabIndex={-1} id="trend-count" className="flex items-center gap-2 flex-wrap">
              <span role="status">
                Showing <strong className="text-white">{filteredTrends.length}</strong> results in {currentUniverseConfig.shortLabel}
              </span>
              {filteredTrends.length > TREND_ITEMS_PER_PAGE && (
                <select className="scan-trend-page" aria-label="Trend results page" value={currentPageSafe}
                  onChange={event => setTrendPage(Number(event.target.value))}>
                  {Array.from({ length: totalTrendPages }, (_, index) => (
                    <option key={index + 1} value={index + 1}>Page {index + 1} of {totalTrendPages}</option>
                  ))}
                </select>
              )}
            </div>
            
            {/* Local signal filters */}
            <div className="scan-signal-filters">
              {(['ALL', 'BULLISH', 'OVERSOLD', 'BREAKOUT', 'GOLDEN_CROSS'] as const).map(f => (
                <button
                  key={f}
                  aria-pressed={trendFilter === f}
                  onClick={() => {
                    setTrendFilter(f);
                    setTrendPage(1);
                  }}
                >
                  {f === 'ALL' && 'All Regimes'}
                  {f === 'BULLISH' && 'Strong Bullish'}
                  {f === 'OVERSOLD' && 'RSI < 40 Dip'}
                  {f === 'BREAKOUT' && 'Breakout'}
                  {f === 'GOLDEN_CROSS' && 'Golden Cross'}
                </button>
              ))}
            </div>
          </div>

          {/* Search the evaluated subset only. */}
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-500" />
            <input
              type="text"
              id="snapshot-search" aria-label="Search evaluated symbols, companies or sectors"
              value={trendSearchQuery}
              onChange={e => {
                setTrendSearchQuery(e.target.value);
                setTrendPage(1);
              }}
              maxLength={100}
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

          {sectorQuery !== null && <p className="scan-sector-hint">
            Exact sector match. Clear the search to see other sectors.
          </p>}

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
              <TrendList stocks={paginatedTrends} launch={launchBacktest} />

              {/* Pagination Controls */}
              {totalTrendPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-[#161619]/80 border border-[rgba(236,236,237,0.08)] rounded-xl text-xs text-neutral-400">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => showTrendPage(Math.max(1, currentPageSafe - 1))}
                      disabled={currentPageSafe <= 1}
                      className="px-3 py-1.5 rounded-lg bg-[#1d1d21] hover:bg-[#27272a] disabled:opacity-40 disabled:pointer-events-none text-white font-medium flex items-center gap-1 transition-all"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Previous</span>
                    </button>
                    <button
                      onClick={() => showTrendPage(Math.min(totalTrendPages, currentPageSafe + 1))}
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
          <p className="scan-strategy-name">Entry rules from <strong>{strategy.name}</strong></p>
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

        </div>
      </div>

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
