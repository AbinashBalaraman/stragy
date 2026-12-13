import React, { useState } from 'react';
import { IndianCostBreakdown, CostModelConfig } from '../../shared/strategy/types';
import { Receipt } from 'lucide-react';
import { FinanceTooltip } from '../common/Tooltip';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const amount = (value: number) => inr.format(Math.abs(value) < .005 ? 0 : value);

interface IndianCostWaterfallProps {
  costs?: IndianCostBreakdown;
  config?: CostModelConfig;
  costBreakdown?: IndianCostBreakdown;
  grossPnl?: number;
  netPnl?: number;
  tradesCount?: number;
  tradeType?: 'DELIVERY' | 'INTRADAY';
  initialDetailsShown?: boolean;
}

export const IndianCostWaterfall: React.FC<IndianCostWaterfallProps> = ({
  costs,
  config,
  costBreakdown,
  grossPnl,
  netPnl,
  tradesCount,
  tradeType,
  initialDetailsShown = false
}) => {
  const [detailsShown, setDetailsShown] = useState(initialDetailsShown);
  const effectiveCosts = costs ?? costBreakdown;
  if (!effectiveCosts) return <p role="status">Fee details are unavailable for this run.</p>;
  // Compare the same fills. A rerun without fees could change position sizes.
  // Slippage is already in the execution prices, not another cash debit.
  const hasNet = typeof netPnl === 'number' && Number.isFinite(netPnl);
  const beforeFees = hasNet ? netPnl + effectiveCosts.totalCharges : grossPnl;

  const effectiveTradeType = config?.tradeType || tradeType || 'DELIVERY';
  const brokerageFlat = config?.brokerageFlat;
  const slippageBps = config?.slippageBps;

  const items = [
    {
      name: 'Securities Transaction Tax (STT)',
      amount: effectiveCosts.stt,
      rate: 'Illustrative schedule',
      tooltip: 'Statutory direct tax levied by Ministry of Finance on Indian exchange transactions.'
    },
    {
      name: 'GST (Goods & Services Tax)',
      amount: effectiveCosts.gst,
      rate: 'Illustrative schedule',
      tooltip: '18% tax applied on brokerage and transaction fees.'
    },
    {
      name: 'Exchange Transaction Fees',
      amount: effectiveCosts.exchangeTxnCharges,
      rate: 'Illustrative schedule',
      tooltip: 'NSE cash equity turnover charge.'
    },
    {
      name: 'SEBI Regulatory Charges',
      amount: effectiveCosts.sebiCharges,
      rate: 'Illustrative schedule',
      tooltip: 'Capital market regulatory fee.'
    },
    {
      name: 'State Stamp Duty',
      amount: effectiveCosts.stampDuty,
      rate: 'Illustrative schedule',
      tooltip: 'Indian Stamp Act duty on equity delivery buy orders.'
    },
    {
      name: 'Brokerage Charges',
      amount: effectiveCosts.brokerage,
      rate: brokerageFlat === undefined ? 'See run assumptions' : `₹${brokerageFlat} per fill`,
      tooltip: 'Flat discount brokerage fee across all executed entry and exit legs.'
    },
    {
      name: 'Embedded Slippage (Informational)',
      amount: effectiveCosts.slippage,
      rate: slippageBps === undefined ? 'Already in fills' : `${slippageBps} bps in fills`,
      tooltip: 'Already included in execution prices and gross P&L. Not an additional cash debit.'
    }
  ];

  return (
    <div className="run-costs p-4 sm:p-6 bg-[#161619] border border-[rgba(236,236,237,0.08)] rounded-2xl space-y-4">
      <div className="flex items-center justify-between border-b border-[rgba(236,236,237,0.08)] pb-3.5">
        <div className="flex items-center gap-2.5">
          <Receipt className="w-5 h-5 text-[#00ffa3]" />
          <div>
            <h3 className="font-syne font-bold text-sm text-[#ececed]">Illustrative Fee Breakdown (Unverified)</h3>
            <p className="text-[11px] text-[rgba(236,236,237,0.5)]">
              Turnover: {amount(effectiveCosts.turnover)} · {effectiveTradeType}
              {tradesCount !== undefined && ' · ' + tradesCount + ' closed trades'}
            </p>
          </div>
        </div>

      </div>

      <dl className="run-fee-impact" aria-label="Effect of cash fees">
        <div><dt>P&amp;L before cash fees</dt><dd>{beforeFees != null ? amount(beforeFees) : 'N/A'}</dd></div>
        <div><dt>Cash-Debited Fees</dt><dd>{amount(-effectiveCosts.totalCharges)}</dd></div>
        <div><dt>Net P&amp;L</dt><dd>{hasNet ? amount(netPnl) : 'N/A'}</dd></div>
      </dl>
      <p className="text-xs text-neutral-400">Same fills throughout. Slippage is already in the execution prices. Displayed amounts are rounded to two decimals.</p>
      <p className="text-xs text-amber-300">Rates are not certified. DP and broker-specific charges are excluded.</p>
      <button type="button" aria-expanded={detailsShown}
        className="text-xs underline text-[#a8c7fa]"
        onClick={() => setDetailsShown(shown => !shown)}>{detailsShown ? 'Hide' : 'Show'} fee explanations</button>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {items.map((item, idx) => (
          <div key={idx} className="p-3 bg-[#141417] border border-[rgba(236,236,237,0.08)] rounded-xl space-y-1">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span className="font-medium flex items-center gap-1">
                {item.name}
                <FinanceTooltip content={item.tooltip} />
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="font-mono text-sm font-bold text-[#ececed]">
                {amount(item.amount)}
              </span>
              <span className="text-[10px] text-neutral-500 font-mono">{item.rate}</span>
            </div>
            {detailsShown && <p className="text-xs text-neutral-400">{item.tooltip}</p>}
          </div>
        ))}
      </div>
    </div>
  );
};
