/**
 * Finnhub.gs — v2.0 — 2026-05-26
 * Broker Analyst V2 — DATA AGENT (market data)
 *
 * Domain: fetch market data from Finnhub. Nothing else.
 * No analysis, no messaging, no strategy logic — just data in, data out.
 *
 * Rate limit: 60 req/min free tier. We pause CONFIG.FINNHUB_DELAY_MS
 * between calls. 36 tickers x 4 calls = 144 calls ~= 2.6 min per full sweep.
 *
 * Other agents call: getTickerData(symbol) for one ticker, or
 * getBatchData(symbols) for a list (with built-in pacing).
 */

// ============================================================
//  LOW-LEVEL FETCH
// ============================================================

/** Generic Finnhub GET. Returns parsed JSON or null on failure. */
function finnhubGet_(path) {
  const url = CONFIG.FINNHUB_BASE + path +
    (path.indexOf('?') === -1 ? '?' : '&') + 'token=' + CONFIG.FINNHUB_KEY;
  try {
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const code = resp.getResponseCode();
    if (code === 200) {
      return JSON.parse(resp.getContentText());
    }
    if (code === 429) {
      Logger.log('Finnhub 429 rate limit on ' + path + ' — pausing 5s');
      Utilities.sleep(5000);
      return null;
    }
    Logger.log('Finnhub HTTP ' + code + ' on ' + path);
    return null;
  } catch (e) {
    Logger.log('Finnhub fetch error on ' + path + ': ' + e.message);
    return null;
  }
}

// ============================================================
//  INDIVIDUAL ENDPOINTS
// ============================================================

/** Current price + daily change. */
function fhQuote_(symbol) {
  const d = finnhubGet_('/quote?symbol=' + symbol);
  if (!d || d.c === 0) return null;
  return {
    price:      d.c,    // current
    change:     d.d,    // change absolute
    changePct:  d.dp,   // change percent
    high:       d.h,    // day high
    low:        d.l,    // day low
    open:       d.o,    // day open
    prevClose:  d.pc,   // previous close
  };
}

/** Fundamental metrics: P/E, 52W high/low, beta, etc. */
function fhMetrics_(symbol) {
  const d = finnhubGet_('/stock/metric?symbol=' + symbol + '&metric=all');
  if (!d || !d.metric) return null;
  const m = d.metric;
  return {
    pe:          m.peBasicExclExtraTTM || m.peTTM || null,
    high52:      m['52WeekHigh'] || null,
    low52:       m['52WeekLow'] || null,
    beta:        m.beta || null,
    divYield:    m.currentDividendYieldTTM || m.dividendYieldIndicatedAnnual || null,
    marketCap:   m.marketCapitalization || null,
  };
}

/** Analyst consensus — most recent recommendation row. */
function fhConsensus_(symbol) {
  const d = finnhubGet_('/stock/recommendation?symbol=' + symbol);
  if (!d || !d.length) return null;
  const r = d[0]; // most recent
  const total = (r.strongBuy||0)+(r.buy||0)+(r.hold||0)+(r.sell||0)+(r.strongSell||0);
  if (!total) return null;
  const bullish = (r.strongBuy||0)+(r.buy||0);
  const bearish = (r.sell||0)+(r.strongSell||0);
  let label = 'HOLD';
  if (bullish / total >= 0.7) label = 'STRONG BUY';
  else if (bullish / total >= 0.5) label = 'BUY';
  else if (bearish / total >= 0.5) label = 'SELL';
  return {
    label: label,
    strongBuy: r.strongBuy||0, buy: r.buy||0, hold: r.hold||0,
    sell: r.sell||0, strongSell: r.strongSell||0,
    period: r.period,
  };
}

/** Next earnings date for a symbol (within ~90 days). */
function fhEarningsDate_(symbol) {
  const from = todayISO_();
  const to = dateOffsetISO_(90);
  const d = finnhubGet_('/calendar/earnings?symbol=' + symbol + '&from=' + from + '&to=' + to);
  if (!d || !d.earningsCalendar || !d.earningsCalendar.length) return null;
  const e = d.earningsCalendar[0];
  return {
    date:    e.date,
    epsEst:  e.epsEstimate,
    revEst:  e.revenueEstimate,
    hour:    e.hour, // bmo / amc
  };
}

/** Latest news headlines (last 7 days), capped at 3. */
function fhNews_(symbol) {
  const from = dateOffsetISO_(-7);
  const to = todayISO_();
  const d = finnhubGet_('/company-news?symbol=' + symbol + '&from=' + from + '&to=' + to);
  if (!d || !d.length) return [];
  return d.slice(0, 3).map(function(n) {
    return { headline: n.headline, source: n.source, url: n.url, datetime: n.datetime };
  });
}

// ============================================================
//  COMPOSITE — one ticker, all data
// ============================================================

/**
 * Full data bundle for one ticker. Used by Analysis Agent + Briefing.
 * Computes derived fields: % from 52W high/low.
 */
function getTickerData(symbol) {
  const quote = fhQuote_(symbol);
  finnhubPause_();
  const metrics = fhMetrics_(symbol);
  finnhubPause_();
  const consensus = fhConsensus_(symbol);
  finnhubPause_();

  const data = {
    symbol:    symbol,
    sector:    SECTOR_MAP[symbol] || 'Unknown',
    quote:     quote,
    metrics:   metrics,
    consensus: consensus,
    fetchedAt: new Date().toISOString(),
  };

  // Derived: distance from 52W high/low
  if (quote && metrics && metrics.high52 && metrics.low52) {
    data.pctFrom52High = ((quote.price - metrics.high52) / metrics.high52) * 100;
    data.pctFrom52Low  = ((quote.price - metrics.low52) / metrics.low52) * 100;
  }
  return data;
}

/**
 * Batch fetch for a list of symbols. Paced to respect rate limit.
 * Returns { SYMBOL: data, ... }. Skips tickers that return no quote.
 */
function getBatchData(symbols) {
  const out = {};
  for (var i = 0; i < symbols.length; i++) {
    var sym = symbols[i];
    var d = getTickerData(sym);
    if (d && d.quote) out[sym] = d;
    // getTickerData already pauses 3x internally
  }
  return out;
}

// ============================================================
//  MACRO (FRED) — VIX, Fed Rate, 10Y Treasury
//  FRED needs a key for some endpoints; VIX via Finnhub fallback
// ============================================================

/** VIX level via Finnhub quote on ^VIX proxy. Returns number or null. */
function getVIX_() {
  // Finnhub doesn't serve ^VIX on free tier reliably; try, else null.
  const d = finnhubGet_('/quote?symbol=VIXY'); // VIX short-term ETF as proxy
  return d && d.c ? d.c : null;
}

// ============================================================
//  SELF-TEST — run manually (triggers permission prompt first time)
// ============================================================

function testFinnhub() {
  Logger.log('--- Testing Finnhub Data Agent ---');
  var d = getTickerData('NVDA');
  Logger.log('NVDA price: ' + (d.quote ? price_(d.quote.price) : 'N/A'));
  Logger.log('NVDA change: ' + (d.quote ? pctSigned_(d.quote.changePct) : 'N/A'));
  Logger.log('NVDA P/E: ' + (d.metrics ? d.metrics.pe : 'N/A'));
  Logger.log('NVDA 52W high: ' + (d.metrics ? d.metrics.high52 : 'N/A'));
  Logger.log('NVDA from 52W high: ' + (d.pctFrom52High ? d.pctFrom52High.toFixed(1) + '%' : 'N/A'));
  Logger.log('NVDA consensus: ' + (d.consensus ? d.consensus.label : 'N/A'));
  Logger.log('NVDA sector: ' + d.sector);

  var e = fhEarningsDate_('MRK');
  Logger.log('MRK next earnings: ' + (e ? e.date + ' (EPS est ' + e.epsEst + ')' : 'N/A'));
}
