const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { parseHistory, parseRows, parseAmount, parseDate, walletCurrency } = require('../src/lib/storeHistory');
const { InventoryStore } = require('../src/lib/inventory');
const { InvestmentStore, STORE_WHERE } = require('../src/lib/investments');

// Row markup copied from a public capture of store.steampowered.com/account/history (a 2015 page saved in a
// GitHub gist), with ids and names replaced. It pins the parser to that layout; it does not show that the
// page Steam serves today still has it. No row listing several different in-game items was available, so
// the row built for that case below is a guess at the layout, there only to show such a row is never priced.
const tip = `data-tooltip-content="<div class='wallet_tip'><table><tr><td>Previous wallet balance:</td><td style='text-align: right'>$5.00</td></table></div>"`;
function row({ onclick, date, items, type = '<div>In-Game Purchase</div>\n<div class="wth_payment">\n\t\tWallet\t\t</div>', total, extra = '' }) {
  return `<tr class="wallet_table_row wallet_table_row_amt_change" onclick="location.href='${onclick}'">
		<td class="wht_date">${date}</td>
		<td data-tooltip-content="Click to get help with this purchase" class="wht_items "">
			${items}
		</td>
		<td class="wht_type ${extra}">
			${type}
		</td>
		<td class="wht_total ">
							${total}					</td>
		<td class="wht_wallet_change wallet_column" ${tip}>-${total}</td>
		<td class="wht_wallet_balance wallet_column" ${tip}> $2.51</td>
	</tr>`;
}
const item = (name, game = 'Counter-Strike 2') => `<div>${game}</div>\n<div class="wth_payment">\n\t ${name}\t\t</div>`;
const help = (transid, appid = 730) => `https://help.steampowered.com/#HelpWithItemPurchase?transid=${transid}&appid=${appid}`;
const table = rows => `<table class="wallet_history_table"><thead><tr><th class="wht_date">Date</th></tr></thead><tbody>${rows.join('\n')}
	<tr id="more_history" style="display: none"></tr></tbody></table>`;

const CAPSULE = row({ onclick: help('111'), date: 'Dec 8, 2015', items: item('3 Test 2025 Legends Sticker Capsule'), total: '$2.97' });
const KEY = row({ onclick: help('222'), date: 'Oct 24, 2015', items: item('Test Case Key', 'Counter-Strike: Global Offensive'), total: '$2.49' });
const OTHER_GAME = row({ onclick: help('333', 273110), date: 'Nov 5, 2014', items: item('Weapon Package', 'Another Game'), total: '$0.99' });
const GIFT = row({ onclick: 'https://help.steampowered.com/#HelpWithPurchase?transid=444', date: 'Dec 27, 2015',
  items: '<div style="clear: both">Some Game</div><div class="wth_payment"><div><div class="help_purchase_img"><img src="x.png"></div>Gift sent to <a href="https://steamcommunity.com/profiles/1/">Friend</a></div></div>',
  type: '<div>Gift Purchase</div><div class="wth_payment"><div>$2.51 Wallet</div><div>$12.48 Visa</div></div>', total: '$14.99' });
const WALLET = row({ onclick: 'https://help.steampowered.com/#HelpWithWalletCredit?transid=555', date: 'Dec 8, 2015',
  items: 'Purchased $5.00 Wallet Credit', type: '<div>Purchase</div><div class="wth_payment">Visa **90</div>', total: '$5.00' });

test('reads CS in-game receipts and leaves gifts, wallet credit and other games out', () => {
  const page = parseHistory(table([GIFT, CAPSULE, WALLET, KEY, OTHER_GAME]));
  assert.equal(page.rows, 5);
  assert.deepEqual(page.receipts, [
    { id: '111', date: '2015-12-08', dateText: 'Dec 8, 2015', game: 'Counter-Strike 2', lines: ['3 Test 2025 Legends Sticker Capsule'],
      structured: false, total: 2.97, totalText: '$2.97', currency: 'USD', currencies: ['USD'], link: help('111') },
    { id: '222', date: '2015-10-24', dateText: 'Oct 24, 2015', game: 'Counter-Strike: Global Offensive', lines: ['Test Case Key'],
      structured: false, total: 2.49, totalText: '$2.49', currency: 'USD', currencies: ['USD'], link: help('222') },
  ]);
  assert.deepEqual(page.skipped, { refunded: 0, unidentified: 0 });
});

test('the DOM-serialised table (escaped attributes) reads the same', () => {
  const dom = table([CAPSULE]).replace(/&appid/g, '&amp;appid').replace(/class="wht_items ""/g, 'class="wht_items "')
    .replace(/data-tooltip-content="(<div[^"]*)"/g, (all, v) => `data-tooltip-content="${v.replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`);
  assert(dom.includes('&lt;td&gt;') && dom.includes('&amp;appid'));
  assert.deepEqual(parseHistory(dom).receipts, parseHistory(table([CAPSULE])).receipts);
});

test('a row without an app id counts only under a Counter-Strike game name', () => {
  const onclick = 'https://help.steampowered.com/en/wizard/HelpWithItemPurchase?transid=9';
  assert.equal(parseHistory(table([row({ onclick, date: '8 Dec, 2025', items: item('Test Capsule'), total: '0,99€' })])).receipts[0].date, '2025-12-08');
  assert.deepEqual(parseHistory(table([row({ onclick, date: '8 Dec, 2025', items: item('Thing', 'Another Game'), total: '0,99€' })])).receipts, []);
});

test('several items on one receipt keep one total and are marked, never priced', () => {
  const two = row({ onclick: help('666'), date: 'Jun 1, 2025', total: '$5.00',
    items: '<div>Counter-Strike 2</div><div class="wth_payment">2 Test Capsule A<br>Test Capsule B</div>' });
  const [receipt] = parseHistory(table([two])).receipts;
  assert.deepEqual(receipt.lines, ['2 Test Capsule A', 'Test Capsule B']);
  assert.equal(receipt.total, 5);
  const nested = row({ onclick: help('667'), date: 'Jun 1, 2025', total: '$5.00',
    items: '<div>Counter-Strike 2</div><div class="wth_payment"><span>Test Capsule A</span></div>' });
  assert.equal(parseHistory(table([nested])).receipts[0].structured, true);
});

test('refunded rows and rows without a transaction id are counted, not returned', () => {
  const refunded = row({ onclick: help('777'), date: 'Jun 1, 2025', items: item('Test Capsule'), total: '$1.00', extra: 'wht_refunded' });
  const noId = row({ onclick: 'https://help.steampowered.com/#HelpWithItemPurchase?appid=730', date: 'Jun 1, 2025', items: item('Test Capsule'), total: '$1.00' });
  const page = parseHistory(table([refunded, noId]));
  assert.deepEqual(page.receipts, []);
  assert.deepEqual(page.skipped, { refunded: 1, unidentified: 1 });
});

test('an unreadable amount or date stays empty instead of being guessed', () => {
  const [receipt] = parseHistory(table([row({ onclick: help('888'), date: '2025年6月1日', items: item('Test Capsule'), total: '$2.50 $0.16 $2.66' })])).receipts;
  assert.equal(receipt.total, null);
  assert.equal(receipt.totalText, '$2.50 $0.16 $2.66');
  assert.equal(receipt.currency, null);
  assert.equal(receipt.date, null);
});

test('rows without the known cells are a format change, an empty history is not', () => {
  assert.throws(() => parseHistory('<table class="wallet_history_table"><tr class="wallet_table_row"><td class="other">x</td></tr></table>'),
    /unexpected format/);
  assert.deepEqual(parseHistory(table([])).receipts, []);
  assert.equal(parseRows(table([])).length, 0);
});

test('amounts: separators, signs on either side, shared signs and non-amounts', () => {
  const amount = (text, wallet) => { const a = parseAmount(text, wallet); return a && [a.amount, a.currency]; };
  assert.deepEqual(amount('$2.49'), [2.49, 'USD']);
  assert.deepEqual(amount('$1,299.00 USD'), [1299, 'USD']);
  assert.deepEqual(amount('2,49€'), [2.49, 'EUR']);
  assert.deepEqual(amount('350,--€'), [350, 'EUR']);
  assert.deepEqual(amount('1.299,00 pуб.'), [1299, 'RUB']);
  assert.deepEqual(amount('1 234,56 ₴'), [1234.56, 'UAH']);
  assert.deepEqual(amount('₹ 1,299'), [1299, 'INR']);
  assert.deepEqual(amount('CDN$ 3.29'), [3.29, 'CAD']);
  assert.deepEqual(amount('R$ 12,99'), [12.99, 'BRL']);
  assert.deepEqual(amount('CHF 3.50'), [3.5, 'CHF']);
  assert.deepEqual(amount('¥ 1,200'), [1200, null]);
  assert.deepEqual(parseAmount('¥ 1,200').currencies, ['JPY', 'CNY']);
  assert.deepEqual(amount('¥ 1,200', 'JPY'), [1200, 'JPY']);
  assert.deepEqual(amount('¥ 1,200', 'EUR'), [1200, null]);
  assert.deepEqual(amount('59 kr'), [59, null]);
  assert.deepEqual(amount('12.00 ¤'), [12, null]);
  for (const text of ['', 'Free', '-$2.49', '$2.50 $0.16', '1,5 €']) assert.equal(parseAmount(text), null, text);
});

test('dates in both English orders, nothing else', () => {
  assert.equal(parseDate('Dec 8, 2015'), '2015-12-08');
  assert.equal(parseDate('8 Dec, 2015'), '2015-12-08');
  assert.equal(parseDate('November 22, 2025'), '2025-11-22');
  assert.equal(parseDate('Feb 30, 2025'), null);
  assert.equal(parseDate('8 déc. 2015'), null);
  assert.equal(walletCurrency(3), 'EUR');
  assert.equal(walletCurrency(undefined), null);
});

// ---- the reader: a fake window standing in for Steam's page
function communityFixture(page) {
  const file = require.resolve('../src/lib/community');
  const module = { exports: {} };
  const session = { cookies: { get: async () => [], flushStore: async () => {} } };
  let url = '';
  const scripts = [];
  class BrowserWindow {
    constructor() {
      this.webContents = {
        getURL: () => url, isLoading: () => false,
        executeJavaScript: async script => { scripts.push(script); return page.run(script, scripts.length); },
      };
    }
    async loadURL(target) { url = page.land(target); }
    isDestroyed() { return true; }
  }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module, setTimeout, URL,
    require: name => name === 'electron' ? { BrowserWindow, session: { fromPartition: () => session } } : require(`../src/lib/${name.slice(2)}`),
  }, { filename: file });
  return { community: new module.exports.Community(), scripts, exports: module.exports };
}

test('the reader follows Steam’s cursor to the end and reports every page', async () => {
  const cursors = [{ wallet_txnid: '10', timestamp_newest: 5, balance: '799', currency: 3 }, { wallet_txnid: '20', timestamp_newest: 4, balance: '1', currency: 3 }];
  const { community, scripts } = communityFixture({
    land: target => target,
    run: (script, n) => (n === 1 ? { url: 'x', html: table([CAPSULE]), cursor: cursors[0], sessionid: 'abc', more: true }
      : n === 2 ? { status: 200, html: [KEY, CAPSULE].join(''), cursor: cursors[1] }
        : { status: 200, html: row({ onclick: help('999'), date: 'Jan 2, 2015', items: item('Test Capsule'), total: '¥ 12.00' }), cursor: null }),
  });
  const progress = [];
  const result = await community.storeHistory({ delayMs: 0, onProgress: p => progress.push([p.page, p.read, p.rows]) });
  assert.equal(result.complete, true);
  assert.equal(result.note, null);
  assert.deepEqual([...result.receipts.map(r => r.id)], ['111', '222', '999']); // the repeated row is kept once
  assert.equal(result.rows, 4);
  assert.equal(result.currency, 'EUR');
  assert.equal(result.receipts[2].currency, null); // a yen/yuan sign on a euro wallet is not resolved
  assert.deepEqual(progress, [[1, 1, 1], [2, 2, 3], [3, 3, 4]]);
  assert.equal(scripts.length, 3);
  assert(scripts[1].includes('account/AjaxLoadMoreHistory/') && scripts[1].includes(JSON.stringify(cursors[0])) && scripts[1].includes('"abc"'));
  assert(scripts[2].includes(JSON.stringify(cursors[1])));
});

test('the reader says so when it is signed out, when Steam stops answering and when the page changed', async () => {
  const signedOut = communityFixture({ land: () => 'https://store.steampowered.com/login/?redir=account%2Fhistory%2F', run: () => null });
  await assert.rejects(signedOut.community.storeHistory(), e => e.signedOut === true && e.store === true && /not signed in/i.test(e.message));
  assert.equal(signedOut.scripts.length, 0);

  const limited = communityFixture({ land: t => t, run: (s, n) => (n === 1 ? { html: table([CAPSULE]), cursor: { a: 1 }, sessionid: 'abc' } : { status: 429 }) });
  const partial = await limited.community.storeHistory({ delayMs: 0 });
  assert.equal(partial.complete, false);
  assert.match(partial.note, /rate-limiting/);
  assert.equal(partial.receipts.length, 1);

  const stuck = communityFixture({ land: t => t, run: (s, n) => (n === 1 ? { html: table([]), cursor: { a: 1 }, sessionid: 'abc' } : { status: 200, html: '', cursor: { a: 1 } }) });
  assert.equal((await stuck.community.storeHistory({ delayMs: 0 })).complete, false);
  assert.equal(stuck.scripts.length, 2);

  const hidden = communityFixture({ land: t => t, run: () => ({ html: table([CAPSULE]), cursor: null, sessionid: 'abc', more: true }) });
  const unsure = await hidden.community.storeHistory({ delayMs: 0 });
  assert.equal(unsure.complete, false);
  assert.match(unsure.note, /could not load/);

  const changed = communityFixture({ land: t => t, run: () => ({ html: null, cursor: null, sessionid: null }) });
  await assert.rejects(changed.community.storeHistory(), /unexpected format/);
});

// ---- the store
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inventory = new InventoryStore(dir, { fetch: async () => { throw new Error('offline'); } });
  fs.mkdirSync(inventory.dir, { recursive: true });
  fs.writeFileSync(inventory.file('catalogue.json'), JSON.stringify({ version: 2, t: Date.now(),
    defs: { 1: [{ name: 'Test 2025 Legends Sticker Capsule', hash: 'Test 2025 Legends Sticker Capsule', icon: 'capsule-icon' }] } }));
  inventory.priceList = async () => ({ t: 123, p: { 'Test 2025 Legends Sticker Capsule': [0.5], '2020 Test Legends': [1], 'Test Legends': [2], '10 Year Test Capsule': [3] } });
  inventory.rates = async () => ({ t: 123, r: { USD: 1, EUR: 0.8 } });
  inventory.queueImages = () => {};
  inventory.knownImages = () => ({});
  const file = path.join(dir, 'investments.json');
  return { dir, file, inventory, store: new InvestmentStore(dir, { inventory }), disk: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}
const receipt = (id, lines, extra = {}) => ({ id, date: '2025-06-01', dateText: 'Jun 1, 2025', lines, structured: false,
  total: 2.97, totalText: '$2.97', currency: 'USD', currencies: ['USD'], link: null, ...extra });

test('a receipt of one kind of item gets total ÷ quantity; nothing is saved by the preview', async t => {
  const { store, file } = fixture(t);
  const p = await store.previewStore([receipt('1', ['3 Test 2025 Legends Sticker Capsule']), receipt('2', ['Test Case Key'], { total: 2.49 })]);
  assert.equal(p.where, STORE_WHERE);
  assert.deepEqual(p.receipts[0].lines, [{ name: 'Test 2025 Legends Sticker Capsule', qty: 3, unit: 0.99, known: true, icon: 'capsule-icon', priceUsd: 0.5 }]);
  assert.deepEqual([p.receipts[0].needs, p.receipts[0].notes, p.receipts[0].shop], [[], [], true]);
  assert.deepEqual([p.receipts[1].lines[0].qty, p.receipts[1].lines[0].unit, p.receipts[1].notes, p.receipts[1].shop], [1, 2.49, ['name'], false]);
  assert.equal(fs.existsSync(file), false);
});

test('a leading number is a quantity only when the item names settle it', async t => {
  const { store } = fixture(t);
  const p = await store.previewStore([
    receipt('1', ['10 Year Test Capsule']), // a name that starts with a number
    receipt('2', ['2020 Test Legends']), // both "2020 Test Legends" and "Test Legends" exist
    receipt('3', ['2 Unknown Thing']), // neither is known
    receipt('4', ['4 Test Legends'], { total: 10 }),
  ]);
  assert.deepEqual(p.receipts.map(r => [r.lines[0].name, r.lines[0].qty, r.needs]), [
    ['10 Year Test Capsule', 1, []], ['Test Legends', 2020, ['qty']], ['Unknown Thing', 2, ['qty']], ['Test Legends', 4, []]]);
  assert.equal(p.receipts[3].lines[0].unit, 2.5);
  const uneven = (await store.previewStore([receipt('5', ['3 Test Legends'], { total: 10 })])).receipts[0];
  assert.deepEqual(uneven.notes, ['uneven']);
  assert.equal(uneven.lines[0].unit * 3, 10);
});

test('several items, a missing total, currency or date are left to complete, with no price filled in', async t => {
  const { store } = fixture(t);
  const p = await store.previewStore([
    receipt('1', ['2 Test Legends', 'Test 2025 Legends Sticker Capsule'], { total: 5 }),
    receipt('2', ['Test Legends'], { structured: true }),
    receipt('3', ['Test Legends'], { total: null, currency: null, currencies: [], date: null }),
    receipt('4', []),
  ]);
  assert.deepEqual(p.receipts.map(r => r.needs), [['split'], ['split'], ['total', 'currency', 'date'], ['items']]);
  assert(p.receipts.every(r => r.lines.every(line => line.unit === null)));
});

test('importing saves the reviewed amounts once; a repeat adds nothing', async t => {
  const { dir, store, disk, inventory } = fixture(t);
  const selection = [
    { id: '1', date: '2025-06-01', lines: [{ name: 'Test 2025 Legends Sticker Capsule', qty: 3, buyPrice: 0.99, buyCurrency: 'EUR' }] },
    { id: '2', date: '2025-06-01', lines: [{ name: 'Test 2025 Legends Sticker Capsule', qty: 2, buyPrice: 0.99, buyCurrency: 'EUR' },
      { name: 'Test Legends', qty: 1, buyPrice: 3.02, buyCurrency: 'EUR' }] },
  ];
  assert.deepEqual(await store.importStore(selection), { added: 6, receipts: 2, skipped: 0 });
  // Same item, day, price and place: one line.
  assert.deepEqual(store.items.map(r => [r.name, r.qty, r.buyPrice, r.buyCurrency, r.buyDate, r.where, r.icon]), [
    ['Test 2025 Legends Sticker Capsule', 5, 0.99, 'EUR', '2025-06-01', STORE_WHERE, 'capsule-icon'],
    ['Test Legends', 1, 3.02, 'EUR', '2025-06-01', STORE_WHERE, null]]);
  assert.deepEqual(disk().storeIds, ['1', '2']);
  const before = fs.readFileSync(path.join(dir, 'investments.json'), 'utf8');
  assert.deepEqual(await store.importStore(selection), { added: 0, receipts: 0, skipped: 2 });
  assert.equal(fs.readFileSync(path.join(dir, 'investments.json'), 'utf8'), before);
  const reopened = new InvestmentStore(dir, { inventory });
  assert.deepEqual(await reopened.importStore([...selection, selection[0]]), { added: 0, receipts: 0, skipped: 3 });
  assert.equal((await reopened.previewStore([receipt('1', ['3 Test Legends']), receipt('7', ['Test Legends'])])).already, 1);
  // A later edit or delete keeps the receipt marked imported.
  reopened.remove(reopened.items[0].id);
  assert.deepEqual(disk().storeIds, ['1', '2']);
});

test('a line without a price, a currency or a whole quantity fails the import and saves nothing', async t => {
  const { store, file } = fixture(t);
  const line = { name: 'Test Legends', qty: 1, buyPrice: 1, buyCurrency: 'USD' };
  const good = { id: '1', date: '2025-06-01', lines: [line] };
  for (const [bad, message] of [
    [{ ...line, buyPrice: undefined }, /price paid/], [{ ...line, buyPrice: '1' }, /price paid/], [{ ...line, buyPrice: NaN }, /finite/],
    [{ ...line, buyCurrency: undefined }, /currency/], [{ ...line, qty: undefined }, /Quantity/], [{ ...line, qty: 1.5 }, /Quantity/],
    [{ ...line, name: ' ' }, /name/i],
  ]) await assert.rejects(store.importStore([good, { id: '2', date: null, lines: [bad] }]), message);
  await assert.rejects(store.importStore([{ id: 'abc', lines: [line] }]), /Receipt id/);
  await assert.rejects(store.importStore([{ id: '3', lines: [] }]), /at least one item/);
  await assert.rejects(store.importStore('x'), /Nothing to import/);
  assert.equal(fs.existsSync(file), false);
  assert.equal(store.storeIds.size, 0);
});

test('a purchase already tracked by hand is pointed out, and files without store ids keep their shape', async t => {
  const { store, disk } = fixture(t);
  await store.add({ name: 'Test Legends', qty: 1, buyPrice: 1, buyCurrency: 'USD', buyDate: '2025-06-01' });
  assert.equal(Object.hasOwn(disk(), 'storeIds'), false);
  assert.deepEqual((await store.previewStore([receipt('1', ['Test Legends'], { total: 1 })])).receipts[0].notes, ['tracked']);
});

// ---- the review window, on a stand-in for the page (elements are plain objects)
function reviewFixture() {
  const el = (tag, attrs = {}, ...children) => ({ tag, attrs: attrs || {}, value: attrs?.value ?? '', checked: !!attrs?.checked, textContent: '', className: attrs?.class || '',
    children: children.flat(Infinity).filter(c => c != null && c !== false), replaceChildren(...c) { this.children = c; } });
  const sent = [], toasts = [];
  let shown = null;
  const ctx = vm.createContext({
    state: { settings: { inventory: { currency: 'USD' } } }, console, Intl, Map, Set, localStorage: { getItem: () => null, setItem() {} },
    api: { onInvestmentImportProgress() {}, investments: async () => ({ items: [], rates: { USD: 1, EUR: 0.8 } }),
      investmentStoreImport: async selection => { sent.push(JSON.parse(JSON.stringify(selection))); return { added: 1, receipts: selection.length, skipped: 0 }; } },
    h: el, $: () => null, icon: () => null, spinner: () => null, toggle: () => null, pickSvg: () => null, PICK_ICONS: {}, invPic: () => el('img'), invImages: new Map(),
    toast: (message, kind = '') => toasts.push([message, kind]), modal: content => { shown = content; }, closeModal: () => { shown = null; },
    select: (value, options, onchange) => el('select', { options, onchange }), fmtNum: n => String(n), UI_LOCALE: 'en-US', ago: () => '',
  });
  vm.runInContext(fs.readFileSync(require.resolve('../src/renderer/investments.js'), 'utf8'), ctx);
  const all = (node, test, out = []) => { if (node && typeof node === 'object') { if (test(node)) out.push(node); (node.children || []).forEach(c => all(c, test, out)); } return out; };
  const text = node => (typeof node === 'string' ? node : (node.children || []).map(text).join(''));
  return { ctx, sent, toasts, shown: () => shown, all, text,
    rows: () => all(shown, n => /\bivs-row\b/.test(n.className)),
    press: label => all(shown, n => n.tag === 'button' && text(n) === label)[0].attrs.onclick(),
    settle: () => new Promise(r => setTimeout(r, 5)) };
}
const previewRow = (id, lines, extra = {}) => ({ id, date: '2025-06-01', dateText: 'Jun 1, 2025', total: 2.97, totalText: '$2.97', currency: 'USD', currencies: ['USD'],
  link: null, lines, needs: [], notes: [], shop: true, ...extra });
const previewLine = (name, qty, unit) => ({ name, qty, unit, known: true, icon: null, priceUsd: 1 });

test('the review sends Steam’s amounts for clear purchases and holds back the ones to complete', async () => {
  const f = reviewFixture();
  f.ctx.ivStoreReview({ already: 0, read: 3, rows: 9, complete: true, note: null, skipped: { refunded: 0, unidentified: 0 }, receipts: [
    previewRow('1', [previewLine('Test Capsule', 3, 0.99)]),
    previewRow('2', [previewLine('Test Capsule A', 2, null), previewLine('Test Capsule B', 1, null)], { total: 5, totalText: '$5.00', needs: ['split'] }),
    previewRow('3', [previewLine('Test Case Key', 1, 2.49)], { total: 2.49, shop: false, notes: ['name'] }),
  ] });
  // Capsules and passes first: the key is not listed, the clear capsule purchase is ticked, the split one is not.
  const boxes = () => f.rows().map(r => r.children[0]);
  assert.deepEqual(boxes().map(b => b.checked), [true, false]);
  const prices = (at = 1) => f.all(f.rows()[at], n => /ivs-price/.test(n.className));
  assert.deepEqual(prices().map(p => p.value), ['', '']); // no price is filled in for a shared total
  assert.match(f.text(f.rows()[1]), /one total for several items/);

  f.press('Import ticked');
  await f.settle();
  assert.deepEqual(f.sent, [[{ id: '1', date: '2025-06-01', lines: [{ name: 'Test Capsule', qty: 3, buyPrice: 0.99, buyCurrency: 'USD' }] }]]);
  assert.equal(f.shown(), null);

  f.ctx.ivStoreReview({ already: 0, read: 1, rows: 9, complete: true, note: null, skipped: {}, receipts: [
    previewRow('2', [previewLine('Test Capsule A', 2, null), previewLine('Test Capsule B', 1, null)], { total: 5, totalText: '$5.00', needs: ['split'] }) ] });
  const tick = boxes()[0];
  tick.checked = true;
  tick.attrs.onchange({ target: tick });
  f.press('Import ticked');
  await f.settle();
  assert.equal(f.sent.length, 1); // still no price: nothing is sent
  assert.match(f.toasts[f.toasts.length - 1][0], /price paid per item/);
  assert.equal(prices(0).length, 2);
  prices(0).forEach((p, i) => p.attrs.oninput({ target: { value: ['1,50', '2'][i] } }));
  f.press('Import ticked');
  await f.settle();
  assert.deepEqual(f.sent[1], [{ id: '2', date: '2025-06-01', lines: [
    { name: 'Test Capsule A', qty: 2, buyPrice: 1.5, buyCurrency: 'USD' }, { name: 'Test Capsule B', qty: 1, buyPrice: 2, buyCurrency: 'USD' }] }]);
});

test('the review lets unknown names be corrected and requires missing dates', async () => {
  const f = reviewFixture();
  f.ctx.ivStoreReview({ already: 0, read: 1, rows: 1, complete: true, skipped: {}, receipts: [
    previewRow('5', [previewLine('Old Sticker Name', 1, 2.97)], { notes: ['name'] }) ] });
  const [name] = f.all(f.shown(), n => /ivs-name/.test(n.className));
  assert.ok(name);
  name.attrs.oninput({ target: { value: 'Sticker | Correct Name' } });
  const [date] = f.all(f.shown(), n => n.tag === 'input' && n.attrs.type === 'date');
  date.attrs.oninput({ target: { value: '' } });
  f.press('Import ticked');
  await f.settle();
  assert.equal(f.sent.length, 0);
  assert.match(f.toasts.at(-1)[0], /Enter the date/);
  date.attrs.oninput({ target: { value: '2025-06-01' } });
  f.press('Import ticked');
  await f.settle();
  assert.equal(f.sent[0][0].lines[0].name, 'Sticker | Correct Name');
});

test('changing the quantity of a one-item purchase keeps the total, and an unknown currency blocks it', async () => {
  const f = reviewFixture();
  f.ctx.ivStoreReview({ already: 0, read: 1, rows: 1, complete: true, note: null, skipped: {}, receipts: [
    previewRow('4', [previewLine('Test Legends', 2020, 0.01)], { total: 20, totalText: '¥ 20.00', currency: null, currencies: ['JPY', 'CNY'], needs: ['currency', 'qty'] }) ] });
  const [box] = f.rows().map(r => r.children[0]);
  assert.equal(box.checked, false);
  box.checked = true;
  box.attrs.onchange({ target: box });
  const [qty] = f.all(f.shown(), n => /ivs-qty/.test(n.className)), [name] = f.all(f.shown(), n => /ivs-name/.test(n.className));
  name.attrs.oninput({ target: { value: '2020 Test Legends' } });
  qty.attrs.oninput({ target: { value: '4' } });
  f.press('Import ticked');
  await f.settle();
  assert.equal(f.sent.length, 0);
  assert.match(f.toasts[f.toasts.length - 1][0], /currency/);
  const [pick] = f.all(f.shown(), n => n.tag === 'select' && n.attrs.options.some(o => o[0] === 'JPY'));
  assert.deepEqual([...pick.attrs.options.slice(0, 3).map(o => o[0])], ['', 'JPY', 'CNY']);
  pick.attrs.onchange('JPY');
  f.press('Import ticked');
  await f.settle();
  assert.deepEqual(f.sent, [[{ id: '4', date: '2025-06-01', lines: [{ name: '2020 Test Legends', qty: 4, buyPrice: 5, buyCurrency: 'JPY' }] }]]);
});
