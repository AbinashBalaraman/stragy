import { matchesMarketIntent } from './marketIntent';
import { defaultGeneratedCacheFixture } from '../backtest/demoCacheSnapshot';
import type { Request } from 'express';
import type { RuntimeConfig } from '../config';
import type { AppJobService } from '../app';
import { parseMarketToolCall, type MarketToolResult } from '../../shared/contracts/market-tools';
import { executeDataTool, type DataToolResult } from './marketDataTools';
import { describeJobTool, executeJobTool } from './marketJobTools';
import { openRouterConsent } from './consent';
import { planMarketTool } from './planMarketTool';

export function localMarketEnabled(config: RuntimeConfig, req: Request) {
  return process.env.STRAGY_LOCAL_TOOLS === '1' && !process.env.RENDER && !process.env.RENDER_EXTERNAL_URL
    && config.HOST === '127.0.0.1' && config.EXPOSURE_MODE !== 'public-research'
    && config.DATA_MODE === 'demo' && config.MARKET_PROVIDER === 'none' && config.STORAGE_MODE === 'ephemeral'
    && ['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
    && ['127.0.0.1:', 'localhost:'].some(host => req.get('host') === host + req.socket.localPort);
}

function describeData(result: DataToolResult): string {
  if (result.status !== 'ok') return result.message;
  const d = result.data;
  const rows = (key: string): Record<string, unknown>[] => Array.isArray(d[key]) ? d[key] as Record<string, unknown>[] : [];
  const names = (key: string, field = 'name') => rows(key).slice(0, 6).map(row => row[field]).join(', ') || 'None';
  switch (result.tool) {
    case 'market_status': {
      const lab=d.fixtureLab as import('../data/fixtureLab').FixtureLab['report'] | undefined;
      const storage=lab ? ' SQLite fixture ' + (lab.reused ? 'reopened' : 'created') + ': ' + lab.instruments +
        ' instruments, ' + lab.storedSessions + ' stored bars, ' + lab.archive.verifiedAppends + ' verified synthetic ZIP appends.' : '';
      return d.generatedInstruments + ' demo instruments · ' + d.generatedSessionsPerInstrument + ' sessions each. ' + d.firstDate + ' to ' + d.lastDate + '.' + storage + ' No live connection.';
    }
    case 'market_universes': return rows('universes').length + ' research universes. ' + rows('universes').map(row=>row.label).join(', ') + '.';
    case 'market_symbols': return d.returned + ' of ' + d.matched + ' matches. ' + rows('symbols').slice(0, 5).map(row => row.ticker + ' · ' + row.name + ' (#' + row.id + ')').join('; ');
    case 'market_strategy': return d.name ? String(d.name) + ' · template only, not applied.' : rows('templates').length + ' strategy templates. Not applied.\n' +
      rows('templates').map(item=>'• '+item.name+' · '+item.id).join('\n');
    case 'market_parse': return (d.method === 'local_rule' ? 'Rule: ' : 'Keyword suggestion: ') + names('candidates') + '. Nothing was applied.';
    case 'market_calendar': return d.requestedDate + (d.snapped ? ' resolves to the preceding available demo day, ' + d.resolvedDate : ' is in the generated calendar') + '. Not an exchange holiday check.';
    case 'market_movers':
    case 'market_trends': {
      const coverage = d.coverage as { evaluated: number; catalog: number };
      const basket = d.membership as { notice:string };
      return String(d.universe).replaceAll('_',' ') + ' · ' + basket.notice + ' ' + d.asOf + ' · ' + coverage.evaluated + '/' + coverage.catalog + ' evaluated. ' + (typeof d.scopeSummary === 'string' ? d.scopeSummary + ' ' : '') + (typeof d.breadthSummary === 'string' ? d.breadthSummary + ' ' : '') + (result.tool === 'market_movers'
        ? 'Gainers: ' + names('topGainers','ticker') + '. Losers: ' + names('topLosers','ticker')
        : 'Momentum leaders: ' + names('leaders','ticker') + '. Laggards: ' + names('laggards','ticker')) + '.'
        + (result.tool === 'market_trends' && rows('sectorHeatmap').length
          ? ' Sector breadth (up/down), first six groups: ' + rows('sectorHeatmap').slice(0,6).map(row=>row.sector+' '+row.advances+'/'+row.declines).join('; ')+'.'
          : '');
    }
    case 'market_series': return (d.instrument as {ticker:string}).ticker + ' · ' + d.returnedBars + ' of ' + d.matchedBars + ((d.cache as {hit?:boolean})?.hit ? ' cached demo bars. Latest displayed close: ' : ' generated bars. Latest displayed close: ') + Number(rows('bars').at(-1)?.close).toFixed(2) + '.';
    case 'market_quote': return 'Live quotes are unavailable.';
  }
}

const reject = (message: string) => ({status:'error' as const, message});
export async function runMarketCommand(input: {
  fixtureLab?:import('../data/fixtureLab').FixtureLab;
  request: string; trusted: boolean; signal?:AbortSignal; allowPlanning: boolean; key: string; jobs?: AppJobService;
}) {
  const cmd = input.request.trim();
  if (/\bsk-[a-zA-Z0-9_-]{8,}|\bBearer\s+\S+|\b(?:password|passphrase|api[_ -]?key)\s*[:=]/i.test(cmd))
    return reject('Remove credentials before asking a research question.');
  const direct = /^(market_[a-z0-9_]+)(?:\s+([\s\S]+))?$/i.exec(cmd);
  let parsed;
  if (direct) parsed = parseMarketToolCall(direct[1], direct[2] ?? '{}');
  else {
    if (/^market_/i.test(cmd)) return reject('Use an exact tool name followed by a JSON object.');
    if (!input.allowPlanning) return reject('Choose a direct tool, or unlock private AI in Request options for a plain-English market request.');
    const plan = await openRouterConsent.run('allowed', () => planMarketTool(cmd));
    if (!plan.ok) return reject(plan.error);
    parsed = parseMarketToolCall(plan.call.name, plan.call.arguments);
  }
  if (!parsed.success) return reject(parsed.error.message);
  if (input.signal?.aborted) return reject('Request cancelled before execution.');
  const call = parsed.data;
  if (!direct && !matchesMarketIntent(cmd,call)) {
    return reject('The proposed tool or its inputs did not match one explicit request. No job was started. Choose a research tool to edit the exact command.');
  }
  let result: MarketToolResult;
  let message: string;
  if (call.name === 'market_scan' || call.name === 'market_backtest') {
    if (!direct && /\b(?:not|no|never|without|won't|don['’]t|hold|pause|wait|stop|confirm|confirmation|cancel|unless|before|after\s+approval|preview|review|only\s+if|later|if|when)\b/i.test(cmd)) {
      return reject('This request has a condition or asks to wait. No job was started. Use one explicit tool command when ready.');
    }
    if (!input.trusted) return reject('Turn on “Run generated scans and backtests immediately” in Request options for this chat. No job was started.');
    const job = await executeJobTool(call, {demoEnabled:true, demoCache:input.fixtureLab?.fixture ?? defaultGeneratedCacheFixture(), signal:input.signal, jobs:input.jobs, idempotencyKey:input.key, waitMs:23000});
    message = describeJobTool(job);
    result = job;
  } else {
    const data = await executeDataTool(call, {mode:'demo',fixtureLab:input.fixtureLab});
    message = describeData(data);
    result = data;
  }
  if (result.tool !== call.name || (result.status === 'ok' && (!result.evidence || !['local','demo'].includes(result.evidence.mode)))) {
    return reject('The tool returned unverified results. Nothing is displayed.');
  }
  const out = {status:result.status, message, method:direct ? 'direct' : 'native', result};
  if (Buffer.byteLength(JSON.stringify(out)) > 512 * 1024) return reject('The result was too large. Use a smaller research window.');
  return out;
}
