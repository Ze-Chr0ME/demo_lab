const fs = require('fs/promises');
const path = require('path');

function historyUrl(entry) {
  if (entry?.status !== 200 || !Array.isArray(entry.body) || typeof entry.url !== 'string') return null;
  try {
    const url = new URL(entry.url);
    if (url.pathname === '/2.0/market/history' && (url.hostname === 'cs.money' || url.hostname.endsWith('.cs.money'))) {
      return url;
    }
  } catch {}
  return null;
}

function groupSkins(skins) {
  const groups = new Map();
  for (const skin of Array.isArray(skins) ? skins : []) {
    const fullName = skin?.asset?.names?.full;
    const name = typeof fullName === 'string' ? fullName.trim() : '';
    const unit = skin?.pricing?.computed;
    const assetId = skin?.asset?.id;
    if (skin?.appId !== 730 || !name || !Number.isFinite(unit) || unit < 0) continue;
    // Same id rules as InvestmentStore.importStore, so one odd row cannot fail a whole import.
    if (!(Number.isSafeInteger(assetId) && assetId >= 0) && !(typeof assetId === 'string' && /^\d{1,30}$/.test(assetId))) continue;

    const key = JSON.stringify([name, unit]);
    const group = groups.get(key);
    if (group) {
      group.qty++;
      if (BigInt(assetId) < BigInt(group.assetId)) group.assetId = assetId;
    } else {
      groups.set(key, { name, qty: 1, unit, assetId });
    }
  }
  return groups.values();
}

function parseCsmoneyCaptures(captures) {
  const rows = new Map();
  let complete = false;
  for (const capture of Array.isArray(captures) ? captures : []) {
    if (!Array.isArray(capture?.entries)) continue;
    for (const entry of capture.entries) {
      const url = historyUrl(entry);
      if (!url) continue;
      const limit = Number(url.searchParams.get('limit'));
      if (Number.isSafeInteger(limit) && entry.body.length < limit) complete = true;
      for (const row of entry.body) {
        const sourceId = row?.sourceId;
        if (!/^\d{1,30}$/.test(String(sourceId ?? ''))) continue;
        if (typeof row.type !== 'string' || typeof row.status !== 'string') continue;
        rows.set(String(sourceId), row);
      }
    }
  }

  const skipped = { declined: 0, other: 0 };
  const receipts = [];
  let offers = 0;
  for (const [sourceId, row] of rows) {
    if (row.type === 'deposit') continue;
    if (row.type === 'buy' && row.status === 'declined') {
      skipped.declined++;
      continue;
    }
    if (row.type !== 'buy' || (row.status !== 'accepted' && row.status !== 'trade_protected')) {
      skipped.other++;
      continue;
    }
    const { createTime } = row;
    if (!Number.isFinite(createTime)) continue;
    const time = new Date(createTime);
    if (Number.isNaN(time.getTime())) continue;
    const date = [String(time.getFullYear()).padStart(4, '0'), String(time.getMonth() + 1).padStart(2, '0'), String(time.getDate()).padStart(2, '0')].join('-');
    offers++;
    for (const { name, qty, unit, assetId } of groupSkins(row.details?.offer?.skins)) {
      // Multiply cent-denominated prices as integers to avoid floating-point drift.
      const cents = Math.round(unit * 100);
      const total = cents / 100 === unit && Number.isSafeInteger(cents * qty)
        ? (cents * qty) / 100
        : Number((qty * unit).toFixed(2));
      receipts.push({
        createTime,
        id: `csmoney:${sourceId}:${assetId}`,
        date,
        dateText: date,
        total,
        currency: 'USD',
        protected: row.status === 'trade_protected',
        lines: [{ name, qty, unit }],
      });
    }
  }
  receipts.sort((a, b) => b.createTime - a.createTime || a.id.localeCompare(b.id));
  return { receipts: receipts.map(({ createTime, ...receipt }) => receipt), offers, skipped, complete };
}

async function readCsmoneyCaptures(dir) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const captures = [];
  for (const name of names.filter(name => /^csmoney-.*\.json$/.test(name)).sort()) {
    try {
      const capture = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
      if (capture && typeof capture === 'object' && !Array.isArray(capture)) captures.push(capture);
    } catch {}
  }
  return captures;
}

module.exports = { parseCsmoneyCaptures, readCsmoneyCaptures };
