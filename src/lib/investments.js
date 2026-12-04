// Investment purchases, with the inventory's cached prices and pictures.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadCatalogue } = require('./itemNames');
const { SOURCES } = require('./inventory');

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function writeJson(file, v) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(v));
  fs.renameSync(`${file}.tmp`, file);
}
function text(v, field, fallback = '', max = 200) {
  if (v === undefined) return fallback;
  if (typeof v !== 'string') throw new Error(`${field} must be a string.`);
  return v.trim().slice(0, max).trim();
}
function number(v, field, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${field} must be a finite number.`);
  return Math.max(min, Math.min(max, v));
}
function currency(v = 'USD') {
  if (typeof v !== 'string' || !/^[a-z]{3}$/i.test(v.trim())) throw new Error('Currency must be a three-letter code.');
  return v.trim().toUpperCase();
}
function date(v) {
  if (v == null) return null;
  if (typeof v !== 'string') throw new Error('Date must be YYYY-MM-DD.');
  v = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) throw new Error('Date must be a valid YYYY-MM-DD.');
  return v;
}
function object(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Investment must be an object.');
}
function clean(v) {
  object(v);
  const name = text(v.name, 'Name');
  if (!name) throw new Error('Item name is required.');
  const qty = number(v.qty, 'Quantity', 1, 1);
  if (!Number.isInteger(qty)) throw new Error('Quantity must be an integer.');
  let sold = null;
  if (v.sold != null) {
    object(v.sold);
    sold = { price: number(v.sold.price, 'Sold price'), currency: currency(v.sold.currency), date: date(v.sold.date) };
  }
  return {
    name, icon: v.icon == null ? null : text(v.icon, 'Icon', '', 2048) || null,
    qty, buyPrice: number(v.buyPrice, 'Buy price'), buyCurrency: currency(v.buyCurrency),
    buyDate: date(v.buyDate), where: text(v.where, 'Where'), note: text(v.note, 'Note'),
    feePct: number(v.feePct, 'Fee', 0, 0, 100), sold,
  };
}

// Amounts compare to a millionth, so the same price reached by different arithmetic (0.1 + 0.2 vs 0.3) still merges.
const amountKey = v => Math.round(v * 1e6);

// Lines made from the game's own store. Capsules and passes are what a Major shop sells.
const STORE_WHERE = 'CS2 Store';
const CSMONEY_WHERE = 'CS.Money';
const SHOP_ITEM = /capsule|sticker|viewer pass|souvenir|patch pack|autograph|legends|challengers|contenders|champions/i;
// Steam prints "3 Some Capsule" for three and the bare name for one, but names can start with a number
// too ("2020 RMR Legends", "10 Year Birthday Sticker Capsule"). Only a known item name settles it.
function splitQty(text, known) {
  const m = /^(\d{1,4}) (.+)$/.exec(text);
  if (!m || Number(m[1]) < 1) return { name: text, qty: 1, sure: true };
  const whole = known(text), rest = known(m[2]);
  if (whole && !rest) return { name: text, qty: 1, sure: true };
  return { name: m[2], qty: Number(m[1]), sure: rest && !whole };
}
function mergeKey(row) {
  return JSON.stringify([row.name, row.buyDate, amountKey(row.buyPrice), row.buyCurrency, row.where, row.note,
    amountKey(row.feePct), row.sold && [amountKey(row.sold.price), row.sold.currency, row.sold.date]]);
}

function merge(items) {
  const groups = new Map();
  for (const row of items) {
    const key = mergeKey(row), first = groups.get(key);
    if (!first) { groups.set(key, { ...row }); continue; }
    first.qty += row.qty;
    if (first.icon == null) first.icon = row.icon;
    // Keep the first position, but retain the oldest purchase's identity.
    if (row.createdAt < first.createdAt) {
      first.id = row.id;
      first.createdAt = row.createdAt;
    }
  }
  return [...groups.values()];
}

class InvestmentStore {
  constructor(dir, { inventory, log = () => {} }) {
    this.file = path.join(dir, 'investments.json');
    this.inventory = inventory;
    this.log = log;
    this.icons = null;
    const saved = readJson(this.file);
    this.marketIds = new Set(saved?.v === 1 && Array.isArray(saved.marketIds) ? saved.marketIds.filter(id => typeof id === 'string') : []);
    this._marketSyncedAt = saved?.v === 1 && Number.isFinite(saved.marketSyncedAt) ? Math.max(0, saved.marketSyncedAt) : 0;
    // Imported Steam transaction ids and prefixed CS.Money receipt ids.
    this.storeIds = new Set(saved?.v === 1 && Array.isArray(saved.storeIds) ? saved.storeIds.filter(id => typeof id === 'string') : []);
    this.items = [];
    for (const row of saved?.v === 1 && Array.isArray(saved.items) ? saved.items : []) {
      try {
        if (!/^[a-f0-9]+$/.test(row.id) || !Number.isFinite(row.createdAt)) throw new Error('Invalid stored investment.');
        this.items.push({ ...clean(row), id: row.id, createdAt: row.createdAt });
      } catch (err) { this.log(`Investment skipped: ${err.message}`); }
    }
    const items = merge(this.items), merged = this.items.length - items.length;
    if (merged) {
      // Keep the unmerged file once, so the first merge of an existing list can be undone by hand.
      const backup = path.join(path.dirname(this.file), 'investments.before-merge.json');
      let backedUp = false;
      try { if (!fs.existsSync(backup)) fs.copyFileSync(this.file, backup); backedUp = true; } catch (err) { this.log(`Investments backup failed, lines left unmerged: ${err.message}`); }
      // Without a backup the file stays as it is; the merge is retried on the next start.
      if (backedUp) {
        this.save(items);
        this.log(`Investments: merged ${merged} identical lines.`);
      }
    }
  }

  get marketSyncedAt() { return this._marketSyncedAt; }

  save(items, marketIds = this.marketIds, marketSyncedAt = this.marketSyncedAt, storeIds = this.storeIds) {
    writeJson(this.file, { v: 1, items, marketIds: [...marketIds], marketSyncedAt, ...(storeIds.size ? { storeIds: [...storeIds] } : {}) });
    this.items = items;
    this.storeIds = storeIds;
    this.marketIds = marketIds;
    this._marketSyncedAt = marketSyncedAt;
  }

  async catalogue() {
    if (this.icons) return this.icons;
    if (this.iconJob) return this.iconJob;
    this.iconJob = (async () => {
      const inv = this.inventory;
      const c = await inv.once('catalogue', () => loadCatalogue(inv.file('catalogue.json'), inv.fetch));
      const icons = new Map();
      const wears = ['Factory New', 'Minimal Wear', 'Field-Tested', 'Well-Worn', 'Battle-Scarred'];
      for (const group of ['skins', 'defs', 'stickers', 'patches', 'keychains', 'music', 'graffiti']) {
        for (const value of Object.values(c[group] || {})) for (const e of Array.isArray(value) ? value : [value]) {
          if (!e.hash || !e.icon) continue;
          icons.set(e.hash, e.icon);
          if (e.painted || e.star || group === 'music') {
            for (const wear of e.painted ? wears : [null]) for (const prefix of ['', 'StatTrak™ ', 'Souvenir ']) {
              icons.set(`${e.star ? '★ ' : ''}${prefix}${e.hash}${wear ? ` (${wear})` : ''}`, e.icon);
            }
          }
        }
      }
      this.icons = icons;
      return icons;
    })();
    try { return await this.iconJob; } finally { this.iconJob = null; }
  }

  async icon(name) {
    try { return (await this.catalogue()).get(name) || null; }
    catch (err) { this.log(`No investment catalogue (${err.message}).`); return null; }
  }

  async prices({ source = 'steam' } = {}) {
    if (!Object.hasOwn(SOURCES, source)) source = 'steam';
    const notes = [];
    let list = null, fx = null;
    try { list = await this.inventory.priceList(source); } catch (err) { notes.push(`No ${SOURCES[source].label} prices (${err.message}).`); }
    try { fx = await this.inventory.rates(); } catch (err) { notes.push(`No exchange rates (${err.message}): prices are in US dollars.`); }
    return { source, sourceLabel: SOURCES[source].label, list, rates: fx?.r || null, notes };
  }

  price(name, context) {
    const { source, list } = context;
    const rates = context.rates || { USD: 1 };
    if (source === 'steam') {
      const m = this.inventory.marketCached(name);
      // Same last-day / low-volume last-week average and 48 h expiry as InventoryStore.get.
      if (m && rates[m.currency] && Date.now() - m.t < 48 * 3600e3) {
        const last = m.prices[m.prices.length - 1]?.[0];
        if (last) {
          const avg = days => {
            let w = 0, n = 0;
            for (const [t, p, c] of m.prices) if (t > last - days * 864e5) { const k = Math.max(1, c); w += p * k; n += k; }
            return n ? { v: w / n, n } : null;
          };
          let now = avg(1);
          if (!now || now.n < 3) now = avg(7) || now;
          if (now) return { priceUsd: now.v / rates[m.currency], priceFrom: 'sales' };
        }
      }
    }
    const p = Object.hasOwn(list?.p || {}, name) ? list.p[name] : null;
    const price = Array.isArray(p) ? p[0] : p;
    return Number.isFinite(price) ? { priceUsd: price, priceFrom: 'list' } : { priceUsd: null, priceFrom: null };
  }

  async line(row, options) {
    this.inventory.queueImages([row.icon]);
    return { ...row, sold: row.sold && { ...row.sold }, ...this.price(row.name, await this.prices(options)) };
  }

  async get(options) {
    const context = await this.prices(options);
    const items = this.items.map(row => ({ ...row, sold: row.sold && { ...row.sold }, ...this.price(row.name, context) }));
    const icons = items.map(row => row.icon);
    this.inventory.queueImages(icons);
    return { items, rates: context.rates, source: context.source, sourceLabel: context.sourceLabel,
      pricesAt: context.list?.t || null, images: this.inventory.knownImages(icons), notes: context.notes };
  }

  createRow(entry) {
    const row = clean(entry);
    row.id = crypto.randomBytes(12).toString('hex');
    row.createdAt = Date.now();
    return row;
  }

  async add(entry, options) {
    const row = this.createRow(entry);
    if (!row.icon) row.icon = await this.icon(row.name);
    const items = merge([...this.items, row]);
    this.save(items);
    return this.line(items.find(item => mergeKey(item) === mergeKey(row)), options);
  }

  async importMarket(entries, options, { complete = true } = {}) {
    const ordered = [...entries].reverse().sort((a, b) => a.time - b.time);
    const buys = new Map();
    for (const entry of ordered) {
      if (this.marketIds.has(entry.id) || buys.has(entry.id) || entry.kind !== 'buy') continue;
      const row = this.createRow({ name: entry.name, qty: entry.qty, buyPrice: entry.price,
        buyCurrency: entry.currency, buyDate: entry.date, where: 'Steam Market', note: '', feePct: 0, sold: null });
      row.icon = await this.icon(row.name) || (typeof entry.icon === 'string'
        && /^(?:[A-Za-z0-9_-]+|https:\/\/\S+)$/.test(entry.icon) ? entry.icon : null);
      buys.set(entry.id, row);
    }
    // Resolve icons before taking the snapshot, so edits made during lookup survive.
    const items = [...this.items], ids = new Set(this.marketIds), seen = new Set();
    const counts = { added: 0, sold: 0, unmatched: 0, skipped: 0 };
    let syncedAt = this.marketSyncedAt;
    for (const entry of ordered) {
      if (complete) syncedAt = Math.max(syncedAt, entry.time);
      if (ids.has(entry.id) || seen.has(entry.id)) { counts.skipped++; continue; }
      seen.add(entry.id);
      if (entry.kind === 'buy') {
        items.push(buys.get(entry.id));
        counts.added++;
      } else if (entry.kind === 'sell') {
        const row = items.filter(row => !row.sold && row.name === entry.name
          && (!row.buyDate || row.buyDate <= entry.date))
          .sort((a, b) => (a.buyDate || '').localeCompare(b.buyDate || '') || a.createdAt - b.createdAt)[0];
        if (row) {
          const received = entry.received != null;
          const sold = { price: received ? entry.received : entry.price,
            currency: received ? entry.receivedCurrency : entry.currency, date: entry.date };
          const feePct = received ? 0
            : entry.fee > 0 && entry.price > 0 ? Math.round(10000 * entry.fee / entry.price) / 100 : 0;
          const index = items.indexOf(row);
          if (row.qty > 1) {
            items[index] = { ...row, qty: row.qty - 1 };
            items.splice(index + 1, 0, this.createRow({ ...row, qty: 1, sold, feePct }));
          } else {
            items[index] = { ...clean({ ...row, sold, feePct }), id: row.id, createdAt: row.createdAt };
          }
          counts.sold++;
        } else {
          // Not marked imported: its purchase may be on a page not read yet, or added by hand later.
          counts.unmatched++;
          continue;
        }
      }
      ids.add(entry.id);
    }
    this.save(merge(items), ids, syncedAt);
    return counts;
  }

  // In-game store receipts (lib/storeHistory.js) not imported yet, ready to be reviewed. Steam gives one
  // total per receipt: a receipt of one kind of item gets its price per item (total ÷ quantity); every
  // other case is listed under `needs` and left for the user to complete. Nothing is saved here.
  async previewStore(receipts, options) {
    const context = await this.prices(options);
    let icons = null;
    try { icons = await this.catalogue(); } catch (err) { this.log(`No investment catalogue (${err.message}).`); }
    const known = name => Object.hasOwn(context.list?.p || {}, name) || !!icons?.has(name);
    const out = [], shown = [];
    let already = 0;
    for (const r of receipts) {
      if (this.storeIds.has(r.id)) { already++; continue; }
      const needs = [], notes = [];
      const lines = r.lines.map(text => {
        const { name, qty, sure } = splitQty(text, known);
        if (!sure && !needs.includes('qty')) needs.push('qty');
        const icon = icons?.get(name) || null;
        shown.push(icon);
        return { name, qty, unit: null, known: known(name), icon, priceUsd: this.price(name, context).priceUsd };
      });
      if (!lines.length) needs.push('items');
      else if (lines.length > 1 || r.structured) needs.push('split');
      if (r.total == null) needs.push('total');
      if (!r.currency) needs.push('currency');
      if (!r.date) needs.push('date');
      if (lines.length === 1 && !r.structured && r.total != null) {
        const qty = lines[0].qty, cents = Math.round(r.total * 100);
        const even = Math.abs(r.total * 100 - cents) < 1e-6 && cents % qty === 0;
        // Not a whole number of cents each: the price per item is a fraction, so that the total stays exact.
        lines[0].unit = even ? Number((cents / qty / 100).toFixed(2)) : r.total / qty;
        if (!even && qty > 1) notes.push('uneven');
      }
      if (lines.some(line => !line.known)) notes.push('name');
      if (r.date && lines.some(line => this.items.some(row => row.name === line.name && row.buyDate === r.date))) notes.push('tracked');
      out.push({ id: r.id, date: r.date, dateText: r.dateText, total: r.total, totalText: r.totalText, currency: r.currency,
        currencies: r.currencies, link: r.link, lines, needs, notes, shop: lines.some(line => SHOP_ITEM.test(line.name)) });
    }
    this.inventory.queueImages(shown);
    return { receipts: out, already, where: STORE_WHERE, images: this.inventory.knownImages(shown) };
  }

  async previewSite(receipts, options) {
    const context = await this.prices(options);
    let icons = null;
    try { icons = await this.catalogue(); } catch (err) { this.log(`No investment catalogue (${err.message}).`); }
    const out = [], shown = [];
    let already = 0;
    for (const r of receipts) {
      if (this.storeIds.has(r.id)) { already++; continue; }
      const lines = r.lines.map(({ name, qty, unit }) => {
        const icon = icons?.get(name) || null;
        const known = Object.hasOwn(context.list?.p || {}, name) || !!icons?.has(name);
        shown.push(icon);
        return { name, qty, unit, known, icon, priceUsd: this.price(name, context).priceUsd };
      });
      const notes = [];
      if (lines.some(line => !line.known)) notes.push('name');
      if (lines.some(line => this.items.some(row => row.name === line.name && row.buyDate === r.date))) notes.push('tracked');
      // A line typed in by hand ("cs money", "CSMoney"…) is likely this same buy under another date or price.
      else if (lines.some(line => this.items.some(row => row.name === line.name && row.where !== CSMONEY_WHERE
        && row.where.toLowerCase().replace(/[^a-z]/g, '') === 'csmoney'))) notes.push('typed');
      if (r.protected) notes.push('protected');
      out.push({ id: r.id, date: r.date, dateText: r.dateText, total: r.total, totalText: null, currency: r.currency,
        currencies: ['USD'], link: null, lines, needs: [], notes, shop: true });
    }
    this.inventory.queueImages(shown);
    return { receipts: out, already, where: CSMONEY_WHERE, images: this.inventory.knownImages(shown) };
  }

  // Adds the reviewed receipts: [{ id, date, lines: [{ name, qty, buyPrice, buyCurrency }] }]. Every
  // amount must be given: a line without a price or a currency fails the whole call and saves nothing.
  // A receipt imported before is skipped, so sending the same selection twice adds nothing.
  async importStore(selection, { where = STORE_WHERE } = {}) {
    if (where !== STORE_WHERE && where !== CSMONEY_WHERE) throw new Error('Invalid receipt source.');
    if (!Array.isArray(selection)) throw new Error('Nothing to import.');
    const receiptId = where === STORE_WHERE ? /^\d{1,30}$/ : /^csmoney:\d{1,30}:\d{1,30}$/;
    const rows = [], ids = new Set(), counts = { added: 0, receipts: 0, skipped: 0 };
    for (const r of selection) {
      object(r);
      if (typeof r.id !== 'string' || !receiptId.test(r.id)) throw new Error('Receipt id is invalid.');
      if (this.storeIds.has(r.id) || ids.has(r.id)) { counts.skipped++; continue; }
      if (!Array.isArray(r.lines) || !r.lines.length) throw new Error('A receipt needs at least one item.');
      for (const line of r.lines) {
        object(line);
        if (typeof line.buyPrice !== 'number') throw new Error('Enter the price paid for every item.');
        if (typeof line.buyCurrency !== 'string') throw new Error('Pick the currency of every purchase.');
        if (!Number.isInteger(line.qty)) throw new Error('Quantity must be an integer.');
        const row = this.createRow({ name: line.name, qty: line.qty, buyPrice: line.buyPrice, buyCurrency: line.buyCurrency,
          buyDate: r.date ?? null, where, note: '', feePct: 0, sold: null });
        row.icon = await this.icon(row.name);
        rows.push(row);
        counts.added += row.qty;
      }
      ids.add(r.id);
      counts.receipts++;
    }
    // Icons are resolved before the snapshot, so edits made during the lookup survive.
    const skip = [...ids].filter(id => this.storeIds.has(id));
    if (skip.length) throw new Error('These purchases were imported a moment ago.');
    if (rows.length) this.save(merge([...this.items, ...rows]), this.marketIds, this.marketSyncedAt, new Set([...this.storeIds, ...ids]));
    return counts;
  }

  find(id) {
    if (typeof id !== 'string' || !this.items.some(row => row.id === id)) throw new Error('Investment not found.');
    return this.items.find(row => row.id === id);
  }

  async update(id, patch, options) {
    object(patch);
    const old = this.find(id);
    const row = { ...clean({ ...old, ...patch }), id: old.id, createdAt: old.createdAt };
    if (row.name !== old.name && !Object.hasOwn(patch, 'icon')) row.icon = null;
    // Save synchronously so concurrent edits cannot overwrite each other's fields.
    this.save(this.items.map(item => item.id === id ? row : item));
    return this.line(row, options);
  }

  remove(id) {
    this.find(id);
    this.save(this.items.filter(row => row.id !== id));
    return true;
  }

  async search(q, options) {
    q = text(q, 'Search').toLowerCase();
    if (q.length < 2) return [];
    const context = await this.prices(options);
    const words = q.split(/\s+/);
    let icons;
    try { icons = await this.catalogue(); } catch (err) { this.log(`No investment catalogue (${err.message}).`); }
    const rows = Object.keys(context.list?.p || {}).filter(name => words.every(w => name.toLowerCase().includes(w)))
      .map(name => ({ name, icon: icons?.get(name) || null, priceUsd: this.price(name, context).priceUsd }));
    rows.sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q))
      || (b.priceUsd ?? -1) - (a.priceUsd ?? -1) || a.name.localeCompare(b.name));
    const result = rows.slice(0, 30);
    // Pictures already on disk never come through the download queue: send them on the same channel.
    const known = this.inventory.knownImages(result.map(row => row.icon));
    if (Object.keys(known).length) this.inventory.onImages?.(known);
    this.inventory.queueImages(result.map(row => row.icon));
    return result;
  }
}

module.exports = { InvestmentStore, STORE_WHERE, CSMONEY_WHERE };
