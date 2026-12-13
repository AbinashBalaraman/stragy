import React, { useMemo } from 'react';
import { ArrowRight, LocateFixed } from 'lucide-react';
import type { BacktestResponse } from '../../shared/strategy/types';
import { entryCoverage } from '../../client/entryCoverage';

export function EntryChecks({ result, inspect, onOpenBuilder }: {
  result: BacktestResponse;
  inspect: (index: number) => void;
  onOpenBuilder?: () => void;
}) {
  const { rows, all, decisions } = useMemo(() => entryCoverage(result), [result]);
  const jump = (label: string, index: number) => (
    <button type="button" title="Inspect the decision date in the chart"
      aria-label={'Inspect last match for ' + label + ' on ' + result.bars[index].date} onClick={() => inspect(index)}>
      <LocateFixed size={14} aria-hidden="true"/>{result.bars[index].date}
    </button>
  );
  return <section aria-label="Entry rule check" className="entry-checks">
    <h3>Entry rule check</h3>
    {!rows.length ? <p>No entry rules in this run.</p> : <>
      <p>{all.complete ? <>All rules agreed on <strong>{all.matched} of {all.complete}</strong> fully observed sessions.</>
        : 'No complete sessions to check all rules together.'}</p>
      {all.last >= 0 && <div className="entry-last">Last agreement {jump('all entry rules', all.last)}</div>}
      <ol>
        {rows.map((row, index) => (
          <li key={index}>
            <div><span>{row.label}</span>
              <strong>{row.complete ? row.matched + ' / ' + row.complete : 'N/A'}</strong></div>
            {row.complete > 0 && <div className="entry-meter" aria-hidden="true">
              <span style={{ width: (100 * row.matched / row.complete) + '%' }} />
            </div>}
            {row.last >= 0 && <div className="entry-last">Last match {jump('rule ' + (index + 1), row.last)}</div>}
          </li>
        ))}
      </ol>
      <p className="entry-note">Matches / complete sessions. {decisions - all.complete} of {decisions} potential decision days lack inputs for at least one rule. The last close has no next open.</p>
      <details><summary>Why matches can differ from trades</summary>
        <p>This check uses only values in the displayed run. It skips incomplete lookbacks, missing indicators and crossovers without a prior value. Each rule has its own count of complete sessions.</p>
        <p>These are comparisons, not fills. The simulation also checks warm-up, existing positions, stops, funding and sizing. Earlier history outside this report may affect simulation decisions.</p>
      </details>
    </>}
    {!all.matched && onOpenBuilder && <div className="entry-review">
      <button className="ix-action" type="button" onClick={onOpenBuilder}>
        Review Builder entry rules <ArrowRight size={15} aria-hidden="true"/>
      </button>
      <p>Opens your current draft without replacing it.</p>
    </div>}
  </section>;
}
