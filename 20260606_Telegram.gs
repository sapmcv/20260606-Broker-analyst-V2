/**
 * Telegram.gs — v2.1 — 2026-05-31
 * Broker Analyst V2 — INTERFACE AGENT (module 06)
 *
 * Simplified: accepts ONLY .xlsx files. No commands, no text responses.
 * One file in → one confirmation out. No loop possible.
 */

// ============================================================
//  1. WEBHOOK HANDLER
// ============================================================

function doPost(e) {
  const output = ContentService.createTextOutput(JSON.stringify({ok: true}))
    .setMimeType(ContentService.MimeType.JSON);

  try {
    const update = JSON.parse(e.postData.contents);
    const msg = update.message;
    if (!msg || !msg.document) return output;

    const chatId = String(msg.chat.id);
    if (getAllowedChatIds_().indexOf(chatId) === -1) return output;

    // MAINTENANCE MODE — якщо PROD вимкнений, відповідаємо Юрі повідомленням
    const prodEnabled = PropertiesService.getScriptProperties().getProperty('PROD_ENABLED');
    if (prodEnabled !== 'true' && chatId === getConfig_('TELEGRAM_CHAT_ID_PROD')) {
        const maintenanceMsg = 
          '🔧 Технічні роботи\n\n' +
          'Наразі завантаження файлів, генерація брифів і алертів тимчасово відключені — проводяться розробницькі і тестові роботи.\n\n' +
          'Ми повідомимо про готовність до подальшої роботи тут в боті.\n\n' +
          'Дякуємо за розуміння!';
        // Надсилаємо всім трьом
        [
          getConfig_('TELEGRAM_CHAT_ID_DEV'),
          getConfig_('TELEGRAM_CHAT_ID_DEV2'),
          chatId,
        ].forEach(function(id) { sendTelegramToChatId_(id, maintenanceMsg); });
        return output;
      }

    
      const props = PropertiesService.getScriptProperties();
      
      // Дедуп #1: по update_id (ловить Telegram retry — найточніше)
      const updateId = update.update_id;
      const lastUpdateId = parseInt(props.getProperty('LAST_UPDATE_ID') || '0', 10);
      if (updateId && updateId <= lastUpdateId) {
        Logger.log('Duplicate update_id ignored: ' + updateId + ' (last: ' + lastUpdateId + ')');
        return output;
      }
      if (updateId) props.setProperty('LAST_UPDATE_ID', String(updateId));
      
      // Дедуп #2: по file_id (запасний)
      const fileId = msg.document.file_id;
      const lastFileId = props.getProperty('LAST_FILE_ID');
      if (fileId === lastFileId) {
        Logger.log('Duplicate file_id ignored: ' + fileId);
        return output;
      }
      props.setProperty('LAST_FILE_ID', fileId);

    handleFileUpload_(msg, chatId, msg.from.first_name || 'User');

  } catch(err) {
    Logger.log('doPost error: ' + err.message);
  }

  return output;
}

function doGet(e) {
  return ContentService.createTextOutput('Broker Analyst V2 — OK');
}

// ============================================================
//  2. FILE UPLOAD HANDLER
// ============================================================

function handleFileUpload_(msg, chatId, fromName) {
  const doc      = msg.document;
  const fileName = doc.file_name || 'portfolio.xlsx';

  // Only accept xlsx
  if (!fileName.toLowerCase().endsWith('.xlsx')) {
    sendTelegramToChatId_(chatId, '⚠️ Очікується файл .xlsx');
    return;
  }

  // Recipients: always DEV + DEV2, PROD only if enabled and sender is PROD
  const recipients = [
    getConfig_('TELEGRAM_CHAT_ID_DEV'),
    getConfig_('TELEGRAM_CHAT_ID_DEV2'),
  ];
  const prodEnabled = PropertiesService.getScriptProperties().getProperty('PROD_ENABLED');
  if (prodEnabled === 'true' && chatId === getConfig_('TELEGRAM_CHAT_ID_PROD')) {
    recipients.push(chatId);
  }

  // Step 1: Send "receiving" message
    const prefix = (chatId === getConfig_('TELEGRAM_CHAT_ID_PROD')) ? '📥 Брокер завантажує файл портфеля\n\n' : '';
    recipients.forEach(function(id) {
        sendTelegramToChatId_(id, prefix + '⏳ Отримую файл портфеля...');
      });

  try {
    // Step 2: Download from Telegram
    const filePath = getTelegramFilePath_(doc.file_id);
    const fileBlob = downloadTelegramFile_(filePath, fileName);

    // Step 3: Save to Drive
    const folder    = DriveApp.getFolderById(PORTFOLIO_FOLDER_ID);
    const dateStamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
    const saveName  = 'IndividualPositions_' + dateStamp + '.xlsx';
    folder.createFile(fileBlob.setName(saveName));

    // Step 4: Parse portfolio
    const prevState = getPortfolioState();
    const newState  = refreshPortfolioFromDrive();

    // Step 5: Send fast confirmation to all recipients
    const confirmMsg = buildUploadConfirmation_(prevState, newState, saveName);
    recipients.forEach(function(id) {
      const finalMsg = (chatId === getConfig_('TELEGRAM_CHAT_ID_PROD') && id !== chatId) 
        ? '📥 Файл від брокера оброблено\n\n' + confirmMsg 
        : confirmMsg;
      sendTelegramToChatId_(id, finalMsg);
    });

    logSystemHealth_('TelegramWebhook', 'FILE_RECEIVED', saveName + ' from ' + fromName);

    // Step 6: Deep analysis via Claude API (async-ish, ~20-30 sec)
    try {
      const analysis = analyzePortfolioWithClaude(newState, prevState);
      if (analysis) {
        recipients.forEach(function(id) { sendTelegramToChatId_(id, analysis); });
        logSystemHealth_('ClaudeAnalysis', 'SENT', saveName + ' | ' + analysis.length + ' chars');
      } else {
        logSystemHealth_('ClaudeAnalysis', 'FAILED', saveName + ' — null returned');
      }
    } catch(e) {
      Logger.log('Claude analysis error: ' + e.message);
      logSystemHealth_('ClaudeAnalysis', 'ERROR', e.message);
    }

  } catch(err) {
    Logger.log('handleFileUpload_ error: ' + err.message);
    recipients.forEach(function(id) {
      sendTelegramToChatId_(id, '❌ Помилка обробки файлу:\n' + err.message);
    });
  }
}

// ============================================================
//  3. UPLOAD CONFIRMATION
// ============================================================

function buildUploadConfirmation_(prevState, newState, fileName) {
  const lines = [];
  const cet = getCurrentCetTime();
  // Format upload date as DD.MM.YYYY (from MM/DD/YYYY)
  const uploadDate = cet.date.split('/');
  const uploadDateStr = uploadDate[1] + '.' + uploadDate[0] + '.' + uploadDate[2];
  // Format xlsx asOf date as DD.MM.YYYY (from YYYY-MM-DD)
  let xlsxDateStr = newState.asOf || 'невідомо';
  if (newState.asOf && newState.asOf.indexOf('-') !== -1) {
    const parts = newState.asOf.split('-');
    xlsxDateStr = parts[2] + '.' + parts[1] + '.' + parts[0];
  }
  lines.push('✅ Портфель оновлено о ' + cet.time + ' CET (' + uploadDateStr + ')');
  lines.push('   📅 Дата файлу: ' + xlsxDateStr);
  lines.push('📊 Підсумок: ' + newState.positionCount + ' позицій | Cash: ' + newState.cash + '%');

  if (prevState) {
    const prevPositions = {};
    prevState.positions.forEach(function(p) { prevPositions[p.ticker] = p.weight; });

    const posChanges = [];

    newState.positions.forEach(function(p) {
      if (!prevPositions[p.ticker]) {
        posChanges.push('🆕 ' + p.ticker + ' додано (' + p.weight + '%)');
      }
    });

    prevState.positions.forEach(function(p) {
      if (!newState.positions.find(function(np) { return np.ticker === p.ticker; })) {
        posChanges.push('❌ ' + p.ticker + ' виведено');
      }
    });

    newState.positions.forEach(function(p) {
      const prev = prevPositions[p.ticker];
      if (prev == null) return;
      const diff = +(p.weight - prev).toFixed(2);
      if (Math.abs(diff) >= 0.5) {
        posChanges.push(p.ticker + ': ' + prev + '% ' + (diff > 0 ? '↑' : '↓') + ' ' + p.weight + '%');
      }
    });

    if (posChanges.length > 0) {
      lines.push('');
      lines.push('🔄 Зміни:');
      posChanges.slice(0, 8).forEach(function(c) { lines.push('  ' + c); });
      if (posChanges.length > 8) lines.push('  ...ще ' + (posChanges.length - 8));
    }
  }

  const itSector = newState.sectors.find(function(s) { return s.sector === 'IT'; });
  if (itSector && itSector.status === 'overweight') {
    lines.push('');
    lines.push('⚠️ IT ' + itSector.current + '% (ціль ≤22%) — продовжуйте поступове зменшення');
  }

  return lines.join('\n');
}

// ============================================================
//  4. TELEGRAM HELPERS
// ============================================================

function getTelegramFilePath_(fileId) {
  const url  = 'https://api.telegram.org/bot' + CONFIG.TG_TOKEN + '/getFile?file_id=' + fileId;
  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const data = JSON.parse(resp.getContentText());
  if (!data.ok) throw new Error('getFile failed: ' + data.description);
  return data.result.file_path;
}

function downloadTelegramFile_(filePath, fileName) {
  const url  = 'https://api.telegram.org/file/bot' + CONFIG.TG_TOKEN + '/' + filePath;
  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  return resp.getBlob().setName(fileName);
}

function sendTelegramToChatId_(chatId, text) {
  const url = 'https://api.telegram.org/bot' + CONFIG.TG_TOKEN + '/sendMessage';
  const options = {
    method:      'post',
    contentType: 'application/json',
    payload:     JSON.stringify({ chat_id: chatId, text: text }),
    muteHttpExceptions: true,
  };
  try {
    const resp = UrlFetchApp.fetch(url, options);
    const data = JSON.parse(resp.getContentText());
    Logger.log('sendTelegramToChatId_ to ' + chatId + ': ' + (data.ok ? 'OK' : data.description));
    logSystemHealth_('TelegramSend', 'chatId:' + chatId, data.ok ? 'OK' : data.description);
  } catch(e) {
    Logger.log('sendTelegramToChatId_ error: ' + e.message);
    logSystemHealth_('TelegramSend', 'chatId:' + chatId, 'ERROR: ' + e.message);
  }
}

// ============================================================
//  5. SECURITY
// ============================================================

function getAllowedChatIds_() {
  const ids = [
    getConfig_('TELEGRAM_CHAT_ID_DEV'),
    getConfig_('TELEGRAM_CHAT_ID_DEV2'),
  ];
  const prodEnabled = PropertiesService.getScriptProperties()
    .getProperty('PROD_ENABLED');
  if (prodEnabled === 'true') {
    ids.push(getConfig_('TELEGRAM_CHAT_ID_PROD'));
  }
  return ids;
}

// ============================================================
//  6. PROD ON/OFF
// ============================================================

function enableProd() {
  const token = CONFIG.TG_TOKEN;
  UrlFetchApp.fetch('https://api.telegram.org/bot' + token +
    '/deleteWebhook?drop_pending_updates=true');
  const webAppUrl = getConfig_('WEBAPP_URL');
  UrlFetchApp.fetch('https://api.telegram.org/bot' + token +
    '/setWebhook?url=' + encodeURIComponent(webAppUrl));
  PropertiesService.getScriptProperties().setProperty('PROD_ENABLED', 'true');
  
  // Повідомляємо Юру що система знов працює
    try {
        const readyMsg = '✅ Система знов працює\n\n' +
          'Технічні роботи завершені. Можете надсилати файли портфеля і отримувати брифи як зазвичай.';
        [
          getConfig_('TELEGRAM_CHAT_ID_DEV'),
          getConfig_('TELEGRAM_CHAT_ID_DEV2'),
          getConfig_('TELEGRAM_CHAT_ID_PROD'),
        ].forEach(function(id) { sendTelegramToChatId_(id, readyMsg); });
      } catch(e) {}
  
  Logger.log('✅ PROD ON — webhook активний, Юра повідомлений');
}

function disableProd() {
  PropertiesService.getScriptProperties().setProperty('PROD_ENABLED', 'false');
  UrlFetchApp.fetch('https://api.telegram.org/bot' + CONFIG.TG_TOKEN +
    '/deleteWebhook?drop_pending_updates=true');
  const webAppUrl = getConfig_('WEBAPP_URL');
  UrlFetchApp.fetch('https://api.telegram.org/bot' + CONFIG.TG_TOKEN +
    '/setWebhook?url=' + encodeURIComponent(webAppUrl));

  // Повідомляємо всіх трьох негайно
  const maintenanceMsg = 
    '🔧 Технічні роботи\n\n' +
    'Наразі завантаження файлів, генерація брифів і алертів тимчасово відключені — проводяться розробницькі і тестові роботи.\n\n' +
    'Ми повідомимо про готовність до подальшої роботи тут в боті.\n\n' +
    'Дякуємо за розуміння!';
  try {
    [
      getConfig_('TELEGRAM_CHAT_ID_DEV'),
      getConfig_('TELEGRAM_CHAT_ID_DEV2'),
      getConfig_('TELEGRAM_CHAT_ID_PROD'),
    ].forEach(function(id) { sendTelegramToChatId_(id, maintenanceMsg); });
  } catch(e) {}

  Logger.log('⏸ PROD OFF — всі три отримали maintenance message');
}

// ============================================================
//  7. WEBHOOK SETUP
// ============================================================

function registerWebhook() {
  const webAppUrl = getConfig_('WEBAPP_URL');
  const url = 'https://api.telegram.org/bot' + CONFIG.TG_TOKEN +
              '/setWebhook?url=' + encodeURIComponent(webAppUrl);
  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const data = JSON.parse(resp.getContentText());
  Logger.log(data.ok ? '✅ Webhook registered: ' + webAppUrl : '❌ ' + data.description);
}

function registerMakeWebhook() {
  const makeUrl = 'https://hook.eu1.make.com/yshmrxltb7xcvqi7ztfxkkrvpv6jiawv';
  const url = 'https://api.telegram.org/bot' + CONFIG.TG_TOKEN +
              '/setWebhook?url=' + encodeURIComponent(makeUrl);
  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const data = JSON.parse(resp.getContentText());
  Logger.log(data.ok ? '✅ Make webhook registered' : '❌ ' + data.description);
}

function unregisterWebhook() {
  const url  = 'https://api.telegram.org/bot' + CONFIG.TG_TOKEN + '/deleteWebhook';
  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const data = JSON.parse(resp.getContentText());
  Logger.log(data.ok ? '✅ Webhook removed' : '❌ ' + data.description);
}

function checkWebhook() {
  const url  = 'https://api.telegram.org/bot' + CONFIG.TG_TOKEN + '/getWebhookInfo';
  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const data = JSON.parse(resp.getContentText());
  Logger.log(JSON.stringify(data.result, null, 2));
}

function clearPendingUpdates() {
  UrlFetchApp.fetch('https://api.telegram.org/bot' + CONFIG.TG_TOKEN +
    '/deleteWebhook?drop_pending_updates=true');
  Logger.log('✅ Pending updates cleared');
  const webAppUrl = getConfig_('WEBAPP_URL');
  const url = 'https://api.telegram.org/bot' + CONFIG.TG_TOKEN +
              '/setWebhook?url=' + encodeURIComponent(webAppUrl) +
              '&drop_pending_updates=true';
  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  Logger.log(resp.getContentText());
}

function testSend() {
  sendTelegramMessage_('✅ Broker Analyst V2 — тест підключення успішний!');
}

function resetFileDedup() {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('LAST_FILE_ID');
  props.deleteProperty('LAST_FILE_TIME');
  Logger.log('✅ File dedup reset');
}
function checkDedupState() {
  const props = PropertiesService.getScriptProperties();
  Logger.log('LAST_UPDATE_ID: ' + props.getProperty('LAST_UPDATE_ID'));
  Logger.log('LAST_FILE_ID: ' + props.getProperty('LAST_FILE_ID'));
}
function clearDedupState() {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('LAST_UPDATE_ID');
  props.deleteProperty('LAST_FILE_ID');
  Logger.log('✅ Cleared LAST_UPDATE_ID and LAST_FILE_ID');
}