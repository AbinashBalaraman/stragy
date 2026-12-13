import { Worker } from 'node:worker_threads';
import path from 'node:path';
import type {RuntimeConfig} from '../config';
import type {SimulationRequest} from '../../shared/chartSimulation';

export const historyConfigured=()=>process.env.STRAGY_SIMULATION_HISTORY_ROOT!==undefined;
export const simulationEnabled=(config:RuntimeConfig)=>process.env.STRAGY_SIMULATION_LAB==='1'&&
  config.EXPOSURE_MODE==='demo-public'&&config.NODE_ENV==='production'&&config.AI_PROVIDER==='none'&&
  process.env.TRUST_PROXY!=='1';

// Called only behind localMarketEnabled and origin checks. Never run this
// workload in the HTTP event loop or enqueue concurrent whole-fixture builds.
let active=false;
export async function runSimulation(query:SimulationRequest, signal:AbortSignal){
  if(active||signal.aborted)return;
  active=true;
  let worker:Worker|undefined;
  try{
    worker=new Worker(path.resolve('dist/server/runtime/src/server/jobs/simulationWorker.js'),{
      workerData:query,resourceLimits:{maxOldGenerationSizeMb:query.asKnownOn?512:256},execArgv:[],
      env:{...(query.asKnownOn?{STRAGY_SIMULATION_HISTORY_ROOT:process.env.STRAGY_SIMULATION_HISTORY_ROOT}:{}),
        TZ:'Etc/UTC',AI_PROVIDER:'none',MARKET_PROVIDER:'none',DATA_MODE:'demo'},
    });
    const job=worker;
    return await new Promise<unknown>((resolve,reject)=>{
      const fail=()=>reject(new Error('Simulation unavailable'));
      const timer=setTimeout(fail,20000);
      job.once('message',resolve);
      job.once('error',fail);
      job.once('exit',()=>{clearTimeout(timer);signal.removeEventListener('abort',fail);fail();});
      signal.addEventListener('abort',fail,{once:true});
    });
  }finally{
    try{await worker?.terminate();}finally{active=false;}
  }
}
