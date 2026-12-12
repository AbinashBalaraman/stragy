// Loaded before the real compiled server and each real worker, in a disposable cwd.
// No network passthrough. Every price and constituent record is synthetic.
const fs = require('node:fs');
const path = require('node:path');
const { threadId } = require('node:worker_threads');
const { NSE_SYMBOLS } = require(path.join(process.env.TEST_BUILD, 'runtime/src/server/data/symbols.js'));
const tickers = [...new Set(['RELIANCE', ...NSE_SYMBOLS.map(s => s.ticker)])]
  .filter(t => /^[A-Z0-9&-]+$/.test(t) && !['TATAMOTORS','ZOMATO','ETERNAL'].includes(t)).slice(0, 50);
const csv = ['Company Name,Industry,Symbol,Series,ISIN Code',
  ...tickers.map((ticker, i) => `Fixture ${i},Synthetic,${ticker},EQ,INE${String(i).padStart(9,'0')}`)].join('\n');

function chart(symbol, mixed = false) {
  const timestamp = [];
  const day = new Date();
  day.setUTCHours(4, 0, 0, 0);
  while (timestamp.length < 300) {
    day.setUTCDate(day.getUTCDate() - 1);
    if (day.getUTCDay() % 6) timestamp.unshift(day.getTime() / 1000);
  }
  if (mixed && symbol === 'RELIANCE.NS') timestamp.pop();
  const lastVolume = !mixed ? 100000 : symbol === 'RELIANCE.NS' ? 300000 : symbol === 'TCS.NS' ? 150000 : 100000;
  const close = timestamp.map((_, i) => 100 + i);
  const quote = { open: close.map(x => x - 1), high: close.map(x => x + 1), low: close.map(x => x - 2),
    close, volume: close.map((_, i) => i === close.length - 1 ? lastVolume : 100000) };
  return Response.json({ chart: { result: [{ meta: { symbol, currency: 'INR', exchangeTimezoneName: 'Asia/Kolkata',
    regularMarketTime: timestamp.at(-1) }, timestamp, indicators: { quote: [quote] } }] } });
}

globalThis.fetch = async input => {
  const url = new URL(input.url ?? input);
  if (url.href === 'https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv') {
    fs.appendFileSync('workers.log', threadId + '\n');
    return new Response(csv);
  }
  if (url.origin === 'https://query2.finance.yahoo.com' && url.pathname.startsWith('/v8/finance/chart/')) {
    const symbol = decodeURIComponent(url.pathname.split('/').pop());
    fs.appendFileSync('attempts.log', symbol + '\n');
    if (fs.existsSync('mixed-volume') && ['RELIANCE.NS', 'HDFCBANK.NS', 'TCS.NS'].includes(symbol)) {
      return chart(symbol, true);
    }
    if (fs.existsSync('allow-one') && symbol === 'RELIANCE.NS') {
      fs.unlinkSync('allow-one');
      return chart(symbol);
    }
    return new Response('', { status: 429, headers: { 'Retry-After': '6' } });
  }
  throw new Error('External fetch blocked by offline fixture');
};
