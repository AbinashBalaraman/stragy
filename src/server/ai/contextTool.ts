import { ALL_SYMBOLS } from '../../shared/data/symbols';
import { z } from 'zod';
import type { ScreenContext } from '../../shared/contracts/research-chat';
import type { StrategyAST } from '../../shared/strategy/types';

export const CONTEXT_TOOL = 'get_research_context' as const;
export const contextToolRequest = {
  tools: [{type:'function',function:{
    name: CONTEXT_TOOL, description:'Read the current local research summary. No changes or network actions.',
    parameters:{type:'object',properties:{},additionalProperties:false},
  }}],
  tool_choice: {type:'function',function:{name:CONTEXT_TOOL}},
};

// Match exactly one argument-free tool request. Never evaluate model text,
// dynamically select a handler or return the local context to the provider.
const toolReply = z.object({
  choices: z.tuple([z.object({
    finish_reason:z.literal('tool_calls'),
    message:z.object({
      role:z.literal('assistant').optional(),
      content:z.literal('').nullish(), refusal:z.null().optional(), function_call:z.null().optional(),
      tool_calls:z.tuple([z.object({
        id:z.string().min(1).max(256), type:z.literal('function'), index:z.literal(0).optional(),
        function:z.object({name:z.literal(CONTEXT_TOOL),arguments:z.string().max(64).regex(/^\s*\{\s*\}\s*$/)}).strict(),
      }).strict()]),
    }),
  })]),
});
export const isContextCall = (raw: unknown) => toolReply.safeParse(raw).success;

export function readContext(workspace: StrategyAST, screen?: ScreenContext): string {
  const label = (id: number) => {
    const symbol = ALL_SYMBOLS.find(item => item.id === id);
    return '#' + id + (symbol ? ' (' + symbol.ticker + ')' : ' (unverified)');
  };
  const indicators = [...new Set(workspace.indicators.map(item=>item.type))].join(', ') || 'none';
  const lines = [
    'Workspace: instrument ' + label(workspace.universe.symbolId) + ' · ' + workspace.universe.timeframe + '. Indicators: ' + indicators + '.',
    screen ? 'Shared screen: Nifty 50' + (screen.asOf ? ' through ' + screen.asOf : '') +
      (screen.focusSymbolId ? ', focus ' + label(screen.focusSymbolId) : '') + '. This is a rule definition, not a confirmed match.'
      : 'No active screen was shared.',
    'Read only. No scan, backtest, strategy save or order was run.',
  ];
  return lines.join('\n');
}
