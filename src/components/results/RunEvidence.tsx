import React, { useState } from 'react';
import { Download } from 'lucide-react';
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
  return <section aria-label="Run evidence" className="ix-download">
    <div>
      <h3>Keep a record of this run</h3>
      <p>Closed-trade net P&amp;L: {formatCurrency(summary.realizedNetPnl)}. Remaining marked P&amp;L: {formatCurrency(Math.abs(summary.markedRemainder) < .005 ? 0 : summary.markedRemainder)}. Open quantity: {formatNumber(summary.openQuantity, 4)}.</p>
      <p>JSON includes the strategy, source, window, diagnostics, fills and fees. CSV lists closed trades. Neither export includes raw prices or starts another run.</p>
    </div>
    <div className="run-actions">{(['json','csv'] as const).map(ext =>
      <button key={ext} type="button" onClick={() => download(ext)}>
        <Download size={15} aria-hidden="true" />{ext === 'json' ? 'Download run JSON' : 'Download trades CSV'}
      </button>)}</div>
    {error && <p role="alert">{error}</p>}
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
