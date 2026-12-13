import { expect,it,vi } from 'vitest';
import { executeDataTool } from '../../server/ai/marketDataTools';
import { journalItem } from '../../client/researchJournal';

it('preserves exact displayed dates and scope from generated ranking, trend, and price adapters without external requests',async()=>{
  const network=vi.fn(()=>{throw new Error('No network');});
  vi.stubGlobal('fetch',network);
  for(const [name,kind] of [['market_movers','Market movers'],['market_trends','Momentum'],['market_series','Daily bars']] as const){
    const date='2026-07-15';
    const receipt=await executeDataTool(name==='market_series'?{name,args:{ticker:'TCS',asOf:date,limit:3}}
      :{name,args:{date,universe:'NIFTY_50',rows:3}},{mode:'demo'});
    expect(receipt.status).toBe('ok');
    const item=journalItem('toolEvidence',JSON.stringify(receipt));
    expect(item).toMatchObject({kind,through:date,scope:name==='market_series'?'TCS':'NIFTY_50',source:'DETERMINISTIC_DEMO_V1'});
    if(name==='market_series')expect(item?.lines).toHaveLength(3);
    else expect(item?.detail).toContain('membership unverified');
  }
  expect(network).not.toHaveBeenCalled();
});
