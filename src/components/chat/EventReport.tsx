import React from 'react';
import {basisTitle,type EventReport} from '../../shared/chartEvents';

export function EventReportCard({data,date}:{data:EventReport;date:string}){
  return <div aria-label="Event simulation evidence" className="space-y-2 rounded-xl border border-sky-200/20 p-3 text-xs leading-5 text-neutral-200">
    <div className="flex flex-wrap justify-between gap-1 font-semibold text-sky-100">
      <span>{basisTitle[data.basis]}</span>
      <span>Roster v{data.version} · released {data.knownAt}</span>
    </div>
    <div>Prices through {date} · Known through {data.asKnownOn}</div>
    <p>Roster in force from {data.effectiveFrom}. Each history follows one ID, even if its symbol changes.</p>
    <ul className="divide-y divide-white/10">
      {data.members.map(m=><li className="py-1" key={m.symbolId}>
        <span className="font-mono text-neutral-50">{m.ticker} · ID {m.symbolId}</span>
        {m.startTicker!==m.ticker&&<span className="ml-1 text-amber-200">formerly {m.startTicker}</span>}
        {m.status==='unavailable'&&<p className="text-amber-200">Excluded · missing {m.missingDates.join(', ')}</p>}
        {m.actions.map(a=><p key={a.eventId} className="text-sky-200">
          {a.kind==='split'?a.newShares+' for '+a.oldShares+' split':'Cash '+a.cash+' · prior raw close '+a.priorClose}
          {' · ex '+a.exDate+' · known '+a.knownAt+' · prior prices × '+a.factor.toFixed(6)}
        </p>)}
        {m.delayedPrices.map(p=><p className="text-amber-100" key={p.date}>Close for {p.date} updated {p.knownAt}</p>)}
      </li>)}
    </ul>
  </div>;
}
