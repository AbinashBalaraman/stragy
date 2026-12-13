import { checkedIntent, visitorIntent, blockConditionalJob } from '../../client/groundedRead';
import { isDeepStrictEqual } from 'node:util';
import type { MarketToolCall } from '../../shared/contracts/market-tools';

const normalized = (text:string) => text.trim().toLowerCase().replace(/\s+/g,' ');

/**
 * The native proposal is not authority to start a job. Independently derive
 * the entire task from the user text and require equality, including bounds.
 * No implicit conversion from a quote, a partial phrase or an unrelated query.
 * For richer inputs the user can select a direct, typed example from the menu.
 */
export function matchesMarketIntent(text:string, call:MarketToolCall):boolean {
  if(blockConditionalJob(text))return false;
  const typed=visitorIntent(text);
  if(typed && 'clarify' in typed)return false;
  const request=checkedIntent(typed);
  if(request)return request.name===call.name && isDeepStrictEqual(request.args,call.args);
  const sentence = normalized(text).replace(/[.!]$/, '').replace(/^please /,'');
  if (call.name !== 'market_scan' && call.name !== 'market_backtest') return false;
  if (call.name === 'market_backtest') {
    const match = /^(?:run (?:a )?)?backtest (?:the )?([a-z0-9_-]+)(?: template)? (?:on|for) ([\w&.-]+)(?: from (\d{4}-\d{2}-\d{2}))?(?: (?:through|until|to|ending) (\d{4}-\d{2}-\d{2}))?(?: with (\d+) simulations?)?$/.exec(sentence);
    if (!match) return false;
    const [,template,ticker,start,end,simulations] = match;
    const expected = {template,ticker,...(start?{start}:{}),...(end?{end}:{}),...(simulations?{simulations:Number(simulations)}:{})};
    return isDeepStrictEqual(expected,{...call.args,template:call.args.template?.toLowerCase(),ticker:call.args.ticker?.toLowerCase()});
  }
  const match = /^(?:run (?:a )?)?(?:screen|scan) ([a-z0-9_]+)(?: symbol ids? ([\d, ]+))? for (.+?)(?: (?:on|as of|through) (\d{4}-\d{2}-\d{2}))?(?: limit (\d+))?$/.exec(sentence);
  if (!match) return false;
  const [,universe,ids,query,date,limit]=match;
  if (ids && !/^\d+(?:\s*,\s*\d+)*$/.test(ids)) return false;
  const expected = {query,universe,...(ids?{symbolIds:ids.split(',').map(Number)}:{}),...(date?{date}:{}),...(limit?{limit:Number(limit)}:{})};
  return isDeepStrictEqual(expected,{...call.args,query:call.args.query && normalized(call.args.query),universe:call.args.universe?.toLowerCase()});
}
