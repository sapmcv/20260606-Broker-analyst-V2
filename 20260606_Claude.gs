/**
 * Claude.gs — v1.0 — 04.06.2026
 * Broker Analyst V2 — DEEP ANALYSIS AGENT (Anthropic API)
 *
 * Calls Claude Sonnet to generate deep portfolio analysis when Yura uploads xlsx.
 * Triggered from handleFileUpload_ in Telegram.gs.
 *
 * Cost: ~$0.05 per call (Sonnet 4.5).
 * Setup: ANTHROPIC_API_KEY in Script Properties.
 */

const CLAUDE_MODEL = 'claude-sonnet-4-5-20250929';
const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const CLAUDE_MAX_TOKENS = 2000;

/**
 * Generates deep analysis of new portfolio vs previous.
 * Returns analysis text (1000-1500 chars) ready for Telegram.
 * Returns null on error (caller should fall back to standard confirmation).
 */
function analyzePortfolioWithClaude(newState, prevState) {
  const apiKey = getConfig_('ANTHROPIC_API_KEY');

  const prompt = buildAnalysisPrompt_(newState, prevState);

  const payload = {
    model: CLAUDE_MODEL,
    max_tokens: CLAUDE_MAX_TOKENS,
    messages: [{ role: 'user', content: prompt }]
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  try {
    const resp = UrlFetchApp.fetch(CLAUDE_URL, options);
    const code = resp.getResponseCode();
    const data = JSON.parse(resp.getContentText());

    if (code !== 200) {
      Logger.log('Claude API error: ' + code + ' - ' + JSON.stringify(data).substring(0, 500));
      return null;
    }

    const text = data.content[0].text;
    Logger.log('Claude analysis OK: ' + text.length + ' chars | ' +
               'tokens: in=' + data.usage.input_tokens + ', out=' + data.usage.output_tokens);
    return text;
  } catch (e) {
    Logger.log('Claude API exception: ' + e.message);
    return null;
  }
}

/**
 * Builds the analysis prompt with full strategic context.
 */
function buildAnalysisPrompt_(newState, prevState) {
  // New portfolio positions
  const newPositions = newState.positions.map(function(p) {
    return '  ' + p.ticker + '  ' + p.weight + '%  gain ' +
           (p.gain != null ? p.gain.toFixed(1) + '%' : 'n/a') + '  · ' + p.sector;
  }).join('\n');

  // Previous portfolio (for diff)
  let prevPositionsStr = '(попередній портфель недоступний — це перший аналіз)';
  if (prevState && prevState.positions && prevState.positions.length > 0) {
    prevPositionsStr = prevState.positions.map(function(p) {
      return '  ' + p.ticker + '  ' + p.weight + '%';
    }).join('\n');
    prevPositionsStr += '\n(дата попереднього: ' + (prevState.asOf || 'n/a') + ', позицій: ' + prevState.positionCount + ', cash: ' + prevState.cash + '%)';
  }

  // Sectors
  const sectorsStr = newState.sectors.map(function(s) {
    return '  ' + s.label + '  ' + s.current + '%  (ціль ' + s.min + '–' + s.max + '%, ' + s.status + ')';
  }).join('\n');

  // Action queue
  const reduceStr = (ACTION_QUEUE.reduce || []).map(function(i) {
    return '  ⬇️ ' + i.ticker + ' → ' + i.target;
  }).join('\n');
  const addStr = (ACTION_QUEUE.add || []).map(function(i) {
    return '  ⬆️ ' + i.ticker + ' → ' + i.target;
  }).join('\n');

  return `Ти — аналітик портфеля Юри в системі Broker Analyst V2.
Юра щойно завантажив новий файл портфеля. Створи короткий аналітичний звіт українською для відправки в Telegram.

═══ ПОТОЧНИЙ ПОРТФЕЛЬ ═══
Дата: ${newState.asOf || 'n/a'}
Позицій: ${newState.positionCount}  ·  Cash: ${newState.cash}%

Позиції:
${newPositions}

═══ ПОПЕРЕДНІЙ ПОРТФЕЛЬ ═══
${prevPositionsStr}

═══ СЕКТОРИ ═══
${sectorsStr}

═══ СТРАТЕГІЯ (ACTION QUEUE) ═══
До зменшення:
${reduceStr}

До збільшення:
${addStr}

═══ КОНТЕКСТ ═══
• IT перевищує ціль ≤22%
• Cash target 10–12%
• WDC ціль 4%, NVDA ціль 4–5%
• RKLB вікно зменшення до 08.06.2026 (SpaceX IPO 12.06.2026)
• Зменшення відбувається через WDC/INTC/LITE; додавання — NVDA/MRK/LLY/PM
• Юра — досвідчений довгостроковий інвестор (10+ років). Тон: спокійний, факти-перші, без аларміст.
• Звертайся на "Ви".

═══ ЗАВДАННЯ ═══
Створи звіт з 4 секцій (всього 800-1500 символів):

📊 КЛЮЧОВІ ЗМІНИ vs попередній портфель
   Нові/зниклі позиції, рухи ваги >0.5pp. Якщо попередній недоступний — короткий огляд позицій.

✅ ВИКОНАННЯ ПЛАНУ
   Як рухаються тікери з ACTION_QUEUE: WDC, INTC, LITE йдуть до цілі? NVDA додається? RKLB зменшується?

⚠️ ВАРТО УВАГИ
   Відхилення від стратегії, нові концентрації, незвичайні рухи. Якщо все ОК — так і скажи.

💡 РЕКОМЕНДАЦІЇ
   1-2 конкретні дії на найближчий тиждень. Без вигадок — на основі стратегії.

ФОРМАТ:
• Між секціями розділювач ━━━━━━━━━━━━━━━━━━━━━━━━━━
• Без markdown (#, *, _) — Telegram погано рендерить
• Емодзі в назвах секцій ОК, але без зайвих
• Заголовок повідомлення: 🤖 ДЕТАЛЬНИЙ АНАЛІЗ
• Не повторюй очевидне (Cash %, IT%) — це вже є в підтвердженні від системи`;
}

/**
 * Self-test — runs analysis on current portfolio state.
 * No Telegram send. Just logs result.
 */
function testClaudeAnalysis() {
  Logger.log('=== testClaudeAnalysis START ===');
  const newState = getPortfolioState();
  if (!newState) {
    Logger.log('No portfolio state. Run refreshPortfolioFromDrive() first.');
    return;
  }

  Logger.log('Portfolio: ' + newState.positionCount + ' positions | Cash: ' +
             newState.cash + '% | as of: ' + newState.asOf);
  Logger.log('Calling Claude API... (це може зайняти 10-30 сек)');

  const start = new Date().getTime();
  const analysis = analyzePortfolioWithClaude(newState, null);
  const elapsed = Math.round((new Date().getTime() - start) / 1000);

  if (analysis) {
    Logger.log('--- ANALYSIS OUTPUT (' + analysis.length + ' chars, ' + elapsed + 's) ---');
    Logger.log(analysis);
    Logger.log('--- END ---');
  } else {
    Logger.log('❌ Analysis returned null. Check ANTHROPIC_API_KEY and credits.');
  }
  Logger.log('=== testClaudeAnalysis END ===');
}