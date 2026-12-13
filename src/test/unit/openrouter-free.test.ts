import { describe, it, expect, vi } from 'vitest';
import { OPENROUTER_CATALOG, OPENROUTER_FREE_MODEL as model, OPENROUTER_FREE_PINS, isOpenRouterFreePin, matchesFreeCatalog } from '../../server/ai/openRouterFree';
import { callProvider, resolveAIConfig } from '../../server/ai/provider';

const row = { id: model, pricing: { prompt: '0', completion: '0' }, expiration_date: null,
  endpoints: ['/api/v1/chat/completions'], supported_parameters: ['max_tokens','temperature','response_format'] };
const cfg = resolveAIConfig({ AI_PROVIDER: 'openrouter', AI_MODEL: model, OPENROUTER_API_KEY: 'test-only', AI_COST_POLICY: 'free-only' });
const req = { system: 'test', user: 'test', json: true };
const budget = { tryConsume: () => true };

describe('OpenRouter pinned free variant', () => {
  it('checks the public catalog on each call, then sends one capped request without fallback', async () => {
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.redirect).toBe('error');
      if (url === OPENROUTER_CATALOG) {
        expect(init.headers).toEqual({Accept: 'application/json'});
        expect(init.method).toBe('GET');
        return Response.json({data: [row]});
      }
      expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(init.method).toBe('POST');
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({model, provider:{allow_fallbacks:false,require_parameters:true,max_price:{prompt:0,completion:0,request:0}}});
      expect(body).not.toHaveProperty('models');
      return Response.json({choices: [{message:{content:'mock reply'}}]});
    });
    for (let i=0; i<2; i++) expect(await callProvider(cfg,req,{fetch,budget})).toMatchObject({ok:true,text:'mock reply'});
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it('rejects missing, ambiguous, unpriced, expired and modified records before sending prompts', async () => {
    for (const data of [[], [row,row], [{...row,id:model.slice(0,-5)}], [{...row,pricing:{prompt:'0'}}],
      [{...row,pricing:{...row.pricing,completion:'0.1'}}], [{...row,pricing:{...row.pricing,request:'0.1'}}],
      [{...row,pricing:{prompt:0,completion:null}}], [{...row,tiered_pricing:[]}], [{...row,expiration_date:'2026-01-01'}],
      [{...row,endpoints:[]}], [{...row,supported_parameters:[]}]]) {
      const fetch=vi.fn(async()=>Response.json({data}));
      expect(await callProvider(cfg,req,{fetch,budget})).toMatchObject({ok:false,code:'cost_not_approved'});
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
  it('blocks oversized, non-JSON and failed catalog responses', async () => {
    for (const response of [new Response('x'), Response.json({data:[row], extra:'x'.repeat(2**21)}), Response.json({data:[row]},{status:429})]) {
      const fetch=vi.fn(async()=>response);
      expect(await callProvider(cfg,req,{fetch,budget})).toMatchObject({ok:false,code:'cost_not_approved'});
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
  it('does not contact unpinned routes even with a free suffix',async()=>{
    const fetch=vi.fn();
    for (const id of ['openrouter/free', 'other/alias:free',model.slice(0,-5)]) {
      const other=resolveAIConfig({AI_PROVIDER:'openrouter',AI_MODEL:id,OPENROUTER_API_KEY:'fixture',AI_COST_POLICY:'free-only'});
      expect(await callProvider(other,req,{fetch,budget})).toMatchObject({ok:false,code:'cost_not_approved'});
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Muse Ember explicit free variant', () => {
  const id = 'meta/muse-ember-1.1:free';
  const muse = {...row,id,canonical_slug:'meta/muse-ember-1.1-20261208',supported_parameters:[...row.supported_parameters,'reasoning'],
    reasoning:{mandatory:true,supported_efforts:['minimal','low','max']}};
  const config=resolveAIConfig({AI_PROVIDER:'openrouter',AI_MODEL:id,OPENROUTER_API_KEY:'fixture',AI_COST_POLICY:'free-only'});
  it('selects Muse explicitly with bounded reasoning, no tool grants and no fallback',async()=>{
    const fetch=vi.fn(async (url:string,init:RequestInit)=> {
      if(url===OPENROUTER_CATALOG)return Response.json({data:[row,muse]});
      const payload=JSON.parse(String(init.body));
      expect(payload).toMatchObject({model:id,reasoning:{effort:'minimal',exclude:true},provider:{allow_fallbacks:false,max_price:{prompt:0,completion:0,request:0}}});
      expect(payload.models).toBeUndefined();
      expect(payload.tools).toBeUndefined();
      return Response.json({choices:[{finish_reason:'stop',message:{content:'mock output',reasoning:'hidden'}}]});
    });
    expect(await callProvider(config,req,{fetch,budget})).toMatchObject({ok:true,text:'mock output',model:id});
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('rejects retired, ambiguous, paid or incompatible Muse even when Gemma is free',async()=>{
    for(const entries of [[],[muse,muse],[{...muse,pricing:{prompt:'0.1',completion:'0'}}],[{...muse,canonical_slug:'other'}],
      [{...muse,supported_parameters:row.supported_parameters}],[{...muse,reasoning:{mandatory:true,supported_efforts:['max']}}]]) {
      const fetch=vi.fn(async()=>Response.json({data:[row,...entries]}));
      expect(await callProvider(config,req,{fetch,budget})).toMatchObject({ok:false,code:'cost_not_approved'});
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
  it('does not use truncated output or unexpected tool requests',async()=>{
    for(const choice of [{finish_reason:'length',message:{content:'incomplete'}},{finish_reason:'tool_calls',message:{content:'unexpected',tool_calls:[{}]}}]){
      const fetch=vi.fn(async(url:string)=>Response.json(url===OPENROUTER_CATALOG?{data:[muse]}:{choices:[choice]}));
      expect(await callProvider(config,req,{fetch,budget})).toMatchObject({ok:false,code:'invalid_response'});
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });
});

describe('OpenRouter rate limits',()=>{
  const limited = (value?:string) => new Response('private upstream body', {status:429,headers:value ? {'Retry-After':value} : {}});
  it.each([['1','in 1 second.'],['45','in 45 seconds.'],['86400','in 86400 seconds.'],
    ['0','manually later.'],['86401','manually later.'],['-2','manually later.'],['9.5','manually later.'],
    ['1, 2','manually later.'],['untrusted text','manually later.'],['','manually later.']])('shows only a bounded manual hint for %s',async(value,hint)=>{
    const fetch=vi.fn(async(url:string)=>url===OPENROUTER_CATALOG?Response.json({data:[row]}):limited(value));
    const result=await callProvider(cfg,req,{fetch,budget});
    expect(result).toMatchObject({ok:false,code:'http_error',status:429,message:expect.stringContaining(hint)});
    expect(JSON.stringify(result)).toContain('OpenRouter is rate-limited (HTTP 429)');
    expect(JSON.stringify(result)).not.toMatch(/private upstream|untrusted text|test-only/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('computes seconds from a valid HTTP date and never retries',async()=>{
    const instant = Date.UTC(2026,0,1);
    const now=vi.spyOn(Date,'now').mockReturnValue(instant);
    try {
      const fetch=vi.fn(async(url:string)=>url===OPENROUTER_CATALOG?Response.json({data:[row]}):limited(new Date(instant+90000).toUTCString()));
      expect(await callProvider(cfg,req,{fetch,budget})).toMatchObject({status:429,message:expect.stringContaining('90 seconds')});
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { now.mockRestore(); }
  });
  it('fails closed on catalog throttling without sending a completion',async()=>{
    const fetch=vi.fn(async()=>limited('30'));
    expect(await callProvider(cfg,req,{fetch,budget})).toMatchObject({code:'cost_not_approved',status:429,message:expect.stringContaining('30 seconds')});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('ignores embedded 429 error bodies even when the transport returned 200',async()=>{
    const fetch=vi.fn(async(url:string)=>url===OPENROUTER_CATALOG?Response.json({data:[row]}):Response.json({error:{code:429,message:'private upstream body'}}));
    const result=await callProvider(cfg,req,{fetch,budget});
    expect(result).toMatchObject({status:429,message:expect.stringContaining('manually later')});
    expect(JSON.stringify(result)).not.toContain('private upstream');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('approved OpenRouter free pins', () => {
  const base = {
    pricing: { prompt: '0', completion: '0' }, expiration_date: null,
    endpoints: ['/api/v1/chat/completions'],
    supported_parameters: ['max_tokens','temperature','response_format','tools','tool_choice'],
  };
  for (const pin of OPENROUTER_FREE_PINS) {
    const row = {
      ...base, id: pin.id,
      ...(pin.canonicalSlug ? { canonical_slug: pin.canonicalSlug } : {}),
      ...(pin.minimalReasoning ? {
        reasoning: { mandatory: true, supported_efforts: ['minimal','low','high','max'] },
        supported_parameters: [...base.supported_parameters, 'reasoning'],
      } : {}),
    };
    it(`accepts ${pin.id} while its catalog record is zero-priced`, () => {
      expect(matchesFreeCatalog({ data: [row] }, pin.id, true)).toBe(true);
    });
    it(`refuses ${pin.id} once any price appears`, () => {
      const priced = { ...row, pricing: { prompt: '0', completion: '0.0001' } };
      expect(matchesFreeCatalog({ data: [priced] }, pin.id, true)).toBe(false);
    });
    if (pin.canonicalSlug) {
      it(`refuses ${pin.id} under a different revision`, () => {
        expect(matchesFreeCatalog({ data: [{ ...row, canonical_slug: 'other/revision' }] }, pin.id, true)).toBe(false);
      });
    }
  }
  it('still refuses a free suffixed model that is not pinned', () => {
    const row = { ...base, id: 'other/alias:free' };
    expect(matchesFreeCatalog({ data: [row] }, 'other/alias:free', true)).toBe(false);
    expect(isOpenRouterFreePin('other/alias:free')).toBe(false);
  });
});
