/**
 * Returns authoritative current date/time in Europe/Madrid (CET/CEST).
 * Source: timeapi.io (external API)
 * Fallback: Apps Script local Utilities if API fails.
 *
 * Returns object: { date, time, dateTime, dayOfWeek, timeZone, source }
 */
function getCurrentCetTime() {
  try {
    const url = 'https://timeapi.io/api/time/current/zone?timeZone=Europe/Madrid';
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (resp.getResponseCode() === 200) {
      const data = JSON.parse(resp.getContentText());
      return {
        date:       data.date,         // "06/03/2026" (MM/DD/YYYY)
        time:       data.time,         // "14:32"
        dateTime:   data.dateTime,     // "2026-06-03T14:32:00.0000000"
        dayOfWeek:  data.dayOfWeek,    // "Wednesday"
        timeZone:   data.timeZone,     // "Europe/Madrid"
        source:     'timeapi.io',
      };
    }
    throw new Error('HTTP ' + resp.getResponseCode());
  } catch(e) {
    Logger.log('getCurrentCetTime API error: ' + e.message + ' — using local fallback');
    const now = new Date();
    return {
      date:       Utilities.formatDate(now, 'Europe/Madrid', 'MM/dd/yyyy'),
      time:       Utilities.formatDate(now, 'Europe/Madrid', 'HH:mm'),
      dateTime:   Utilities.formatDate(now, 'Europe/Madrid', "yyyy-MM-dd'T'HH:mm:ss"),
      dayOfWeek:  Utilities.formatDate(now, 'Europe/Madrid', 'EEEE'),
      timeZone:   'Europe/Madrid',
      source:     'local-fallback',
    };
  }
}

/**
 * Test function — logs current CET time from both sources.
 */
function testCetTime() {
  const t = getCurrentCetTime();
  Logger.log('=== Current CET time ===');
  Logger.log('  Date:      ' + t.date);
  Logger.log('  Time:      ' + t.time);
  Logger.log('  Day:       ' + t.dayOfWeek);
  Logger.log('  DateTime:  ' + t.dateTime);
  Logger.log('  Source:    ' + t.source);
}