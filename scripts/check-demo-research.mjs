// Local production backtest acceptance check; uses generated data, ephemeral storage and no AI.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
const socket = net.createServer();
socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
const base = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, ['start.js'], {cwd: fileURLToPath(new URL('../', import.meta.url)), env: { PATH: process.env.PATH, HOST:'127.0.0.1', PORT:String(port), NODE_ENV:'production', DATA_MODE:'demo', AI_PROVIDER:'none', STORAGE_MODE:'ephemeral', EXPOSURE_MODE:'demo-public', MARKET_PROVIDER:'none'}, stdio:['ignore','pipe','pipe']});
let log=''; for(const stream of [server.stdout,server.stderr]) stream.on('data', v=>log+=v);
const sleep=n=>new Promise(r=>setTimeout(r,n));
const strategy={name:'Offline smoke fixture',version:2,universe:{symbolId:1,timeframe:'1D'},indicators:[],rules:{entry:[{leftIndicator:'volume',operator:'gt',rightValue:0}],exit:[]},risk:{stopLoss:{type:'percent',value:20},takeProfit:null,trailingStop:null,positionSizing:{type:'fixedQty',quantity:1},maxDrawdownCutoff:null},execution:{allowLong:true,allowShort:false,orderType:'MARKET',liquidateAtEnd:false},costs:{slippageBps:0,brokerageFlat:0,applyIndianTaxes:false,tradeType:'DELIVERY'}};
try{
  let caps;for(let i=0;i<100;i++){try{caps=await(await fetch(base+'/api/v2/capabilities')).json();break;}catch{await sleep(100);}}
  assert(caps,log);assert.equal(caps.mode,'demo');assert.equal(caps.liveTrading,false);
  assert.match(await(await fetch(base)).text(),/<html/i);
  const invalid = await fetch(base+'/api/v2/backtests',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({strategy,start:'2025-02-01',end:'2025-01-17'})});
  assert.equal(invalid.status,422);const rejected=await invalid.json();assert.equal(rejected.error.code,'INVALID_RANGE');assert(!rejected.jobId);

  const submitted=await fetch(base+'/api/v2/backtests',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({strategy,start:'2025-01-06',end:'2025-01-17',asOf:'2025-01-17',seed:91,robustness:true})});
  const receipt=await submitted.json();assert.equal(submitted.status,202,JSON.stringify(receipt));
  let job;for(let i=0;i<100;i++){job=await(await fetch(base+'/api/v2/jobs/'+receipt.jobId)).json();if(!['queued','running'].includes(job.status))break;await sleep(100);}
  assert.equal(job.status,'succeeded',JSON.stringify(job.error));const r=job.result;
  assert.equal(r.provenance.mode,'demo');assert.equal(r.trades.length,0);assert.deepEqual(r.ledger.map(l=>l.side),['BUY']);assert.equal(r.robustness.monteCarlo.status,'available');assert.equal(r.robustness.monteCarlo.seed,91);assert.equal(r.robustness.monteCarlo.simulationsCount,100);assert.equal(r.robustness.sensitivityHeatmap.param2Name,'Slippage (bps)');assert.equal(r.robustness.trainTestSplit.status,'available');
  console.log('Production root HTML and backtest API/worker passed (generated demo bars, no broker/live data/AI): '+JSON.stringify({bars:r.bars.length,closedTrades:r.trades.length,simulations:r.robustness.monteCarlo.simulationsCount,seed:r.robustness.monteCarlo.seed,holdout:r.robustness.trainTestSplit.status,columnUnits:r.robustness.sensitivityHeatmap.param2Name}));
}finally{if(server.exitCode===null && !server.killed)server.kill('SIGTERM');}
