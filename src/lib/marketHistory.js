const CURRENCIES = Object.freeze({
  2001: 'USD', 2002: 'GBP', 2003: 'EUR', 2004: 'CHF', 2005: 'RUB',
  2006: 'PLN', 2007: 'BRL', 2008: 'JPY', 2009: 'NOK', 2010: 'IDR',
  2011: 'MYR', 2012: 'PHP', 2013: 'SGD', 2014: 'THB', 2015: 'VND',
  2016: 'KRW', 2017: 'TRY', 2018: 'UAH', 2019: 'MXN', 2020: 'CAD',
  2021: 'AUD', 2022: 'NZD', 2023: 'CNY', 2024: 'INR', 2025: 'CLP',
  2026: 'PEN', 2027: 'COP', 2028: 'ZAR', 2029: 'HKD', 2030: 'TWD',
  2031: 'SAR', 2032: 'AED', 2034: 'ARS', 2035: 'ILS', 2037: 'KZT',
  2038: 'KWD', 2039: 'QAR', 2040: 'CRC', 2041: 'UYU',
});

const amount = n => n !== null && n !== undefined && n !== '' && Number.isSafeInteger(Number(n)) && Number(n) >= 0 ? Number(n) : null;
const major = n => Number((n / 100).toFixed(2));

function parsePage(json) {
  // Signed out, Steam answers null/false or { success: false }; any other shape is a format change.
  if (json && typeof json === 'object' && json.success !== true && json.success !== false) {
    throw new Error('Steam returned market history in an unexpected format.');
  }
  if (json?.success !== true) {
    const e = new Error('Steam Community market history requires a signed-in session.');
    e.signedOut = true; // Keep this parser independent of Electron.
    throw e;
  }
  if (!Array.isArray(json.events)) throw new Error('Steam returned market history in an unexpected format.');
  const entries = [], seen = new Set();
  for (const event of json.events) {
    const type = Number(event.event_type);
    if (type !== 3 && type !== 4) continue;
    if (event.listingid == null || event.purchaseid == null) continue;
    const id = `${event.listingid}_${event.purchaseid}`;
    if (seen.has(id)) continue;
    const purchase = json.purchases?.[id];
    const purchaseAsset = purchase?.asset, listingAsset = json.listings?.[event.listingid]?.asset;
    const asset = purchaseAsset || listingAsset;
    if (!asset || Number(asset.appid) !== 730) continue;
    const candidates = [[purchaseAsset, purchaseAsset?.id], [purchaseAsset, purchaseAsset?.new_id],
      [listingAsset, listingAsset?.id], [purchaseAsset, purchaseAsset?.unowned_id], [listingAsset, listingAsset?.unowned_id]];
    const details = candidates.map(([a, id]) => a && Number(a.appid) === 730 && id != null
      ? json.assets?.[a.appid]?.[a.contextid]?.[id] : null).find(Boolean);
    const name = details?.market_hash_name || details?.name;
    const currency = Object.hasOwn(CURRENCIES, purchase?.currencyid) ? CURRENCIES[purchase.currencyid] : null;
    const paid = amount(purchase?.paid_amount);
    if (!name || !currency || paid === null) continue;
    // Assume paid_amount + paid_fee is buyer total for both sides; received is seller net.
    const fee = amount(purchase.paid_fee) ?? ((amount(purchase.steam_fee) || 0) + (amount(purchase.publisher_fee) || 0));
    const time = Number(event.time_event), date = new Date(time * 1000);
    if (!Number.isFinite(time) || !Number.isFinite(date.getTime())) continue;
    const receivedCurrency = type === 3 && Object.hasOwn(CURRENCIES, purchase.received_currencyid)
      ? CURRENCIES[purchase.received_currencyid] : null;
    const received = receivedCurrency ? amount(purchase.received_amount) : null;
    const assetId = type === 4 ? asset.new_id : asset.id;
    const qty = Number(asset.amount);
    entries.push({
      id, kind: type === 4 ? 'buy' : 'sell', name,
      icon: typeof details.icon_url === 'string' ? details.icon_url : null,
      qty: Number.isFinite(qty) ? Math.max(1, Math.floor(qty)) : 1,
      price: major(paid + fee), fee: major(fee),
      received: received === null ? null : major(received), receivedCurrency, currency,
      date: date.toISOString().slice(0, 10), time,
      assetId: assetId == null ? null : String(assetId),
    });
    seen.add(id);
  }
  const total = Number(json.total_count);
  return { entries, total: Number.isFinite(total) && total >= 0 ? total : 0, success: true };
}

module.exports = { parsePage, CURRENCIES };
