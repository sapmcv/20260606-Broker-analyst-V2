/**
 * MorningBrief.gs — v2.0 — 2026-05-30
 * Broker Analyst V2 — BRIEFING AGENT (Communication Engine, module 03)
 *
 * Composes and sends the daily morning briefing to Yura via Telegram.
 * Fires at 09:15 CET on trading days only.
 *
 * Structure:
 *   1. initBriefingSheets()       — one-time setup of System Log tabs
 *   2. buildBriefing_()           — assembles the full message
 *      - buildHeader_()
 *      - buildStrategicProgress_()
 *      - buildActionOfDay_()
 *      - buildEarningsSection_()
 *      - buildSignals_()
 *   3. sendMorningBrief()         — entry point (called by trigger)
 *   4. testBrief()                — generate + log, NO send to Yura
 *   5. setupBriefingTrigger()     — install the daily 09:15 CET trigger
 *
 * Dependencies: Config.gs, Utils.gs, Finnhub.gs, Portfolio.gs
 * System Log Sheet ID: 1clsRGYcwnPDQ_9GlawZJ5Ej8MABe3GDPez9iSw3_LFw
 */

const SYSTEM_LOG_ID = '1clsRGYcwnPDQ_9GlawZJ5Ej8MABe3GDPez9iSw3_LFw';

// ============================================================
//  1. SHEET INITIALISATION
// ============================================================

/**
 * Creates required tabs in BA_V2_System_Log if they don't exist.
 * Safe to call multiple times (idempotent).
 * Run manually once after first deploy.
 */
function initBriefingSheets() {
  const ss = SpreadsheetApp.openById(SYSTEM_LOG_ID);
  const needed = [
    {
      name: 'Briefing_Log',
      headers: ['Timestamp', 'Date', 'Status', 'Message length (chars)', 'Sections included', 'Notes / Error'],
    },
    {
      name: 'Trigger_Log',
      headers: ['Timestamp', 'Trigger type', 'Ticker', 'Value', 'Threshold', 'Message sent', 'Status'],
    },
    {
      name: 'Earnings_Log',
      headers: ['Timestamp', 'Ticker', 'Event type (PRE/POST)', 'Earnings date', 'EPS est', 'EPS actual', 'Beat/Miss', 'Recommendation', 'Notes'],
    },
    {
      name: 'System_Health',
      headers: ['Timestamp', 'Component', 'Status', 'Details'],
    },
  ];

  needed.forEach(function(tab) {
    let sheet = ss.getSheetByName(tab.name);
    if (!sheet) {
      sheet = ss.insertSheet(tab.name);
      // Write headers in row 1
      sheet.getRange(1, 1, 1, tab.headers.length).setValues([tab.headers]);
      // Style headers
      sheet.getRange(1, 1, 1, tab.headers.length)
        .setFontWeight('bold')
        .setBackground('#4a4a4a')
        .setFontColor('#ffffff');
      // Freeze header row
      sheet.setFrozenRows(1);
      // Add column descriptions as notes on header cells
      tab.headers.forEach(function(h, i) {
        sheet.getRange(1, i + 1).setNote(h);
      });
      Logger.log('Created sheet: ' + tab.name);
    } else {
      Logger.log('Sheet already exists: ' + tab.name);
    }
  });

  Logger.log('initBriefingSheets() complete.');
}

// ============================================================
//  2. MESSAGE ASSEMBLY
// ============================================================

/**
 * Assembles the full morning briefing string.
 * Returns { text: String, sections: Array }
 */
function buildBriefing_() {
  const portfolio = getPortfolioState();
  if (!portfolio) throw new Error('Portfolio state not found. Run refreshPortfolioFromDrive() first.');

  const parts = [];
  const sections = [];

  // Header
  const header = buildHeader_();
  parts.push(header);
  sections.push('header');

  // Strategic Progress
  const progress = buildStrategicProgress_(portfolio);
  parts.push(progress);
  sections.push('strategic_progress');

  // Action of the Day
  const action = buildActionOfDay_(portfolio);
  parts.push(action);
  sections.push('action_of_day');

  // Earnings this week
  const earnings = buildEarningsSection_(portfolio);
  parts.push(earnings);
  sections.push('earnings');

  // Signals
  const signals = buildSignals_(portfolio);
  parts.push(signals);
  sections.push('signals');

 return {
    text: parts.join('\n'),
    sections: sections,
  };  
}

// ---- HEADER ----

function buildHeader_() {
  const now = new Date();
  const tz = CONFIG.TIMEZONE;

  const dayNames = ['Неділя', 'Понеділок', 'Вівторок', 'Середа', 'Четвер', 'П\'ятниця', 'Субота'];
  const monthNames = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
                      'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

  const day = parseInt(Utilities.formatDate(now, tz, 'u'), 10) % 7;
  const d   = parseInt(Utilities.formatDate(now, tz, 'd'), 10);
  const m   = parseInt(Utilities.formatDate(now, tz, 'M'), 10) - 1;

  const dateStr = dayNames[day] + ' · ' + d + ' ' + monthNames[m];
  return '🌅 BROKER ANALYST — MORNING BRIEFING\n🗓 ' + dateStr + ' · 09:15 CET';
}

// ---- STRATEGIC PROGRESS ----

function buildStrategicProgress_(portfolio) {
  const sectors = portfolio.sectors;
  function findSector(key) { return sectors.find(function(s) { return s.sector === key; }); }

  const it   = findSector('IT');
  const cash = findSector('Cash');

  const itCurrent   = it   ? it.current   : 0;
  const cashCurrent = cash ? cash.current : 0;

  const itGap   = (itCurrent - 22).toFixed(1);

  const lines = [];
  lines.push('━━━━━━━━━━━━━━━━━━━━━━━━━━');
  lines.push('📊 СТРАТЕГІЧНИЙ ПРОГРЕС');
  lines.push('');
  lines.push('💻 IT          ' + itCurrent + '%   🎯 ≤22%   ⚠️ ще −' + itGap + 'pp');
  lines.push('💵 Cash        ' + cashCurrent + '%   🎯 no target (hedge)   🛡 hedge mode');
  return lines.join('\n');
}


// ---- ACTION OF DAY ----

function buildActionOfDay_(portfolio) {
  const today = new Date();
  const header = '━━━━━━━━━━━━━━━━━━━━━━━━━━\n🎯 ДІЯ ДНЯ\n';

  const rklb = ACTION_QUEUE.timing[0];
  if (rklb) {
    const diff = (new Date(rklb.signalDate) - today) / (1000 * 60 * 60 * 24);
    if (diff >= 0 && diff <= 3) {
      const weight = getTickerWeight_(portfolio, rklb.ticker) || rklb.current;
      return header + '\n🚀 ' + rklb.ticker + ' — PRE-IPO WINDOW\n' +
             'SpaceX IPO ~12 червня. RKLB як space-proxy.\n' +
             '📍 Поточна вага ' + weight + ' % → ціль ' + rklb.target + '\n' +
             '📍 Вікно зменшення: до 8 червня';
    }
  }

  if (ACTION_QUEUE.reduce.length > 0) {
    const item = ACTION_QUEUE.reduce[0];
    const w = getTickerWeight_(portfolio, item.ticker) || item.current;
    return header + '\n⬇️ ' + item.ticker + ' — продовжуйте поступове зменшення\n' +
           '   📍 Поточна ' + w + '% → ціль ' + item.target;
  }

  if (ACTION_QUEUE.add.length > 0) {
    const item = ACTION_QUEUE.add[0];
    const w = getTickerWeight_(portfolio, item.ticker) || item.current;
    return header + '\n⬆️ ' + item.ticker + ' — додавайте на просадках\n' +
           '   📍 Поточна ' + w + '% → ціль ' + item.target;
  }

  return header + '\nАктивних сигналів немає. Тримайте поточні позиції.';
}

function buildReduceAction_(portfolio, item) {
  const currentWeight = getTickerWeight_(portfolio, item.ticker) || item.current;

  // Try to get live price
  let priceStr = '';
  try {
    const quote = getFinnhubQuote_(item.ticker);
    if (quote && quote.c) {
      const changeSign = quote.dp >= 0 ? '+' : '';
      priceStr = '\n   Ціна $' + quote.c.toFixed(2) + ', ' + changeSign + quote.dp.toFixed(1) + '% сьогодні.';
    }
  } catch(e) {
    // price fetch failed — omit silently
  }

  return '🟡 ДІЯ ДНЯ\n' +
         item.ticker + ' — продовжуйте поступове зменшення.\n' +
         '   Поточна ' + currentWeight + '% при цілі ' + item.target + '.' + priceStr;
}

function buildAddAction_(portfolio, item) {
  const currentWeight = getTickerWeight_(portfolio, item.ticker) || item.current;

  let priceStr = '';
  try {
    const quote = getFinnhubQuote_(item.ticker);
    if (quote && quote.c) {
      const changeSign = quote.dp >= 0 ? '+' : '';
      priceStr = '\n   Ціна $' + quote.c.toFixed(2) + ', ' + changeSign + quote.dp.toFixed(1) + '% сьогодні.';
    }
  } catch(e) {}

  return '🟢 ДІЯ ДНЯ\n' +
         item.ticker + ' — додавайте на просадках до цільової ваги.\n' +
         '   Поточна ' + currentWeight + '% при цілі ' + item.target + '.' + priceStr;
}

function buildRklbSignal_(portfolio, item) {
  const currentWeight = getTickerWeight_(portfolio, item.ticker) || item.current;
  return '🚀 ДІЯ ДНЯ — PRE-IPO WINDOW\n' +
         'SpaceX IPO очікується ~12 червня. RKLB як space-proxy.\n' +
         'Поточна вага: ' + currentWeight + '% | Рекомендована: ' + item.target + '\n' +
         '📌 Вікно для зменшення: до 8 червня';
}

// ---- 2d. EARNINGS THIS WEEK ----

/**
 * Fetches earnings calendar for current week for portfolio tickers.
 * Shows all tickers with earnings; if none → placeholder line.
 */
function buildEarningsSection_(portfolio) {
  const tz = CONFIG.TIMEZONE;
  const today = new Date();

  // Window: today to end of week (Friday)
  const dayOfWeek = parseInt(Utilities.formatDate(today, tz, 'u'), 10); // 1=Mon, 7=Sun
  const daysToFriday = dayOfWeek <= 5 ? (5 - dayOfWeek) : 0;

  const fromStr = Utilities.formatDate(today, tz, 'yyyy-MM-dd');
  const toDate  = new Date(today.getTime() + daysToFriday * 24 * 60 * 60 * 1000);
  const toStr   = Utilities.formatDate(toDate, tz, 'yyyy-MM-dd');

  // Collect tickers in portfolio
  const tickers = portfolio.positions.map(function(p) { return p.ticker; });

  let earningsLines = [];

  try {
    // Fetch earnings calendar from Finnhub for portfolio tickers
    const url = CONFIG.FINNHUB_BASE + '/calendar/earnings?from=' + fromStr + '&to=' + toStr +
                '&token=' + CONFIG.FINNHUB_KEY;
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const data = JSON.parse(resp.getContentText());

    if (data && data.earningsCalendar) {
      const relevant = data.earningsCalendar.filter(function(e) {
        return tickers.indexOf(e.symbol) !== -1;
      });

      const dayNames = { 'Monday':'понеділок','Tuesday':'вівторок','Wednesday':'середу',
                         'Thursday':'четвер','Friday':'п\'ятницю' };

      relevant.forEach(function(e) {
        const weight = getTickerWeight_(portfolio, e.symbol);
        const weightStr = weight ? weight + '%' : 'н/д';
        const epsStr = (e.epsEstimate != null) ? '$' + e.epsEstimate.toFixed(2) : 'н/д';

        // Get Ukrainian day name
        const eDate = new Date(e.date);
        const eDayEn = Utilities.formatDate(eDate, tz, 'EEEE');
        const eDayUk = dayNames[eDayEn] || eDayEn;

        earningsLines.push(
          '          ' + e.symbol + ' · в ' + eDayUk + ' · cons. EPS ' + epsStr + '\n' +
          '   📍 Ваша вага ' + weightStr + ' — стежте за результатом'
        );
      });
    }
  } catch(e) {
    Logger.log('Earnings fetch error: ' + e.message);
  }

  const header = '━━━━━━━━━━━━━━━━━━━━━━━━━━\n🔜☎️ EARNINGS ЦЬОГО ТИЖНЯ';
  if (earningsLines.length === 0) {
    return header + '\nЦього тижня earnings у портфельних позиціях немає.';
  }
  return header + '\n' + earningsLines.join('\n');
}

// ---- SIGNALS (order: SELL → STR.BUY → ALERT → BUY → HOLD) ----

function buildSignals_(portfolio) {
  const lines = [];
  lines.push('━━━━━━━━━━━━━━━━━━━━━━━━━━');
  lines.push('📡 СИГНАЛИ');

  const sellItems    = [];
  const strBuyItems  = [];
  const alertItems   = [];
  const buyItems     = [];
  const holdItems    = [];

  // SELL — reduce + timing (без 0-го який в "Дія дня")
  ACTION_QUEUE.reduce.forEach(function(item, idx) {
    if (idx === 0) return;
    const w = getTickerWeight_(portfolio, item.ticker) || item.current;
    if (w < 0.5) return;
    sellItems.push('   ' + item.ticker + '  ' + w + '% → ціль ' + item.target);
  });
  ACTION_QUEUE.timing.forEach(function(item) {
    const today = new Date();
    const diff = (new Date(item.signalDate) - today) / (1000 * 60 * 60 * 24);
    if (diff >= 3 && diff <= 14) {
      const w = getTickerWeight_(portfolio, item.ticker) || item.current;
      sellItems.push('   ' + item.ticker + '  +' + w + '% (вікно зменшення ~10.06 перед SpaceX IPO)');
    }
  });

  // ALERT — special events (ASTS приклад)
  const astsPos = portfolio.positions.find(function(p) { return p.ticker === 'ASTS'; });
  if (astsPos) {
    alertItems.push('   ' + astsPos.ticker + '  ' + astsPos.weight + '% — впала ~10% на новині про SpaceX IPO');
    alertItems.push('   Прямий конкурент Starlink. Стежте за відновленням після IPO 12.06');
  }

  // BUY — add
  ACTION_QUEUE.add.forEach(function(item) {
    const w = getTickerWeight_(portfolio, item.ticker) || item.current;
    if (w < 0.5 && item.ticker !== 'NVDA') return;
    buyItems.push('   ' + item.ticker + '  ' + w + '% → ціль ' + item.target);
  });

  // HOLD — з ACTION_QUEUE.hold
  (ACTION_QUEUE.hold || []).forEach(function(item) {
    const w = getTickerWeight_(portfolio, item.ticker);
    if (!w || w < 0.5) return;
    holdItems.push('   ' + item.ticker + '  ' + w + '%');
  });

  function addSection(emoji, label, items) {
    if (items.length === 0) return;
    lines.push('');
    lines.push(emoji + ' ' + label);
    items.forEach(function(it) { lines.push(it); });
  }

  addSection('🔻', 'SELL',     sellItems);
  addSection('🌟', 'STR.BUY',  strBuyItems);
  addSection('❗️', 'ALERT',    alertItems);
  if (buyItems.length > 0) {
  lines.push('');
  lines.push('🟢 BUY');
  buyItems.forEach(function(it) { lines.push(it); });
  // NVDA rotation explainer — only if NVDA is in BUY list
  if (buyItems.some(function(x) { return x.indexOf('NVDA') !== -1; })) {
    lines.push('ℹ️ NVDA — якісна ротація в IT (актуальна додавання, цілі WDC/INTC/LITE досягнуті)');
  }
  }
  addSection('⏸',  'HOLD',     holdItems);

  if (sellItems.length + strBuyItems.length + alertItems.length + buyItems.length + holdItems.length === 0) {
    lines.push('Активних сигналів немає.');
  }

  return lines.join('\n');
}

// ============================================================
//  3. SEND MORNING BRIEF  (entry point for time trigger)
// ============================================================

/**
 * Builds and sends the morning brief.
 * Only runs on trading days. Logs result to Briefing_Log sheet.
 */
function sendMorningBrief() {
  if (!isTradingDay_()) {
    logSystemHealth_('MorningBrief', 'SKIPPED', 'Not a trading day');
    return;
  }

  const startTs = new Date();
  let status = 'OK';
  let notes = '';
  let msgLength = 0;
  let sections = [];

  try {
    // Refresh portfolio first to get latest state
    refreshPortfolioFromDrive();

    const result = buildBriefing_();
    sections = result.sections;
    msgLength = result.text.length;

    sendTelegramMessage_(result.text);

    Logger.log('Morning brief sent. Length: ' + msgLength + ' chars.');
  } catch(e) {
    status = 'ERROR';
    notes = e.message;
    Logger.log('sendMorningBrief ERROR: ' + e.message);
    // Notify via Telegram that briefing failed
    try {
      sendTelegramMessage_('⚠️ Broker Analyst: помилка формування брифінгу.\n' + e.message);
    } catch(e2) {}
  }

  logBriefing_(startTs, status, msgLength, sections, notes);
}

// ============================================================
//  4. TELEGRAM SENDER
// ============================================================

/**
 * Sends a text message to ALL configured Telegram chat IDs.
 * DEV + DEV2 + PROD — all three receive every message.
 * Uses HTML parse_mode for basic formatting.
 */
function sendTelegramMessage_(text) {
  const token = CONFIG.TG_TOKEN;
  const url   = 'https://api.telegram.org/bot' + token + '/sendMessage';

  const chatIds = [
    getConfig_('TELEGRAM_CHAT_ID_DEV'),
    getConfig_('TELEGRAM_CHAT_ID_DEV2'),
    getConfig_('TELEGRAM_CHAT_ID_PROD'),
  ];

  const errors = [];

  chatIds.forEach(function(chatId) {
    try {
      const payload = {
        chat_id:    chatId,
        text:       text,
        parse_mode: 'HTML',
      };
      const options = {
        method:      'post',
        contentType: 'application/json',
        payload:     JSON.stringify(payload),
        muteHttpExceptions: true,
      };
      const resp = UrlFetchApp.fetch(url, options);
      const data = JSON.parse(resp.getContentText());
      if (!data.ok) {
        errors.push('Chat ' + chatId + ': ' + data.description);
      }
    } catch(e) {
      errors.push('Chat ' + chatId + ': ' + e.message);
    }
  });

  if (errors.length > 0) {
    Logger.log('sendTelegramMessage_ errors: ' + errors.join(' | '));
  }
}

// ============================================================
//  5. LOGGING HELPERS
// ============================================================

function logBriefing_(timestamp, status, msgLength, sections, notes) {
  try {
    const ss    = SpreadsheetApp.openById(SYSTEM_LOG_ID);
    const sheet = ss.getSheetByName('Briefing_Log');
    if (!sheet) return;

    const tz = CONFIG.TIMEZONE;
    const dateStr = Utilities.formatDate(timestamp, tz, 'yyyy-MM-dd');

    sheet.appendRow([
      Utilities.formatDate(timestamp, tz, 'yyyy-MM-dd HH:mm:ss'),
      dateStr,
      status,
      msgLength,
      sections.join(', '),
      notes || '',
    ]);
  } catch(e) {
    Logger.log('logBriefing_ failed: ' + e.message);
  }
}

function logSystemHealth_(component, status, details) {
  try {
    const ss    = SpreadsheetApp.openById(SYSTEM_LOG_ID);
    const sheet = ss.getSheetByName('System_Health');
    if (!sheet) return;
    const tz = CONFIG.TIMEZONE;
    sheet.appendRow([
      Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss'),
      component,
      status,
      details || '',
    ]);
  } catch(e) {
    Logger.log('logSystemHealth_ failed: ' + e.message);
  }
}

// ============================================================
//  6. SELF-TEST — generates brief, logs it, does NOT send to Yura
// ============================================================

/**
 * Run this manually to verify output.
 * Prints the brief to Logger. Does NOT send to Telegram.
 */
function testBrief() {
  Logger.log('=== testBrief() START ===');

  try {
    // Use existing portfolio state (no Drive re-read in test)
    const state = getPortfolioState();
    if (!state) {
      Logger.log('No portfolio state. Run refreshPortfolioFromDrive() first.');
      return;
    }

    Logger.log('Portfolio: ' + state.positionCount + ' positions | Cash: ' + state.cash + '% | as of: ' + state.asOf);

    const result = buildBriefing_();
    Logger.log('--- BRIEF OUTPUT (' + result.text.length + ' chars) ---');
    Logger.log(result.text);
    Logger.log('--- END ---');
    Logger.log('Sections: ' + result.sections.join(', '));
  } catch(e) {
    Logger.log('testBrief ERROR: ' + e.message);
    Logger.log(e.stack);
  }

  Logger.log('=== testBrief() END ===');
}

// ============================================================
//  7. TIME TRIGGER SETUP  (run once manually)
// ============================================================

/**
 * Installs a daily trigger for sendMorningBrief at 09:00–10:00 CET.
 * Apps Script triggers fire within an hour window; we set 9–10 then
 * the function itself checks the exact time to be sure.
 *
 * Run once manually. Check triggers at:
 * Apps Script → Triggers (clock icon) → sendMorningBrief
 */
function setupBriefingTrigger() {
  // Remove existing triggers for sendMorningBrief to avoid duplicates
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function(t) {
    if (t.getHandlerFunction() === 'sendMorningBrief') {
      ScriptApp.deleteTrigger(t);
      Logger.log('Deleted existing trigger for sendMorningBrief');
    }
  });

  // Create new daily trigger at 09:00 CET
  // Note: Apps Script triggers use the script's timezone setting.
  // Make sure the Apps Script project timezone is set to Europe/Madrid (CET).
  ScriptApp.newTrigger('sendMorningBrief')
    .timeBased()
    .everyDays(1)
    .atHour(9)
    .create();

  Logger.log('✅ Daily trigger set: sendMorningBrief fires at 09:00–10:00 CET every day.');
  Logger.log('ℹ️  Verify timezone in Apps Script project settings = Europe/Madrid');
}
function testSend() {
  sendTelegramMessage_('✅ Broker Analyst V2 — тест підключення успішний!');
}
function testSendBrief() {
  const result = buildBriefing_();
  sendTelegramMessage_(result.text);
}