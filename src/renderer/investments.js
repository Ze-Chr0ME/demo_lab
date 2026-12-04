/* global $, api, state, h, icon, toast, modal, closeModal, spinner, select, toggle, fmtNum, pickSvg, PICK_ICONS, invPic, invImages, UI_LOCALE, ago, cmpMenu */
'use strict';
// The Investments page: skins bought to sell later. One line per purchase (item, quantity, price paid per
// unit, date, where, the user's own selling fee) and, once sold, what it sold for. lib/investments.js keeps
// the lines and prices them from the same price list as the Inventory page. Profits count after the fee.

state.invest = { data: null, error: null, loading: false, at: 0, show: 'open', q: '', sort: 'profit', dir: -1, importing: null, expanded: new Set() };

// Steam Market import: reads the market history pages through the Steam Community sign-in (the one used by
// Downloads) and adds every market purchase as a line; market sales mark the oldest matching line sold.
api.onInvestmentImportProgress?.(p => {
  if (!state.invest.importing) return;
  state.invest.importing = p.store ? `Reading your purchase history, page ${p.page} (${fmtNum(p.read)} CS2 store purchase${p.read === 1 ? '' : 's'})…`
    : `Reading page ${p.page}${p.total ? ` (${fmtNum(p.read)} of ${fmtNum(p.total)} events)` : ''}…`;
  if (state.view === 'investments') renderInvestments();
});
function ivImport(retried = false) {
  const st = state.invest;
  if (st.importing) return;
  st.importing = 'Reading your Steam Market history…';
  renderInvestments();
  let signIn = false;
  api.investmentImportMarket().then(r => {
    const parts = [r.added && `${r.added} bought`, r.sold && `${r.sold} sold`].filter(Boolean);
    toast(parts.length ? `Imported from Steam Market: ${parts.join(', ')}` : 'Steam Market: nothing new to import');
    if (r.unmatched) toast(`${r.unmatched} market sale${r.unmatched === 1 ? '' : 's'} had no matching unsold line.`);
    if (r.note) toast(r.note, 'error');
    st.at = 0;
  }).catch(e => {
    if (!retried && /not signed in/i.test(e.message)) {
      toast('Sign in to Steam to import your market history.');
      signIn = true;
      return;
    }
    toast(e.message, 'error');
  }).finally(() => {
    st.importing = null;
    // The retry starts only once this run is fully finished, so it owns the busy state from then on.
    if (!signIn) return loadInvestments();
    renderInvestments();
    api.communitySignIn().then(ok => { if (ok) ivImport(true); }).catch(e => toast(e.message, 'error'));
  });
}

// CS2 store import (Major capsules, viewer passes…): reads the Steam purchase history through the same
// Steam sign-in, on the store's side, then shows what it found for review. Steam prints one total per
// purchase and no price per item: a purchase of one kind of item is exact (total ÷ quantity), anything
// else has to be completed by hand in the review. Nothing is added before "Import" there.
function ivStoreImport(retried = false) {
  const st = state.invest;
  if (st.importing) return;
  st.importing = 'Reading your Steam purchase history…';
  renderInvestments();
  let signIn = false, preview = null;
  api.investmentStorePreview().then(r => { preview = r; }).catch(e => {
    if (!retried && /not signed in/i.test(e.message)) {
      toast('Sign in to the Steam store to read your purchase history.');
      signIn = true;
      return;
    }
    toast(e.message, 'error');
  }).finally(() => {
    st.importing = null;
    renderInvestments();
    // The retry starts only once this run is fully finished, so it owns the busy state from then on.
    if (signIn) { api.communitySignInStore().then(ok => { if (ok) ivStoreImport(true); }).catch(e => toast(e.message, 'error')); return; }
    if (preview) ivStoreReview(preview);
  });
}

// CS.Money import: opens cs.money in its own window (lib/siteCapture.js) and records the trade-history pages
// the user scrolls through. On close, that recording and every earlier one are read for purchases (exact
// price per item, in USD) and shown in the same review as the CS2 store. Nothing is added before "Import".
function ivCsmoneyImport() {
  const st = state.invest;
  if (st.importing) return;
  st.importing = 'Sign in to CS.Money, open your trade history and scroll to the bottom, then close the site window…';
  renderInvestments();
  let preview = null;
  api.investmentCsmoneyPreview().then(r => { preview = r; }).catch(e => toast(e.message, 'error')).finally(() => {
    st.importing = null;
    renderInvestments();
    if (preview) ivStoreReview(preview, IV_SOURCES.csmoney);
  });
}

// What differs between the review of CS2 store receipts and of CS.Money purchases.
const IV_SOURCES = {
  store: {
    title: 'CS2 store purchases',
    import: selection => api.investmentStoreImport(selection),
    empty: p => (p.read ? `CS2 store: nothing new (${fmtNum(p.already)} purchase${p.already === 1 ? '' : 's'} already imported)`
      : `No CS2 store purchase found in your Steam purchase history (${fmtNum(p.rows)} rows read)`),
    intro: p => [`Your Steam purchase history lists ${fmtNum(p.receipts.length)} CS2 in-game purchase${p.receipts.length === 1 ? '' : 's'} not imported yet${p.already ? ` (${fmtNum(p.already)} already imported)` : ''}. `,
      'Prices are what Steam charged, tax included. Steam gives one amount per purchase, so a purchase of several different items needs each price typed in. Tick what you want to follow.'],
    partial: p => p.note || 'Only part of your purchase history was read.',
    left: p => [p.skipped?.refunded && `${p.skipped.refunded} refunded`, p.skipped?.unidentified && `${p.skipped.unidentified} without a transaction number`],
    done: c => (c.added ? `Imported from the CS2 store: ${fmtNum(c.added)} item${c.added === 1 ? '' : 's'} in ${fmtNum(c.receipts)} purchase${c.receipts === 1 ? '' : 's'}` : 'CS2 store: nothing new to import'),
  },
  csmoney: {
    title: 'CS.Money purchases',
    import: selection => api.investmentCsmoneyImport(selection),
    empty: p => (p.offers ? `CS.Money: nothing new (${fmtNum(p.already)} purchase${p.already === 1 ? '' : 's'} already imported)`
      : 'No CS.Money purchase was recorded. Open your trade history on cs.money and scroll it before closing the window.'),
    intro: p => [`${fmtNum(p.receipts.length)} CS.Money purchase${p.receipts.length === 1 ? '' : 's'} not imported yet${p.already ? ` (${fmtNum(p.already)} already imported)` : ''}. `,
      'Prices are what CS.Money charged per item, in US dollars. Tick what you want to follow.'],
    partial: () => 'The end of your trade history was not reached, so older purchases may be missing. Import again and scroll your history to the bottom to add them.',
    left: p => [p.skipped?.declined && `${p.skipped.declined} declined`, p.skipped?.other && `${p.skipped.other} of an unknown kind`],
    done: c => (c.added ? `Imported from CS.Money: ${fmtNum(c.added)} item${c.added === 1 ? '' : 's'} in ${fmtNum(c.receipts)} purchase${c.receipts === 1 ? '' : 's'}` : 'CS.Money: nothing new to import'),
  },
};

// The price per item of a purchase of one kind of item: exact cents when the total divides evenly.
function ivUnit(total, qty) {
  const cents = Math.round(total * 100);
  return Math.abs(total * 100 - cents) < 1e-6 && cents % qty === 0 ? Number((cents / qty / 100).toFixed(2)) : total / qty;
}
const IV_NEEDS = { split: 'Steam charged one total for several items: enter what each one cost', items: 'Steam did not name the item',
  total: 'the amount could not be read: enter what you paid', currency: 'pick the currency', qty: 'check the quantity and the name',
  date: 'the date could not be read' };
const IV_NOTES = { name: 'not on the price list under this name', tracked: 'a line with this item and date is already in your list',
  uneven: 'the total does not divide into whole cents', protected: 'still under Steam trade protection, so it can be reversed',
  typed: 'you already added this item by hand as bought on CS.Money: tick it only if that line is another purchase' };

function ivStoreReview(p, src = IV_SOURCES.store) {
  if (!p.receipts.length) {
    if (p.note) toast(p.note, 'error');
    toast(src.empty(p));
    return;
  }
  for (const [k, f] of Object.entries(p.images || {})) invImages.set(k, f);
  const currencies = Object.keys(ivRates() || { USD: 1 }).sort();
  const rows = p.receipts.map(r => ({ r, edit: r.needs.length > 0 || r.notes.includes('name'), on: !r.needs.length && r.shop && !r.notes.includes('tracked') && !r.notes.includes('typed'),
    date: r.date || '', currency: r.currency || '',
    lines: (r.lines.length ? r.lines : [{ name: '', qty: 1, unit: null, icon: null }]).map(l => {
      // One kind of item: the price follows total ÷ quantity (auto) until it is typed over. Otherwise it starts empty.
      const unit = r.lines.length <= 1 && r.total != null && !r.needs.includes('split') ? l.unit ?? ivUnit(r.total, l.qty) : null;
      return { name: l.name, icon: l.icon, qty: String(l.qty), price: unit == null ? '' : String(+unit.toFixed(4)), auto: unit != null };
    }) }));
  let show = rows.some(x => x.r.shop) ? 'shop' : 'all';

  // What one ticked purchase adds; throws the first thing still missing.
  const check = x => {
    const at = `the purchase of ${x.r.dateText || 'an unknown date'}`;
    if (!/^[A-Z]{3}$/.test(x.currency)) throw new Error(`Pick the currency of ${at}.`);
    if (!x.date) throw new Error(`Enter the date of ${at}.`);
    return { id: x.r.id, date: x.date || null, lines: x.lines.map(l => {
      const qty = ivNum(l.qty), price = l.auto ? ivUnit(x.r.total, qty) : ivNum(l.price);
      if (!l.name.trim()) throw new Error(`Name every item of ${at}.`);
      if (!(Number.isInteger(qty) && qty >= 1)) throw new Error(`The quantity must be a whole number, 1 or more (${at}).`);
      if (!(price >= 0)) throw new Error(`Enter the price paid per item for ${at}.`);
      return { name: l.name.trim(), qty, buyPrice: price, buyCurrency: x.currency };
    }) };
  };
  const money = (v, x) => (x.currency ? ivFormat(v, x.currency) : v.toFixed(2));

  const list = h('div', { class: 'ivs-list' });
  const tally = h('span', { class: 'muted' });
  const count = () => {
    const on = rows.filter(x => x.on);
    tally.textContent = on.length ? `${fmtNum(on.length)} purchase${on.length === 1 ? '' : 's'} ticked` : 'Nothing ticked';
  };
  function rowEl(x) {
    const { r } = x;
    const sum = h('span', {});
    const update = () => {
      if (r.total == null) { sum.textContent = ''; return; }
      const parts = x.lines.map(l => { const q = ivNum(l.qty), v = l.auto ? ivUnit(r.total, q) : ivNum(l.price); return q >= 1 && v >= 0 ? q * v : NaN; });
      const got = parts.reduce((n, v) => n + v, 0);
      sum.className = Number.isFinite(got) && Math.abs(got - r.total) < 0.005 ? '' : 'need';
      sum.textContent = !Number.isFinite(got) ? '' : Math.abs(got - r.total) < 0.005 ? 'adds up to the amount paid' : `adds up to ${money(got, x)} of ${money(r.total, x)} paid`;
    };
    const lines = x.lines.map(l => {
      const [top, main] = ivNames(l.name);
      if (!x.edit) {
        return h('div', { class: 'ivs-line' }, h('span', { class: 'iv-art' }, invPic(l)),
          h('span', { class: 'iv-nm' }, top ? h('small', {}, top) : null, h('b', {}, main)),
          h('span', { class: 'ivs-num' }, h('b', {}, `${fmtNum(+l.qty)} × ${money(ivUnit(r.total, +l.qty), x)}`), +l.qty > 1 ? h('small', {}, 'each') : null));
      }
      const price = h('input', { type: 'text', class: 'ivs-price', inputmode: 'decimal', placeholder: 'Price each', value: l.price, title: 'Price paid per item',
        oninput: e => { l.price = e.target.value; l.auto = false; update(); } });
      return h('div', { class: 'ivs-line' }, h('span', { class: 'iv-art' }, invPic(l)),
        h('input', { type: 'text', class: 'ivs-name', placeholder: 'Item name', value: l.name, spellcheck: 'false', title: 'Item name, as on the Steam Market', oninput: e => { l.name = e.target.value; } }),
        h('input', { type: 'text', class: 'ivs-qty', inputmode: 'numeric', value: l.qty, title: 'Quantity', oninput: e => {
          l.qty = e.target.value;
          const q = ivNum(l.qty);
          if (l.auto && q >= 1) { l.price = String(+ivUnit(r.total, q).toFixed(4)); price.value = l.price; }
          update();
        } }),
        price);
    });
    const paid = r.total == null ? (r.totalText ? `Steam shows “${r.totalText}”` : 'No amount shown') : `${money(r.total, x)} paid`;
    const meta = h('div', { class: 'ivs-meta' },
      x.edit ? h('input', { type: 'date', value: x.date, max: ivToday(), title: 'Bought on', oninput: e => { x.date = e.target.value; } }) : h('span', {}, ivDay(r.date)),
      h('span', {}, paid),
      x.edit ? select(x.currency, [['', 'Currency…'], ...[...new Set([...(r.currencies || []), ...currencies])].map(c => [c, c])], v => { x.currency = v; update(); },
        { seg: false, search: true, noun: 'currencies', icon: false, cls: 'iv-cur' }) : null,
      x.edit ? sum : null,
      r.needs.length ? h('span', { class: 'need' }, r.needs.map(n => IV_NEEDS[n] || n).join(' · ')) : null,
      r.notes.length ? h('span', {}, r.notes.map(n => IV_NOTES[n] || n).join(' · ')) : null,
      r.link ? h('button', { type: 'button', class: 'link-btn', title: 'Open this purchase on Steam Support, in your browser', onclick: () => api.investmentStoreReceipt(r.link).catch(e => toast(e.message, 'error')) }, 'View on Steam') : null);
    update();
    return h('div', { class: `ivs-row${x.edit ? ' edit' : ''}` },
      h('input', { type: 'checkbox', checked: x.on, title: 'Track this purchase', onchange: e => { x.on = e.target.checked; count(); } }),
      h('div', { class: 'ivs-body' }, ...lines, meta));
  }
  const draw = () => {
    list.replaceChildren(...rows.filter(x => show === 'all' || x.r.shop || x.on).map(rowEl));
    count();
  };
  const go = h('button', { class: 'btn primary', onclick: () => {
    const picked = rows.filter(x => x.on);
    if (!picked.length) { toast('Tick the purchases you want to track.', 'error'); return; }
    let selection;
    try { selection = picked.map(check); } catch (e) { toast(e.message, 'error'); return; }
    go.disabled = true;
    src.import(selection).then(c => {
      closeModal();
      toast(src.done(c));
      state.invest.at = 0;
      loadInvestments();
    }).catch(e => { go.disabled = false; toast(e.message, 'error'); });
  } }, 'Import ticked');
  const shopN = rows.filter(x => x.r.shop).length, left = src.left(p).filter(Boolean);
  modal(h('div', { class: 'ivs' },
    h('h2', {}, src.title),
    h('p', {}, ...src.intro(p)),
    !p.complete || left.length ? h('div', { class: 'warn-box' }, [!p.complete ? src.partial(p) : null, left.length ? `Left out: ${left.join(', ')}.` : null].filter(Boolean).join('\n')) : null,
    h('div', { class: 'ivs-foot' },
      shopN && shopN < rows.length ? select(show, [['shop', `Capsules & passes · ${shopN}`], ['all', `All purchases · ${rows.length}`]], v => { show = v; draw(); }, { seg: true }) : null,
      h('span', { class: 'spacer' }), tally),
    list,
    h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'), go)));
  draw();
}

function loadInvestments() {
  const st = state.invest;
  st.loading = true;
  return api.investments().then(d => {
    for (const [k, f] of Object.entries(d.images || {})) invImages.set(k, f);
    Object.assign(st, { data: d, error: null, at: Date.now() });
  }).catch(e => { st.error = e.message; })
    .finally(() => { st.loading = false; if (state.view === 'investments') renderInvestments(); });
}

// Amounts are entered in any currency and shown in the one picked for the Inventory page.
const ivRates = () => state.invest.data?.rates || state.inv?.data?.rates || null;
const ivRate = code => ivRates()?.[code] || 1;
// Without an exchange rate a foreign amount is unknown (null), never taken 1:1 as dollars.
const ivUsd = (v, code) => (code === 'USD' ? v : ivRates()?.[code] ? v / ivRates()[code] : null);
function ivCurrency() {
  const want = state.settings?.inventory?.currency || state.inv?.defaultCurrency || 'USD';
  return ivRates()?.[want] ? want : 'USD';
}
function ivFormat(v, cur, { cents = true, sign = false } = {}) {
  try {
    return new Intl.NumberFormat(UI_LOCALE, { style: 'currency', currency: cur, minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0, signDisplay: sign ? 'exceptZero' : 'auto' }).format(v);
  } catch { return `${sign && v > 0 ? '+' : ''}${v.toFixed(cents ? 2 : 0)} ${cur}`; }
}
// US dollars → the shown currency.
const ivMoney = (usd, opts = {}) => (usd == null || !Number.isFinite(usd) ? '—' : ivFormat(usd * ivRate(ivCurrency()), ivCurrency(), opts));
const ivPct = p => (p == null || !Number.isFinite(p) ? '' : `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p * 100).toFixed(Math.abs(p) < 0.1 ? 1 : 0)}%`);
const ivTone = v => (v > 0.005 ? 'up' : v < -0.005 ? 'down' : '');
const ivDay = d => { if (!d) return ''; const t = new Date(`${d}T12:00:00`); return t.toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short', ...(t.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }); };
const ivToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ivNum = s => { const v = parseFloat(String(s ?? '').replace(/[\s  ]/g, '').replace(',', '.')); return Number.isFinite(v) ? v : NaN; };
// "StatTrak™ AK-47 | Redline (Field-Tested)" → weapon line + skin line.
function ivNames(name) {
  const [top, ...rest] = String(name).split(' | ');
  return rest.length ? [top, rest.join(' | ')] : ['', top];
}

// One line's money, in dollars: what it cost, what it is worth (or sold for), and that after the fee.
function ivCalc(x) {
  const paid = ivUsd(x.buyPrice, x.buyCurrency);
  const cost = paid == null ? null : paid * x.qty;
  const unit = x.sold ? ivUsd(x.sold.price, x.sold.currency) : x.priceUsd;
  const gross = unit == null ? null : unit * x.qty;
  const net = gross == null ? null : gross * (1 - (x.feePct || 0) / 100);
  const profit = net == null || cost == null ? null : net - cost;
  return { cost, unit, gross, net, profit, pct: profit != null && cost > 0 ? profit / cost : null };
}

const IV_PLUS = '<path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';
const IV_IMPORT = '<path d="M12 4v11M7 10l5 5 5-5M5 20h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
const IV_CHEV = '<path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
const IV_PEN = '<path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>';
const IV_WHERE = ['Steam Market', 'CS2 Store', 'Skinport', 'CSFloat', 'Buff163', 'DMarket', 'Trade', 'Case opening', 'Drop'];
const IV_IMPORTS = [{ value: 'market', label: 'Steam Market buys and sales' }, { value: 'store', label: 'CS2 store purchases' },
  { value: 'csmoney', label: 'CS.Money purchases' },
  ...[['csfloat', 'CSFloat'], ['skinport', 'Skinport']].map(([k, n]) => ({ value: `cap:${k}`, label: `Record ${n} history (test)` }))];

// Not an import yet: opens the site to sign in and saves the history data its pages load, so the real
// importer can be written from it. The file stays on this PC.
function ivCapture(key) {
  const st = state.invest;
  if (st.importing) return;
  st.importing = 'Recording, close the site window when your history is loaded…';
  renderInvestments();
  api.investmentCaptureSite(key).then(r => toast(r.file ? `Saved ${fmtNum(r.count)} responses. The folder is open.` : 'Nothing was recorded. Open your trade history on the site before closing it.'))
    .catch(e => toast(e.message, 'error'))
    .finally(() => { st.importing = null; renderInvestments(); });
}

function renderInvestments() {
  const view = $('#view-investments');
  if (!view) return;
  const st = state.invest;
  if (!st.loading && !st.error && Date.now() - st.at > 60e3) loadInvestments();
  const d = st.data;
  const page = (...body) => view.replaceChildren(h('div', { class: 'page dash-page iv-page' }, ...body));
  const addBtn = () => h('button', { class: 'btn primary', onclick: () => ivForm() }, icon(IV_PLUS), 'Add');
  const importBtn = () => (st.importing ? h('button', { class: 'btn', disabled: true }, spinner(14), 'Importing…')
    : cmpMenu({ value: '', items: IV_IMPORTS, trigger: 'Import', cls: 'btn iv-import', right: true, noun: 'sources',
      onpick: v => (v.startsWith('cap:') ? ivCapture(v.slice(4)) : v === 'store' ? ivStoreImport() : v === 'csmoney' ? ivCsmoneyImport() : ivImport()) }));
  if (!d) {
    return page(h('div', { class: 'page-head' }, h('h2', {}, 'Investments')), st.error
      ? h('div', { class: 'empty' }, h('h2', {}, 'Could not read your investments'), h('div', { class: 'err-box' }, st.error),
        h('div', {}, h('button', { class: 'btn primary', onclick: () => { st.error = null; loadInvestments(); } }, 'Try again')))
      : h('div', { class: 'empty' }, spinner(28), h('h2', {}, 'Looking up prices…')));
  }

  const cur = ivCurrency();
  const currencies = Object.keys(d.rates || { USD: 1 }).sort();
  const setCurrency = v => api.setSettings({ inventory: { currency: v } }).then(s => { state.settings = s; renderInvestments(); }).catch(e => toast(e.message, 'error'));
  const head = h('div', { class: 'dash-head' },
    h('div', { class: 'dash-title' },
      h('h2', {}, 'Investments'),
      h('div', { class: 'sub' },
        d.pricesAt ? `${d.sourceLabel} prices, updated ${ago(d.pricesAt)}` : 'No prices yet',
        st.loading ? h('span', {}, ' · ', spinner(11), ' updating') : null,
        st.importing ? h('span', { class: 'nowrap' }, ` · ${st.importing}`) : null)),
    h('span', { class: 'spacer' }),
    h('div', { class: 'filters' },
      select(cur, currencies.map(c => [c, c, () => { let symbol = c; try { symbol = new Intl.NumberFormat(UI_LOCALE, { style: 'currency', currency: c }).formatToParts(0).find(p => p.type === 'currency')?.value || c; } catch {} return h('span', { class: 'muted' }, symbol); }]),
        setCurrency, { seg: false, search: true, noun: 'currencies', right: true })),
    importBtn(), addBtn());
  const notes = (d.notes || []).length ? h('div', { class: 'warn-box' }, d.notes.join('\n')) : null;

  if (!d.items.length) {
    return page(head, notes, h('div', { class: 'empty iv-empty' },
      h('h2', {}, 'Nothing tracked yet'),
      h('div', {}, 'Add a skin you bought to resell, or import your Steam Market history. Each one is priced every day, and profit is counted after your selling fee.'),
      h('div', { class: 'hint' }, 'From the Inventory page: open an item, then “Track as investment”.'),
      h('div', { class: 'iv-empty-actions' }, addBtn(), importBtn())));
  }

  const rows = d.items.map(x => ({ x, c: ivCalc(x) }));
  const open = rows.filter(r => !r.x.sold), sold = rows.filter(r => r.x.sold);
  const kinds = list => new Set(list.map(r => r.x.name)).size;
  const scope = st.show === 'open' ? open : st.show === 'sold' ? sold : rows;
  const q = st.q.trim().toLowerCase();
  const list = q ? scope.filter(r => `${r.x.name} ${r.x.where} ${r.x.note}`.toLowerCase().includes(q)) : scope;

  // One entry per item: several buys of the same item fold into a group that opens on click.
  const groups = new Map();
  for (const r of list) (groups.get(r.x.name) || groups.set(r.x.name, []).get(r.x.name)).push(r);
  const entries = [...groups.values()].map(m => (m.length === 1 ? m[0] : ivGroup(m)));
  const key = IV_COLS.find(c => c[0] === st.sort) ? st.sort : 'profit';
  const get = IV_COLS.find(c => c[0] === key)[3];
  // Rows without a value (no price, no exchange rate) go last in either direction.
  entries.sort((a, b) => {
    const va = get(a), vb = get(b);
    if (va == null || vb == null) return (va == null) - (vb == null) || a.x.name.localeCompare(b.x.name);
    return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * st.dir || a.x.name.localeCompare(b.x.name);
  });

  const search = h('input', { type: 'search', class: 'iv-search', placeholder: 'Search', value: st.q, oninput: e => {
    st.q = e.target.value;
    clearTimeout(renderInvestments.timer);
    renderInvestments.timer = setTimeout(() => {
      const at = e.target.selectionStart;
      renderInvestments();
      const box = $('.iv-search');
      if (box) { box.focus(); box.setSelectionRange(at, at); }
    }, 180);
  } });
  const bar = h('div', { class: 'iv-bar' },
    select(st.show, [['open', `Holding · ${kinds(open)}`], ['sold', `Sold · ${kinds(sold)}`], ['all', `All · ${kinds(rows)}`]], v => { st.show = v; renderInvestments(); }, { seg: true }),
    h('span', { class: 'spacer' }),
    search);

  const valueHead = st.show === 'sold' ? 'Sold for' : st.show === 'all' ? 'Worth / sold for' : 'Worth now';
  const th = ([k, label, cls]) => h('th', { class: `${cls}${k === key ? ' on' : ''}`, 'aria-sort': k === key ? (st.dir > 0 ? 'ascending' : 'descending') : null,
    onclick: () => { if (st.sort === k) st.dir = -st.dir; else { st.sort = k; st.dir = k === 'name' ? 1 : -1; } renderInvestments(); } },
  k === 'value' ? valueHead : label, k === key ? h('span', { class: 'iv-arrow' }, st.dir > 0 ? '↑' : '↓') : null);
  const table = list.length ? h('div', { class: 'iv-table-wrap' }, h('table', { class: 'iv-table' },
    h('thead', {}, h('tr', {}, ...IV_COLS.map(th), h('th', { class: 'act' }))),
    h('tbody', {}, ...entries.flatMap(r => (r.lines ? ivGroupRows(r) : [ivRow(r)]))))) : h('div', { class: 'empty' }, h('h2', {}, st.show === 'sold' && !sold.length ? 'Nothing sold yet' : 'No match'),
    h('div', {}, st.show === 'sold' && !sold.length ? 'Open a line and switch on “Sold” to move it here.' : 'Try another search.'));

  page(head, notes, scope.length ? ivSummary(scope, st.show) : null, h('section', { class: 'iv-list' }, bar, table));
}

// The three numbers over the table, for the tab shown: paid, worth (or sold for) after fees, and the difference.
// Lines without a price or exchange rate are left out of all three so they always add up, and named below.
function ivSummary(list, show) {
  const known = list.filter(r => r.c.profit != null), missing = [...new Set(list.filter(r => r.c.profit == null).map(r => ivNames(r.x.name)[1]))];
  const sum = f => known.reduce((n, r) => n + r.c[f], 0);
  const paid = sum('cost'), net = sum('net'), gross = sum('gross'), profit = net - paid;
  const qty = known.reduce((n, r) => n + r.x.qty, 0);
  const fig = (k, v, sub, cls = '') => h('div', { class: `iv-fig ${cls}` }, h('span', {}, k), h('b', {}, v), sub ? h('small', {}, sub) : null);
  return h('div', { class: 'iv-sum' },
    fig('Paid', ivMoney(paid), `${fmtNum(qty)} item${qty === 1 ? '' : 's'}`),
    fig(show === 'sold' ? 'Sold for' : show === 'all' ? 'Worth / sold for' : 'Worth now', ivMoney(net), gross - net > 0.005 ? `after fees, ${ivMoney(gross)} before` : null),
    fig('Profit', ivMoney(profit, { sign: true }), paid > 0 ? ivPct(profit / paid) : null, ivTone(profit)),
    missing.length ? h('p', { class: 'iv-sum-note' }, `Not counted, no price: ${missing.slice(0, 2).join(', ')}${missing.length > 2 ? ` and ${missing.length - 2} more` : ''}`) : null);
}

// Sums over a group's lines; unknown (null) as soon as one line has no value, never a partial total.
const ivTotal = (lines, f) => (lines.some(r => f(r) == null) ? null : lines.reduce((n, r) => n + f(r), 0));
function ivGroup(lines) {
  lines = [...lines].sort((a, b) => String(b.x.buyDate || '').localeCompare(String(a.x.buyDate || '')) || b.x.createdAt - a.x.createdAt);
  const cost = ivTotal(lines, r => r.c.cost), gross = ivTotal(lines, r => r.c.gross), net = ivTotal(lines, r => r.c.net);
  const profit = ivTotal(lines, r => r.c.profit), first = lines[0].x, held = lines.find(r => !r.x.sold) || lines[0];
  const dates = lines.map(r => r.x.buyDate).filter(Boolean).sort();
  return { lines, dates, soldN: lines.filter(r => r.x.sold).length, fees: [...new Set(lines.map(r => r.x.feePct || 0))],
    x: { name: first.name, icon: lines.find(r => r.x.icon)?.x.icon || null, qty: lines.reduce((n, r) => n + r.x.qty, 0),
      buyDate: dates[dates.length - 1] || null, createdAt: Math.max(...lines.map(r => r.x.createdAt)),
      priceUsd: held.x.priceUsd, priceFrom: held.x.priceFrom },
    c: { cost, gross, net, profit, pct: profit != null && cost > 0 ? profit / cost : null } };
}

const ivCell = (main, sub, cls = 'num', title) => h('td', { class: cls, title }, h('b', {}, main), sub ? h('small', {}, sub) : null);
const ivProfitCell = c => h('td', { class: `num iv-pl ${c.profit == null ? '' : ivTone(c.profit)}` }, h('b', {}, ivMoney(c.profit, { sign: true })), c.pct != null ? h('small', {}, ivPct(c.pct)) : null);
const ivItemCell = x => {
  const [top, main] = ivNames(x.name);
  return h('td', { class: 'iv-item' }, h('span', { class: 'iv-art' }, invPic(x)), h('span', { class: 'iv-nm' }, top ? h('small', {}, top) : null, h('b', {}, main)));
};
const ivSource = x => (x.priceFrom === 'sales' ? 'Average Steam Market sale over the last day with sales' : x.priceFrom === 'list' ? `From the ${state.invest.data?.sourceLabel || ''} price list` : 'Not on the price list');
// Under a held line's worth: today's price each, and the fee when one is taken (the total above is after it).
function ivWorthSub(unitUsd, qty, fees) {
  const fee = fees.length === 1 ? (fees[0] ? `−${fees[0]}% fee` : '') : 'after fees';
  return [qty > 1 || fee ? `${ivMoney(unitUsd)}${qty > 1 ? ' each' : ''}` : '', fee].filter(Boolean).join(', ') || null;
}
const IV_COLS = [
  ['name', 'Item', '', r => r.x.name],
  ['date', 'Bought', '', r => r.x.buyDate || null],
  ['qty', 'Qty', 'num', r => r.x.qty],
  ['cost', 'Paid', 'num', r => r.c.cost],
  ['value', 'Worth now', 'num', r => r.c.net],
  ['profit', 'Profit', 'num', r => r.c.profit],
];

function ivGroupRows(g) {
  const { x, c, lines } = g, st = state.invest;
  const isOpen = st.expanded.has(x.name);
  const toggle = () => { if (isOpen) st.expanded.delete(x.name); else st.expanded.add(x.name); renderInvestments(); };
  const span = g.dates.length ? [ivDay(g.dates[0]), ivDay(g.dates[g.dates.length - 1])].filter((d, i, a) => a.indexOf(d) === i).join(' – ') : '—';
  const allSold = g.soldN === lines.length;
  const row = h('tr', { class: `iv-group${isOpen ? ' open' : ''}${allSold ? ' sold' : ''}`, onclick: toggle, 'aria-expanded': String(isOpen) },
    ivItemCell(x),
    ivCell(span, `${lines.length} buys${g.soldN ? `, ${g.soldN} sold` : ''}`, 'iv-when'),
    ivCell(fmtNum(x.qty), null),
    ivCell(ivMoney(c.cost), c.cost == null ? null : `${ivMoney(c.cost / x.qty)} avg`),
    allSold ? ivCell(ivMoney(c.net), 'all sold')
      : ivCell(ivMoney(c.net), x.priceUsd == null ? 'no price' : ivWorthSub(x.priceUsd, 2, g.fees), 'num', ivSource(x)),
    ivProfitCell(c),
    h('td', { class: 'act' }, h('span', { class: 'iv-chev', 'aria-hidden': 'true' }, icon(IV_CHEV))));
  return isOpen ? [row, ...lines.map((r, i) => ivRow(r, { sub: true, last: i === lines.length - 1 }))] : [row];
}

// One buy. Inside a group the item is the group's, so the row starts at the date.
function ivRow({ x, c }, { sub = false, last = false } = {}) {
  const bought = ivCell(x.buyDate ? ivDay(x.buyDate) : 'No date', [x.where, sub ? x.note : null].filter(Boolean).join(' · ') || null, 'iv-when');
  const worth = x.sold
    ? ivCell(ivMoney(c.net), `sold${x.sold.date ? ` ${ivDay(x.sold.date)}` : ''}${x.feePct ? `, −${x.feePct}% fee` : ''}`, 'num',
      `Sold for ${ivFormat(x.sold.price, x.sold.currency)}${x.qty > 1 ? ' each' : ''}`)
    : x.priceUsd == null ? ivCell('—', 'no price', 'num', ivSource(x))
      : ivCell(ivMoney(c.net), ivWorthSub(x.priceUsd, x.qty, [x.feePct || 0]), 'num', ivSource(x));
  return h('tr', { class: `${x.sold ? 'sold' : ''}${sub ? ' iv-sub' : ''}${last ? ' last' : ''}`, onclick: () => ivForm(x), title: x.note && !sub ? x.note : null },
    sub ? h('td', { class: 'iv-sub-item' }) : ivItemCell(x),
    bought,
    ivCell(fmtNum(x.qty), null),
    ivCell(ivMoney(c.cost), x.qty > 1 ? `${ivFormat(x.buyPrice, x.buyCurrency)} each` : x.buyCurrency !== ivCurrency() ? ivFormat(x.buyPrice, x.buyCurrency) : null),
    worth,
    ivProfitCell(c),
    h('td', { class: 'act' }, h('span', { class: 'iv-edit', 'aria-hidden': 'true' }, icon(IV_PEN))));
}

const ivLastFee = () => { const v = +localStorage.getItem('investFee'); return Number.isFinite(v) && v >= 0 && v <= 100 ? v : 0; };

// Add (x null; preset: an item picked on the Inventory page) or edit one line.
function ivForm(x = null, preset = null) {
  const cur = ivCurrency();
  const today = ivToday();
  const f = x
    ? { name: x.name, icon: x.icon, priceUsd: x.priceUsd, qty: x.qty, buyPrice: x.buyPrice, buyCurrency: x.buyCurrency, buyDate: x.buyDate || '', where: x.where || '', feePct: x.feePct || 0, note: x.note || '',
      sold: !!x.sold, sellPrice: x.sold?.price ?? '', sellCurrency: x.sold?.currency || x.buyCurrency, sellDate: x.sold?.date || today }
    : { name: preset?.name || '', icon: preset?.icon || null, priceUsd: preset?.priceUsd ?? null, qty: preset?.qty || 1, buyPrice: '', buyCurrency: cur, buyDate: today, where: '', feePct: ivLastFee(), note: '',
      sold: false, sellPrice: '', sellCurrency: cur, sellDate: today };
  const currencies = Object.keys(ivRates() || { USD: 1 }).sort();
  if (!currencies.includes(f.buyCurrency)) currencies.push(f.buyCurrency);
  const curPick = (key, onchange) => select(f[key], currencies.map(c => [c, c]), v => { f[key] = v; onchange?.(); preview(); }, { seg: false, search: true, noun: 'currencies', icon: false, cls: 'iv-cur' });

  // ---- item: search the price list (or keep what was typed)
  const itemBox = h('div', { class: 'iv-pick' });
  let results = [], hi = 0, timer = null, seq = 0;
  const choose = it => { Object.assign(f, { name: it.name, icon: it.icon || null, priceUsd: it.priceUsd ?? null }); drawItem(); preview(); form.querySelector('.iv-qty')?.focus(); };
  function drawItem() {
    if (f.name) {
      const [top, main] = ivNames(f.name);
      itemBox.replaceChildren(h('div', { class: 'iv-chosen' }, h('span', { class: 'iv-art' }, invPic({ icon: f.icon })),
        h('span', { class: 'iv-nm' }, top ? h('small', {}, top) : null, h('b', {}, main), h('small', {}, f.priceUsd == null ? 'Not on the price list' : `${ivMoney(f.priceUsd)} now`)),
        x ? null : h('button', { type: 'button', class: 'link-btn', onclick: () => { Object.assign(f, { name: '', icon: null, priceUsd: null }); drawItem(); preview(); itemBox.querySelector('input')?.focus(); } }, 'Change')));
      return;
    }
    const list = h('div', { class: 'iv-results' });
    const draw = q => {
      const typed = q.trim();
      const all = [...results, ...(typed.length >= 2 && !results.some(r => r.name.toLowerCase() === typed.toLowerCase()) ? [{ name: typed, icon: null, priceUsd: null, typed: true }] : [])];
      hi = clampIdx(hi, all.length);
      list.replaceChildren(...all.map((it, i) => h('button', { type: 'button', class: `iv-res${i === hi ? ' on' : ''}`, onmousedown: e => e.preventDefault(), onclick: () => choose(it) },
        it.typed ? h('span', { class: 'iv-art' }) : h('span', { class: 'iv-art' }, invPic(it)),
        h('span', { class: 'iv-res-nm' }, it.typed ? `Use “${it.name}” as typed` : it.name),
        it.typed ? null : h('b', {}, it.priceUsd == null ? '' : ivMoney(it.priceUsd)))));
      list.classList.toggle('hidden', !all.length);
      list.all = all;
    };
    const input = h('input', { type: 'text', class: 'iv-q', placeholder: 'Search any CS2 item: AK-47 Redline, Kilowatt Case…', autocomplete: 'off', spellcheck: 'false',
      oninput: e => {
        const q = e.target.value;
        clearTimeout(timer);
        if (q.trim().length < 2) { results = []; draw(q); return; }
        timer = setTimeout(() => {
          const my = ++seq;
          api.investmentSearch(q).then(r => { if (my !== seq) return; results = r || []; hi = 0; draw(input.value); }).catch(() => {});
        }, 160);
      },
      onkeydown: e => {
        const all = list.all || [];
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hi = clampIdx(hi + (e.key === 'ArrowDown' ? 1 : -1), all.length); draw(input.value); list.children[hi]?.scrollIntoView({ block: 'nearest' }); }
        else if (e.key === 'Enter' && all[hi]) { e.preventDefault(); choose(all[hi]); }
      } });
    itemBox.replaceChildren(input, list);
    draw('');
  }
  const clampIdx = (i, n) => (n ? (i + n) % n : 0);

  // ---- the other fields
  const field = (label, ctl, hint, cls = '') => h('label', { class: `iv-field ${cls}` }, h('span', { class: 'iv-lbl' }, label), ctl, hint ? h('small', { class: 'hint' }, hint) : null);
  const text = (key, attrs = {}) => h('input', { type: 'text', value: f[key] ?? '', ...attrs, oninput: e => { f[key] = e.target.value; preview(); } });
  const money = key => text(key, { inputmode: 'decimal', placeholder: '0.00', class: 'iv-money' });
  const date = key => h('input', { type: 'date', value: f[key] || '', max: today, oninput: e => { f[key] = e.target.value; } });
  const soldBox = h('div', { class: 'iv-grid iv-sold' });
  const drawSold = () => {
    soldBox.classList.toggle('hidden', !f.sold);
    soldBox.replaceChildren(
      field('Sold for, each', h('div', { class: 'iv-amt' }, money('sellPrice'), curPick('sellCurrency')), 'What the buyer paid, before your fee'),
      field('Sold on', date('sellDate')));
  };
  const out = h('div', { class: 'iv-preview' });
  function preview() {
    const buy = ivNum(f.buyPrice), qty = Math.round(ivNum(f.qty)), fee = ivNum(f.feePct || 0), sell = ivNum(f.sellPrice);
    if (!(buy >= 0) || !(qty >= 1)) { out.replaceChildren(h('span', { class: 'hint' }, 'Enter what you paid to see the profit.')); return; }
    const c = ivCalc({ qty, buyPrice: buy, buyCurrency: f.buyCurrency, feePct: fee >= 0 && fee <= 100 ? fee : 0, priceUsd: f.priceUsd,
      sold: f.sold && sell >= 0 ? { price: sell, currency: f.sellCurrency } : null });
    const part = (k, v, cls = '') => h('span', { class: cls }, h('small', {}, k), h('b', {}, v));
    out.replaceChildren(...[part('Cost', ivMoney(c.cost)),
      part(f.sold ? 'Sold for' : 'Worth now', ivMoney(c.gross)),
      fee > 0 ? part('After fee', ivMoney(c.net)) : null,
      part('Profit', c.profit == null ? '—' : `${ivMoney(c.profit, { sign: true })}${c.pct != null ? ` · ${ivPct(c.pct)}` : ''}`, c.profit == null ? '' : `trend ${ivTone(c.profit)}`)].filter(Boolean));
  }

  let armed = false;
  const del = x ? h('button', { class: 'btn danger', onclick: e => {
    if (!armed) { armed = true; e.currentTarget.textContent = 'Click again to delete'; return; }
    api.investmentRemove(x.id).then(() => { closeModal(); toast('Investment deleted'); loadInvestments(); }).catch(err => toast(err.message, 'error'));
  } }, 'Delete') : null;
  const save = () => {
    const qty = ivNum(f.qty), buy = ivNum(f.buyPrice), fee = ivNum(f.feePct === '' ? 0 : f.feePct), sell = ivNum(f.sellPrice);
    const bad = !f.name ? 'Pick an item first.' : !(Number.isInteger(qty) && qty >= 1) ? 'The quantity must be a whole number, 1 or more.'
      : !(buy >= 0) ? 'Enter the price you paid per item.' : !(fee >= 0 && fee <= 100) ? 'The fee must be between 0 and 100%.'
        : f.sold && !(sell >= 0) ? 'Enter the price it sold for per item.' : null;
    if (bad) { toast(bad, 'error'); return; }
    const entry = { qty, buyPrice: buy, buyCurrency: f.buyCurrency, buyDate: f.buyDate || null, where: f.where.trim(), note: f.note.trim(), feePct: fee,
      sold: f.sold ? { price: sell, currency: f.sellCurrency, date: f.sellDate || null } : null };
    (x ? api.investmentUpdate(x.id, entry) : api.investmentAdd({ name: f.name, icon: f.icon, ...entry })).then(() => {
      try { localStorage.setItem('investFee', String(fee)); } catch {}
      closeModal();
      toast(x ? 'Investment saved' : 'Added to Investments');
      loadInvestments();
    }).catch(err => toast(err.message, 'error'));
  };

  const where = text('where', { list: 'ivWhere', placeholder: 'Steam Market, Skinport, trade…' });
  const form = h('div', { class: 'iv-form', onkeydown: e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.target.classList.contains('iv-q')) save(); } },
    h('h2', {}, x ? 'Edit investment' : 'Add investment'),
    itemBox,
    h('div', { class: 'iv-grid' },
      field('Quantity', text('qty', { inputmode: 'numeric', class: 'iv-qty' })),
      field('Price paid, each', h('div', { class: 'iv-amt' }, money('buyPrice'), curPick('buyCurrency'))),
      field('Bought on', date('buyDate')),
      field('Where', where, null),
      field('Selling fee', h('div', { class: 'iv-amt' }, text('feePct', { inputmode: 'decimal', class: 'iv-fee' }), h('span', { class: 'muted' }, '%')),
        'The marketplace’s cut when you sell. Steam takes about 13%.', 'wide'),
      field('Note', text('note', { placeholder: 'Optional' }), null, 'wide')),
    h('datalist', { id: 'ivWhere' }, ...IV_WHERE.map(w => h('option', { value: w }))),
    h('div', { class: 'iv-sold-row' }, toggle('Sold', f.sold, v => { f.sold = v; drawSold(); preview(); }, 'Mark this line sold and enter what you got for it')),
    soldBox,
    out,
    h('div', { class: 'actions' }, del, h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: save }, x ? 'Save' : 'Add')));
  drawItem();
  drawSold();
  preview();
  modal(form);
  (f.name ? form.querySelector(x ? '.iv-money' : '.iv-qty') : form.querySelector('.iv-q'))?.focus();
}
