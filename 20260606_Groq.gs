/**
 * Groq.gs — v2.0 — 2026-05-26
 * Broker Analyst V2 — ANALYSIS AGENT (AI verdicts)
 *
 * Domain: turn ticker data + strategy context into a verdict. Nothing else.
 * Replaceable: to swap Groq for Claude, only this file changes.
 *
 * Every prompt is portfolio-aware — it injects:
 *   - the ticker's current weight vs target (from Portfolio state)
 *   - sector overweight/underweight status
 *   - Action Queue priority (reduce/add/monitor)
 *   - client profile (horizon, drawdown tolerance, EU restrictions)
 *
 * Output is strict JSON so the Briefing Agent can render it directly.
 */

// ============================================================
//  LOW-LEVEL GROQ CALL
// ============================================================

/** Send messages to Groq, return raw text response or null. */
function groqChat_(systemPrompt, userPrompt) {
  const payload = {
    model: CONFIG.GROQ_MODEL,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: userPrompt },
    ],
    temperature: 0.4,        // some variation, not too random
    max_tokens: 512,
    response_format: { type: 'json_object' },
  };
  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + CONFIG.GROQ_KEY },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  };
  try {
    const resp = UrlFetchApp.fetch(CONFIG.GROQ_URL, options);
    if (resp.getResponseCode() !== 200) {
      Logger.log('Groq HTTP ' + resp.getResponseCode() + ': ' + resp.getContentText().slice(0, 200));
      return null;
    }
    const data = JSON.parse(resp.getContentText());
    return data.choices && data.choices[0] ? data.choices[0].message.content : null;
  } catch (e) {
    Logger.log('Groq error: ' + e.message);
    return null;
  }
}

// ============================================================
//  STRATEGY CONTEXT BUILDER
// ============================================================

/**
 * Builds the strategy context string for a given ticker.
 * Pulls from ACTION_QUEUE + SECTOR_TARGETS + live portfolio weight.
 * portfolioWeight: current % weight of this ticker (number) or null.
 * sectorWeight: current % of the ticker's sector (number) or null.
 */
function buildTickerContext_(symbol, portfolioWeight, sectorWeight) {
  const sector = SECTOR_MAP[symbol] || 'Unknown';
  const target = SECTOR_TARGETS[sector];
  let lines = [];

  // Position weight
  if (portfolioWeight != null) {
    lines.push('Current portfolio weight: ' + portfolioWeight.toFixed(1) + '%.');
  }

  // Action Queue membership
  const inReduce  = ACTION_QUEUE.reduce.find(function(x){ return x.ticker === symbol; });
  const inAdd     = ACTION_QUEUE.add.find(function(x){ return x.ticker === symbol; });
  const inMonitor = ACTION_QUEUE.monitor.find(function(x){ return x.ticker === symbol; });
  if (inReduce) {
    lines.push('ACTION QUEUE: REDUCE to ' + inReduce.target + '. Reason: ' + inReduce.reason +
      (inReduce.deadline ? ' Deadline: ' + inReduce.deadline + '.' : ''));
  } else if (inAdd) {
    lines.push('ACTION QUEUE: ADD to ' + inAdd.target + '. Reason: ' + inAdd.reason);
  } else if (inMonitor) {
    lines.push('ACTION QUEUE: MONITOR. ' + inMonitor.reason);
  }

  // Sector status
  if (target && sectorWeight != null) {
    let status = 'on target';
    if (sectorWeight > target.max) status = 'OVERWEIGHT (target ' + target.min + '-' + target.max + '%)';
    else if (sectorWeight < target.min) status = 'underweight (target ' + target.min + '-' + target.max + '%)';
    lines.push('Sector ' + sector + ': ' + sectorWeight.toFixed(1) + '% — ' + status + '.');
  }

  return lines.join(' ');
}

// ============================================================
//  THE SYSTEM PROMPT
// ============================================================

function analysisSystemPrompt_() {
  return [
    'You are a portfolio analyst for a long-term equity investor.',
    'Client profile: horizon ' + CLIENT_PROFILE.horizon + '; drawdown tolerance ' +
      CLIENT_PROFILE.drawdownTolerance + '; ' + CLIENT_PROFILE.restrictions + '.',
    'Your job: give a verdict that respects the rebalancing strategy, not generic market hype.',
    'If a ticker is in the REDUCE action queue, lean TRIM even if momentum is positive — the goal is concentration control.',
    'If a ticker is in the ADD queue and underweight, lean ADD on any reasonable entry.',
    'Always reference the portfolio weight and sector status in your rationale.',
    'Respond ONLY with valid JSON, no markdown, in this exact shape:',
    '{"verdict":"ADD|HOLD|TRIM","confidence":1-10,"horizon":"SHORT|MEDIUM|LONG","rationale":"one sentence, <=30 words, references weight/sector","key_risk":"one short phrase"}',
  ].join(' ');
}

// ============================================================
//  PUBLIC: ANALYZE ONE TICKER
// ============================================================

/**
 * Produce an AI verdict for one ticker.
 * tickerData: output of getTickerData() from Finnhub.gs
 * portfolioWeight, sectorWeight: numbers (%) or null.
 * Returns { verdict, confidence, horizon, rationale, key_risk } or a safe fallback.
 */
function analyzeTicker(tickerData, portfolioWeight, sectorWeight) {
  const sym = tickerData.symbol;
  const ctx = buildTickerContext_(sym, portfolioWeight, sectorWeight);

  // Compact data block for the model
  const q = tickerData.quote || {};
  const m = tickerData.metrics || {};
  const c = tickerData.consensus || {};
  const dataBlock = [
    'Ticker: ' + sym + ' (' + (SECTOR_MAP[sym] || '?') + ').',
    'Price: ' + (q.price != null ? '$' + q.price : 'N/A') +
      ', daily change ' + (q.changePct != null ? q.changePct.toFixed(1) + '%' : 'N/A') + '.',
    'P/E: ' + (m.pe != null ? m.pe.toFixed(1) : 'N/A') +
      ', beta ' + (m.beta != null ? m.beta.toFixed(2) : 'N/A') +
      ', div yield ' + (m.divYield != null ? m.divYield.toFixed(1) + '%' : 'N/A') + '.',
    (tickerData.pctFrom52High != null ?
      'From 52W high: ' + tickerData.pctFrom52High.toFixed(1) + '%.' : ''),
    'Analyst consensus: ' + (c.label || 'N/A') + '.',
    'STRATEGY CONTEXT: ' + ctx,
  ].join(' ');

  const raw = groqChat_(analysisSystemPrompt_(), dataBlock);
  if (!raw) return fallbackVerdict_(sym, c);

  try {
    const parsed = JSON.parse(raw);
    // Validate shape
    if (!parsed.verdict) return fallbackVerdict_(sym, c);
    parsed.symbol = sym;
    return parsed;
  } catch (e) {
    Logger.log('Groq JSON parse failed for ' + sym + ': ' + raw.slice(0, 120));
    return fallbackVerdict_(sym, c);
  }
}

/** Rule-based fallback if Groq is unavailable or returns bad JSON. */
function fallbackVerdict_(symbol, consensus) {
  const inReduce = ACTION_QUEUE.reduce.find(function(x){ return x.ticker === symbol; });
  const inAdd    = ACTION_QUEUE.add.find(function(x){ return x.ticker === symbol; });
  let verdict = 'HOLD';
  if (inReduce) verdict = 'TRIM';
  else if (inAdd) verdict = 'ADD';
  return {
    symbol: symbol,
    verdict: verdict,
    confidence: 5,
    horizon: 'MEDIUM',
    rationale: 'Rule-based fallback (AI unavailable): follows Action Queue priority.',
    key_risk: 'AI analysis not available',
    fallback: true,
  };
}

// ============================================================
//  SELF-TEST
// ============================================================

function testGroq() {
  Logger.log('--- Testing Groq Analysis Agent ---');
  var d = getTickerData('RKLB');     // RKLB is in REDUCE queue with deadline
  var v = analyzeTicker(d, 4.8, 10.8); // weight 4.8%, Industrials sector ~10.8%
  Logger.log('RKLB verdict: ' + v.verdict + ' (conf ' + v.confidence + ', ' + v.horizon + ')');
  Logger.log('RKLB rationale: ' + v.rationale);
  Logger.log('RKLB key risk: ' + v.key_risk);
  Logger.log('Fallback used: ' + (v.fallback ? 'YES' : 'no'));

  var d2 = getTickerData('NVDA');    // NVDA is in ADD queue
  var v2 = analyzeTicker(d2, 1.6, 33.5); // weight 1.6%, IT sector overweight 33.5%
  Logger.log('NVDA verdict: ' + v2.verdict + ' (conf ' + v2.confidence + ')');
  Logger.log('NVDA rationale: ' + v2.rationale);
}
