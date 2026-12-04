// Reads CS2 "In-Game Purchase" receipts out of Steam's purchase history page
// (store.steampowered.com/account/history): the only place Steam lists what was bought in the game's
// own store (Major capsules, viewer passes, keys…) with the amount charged.
//
// What the page gives, per receipt: a date, the game, the item text ("3 Some Capsule" for three, the bare
// name for one), and ONE total for the whole receipt. It gives no price per item. So a receipt with one
// kind of item is exact (total ÷ quantity), and anything else is handed back flagged, never split here.
//
// Layout known from public captures and scrapers of this page (rows `tr.wallet_table_row` with an onclick
// carrying `transid` and `appid`, cells `wht_date` / `wht_items` / `wht_type` / `wht_total`, the item in
// `div.wth_payment`). A receipt listing several different items was not available to check: such rows are
// read line by line and always flagged.
const { CURRENCIES } = require('./marketHistory');

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// Steam's price prefixes and suffixes that name exactly one currency.
const SYMBOLS = {
  '$': 'USD', 'US$': 'USD', '€': 'EUR', '£': 'GBP', 'CHF': 'CHF', 'pуб.': 'RUB', 'руб.': 'RUB', '₽': 'RUB',
  'R$': 'BRL', 'CDN$': 'CAD', 'C$': 'CAD', 'A$': 'AUD', 'NZ$': 'NZD', 'Mex$': 'MXN', 'S$': 'SGD', 'HK$': 'HKD',
  'NT$': 'TWD', 'CLP$': 'CLP', 'COL$': 'COP', 'ARS$': 'ARS', '$U': 'UYU', 'S/.': 'PEN', 'zł': 'PLN', '₴': 'UAH',
  '₸': 'KZT', '₹': 'INR', '₩': 'KRW', '₫': 'VND', '฿': 'THB', 'Rp': 'IDR', 'RM': 'MYR', '₱': 'PHP', 'P': 'PHP',
  'TL': 'TRY', '₺': 'TRY', '₪': 'ILS', 'SR': 'SAR', 'AED': 'AED', 'KD': 'KWD', 'QR': 'QAR', '₡': 'CRC', 'R': 'ZAR',
};
// Signs several currencies share: the amount alone does not say which one.
const SHARED = { '¥': ['JPY', 'CNY'], 'kr': ['NOK', 'SEK', 'DKK'], 'kr.': ['DKK', 'NOK', 'SEK'] };
const CODES = new Set([...Object.values(CURRENCIES), 'SEK', 'DKK', 'CZK', 'HUF', 'RON', 'BGN']);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, k) => {
    if (k[0] !== '#') return Object.hasOwn(ENTITIES, k.toLowerCase()) ? ENTITIES[k.toLowerCase()] : all;
    const code = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}
// The text of a piece of HTML, one entry per line or block.
function lines(html) {
  return decode(String(html || '').replace(/<(?:br|\/div|div|\/p|p|\/li|li)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ''))
    .split('\n').map(s => s.replace(/[\s ]+/g, ' ').trim()).filter(Boolean);
}
function cell(row, cls) {
  const m = new RegExp(`<td\\b[^>]*\\bclass="[^"]*\\b${cls}\\b[^>]*>([\\s\\S]*?)</td>`, 'i').exec(row);
  return m ? m[1] : null;
}

// "Dec 8, 2015" or "8 Dec, 2015" (the page is asked for in English) → "2015-12-08".
function parseDate(text) {
  const t = String(text || '').replace(/[\s ]+/g, ' ').trim();
  const m = /^([A-Za-z]{3,9})\.? (\d{1,2}), (\d{4})$/.exec(t) || /^(\d{1,2}) ([A-Za-z]{3,9})\.?,? (\d{4})$/.exec(t);
  if (!m) return null;
  const monthFirst = /[A-Za-z]/.test(m[1]);
  const month = MONTHS[(monthFirst ? m[1] : m[2]).slice(0, 3).toLowerCase()];
  const day = Number(monthFirst ? m[2] : m[1]), year = Number(m[3]);
  if (!month || day < 1 || day > 31) return null;
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date ? date : null;
}

// One printed amount → { amount, currency, currencies }. `currency` is null when the sign is shared by
// several currencies (then `currencies` lists them) or is not one this file knows. null: not one amount.
function parseAmount(text, walletCurrency = null) {
  const t = String(text || '').replace(/[\s ]+/g, ' ').trim();
  const groups = t.match(/\d[\d.,' ]*/g);
  if (!groups || groups.length !== 1 || /^[-+−]/.test(t)) return null;
  let digits = groups[0].replace(/[ ']/g, '').replace(/[.,]$/, '');
  const sign = t.replace(groups[0], ' ').replace(/[-–—]{2}/, ' ').replace(/\s+/g, ' ').trim(); // "350,--€"
  const code = (sign.match(/\b[A-Z]{3}\b/) || [])[0];
  let currency = code && CODES.has(code) ? code : null, currencies = [];
  if (!currency) {
    const bare = sign.replace(/\s+/g, '');
    if (Object.hasOwn(SYMBOLS, bare)) currency = SYMBOLS[bare];
    else if (Object.hasOwn(SHARED, bare)) {
      currencies = SHARED[bare];
      if (currencies.includes(walletCurrency)) currency = walletCurrency;
    }
  }
  // The last separator is the decimal point when two digits follow it (three for Kuwaiti dinars).
  const last = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));
  let whole = digits, cents = '';
  if (last >= 0) {
    const tail = digits.length - last - 1;
    if (tail === 2 || (tail === 3 && currency === 'KWD')) { whole = digits.slice(0, last); cents = digits.slice(last + 1); }
    else if (tail !== 3) return null; // "1,5": neither a decimal part nor a thousands group
  }
  whole = whole.replace(/[.,]/g, '');
  if (!/^\d+$/.test(whole)) return null;
  const amount = Number(`${whole}.${cents || '0'}`);
  return Number.isFinite(amount) ? { amount, currency, currencies: currency ? [currency] : currencies } : null;
}

// Every history row of a page or of a "load more" answer, as plain fields.
function parseRows(html) {
  const rows = [];
  const re = /<tr\b([^>]*\bwallet_table_row\b[^>]*)>([\s\S]*?)(?=<tr\b[^>]*\bwallet_table_row\b|<tr\b[^>]*\bid="more_history"|$)/gi;
  for (let m; (m = re.exec(String(html || '')));) {
    const onclick = decode((/\bonclick="([^"]*)"/i.exec(m[1]) || [])[1] || ''), body = m[2];
    const items = cell(body, 'wht_items'), type = cell(body, 'wht_type'), total = cell(body, 'wht_total'), date = cell(body, 'wht_date');
    const at = items == null ? -1 : items.search(/<div\b[^>]*\bwth_payment\b/i);
    const itemHtml = at < 0 ? '' : items.slice(at);
    rows.push({
      transid: (/[?&]transid=(\d+)/.exec(onclick) || [])[1] || null,
      appid: (/[?&]appid=(\d+)/.exec(onclick) || [])[1] || null,
      itemPurchase: /HelpWithItemPurchase/i.test(onclick),
      link: (/https:\/\/help\.steampowered\.com\/[^'"\s]*/.exec(onclick) || [])[0] || null,
      cells: items != null && total != null && date != null,
      dateText: lines(date)[0] || '',
      game: at < 0 ? '' : lines(items.slice(0, at)).join(' '),
      lines: lines(itemHtml),
      // Anything but plain text and line breaks inside the item block (a gift's recipient, a refund mark).
      structured: /<(?!\/?div\b|br\b)[a-z]/i.test(itemHtml) || (itemHtml.match(/<div\b/gi) || []).length > 1,
      type: lines(type)[0] || '',
      totalText: lines(total).join(' '),
      refunded: /\bwht_refunded\b|\bwth_item_refunded\b/.test(body) || /refund/i.test(lines(type)[0] || ''),
    });
  }
  return rows;
}

const CS_GAME = /^Counter-Strike(?: 2|: Global Offensive)$/;

// CS2 in-game receipts of a page. `currency`: the wallet currency (from the page's cursor), used only to
// tell apart currencies that print the same sign.
function parseHistory(html, { currency = null } = {}) {
  const rows = parseRows(html);
  if (rows.length && !rows.some(r => r.cells)) throw new Error('Steam returned the purchase history in an unexpected format.');
  const receipts = [], skipped = { refunded: 0, unidentified: 0 };
  for (const r of rows) {
    if (!r.cells) continue;
    if (!r.itemPurchase && !/^In-Game Purchase$/i.test(r.type)) continue;
    if (r.appid ? r.appid !== '730' : !CS_GAME.test(r.game)) continue;
    if (r.refunded) { skipped.refunded++; continue; }
    // Without Steam's transaction id a receipt cannot be told from one already imported.
    if (!r.transid) { skipped.unidentified++; continue; }
    const total = parseAmount(r.totalText, currency);
    receipts.push({
      id: r.transid, date: parseDate(r.dateText), dateText: r.dateText, game: r.game,
      lines: r.lines, structured: r.structured,
      total: total ? total.amount : null, totalText: r.totalText,
      currency: total ? total.currency : null, currencies: total ? total.currencies : [],
      link: r.link,
    });
  }
  return { receipts, rows: rows.length, skipped };
}

// Steam's wallet currency number (1 = USD, 3 = EUR…) → code.
const walletCurrency = n => (Object.hasOwn(CURRENCIES, 2000 + Number(n)) ? CURRENCIES[2000 + Number(n)] : null);

module.exports = { parseHistory, parseRows, parseAmount, parseDate, walletCurrency };
