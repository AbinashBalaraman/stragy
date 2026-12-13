import React,{useEffect,useRef,useState} from 'react';
import type {StrategyAST,IndicatorType,RuleNode,RiskControls} from '../../shared/strategy/types';
import {INDICATOR_REGISTRY,legacyOutputNames,RESERVED_SERIES} from '../../shared/strategy/registry';
import {validateStrategy,canonicalStrategyJSON} from '../../shared/strategy/schema';
import {snapshotStrategy} from '../../client/workspace';
import {checkWindow, defaultWindow, type TestWindow} from '../../client/testWindow';
import {RunSettings,SaveDraft} from './RunSettings';
import { BookOpen, Copy, Play, Plus, Trash2, ChevronDown, Eye, CircleCheck, Info, Waves, LogIn, LogOut, Shield, ReceiptText, FileInput } from 'lucide-react';
import {renameIndicator} from '../../client/renameIndicator';
import { DraftOverview } from './DraftOverview';

interface Props{
  ticker?:string;
  testWindow?:TestWindow;
  onWindow?:(next:TestWindow)=>void;
  saveCopy?:(next:StrategyAST)=>Promise<{name:string}>;
  onOpenLibrary?:()=>void;
  canRun?:boolean;instrument?:React.ReactNode;dataMode?:'demo'|'real'|'unknown';strategy:StrategyAST;onChange:(s:StrategyAST)=>void;onRunBacktest:()=>void;isLoading:boolean;}
const control='rounded bg-[#0c0c0e] border border-white/15 p-2 text-sm w-full';
const card='draft-controls';
function RuleRow({rule,index,group,operands,change,remove}:{rule:RuleNode;index:number;group:string;operands:string[];change:(r:RuleNode)=>void;remove:()=>void}){
  return <fieldset className="draft-rule"><legend className="text-xs">{group} rule {index+1}</legend>
    <label className="text-xs">Left operand<select aria-label={`${group} left operand ${index+1}`} className={control} value={rule.leftValue!==undefined?'__constant':rule.leftIndicator} onChange={e=>change({...rule,leftIndicator:e.target.value,leftValue:e.target.value==='__constant'?0:undefined})}>{operands.map(o=><option key={o}>{o}</option>)}<option value="__constant">Constant</option></select>{rule.leftValue!==undefined&&<input aria-label={`${group} left constant ${index+1}`} className={control} type="number" value={rule.leftValue} onChange={e=>change({...rule,leftValue:Number(e.target.value)})}/>}</label>
    <label className="text-xs">Comparison<select aria-label={`${group} operator ${index+1}`} className={control} value={rule.operator} onChange={e=>{const operator=e.target.value as RuleNode['operator'];change({...rule,operator,equality:operator==='eq'?'exact':undefined,absoluteTolerance:operator==='approxEq'?rule.absoluteTolerance??.0001:undefined});}}>{[['gt','Greater than'],['gte','Greater or equal'],['lt','Less than'],['lte','Less or equal'],['eq','Exactly equals'],['approxEq','Approximately equals'],['crossesAbove','Crosses above'],['crossesBelow','Crosses below']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>{rule.operator==='approxEq'&&<input aria-label={`${group} absolute tolerance ${index+1}`} className={control} type="number" step="any" value={rule.absoluteTolerance??.0001} onChange={e=>change({...rule,absoluteTolerance:Number(e.target.value)})}/>}</label>
    <label className="text-xs">Right operand<select aria-label={`${group} right operand ${index+1}`} className={control} value={rule.rightIndicator??'__constant'} onChange={e=>change({...rule,rightIndicator:e.target.value==='__constant'?undefined:e.target.value,rightValue:e.target.value==='__constant'?0:undefined})}><option value="__constant">Constant</option>{operands.map(o=><option key={o}>{o}</option>)}</select>{!rule.rightIndicator&&<input aria-label={`${group} right constant ${index+1}`} className={control} type="number" step="any" value={rule.rightValue??0} onChange={e=>change({...rule,rightValue:Number(e.target.value)})}/>}</label>
    <label className="text-xs">Evaluation window<select aria-label={`${group} window ${index+1}`} className={control} value={rule.lookback?'previous':'current'} onChange={e=>change({...rule,lookback:e.target.value==='previous'?{bars:20,includeCurrent:false,match:'any'}:undefined})}><option value="current">Current completed bar</option><option value="previous">Any preceding completed bar</option></select>{rule.lookback&&<><input aria-label={`${group} lookback bars ${index+1}`} className={control} type="number" min={1} max={252} step={1} value={rule.lookback.bars} onChange={e=>change({...rule,lookback:{bars:Number(e.target.value),includeCurrent:false,match:'any'}})}/><span>1-252 bars; current bar excluded.</span></>}</label>
    <button type="button" onClick={remove} className="text-sm text-red-300">Remove rule</button>
  </fieldset>;
}
export const StrategyBuilder:React.FC<Props>=({strategy,onChange,onRunBacktest,isLoading,instrument,dataMode,canRun=true,ticker,testWindow=defaultWindow,onWindow,saveCopy,onOpenLibrary})=>{
  const root = useRef<HTMLDivElement>(null);
  const [previewOpen,setPreviewOpen]=useState(false);
  const [editingId,setEditingId]=useState<{index:number; value:string; error:string}|null>(null);
  const editId=(index:number,value:string)=>{
    const change=renameIndicator(strategy,index,value);
    if(!change.ok) { setEditingId({index,value,error:change.error}); return; }
    setEditingId(null);
    update(change.patch);
  };
  const [currentStep,setCurrentStep]=useState('indicators');
  const sections = [
    ['Indicators',Waves],['Entry',LogIn],['Exit',LogOut],['Risk',Shield],['Costs',ReceiptText],['Import',FileInput],
  ] as const;
  const bounds=checkWindow(testWindow,dataMode==='demo');
  useEffect(()=>{
    const scroll=root.current?.parentElement;
    if(!scroll)return;
    const updateActive=()=>{
      const firstY=scroll.getBoundingClientRect().top+(root.current?.querySelector('.draft-jumps')?.clientHeight??0)+48;
      const nodes=[...scroll.querySelectorAll<HTMLElement>('[data-step]')];
      const inView=nodes.filter(node=>node.getBoundingClientRect().top<=firstY).at(-1);
      const end=scroll.scrollTop>0&&scroll.scrollHeight-scroll.scrollTop<=scroll.clientHeight+3;
      setCurrentStep((end?nodes.at(-1):inView)?.dataset.step??'indicators');
    };
    scroll.addEventListener('scroll',updateActive,{passive:true});
    return ()=>scroll.removeEventListener('scroll',updateActive);
  },[]);
  const jump = (key: string) => {
    const target = root.current?.querySelector<HTMLElement>('[data-step="' + key + '"]');
    if (!target) return;
    setCurrentStep(key);
    target.focus({preventScroll:true});
    // Scroll just the Builder pane. scrollIntoView also moves an overflow-hidden
    // document in mobile Chromium, pushing the app header outside the viewport.
    const scroll=root.current?.parentElement;
    if(scroll){
      const offset=(root.current?.querySelector('.draft-jumps')?.clientHeight??48)+5;
      scroll.scrollTop+=target.getBoundingClientRect().top-scroll.getBoundingClientRect().top-offset;
    }
  };
  const [error,setError]=useState(''),[copied,setCopied]=useState(false),[newType,setNewType]=useState<IndicatorType>('SMA');
  const [importText,setImportText]=useState(''),[preview,setPreview]=useState<{strategy:StrategyAST;warnings:string[];source:string}|null>(null);
  const fileGeneration=useRef(0);
  const validation=validateStrategy(strategy),operands=[...RESERVED_SERIES,...strategy.indicators.flatMap(i=>Object.keys(legacyOutputNames(i)))];
  const update=(patch:Partial<StrategyAST>)=>{setCopied(false);setError('');onChange({...strategy,...patch,version:strategy.version+1});};
  const risk=(patch:Partial<RiskControls>)=>update({risk:{...strategy.risk,...patch}});
  const addIndicator=()=>{const taken=new Set(operands);let n=1,id=newType.toLowerCase()+n;while(taken.has(id)||strategy.indicators.some(i=>i.id===id))id=newType.toLowerCase()+(++n);update({indicators:[...strategy.indicators,{id,type:newType,params:{...INDICATOR_REGISTRY[newType].defaults}}]});};
  const removeIndicator=(id:string)=>{const ind=strategy.indicators.find(i=>i.id===id)!;const names=new Set(Object.keys(legacyOutputNames(ind)));if([...strategy.rules.entry,...strategy.rules.exit].some(r=>names.has(r.leftIndicator)||r.rightIndicator&&names.has(r.rightIndicator))){setError('This indicator is referenced by a rule. Update or remove those rules before deleting it.');return;}update({indicators:strategy.indicators.filter(i=>i.id!==id)});};
  const previewImport=(text:string)=>{setError('');try{if(text.length>262144)throw Error('Import is limited to 256 KB.');const raw=JSON.parse(text),parsed=validateStrategy(raw);if(!parsed.success||!parsed.data)throw Error(parsed.errors?.join('; ')??'Invalid strategy');setPreview({strategy:parsed.data,warnings:parsed.warnings??[],source:JSON.stringify(strategy)});}catch(e){setError((e as Error).message);setPreview(null);}};
  const readFile=async(file?:File)=>{if(!file)return;const owned=++fileGeneration.current;try{if(file.size>262144)throw Error('Import is limited to 256 KB.');const text=await file.text();if(fileGeneration.current!==owned)return;setImportText(text);previewImport(text);}catch(e){if(fileGeneration.current===owned)setError((e as Error).message);}};
  const copy=async()=>{setCopied(false);try{if(!validation.success||!validation.canonicalData)throw Error('Resolve validation errors before exporting.');await navigator.clipboard.writeText(canonicalStrategyJSON(validation.canonicalData));setCopied(true);}catch(e){setError('Export was not copied: '+(e as Error).message);}};
  const stop=strategy.risk.stopLoss,sizing=strategy.risk.positionSizing;
  return <div className="draft-workstation" ref={root}>
    <header className="draft-heading">
      <div><h1>Strategy builder</h1><p>Daily bars · Long only · Cash funded · Next-open fills</p></div>
      <div className="draft-actions">
        {onOpenLibrary&&<button type="button" className="draft-templates" title="Browse strategy templates" aria-label="Browse strategy templates" onClick={onOpenLibrary}><BookOpen size={16} aria-hidden/><span>Templates</span></button>}
        {saveCopy&&<SaveDraft strategy={strategy} save={saveCopy} disabled={!!editingId||!validation.success||isLoading}/>}
        <button type="button" className="btn-primary-mint" disabled={!!editingId||isLoading||!validation.success||!canRun||!bounds.ok} onClick={onRunBacktest}>
          <Play size={15} fill="currentColor" aria-hidden="true" /> {isLoading?'Running research...':'Run backtest'}
        </button>
      </div>
    </header>
    <div className="draft-basics">
      <div className="draft-symbol">
        <span>Instrument</span>
        {instrument ?? <strong>Instrument #{strategy.universe.symbolId}</strong>}
      </div>
      <label>Strategy name
        <input aria-label="Strategy name" className={control} value={strategy.name} maxLength={200} onChange={e=>update({name:e.target.value})}/>
      </label>
      {onWindow&&<RunSettings value={testWindow} change={onWindow} disabled={isLoading} demo={dataMode==='demo'}/>}
      <p><Info size={14} aria-hidden/>{dataMode === 'demo' ? 'Demo workspace · Reference prices are illustrative. Backtests use generated bars.'
        : dataMode === 'real' ? 'Instrument list loaded. Price history is checked separately for each run. No live quotes.'
        : 'Market data is unconfirmed. Review your inputs before testing.'} No broker orders.</p>
    </div>
    {!bounds.ok&&<p role="alert">{bounds.error}</p>}
    <div className="draft-preview-toggle">
      <button type="button" aria-expanded={previewOpen} aria-controls="mobile-preview"
        onClick={()=>setPreviewOpen(!previewOpen)}><Eye size={16} aria-hidden/> Strategy preview
        <span>{validation.success?strategy.rules.entry.length+' entry · '+strategy.rules.exit.length+' exit':'Check inputs'}</span><ChevronDown size={15} aria-hidden/></button>
    </div>
    <div className="draft-columns">
      <div className="draft-side" id="mobile-preview" data-open={previewOpen}>
        <DraftOverview strategy={strategy} valid={validation.success} jump={jump} ticker={ticker} capital={Number(testWindow.capital)}/>
        <button type="button" className="draft-copy" onClick={()=>void copy()} disabled={!validation.success}>
          {copied?<CircleCheck size={15} aria-hidden/>:<Copy size={15} aria-hidden="true" />}{copied?'Copied validated JSON':'Copy validated JSON'}
        </button>
      </div>
      <div className="draft-editor">
      <nav className="draft-jumps" aria-label="Jump to editor section">
        {sections.map(([label,Icon]) =>
          <button type="button" key={label} aria-current={currentStep===label.toLowerCase()?'location':undefined} onClick={() => jump(label.toLowerCase())}><Icon size={15} aria-hidden/>{label}</button>)}
      </nav>
    {(error||!validation.success)&&<section role="alert" className="p-3 text-xs border border-red-400/30 rounded text-red-300">{error}{validation.errors?.map((e,i)=><p key={i}>{e}</p>)}</section>}
    <section className={card} data-step="indicators" tabIndex={-1}><div className="indicator-header"><h2><span>01</span> Indicators</h2><div className="indicator-toolbar"><label className="text-xs flex-1"><span className="sr-only">Indicator type</span><select aria-label="New indicator type" className={control} value={newType} onChange={e=>setNewType(e.target.value as IndicatorType)}>{Object.keys(INDICATOR_REGISTRY).map(t=><option key={t}>{t}</option>)}</select></label><button type="button" onClick={addIndicator}><Plus size={15} aria-hidden="true"/> Add indicator</button></div></div>
    {strategy.indicators.length===0&&<p>No indicators yet. Add one above, or build rules from price and volume alone.</p>}
    {strategy.indicators.map((ind,index)=><fieldset key={index} className="draft-indicator"><legend className="sr-only">{ind.type.replaceAll('_', ' ')}</legend>
    <div className="signal-label" aria-hidden="true"><strong>{ind.type.replaceAll('_', ' ')}</strong><span>{INDICATOR_REGISTRY[ind.type].unit}</span></div><label className="text-xs">ID
      <input aria-label={`Indicator ID ${index+1}`} className={control}
        value={editingId?.index===index?editingId.value:ind.id} aria-invalid={editingId?.index===index}
        title="Changing the ID also updates its rules"
        onChange={e=>editId(index,e.currentTarget.value)}
        onBlur={()=>{if(editingId?.index===index){setEditingId(null);setError('ID unchanged. '+editingId.error);}}}
        onKeyDown={event=>{if(event.key==='Escape'){setEditingId(null);setError('');}}}/>
      {editingId?.index===index&&<span className="invalid-rename" role="alert">{editingId.error} The last valid ID is still in use.</span>}
    </label>{Object.entries(ind.params).map(([param,value])=><label key={param} className="text-xs">{param.replace(/([a-z])([A-Z])/g,'$1 $2')}<input aria-label={`${ind.id} ${param}`} className={control} type="number" step="any" value={value} onChange={e=>update({indicators:strategy.indicators.map((x,i)=>i===index?{...x,params:{...x.params,[param]:Number(e.target.value)}}:x)})}/></label>)}<button type="button" onClick={()=>removeIndicator(ind.id)} aria-label={'Remove '+ind.id} title={'Remove '+ind.id} className="draft-remove"><Trash2 size={15} aria-hidden="true"/></button></fieldset>)}</section>
    {(['entry','exit'] as const).map(group=><section key={group} className={card} data-step={group} tabIndex={-1}><h2><span>{group==='entry'?'02':'03'}</span> {group==='entry'?'Entry':'Exit'} rules</h2><p>All conditions must match (AND). Crossovers need the preceding completed bar. Missing values never match.</p>{strategy.rules[group].map((rule,index)=><RuleRow key={index} rule={rule} index={index} group={group} operands={operands} change={next=>update({rules:{...strategy.rules,[group]:strategy.rules[group].map((r,i)=>i===index?next:r)}})} remove={()=>update({rules:{...strategy.rules,[group]:strategy.rules[group].filter((_,i)=>i!==index)}})}/>)}<button type="button" onClick={()=>update({rules:{...strategy.rules,[group]:[...strategy.rules[group],{leftIndicator:'close',operator:'gt',rightValue:0}]}})}>Add {group} rule</button></section>)}
    <section className={card} data-step="risk" tabIndex={-1}><h2><span>04</span> Risk and sizing</h2><div className="grid grid-cols-2 sm:grid-cols-3 gap-3"><label className="text-xs">Stop loss unit<select aria-label="Stop loss type" className={control} value={stop.type} onChange={e=>{const type=e.target.value as typeof stop.type;risk({stopLoss:{type,value:stop.value,...(type==='atr'?{atrPeriod:stop.atrPeriod??14}:{})}});}}><option value="percent">% of entry</option><option value="points">Price points</option><option value="atr">Prior ATR ×</option></select></label><label className="text-xs">Stop loss value<input aria-label="Stop loss value" className={control} type="number" step="any" value={stop.value} onChange={e=>risk({stopLoss:{...stop,value:Number(e.target.value)}})}/></label>{stop.type==='atr'&&<label className="text-xs">Risk ATR period<input aria-label="Risk ATR period" className={control} type="number" min={1} value={stop.atrPeriod??14} onChange={e=>risk({stopLoss:{...stop,atrPeriod:Number(e.target.value)}})}/></label>}
    <label className="text-xs">Position sizing<select aria-label="Position sizing" className={control} value={sizing.type} onChange={e=>risk({positionSizing:e.target.value==='fixedQty'?{type:'fixedQty',quantity:1}:e.target.value==='fixedRisk'?{type:'fixedRisk',riskPerTrade:.01}:{type:'fixedFraction',fraction:.15}})}><option value="fixedFraction">% of cash</option><option value="fixedQty">Whole units</option><option value="fixedRisk">Risk %</option></select></label><label className="text-xs">{sizing.type==='fixedQty'?'Quantity':sizing.type==='fixedRisk'?'Risk percent':'Allocation percent'}<input aria-label="Position size value" className={control} type="number" step="any" value={sizing.type==='fixedQty'?sizing.quantity:(sizing.type==='fixedRisk'?sizing.riskPerTrade!:sizing.fraction!)*100} onChange={e=>{const value=Number(e.target.value);risk({positionSizing:sizing.type==='fixedQty'?{type:'fixedQty',quantity:value}:sizing.type==='fixedRisk'?{type:'fixedRisk',riskPerTrade:value/100}:{type:'fixedFraction',fraction:value/100}});}}/></label>
    <label className="text-xs">Drawdown cutoff (%), blank disables<input aria-label="Drawdown cutoff" className={control} type="number" value={strategy.risk.maxDrawdownCutoff??''} onChange={e=>risk({maxDrawdownCutoff:e.target.value===''?null:Number(e.target.value)})}/></label></div>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={!!strategy.risk.takeProfit} onChange={e=>risk({takeProfit:e.target.checked?{type:'percent',value:5}:null})}/>Enable take profit</label>{strategy.risk.takeProfit&&<div className="flex gap-3"><label className="text-xs">Target unit<select aria-label="Take profit type" className={control} value={strategy.risk.takeProfit.type} onChange={e=>risk({takeProfit:{...strategy.risk.takeProfit!,type:e.target.value as 'percent'|'points'|'rr'}})}><option value="percent">Percent</option><option value="points">Points</option><option value="rr">Stop ×</option></select></label><label className="text-xs">Target value<input aria-label="Take profit value" className={control} type="number" step="any" value={strategy.risk.takeProfit.value} onChange={e=>risk({takeProfit:{...strategy.risk.takeProfit!,value:Number(e.target.value)}})}/></label></div>}
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={!!strategy.risk.trailingStop} onChange={e=>risk({trailingStop:e.target.checked?{type:'percent',value:2}:null})}/>Enable trailing stop, changes active next bar</label>{strategy.risk.trailingStop&&<div className="grid grid-cols-2 sm:grid-cols-4 gap-2"><label className="text-xs">Trail unit<select aria-label="Trailing stop type" className={control} value={strategy.risk.trailingStop.type} onChange={e=>{const type=e.target.value as 'percent'|'points'|'atr';risk({trailingStop:{type,value:strategy.risk.trailingStop!.value,...(type==='atr'?{atrPeriod:14}:{})}});}}><option value="percent">% below high</option><option value="points">Points</option><option value="atr">ATR multiple</option></select></label><label className="text-xs">Trail value<input aria-label="Trailing stop value" className={control} type="number" step="any" value={strategy.risk.trailingStop.value} onChange={e=>risk({trailingStop:{...strategy.risk.trailingStop!,value:Number(e.target.value)}})}/></label>{strategy.risk.trailingStop.type==='atr'&&<label className="text-xs">Trailing ATR period<input aria-label="Trailing ATR period" className={control} type="number" value={strategy.risk.trailingStop.atrPeriod??14} onChange={e=>risk({trailingStop:{...strategy.risk.trailingStop!,atrPeriod:Number(e.target.value)}})}/></label>}<label className="text-xs">Activation excursion (%)<input aria-label="Trailing activation percent" className={control} type="number" step="any" value={strategy.risk.trailingStop.activation??0} onChange={e=>risk({trailingStop:{...strategy.risk.trailingStop!,activation:Number(e.target.value)}})}/></label></div>}
    {sizing.type==='fixedRisk'&&<p>Risk % sizes whole units from the stop distance, including fees.</p>}
    {strategy.risk.takeProfit?.type==='rr'&&<p>Stop × uses the initial stop distance, not a fixed percentage.</p>}
    {strategy.risk.trailingStop?.type==='percent'&&<p>The trailing stop follows the highest price reached since entry.</p>}
    <p className="text-xs text-neutral-400">Stop/target ambiguity uses stop-first. Gaps and fees can exceed a drawdown cutoff. Tick, lot, margin and settlement rules are not verified.</p></section>
    <section className={card} data-step="costs" tabIndex={-1}><h2><span>05</span> Cost assumptions</h2><div className="grid grid-cols-2 gap-3"><label className="text-xs">Slippage basis points, each fill<input aria-label="Slippage basis points" className={control} type="number" value={strategy.costs.slippageBps} onChange={e=>update({costs:{...strategy.costs,slippageBps:Number(e.target.value)}})}/></label><label className="text-xs">Flat brokerage (INR), each fill<input aria-label="Brokerage per fill" className={control} type="number" value={strategy.costs.brokerageFlat} onChange={e=>update({costs:{...strategy.costs,brokerageFlat:Number(e.target.value)}})}/></label></div><label className="flex gap-2 text-sm"><input type="checkbox" checked={strategy.costs.applyIndianTaxes} onChange={e=>update({costs:{...strategy.costs,applyIndianTaxes:e.target.checked}})}/>Include illustrative, unverified Indian cash-fee rates</label><p className="text-xs text-amber-300">No certified statutory/broker schedule is installed. DP and other broker-specific charges are excluded. Slippage is in fills, not debited twice.</p></section>
    <section className={card} data-step="import" tabIndex={-1}><h2><span>06</span> Import with review</h2><button type="button" onClick={()=>void copy()} disabled={!validation.success}><Copy size={15} aria-hidden/>{copied?'Copied JSON':'Copy current definition'}</button><p className="text-xs">Import replaces the current strategy and its symbol only after confirmation. Invalid definitions are never repaired.</p><label className="text-xs">Strategy JSON<textarea aria-label="Strategy JSON import" className={control} rows={4} value={importText} onChange={e=>{fileGeneration.current++;setImportText(e.target.value);setPreview(null);}}/></label><label className="text-xs block">JSON file<input aria-label="Import strategy file" type="file" accept=".json,application/json" onChange={e=>void readFile(e.target.files?.[0])}/></label><button type="button" onClick={()=>{fileGeneration.current++;previewImport(importText);}}>Preview import</button>{preview&&<article aria-label="Import preview" className="p-3 border border-[#00ffa3]/30 rounded space-y-2 text-xs"><h3 className="font-bold">Replace with {preview.strategy.name}, symbol ID {preview.strategy.universe.symbolId}</h3>{preview.warnings.map((w,i)=><p key={i}>{w}</p>)}<details><summary>Review complete definition</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(preview.strategy,null,2)}</pre></details>{preview.source!==JSON.stringify(strategy)&&<p role="alert">Workspace changed. Preview again before applying.</p>}<button type="button" className="btn-primary-mint" disabled={preview.source!==JSON.stringify(strategy)} onClick={()=>{onChange(snapshotStrategy(preview.strategy));setPreview(null);setImportText('');}}>Confirm import</button><button type="button" onClick={()=>{fileGeneration.current++;setPreview(null);}}>Cancel import</button></article>}</section>
      </div>
    </div>
  </div>;
};
