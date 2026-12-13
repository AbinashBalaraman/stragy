// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GttBracketCalculator } from '../../components/scanner/GttBracketCalculator';
import { MarketScannerView } from '../../components/scanner/MarketScannerView';
import { requestMarketSnapshot, requestScan } from '../../client/api';
import { DEFAULT_VISITOR_SCANNER_SCOPE, type VisitorScannerScope, type VisitorScannerSelection, visitorScanner } from '../../client/visitorScanner';
import { getOptionChainData, getVolumeProfileAndVWAP, calculateGttBracketOrder } from '../../server/data/smartApi';
import { getSymbolByTicker } from '../../shared/data/symbols';
import { strategy as fixture } from '../fixtures/research';

vi.mock('../../client/api', () => ({requestMarketSnapshot:vi.fn(),requestScan:vi.fn()}));
const market = vi.mocked(requestMarketSnapshot), scan = vi.mocked(requestScan);
const strategy = fixture(), backtest = vi.fn();
const stock = (ticker:string) => getSymbolByTicker(ticker)!;
const command = (text:string) => {
  const result = visitorScanner(text);
  if (!result || !('selection' in result)) throw new Error('Invalid fixture command: '+text);
  return result.selection;
};
const option = (ticker:string) => 'Show demo option chain for '+ticker+' in Scanner';
const profile = (ticker:string) => 'Select '+ticker+' for demo volume profile in Scanner';
const gtt = (ticker:string) => 'Select '+ticker+' for demo GTT calculator in Scanner';
const renderView = (text:string|VisitorScannerSelection, allowed=true, scope?:VisitorScannerScope) => <MarketScannerView
  strategy={strategy} onSelectStockAndBacktest={backtest} visitorDemoMode={allowed} visitorInitialScope={scope}
  visitorSelection={typeof text === 'string' ? command(text) : text} />;
const json = (data: unknown) => ({ok:true,json:async () => data}) as Response;
const reply = async (location: string, init: RequestInit) => {
  const url = new URL(location,'http://localhost');
  const key = url.searchParams.get('symbolId');
  if (url.pathname === '/api/derivatives/option-chain' && key && /^[1-9]\d*$/.test(key) && !init.method) {
    return json({success:true,mode:'demo',model:true,...getOptionChainData(Number(key))});
  }
  if (url.pathname === '/api/market/volume-profile' && key && !init.method) {
    return json({success:true,mode:'demo',model:true,...getVolumeProfileAndVWAP(Number(key))});
  }
  if (url.pathname === '/api/orders/gtt-bracket' && init.method === 'POST' && typeof init.body === 'string') {
    const {symbolId,action,capitalAllocated,riskPct,rewardRatio,trailPct} = JSON.parse(init.body);
    return json({success:true,mode:'demo',...calculateGttBracketOrder(symbolId,action,capitalAllocated,riskPct,rewardRatio,trailPct)});
  }
  throw new Error('Unexpected network destination or method.');
};
const network = vi.fn(reply);
beforeEach(() => {
  vi.clearAllMocks();
  network.mockImplementation(reply);
  vi.stubGlobal('fetch',network);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  expect(market).not.toHaveBeenCalled();
  expect(scan).not.toHaveBeenCalled();
  expect(backtest).not.toHaveBeenCalled();
});

describe('chat-selected single-symbol fictional scanner models', () => {
  const fill = 'Prefill demo GTT calculator for TCS in Scanner with capital 80000, risk 1.2%, reward 2.5R, trail 0.6%';
  const refreshOption = 'Refresh demo option chain for TCS in Scanner';
  const refreshProfile = 'Refresh demo volume profile for INFY in Scanner';
  const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve,350)); }); };

  it.each([
    [option('TCS'),refreshOption,'Fictional Expiry','/api/derivatives/option-chain?symbolId=11'],
    [profile('INFY'),refreshProfile,'Demo Spot Price','/api/market/volume-profile?symbolId='+stock('INFY').id],
  ])('refreshes only the same explicit ticker, drops stale success, then retries once on a new request: %s', async (show,refresh,heading,url) => {
    const {rerender} = render(renderView(show));
    await screen.findByText(heading);
    network.mockResolvedValueOnce({ok:false,status:503} as Response);
    const action = command(refresh);
    rerender(renderView(action));
    expect(screen.queryByText(heading)).toBeNull();
    expect((await screen.findByRole('alert')).textContent).toContain('503');
    expect(network.mock.calls[0][1].signal?.aborted).toBe(true);
    rerender(renderView(action));
    rerender(renderView(refresh));
    await screen.findByText(heading);
    rerender(renderView(show));
    await act(async () => { await new Promise(resolve => setTimeout(resolve,25)); });
    expect(network.mock.calls.map(call=>[call[0],call[1].method])).toEqual([[url,undefined],[url,undefined],[url,undefined]]);
  });

  it('prefills exact visible inputs, preserves side, and invalidates each preview on edit or repeated selection', async () => {
    const {rerender,container} = render(renderView(gtt('TCS')));
    fireEvent.click(screen.getByRole('button',{name:'SHORT / SELL'}));
    rerender(renderView(fill));
    expect(screen.getByRole('button',{name:'SHORT / SELL',pressed:true})).toBeTruthy();
    const fields = ['symbol','capital','risk','reward','trail'].map(id=>container.querySelector<HTMLInputElement>('#gtt-'+id)!);
    expect(fields.map(field=>field.value)).toEqual([String(stock('TCS').id),'80000','1.2','2.5','0.6']);
    await settle();
    expect(network).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Calculate hypothetical preview'}));
    await screen.findByText('Calculated Risk-Reward Matrix');
    expect(network).toHaveBeenCalledTimes(1);
    expect(network.mock.calls[0][0]).toBe('/api/orders/gtt-bracket');
    expect(network.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(String(network.mock.calls[0][1].body))).toEqual({
      symbolId:stock('TCS').id,action:'SELL',capitalAllocated:80000,riskPct:1.2,rewardRatio:2.5,trailPct:0.6,
    });
    rerender(renderView(fill));
    expect(screen.queryByText('Calculated Risk-Reward Matrix')).toBeNull();
    expect(screen.queryByRole('button',{name:'Copy preview with warnings'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Calculate hypothetical preview'}));
    fireEvent.change(fields[1],{target:{value:'75000'}});
    expect(screen.getByRole('button',{name:'Calculate hypothetical preview'})).toBeTruthy();
    await settle();
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('does not enable an automatic preview on remounting ordinary controls in the same panel', async () => {
    const symbol = {ticker:'TCS',symbolId:stock('TCS').id};
    const inputs = {capitalAllocated:80000,riskPct:1.2,rewardRatio:2.5,trailPct:0.6};
    const {rerender} = render(<GttBracketCalculator visitorSymbol={symbol} visitorPrefill={inputs} />);
    rerender(<GttBracketCalculator />);
    await settle();
    expect(screen.getByRole('button',{name:'Calculate hypothetical preview'})).toBeTruthy();
    expect(network).not.toHaveBeenCalled();
  });

  it('fails closed on forged model fields, non-demo mode, or historical cutoffs', async () => {
    const modelSymbol = {ticker:'TCS',symbolId:stock('TCS').id};
    const modelPrefill = {capitalAllocated:80000,riskPct:1.2,rewardRatio:2.5,trailPct:0.6};
    const bad: VisitorScannerSelection[] = [
      {kind:'view',tab:'option_chain',modelRefresh:true},
      {kind:'view',tab:'gtt_bracket',modelPrefill},
      {kind:'view',tab:'gtt_bracket',modelSymbol,modelPrefill:{...modelPrefill,riskPct:1.25}},
      {kind:'view',tab:'option_chain',modelSymbol,modelPrefill},
      {kind:'view',tab:'gtt_bracket',modelSymbol,modelRefresh:true},
      {kind:'view',tab:'volume_profile',modelSymbol,modelRefresh:true,modelPrefill},
      {kind:'view',tab:'volume_profile',modelSymbol,modelRefresh:true,date:'2026-07-15'},
    ];
    for (const view of [
      ...bad.map(action => renderView(action)),
      ...[fill,refreshOption,refreshProfile].flatMap(text=>[
        renderView(text,false),renderView(text,true,{...DEFAULT_VISITOR_SCANNER_SCOPE,date:'2026-07-15'}),
      ]),
    ]) {
      const {unmount} = render(view);
      expect(screen.getByText(/no data was requested/i)).toBeTruthy();
      expect(screen.queryByLabelText('Model symbol')).toBeNull();
      expect(screen.queryByLabelText('Target Stock')).toBeNull();
      unmount();
    }
    expect(network).not.toHaveBeenCalled();
  });
  it('loads only the exact option-chain ticker, reuses it and aborts when replaced', async () => {
    let finish!: (data: Response) => void;
    network.mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
    const {rerender} = render(renderView(option('TCS')));
    expect((screen.getByLabelText('Model symbol') as HTMLSelectElement).value).toBe('TCS');
    await waitFor(() => expect(network).toHaveBeenCalledTimes(1));
    expect(network.mock.calls[0][0]).toBe('/api/derivatives/option-chain?symbolId=11');
    expect(network.mock.calls[0][1]).toMatchObject({mode:'same-origin',redirect:'error'});
    rerender(renderView(option('TCS')));
    expect(network).toHaveBeenCalledTimes(1);
    rerender(renderView(option('INFY')));
    expect((screen.getByLabelText('Model symbol') as HTMLSelectElement).value).toBe('INFY');
    await screen.findByText('Fictional Expiry');
    expect(network.mock.calls.map(call=>call[0])).toEqual([
      '/api/derivatives/option-chain?symbolId=11','/api/derivatives/option-chain?symbolId=12']);
    expect(network.mock.calls[0][1].signal?.aborted).toBe(true);
    await act(async () => { finish(await reply(...network.mock.calls[0])); });
    expect((screen.getByLabelText('Model symbol') as HTMLSelectElement).value).toBe('INFY');
    expect(screen.getByText(/Model as-of 2026-09-30/)).toBeTruthy();
  });

  it('loads only the exact volume profile, never a default symbol or backtest', async () => {
    render(renderView(profile('INFY')));
    expect((screen.getByLabelText('Model symbol') as HTMLSelectElement).value).toBe(String(stock('INFY').id));
    await screen.findByText('Demo Spot Price');
    expect(network.mock.calls.map(call=>call[0])).toEqual(['/api/market/volume-profile?symbolId='+stock('INFY').id]);
    expect(screen.queryByRole('button',{name:/run backtest/i})).toBeNull();
  });

  it('prefills GTT target only, requires a separate manual hypothetical preview, and clears it for a new selection', async () => {
    const {rerender} = render(renderView(gtt('RELIANCE')));
    expect((screen.getByLabelText('Target Stock') as HTMLSelectElement).value).toBe(String(stock('RELIANCE').id));
    expect((screen.getByLabelText('Capital Allocated (₹)') as HTMLInputElement).value).toBe('100000');
    expect(screen.getByRole('button',{name:'LONG / BUY',pressed:true})).toBeTruthy();
    await act(async () => { await new Promise(resolve => setTimeout(resolve,350)); });
    expect(network).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Calculate hypothetical preview'}));
    await screen.findByText('Calculated Risk-Reward Matrix');
    expect(network.mock.calls.map(call=>call[0])).toEqual(['/api/orders/gtt-bracket']);
    expect(JSON.parse(String(network.mock.calls[0][1].body))).toMatchObject({symbolId:stock('RELIANCE').id,capitalAllocated:100000});
    rerender(renderView(gtt('INFY')));
    expect((screen.getByLabelText('Target Stock') as HTMLSelectElement).value).toBe(String(stock('INFY').id));
    expect(screen.queryByText('Calculated Risk-Reward Matrix')).toBeNull();
    expect(screen.queryByRole('button',{name:'Copy preview with warnings'})).toBeNull();
    await act(async () => { await new Promise(resolve => setTimeout(resolve,350)); });
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('preserves manually entered demo calculator parameters when only the target ticker changes', async () => {
    const {rerender} = render(<GttBracketCalculator />);
    fireEvent.change(screen.getByLabelText('Capital Allocated (₹)'),{target:{value:'120000'}});
    fireEvent.click(screen.getByRole('button',{name:'SHORT / SELL'}));
    const symbol = stock('INFY');
    rerender(<GttBracketCalculator visitorSymbol={{ticker:symbol.ticker,symbolId:symbol.id}} />);
    expect((screen.getByLabelText('Target Stock') as HTMLSelectElement).value).toBe(String(symbol.id));
    expect((screen.getByLabelText('Capital Allocated (₹)') as HTMLInputElement).value).toBe('120000');
    expect(screen.getByRole('button',{name:'SHORT / SELL',pressed:true})).toBeTruthy();
    await act(async () => { await new Promise(resolve => setTimeout(resolve,350)); });
    expect(network).not.toHaveBeenCalled();
  });

  it('does not request data outside explicit demo, or with an old date or mismatched bundled ID', async () => {
    const {unmount} = render(renderView(option('TCS'),false));
    expect(screen.getByText(/requires explicit demo mode/)).toBeTruthy();
    expect(screen.queryByLabelText('Model symbol')).toBeNull();
    unmount();
    const dated = render(renderView(profile('INFY'),true,{...DEFAULT_VISITOR_SCANNER_SCOPE,date:'2026-07-14'}));
    expect(screen.getByText(/reset the historical cutoff/i)).toBeTruthy();
    expect(screen.queryByLabelText('Model symbol')).toBeNull();
    dated.unmount();
    render(renderView({kind:'view',tab:'option_chain',modelSymbol:{symbolId:1,ticker:'TCS'}}));
    expect(screen.getByText(/choose one exact eligible model symbol/i)).toBeTruthy();
    await act(async () => { await new Promise(resolve => setTimeout(resolve,50)); });
    expect(network).not.toHaveBeenCalled();
  });

  it('cancels the model when explicit demo mode is lost without substituting market data', async () => {
    const {rerender} = render(renderView(option('TCS')));
    await screen.findByText('Fictional Expiry');
    rerender(renderView(option('TCS'),false));
    expect(screen.queryByLabelText('Model symbol')).toBeNull();
    expect(network).toHaveBeenCalledTimes(1);
    expect(network.mock.calls[0][1].signal?.aborted).toBe(true);
  });
});
