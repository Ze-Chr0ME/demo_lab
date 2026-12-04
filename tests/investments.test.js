const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { InventoryStore } = require('../src/lib/inventory');
const { InvestmentStore } = require('../src/lib/investments');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'investments-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inventory = new InventoryStore(dir, { fetch: async () => { throw new Error('offline'); } });
  fs.mkdirSync(inventory.dir, { recursive: true });
  fs.writeFileSync(inventory.file('catalogue.json'), JSON.stringify({ version: 2, t: Date.now(),
    defs: { 1: [{ name: 'Case Alpha', hash: 'Case Alpha', icon: 'case-icon' }] },
    skins: { '7:1': [{ name: 'AK-47 | Test', hash: 'AK-47 | Test', painted: true, icon: 'skin-icon' }] },
  }));
  inventory.priceList = async source => ({ t: 123, p: source === 'skinport' ? { 'Case Alpha': [3] } : {
    'Case Alpha': [10], 'Case Alpha Premium': [20], 'Other Case Alpha': [100], 'Case Beta': [40],
  } });
  inventory.rates = async () => ({ t: 123, r: { USD: 1, EUR: 0.8 } });
  let queued = [];
  inventory.queueImages = icons => { queued = icons; };
  inventory.knownImages = icons => Object.fromEntries(icons.filter(Boolean).map(icon => [icon, `/cache/${icon}.png`]));
  const store = new InvestmentStore(dir, { inventory });
  return { dir, store, inventory, queued: () => queued };
}

test('add, edit, sell, un-sell and remove persist only stored fields', async t => {
  const { dir, store, inventory, queued } = fixture(t);
  const row = await store.add({ name: ' Case Alpha ', buyPrice: 2, buyCurrency: ' eur ', where: ' shop ', qty: 3 });
  assert.match(row.id, /^[a-f0-9]{24}$/);
  assert.equal(row.icon, 'case-icon');
  assert.equal(row.buyCurrency, 'EUR');
  assert.equal(row.where, 'shop');
  assert.equal(row.qty, 3);
  assert.equal(row.priceUsd, 10);
  assert.equal(row.priceFrom, 'list');
  assert.equal(row.feePct, 0);
  assert.equal(row.buyDate, null);
  assert.deepEqual(queued(), ['case-icon']);
  const sold = await store.update(row.id, { sold: { price: 5, currency: 'usd', date: ' 2024-02-29 ' },
    feePct: 150, note: ' x '.repeat(200), id: 'override', createdAt: 0 });
  assert.equal(sold.id, row.id);
  assert.equal(sold.createdAt, row.createdAt);
  assert.deepEqual(sold.sold, { price: 5, currency: 'USD', date: '2024-02-29' });
  assert.equal(sold.feePct, 100);
  assert(sold.note.length <= 200);
  assert.equal(sold.note, sold.note.trim());
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'investments.json'), 'utf8'));
  assert.equal(disk.v, 1);
  assert.equal(disk.items[0].priceUsd, undefined);
  assert.equal(fs.existsSync(path.join(dir, 'investments.json.tmp')), false);
  const reopened = new InvestmentStore(dir, { inventory });
  assert.deepEqual((await reopened.get()).items[0], sold);
  assert.equal((await reopened.update(row.id, { sold: null })).sold, null);
  assert.equal(reopened.remove(row.id), true);
  assert.deepEqual((await new InvestmentStore(dir, { inventory }).get()).items, []);
  assert.throws(() => reopened.remove(row.id), /not found/);
  await assert.rejects(reopened.update('unknown', {}), /not found/);
});

test('input validation rejects invalid types, non-finite prices and dates without saving', async t => {
  const { store } = fixture(t);
  for (const entry of [null, [], {}, { name: ' ' }, { name: 4 },
    ...[NaN, Infinity, '5', null].map(buyPrice => ({ name: 'Case Alpha', buyPrice })),
    ...[{ qty: 1.5 }, { qty: Infinity }, { feePct: NaN }, { icon: {} }, { where: [] }, { note: null },
      { buyCurrency: 'US' }, { buyDate: '2025-02-29' }, { buyDate: '2024-13-01' },
      { sold: [] }, { sold: { price: Infinity } }, { sold: { price: 1, currency: 'USDD' } },
      { sold: { price: 1, date: 'yesterday' } }].map(patch => ({ name: 'Case Alpha', buyPrice: 1, ...patch })),
  ]) await assert.rejects(store.add(entry), Error);
  assert.equal(store.items.length, 0);
  const row = await store.add({ name: 'Unknown', buyPrice: -2, qty: 0, feePct: -3 });
  assert.equal(row.buyPrice, 0);
  assert.equal(row.qty, 1);
  assert.equal(row.feePct, 0);
  assert.equal(row.buyCurrency, 'USD');
  assert.equal(row.icon, null);
  await assert.rejects(store.update(row.id, { name: '' }), /required/);
  assert.equal((await store.get()).items[0].name, 'Unknown');
});

test('search matches every word, ranks prefixes before prices, caps results and queues icons', async t => {
  const { store, inventory, queued } = fixture(t);
  assert.deepEqual(await store.search('a'), []);
  const rows = await store.search(' CASE alpha ');
  assert.deepEqual(rows.map(r => r.name), ['Case Alpha Premium', 'Case Alpha', 'Other Case Alpha']);
  assert.deepEqual(rows[1], { name: 'Case Alpha', icon: 'case-icon', priceUsd: 10 });
  assert(queued().includes('case-icon'));
  assert.deepEqual((await store.search('alpha case')).map(r => r.name), ['Other Case Alpha', 'Case Alpha Premium', 'Case Alpha']);
  await assert.rejects(store.search({}), /string/);
  inventory.priceList = async () => ({ p: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Case ${i}`, [i]])) });
  assert.equal((await store.search('case')).length, 30);
  assert.equal((await store.search('case'))[0].priceUsd, 39);
});

test('prices follow Steam sales averaging, currency conversion, expiry and Skinport selection', async t => {
  const { store, inventory } = fixture(t);
  const now = Date.now();
  const row = await store.add({ name: 'Case Alpha', buyPrice: 1 });
  inventory.marketMem.set(row.name, { t: now, currency: 'EUR', prices: [[now - 2 * 864e5, 4, 4], [now, 8, 1]] });
  let result = await store.get();
  assert(Math.abs(result.items[0].priceUsd - 6) < 1e-10); // weighted week: 4.8 EUR
  assert.equal(result.items[0].priceFrom, 'sales');
  assert.equal(result.source, 'steam');
  assert.equal(result.sourceLabel, 'Steam Market');
  assert.equal(result.pricesAt, 123);
  assert.deepEqual(result.rates, { USD: 1, EUR: 0.8 });
  assert.deepEqual(result.images, { 'case-icon': '/cache/case-icon.png' });
  result = await store.get({ source: 'skinport' });
  assert.equal(result.sourceLabel, 'Skinport');
  assert.equal(result.items[0].priceUsd, 3);
  assert.equal(result.items[0].priceFrom, 'list');
  inventory.marketMem.get(row.name).t = now - 49 * 3600e3;
  assert.equal((await store.get()).items[0].priceUsd, 10);
  inventory.marketMem.get(row.name).t = now;
  inventory.marketMem.get(row.name).currency = 'ZZZ';
  assert.equal((await store.get()).items[0].priceFrom, 'list');
  assert.equal((await store.get({ source: 'invalid' })).source, 'steam');
  assert.equal((await store.add({ name: 'Missing', buyPrice: 0 })).priceUsd, null);
});

test('offline prices and rates produce notes while edits and cached USD sales still work', async t => {
  const { store, inventory } = fixture(t);
  inventory.priceList = async () => { throw new Error('prices offline'); };
  inventory.rates = async () => { throw new Error('rates offline'); };
  const row = await store.add({ name: 'Case Alpha', buyPrice: 1 });
  assert.equal(row.priceUsd, null);
  let result = await store.get();
  assert.equal(result.notes.length, 2);
  assert.equal(result.rates, null);
  assert.equal(result.pricesAt, null);
  inventory.marketMem.set(row.name, { t: Date.now(), currency: 'USD', prices: [[Date.now(), 7, 4]] });
  result = await store.get();
  assert.equal(result.items[0].priceUsd, 7);
  assert.equal((await store.update(row.id, { qty: 2 })).qty, 2);
  assert.deepEqual(await store.search('case'), []);
});

test('catalogue provides wear and quality variants and is indexed once', async t => {
  const { store, inventory } = fixture(t);
  const name = 'StatTrak™ AK-47 | Test (Minimal Wear)';
  assert.equal((await store.add({ name, buyPrice: 1 })).icon, 'skin-icon');
  inventory.once = () => { throw new Error('catalogue should already be indexed'); };
  assert.equal((await store.add({ name: 'AK-47 | Test (Factory New)', buyPrice: 2 })).icon, 'skin-icon');
});

function marketEntry(id, patch = {}) {
  return { id, kind: 'buy', name: 'Case Alpha', icon: 'market-icon', qty: 1, price: 1.15,
    fee: 0, received: null, currency: 'USD', date: '2026-01-01', time: 1767225600, assetId: null, ...patch };
}

test('market buys use stored row validation, prefer catalogue icons and save once without prices', async t => {
  const { store, inventory } = fixture(t);
  inventory.priceList = async () => { assert.fail('import must not fetch prices'); };
  inventory.rates = async () => { assert.fail('import must not fetch rates'); };
  inventory.queueImages = () => { assert.fail('import must not queue downloads'); };
  let saves = 0;
  const save = store.save.bind(store);
  store.save = (...args) => { saves++; save(...args); };
  const entries = [marketEntry('new', { name: 'Unknown', icon: 'steam_token-123', time: 1767312000,
    date: '2026-01-02', qty: 3, currency: 'EUR', price: 4 }), marketEntry('old')];
  assert.deepEqual(await store.importMarket(entries, { source: 'steam' }), { added: 2, sold: 0, unmatched: 0, skipped: 0 });
  assert.equal(saves, 1);
  const [old, newer] = store.items;
  assert.match(old.id, /^[a-f0-9]{24}$/);
  assert(Number.isFinite(old.createdAt));
  assert.equal(old.icon, 'case-icon');
  assert.equal(old.where, 'Steam Market');
  assert.equal(old.buyDate, '2026-01-01');
  assert.equal(old.note, '');
  assert.equal(old.feePct, 0);
  assert.equal(old.sold, null);
  assert.equal(newer.icon, 'steam_token-123');
  assert.equal(newer.qty, 3);
  assert.equal(newer.buyPrice, 4);
  assert.equal(newer.buyCurrency, 'EUR');
  assert.deepEqual(await store.importMarket(entries), { added: 0, sold: 0, unmatched: 0, skipped: 2 });
  await store.importMarket([marketEntry('bad-icon', { name: 'Other', icon: 'http://invalid/image' }),
    marketEntry('https-icon', { name: 'Other HTTPS', icon: 'https://example.com/image.png' })]);
  assert.equal(store.items.find(row => row.name === 'Other').icon, null);
  assert.equal(store.items.find(row => row.name === 'Other HTTPS').icon, 'https://example.com/image.png');
});

test('deleted market buys stay deleted and sync metadata survives saves and reopening', async t => {
  const { dir, store, inventory } = fixture(t);
  const entry = marketEntry('buy');
  await store.importMarket([entry]);
  assert.equal(store.marketSyncedAt, entry.time);
  store.remove(store.items[0].id);
  const reopened = new InvestmentStore(dir, { inventory });
  assert.equal(reopened.marketSyncedAt, entry.time);
  assert.deepEqual(await reopened.importMarket([entry]), { added: 0, sold: 0, unmatched: 0, skipped: 1 });
  assert.deepEqual(reopened.items, []);
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'investments.json'), 'utf8'));
  assert.equal(disk.v, 1);
  assert.deepEqual(disk.marketIds, ['buy']);
  assert.equal(disk.marketSyncedAt, entry.time);
});

test('market sales match the oldest eligible row and preserve Steam fees on reload', async t => {
  const { dir, store, inventory } = fixture(t);
  const newer = await store.add({ name: 'Case Alpha', buyPrice: 1, buyDate: '2026-01-02' });
  const older = await store.add({ name: 'Case Alpha', buyPrice: 1, buyDate: '2026-01-01' });
  const batch = await store.add({ name: 'Case Alpha', buyPrice: 2, qty: 2, buyDate: '2026-02-02' });
  const future = await store.add({ name: 'Case Alpha', buyPrice: 1, buyDate: '2026-02-01' });
  const entry = marketEntry('sale', { kind: 'sell', price: 1.15, fee: 0.15, date: '2026-01-03', time: 1767398400 });
  assert.deepEqual(await store.importMarket([entry]), { added: 0, sold: 1, unmatched: 0, skipped: 0 });
  assert.deepEqual(store.find(older.id).sold, { price: 1.15, currency: 'USD', date: '2026-01-03' });
  assert.equal(store.find(older.id).feePct, 13.04);
  for (const row of [newer, batch, future]) assert.equal(store.find(row.id).sold, null);
  assert.deepEqual(await store.importMarket([entry]), { added: 0, sold: 0, unmatched: 0, skipped: 1 });
  const reopened = new InvestmentStore(dir, { inventory });
  assert.deepEqual(reopened.find(older.id), store.find(older.id));
  assert.equal(reopened.marketSyncedAt, entry.time);
  await store.importMarket([marketEntry('sale2', { kind: 'sell', date: '2026-01-03' })]);
  assert(store.find(newer.id).sold);
  const undated = await store.add({ name: 'Case Alpha', buyPrice: 1 });
  await store.importMarket([marketEntry('sale3', { kind: 'sell' })]);
  assert(store.find(undated.id).sold);
});

test('market events run oldest first, and unmatched sales are retried', async t => {
  const { store } = fixture(t);
  const sale = marketEntry('sale', { kind: 'sell', time: 1767312000, date: '2026-01-02' });
  assert.deepEqual(await store.importMarket([sale, marketEntry('buy')]), { added: 1, sold: 1, unmatched: 0, skipped: 0 });
  const unmatched = marketEntry('unmatched', { kind: 'sell', time: 1767398400 });
  assert.deepEqual(await store.importMarket([unmatched, unmatched]), { added: 0, sold: 0, unmatched: 1, skipped: 1 });
  assert.equal(store.items.length, 1);
  assert.equal(store.marketSyncedAt, unmatched.time);
  await store.importMarket([marketEntry('earlier', { time: 1 })]);
  assert.equal(store.marketSyncedAt, unmatched.time);
  // The retried sale now pairs with the purchase imported just before.
  assert.deepEqual(await store.importMarket([unmatched]), { added: 0, sold: 1, unmatched: 0, skipped: 0 });
  // A partial run saw only the sale; a later run that reaches the older purchase still pairs them.
  const late = marketEntry('late-buy', { name: 'Case Beta', time: 1767225600, date: '2026-01-01' });
  const lateSale = marketEntry('late-sale', { kind: 'sell', name: 'Case Beta', time: 1767484800, date: '2026-01-04' });
  assert.deepEqual(await store.importMarket([lateSale], {}, { complete: false }), { added: 0, sold: 0, unmatched: 1, skipped: 0 });
  assert.deepEqual(await store.importMarket([lateSale, late]), { added: 1, sold: 1, unmatched: 0, skipped: 0 });
  assert(store.items.find(row => row.name === 'Case Beta').sold);
});

test('a fallback market sale without fees clears an earlier fee', async t => {
  const { store } = fixture(t);
  const row = await store.add({ name: 'Case Alpha', buyPrice: 1, buyDate: '2026-01-01', feePct: 15 });
  await store.importMarket([marketEntry('free', { kind: 'sell', price: 2, fee: 0, received: null, date: '2026-01-02' })]);
  assert.equal(store.find(row.id).feePct, 0);
});

test('market sales book seller currency and net proceeds without deducting fees twice', async t => {
  const { dir, store, inventory } = fixture(t);
  for (const received of [9.5, 0]) {
    const row = await store.add({ name: 'Case Alpha', buyPrice: 1, feePct: 15 });
    await store.importMarket([marketEntry(`net-${received}`, { kind: 'sell', price: 11.5, fee: 1.5,
      currency: 'EUR', received, receivedCurrency: 'USD' })]);
    const sold = store.find(row.id);
    assert.deepEqual(sold.sold, { price: received, currency: 'USD', date: '2026-01-01' });
    assert.equal(sold.feePct, 0);
    assert.equal(sold.sold.price * (1 - sold.feePct / 100), received);
    assert.deepEqual(new InvestmentStore(dir, { inventory }).find(row.id), sold);
  }
});

test('partial market imports persist ids without advancing the completed sync boundary', async t => {
  const { dir, store, inventory } = fixture(t);
  const old = marketEntry('old'), newer = marketEntry('new', { time: old.time + 100 });
  await store.importMarket([old], undefined, { complete: false });
  assert.equal(store.marketSyncedAt, 0);
  await store.importMarket([old]);
  assert.equal(store.marketSyncedAt, old.time);
  await store.importMarket([newer], undefined, { complete: false });
  assert.equal(store.marketSyncedAt, old.time);
  const reopened = new InvestmentStore(dir, { inventory });
  assert.equal(reopened.marketSyncedAt, old.time);
  assert(reopened.marketIds.has(newer.id));
  assert.deepEqual(await reopened.importMarket([newer, old]), { added: 0, sold: 0, unmatched: 0, skipped: 2 });
  assert.equal(reopened.marketSyncedAt, newer.time);
  assert.equal(reopened.items.length, 1);
  assert.equal(reopened.items[0].qty, 2);
});

test('old investments files without market metadata still load', async t => {
  const { dir, store, inventory } = fixture(t);
  const row = await store.add({ name: 'Case Alpha', buyPrice: 2 });
  fs.writeFileSync(path.join(dir, 'investments.json'), JSON.stringify({ v: 1, items: store.items }));
  const reopened = new InvestmentStore(dir, { inventory });
  assert.equal(reopened.marketSyncedAt, 0);
  assert.deepEqual((await reopened.get()).items, [row]);
  assert.deepEqual(await reopened.importMarket([marketEntry('first')]), { added: 1, sold: 0, unmatched: 0, skipped: 0 });
});

test('load keeps the unmerged file and a backup; without a backup it does not rewrite', async t => {
  const { dir, store, inventory } = fixture(t);
  await store.add({ name: 'Case Alpha', buyPrice: 0.3 });
  const base = store.items[0];
  const file = path.join(dir, 'investments.json');
  const raw = JSON.stringify({ v: 1, items: [base, { ...base, id: 'bb', buyPrice: 0.1 + 0.2 }] });
  fs.writeFileSync(file, raw);
  t.mock.method(fs, 'copyFileSync', () => { throw new Error('disk full'); });
  const failed = new InvestmentStore(dir, { inventory });
  assert.equal(failed.items.length, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
  t.mock.restoreAll();
  const merged = new InvestmentStore(dir, { inventory });
  assert.equal(merged.items.length, 1);
  assert.equal(merged.items[0].qty, 2);
  assert.equal(fs.readFileSync(path.join(dir, 'investments.before-merge.json'), 'utf8'), raw);
});

test('load merges identical lines once, preserving oldest identity, order, icons and sync metadata', async t => {
  const { dir, store, inventory } = fixture(t);
  await store.add({ name: 'Case Alpha', buyPrice: 2 });
  const base = store.items[0];
  const items = [{ ...base, id: 'aa', createdAt: 30, icon: null },
    { ...base, id: 'bb', name: 'Case Beta', createdAt: 5 },
    { ...base, id: 'cc', createdAt: 10, icon: 'first-icon' },
    { ...base, id: 'dd', createdAt: 20, icon: 'later-icon' }];
  const file = path.join(dir, 'investments.json');
  fs.writeFileSync(file, JSON.stringify({ v: 1, items, marketIds: ['buy1', 'buy2'], marketSyncedAt: 123 }));
  const save = InvestmentStore.prototype.save;
  const saves = t.mock.method(InvestmentStore.prototype, 'save', function (...args) { return save.apply(this, args); });
  const logs = [];
  const reopened = new InvestmentStore(dir, { inventory, log: message => logs.push(message) });
  assert.equal(saves.mock.callCount(), 1);
  assert.deepEqual(logs, ['Investments: merged 2 identical lines.']);
  assert.deepEqual(reopened.items.map(row => row.id), ['cc', 'bb']);
  assert.equal(reopened.items[0].createdAt, 10);
  assert.equal(reopened.items[0].qty, 3);
  assert.equal(reopened.items[0].icon, 'first-icon');
  assert.deepEqual([...reopened.marketIds], ['buy1', 'buy2']);
  assert.equal(reopened.marketSyncedAt, 123);
  const cost = rows => rows.reduce((sum, row) => sum + row.buyPrice * row.qty, 0);
  assert.equal(cost(reopened.items), cost(items));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
    v: 1, items: reopened.items, marketIds: ['buy1', 'buy2'], marketSyncedAt: 123,
  });
  new InvestmentStore(dir, { inventory, log: message => logs.push(message) });
  assert.equal(saves.mock.callCount(), 1);
  assert.equal(logs.length, 1);
});

test('adding an identical line sums quantities and returns the persisted merged row', async t => {
  const { dir, store, inventory } = fixture(t);
  const entry = { name: 'Case Alpha', buyPrice: 2, buyDate: '2026-01-01', qty: 2 };
  const first = await store.add(entry);
  const merged = await store.add({ ...entry, qty: 3, icon: 'different-icon' });
  assert.equal(store.items.length, 1);
  assert.equal(merged.qty, 5);
  assert.equal(merged.id, first.id);
  assert.equal(merged.createdAt, first.createdAt);
  assert.equal(merged.icon, first.icon);
  assert.equal(merged.priceUsd, 10);
  assert.deepEqual(new InvestmentStore(dir, { inventory }).items, store.items);
});

test('market imports fold five identical buys together and into an existing line', async t => {
  const { store } = fixture(t);
  const entries = Array.from({ length: 5 }, (_, i) => marketEntry(`buy-${i}`, { price: 2 }));
  assert.deepEqual(await store.importMarket(entries), { added: 5, sold: 0, unmatched: 0, skipped: 0 });
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].qty, 5);
  const { id, createdAt } = store.items[0];
  await store.importMarket([marketEntry('buy-more', { price: 2, qty: 3 })]);
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].qty, 8);
  assert.equal(store.items[0].id, id);
  assert.equal(store.items[0].createdAt, createdAt);
  assert.equal(store.items.reduce((sum, row) => sum + row.buyPrice * row.qty, 0), 16);
});

test('sales split the oldest quantity line and identical sales merge without changing totals', async t => {
  const { store, dir, inventory } = fixture(t);
  const newer = await store.add({ name: 'Case Alpha', buyPrice: 3, buyDate: '2026-01-02' });
  const batch = await store.add({ name: 'Case Alpha', buyPrice: 2, qty: 5, buyDate: '2026-01-01', feePct: 15 });
  const total = () => store.items.reduce((sum, row) => sum + row.buyPrice * row.qty, 0);
  const cost = total();
  const sale = marketEntry('sale-one', { kind: 'sell', price: 4, fee: 0.5, date: '2026-01-03' });
  const before = Date.now();
  let now = before;
  t.mock.method(Date, 'now', () => now);
  await store.importMarket([sale]);
  assert.equal(store.find(newer.id).sold, null);
  assert.equal(store.find(batch.id).qty, 4);
  assert.equal(store.find(batch.id).sold, null);
  assert.equal(store.find(batch.id).feePct, 15);
  const sold = store.items[store.items.indexOf(store.find(batch.id)) + 1];
  assert.match(sold.id, /^[a-f0-9]{24}$/);
  assert.notEqual(sold.id, batch.id);
  assert(sold.createdAt >= before && sold.createdAt <= Date.now());
  assert.deepEqual(sold, { ...store.find(batch.id), id: sold.id, createdAt: sold.createdAt,
    qty: 1, sold: { price: 4, currency: 'USD', date: '2026-01-03' }, feePct: 12.5 });
  assert.equal(total(), cost);
  now++;
  await store.importMarket([{ ...sale, id: 'sale-two' }]);
  assert.equal(store.items.length, 3);
  assert.equal(store.find(batch.id).qty, 3);
  assert.equal(store.find(sold.id).qty, 2);
  assert.equal(total(), cost);
  assert.equal(store.find(sold.id).sold.price * store.find(sold.id).qty * (1 - sold.feePct / 100), 7);
  assert.deepEqual(new InvestmentStore(dir, { inventory }).items, store.items);
});

test('every purchase and sale field in the merge key keeps differing lines separate', async t => {
  const { store } = fixture(t);
  const base = { name: 'Case Alpha', buyPrice: 2, buyCurrency: 'USD', buyDate: '2026-01-01',
    where: 'shop', note: 'note', feePct: 15, sold: null };
  const patches = [{ name: 'Case Beta' }, { buyPrice: 3 }, { buyDate: '2026-01-02' },
    { buyCurrency: 'EUR' }, { where: 'other shop' }, { note: 'other note' }, { feePct: 0 },
    ...[{ price: 4, currency: 'USD', date: '2026-01-03' },
      { price: 5, currency: 'USD', date: '2026-01-03' },
      { price: 4, currency: 'EUR', date: '2026-01-03' },
      { price: 4, currency: 'USD', date: '2026-01-04' }].map(sold => ({ sold }))];
  await store.add(base);
  for (const patch of patches) await store.add({ ...base, ...patch });
  assert.equal(store.items.length, patches.length + 1);
  assert(store.items.every(row => row.qty === 1));
  const sold = await store.add({ ...base, ...patches[7] });
  assert.equal(sold.qty, 2);
  assert.equal(store.items.length, patches.length + 1);
});

test('CS.Money preview skips imported receipts and flags protected, tracked, typed and unknown items', async t => {
  const { store, queued } = fixture(t);
  const date = '2026-01-03', dateText = 'Jan 3, 2026';
  const importedId = 'csmoney:123:456';
  await store.importStore([{ id: importedId, date, lines: [{ name: 'Case Alpha', qty: 1, buyPrice: 2, buyCurrency: 'USD' }] }],
    { where: 'CS.Money' });
  const unknown = '10 Unknown Item';
  await store.add({ name: unknown, buyPrice: 4, buyDate: date, where: 'CS2 Store' });
  await store.add({ name: unknown, buyPrice: 4, buyDate: '2026-01-02', where: 'CS.Money' });
  await store.add({ name: 'Case Beta', buyPrice: 1, buyDate: '2025-12-30', where: 'cs money' });
  const knownReceipt = { id: 'csmoney:123:457', date, dateText, total: 2, currency: 'USD', protected: true,
    lines: [{ name: 'Case Alpha', qty: 1, unit: 2 }] };
  const unknownReceipt = { ...knownReceipt, id: 'csmoney:123:458', protected: false, total: 4,
    lines: [{ name: unknown, qty: 1, unit: 4 }] };
  const typedReceipt = { ...knownReceipt, id: 'csmoney:123:459', protected: false, total: 1, lines: [{ name: 'Case Beta', qty: 1, unit: 1 }] };
  const preview = await store.previewSite([{ ...knownReceipt, id: importedId }, knownReceipt, unknownReceipt, typedReceipt], { source: 'skinport' });
  assert.deepEqual(preview, {
    receipts: [
      { id: knownReceipt.id, date, dateText, total: 2, totalText: null, currency: 'USD', currencies: ['USD'], link: null,
        lines: [{ name: 'Case Alpha', qty: 1, unit: 2, known: true, icon: 'case-icon', priceUsd: 3 }],
        needs: [], notes: ['tracked', 'protected'], shop: true },
      { id: unknownReceipt.id, date, dateText, total: 4, totalText: null, currency: 'USD', currencies: ['USD'], link: null,
        lines: [{ name: unknown, qty: 1, unit: 4, known: false, icon: null, priceUsd: null }],
        needs: [], notes: ['name', 'tracked'], shop: true },
      { id: typedReceipt.id, date, dateText, total: 1, totalText: null, currency: 'USD', currencies: ['USD'], link: null,
        lines: [{ name: 'Case Beta', qty: 1, unit: 1, known: false, icon: null, priceUsd: null }],
        needs: [], notes: ['name', 'typed'], shop: true },
    ],
    already: 1, where: 'CS.Money', images: { 'case-icon': '/cache/case-icon.png' },
  });
  assert.deepEqual(queued(), ['case-icon', null, null]);
});

test('receipt import validates IDs by source and persists CS.Money deduplication', async t => {
  const { store, dir, inventory } = fixture(t);
  const receipt = { id: 'csmoney:123:456', date: '2026-01-03',
    lines: [{ name: 'Case Alpha', qty: 1, buyPrice: 2, buyCurrency: 'USD' }] };
  const steamReceipt = { ...receipt, id: '123' };
  const options = { where: 'CS.Money' };
  await assert.rejects(store.importStore([receipt, steamReceipt], options), /receipt id/i);
  await assert.rejects(store.importStore([receipt]), /receipt id/i);
  await assert.rejects(store.importStore([receipt], { where: 'Other' }), /receipt source/i);
  assert.equal(store.items.length, 0);
  assert.equal(store.storeIds.size, 0);

  assert.deepEqual(await store.importStore([receipt], options), { added: 1, receipts: 1, skipped: 0 });
  assert.equal(store.items[0].where, 'CS.Money');
  assert.equal(store.items[0].icon, 'case-icon');
  assert.deepEqual(await store.importStore([steamReceipt]), { added: 1, receipts: 1, skipped: 0 });
  const reopened = new InvestmentStore(dir, { inventory });
  assert.deepEqual(await reopened.importStore([receipt], options), { added: 0, receipts: 0, skipped: 1 });
  assert.deepEqual(reopened.items.map(row => row.where), ['CS.Money', 'CS2 Store']);
});
