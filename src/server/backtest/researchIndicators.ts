import type { OHLCVBar } from '../../shared/strategy/types';

type Series = readonly (number | null)[];
const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

/** Index of each extreme in the trailing closed window. Equal prices prefer the newer bar.
 * The queue uses a moving head, not repeated scans or shifting a JavaScript array. */
function trailingExtrema(values: Series, width: number, preferMax: boolean) {
  const indices = new Int32Array(values.length);
  const result: (number | null)[] = Array(values.length).fill(null);
  let first = 0;
  let end = 0;
  for (let i = 0; i < values.length; i++) {
    const current = values[i];
    while (first < end && indices[first] < i - width + 1) first++;
    if (finite(current)) {
      while (first < end) {
        const previous = values[indices[end - 1]]!;
        if (preferMax ? current < previous : current > previous) break;
        end--;
      }
      indices[end++] = i;
    }
    if (first < end) result[i] = indices[first];
  }
  return result;
}

/** Basic RSI signal: require a complete window of valid RSI values, including bar t. */
export function rsiSignalAverage(values: Series, width: number): (number | null)[] {
  let sum = 0;
  let count = 0;
  return values.map((value, index) => {
    if (finite(value)) { sum += value; count++; }
    const expired = values[index - width];
    if (finite(expired)) { sum -= expired; count--; }
    return count === width ? sum / width : null;
  });
}

/** Project fading RSI resistance from past data, not from the crossing bar.
 * t chooses the most recent maximum from [t-maxSpan, t-minSpan], inclusive.
 * At least one check point from [anchor+5, t-2] is required; choose the
 * upper envelope (highest projected value), then reject flat or rising envelopes. */
export function projectFallingRsi(values: Series, limits: {minSpan:number; maxSpan:number; anchorMin:number}): (number | null)[] {
  const {minSpan, maxSpan, anchorMin} = limits;
  const maxima = trailingExtrema(values, maxSpan - minSpan + 1, true);
  return values.map((_, t) => {
    const anchor = maxima[t - minSpan];
    if (anchor === null || anchor === undefined) return null;
    const peak = values[anchor]!;
    if (peak < anchorMin) return null;
    const horizon = t - anchor;
    let projection = -Infinity;
    for (let lag = 5; lag < horizon - 1; lag++) {
      const resistance = values[anchor + lag];
      if (!finite(resistance)) continue;
      if (resistance >= peak) return null;
      // Project each supportable ray to t directly; the maximum keeps all
      // historical check points at or below the proposed resistance line.
      projection = Math.max(projection, peak + (resistance - peak) * (horizon / lag));
    }
    return finite(projection) ? projection : null;
  });
}

export function pctAboveWindowLow(bars: OHLCVBar[], width: number): (number | null)[] {
  const lows = bars.map(bar => bar.low);
  const minima = trailingExtrema(lows, width, false);
  return bars.map((bar, i) => {
    const at = minima[i];
    if (at === null || i + 1 < width || lows[at] <= 0) return null;
    const value = ((bar.close - lows[at]) / lows[at]) * 100;
    return finite(value) ? value : null;
  });
}

export function pctCloseChange(bars: OHLCVBar[], distance: number): (number | null)[] {
  return bars.map((bar, i) => {
    const base = bars[i - distance]?.close;
    if (!finite(base) || base <= 0) return null;
    const value = (bar.close / base - 1) * 100;
    return finite(value) ? value : null;
  });
}

export function priorBarExtreme(bars: OHLCVBar[], width: number, side: 'high' | 'low'): (number | null)[] {
  const prices = bars.map(bar => bar[side]);
  const extremes = trailingExtrema(prices, width, side === 'high');
  return prices.map((_, i) => {
    const at = extremes[i - 1];
    return i >= width && at !== null && at !== undefined ? prices[at] : null;
  });
}
