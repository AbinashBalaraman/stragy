// @vitest-environment jsdom
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {ChartMatcher} from '../../components/chat/ChartMatcher';
import {scanGeneratedChartSimilarity} from '../../server/backtest/chartSimilarity';
import {validStrategy} from '../../server/ai/testFixtures';

vi.mock('../../client/chartImage',()=>({
  decodeChartImage:async()=>({width:480,height:200,close:vi.fn()}),
  ChartImageError:Error,
}));
beforeEach(()=>{
  const data=new Uint8ClampedArray(480*200*4).fill(255);
  for(let x=0;x<480;x++){
    const y=Math.round(110-42*Math.sin(8*x/479)-30*x/479);
    for(let i=-1;i<2;i++)data.set([32,120,228,255],4*(480*(y+i)+x));
  }
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({
    drawImage:vi.fn(),getImageData:()=>({width:480,height:200,data}),
  } as unknown as CanvasRenderingContext2D);
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.open=true;}});
  Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{configurable:true,value:vi.fn()});
});
afterEach(cleanup);
const select=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}});
function demo(tamper=false) {
  const journal=vi.fn(()=>{expect(screen.getByText('Closest generated shapes')).toBeTruthy();});
  const remote=vi.fn(async(url:string,init:RequestInit)=>{
    expect(url).toBe('/api/v2/chart-similarity');
    const data=scanGeneratedChartSimilarity(JSON.parse(String(init.body)));
    return Response.json(tamper?{...data,interval:'1D'}:data);
  });
  vi.stubGlobal('fetch',remote);
  render(<ChartMatcher onJournal={journal} onDraft={vi.fn()} strategy={validStrategy()} onClose={vi.fn()} onReview={vi.fn()}/>);
  select('Bar interval','1W');
  select('Complete weeks','20');
  select('Universe','NIFTY_IT');
  select('Through date (optional)','2026-07-15');
  fireEvent.change(screen.getByLabelText('Chart image'),{target:{files:[new File(['fixture'],'private-filename.png',{type:'image/png'})]}});
  return {journal,remote};
}
describe('chart matcher interval and journal boundaries',()=>{
  it('displays verified completed periods before emitting one trace-free receipt, and clears results on interval changes',async()=>{
    const {journal,remote}=demo();
    await screen.findByText(/Extracted line:/);
    expect(journal).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
    expect(screen.queryByText('Turn this shape into entry conditions')).toBeNull();
    fireEvent.click(screen.getByText('Find similar stocks'));
    await waitFor(()=>expect(journal).toHaveBeenCalledTimes(1),{timeout:5000});
    expect(remote).toHaveBeenCalledTimes(1);
    expect(String(remote.mock.calls[0][1].body)).not.toMatch(/private-filename|fixture/);
    expect(journal).toHaveBeenCalledWith(expect.objectContaining({interval:'1W',window:20,latestThrough:'2026-07-10'}));
    expect(JSON.stringify(journal.mock.calls)).not.toMatch(/trace|private-filename|fixture/i);
    select('Bar interval','1M');
    expect(screen.queryByText('Closest generated shapes')).toBeNull();
    expect((screen.getByLabelText('Complete months') as HTMLSelectElement).value).toBe('');
    expect((screen.getByText('Find similar stocks') as HTMLButtonElement).disabled).toBe(true);
    expect(journal).toHaveBeenCalledTimes(1);
  });
  it('rejects mismatched intervals before displaying or archiving a stale result',async()=>{
    const {journal}=demo(true);
    await screen.findByText(/Extracted line:/);
    fireEvent.click(screen.getByText('Find similar stocks'));
    expect(await screen.findByRole('alert',{}, {timeout:5000})).toBeTruthy();
    expect(screen.queryByText('Closest generated shapes')).toBeNull();
    expect(journal).not.toHaveBeenCalled();
  });
  it('never offers generated weeks or months for loaded observed results',()=>{
    render(<ChartMatcher observed={[]} onDraft={vi.fn()} onClose={vi.fn()} onReview={vi.fn()}/>);
    expect(screen.queryByLabelText('Bar interval')).toBeNull();
    expect(screen.getByText(/Observed comparisons use daily closes only/)).toBeTruthy();
  });
});

import {readChartLabels} from '../../client/chartOcr';
import {parseChartSemantics} from '../../client/chartSemantics';
vi.mock('../../client/chartOcr',()=>({readChartLabels:vi.fn()}));
const read=vi.mocked(readChartLabels);
describe('opt-in local chart reader review gates',()=>{
  it.each(['NSE:TCS 15m','NSE:TCS 1m','NSE:TCS','NSE:TCS 1W\nBar interval: 30 MIN'])('blocks comparison, draft and stale settings for %s',async(text)=>{
    read.mockResolvedValueOnce(parseChartSemantics(text));
    const {remote,journal}=demo();
    fireEvent.click(await screen.findByText('Read chart labels'));
    await screen.findByLabelText('Chart label review');
    expect(screen.queryByLabelText('Bar interval')).toBeNull();
    expect(screen.queryByText('Turn this shape into entry conditions')).toBeNull();
    expect((screen.getByText('Find similar stocks') as HTMLButtonElement).disabled).toBe(true);
    expect(remote).not.toHaveBeenCalled();expect(journal).not.toHaveBeenCalled();
  });
  it('requires confirmation and new window, then sends only the reviewed settings and normalized shape',async()=>{
    read.mockResolvedValueOnce(parseChartSemantics('NSE:TCS 1M\nResistance 3700\nRSI (14)'));
    const {remote,journal}=demo();
    fireEvent.click(await screen.findByText('Read chart labels'));
    fireEvent.click(await screen.findByText('Confirm 1M interval'));
    expect((screen.getByLabelText('Bar interval') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText('Complete months') as HTMLSelectElement).value).toBe('');
    select('Complete months','20');
    fireEvent.click(screen.getByText('Find similar stocks'));
    await waitFor(()=>expect(journal).toHaveBeenCalledTimes(1),{timeout:5000});
    const body=JSON.parse(String(remote.mock.calls[0][1].body));
    expect(Object.keys(body).sort()).toEqual(['asOf','interval','trace','universe','window']);
    expect(body.interval).toBe('1M');
    expect(JSON.stringify([body,journal.mock.calls])).not.toMatch(/Resistance|\bRSI\b|NSE:TCS|private-filename/);
  });
  it('drops a late reader result after replacement, and suppresses raw errors',async()=>{
    let finish!:(v:ReturnType<typeof parseChartSemantics>)=>void;
    read.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const {remote}=demo();
    fireEvent.click(await screen.findByText('Read chart labels'));
    const signal=read.mock.calls.at(-1)![1];
    fireEvent.change(screen.getByLabelText('Chart image'),{target:{files:[new File(['changed'],'replacement.png',{type:'image/png'})]}});
    expect(signal.aborted).toBe(true);finish(parseChartSemantics('NSE:TCS 1M'));
    await screen.findByText(/Extracted line:/);
    expect(screen.queryByLabelText('Chart label review')).toBeNull();
    read.mockRejectedValueOnce(Error('do-not-show-this'));
    fireEvent.click(screen.getByText('Read chart labels'));
    await screen.findByText(/Local label reading failed/);
    expect(document.body.innerText??document.body.textContent).not.toContain('do-not-show-this');
    expect(screen.queryByLabelText('Bar interval')).toBeNull();
    expect(remote).not.toHaveBeenCalled();
  });
});

describe('rule opt-in, confirmation and disposal',()=>{
  it('does not send an image-derived rule until user selection, parameters and confirmation',async()=>{
    read.mockResolvedValueOnce(parseChartSemantics('NSE:TCS 1D\nRSI (14)\nSupport 3700'));
    const {remote,journal}=demo();
    fireEvent.click(await screen.findByText('Read chart labels'));
    fireEvent.click(await screen.findByText('Confirm 1D interval'));
    const button=screen.getByText('Find similar stocks') as HTMLButtonElement;
    select('Daily sessions','40');
    expect(button.disabled).toBe(false);
    select('Study filter','RSI:14');
    select('Comparison','above');
    expect(button.disabled).toBe(true);
    expect((screen.getByText('Confirm rule') as HTMLButtonElement).disabled).toBe(true);
    select('RSI threshold','100');
    fireEvent.click(screen.getByText('Confirm rule'));
    expect(button.disabled).toBe(false);
    select('Minimum shape score','40');
    expect(button.disabled).toBe(true);
    expect(remote).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Confirm rule'));
    fireEvent.click(button);
    await screen.findByText('No evaluated instrument met both requirements.',{},{timeout:5000});
    // The card must paint before the journal effect can publish its receipt.
    await waitFor(()=>expect(journal).toHaveBeenCalledTimes(1),{timeout:5000});
    const raw=String(remote.mock.calls[0][1].body);
    expect(JSON.parse(raw)).toMatchObject({condition:{indicator:'RSI',period:14,direction:'above',threshold:100},minScore:40});
    expect(raw).not.toMatch(/TCS|Support|private-filename/);
    select('Study filter','');
    expect(screen.queryByText('Closest generated shapes')).toBeNull();
    expect(screen.queryByText('Confirm rule')).toBeNull();
  });
  it('does not offer hidden or unsupported parameters when only volume is present',async()=>{
    read.mockResolvedValueOnce(parseChartSemantics('NSE:TCS 1W\nVolume\nRSI'));
    const {remote}=demo();
    fireEvent.click(await screen.findByText('Read chart labels'));
    fireEvent.click(await screen.findByText('Confirm 1W interval'));
    expect(screen.queryByLabelText('Study filter')).toBeNull();
    expect(remote).not.toHaveBeenCalled();
  });
});

describe('manual intraday preselection',()=>{
  it.each(['5m','15m'])('retains explicit %s on first upload but never reuses label approval',async cadence=>{
    const remote=vi.fn(),journal=vi.fn();
    vi.stubGlobal('fetch',remote);
    render(<ChartMatcher simulationLab sessionLab onJournal={journal} onClose={vi.fn()} onReview={vi.fn()}/>);
    select('Bar interval',cadence);
    const upload=()=>fireEvent.change(screen.getByLabelText('Chart image'),{target:{files:[new File(['fixture'],'sample.png',{type:'image/png'})]}});
    upload();
    await screen.findByText(/Extracted line:/);
    expect((screen.getByLabelText('Bar interval') as HTMLSelectElement).value).toBe(cadence);
    select('Intraday bars','20');
    select('Trading session','2026-08-05');
    select('Time zone','UTC');
    select('Price cutoff','15:30:00');
    select('Known through','15:41:00');
    expect((screen.getByText('Find similar stocks') as HTMLButtonElement).disabled).toBe(false);
    read.mockResolvedValueOnce(parseChartSemantics('NSE:TCS '+cadence));
    fireEvent.click(screen.getByText('Read chart labels'));
    fireEvent.click(await screen.findByText('Confirm '+cadence+' interval'));
    expect((screen.getByLabelText('Intraday bars') as HTMLSelectElement).value).toBe('');
    expect((screen.getByText('Find similar stocks') as HTMLButtonElement).disabled).toBe(true);
    upload();
    await screen.findByText(/Extracted line:/);
    expect(screen.queryByLabelText('Chart label review')).toBeNull();
    expect(screen.queryByLabelText('Known through')).toBeNull();
    expect((screen.getByText('Find similar stocks') as HTMLButtonElement).disabled).toBe(true);
    expect(journal).not.toHaveBeenCalled();expect(remote).not.toHaveBeenCalled();
  });
});

describe('explicit cadence for each image',()=>{
  const upload=()=>fireEvent.change(screen.getByLabelText('Chart image'),{target:{files:[new File(['fixture'],'sample.png',{type:'image/png'})]}});
  it('never lets an unread replacement inherit an interval or window',async()=>{
    render(<ChartMatcher onClose={vi.fn()} onReview={vi.fn()}/>);
    upload();await screen.findByText(/Extracted line:/);
    expect((screen.getByLabelText('Bar interval') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('Daily sessions') as HTMLSelectElement).disabled).toBe(true);
    select('Bar interval','1W');select('Complete weeks','20');
    expect((screen.getByText('Find similar stocks') as HTMLButtonElement).disabled).toBe(false);
    upload();await screen.findByText(/Extracted line:/);
    expect((screen.getByLabelText('Bar interval') as HTMLSelectElement).value).toBe('');
    expect((screen.getByText('Find similar stocks') as HTMLButtonElement).disabled).toBe(true);
  });
  it.each(['NSE TCS 1D','NSE TCS Weekly\nNSE INFY Weekly'])('refuses a different or ambiguous OCR instrument: %s',async labels=>{
    render(<ChartMatcher requestedInterval="1W" onClose={vi.fn()} onReview={vi.fn()}/>);
    upload();await screen.findByText(/Extracted line:/);
    expect((screen.getByLabelText('Bar interval') as HTMLSelectElement).value).toBe('1W');
    read.mockResolvedValueOnce(parseChartSemantics(labels));
    fireEvent.click(await screen.findByText('Read chart labels'));
    await screen.findByLabelText('Chart label review');
    expect(screen.queryByText(/Confirm .* interval/)).toBeNull();
    expect((screen.getByText('Find similar stocks') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/No comparison/);
  });
});
