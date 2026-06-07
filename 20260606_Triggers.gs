/**
 * Triggers.gs — v2.0 — 2026-05-31
 * Broker Analyst V2 — TRIGGER AGENT (Communication Engine, module 03)
 *
 * Domain: watch price/macro thresholds and fire strategy-relevant alerts to Yura.
 * Runs every hour during trading hours (08:00–22:00 CET) on trading days.
 * All alerts are deduplicated — Yura never gets the same alert twice in a row.
 *
 * Trigger types:
 *   1. PRICE MOVE      — daily change >= ±3% for portfolio tickers
 *   2. REBALANCING     — sector or ticker deviation >= 3pp from target
 *   3. PROFIT TAKE     — position gain >= 100%
 *   4. NEAR 52W HIGH   — price within 2% of 52-week high
 *   5. 52W BREAKOUT    — price above 52-week high
 *   6. VIX MACRO       — VIX crosses fear (25) or greed (13) threshold
 *   7. RKLB TIMING     — SpaceX IPO window (fires once ~10 Jun)
 *
 * Dependencies: Config.gs, Utils.gs, Finnhub.gs, Portfolio.gs, MorningBrief.gs
 * Dedup state: Script Properties key 'TRIGGER_STATE' (JSON)
 * Log: BA_V2_System_Log → Trigger_Log sheet
 */

// ============================================================
//  1. ENTRY POINT  (called by hourly time trigger)
// ============================================================

/**
 * Main entry. Checks all trigger types and sends relevant alerts.
 * Safe to call any time — skips if not a trading day or outside hours.
 */
function checkAllTriggers() {
  if (!isTradingDay_()) return;
  if (!isTradingHours_()) return;

  const portfolio = getPortfolioState();
  if (!portfolio) {
    Logger.log('checkAllTriggers: no portfolio state. Skipping.');
    return;
  }

  const state = getTriggerState_();
  const alerts = [];

  // Run all checks — collect alerts
  try { checkPriceMoves_(portfolio, state, alerts); }    catch(e) { Logger.log('checkPriceMoves_ error: ' + e.message); }
  try { checkRebalancing_(portfolio, state, alerts); }   catch(e) { Logger.log('checkRebalancing_ error: ' + e.message); }
  try { checkProfitTake_(portfolio, state, alerts); }    catch(e) { Logger.log('checkProfitTake_ error: ' + e.message); }
  try { check52wLevels_(portfolio, state, alerts); }     catch(e) { Logger.log('check52wLevels_ error: ' + e.message); }
  try { checkVixMacro_(state, alerts); }                 catch(e) { Logger.log('checkVixMacro_ error: ' + e.message); }
  try { checkRklbTiming_(portfolio, state, alerts); }    catch(e) { Logger.log('checkRklbTiming_ error: ' + e.message); }

  // Send and log
  alerts.forEach(function(alert) {
    try {
      sendTelegramMessage_(alert.text);
      logTrigger_(alert.type, alert.ticker, alert.value, alert.threshold, alert.text, 'SENT');
    } catch(e) {
      logTrigger_(alert.type, alert.ticker, alert.value, alert.threshold, '', 'ERROR: ' + e.message);
    }
  });

  // Save updated dedup state
  saveTriggerState_(state);

  if (alerts.length > 0) {
    Logger.log('checkAllTriggers: sent ' + alerts.length + ' alert(s).');
  }
}

// ============================================================
//  2. TRADING HOURS CHECK
// ============================================================

function isTradingHours_() {
  const now = new Date();
  const h = parseInt(Utilities.formatDate(now, CONFIG.TIMEZONE, 'H'), 10);
  const m = parseInt(Utilities.formatDate(now, CONFIG.TIMEZONE, 'm'), 10);
  const minutes = h * 60 + m;
  return minutes >= 14 * 60 + 30 && minutes < 22 * 60;
}

// ============================================================
//  3. TRIGGER CHECKS
// ============================================================

// ---- 3a. PRICE MOVE ----

/**
 * Fires when a portfolio ticker moves >= ±3% in a single day.
 * Dedup key: PRICE_MOVE_[TICKER] = last alerted change rounded to 0.5%
 */
function checkPriceMoves_(portfolio, state, alerts) {
  portfolio.positions.forEach(function(pos) {
    if (pos.weight < 0.5) return; // skip tiny positions

    let quote;
    try {
      quote = getFinnhubQuote_(pos.ticker);
      Utilities.sleep(CONFIG.FINNHUB_DELAY_MS);
    } catch(e) { return; }

    if (!quote || quote.dp == null) return;

    const changePct = quote.dp;
    if (Math.abs(changePct) < TRIGGERS.PRICE_MOVE_PCT) return;

    // Dedup: only alert if change moved by >0.5pp since last alert
    const dedupKey = 'PRICE_MOVE_' + pos.ticker;
    const lastAlerted = state[dedupKey] || 0;
    if (Math.abs(changePct - lastAlerted) < 0.5) return;

    state[dedupKey] = +changePct.toFixed(1);

    const direction = changePct > 0 ? '📈' : '📉';
    const sign = changePct > 0 ? '+' : '';
    const actionQueue = getTickerActionQueueEntry_(pos.ticker);
    const hint = buildPriceActionHint_(pos.ticker, changePct, pos.weight, actionQueue);

    alerts.push({
      type: 'PRICE_MOVE',
      ticker: pos.ticker,
      value: changePct,
      threshold: TRIGGERS.PRICE_MOVE_PCT,
      text: direction + ' ' + pos.ticker + ' — ЦІНОВИЙ РУХ\n' +
            pos.company + '\n' +
            'Ціна: $' + quote.c.toFixed(2) + ' (' + sign + changePct.toFixed(1) + '% сьогодні)\n' +
            'Ваша вага: ' + pos.weight + '%\n' +
            '📌 ' + hint,
    });
  });
}

function buildPriceActionHint_(ticker, changePct, weight, aqEntry) {
  if (!aqEntry) return 'Стежте за продовженням руху.';
  if (aqEntry.type === 'reduce' && changePct > 0) return 'Рух вгору — можливість для поступового зменшення до ' + aqEntry.target + '.';
  if (aqEntry.type === 'reduce' && changePct < 0) return 'Падіння не змінює план — продовжуйте поступове зменшення.';
  if (aqEntry.type === 'add' && changePct < 0) return 'Просадка — можливість для додавання до цілі ' + aqEntry.target + '.';
  if (aqEntry.type === 'add' && changePct > 0) return 'Зростання — зачекайте кращої точки входу.';
  return 'Стежте за продовженням руху.';
}

// ---- 3b. REBALANCING ----

/**
 * Fires when a sector deviates >= 3pp from its target band.
 * One alert per sector per day (dedup by date).
 */
function checkRebalancing_(portfolio, state, alerts) {
  // Only fire on Mondays
  const dayOfWeek = parseInt(Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'u'), 10);
  if (dayOfWeek !== 1) return; // 1 = Monday
  
  const today = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');

  portfolio.sectors.forEach(function(s) {
    if (s.status === 'on-target' || s.status === 'unknown') return;
    if (Math.abs(s.gap) < TRIGGERS.REBALANCE_DEVIATION) return;

    const dedupKey = 'REBAL_' + s.sector + '_' + today;
    if (state[dedupKey]) return;
    state[dedupKey] = true;

    // Find biggest offender ticker in this sector
    const sectorPositions = portfolio.positions
      .filter(function(p) { return p.sector === s.sector; })
      .sort(function(a, b) { return b.weight - a.weight; });

    const topTicker = sectorPositions[0] ? sectorPositions[0].ticker : '';
    const direction = s.status === 'overweight' ? 'перевищує' : 'нижче';
    const emoji = s.status === 'overweight' ? '⚖️' : '📉';
    const targetStr = s.min + '–' + s.max + '%';
    const gapStr = (s.gap > 0 ? '+' : '') + s.gap + 'pp';

    alerts.push({
      type: 'REBALANCING',
      ticker: topTicker,
      value: s.current,
      threshold: TRIGGERS.REBALANCE_DEVIATION,
      text: emoji + ' REBALANCING — ' + s.label.toUpperCase() + '\n' +
            'Поточна вага: ' + s.current + '% | Ціль: ' + targetStr + ' | Відхилення: ' + gapStr + '\n' +
            (topTicker ? 'Найбільша позиція: ' + topTicker + ' (' + sectorPositions[0].weight + '%)\n' : '') +
            '📌 Стратегія: ' + (s.status === 'overweight' ? 'поступово зменшити сектор до ' + s.max + '%' : 'розглянути додавання до ' + s.min + '%'),
    });
  });
}

// ---- 3c. PROFIT TAKE ----

/**
 * Fires when a position gain >= 100% (configurable via TRIGGERS.PROFIT_TAKE_PCT).
 * Dedup: once per ticker per week.
 */
function checkProfitTake_(portfolio, state, alerts) {
  const weekKey = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-ww');

  // Variant B: skip tickers already covered by ACTION_QUEUE reduce / hold / timing
  // These positions are intentionally held or already being trimmed — no duplicate signal needed.
  const excludedCategories = ['reduce', 'hold', 'timing'];
  const excludedTickers = {};
  excludedCategories.forEach(function(cat) {
    (ACTION_QUEUE[cat] || []).forEach(function(item) {
      excludedTickers[item.ticker] = cat;
    });
  });

  portfolio.positions.forEach(function(pos) {
    if (pos.gain == null) return;
    if (pos.gain < TRIGGERS.PROFIT_TAKE_PCT) return;
    if (pos.weight < 0.5) return;

    // Skip if already covered by ACTION_QUEUE instruction
    if (excludedTickers[pos.ticker]) {
      Logger.log('PROFIT_TAKE skipped for ' + pos.ticker + ' — covered by ACTION_QUEUE.' + excludedTickers[pos.ticker]);
      return;
    }

    const dedupKey = 'PROFIT_' + pos.ticker + '_' + weekKey;
    if (state[dedupKey]) return;
    state[dedupKey] = true;

    let quote;
    try {
      quote = getFinnhubQuote_(pos.ticker);
      Utilities.sleep(CONFIG.FINNHUB_DELAY_MS);
    } catch(e) {}

    const priceStr = (quote && quote.c) ? '$' + quote.c.toFixed(2) : 'н/д';

    alerts.push({
      type: 'PROFIT_TAKE',
      ticker: pos.ticker,
      value: pos.gain,
      threshold: TRIGGERS.PROFIT_TAKE_PCT,
      text: '💰 ' + pos.ticker + ' — PROFIT TAKE SIGNAL\n' +
            pos.company + ' | Ваш gain: +' + pos.gain + '%\n' +
            'Ціна: ' + priceStr + ' | Поріг +' + TRIGGERS.PROFIT_TAKE_PCT + '% досягнуто\n' +
            'Ваша вага: ' + pos.weight + '%\n' +
            '📌 Розгляньте фіксацію частини позиції',
    });
  });
}

// ---- 3d. 52W LEVELS ----

/**
 * Fires when price is within 2% of 52W high (warning) or breaks above (breakout).
 * Dedup: breakout stored with price; near-high stored per day.
 */
function check52wLevels_(portfolio, state, alerts) {
  const today = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');

  // Only check top positions by weight to conserve Finnhub quota
  const topPositions = portfolio.positions
    .filter(function(p) { return p.weight >= 1.0; })
    .slice(0, 15);

  topPositions.forEach(function(pos) {
    let metrics;
    try {
      metrics = getFinnhubMetrics_(pos.ticker);
      Utilities.sleep(CONFIG.FINNHUB_DELAY_MS);
    } catch(e) { return; }

    if (!metrics || !metrics['52WeekHigh']) return;

    let quote;
    try {
      quote = getFinnhubQuote_(pos.ticker);
      Utilities.sleep(CONFIG.FINNHUB_DELAY_MS);
    } catch(e) { return; }

    if (!quote || !quote.c) return;

    const high52w = metrics['52WeekHigh'];
    const price = quote.c;
    const distPct = ((high52w - price) / high52w) * 100;

    // Breakout
    if (price > high52w) {
      const breakoutKey = 'BREAKOUT_' + pos.ticker + '_' + Math.round(price);
      if (!state[breakoutKey]) {
        state[breakoutKey] = true;
        alerts.push({
          type: '52W_BREAKOUT',
          ticker: pos.ticker,
          value: price,
          threshold: high52w,
          text: '🚀 ' + pos.ticker + ' — 52W BREAKOUT\n' +
                pos.company + '\n' +
                'Ціна: $' + price.toFixed(2) + ' | 52W High: $' + high52w.toFixed(2) + '\n' +
                'Ваша вага: ' + pos.weight + '%\n' +
                '📌 Пробій річного максимуму — стежте за підтвердженням',
        });
      }
      return;
    }

    // Near 52W high
    if (distPct <= TRIGGERS.NEAR_52W_PCT) {
      const nearKey = 'NEAR52W_' + pos.ticker + '_' + today;
      if (!state[nearKey]) {
        state[nearKey] = true;
        alerts.push({
          type: 'NEAR_52W_HIGH',
          ticker: pos.ticker,
          value: distPct,
          threshold: TRIGGERS.NEAR_52W_PCT,
          text: '📊 ' + pos.ticker + ' — NEAR 52W HIGH\n' +
                pos.company + '\n' +
                'Ціна: $' + price.toFixed(2) + ' | 52W High: $' + high52w.toFixed(2) + ' (-' + distPct.toFixed(1) + '%)\n' +
                'Ваша вага: ' + pos.weight + '%\n' +
                '📌 Наближення до річного максимуму — можливість для часткової фіксації',
        });
      }
    }
  });
}

// ---- 3e. VIX MACRO ----

/**
 * Fires when VIX crosses fear (>25) or greed (<13) thresholds.
 * Dedup: once per threshold crossing per week.
 */
function checkVixMacro_(state, alerts) {
  const weekKey = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-ww');

  let vix;
  try {
    vix = getFredLatestValue_('VIXCLS');
  } catch(e) {
    Logger.log('VIX fetch error: ' + e.message);
    return;
  }

  if (!vix) return;

  if (vix > TRIGGERS.VIX_FEAR) {
    const dedupKey = 'VIX_FEAR_' + weekKey;
    if (!state[dedupKey]) {
      state[dedupKey] = true;
      alerts.push({
        type: 'VIX_MACRO',
        ticker: 'VIX',
        value: vix,
        threshold: TRIGGERS.VIX_FEAR,
        text: '📊 MACRO ALERT — VIX ' + vix.toFixed(1) + '\n' +
              'Ринок в зоні страху (поріг: ' + TRIGGERS.VIX_FEAR + ').\n' +
              'Ваші захисні позиції: MRK, PM, RTX\n' +
              '📌 Розгляньте збільшення захисних позицій або утримання кешу',
      });
    }
  } else if (vix < TRIGGERS.VIX_GREED) {
    const dedupKey = 'VIX_GREED_' + weekKey;
    if (!state[dedupKey]) {
      state[dedupKey] = true;
      alerts.push({
        type: 'VIX_MACRO',
        ticker: 'VIX',
        value: vix,
        threshold: TRIGGERS.VIX_GREED,
        text: '📊 MACRO ALERT — VIX ' + vix.toFixed(1) + '\n' +
              'Ринок в зоні жадібності (поріг: ' + TRIGGERS.VIX_GREED + ').\n' +
              '📌 Ринок перегрітий — будьте обережні з новими покупками',
      });
    }
  }
}

// ---- 3f. RKLB TIMING (SpaceX IPO window) ----

/**
 * Fires once around signalDate (±2 days).
 * This is a one-time strategic signal, not a recurring trigger.
 */
function checkRklbTiming_(portfolio, state, alerts) {
  const rklb = ACTION_QUEUE.timing[0];
  if (!rklb || rklb.ticker !== 'RKLB') return;

  const dedupKey = 'RKLB_TIMING_2026';
  if (state[dedupKey]) return; // already fired

  const today = new Date();
  const signalDate = new Date(rklb.signalDate);
  const diffDays = (signalDate - today) / (1000 * 60 * 60 * 24);

  if (diffDays > 2 || diffDays < -2) return; // only fire ±2 days around signal date

  state[dedupKey] = true;
  const weight = getTickerWeight_(portfolio, 'RKLB') || rklb.current;

  alerts.push({
    type: 'RKLB_TIMING',
    ticker: 'RKLB',
    value: weight,
    threshold: 0,
    text: '🚀 RKLB — PRE-IPO WINDOW\n' +
          'SpaceX IPO очікується ~12 червня. RKLB як space-proxy.\n' +
          'Поточна вага: ' + weight + '% | Рекомендована: ' + rklb.target + '\n' +
          '📌 Вікно для зменшення: до 8 червня',
  });
}

// ============================================================
//  4. ACTION QUEUE HELPER
// ============================================================

/**
 * Finds a ticker's entry in ACTION_QUEUE across all categories.
 * Returns { type, target } or null.
 */
function getTickerActionQueueEntry_(ticker) {
  const categories = ['reduce', 'add', 'timing', 'parked'];
  for (let i = 0; i < categories.length; i++) {
    const cat = categories[i];
    const items = ACTION_QUEUE[cat] || [];
    for (let j = 0; j < items.length; j++) {
      if (items[j].ticker === ticker) {
        return { type: cat, target: items[j].target || null };
      }
    }
  }
  return null;
}

// ============================================================
//  5. FRED HELPER  (VIX fetch)
// ============================================================

/**
 * Fetches the latest observation value for a FRED series.
 * Returns the numeric value or null.
 */
function getFredLatestValue_(seriesId) {
  const url = CONFIG.FRED_BASE +
    '?series_id=' + seriesId +
    '&sort_order=desc&limit=5&file_type=json';

  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const data = JSON.parse(resp.getContentText());

  if (!data || !data.observations) return null;

  // Find latest non-empty observation
  for (let i = 0; i < data.observations.length; i++) {
    const val = parseFloat(data.observations[i].value);
    if (!isNaN(val)) return val;
  }
  return null;
}

// ============================================================
//  6. DEDUP STATE  (Script Properties)
// ============================================================

function getTriggerState_() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty('TRIGGER_STATE');
    return raw ? JSON.parse(raw) : {};
  } catch(e) {
    return {};
  }
}

function saveTriggerState_(state) {
  // Prune old daily keys (older than 7 days) to keep JSON small
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  const cutoffStr = Utilities.formatDate(cutoff, CONFIG.TIMEZONE, 'yyyy-MM-dd');

  Object.keys(state).forEach(function(key) {
    // Keys with date suffix yyyy-MM-dd
    const m = key.match(/(\d{4}-\d{2}-\d{2})$/);
    if (m && m[1] < cutoffStr) delete state[key];
  });

  PropertiesService.getScriptProperties().setProperty('TRIGGER_STATE', JSON.stringify(state));
}

// ============================================================
//  7. LOGGING
// ============================================================

function logTrigger_(type, ticker, value, threshold, msgSent, status) {
  try {
    const ss    = SpreadsheetApp.openById(SYSTEM_LOG_ID);
    const sheet = ss.getSheetByName('Trigger_Log');
    if (!sheet) return;
    const tz = CONFIG.TIMEZONE;
    sheet.appendRow([
      Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss'),
      type,
      ticker || '',
      value != null ? value : '',
      threshold != null ? threshold : '',
      msgSent ? msgSent.substring(0, 200) : '',
      status,
    ]);
  } catch(e) {
    Logger.log('logTrigger_ failed: ' + e.message);
  }
}

// ============================================================
//  8. TRIGGER SETUP  (run once manually)
// ============================================================

/**
 * Installs an hourly trigger for checkAllTriggers.
 * Runs every hour — the function itself checks trading hours/days.
 */
function setupTriggerAgent() {
  // Remove existing
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'checkAllTriggers') {
      ScriptApp.deleteTrigger(t);
      Logger.log('Deleted existing trigger for checkAllTriggers');
    }
  });

  ScriptApp.newTrigger('checkAllTriggers')
    .timeBased()
    .everyHours(1)
    .create();

  Logger.log('✅ Hourly trigger set: checkAllTriggers fires every hour.');
}

// ============================================================
//  9. SELF-TEST  (no Telegram send)
// ============================================================

/**
 * Simulates trigger check on current portfolio state.
 * Logs which alerts WOULD fire. Does NOT send to Telegram.
 */
function testTriggers() {
  Logger.log('=== testTriggers() START ===');

  const portfolio = getPortfolioState();
  if (!portfolio) {
    Logger.log('No portfolio state. Run refreshPortfolioFromDrive() first.');
    return;
  }

  const state = {}; // empty state = no dedup, show everything that qualifies
  const alerts = [];

  try { checkRebalancing_(portfolio, state, alerts); } catch(e) { Logger.log('rebalancing error: ' + e.message); }
  try { checkProfitTake_(portfolio, state, alerts); }  catch(e) { Logger.log('profittake error: ' + e.message); }
  try { checkRklbTiming_(portfolio, state, alerts); }  catch(e) { Logger.log('rklb error: ' + e.message); }

  // Skip live API calls (price move, 52w, VIX) in offline test
  Logger.log('Alerts that would fire (rebalancing + profit-take + timing only):');
  if (alerts.length === 0) {
    Logger.log('  None.');
  } else {
    alerts.forEach(function(a, i) {
      Logger.log('--- Alert ' + (i+1) + ' [' + a.type + '] ---');
      Logger.log(a.text);
    });
  }

  Logger.log('=== testTriggers() END ===');
}