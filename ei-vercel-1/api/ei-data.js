export default async function handler(req, res) {
  try {
    const CG_KEY = process.env.COINGECKO_API_KEY || '';
    const cgHeaders = {
      'accept': 'application/json',
      'x-cg-demo-api-key': CG_KEY,
    };

    const fetchText = async (url) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
      return await r.text();
    };
    const fetchJSON = async (url, headers={}) => {
      const r = await fetch(url, { headers });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
      return await r.json();
    };

    const parseStooqCSV = (csv) => {
      const lines = csv.trim().split(/\r?\n/);
      const out = [];
      for (let i=1;i<lines.length;i++) {
        const [date, open, high, low, close] = lines[i].split(',');
        const d = new Date(date);
        const c = parseFloat(close);
        if (!isNaN(c)) out.push({ date: d, close: c });
      }
      return out;
    };

    const mean = (arr) => arr.reduce((a,b)=>a+b,0) / (arr.length||1);
    const std = (arr) => {
      const m = mean(arr);
      const v = mean(arr.map(x => (x-m)**2));
      return Math.sqrt(v);
    };
    const ret = (p0, p1) => (p1/p0 - 1);
    const ret12 = (months) => months.length>=13 ? ret(months[months.length-13].close, months[months.length-1].close) : null;
    const smaLast = (arr, n) => arr.length>=n ? mean(arr.slice(-n)) : null;
    const resampleMonthly = (pairs) => {
      const map = new Map();
      for (const [ts, price] of pairs) {
        const d = new Date(ts);
        const key = d.getUTCFullYear() + '-' + String(d.getUTCMonth()+1).padStart(2,'0');
        map.set(key, { date: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0)), close: price });
      }
      return Array.from(map.values()).sort((a,b)=>a.date-b.date);
    };
    const last = (arr) => arr[arr.length-1];

    // ETFs from Stooq
    const spyCsv = await fetchText('https://stooq.com/q/d/l/?s=spy.us&i=m');
    const veaCsv = await fetchText('https://stooq.com/q/d/l/?s=vea.us&i=m');
    const bndCsv = await fetchText('https://stooq.com/q/d/l/?s=bnd.us&i=m');
    const spy = parseStooqCSV(spyCsv);
    const vea = parseStooqCSV(veaCsv);
    const bnd = parseStooqCSV(bndCsv);
    const spyRet12 = ret12(spy);
    const veaRet12 = ret12(vea);
    const bndRet12 = ret12(bnd);
    const spySMA10ok = (()=>{ const x = smaLast(spy.map(x=>x.close), 10); return x!=null && last(spy).close > x; })();
    const veaSMA10ok = (()=>{ const x = smaLast(vea.map(x=>x.close), 10); return x!=null && last(vea).close > x; })();

    const candidates = [
      { key: 'SPY', ret12: spyRet12, trendOk: spySMA10ok },
      { key: 'VEA', ret12: veaRet12, trendOk: veaSMA10ok },
      { key: 'BND', ret12: bndRet12, trendOk: true },
    ].sort((a,b)=> (b.ret12??-999) - (a.ret12??-999));

    let etfChoice = candidates[0].key;
    let etfRet12 = candidates[0].ret12;
    let trendOk = candidates[0].trendOk;
    if (etfRet12==null || etfRet12<0 || (etfChoice!=='BND' && !trendOk)) {
      etfChoice = 'BND'; etfRet12 = bndRet12; trendOk = true;
    }

    const cgMC = async (id, days=450) => {
      const j = await fetchJSON(`https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=${days}&interval=daily`, cgHeaders);
      return j.prices;
    };
    const btcP = await cgMC('bitcoin');
    const ethP = await cgMC('ethereum');
    const btcDaily = btcP.map(p=>p[1]);
    const ethDaily = ethP.map(p=>p[1]);
    const sma200 = (arr)=> (arr.length>=200? arr.slice(-200).reduce((a,b)=>a+b,0)/200: null);
    const btcSMA200 = sma200(btcDaily);
    const ethSMA200 = sma200(ethDaily);
    const btcAbove200 = btcSMA200!=null && (btcDaily[btcDaily.length-1] > btcSMA200);
    const ethAbove200 = ethSMA200!=null && (ethDaily[ethDaily.length-1] > ethSMA200);

    // Stablecoins
    const scIds = ['tether','usd-coin','dai'];
    let scNow = 0, scAgo = 0;
    for (const id of scIds) {
      const j = await fetchJSON(`https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=31&interval=daily`, cgHeaders);
      const caps = j.market_caps || [];
      if (caps.length>=2) { scAgo += caps[0][1]; scNow += caps[caps.length-1][1]; }
    }
    const global = await fetchJSON('https://api.coingecko.com/api/v3/global', cgHeaders);
    const totalNow = global?.data?.total_market_cap?.usd || 0;
    const scDeltaPP = totalNow>0 ? ((scNow - scAgo)/totalNow)*100 : 0;

    // Funding
    const fund = await fetchJSON('https://fapi.binance.com/fapi/v1/fundingRate?symbol=BTCUSDT&limit=50');
    const fundValues = fund.map(x=>parseFloat(x.fundingRate||'0')).filter(x=>!isNaN(x));
    const fundAvg = mean(fundValues);
    const fundingNonNeg = fundAvg >= 0;

    // Alts
    const resampleMonthly2 = (pairs)=>{ const m=new Map(); for(const [ts, price] of pairs){ const d=new Date(ts); const k=d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0'); m.set(k, {date:new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0)), close:price}); } return Array.from(m.values()).sort((a,b)=>a.date-b.date); };
    const toMonthly = (pairs)=> resampleMonthly2(pairs);
    const ret6mFromPairs = (pairs)=>{ const m=toMonthly(pairs); if(m.length<7) return null; return (m[m.length-1].close / m[m.length-7].close - 1); };
    const above200FromPairs = (pairs)=>{ const prices=pairs.map(p=>p[1]); if (prices.length<200) return false; const sma=prices.slice(-200).reduce((a,b)=>a+b,0)/200; return prices[prices.length-1] > sma; };
    const altIds = ['binancecoin','solana','ripple','cardano','dogecoin','tron','toncoin','avalanche-2','polkadot','chainlink','litecoin','polygon-pos'];
    const altData = [];
    for (const id of altIds) {
      try { const pairs = await cgMC(id, 450); altData.push({ id, pairs }); } catch(e) {}
    }
    const alts = altData.map(({id, pairs})=>({ id, name: id.replace(/-/g,' ').replace(/\b\w/g, c=>c.toUpperCase()), symbol: id.split('-')[0].slice(0,4), ret6m: ret6mFromPairs(pairs), above200: above200FromPairs(pairs) }))
      .filter(x=>x.ret6m!=null && x.above200)
      .sort((a,b)=> b.ret6m - a.ret6m);

    let score = 0;
    if (btcAbove200) score += 1;
    if (ethAbove200) score += 1;
    if (fundingNonNeg) score += 1;
    if (scDeltaPP < 0.25) score += 1;
    if (scDeltaPP > 0.50) score -= 1;
    const mode = score>=2 ? 'GREEN' : (score>=1 ? 'YELLOW' : 'RED');

    const n = Math.min(btcDaily.length, ethDaily.length, 61);
    const btcRet = []; for (let i=btcDaily.length-n+1;i<btcDaily.length;i++) { btcRet.push(btcDaily[i]/btcDaily[i-1]-1); }
    const ethRet = []; for (let i=ethDaily.length-n+1;i<ethDaily.length;i++) { ethRet.push(ethDaily[i]/ethDaily[i-1]-1); }
    const portRet = btcRet.map((r,i)=> 0.7*r + 0.3*ethRet[i]);
    const portVol60d = (std(portRet) * Math.sqrt(365)) || null;
    const leverageAllowed = (mode==='GREEN' && portVol60d!=null && portVol60d < 0.12);

    const payload = { timestamp: new Date().toISOString(), mode, score,
      signals: { btc_above200: btcAbove200, eth_above200: ethAbove200, funding_nonneg: fundingNonNeg, stablecoin_delta_pp: scDeltaPP },
      etf: { final_choice: etfChoice, ret12: etfRet12, trend_ok: trendOk },
      crypto: { alts, port_vol_60d: portVol60d },
      leverage_allowed: leverageAllowed,
    };

    res.status(200).json(payload);
  } catch (err) {
    res.status(500).json({ error: true, message: err.message || String(err) });
  }
}
