const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parsePage, CURRENCIES } = require('../src/lib/marketHistory');

function fixture(type = 4) {
  return {
    success: true, total_count: 1, pagesize: 100, start: 0,
    events: [{ listingid: '100', purchaseid: '200', event_type: type, time_event: 1735776000 }],
    purchases: {
      '100_200': {
        asset: { appid: 730, contextid: '2', id: '300', new_id: '301', amount: '2' },
        paid_amount: 1000, paid_fee: 150, currencyid: 2001,
      },
    },
    assets: { '730': { '2': { '300': { market_hash_name: 'AK-47 | Test (Factory New)', name: 'Test', icon_url: 'test-icon' } } } },
  };
}

test('buy includes fees, quantity, UTC date and new asset id', () => {
  const parsed = parsePage(fixture());
  assert.equal(parsed.success, true);
  assert.equal(parsed.total, 1);
  assert.deepEqual(parsed.entries, [{
    id: '100_200', kind: 'buy', name: 'AK-47 | Test (Factory New)', icon: 'test-icon',
    qty: 2, price: 11.5, fee: 1.5, received: null, receivedCurrency: null, currency: 'USD',
    date: '2025-01-02', time: 1735776000, assetId: '301',
  }]);
});

test('sale keeps buyer total, seller fee, received amount and original asset id', () => {
  const json = fixture(3);
  Object.assign(json.purchases['100_200'], { currencyid: 2003, received_amount: 950, received_currencyid: 2001 });
  const [entry] = parsePage(json).entries;
  assert.equal(entry.kind, 'sell');
  assert.equal(entry.price, 11.5);
  assert.equal(entry.fee, 1.5);
  assert.equal(entry.received, 9.5);
  assert.equal(entry.currency, 'EUR');
  assert.equal(entry.receivedCurrency, 'USD');
  assert.equal(entry.assetId, '300');
});

test('sale falls back to the sum of Steam and publisher fees', () => {
  const json = fixture(3), purchase = json.purchases['100_200'];
  delete purchase.paid_fee;
  Object.assign(purchase, { steam_fee: 50, publisher_fee: 100 });
  assert.equal(parsePage(json).entries[0].fee, 1.5);
  assert.equal(parsePage(json).entries[0].price, 11.5);
});

test('listing creation and cancellation are skipped', () => {
  for (const type of [1, 2]) assert.deepEqual(parsePage(fixture(type)).entries, []);
});

test('unknown currency, other games and missing prices are skipped', () => {
  const json = fixture();
  json.purchases['100_200'].currencyid = 9999;
  assert.deepEqual(parsePage(json).entries, []);
  json.purchases['100_200'].currencyid = 2001;
  json.purchases['100_200'].asset.appid = 440;
  assert.deepEqual(parsePage(json).entries, []);
  json.purchases['100_200'].asset.appid = 730;
  delete json.purchases['100_200'].paid_amount;
  assert.deepEqual(parsePage(json).entries, []);
});

test('duplicate events produce one entry', () => {
  const json = fixture();
  json.events.push({ ...json.events[0] });
  assert.equal(parsePage(json).entries.length, 1);
});

test('false success signals signed out without Electron; a missing one is a format error', () => {
  assert.throws(() => parsePage({}), e => e.message === 'Steam returned market history in an unexpected format.' && !e.signedOut);
  for (const json of [{ success: false }, null, false]) {
    assert.throws(() => parsePage(json), e => e instanceof Error && e.signedOut === true);
  }
});

test('successful responses require an events array without signalling signed out', () => {
  for (const events of [undefined, null, {}, 'html']) {
    assert.throws(() => parsePage({ success: true, events }), e =>
      e.message === 'Steam returned market history in an unexpected format.' && !e.signedOut);
  }
  assert.deepEqual(parsePage({ success: true, events: [] }).entries, []);
});

test('asset metadata resolves purchase id, new id, listing id and unowned ids in order', () => {
  const json = fixture(), asset = json.purchases['100_200'].asset;
  asset.unowned_id = '302';
  json.listings = { '100': { asset: { appid: 730, contextid: '3', id: '400', unowned_id: '401' } } };
  json.assets['730']['2']['301'] = { name: 'Purchase new', icon_url: 'new-icon' };
  json.assets['730']['2']['302'] = { name: 'Purchase unowned', icon_url: 'purchase-unowned-icon' };
  json.assets['730']['3'] = {
    '400': { name: 'Listing', icon_url: 'listing-icon' },
    '401': { name: 'Listing unowned', icon_url: 'listing-unowned-icon' },
  };
  // Identical ids in another context must not supply the metadata.
  json.assets['730']['2']['400'] = { name: 'Wrong context' };
  for (const [context, id, name, icon] of [
    ['2', '300', 'AK-47 | Test (Factory New)', 'test-icon'],
    ['2', '301', 'Purchase new', 'new-icon'],
    ['3', '400', 'Listing', 'listing-icon'],
    ['2', '302', 'Purchase unowned', 'purchase-unowned-icon'],
    ['3', '401', 'Listing unowned', 'listing-unowned-icon'],
  ]) {
    const [entry] = parsePage(json).entries;
    assert.equal(entry.name, name);
    assert.equal(entry.icon, icon);
    delete json.assets['730'][context][id];
  }
  assert.deepEqual(parsePage(json).entries, []);
});

test('seller proceeds accept zero and require a known received currency', () => {
  const json = fixture(3), purchase = json.purchases['100_200'];
  Object.assign(purchase, { received_amount: 0, received_currencyid: 2001 });
  assert.equal(parsePage(json).entries[0].received, 0);
  delete purchase.received_currencyid;
  assert.equal(parsePage(json).entries[0].received, null);
});

function communityFixture(fetch) {
  const fs = require('node:fs'), vm = require('node:vm');
  const file = require.resolve('../src/lib/community');
  const module = { exports: {} };
  const session = { fetch, cookies: { get: async () => [], flushStore: async () => {} } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module, setTimeout, URL,
    require: name => name === 'electron' ? { session: { fromPartition: () => session } }
      : require(name.startsWith('./') ? `../src/lib/${name.slice(2)}` : name),
  }, { filename: file });
  return new module.exports.Community();
}

test('market requests raw events and re-reads every page sharing the boundary second', async () => {
  const boundary = 1735776000, urls = [];
  const community = communityFixture(async (url, options) => {
    urls.push(new URL(url));
    assert.equal(options.credentials, 'include');
    const json = fixture();
    json.total_count = 1000;
    json.pagesize = 1;
    json.events[0].time_event = urls.length < 3 ? boundary : boundary - 1;
    json.events[0].purchaseid = String(199 + urls.length);
    json.purchases[`100_${json.events[0].purchaseid}`] = json.purchases['100_200'];
    return { ok: true, json: async () => json };
  });
  const result = await community.marketHistory({ stopBefore: boundary, delayMs: 0 });
  assert.equal(result.complete, true);
  assert.equal(result.entries.length, 3);
  assert.deepEqual(urls.map(u => u.searchParams.get('start')), ['0', '1', '2']);
  assert(urls.every(u => u.searchParams.get('norender') === '1'));
});

test('unexpected successful market response throws without attempting login refresh', async () => {
  let calls = 0;
  const community = communityFixture(async () => {
    calls++;
    return { ok: true, json: async () => ({ success: true, results_html: '<div></div>' }) };
  });
  await assert.rejects(community.marketHistory(), e =>
    e.message === 'Steam returned market history in an unexpected format.' && !e.signedOut);
  assert.equal(calls, 1);
});

test('USD hundredths produce 12.34 without arithmetic residue', () => {
  const json = fixture();
  Object.assign(json.purchases['100_200'], { paid_amount: '1100', paid_fee: '134' });
  assert.equal(parsePage(json).entries[0].price, 12.34);
  assert.equal(JSON.stringify(parsePage(json).entries[0].price), '12.34');
});

test('optional metadata and fees have clean defaults', () => {
  const json = fixture(), purchase = json.purchases['100_200'];
  delete purchase.paid_fee;
  delete purchase.asset.new_id;
  purchase.asset.amount = 0;
  delete json.assets['730']['2']['300'].market_hash_name;
  delete json.assets['730']['2']['300'].icon_url;
  const [entry] = parsePage(json).entries;
  assert.equal(entry.name, 'Test');
  assert.equal(entry.icon, null);
  assert.equal(entry.fee, 0);
  assert.equal(entry.assetId, null);
  assert.equal(entry.qty, 1);
  assert.equal(CURRENCIES[2003], 'EUR');
});
