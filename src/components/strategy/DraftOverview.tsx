import React from 'react';
import { ArrowDownRight, ArrowUpRight, PencilLine, ShieldCheck } from 'lucide-react';
import type { StrategyAST } from '../../shared/strategy/types';
import { renderRuleInPlainLanguage } from '../../shared/strategy/renderPlainLanguage';

const showPercent = (value: number) => Number((100 * value).toFixed(4)) + '%';
const distance = (value: number, unit: string) => {
  switch (unit) {
    case 'percent': return value + '%';
    case 'atr': return value + ' × ATR';
    case 'rr': return value + ' × stop distance';
    default: return value + ' points';
  }
};

export function DraftOverview({ strategy, valid, jump }: {
  strategy: StrategyAST;
  valid: boolean;
  jump: (key: string) => void;
}) {
  const { risk, costs, rules, indicators } = strategy;
  const { stopLoss, takeProfit, trailingStop, positionSizing } = risk;
  const sizing = positionSizing.type === 'fixedQty' ? positionSizing.quantity + ' units'
    : positionSizing.type === 'fixedRisk' ? showPercent(positionSizing.riskPerTrade ?? 0) + ' cash risk'
    : showPercent(positionSizing.fraction ?? 0) + ' of cash';
  const scale = valid && stopLoss.type === 'percent' && takeProfit?.type === 'percent'
    ? stopLoss.value / (stopLoss.value + takeProfit.value) * 100 : null;
  return <section className="draft-overview" aria-label="Strategy preview">
    <div className="draft-preview-head">
      <h2>Strategy preview</h2>
      <span>{valid ? 'Draft' : 'Check inputs'}</span>
    </div>
    {!valid ? <p role="status">Fix the highlighted inputs to see a reliable rule summary.</p> : <>
      {(['entry', 'exit'] as const).map(group =>
        <div className="draft-rule-block" key={group} data-rule={group}>
          <button type="button" onClick={() => jump(group)} aria-label={'Edit ' + group + ' rules'}>
            {group === 'entry' ? <ArrowUpRight size={16} aria-hidden="true"/> : <ArrowDownRight size={16} aria-hidden="true"/>}
            {group === 'entry' ? 'Entry' : 'Exit'}
            {rules[group].length > 1 && <span>All {rules[group].length} rules</span>}
            <PencilLine size={14} aria-hidden="true"/>
          </button>
          {rules[group].length ? <ul>{rules[group].map((rule, i) =>
            <li key={i}>{renderRuleInPlainLanguage(rule, indicators)}</li>
          )}</ul> : <p>No {group} conditions configured.</p>}
        </div>)}
      <div className="draft-risk">
        <button type="button" onClick={() => jump('risk')} aria-label="Edit risk and sizing">
          <ShieldCheck size={16} aria-hidden="true" /> Risk settings <PencilLine size={14} aria-hidden="true"/>
        </button>
        <div className="draft-bounds">
          <span>Stop <b>{distance(stopLoss.value, stopLoss.type)}</b></span>
          <span>Target <b>{takeProfit ? distance(takeProfit.value, takeProfit.type) : 'Off'}</b></span>
        </div>
        {scale !== null && <div className="draft-scale" aria-hidden="true">
          <span style={{ width: scale + '%' }} />
        </div>}
        <dl>
          <div><dt>Position size</dt><dd>{sizing}</dd></div>
          <div><dt>Trailing stop</dt><dd>{trailingStop ? distance(trailingStop.value, trailingStop.type) : 'Off'}</dd></div>
          <div><dt>Drawdown cutoff</dt><dd>{risk.maxDrawdownCutoff == null ? 'Off' : risk.maxDrawdownCutoff + '%'}</dd></div>
        </dl>
      </div>
      <button type="button" className="draft-costs" onClick={() => jump('costs')} aria-label="Edit cost assumptions">
        <span>Per fill: ₹{costs.brokerageFlat} brokerage, {costs.slippageBps} bps slippage. {costs.applyIndianTaxes ? 'Illustrative taxes included.' : 'Taxes excluded.'}</span>
        <PencilLine size={14} aria-hidden="true"/>
      </button>
    </>}
  </section>;
}
