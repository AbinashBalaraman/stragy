import React from 'react';
import {
  Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from 'recharts';
import { formatCurrency, formatNumber } from '../../client/format';

export interface PlotPoint {
  date: string;
  primary: number;
  reference?: number | null;
  entry?: number;
  exit?: number;
}
interface PlotProps {
  points: PlotPoint[];
  title: string;
  reference?: string;
  selected?: string;
  drawdown?: boolean;
  onSelect?: (date: string) => void;
  showFills?: boolean;
}

const tick = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });

export function SeriesPlot({ points, title, reference, selected, drawdown, onSelect, showFills }: PlotProps) {
  const tone = drawdown ? '#b13246' : '#067563';
  return <div className="run-plot" role="group" aria-label={title}>
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={points} margin={{ top: 8, right: 24, bottom: 0, left: 0 }}
        onClick={event => {
          const row = event?.activeTooltipIndex;
          if (row != null && points[Number(row)]) onSelect?.(points[Number(row)].date);
        }}>
        <CartesianGrid vertical={false} stroke="#e4e8ed" />
        <XAxis dataKey="date" fontSize={11} stroke="#526175" minTickGap={24}
          tickLine={false} axisLine={false} tickMargin={8} tickFormatter={date => points.length < 200 ? date.slice(5) : date.slice(0, 7)} />
        <YAxis fontSize={11} stroke="#526175" axisLine={false} tickLine={false} width={66}
          tickFormatter={value => drawdown ? tick.format(value) + '%' : '₹' + tick.format(value)}
          domain={drawdown ? [(low: number) => Math.min(-0.1, low), 0] : ['auto', 'auto']} />
        <Tooltip contentStyle={{ backgroundColor: '#fff', borderColor: '#cad2dc', borderRadius: 8, fontSize: 12, color: '#142338' }}
          formatter={value => drawdown ? formatNumber(Number(value), 2, '%') : formatCurrency(Number(value))}
          isAnimationActive={false} />
        {reference && <Line type="linear" dataKey="reference" name={reference}
          stroke="#586c96" strokeDasharray="5 3" strokeWidth={1.7} dot={points.length === 1} isAnimationActive={false} />}
        {drawdown
          ? <Area type="linear" dataKey="primary" name={title} stroke={tone} fill="#fbe5e9" strokeWidth={1.8}
            dot={points.length === 1} isAnimationActive={false} />
          : <Line type="linear" dataKey="primary" name={title} stroke={tone} strokeWidth={2}
            dot={points.length === 1} isAnimationActive={false} />}
        {showFills && <>
          <Line dataKey="entry" name="Entry" stroke="#184ca4" strokeOpacity={0} activeDot={false} isAnimationActive={false}
            dot={({ cx, cy, index }) => cx != null && cy != null && points[index]?.entry != null
              ? <circle key={'entry:' + index} data-mark="entry" cx={cx} cy={cy} r={3.3} fill="#184ca4" stroke="#fff" strokeWidth={.8} /> : null} />
          <Line dataKey="exit" name="Exit" stroke="#bf411f" strokeOpacity={0} activeDot={false} isAnimationActive={false}
            dot={({ cx, cy, index }) => cx != null && cy != null && points[index]?.exit != null
              ? <path key={'exit:' + index} data-mark="exit" d="M0 -4 L4 0 0 4 -4 0Z" transform={'translate(' + cx + ',' + cy + ')'}
                fill="#bf411f" stroke="#fff" strokeWidth={.8} /> : null} />
        </>}
        {selected && <ReferenceLine x={selected} stroke="#c34420" strokeDasharray="4 3" strokeWidth={1.5} />}
      </ComposedChart>
    </ResponsiveContainer>
  </div>;
}
