import React, { useState } from 'react';
import type { VisitorTradeFilter } from '../../client/visitorAnalytics';
import { netTradeReturnPct } from '../../client/runEvidence';
import { formatNumber } from '../../client/format';
import { TradeRecord, SymbolMeta } from '../../shared/strategy/types';
import { ArrowUpRight, ArrowDownRight } from 'lucide-react';

interface TradeLogTableProps {
  trades: TradeRecord[];
  symbol?: SymbolMeta;
  initialFilter?: VisitorTradeFilter;
  initialPage?: number;
}

export const TradeLogTable: React.FC<TradeLogTableProps> = ({ trades, initialFilter = 'ALL', initialPage = 1 }) => {
  const [filter, setFilter] = useState<VisitorTradeFilter>(initialFilter);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [visitorPaging, setVisitorPaging] = useState(initialPage > 1);
  const goToPage = (page: number) => { setVisitorPaging(false); setCurrentPage(page); };
  const chooseFilter = (value: VisitorTradeFilter) => { setFilter(value); goToPage(1); };
  const pageSize = 10;

  const filteredTrades = trades.filter(t => {
    if (filter === 'WINS') return t.netPnl > 0;
    if (filter === 'LOSSES') return t.netPnl < 0;
    if (filter === 'FLAT') return t.netPnl === 0;
    return true;
  });

  const totalPages = Math.ceil(filteredTrades.length / pageSize) || 1;
  const unavailablePage = visitorPaging && currentPage > totalPages;
  const page = unavailablePage ? 1 : Math.min(currentPage, totalPages);
  const paginatedTrades = filteredTrades.slice((page - 1) * pageSize, page * pageSize);

  const getExitReasonBadge = (reason: TradeRecord['exitReason']) => {
    switch (reason) {
      case 'TAKE_PROFIT':
        return <span className="px-2 py-0.5 rounded bg-[#a8c7fa]/10 text-[#a8c7fa] border border-[#a8c7fa]/20 text-[10px] font-bold">Target Hit</span>;
      case 'STOP_LOSS':
        return <span className="px-2 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/20 text-[10px] font-bold">Stop Loss</span>;
      case 'TRAILING_STOP':
        return <span className="px-2 py-0.5 rounded bg-[#a8c7fa]/10 text-[#a8c7fa] border border-[#a8c7fa]/20 text-[10px] font-bold">Trailing Stop</span>;
      case 'MAX_DRAWDOWN':
        return <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20 text-[10px] font-bold">Drawdown Cutoff</span>;
      case 'RULE_EXIT':
        return <span className="px-2 py-0.5 rounded bg-purple-500/10 text-purple-400 border border-purple-500/20 text-[10px] font-bold">Rule Trigger</span>;
      default:
        return <span className="px-2 py-0.5 rounded bg-[#1e1e21] text-neutral-400 text-[10px]">End of Period</span>;
    }
  };

  return (
    <div className="run-trades p-4 sm:p-6 bg-[#171719] border border-[rgba(236,236,237,0.08)] rounded-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(236,236,237,0.08)] pb-3.5">
        <div>
          <h3 className="font-syne font-bold text-sm text-[#ececed]">Trade Execution Log & Journal</h3>
          <p className="text-[11px] text-[rgba(236,236,237,0.5)]">Total {trades.length} Executed Trade Cycles (Next-Bar Open Execution)</p>
        </div>

        <div role="group" aria-label="Trade outcomes" className="run-outcomes flex items-center gap-1.5 bg-[#1e1e21] p-1 rounded-xl border border-[rgba(236,236,237,0.08)] text-xs">
          <button
            type="button"
            aria-pressed={filter === 'ALL'}
            onClick={() => chooseFilter('ALL')}
            className={`px-3 py-1 rounded-lg font-semibold transition-all ${filter === 'ALL' ? 'bg-[#a8c7fa] text-[#101012] font-bold shadow-sm' : 'text-neutral-400 hover:text-white'}`}
          >
            All ({trades.length})
          </button>
          <button
            type="button"
            aria-pressed={filter === 'WINS'}
            onClick={() => chooseFilter('WINS')}
            className={`px-3 py-1 rounded-lg font-semibold transition-all ${filter === 'WINS' ? 'bg-[#a8c7fa] text-[#101012] font-bold shadow-sm' : 'text-neutral-400 hover:text-white'}`}
          >
            Wins ({trades.filter(t => t.netPnl > 0).length})
          </button>
          <button
            type="button"
            aria-pressed={filter === 'LOSSES'}
            onClick={() => chooseFilter('LOSSES')}
            className={`px-3 py-1 rounded-lg font-semibold transition-all ${filter === 'LOSSES' ? 'bg-rose-500 text-white font-bold shadow-sm' : 'text-neutral-400 hover:text-white'}`}
          >
            Losses ({trades.filter(t => t.netPnl < 0).length})
          </button>
          <button type="button" aria-pressed={filter === 'FLAT'} onClick={() => chooseFilter('FLAT')} className="rounded px-3 py-1 text-neutral-300">Flat ({trades.filter(t => t.netPnl === 0).length})</button>
        </div>
      </div>

      {unavailablePage && <p role="status" className="text-xs text-amber-200">Page {currentPage} is not available for this filter. Showing page 1 of {totalPages}.</p>}
      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left" aria-label="Closed trade details">
          <thead className="bg-[#151517] text-[rgba(236,236,237,0.5)] font-semibold text-[11px] uppercase tracking-wider">
            <tr>
              <th className="p-3">ID</th>
              <th className="p-3">Entry Date / Price</th>
              <th className="p-3">Exit Date / Price</th>
              <th className="p-3">Qty</th>
              <th className="p-3">Holding</th>
              <th className="p-3">Exit Reason</th>
              <th className="p-3 text-right">Net P&amp;L (₹ / % of entry notional)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[rgba(236,236,237,0.06)]">
            {paginatedTrades.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-6 text-center text-neutral-500">
                  No trades match the selected filter.
                </td>
              </tr>
            ) : (
              paginatedTrades.map(t => {
                const isWin = t.netPnl > 0, flat = t.netPnl === 0;
                return (
                  <tr key={t.id} className="run-trade-row">
                    <td data-column="Trade" className="p-3 font-mono text-neutral-400 font-semibold">{t.id}</td>
                    <td data-column="Entry" className="p-3">
                      <div className="font-mono text-[#ececed]">₹{t.entryPrice?.toFixed(2)}</div>
                      <div className="text-[10px] text-neutral-500">{t.entryDate}</div>
                    </td>
                    <td data-column="Exit" className="p-3">
                      <div className="font-mono text-[#ececed]">₹{t.exitPrice?.toFixed(2)}</div>
                      <div className="text-[10px] text-neutral-500">{t.exitDate}</div>
                    </td>
                    <td data-column="Quantity" className="p-3 font-mono text-[#ececed]">{t.quantity}</td>
                    <td data-column="Holding" className="p-3 text-neutral-400 font-mono">{t.holdingDays}d</td>
                    <td data-column="Exit reason" className="p-3">{getExitReasonBadge(t.exitReason)}</td>
                    <td data-column="Net P&L" className="p-3 text-right">
                      <div className={`font-mono font-bold flex items-center justify-end gap-0.5 ${flat ? 'text-neutral-300' : isWin ? 'text-[#a8c7fa]' : 'text-rose-400'}`}>
                        {flat ? null : isWin ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                        <span>{isWin ? '+' : ''}₹{t.netPnl?.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>
                      </div>
                      <div className={`text-[10px] font-mono ${flat ? 'text-neutral-300' : isWin ? 'text-[#a8c7fa]/80' : 'text-rose-400/80'}`}>
                        {isWin ? '+' : ''}{formatNumber(netTradeReturnPct(t), 2, '%')}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-3 border-t border-[rgba(236,236,237,0.08)] text-xs text-neutral-400">
          <span>Page {page} of {totalPages}</span>
          <div className="flex gap-1.5">
            <button
              disabled={page <= 1}
              onClick={() => goToPage(page - 1)}
              className="px-3 py-1 rounded bg-[#1e1e21] disabled:opacity-40 text-[#ececed]"
            >
              Previous
            </button>
            <button
              disabled={page >= totalPages}
              onClick={() => goToPage(page + 1)}
              className="px-3 py-1 rounded bg-[#1e1e21] disabled:opacity-40 text-[#ececed]"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
