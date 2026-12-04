const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { parseCsmoneyCaptures, readCsmoneyCaptures } = require('../src/lib/csmoneyHistory');

const createTime = new Date(2026, 10, 17, 0, 30).getTime();

function skin(id, name = 'Test Case', computed = 0.1) {
  return { appId: 730, asset: { id, names: { full: name } }, pricing: { computed } };
}

function buy(sourceId, skins = [], overrides = {}) {
  return { sourceId, type: 'buy', status: 'accepted', createTime, details: { offer: { skins } }, ...overrides };
}

function history(body, limit = 30) {
  return { url: `https://cs.money/2.0/market/history?limit=${limit}`, status: 200, method: 'GET', body };
}

test('groups each offer by trimmed name and price, with the smallest asset ID and exact USD totals', () => {
  const result = parseCsmoneyCaptures([{ entries: [history([
    buy('42', [skin(20), skin(9, ' Test Case '), skin(11), skin(7, 'Test Case', 0.2), skin(8, 'Other Case')]),
  ])] }]);
  assert.deepEqual(result, {
    receipts: [
      { id: 'csmoney:42:7', date: '2026-11-17', dateText: '2026-11-17', total: 0.2, currency: 'USD', protected: false, lines: [{ name: 'Test Case', qty: 1, unit: 0.2 }] },
      { id: 'csmoney:42:8', date: '2026-11-17', dateText: '2026-11-17', total: 0.1, currency: 'USD', protected: false, lines: [{ name: 'Other Case', qty: 1, unit: 0.1 }] },
      { id: 'csmoney:42:9', date: '2026-11-17', dateText: '2026-11-17', total: 0.3, currency: 'USD', protected: false, lines: [{ name: 'Test Case', qty: 3, unit: 0.1 }] },
    ],
    offers: 1,
    skipped: { declined: 0, other: 0 },
    complete: true,
  });
});

test('uses the later copy of a row and sorts receipts by descending purchase time', () => {
  const rows = [
    buy('1', [skin(1)], { status: 'trade_protected' }),
    buy('2', [skin(2)], { createTime: createTime + 1 }),
    buy('3', [], { status: 'declined' }),
    buy('4', [], { type: 'deposit', status: 'declined' }),
    buy('5', [], { type: 'sell' }),
    buy('6', [], { status: 'pending' }),
  ];
  const result = parseCsmoneyCaptures([
    { entries: [history([buy('1', [skin(3)])], 1)] },
    { entries: [history(rows, rows.length)] },
  ]);
  assert.deepEqual(result.receipts.map(({ id, protected: protectedTrade }) => [id, protectedTrade]), [
    ['csmoney:2:2', false],
    ['csmoney:1:1', true],
  ]);
  assert.equal(result.offers, 2);
  assert.deepEqual(result.skipped, { declined: 1, other: 2 });
  assert.equal(result.complete, false);
});

test('ignores malformed data and uses only valid CS.Money history responses', () => {
  const invalidEntries = [
    null,
    { ...history([]), url: 'bad URL' },
    { ...history([]), url: 'https://cs.money.other.test/2.0/market/history?limit=30' },
    { ...history([]), url: 'https://cs.money/2.0/market/history/extra?limit=30' },
    { ...history([]), status: 500 },
    history({ rows: [] }),
  ];
  assert.deepEqual(parseCsmoneyCaptures([null, {}, { entries: invalidEntries }]), {
    receipts: [], offers: 0, skipped: { declined: 0, other: 0 }, complete: false,
  });
  const response = history([
    null,
    {},
    buy('1', [skin(5)], { createTime: {} }),
    buy('2', [
      null, skin(1, {}), skin(2, ' '), skin(3, 'Test Case', Infinity), skin(4, 'Test Case', -1),
      { ...skin(5), appId: 440 }, { ...skin(6), asset: {} }, skin(7),
    ]),
  ]);
  response.url = 'https://market.cs.money/2.0/market/history?limit=30';
  const result = parseCsmoneyCaptures([{ entries: [...invalidEntries, response, history([], 0)] }]);
  assert.deepEqual(result.receipts.map(receipt => receipt.id), ['csmoney:2:7']);
  assert.equal(result.offers, 1);
  assert.equal(result.complete, true);
});

test('reads only valid matching capture objects in filename order', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'csmoney-history-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const older = { site: 'csmoney', entries: [] };
  const newer = { site: 'csmoney', entries: [history([])] };
  await Promise.all([
    fs.writeFile(path.join(dir, 'csmoney-20261204-030000-b.json'), JSON.stringify(newer)),
    fs.writeFile(path.join(dir, 'csmoney-20261203-030000-a.json'), JSON.stringify(older)),
    fs.writeFile(path.join(dir, 'csmoney-invalid.json'), '{'),
    fs.writeFile(path.join(dir, 'other.json'), JSON.stringify({ site: 'other' })),
  ]);
  assert.deepEqual(await readCsmoneyCaptures(dir), [older, newer]);
  assert.deepEqual(await readCsmoneyCaptures(path.join(dir, 'missing')), []);
});
