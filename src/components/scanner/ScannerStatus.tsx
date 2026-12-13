import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { MarketSnapshotResult, ScanResult } from '../../client/api';

export type Snapshot = MarketSnapshotResult | ScanResult;

/** Price provenance is separate from model-only derivatives and universe membership. */
function priceDataLabel(data: unknown): string {
  if (!data || typeof data !== 'object') return 'Price source not yet reported';
  const result = data as { mode?: string; provenance?: { mode?: string } | { mode?: string }[]; matches?: { provenance?: { mode?: string } }[]; sourceCoverage?: Record<string, number>; dataSource?: string; coverage?: { succeeded?: number }; succeeded?: number };
  if ((result.coverage?.succeeded ?? result.succeeded) === 0) return 'Price data unavailable: no evaluated coverage';
  const modes = new Set<string>();
  if (result.mode) modes.add(result.mode);
  const provenance = Array.isArray(result.provenance) ? result.provenance : result.provenance ? [result.provenance] : [];
  for (const item of [...provenance, ...(result.matches || []).map(match => match.provenance)]) if (item?.mode) modes.add(item.mode);
  for (const [source, count] of Object.entries(result.sourceCoverage || {})) if (count > 0 && (source === 'real' || source === 'demo')) modes.add(source);
  if (modes.has('real') && modes.has('demo')) return 'Mixed observed and demo OHLCV · not live';
  if (modes.has('demo')) return 'Demo OHLCV · not observed market prices';
  if (modes.has('real')) return 'Observed OHLCV · not a live tick feed';
  if (/demo/i.test(result.dataSource || '')) return 'Demo OHLCV · not observed market prices';
  return 'Price source not reported; observed coverage unverified';
}

function describeSources(sources?: Record<string, number>) {
  const names: Record<string, string> = {
    DETERMINISTIC_DEMO_V1: 'Generated demo data',
    YAHOO_PUBLIC_CHART: 'Yahoo daily data',
    demo: 'Generated demo data',
    real: 'Observed daily data',
  };
  return Object.entries(sources ?? {}).filter(([, count]) => count > 0)
    .map(([source, count]) => (names[source] ?? source.replaceAll('_', ' ')) + ' (' + count + ')')
    .join(', ') || 'No evaluated data';
}

const reasons: Record<string, string> = {
  PROVIDER_HTTP: 'Price provider rejected requests',
  PROVIDER_TIMEOUT: 'Price request timed out',
  PROVIDER_UNAVAILABLE: 'Price provider unavailable',
  PROVIDER_BUSY: 'Too many requests in progress',
  OUT_OF_COVERAGE: 'Selected date outside available history',
  INSUFFICIENT_HISTORY: 'Too little history for this analysis',
  IDENTITY_UNVERIFIED: 'Instrument could not be verified',
  INVALID_BARS: 'Price validation failed',
};

function describeErrors(errors: Snapshot['errors']) {
  const counts = new Map<string, number>();
  for (const { code } of errors) {
    const reason = Object.hasOwn(reasons, code) ? reasons[code] : 'Other evaluation error';
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return Array.from(counts, ([reason, count]) => reason + ' (' + count + ')').join(' · ');
}

function RetryButton({ pending, label, retryAt, onRetry }: {
  pending: boolean; label: string; retryAt?: number; onRetry: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  const remaining = retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0;
  useEffect(() => {
    if (!retryAt || now >= retryAt) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(1000, Math.max(1, retryAt - Date.now())));
    return () => clearTimeout(timer);
  }, [retryAt, now]);
  const countdown = remaining < 60 ? remaining + 's' : Math.ceil(remaining / 60) + ' min';
  return <button type="button" onClick={onRetry} disabled={pending || !!remaining} className="scanner-retry">
    <RefreshCw size={15} aria-hidden="true" className={pending ? 'animate-spin' : ''} />
    {pending ? 'Loading…' : label}{remaining > 0 && ' in ' + countdown}
  </button>;
}

interface Props {
  data: Snapshot | null;
  pending: boolean;
  error: string;
  strategyView: boolean;
  cutoff: string;
  officialMembership: boolean;
  onRetry: () => void;
  membershipNote?: { title: string; detail: string; compact: boolean };
}

export function ScannerStatus({ data, error, pending, strategyView, cutoff, officialMembership, onRetry, membershipNote }: Props) {
  const counts = data && ('coverage' in data ? data.coverage : data);
  const missing = !!counts && counts.succeeded < counts.requested;
  const none = !!counts && !counts.succeeded;
  const retry = !!error || missing || none;
  const task = strategyView ? 'strategy scan' : 'market snapshot';
  const dates = data?.observationDates;
  const issue = data?.retryAt ? 'The price provider limited requests.'
    : data?.errors.length ? describeErrors(data.errors) : '';
  return <section aria-label="Snapshot coverage" className="scanner-status">
    <div className="scanner-heading">
      <div>
        <h1>{strategyView ? 'Strategy matches' : 'Market scanner'}</h1>
        <span className={dates && dates.earliest === dates.latest && dates.latest === cutoff ? 'scan-same-session' : undefined}>Session: {cutoff || 'Cutoff unavailable'}</span>
      </div>
      <RetryButton key={data?.retryAt} pending={pending} onRetry={onRetry} retryAt={data?.retryAt}
        label={retry ? 'Retry ' + task : 'Reload snapshot'} />
    </div>
    {pending && <p role="status">Loading {task}…</p>}
    {error && <p role="alert" className="scanner-notice">{error}</p>}
    {data && counts && <>
      <div role="status" className={missing || none ? 'scanner-notice' : 'scanner-coverage'}>
        {(missing || none) && <strong>{none
          ? strategyView ? 'No symbols evaluated. Matches are unknown.' : 'No prices available. Rankings are unavailable.'
          : 'Partial coverage. Results include only the symbols evaluated.'}</strong>}
        <p>{'coverage' in data
          ? 'Coverage: ' + counts.succeeded + ' of ' + counts.requested + ' evaluated; ' + counts.unavailable + ' unavailable.'
          : 'Evaluated: ' + data.succeeded + '; unavailable: ' + data.unavailable + '; failed: ' + data.failed + '. Requested: ' + data.requested + '.'}</p>
        {issue && <p>{issue}</p>}
        {officialMembership && <p>NSE constituent list retrieved for {data.membership?.requested} stocks.</p>}
      </div>
      {dates && <p className="scanner-dates">
        {describeSources(data.sourceCoverage)} · {data.mode === 'demo' ? 'Generated sessions' : data.mode === 'real' ? 'Observed sessions' : 'Sessions'}: {dates.earliest === dates.latest ? dates.latest : dates.earliest + ' to ' + dates.latest}
        {dates.staleSymbols > 0 && <strong> · {dates.staleSymbols} stale</strong>}
      </p>}
      <details>
        <summary>Data sources and limits</summary>
        <p>{priceDataLabel(data)}. Derivatives/OI/PCR and related model fields are model-only.</p>
        {!dates && !none && <p>{describeSources(data.sourceCoverage)}</p>}
        {!officialMembership && <p>Universe membership is unverified unless explicitly reported.</p>}
        {data.membership && <p>Membership source: {data.membership.source} · {data.membership.observedAt} · {data.membership.freshness}</p>}
        <p>Today’s constituents may differ from the historical list, which can bias results.</p>
      </details>
      {membershipNote && <p className={'scan-membership' + (membershipNote.compact ? ' scan-membership-compact' : '')}>
        <strong>{membershipNote.title}</strong> {membershipNote.detail}
      </p>}
    </>}
  </section>;
}
