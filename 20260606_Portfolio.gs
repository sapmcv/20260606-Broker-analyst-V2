/**
 * Portfolio.gs — v2.1 — 2026-05-29
 * Broker Analyst V2 — INTERFACE AGENT (portfolio ingestion + sector math)
 *
 * Domain: turn Yura's Excel file into structured portfolio state.
 * Reads the newest IndividualPositions_*.xlsx from a Google Drive folder.
 * v2.1: handles dashes in filename + CASH/TOTAL rows in any column.
 *
 * parses positions, computes sector weights, compares to targets,
 * and stores the result in Script Properties (PORTFOLIO_STATE).
 *
 * Excel format (from Schwab export):
 *   Row 0: title "Positions for account ... as of DD.MM.YYYY"
 *   Row 2: headers  #, Symbol, Description, Share in portfolio, Gain/Loss, Rating
 *   Row 3+: data    1, ANET, ARISTA..., 0.0126 (=1.26%), 0.2338 (=+23%), A
 *   Last meaningful row may be CASH.
 *
 * When the Telegram bot is built later, it will drop files into the same
 * folder — so this parsing logic is reused, not thrown away.
 */

// Drive folder that holds the portfolio xlsx files
const PORTFOLIO_FOLDER_ID = '1YnQMb2tDy3bwGM5_i083Sq9sx3BlXYlm';

// ============================================================
//  FIND + READ NEWEST FILE
// ============================================================

/**
 * Finds the newest IndividualPositions_*.xlsx in the folder.
 * "Newest" = latest by date encoded in filename (YYYYMMDD or DDMMYYYY),
 * falling back to file's last-updated time.
 * Returns the Drive File object or null.
 */
function findNewestPortfolioFile_() {
  const folder = DriveApp.getFolderById(PORTFOLIO_FOLDER_ID);
  const files = folder.getFiles();
  let best = null, bestKey = '';
  while (files.hasNext()) {
    const f = files.next();
    const name = f.getName();
    // Normalise: lowercase, strip dashes/spaces/dots so "Individual-Positions" matches
    const normalised = name.toLowerCase().replace(/[-_\s.]/g, '');
    if (normalised.indexOf('individualpositions') === -1) continue;
    // Extract a date: either YYYYMMDD (8 digits) or YYYY-MM-DD (with dashes)
    let key = '';
    const m8 = name.match(/(\d{8})/);
    const mDash = name.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m8) key = m8[1];
    else if (mDash) key = mDash[1] + mDash[2] + mDash[3];
    else key = Utilities.formatDate(f.getLastUpdated(), CONFIG.TIMEZONE, 'yyyyMMdd');
    if (key > bestKey) { bestKey = key; best = f; }
  }
  return best;
}

/**
 * Converts an xlsx Drive file to a Google Sheet temporarily, reads it,
 * then trashes the temp copy. Returns 2D array of values.
 */
function readXlsxValues_(file) {
  // Convert xlsx -> Google Sheet using Drive API advanced service is heavy;
  // instead use the simpler approach: Drive can open xlsx directly via
  // SpreadsheetApp if we make a Google-Sheets copy.
  const blob = file.getBlob();
  const resource = {
    title: 'TEMP_' + file.getName(),
    mimeType: MimeType.GOOGLE_SHEETS,
  };
  // Requires Drive advanced service OR Drive.Files.insert. Use UrlFetch-free path:
  const tempFile = Drive.Files.insert(resource, blob, { convert: true });
  const ss = SpreadsheetApp.openById(tempFile.id);
  const values = ss.getSheets()[0].getDataRange().getValues();
  // Clean up temp Google Sheet
  DriveApp.getFileById(tempFile.id).setTrashed(true);
  return values;
}

// ============================================================
//  PARSE
// ============================================================

/**
 * Parses the 2D values into a portfolio object.
 * Returns { asOf, positions:[{ticker,company,weight,gain,rating,sector}], cash, totalInvested }
 */
function parsePortfolioValues_(values) {
  let asOf = null;
  // Title row often contains "as of DD.MM.YYYY"
  if (values[0] && values[0][0]) {
    const tm = String(values[0][0]).match(/(\d{2})\.(\d{2})\.(\d{4})/);
    if (tm) asOf = tm[3] + '-' + tm[2] + '-' + tm[1];
  }

  // Find header row (contains "Symbol")
  let headerRow = -1;
  for (let i = 0; i < Math.min(values.length, 6); i++) {
    const row = values[i].map(function(c){ return String(c).toLowerCase(); });
    if (row.indexOf('symbol') !== -1) { headerRow = i; break; }
  }
  if (headerRow === -1) headerRow = 2; // fallback to known layout

  const positions = [];
  let cash = 0;

  for (let r = headerRow + 1; r < values.length; r++) {
    const row = values[r];
    // Build a lowercase text of the whole row to detect CASH / TOTAL anywhere
    const rowText = row.map(function(c){ return String(c).toLowerCase().trim(); }).join('|');

    // Skip the TOTAL summary row
    if (rowText.indexOf('total') !== -1) continue;

    // CASH can sit in any column; weight is the numeric "share" value in col index 3
    if (rowText.indexOf('cash') !== -1) {
      cash = Number(row[3]) || 0;
      continue;
    }

    const symbol = row[1] ? String(row[1]).trim().toUpperCase() : '';
    if (!symbol) continue;

    const weight = Number(row[3]) || 0;
    const gain   = (row[4] === '' || row[4] == null) ? null : Number(row[4]);
    const rating = row[5] ? String(row[5]).trim() : '-';

    positions.push({
      ticker:  symbol,
      company: row[2] ? String(row[2]).trim() : '',
      weight:  +(weight * 100).toFixed(2),       // store as percent
      gain:    gain == null ? null : +(gain * 100).toFixed(1),
      rating:  rating,
      sector:  SECTOR_MAP[symbol] || 'Unknown',
    });
  }

  const totalInvested = positions.reduce(function(s, p){ return s + p.weight; }, 0);
  return {
    asOf: asOf,
    positions: positions,
    cash: +(cash * 100).toFixed(2),
    totalInvested: +totalInvested.toFixed(2),
  };
}

// ============================================================
//  SECTOR MATH
// ============================================================

/**
 * Computes sector weights and compares against SECTOR_TARGETS.
 * Returns array sorted by current weight desc:
 *   [{sector, label, current, min, max, gap, status}]
 */
function computeSectorWeights_(portfolio) {
  const totals = {};
  portfolio.positions.forEach(function(p) {
    totals[p.sector] = (totals[p.sector] || 0) + p.weight;
  });
  totals['Cash'] = portfolio.cash;

  const out = [];
  Object.keys(totals).forEach(function(sector) {
    const cur = +totals[sector].toFixed(1);
    const tgt = SECTOR_TARGETS[sector];
    let gap = 0, status = 'unknown';
    if (tgt) {
      if (cur > tgt.max) { gap = +(cur - tgt.max).toFixed(1); status = 'overweight'; }
      else if (cur < tgt.min) { gap = +(cur - tgt.min).toFixed(1); status = 'underweight'; }
      else { gap = 0; status = 'on-target'; }
    }
    out.push({
      sector: sector,
      label: tgt ? tgt.label : sector,
      current: cur,
      min: tgt ? tgt.min : null,
      max: tgt ? tgt.max : null,
      gap: gap,
      status: status,
    });
  });
  out.sort(function(a, b){ return b.current - a.current; });
  return out;
}

/** Convenience: weight of one ticker in current portfolio (or null). */
function getTickerWeight_(portfolio, symbol) {
  const p = portfolio.positions.find(function(x){ return x.ticker === symbol; });
  return p ? p.weight : null;
}

/** Convenience: weight of a ticker's sector. */
function getSectorWeight_(sectorRows, symbol) {
  const sec = SECTOR_MAP[symbol];
  if (!sec) return null;
  const row = sectorRows.find(function(x){ return x.sector === sec; });
  return row ? row.current : null;
}

// ============================================================
//  PUBLIC: REFRESH STATE FROM DRIVE
// ============================================================

/**
 * Main entry: read newest file, parse, compute sectors, save to state.
 * Returns the full state object. Other agents read state via getPortfolioState().
 */
function refreshPortfolioFromDrive() {
  const file = findNewestPortfolioFile_();
  if (!file) throw new Error('No IndividualPositions file found in folder ' + PORTFOLIO_FOLDER_ID);

  const values = readXlsxValues_(file);
  const portfolio = parsePortfolioValues_(values);
  const sectors = computeSectorWeights_(portfolio);

  const state = {
    sourceFile: file.getName(),
    asOf: portfolio.asOf,
    refreshedAt: new Date().toISOString(),
    cash: portfolio.cash,
    totalInvested: portfolio.totalInvested,
    positionCount: portfolio.positions.length,
    positions: portfolio.positions,
    sectors: sectors,
  };
  setState_('PORTFOLIO_STATE', state);
  return state;
}

/** Read the saved portfolio state (or null if never refreshed). */
function getPortfolioState() {
  return getState_('PORTFOLIO_STATE', null);
}

// ============================================================
//  SELF-TEST
// ============================================================

function testPortfolio() {
  Logger.log('--- Testing Portfolio Interface Agent ---');
  const state = refreshPortfolioFromDrive();
  Logger.log('Source file: ' + state.sourceFile);
  Logger.log('As of: ' + state.asOf);
  Logger.log('Positions: ' + state.positionCount + ' | Cash: ' + state.cash + '% | Invested: ' + state.totalInvested + '%');
  Logger.log('--- Sector weights vs targets ---');
  state.sectors.forEach(function(s) {
    const tgt = (s.min != null) ? (s.min + '-' + s.max + '%') : 'n/a';
    const gapStr = s.gap !== 0 ? ' (gap ' + (s.gap > 0 ? '+' : '') + s.gap + 'pp)' : '';
    Logger.log('  ' + s.label + ': ' + s.current + '% | target ' + tgt + ' | ' + s.status + gapStr);
  });
  // Spot-check key tickers
  Logger.log('--- Spot checks ---');
  Logger.log('WDC weight: ' + getTickerWeight_(state, 'WDC') + '%');
  Logger.log('RKLB weight: ' + getTickerWeight_(state, 'RKLB') + '%');
  Logger.log('IT sector weight: ' + getSectorWeight_(state.sectors, 'WDC') + '%');
}