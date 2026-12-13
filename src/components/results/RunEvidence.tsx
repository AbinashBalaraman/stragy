import React, { useState } from 'react';
import type { BacktestResponse } from '../../shared/strategy/types';
import { evidenceCsv, makeRunEvidence, summarizeAccounting } from '../../client/runEvidence';
import { formatCurrency, formatNumber } from '../../client/format';

export function RunEvidence({ result }: { result: BacktestResponse }) {
  const [error, setError] = useState('');
  const summary = summarizeAccounting(result);
  function download(ext: 'json' | 'csv') {
    setError('');
    try { downloadRunEvidence(result,ext); }
    catch {
      setError('Could not export this run. The result must pass validation and accounting checks, and the browser must support local downloads. Your run is unchanged.');
    }
  }
  return <section aria-label="Run evidence" className="space-y-3 rounded-xl border border-white/10 bg-[#171719] p-4 text-sm">
    <h3 className="font-bold">Keep a record of this run</h3>
    <p className="text-neutral-400">Closed-trade net P&amp;L: {formatCurrency(summary.realizedNetPnl)}. Remaining marked P&amp;L: {formatCurrency(summary.markedRemainder)}. Open quantity: {formatNumber(summary.openQuantity, 4)}.</p>
    <p className="text-xs text-neutral-400">JSON includes this run’s strategy, source, evaluation window, diagnostics, fills and fees. CSV lists closed trades and their units. Both are local downloads, not a rerun or an export of raw provider prices.</p>
    <div className="flex flex-wrap gap-2">{(['json','csv'] as const).map(ext =>
      <button key={ext} type="button" onClick={() => download(ext)} className="rounded-lg border border-white/20 px-3 py-1.5">{ext === 'json' ? 'Download run JSON' : 'Download trades CSV'}</button>)}</div>
    {error && <p role="alert" className="text-amber-300">{error}</p>}
  </section>;
}

export function downloadRunEvidence(result: BacktestResponse, ext: 'json' | 'csv') {
    let url: string | undefined, a: HTMLAnchorElement | undefined;
    try {
      const evidence = makeRunEvidence(result);
      const data = ext === 'json' ? JSON.stringify(evidence, null, 2) + '\n' : evidenceCsv(evidence);
      url = URL.createObjectURL(new Blob([data], { type: ext === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }));
      a = document.createElement('a'); a.href = url; a.download = 'stragy-' + result.backtestId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) + '.' + ext;
      document.body.append(a); a.click();
    } finally {
      a?.remove();
      const objectUrl = url;
      if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
  }
