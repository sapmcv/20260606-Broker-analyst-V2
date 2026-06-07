/**
 * Config.gs — v2.2 — 2026-05-31
 * Broker Analyst V2 — Central configuration
 *
 * v2.2 changes:
 * - Added ENV system: 'dev' | 'dev2' | 'prod'
 * - TG_CHAT_ID now routes based on ENV
 * - DEV  = 1399952446 (основний Telegram розробника)
 * - DEV2 = 650443241  (другий Telegram, тести доставки)
 * - PROD = Yura's Chat ID (додати в Script Properties коли отримаємо)
 *
 * SECURITY: No API keys here. Real values live in Script Properties.
 */

// ============================================================
//  ENVIRONMENT — змінюй тут для перемикання між dev і prod
// ============================================================

const ENV = 'dev2'; // 'dev' | 'dev2' | 'prod'

// ============================================================
//  API ACCESS — reads from Script Properties (never hardcode)
// ============================================================

function getConfig_(key) {
  const val = PropertiesService.getScriptProperties().getProperty(key);
  if (!val) throw new Error('Missing Script Property: ' + key);
  return val;
}

function getTgChatId_() {
  if (ENV === 'prod')  return getConfig_('TELEGRAM_CHAT_ID_PROD');
  if (ENV === 'dev2')  return getConfig_('TELEGRAM_CHAT_ID_DEV2');
  return getConfig_('TELEGRAM_CHAT_ID_DEV');
}

const CONFIG = {
  get FINNHUB_KEY()   { return getConfig_('FINNHUB_API_KEY'); },
  get GROQ_KEY()      { return getConfig_('GROQ_API_KEY'); },
  get TG_TOKEN()      { return getConfig_('TELEGRAM_BOT_TOKEN'); },
  get TG_CHAT_ID()    { return getTgChatId_(); },

  FINNHUB_BASE: 'https://finnhub.io/api/v1',
  GROQ_URL:     'https://api.groq.com/openai/v1/chat/completions',
  GROQ_MODEL:   'llama-3.3-70b-versatile',
  FRED_BASE:    'https://api.stlouisfed.org/fred/series/observations',

  FINNHUB_DELAY_MS: 1100,
  TIMEZONE:         'Europe/Madrid',
  BRIEF_HOUR:       9,
  BRIEF_MIN:        15,
};

// ============================================================
//  SECTOR TARGETS — Communications sector added (ASTS)
// ============================================================

const SECTOR_TARGETS = {
  'IT':                { min: 0,    max: 22, label: 'IT / Tech' },
  'Healthcare':        { min: 12,   max: 14, label: 'Healthcare' },
  'Energy':            { min: 10,   max: 12, label: 'Energy' },
  'Industrials':       { min: 10,   max: 12, label: 'Industrials' },
  'Utilities':         { min: 5,    max: 7,  label: 'Utilities' },
  'Materials':         { min: 5,    max: 7,  label: 'Materials' },
  'Consumer Staples':  { min: 5,    max: 7,  label: 'Consumer Staples' },
  'Real Estate':       { min: 3,    max: 5,  label: 'Real Estate' },
  'Consumer Disc.':    { min: 3,    max: 5,  label: 'Consumer Disc.' },
  'Financials':        { min: 3,    max: 5,  label: 'Financials' },
  'Communications':    { min: 3,    max: 5,  label: 'Communications' },
  'Cash':              { min: 0,    max: 100, label: 'Cash (hedge mode — no target)' },
};

// ============================================================
//  GICS SECTOR MAP — updated 28.05
// ============================================================

const SECTOR_MAP = {
  // IT
  ANET: 'IT', CEVA: 'IT', CGNT: 'IT', FSLR: 'IT', INTC: 'IT',
  IREN: 'IT', LITE: 'IT', NOW: 'IT', NVDA: 'IT', ONDS: 'IT',
  OUST: 'IT', PDFS: 'IT', SKYT: 'IT', VIAV: 'IT', WDC: 'IT',
  // Healthcare
  BBIO: 'Healthcare', LLY: 'Healthcare', MRK: 'Healthcare',
  // Energy
  CNQ: 'Energy', CVX: 'Energy', MGY: 'Energy', NFG: 'Energy', XOM: 'Energy',
  // Industrials
  GE: 'Industrials', RKLB: 'Industrials', RTX: 'Industrials', WWD: 'Industrials',
  // Utilities
  BE: 'Utilities', TLN: 'Utilities',
  // Materials
  FCX: 'Materials', KGC: 'Materials', MP: 'Materials', SCCO: 'Materials',
  // Consumer Staples
  PM: 'Consumer Staples',
  // Real Estate
  COMP: 'Real Estate',
  // Consumer Discretionary
  GRWG: 'Consumer Disc.',
  // Financials
  ECPG: 'Financials', HASI: 'Financials', SCHW: 'Financials',
  // Communications
  ASTS: 'Communications', GOOGL: 'Communications',
};

// ============================================================
//  ACTION QUEUE v2 — revised after Yura feedback (28.05.2026)
// ============================================================

const ACTION_QUEUE = {
  reduce: [
    // Усі тікери зменшення досягли цілей 05.06 → переведено в hold за фідбеком Юри 06.06
  ],

  timing: [
      { ticker: 'RKLB', current: 2.16, target: '≤2.16% або менше', signalDate: '2026-06-10', reason: 'Continue reducing or maintain at current level if RKLB grows next week (Yura feedback 06.06).', deadline: '2026-06-12' },  
    ],
  add: [
    { ticker: 'NVDA', current: 3.66, target: '4-5%', reason: 'Quality IT rotation. Target reached partially.', deadline: null },
    { ticker: 'MRK',  current: 4.31, target: '5%',   reason: 'Healthcare diversification.', deadline: null },
  ],
  parked: [
    { ticker: 'RTX',  current: 2.41, target: '3.5%', reason: 'Yura: defense not reacting to war news.' },
  ],
  hold: [
    { ticker: 'OUST', reason: 'LIDAR sector — robotics/autonomous vehicles thesis.' },
    { ticker: 'IREN', reason: 'Rising mid-May, +13.5% spike. Momentum hold.' },
    { ticker: 'ONDS', reason: 'High volatility, recent +10.5% spike. Hold.' },
    { ticker: 'MP',   reason: 'Rare-earths theme. Barclays overweight 22.05.' },
    { ticker: 'SKYT', reason: 'Riding momentum. Monitor.' },
    { ticker: 'WDC',  reason: 'Target 4% achieved on 05.06 (now 4.11%). HOLD until correction signal.' },
    { ticker: 'INTC', reason: 'Target 3% achieved on 05.06 (now 2.83%). HOLD.' },
    { ticker: 'LITE', reason: 'Target 1-2% achieved on 05.06 (now 1.54%). HOLD.' },
    { ticker: 'LLY',  reason: 'Target 4% achieved on 05.06 (now 4.24%). HOLD.' },
    { ticker: 'PM',   reason: 'Target 4-5% achieved on 05.06 (now 4.45%). HOLD.' },
  ],
  newPositions: [
    { ticker: 'ASTS', opened: '2026-05', sector: 'Communications', note: 'AST SpaceMobile. F-rating — investigate.' },
    { ticker: 'FSLR', opened: '2026-05', sector: 'IT',             note: 'First Solar. C-rating. Solar crossover.' },
    { ticker: 'PDFS', opened: '2026-05', sector: 'IT',             note: 'PDF Solutions. Small-cap IT.' },
  ],
};

// ============================================================
//  CLIENT PROFILE
// ============================================================

const CLIENT_PROFILE = {
  horizon: 'long-term (3-6mo core, some up to 2 years)',
  drawdownTolerance: '-20% with fundamental reason; no panic-selling',
  dividendTarget: '~5%/year from dividend positions',
  restrictions: 'EU resident — cannot buy certain US hedge ETFs/derivatives',
  philosophy: 'trusts well-argued sourced recommendations; rebalances gradually',
  preferences: 'IT/Tech is structurally over-target; reductions must be opportunistic',
};

// ============================================================
//  SIGNAL SEMANTICS
// ============================================================

const SIGNAL_SEMANTICS = {
  ADD:   '1-3 month horizon. Grow to target on dips.',
  BUY:   '1-3 month horizon. Same as ADD but for new positions.',
  HOLD:  'No action. Position appropriately sized vs strategy.',
  TRIM:  'Gradual reduction over weeks.',
  REDUCE:'Same as TRIM.',
  SELL:  'Stronger directional, weeks horizon. Used rarely.',
  notes: 'Confidence (1-10) = signal strength, NOT urgency.',
};

// ============================================================
//  TRIGGER THRESHOLDS
// ============================================================

const TRIGGERS = {
  PRICE_MOVE_PCT:      2.0,
  NEAR_52W_PCT:        2.0,
  VOLUME_SPIKE_MULT:   3.0,
  EARNINGS_DAYS_AHEAD: 7,
  PROFIT_TAKE_PCT:     150,
  REBALANCE_DEVIATION: 3.0,
  VIX_FEAR:            25,
  VIX_GREED:           13,
};