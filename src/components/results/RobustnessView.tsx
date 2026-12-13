import React, { useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, Legend } from 'recharts';
import { ShieldCheck } from 'lucide-react';
import { formatCurrency, formatNumber } from '../../client/format';
import type { VisitorDiagnosticPanel } from '../../client/visitorAnalytics';
import type { RobustnessSuite, BacktestResponse, TrainTestSplitResult, MonteCarloResult, SensitivityHeatmapResult } from '../../shared/strategy/types';

interface Props { robustness?: RobustnessSuite; result?: BacktestResponse; onRunNewSimulation?: () => void; initialPanel?: VisitorDiagnosticPanel }
const card = 'rounded-xl border border-white/10 bg-[#151517] p-3';

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-neutral-400">{children}</p>;
}

function reasonText(reason?: string) {
  const reasons: Record<string, string> = {
    NO_TRADES: 'No eligible trades were recorded for this diagnostic.',
    INSUFFICIENT_WINDOW: 'The window is too short for independent train and test periods.',
    INSUFFICIENT_OR_INVALID_RETURNS: 'There are not enough valid daily equity returns to resample.',
    NONFINITE_BOOTSTRAP_PATH: 'Resampled equity exceeded the supported numeric range.',
  };
  return reason ? reasons[reason] ?? reason : 'No diagnostic measurements were reported.';
}

function MonteCarlo({ model }: { model: MonteCarloResult }) {
  const chart = model.percentileCurves.p50.map((p50, i) => ({
    step: i, p10: model.percentileCurves.p10[i], p50, p90: model.percentileCurves.p90[i],
  }));
  return <div className="space-y-4">
    <Note>{model.simulationsCount} simulated paths across {Math.max(0, chart.length - 1)} return intervals; seed {model.seed ?? 'not recorded'}. Each path samples daily net-equity returns with replacement. These historical scenarios ignore serial dependence and are not forecasts.</Note>
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {[
        ['10th percentile final equity', formatCurrency(model.p10TerminalEquity)],
        ['Median final equity', formatCurrency(model.p50TerminalEquity)],
        ['90th percentile final equity', formatCurrency(model.p90TerminalEquity)],
        ['Paths with drawdown ≥ 15%', formatNumber(model.probDrawdownOver15, 1, '%')],
      ].map(([label, value]) => <div key={label} className={card}><dt className="text-neutral-400">{label}</dt><dd className="font-mono font-bold">{value}</dd></div>)}
    </dl>
    <div className="h-64 w-full" role="group" aria-label="Simulated equity percentiles by step">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chart} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#dce1e7" />
          <XAxis dataKey="step" stroke="#526175" fontSize={10} minTickGap={30} />
          <YAxis domain={['auto', 'auto']} stroke="#526175" fontSize={10} tickFormatter={(v: number) => formatCurrency(v)} width={80} />
          <Tooltip labelFormatter={v => 'Step ' + v} formatter={v => formatCurrency(Number(v))} />
          <Legend />
          <Line type="linear" isAnimationActive={false} dataKey="p90" stroke="#3b61a5" dot={false} name="90th percentile" />
          <Line type="linear" isAnimationActive={false} dataKey="p50" stroke="#087760" dot={false} name="Median" />
          <Line type="linear" isAnimationActive={false} dataKey="p10" stroke="#b13246" dot={false} name="10th percentile" />
        </LineChart>
      </ResponsiveContainer>
    </div>
    <Note>The 10th and 90th percentiles are not worst- and best-case bounds.</Note>
  </div>;
}

function Holdout({ split }: { split: TrainTestSplitResult }) {
  return <div className="space-y-3">
    <Note>First test session: {split.splitDate || 'not recorded'}. The two windows start independently. {split.reason}</Note>
    <p>Overfitting risk: {split.overfittingRisk === 'UNAVAILABLE' ? 'Not classified' : split.overfittingRisk.toLowerCase()}.</p>
    <table className="w-full text-left">
      <caption className="sr-only">Chronological holdout comparison</caption>
      <thead><tr><th scope="col">Metric</th><th scope="col">Train (70%)</th><th scope="col">Test (30%)</th></tr></thead>
      <tbody>{([
        ['Closed trades', 'tradesCount', 0, ''], ['CAGR', 'cagr', 2, '%'], ['Sharpe ratio', 'sharpe', 2, ''],
        ['Win rate', 'winRate', 2, '%'], ['Max drawdown', 'maxDrawdown', 2, '%'], ['Profit factor', 'profitFactor', 2, ''],
      ] as const).map(([label, k, digits, unit]) => <tr key={k} className="border-t border-white/10">
        <th scope="row" className="py-2 font-normal text-neutral-400">{label}</th>
        <td>{formatNumber(split.trainMetrics[k], digits, unit)}</td><td>{formatNumber(split.testMetrics[k], digits, unit)}</td>
      </tr>)}</tbody>
    </table>
    <Note>Test / train CAGR: {formatNumber(split.cagrDecayRatio, 2, '×')}. Test / train Sharpe: {formatNumber(split.sharpeDecayRatio, 2, '×')}. N/A means the metric or ratio is undefined.</Note>
  </div>;
}

function Sensitivity({ grid }: { grid: SensitivityHeatmapResult }) {
  const isNetReturn = grid.metric === 'totalReturnPercent';
  const metricLabel = isNetReturn ? 'Net return (%)' : grid.metric || 'Metric not recorded';
  return <div className="space-y-3 overflow-x-auto">
    <Note>Rows: {grid.param1Name}. Columns: {grid.param2Name}. Each cell reruns the simulation with only those settings changed.</Note>
    <table className="w-full text-center">
      <caption className="py-2 text-left font-semibold">{metricLabel} by parameter setting</caption>
      <thead><tr><th scope="col">{grid.param1Name} / {grid.param2Name}</th>
        {grid.param2Values.map(v => <th key={v} scope="col" className="p-2">{Number(v.toPrecision(8))}</th>)}</tr></thead>
      <tbody>{grid.matrix.map((row, i) => <tr key={grid.param1Values[i]} className="border-t border-white/10">
        <th scope="row" className="p-2">{Number(grid.param1Values[i].toPrecision(8))}</th>
        {row.map(cell => <td key={cell.param2Value} className={cell.metricValue === null ? 'text-neutral-400' : cell.metricValue < 0 ? 'text-rose-300' : 'text-[#a8c7fa]'}>
          {formatNumber(cell.metricValue, 2, isNetReturn ? '%' : '')}{cell.metricValue === null && cell.reason && <small className="block">{cell.reason}</small>}
        </td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

export const RobustnessView: React.FC<Props> = ({ robustness, result, initialPanel = 'monteCarlo' }) => {
  const [panel, setPanel] = useState<VisitorDiagnosticPanel>(initialPanel);
  const suite = robustness ?? result?.robustness;
  if (!suite) return <Note>No robustness data available.</Note>;
  const selected = suite[panel];
  const unavailable = selected.status === 'unavailable' || (selected.status == null && (
    panel === 'monteCarlo' ? !suite.monteCarlo.simulationsCount :
      panel === 'trainTestSplit' ? !suite.trainTestSplit.splitDate : !suite.sensitivityHeatmap.matrix.length
  ));
  return <section aria-label="Backtest diagnostics" className="space-y-4 rounded-2xl border border-white/10 bg-[#171719] p-4 text-xs text-[#ececed] sm:p-6">
    <h3 className="flex items-center gap-2 text-base font-bold"><ShieldCheck aria-hidden="true" className="size-5 text-[#a8c7fa]" />Backtest diagnostics</h3>
    <div role="group" aria-label="Choose diagnostic" className="flex flex-wrap gap-2">
      {([['monteCarlo', 'Monte Carlo'], ['trainTestSplit', 'Train/test holdout'], ['sensitivityHeatmap', 'Sensitivity grid']] as const).map(([id, label]) =>
        <button type="button" key={id} aria-pressed={id === panel} onClick={() => setPanel(id)} className={'rounded-lg px-3 py-2 font-semibold ' + (id === panel ? 'bg-[#a8c7fa] text-[#101012]' : 'bg-[#242427] text-neutral-300')}>{label}</button>)}
    </div>
    {unavailable ? <p role="status" className={card}><strong>Diagnostic unavailable.</strong> {reasonText(selected.reason)}</p>
      : panel === 'monteCarlo' ? <MonteCarlo model={suite.monteCarlo} />
      : panel === 'trainTestSplit' ? <Holdout split={suite.trainTestSplit} />
      : <Sensitivity grid={suite.sensitivityHeatmap} />}
  </section>;
};
