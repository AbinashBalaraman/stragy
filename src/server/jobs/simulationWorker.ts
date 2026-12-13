import {isMainThread,parentPort,workerData} from 'node:worker_threads';
import {simulateChart} from '../backtest/chartSimulation';

if(!isMainThread&&parentPort)parentPort.postMessage(simulateChart(workerData));
