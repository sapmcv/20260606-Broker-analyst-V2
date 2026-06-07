/**
 * Utils.gs — v2.0 — 2026-05-25
 * Broker Analyst V2 — Helper functions
 *
 * Date/time, market status, formatting. No business logic here —
 * just reusable utilities that other files call.
 */

// ============================================================
//  DATE / TIME
// ============================================================

/** Returns today's date in YYYY-MM-DD (Madrid timezone). */
function todayISO_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

/** Returns date N days from now in YYYY-MM-DD. */
function dateOffsetISO_(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

/** Human-readable date for messages, e.g. "Monday, 25 May". */
function prettyDate_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'EEEE, dd MMM');
}

/** Day name only, e.g. "Monday". */
function dayName_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'EEEE');
}

/** Days between two YYYY-MM-DD strings (b - a). */
function daysBetween_(aISO, bISO) {
  const a = new Date(aISO + 'T00:00:00Z');
  const b = new Date(bISO + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}

// ============================================================
//  MARKET STATUS
// ============================================================

/**
 * Is the US market open today? Weekend check + Finnhub holiday check.
 * Morning Brief only fires on trading days.
 * Returns true/false.
 */
function isTradingDay_() {
  // Weekend check (Madrid time)
  const dow = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'u'); // 1=Mon..7=Sun
  if (dow === '6' || dow === '7') return false;

  // Finnhub market status (authoritative — catches US holidays)
  try {
    const url = CONFIG.FINNHUB_BASE + '/stock/market-status?exchange=US&token=' + CONFIG.FINNHUB_KEY;
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (resp.getResponseCode() === 200) {
      const data = JSON.parse(resp.getContentText());
      // data.isOpen reflects current moment; for a 09:15 CET brief the US
      // market is pre-open, so we rely on holiday flag + weekday instead.
      if (data.holiday) return false;
    }
  } catch (e) {
    // If Finnhub fails, fall back to weekday-only check (already passed)
    Logger.log('isTradingDay_ Finnhub check failed: ' + e.message);
  }
  return true;
}

// ============================================================
//  FORMATTING
// ============================================================

/** Progress bar like ▓▓▓▓▓▓░░░░ for a value vs a max (0-100 scale). */
function progressBar_(value, max, segments) {
  segments = segments || 10;
  const filled = Math.min(segments, Math.round((value / max) * segments));
  return '▓'.repeat(filled) + '░'.repeat(segments - filled);
}

/** Format a percentage with sign, e.g. +3.2% or -1.5%. */
function pctSigned_(num, decimals) {
  decimals = (decimals === undefined) ? 1 : decimals;
  const sign = num >= 0 ? '+' : '';
  return sign + num.toFixed(decimals) + '%';
}

/** Format a price like $207.83. */
function price_(num) {
  return '$' + Number(num).toFixed(2);
}

/** Status emoji for sector deviation. */
function sectorStatusEmoji_(current, target) {
  if (current > target.max + TRIGGERS.REBALANCE_DEVIATION) return '🔴';
  if (current < target.min - TRIGGERS.REBALANCE_DEVIATION) return '🟡';
  if (current > target.max || current < target.min) return '🟡';
  return '✅';
}

/** Verdict emoji. */
function verdictEmoji_(verdict) {
  const map = { 'BUY': '🟢', 'STRONG BUY': '🟢', 'ADD': '🟢',
                'HOLD': '⚪', 'NEUTRAL': '⚪',
                'TRIM': '🟡', 'REDUCE': '🟡', 'ALERT': '🟡',
                'SELL': '🔴' };
  return map[String(verdict).toUpperCase()] || '⚪';
}

// ============================================================
//  SCRIPT PROPERTY STATE HELPERS (JSON storage)
// ============================================================

/** Read a JSON-stored Script Property; returns default if missing. */
function getState_(key, fallback) {
  const raw = PropertiesService.getScriptProperties().getProperty(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw); }
  catch (e) { return fallback; }
}

/** Write a JSON-stored Script Property. */
function setState_(key, obj) {
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(obj));
}

// ============================================================
//  RATE-LIMITED SLEEP for Finnhub batches
// ============================================================

function finnhubPause_() {
  Utilities.sleep(CONFIG.FINNHUB_DELAY_MS);
}

// ============================================================
//  SELF-TEST — run manually to verify config + helpers
// ============================================================

function testUtils() {
  Logger.log('Today: ' + todayISO_());
  Logger.log('Pretty: ' + prettyDate_());
  Logger.log('In 7 days: ' + dateOffsetISO_(7));
  Logger.log('Trading day? ' + isTradingDay_());
  Logger.log('Progress bar 33.5/22: ' + progressBar_(33.5, 22));
  Logger.log('Progress bar 12.6/8: ' + progressBar_(12.6, 8));
  Logger.log('Pct: ' + pctSigned_(3.234));
  Logger.log('Price: ' + price_(207.834));
  Logger.log('Verdict emoji BUY: ' + verdictEmoji_('BUY'));
}
