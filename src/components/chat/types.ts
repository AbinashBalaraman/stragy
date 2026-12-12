import type { StrategyAST, SymbolMeta } from '../../shared/strategy/types';

export type ReviewSource = 'screen' | 'draft' | 'workspace';

/** A frozen, explicitly reviewed candidate. Preparing it never applies or runs anything. */
export interface BacktestReview {
  id: string;
  strategy: StrategyAST;
  symbol: SymbolMeta;
  asOf?: string;
  sourceLabel: string;
  generated?: boolean;
  sourceType: ReviewSource;
  /** Builder stock at review time, described separately from the strategy name. */
  builderNote?: string;
  assumptions: string[];
  originSnapshot: string;
  /** Canonical reviewed strategy content, frozen at review preparation. */
  strategySignature: string;
}
