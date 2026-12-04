/* global pickSvg, PICK_ICONS, $, api, state, h, icon, ICONS, toast, spinner, mapName, mapEmblem, fmtDate, fmtDur, clamp, select, openDemo, renderDetail, modal, closeModal, weaponIcon, BUY_COLS, confirmRecord */
'use strict';
// The Highlights page: every highlight of every parsed match in one place, as cards on the right, with
// the filters on the left. Weapons are picked in a copy of the scenarios' buy menu; kill types show the
// marks of CS2's kill feed (lib/themeArt.js killIcon) instead of their names.

state.hl = { items: null, loading: false, error: null, parsed: 0, total: 0, q: '', weapons: new Set(), stars: 0,
  tags: new Set(), maps: new Set(), bannedMaps: new Set(), side: 'all', hsOnly: false, notClipped: false, sort: 'score', limit: 60, queue: new Map() };

const hlRating = hl => clamp(Math.round(hl.score / 25), 1, 5);
const hlTag = tag => tag.type === 'clutch' ? 'Clutch' : tag.label;

// The kill feed's marks: [source, file] per special kill (lib/highlights.js SPECIALS), shown as icons.
const HL_MARKS = {
  headshot: ['kill', 'icon_headshot'], noscope: ['kill', 'noscope'], wallbang: ['kill', 'penetrate'], smoke: ['kill', 'smoke_kill'],
  blind: ['kill', 'blind_kill'], jumpshot: ['kill', 'inairkill'], knife: ['weapon', 'knife'], zeus: ['weapon', 'taser'],
  // CS2's kill feed has no mark for these, so they get our own in the same flat white style.
  flick: ['svg', '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="15" cy="12" r="6"/><path d="M15 3v3M15 18v3M24 12h-3M1 8h6M0 12h4M1 16h6"/></g><circle cx="15" cy="12" r="1.8"/>'],
  fastReaction: ['svg', '<path d="M13.5 1 4 13.5h6.2L8.5 23 20 9.8h-6.6z"/>'],
  lucky: ['svg', '<path fill-rule="evenodd" transform="rotate(-14 6.75 8.25)" d="M3.3 2.5h6.9a2.3 2.3 0 0 1 2.3 2.3v6.9a2.3 2.3 0 0 1-2.3 2.3H3.3A2.3 2.3 0 0 1 1 11.7V4.8a2.3 2.3 0 0 1 2.3-2.3zM2.73 5.72a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0zM7.78 10.78a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0z"/><path fill-rule="evenodd" transform="rotate(8 17 16.5)" d="M13.4 10.5h7.2a2.4 2.4 0 0 1 2.4 2.4v7.2a2.4 2.4 0 0 1-2.4 2.4h-7.2a2.4 2.4 0 0 1-2.4-2.4v-7.2a2.4 2.4 0 0 1 2.4-2.4zM12.68 13.74a1.56 1.56 0 1 0 3.12 0a1.56 1.56 0 1 0-3.12 0zM15.44 16.5a1.56 1.56 0 1 0 3.12 0a1.56 1.56 0 1 0-3.12 0zM18.2 19.26a1.56 1.56 0 1 0 3.12 0a1.56 1.56 0 1 0-3.12 0z"/>'],
  // A collateral as CS2 would draw it: its headshot mark twice, one bullet through both heads.
  collateral: ['kill', 'icon_headshot', 2],
};
const HL_FLAG_KEYS = { 'No-scope': 'noscope', Wallbang: 'wallbang', 'Through smoke': 'smoke', 'While blind': 'blind', Jumpshot: 'jumpshot',
  Flick: 'flick', 'Fast reaction': 'fastReaction', Lucky: 'lucky' };
const HL_FLAG_LABELS = Object.fromEntries(Object.entries(HL_FLAG_KEYS).map(([label, key]) => [key, label]));
const killIconUrls = new Map();
// A kill feed mark with its name as tooltip; the name itself when there's no icon (or no CS2 install).
function hlMark(key, label) {
  const art = HL_MARKS[key];
  if (!art) return h('span', { class: 'hl-mark-text' }, label);
  if (art[0] === 'weapon') return h('span', { class: 'hl-mark', title: label }, weaponIcon(art[1]));
  if (art[0] === 'svg') return h('span', { class: 'hl-mark', title: label }, icon(art[1],`class="hl-mark-img" fill="currentColor" role="img" aria-label="${label}"`));
  const el = h('span', { class: `hl-mark${art[2] > 1 ? ' hl-mark-multi' : ''}`, title: label });
  const imgs = Array.from({ length: art[2] || 1 }, (_, i) => h('img', { class: 'hl-mark-img', alt: i ? '' : label }));
  if (!killIconUrls.has(art[1])) killIconUrls.set(art[1], api.artKillIcon(art[1]).then(f => (f ? api.fileUrl(f) : null)).catch(() => null));
  killIconUrls.get(art[1]).then(u => { if (u) imgs.forEach(img => { img.src = u; }); else el.replaceWith(h('span', { class: 'hl-mark-text' }, label)); });
  el.append(...imgs);
  return el;
}
// Short words next to the kill-type icons in the filter, so the icon is never the only cue.
const HL_CHIP_WORDS = { noscope: 'No-scope', wallbang: 'Wallbang', smoke: 'Smoke', blind: 'Blind', jumpshot: 'Jump', knife: 'Knife', zeus: 'Zeus',
  flick: 'Flick', fastReaction: 'Fast', lucky: 'Lucky', collateral: 'Collateral' };
const tagMark = t => hlMark(t.type === 'special' ? t.key : null, t.label);
// One kill as CS2's kill feed draws it: blind mark, gun, jump/no-scope/wallbang/smoke, headshot, then our own marks.
const FEED_MID = ['jumpshot', 'noscope', 'wallbang', 'smoke'], FEED_OWN = ['flick', 'fastReaction', 'lucky'];
function killFeedParts(k) {
  const has = new Set((k.flags || []).map(f => HL_FLAG_KEYS[f]).filter(Boolean));
  const mark = key => (has.has(key) ? hlMark(key, HL_FLAG_LABELS[key]) : null);
  // Knife and Zeus kills need no mark: the gun icon already is the knife or the taser.
  return { before: [mark('blind')], after: [...FEED_MID.map(mark), k.headshot ? hlMark('headshot', 'Headshot') : null, ...FEED_OWN.map(mark)] };
}

async function loadHighlights() {
  const st = state.hl;
  if (st.loading) return;
  const who = state.who, request = st.request = (st.request || 0) + 1;
  st.who = who;
  st.loading = true;
  st.error = null;
  renderHighlights(false);
  try {
    const data = await api.allHighlights(who || undefined);
    if (st.request !== request) return;
    st.items = data.items;
    // Refresh queued metadata without losing selections hidden by filters or removed matches.
    for (const item of st.items) if (st.queue.has(hlQueueKey(item))) st.queue.set(hlQueueKey(item), item);
    st.parsed = data.parsed;
    st.total = data.total;
    $('#hlCount').textContent = String(st.items.length);
  } catch (e) { if (st.request === request) st.error = e.message; }
  finally { if (st.request !== request) return; st.loading = false; if (state.view === 'highlights') renderHighlights(false); }
}

// Match clipsOf's demo/round/player identity without changing the match currently open.
function hlClipKey(demo, round, player) { return JSON.stringify([demo, round, player]); }
function hlClipKeys() {
  const keys = new Set();
  for (const c of state.clips || []) {
    if (c.kind !== 'clip') continue;
    keys.add(hlClipKey(c.demoId ? `id:${c.demoId}` : `file:${c.demo}`, c.round, c.steamid ? `id:${c.steamid}` : `name:${c.player}`));
  }
  return keys;
}
function hlIsClipped(item, keys) {
  const demos = [`id:${item.demo.id}`, `file:${item.demo.path.split(/[\\/]/).pop()}`];
  const players = [`id:${item.player.steamid}`, `name:${item.player.name}`];
  return demos.some(d => players.some(p => keys.has(hlClipKey(d, item.highlight.round, p))));
}

async function openHighlight(item) {
  const demo = state.demos.find(d => d.id === item.demo.id);
  if (!demo) return toast('This match is no longer in your demo folders. Refresh your matches.', 'error');
  await openDemo(demo, undefined, 'highlights');
  // A user may have navigated to a different match while analysis was running.
  if (state.view !== 'matches' || state.demo?.id !== demo.id || state.tab !== 'highlights') return;
  if (!state.analysis) return;
  if (state.analysis.player?.steamid !== item.player.steamid) {
    await openDemo(demo, item.player.steamid, 'highlights');
    if (state.view !== 'matches' || state.demo?.id !== demo.id || state.tab !== 'highlights' || !state.analysis) return;
  }
  const index = (state.analysis.highlights || []).findIndex(hl => hl.id === item.highlight.id);
  if (index < 0) return toast('This highlight changed. Refresh Highlights to see the current results.');
  state.selected.clear();
  state.selected.add(item.highlight.id);
  renderDetail();
  $('#detail').querySelectorAll('.hl')[index]?.scrollIntoView({ block: 'center' });
}

// The buy menu's guns (scenarios.js BUY_COLS) as weapon filters: fire kills are all 'inferno' in demos.
const HL_BUY_SKIP = new Set(['kevlar', 'assaultsuit', 'defuser', 'flashbang', 'decoy', 'incgrenade']);
const hlBuyCols = () => BUY_COLS.map(([name, , items]) => [name, items.filter(([k]) => !HL_BUY_SKIP.has(k))
  .map(([k, label]) => (k === 'molotov' ? ['inferno', 'Molotov / Incendiary', 'molotov'] : [k, label, k]))]);
const hlCodes = hl => new Set((hl.kills || []).map(k => k.code).filter(Boolean));

function weaponBuyMenu({ picked, counts, unit, subtitle, onDone, onChange = () => {} }) {
  const root = h('div', { class: 'buy hl-buy', tabindex: '-1' });
  const done = () => closeModal(onDone);
  const paint = () => {
    const scrolls = [...root.querySelectorAll('.buy-scroll')].map(el => el.scrollTop);
    root.replaceChildren(
      h('div', { class: 'buy-cols' }, ...hlBuyCols().map(([name, items], ci) => h('section', { class: 'buy-col' },
        h('h3', {}, h('span', { class: 'buy-col-n' }, ci + 1), name),
        h('div', { class: 'buy-scroll', role: 'group', 'aria-label': name }, ...items.map(([k, label, art], ri) => {
          const n = counts.get(k) || 0, on = picked.has(k);
          return h('button', { class: 'buy-item' + (on ? ' owned' : '') + (n ? '' : ' off'), 'aria-pressed': String(on), 'aria-disabled': String(!n && !on),
            title: n ? label : `No ${unit}s with the ${label}`,
            onclick: () => { if (!n && !on) return; on ? picked.delete(k) : picked.add(k); onChange(); paint(); } },
          h('span', { class: 'buy-slot' }, ri + 1), h('span', { class: 'buy-name' }, label), weaponIcon(art),
          h('span', { class: 'buy-price' }, n ? `${n} ${unit}${n > 1 ? 's' : ''}` : '—'));
        }))))),
      h('footer', { class: 'buy-foot' },
        h('span', { class: 'buy-picked' }, picked.size ? `${picked.size} picked` : 'Any weapon'),
        h('span', { class: 'buy-hint' }, subtitle),
        h('span', { class: 'spacer' }),
        h('button', { class: 'buy-btn', disabled: !picked.size, onclick: () => { picked.clear(); paint(); } }, 'Clear'),
        h('button', { class: 'buy-btn go', onclick: done }, h('kbd', {}, 'Enter'), 'Done')));
    root.querySelectorAll('.buy-scroll').forEach((el, i) => { el.scrollTop = scrolls[i] || 0; });
  };
  root.addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); done(); } });
  paint();
  modal(root, { wide: true, onClose: onDone }).classList.add('buy-modal');
  root.focus();
}

function hlWeaponMenu() {
  const st = state.hl, counts = new Map();
  for (const { highlight } of st.items || []) for (const c of hlCodes(highlight)) counts.set(c, (counts.get(c) || 0) + 1);
  weaponBuyMenu({ picked: st.weapons, counts, unit: 'highlight',
    subtitle: 'Shows highlights with a kill from any picked weapon',
    onChange: () => { st.limit = 60; }, onDone: () => renderHighlights(false) });
}

function weaponBuyButton(weapons, onclick) {
  const picked = [...weapons];
  const catalog = new Map(hlBuyCols().flatMap(([, items]) => items.map(([code, label, art]) => [code, { label, art }])));
  const selected = picked.map(code => catalog.get(code) || { label: code, art: code });
  const summary = selected.length ? selected.map(w => w.label).join(', ') : 'Any weapon';
  return h('button', { class: `hl-weapons-btn ${picked.length ? 'set' : ''}`, type: 'button', onclick,
    title: selected.length ? `Change weapons: ${summary}` : 'Choose weapons',
    'aria-label': `Filter by weapon: ${summary}`, 'aria-haspopup': 'dialog' },
    selected.length ? h('span', { class: `hl-weapons-picked ${selected.length === 1 ? 'single' : ''}` },
      ...selected.slice(0, 3).map(w => h('span', { class: 'hl-weapons-art', title: w.label, 'aria-hidden': 'true' }, weaponIcon(w.art))),
      selected.length === 1 ? h('span', { class: 'hl-weapons-name' }, selected[0].label) : null,
      selected.length > 3 ? h('small', { class: 'hl-weapons-more' }, `+${selected.length - 3}`) : null)
      : h('span', { class: 'hl-weapons-empty' },
        icon('<path d="M4 7h16M7 12h10M10 17h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>', 'aria-hidden="true"'),
        'Any weapon'),
    icon('<path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>', 'class="hl-weapons-chevron" aria-hidden="true"'));
}

const hlQueueKey = item => JSON.stringify([item.demo.id, item.player.steamid, item.highlight.id]);
function hlToggleQueue(item) {
  const queue = state.hl.queue, key = hlQueueKey(item);
  queue.has(key) ? queue.delete(key) : queue.set(key, item);
  renderHighlights(false);
}

function hlRecordQueue() {
  if (state.recording || state.recordStarting || !state.hl.queue.size) return;
  const queued = [...state.hl.queue.values()];
  const byHighlight = new Map(queued.map(item => [item.highlight, item]));
  const clipped = hlClipKeys();
  confirmRecord(queued.map(item => item.highlight), {
    demoCount: new Set(queued.map(item => item.demo.id)).size,
    isClipped: hl => hlIsClipped(byHighlight.get(hl), clipped),
    itemsFor: hls => hls.map(hl => {
      const item = byHighlight.get(hl);
      return { demoPath: item.demo.path, highlightId: hl.id, steamid: item.player.steamid };
    }),
    onStarted: hls => {
      for (const hl of hls) state.hl.queue.delete(hlQueueKey(byHighlight.get(hl)));
      if (state.view === 'highlights') renderHighlights(false);
    },
  });
}

function hlQueueBar() {
  const queued = [...state.hl.queue.values()];
  const matches = new Set(queued.map(item => item.demo.id)).size;
  return h('div', { class: 'hl-queue' },
    h('details', { class: 'hl-queue-list', open: state.hl.queueOpen,
      ontoggle: e => { state.hl.queueOpen = e.currentTarget.open; } },
      h('summary', {}, `Clip queue · ${queued.length} clip${queued.length === 1 ? '' : 's'}`, queued.length ? ` from ${matches} match${matches === 1 ? '' : 'es'}` : ''),
      queued.length ? h('div', { class: 'hl-queue-items' }, ...queued.map(item => h('div', { class: 'hl-queue-row' },
        mapEmblem(item.map, 'hl-map-emblem'),
        h('span', {}, `${mapName(item.map)} · R${item.highlight.round} · ${item.player.name}`,
          h('small', {}, item.demo.customName || item.demo.name)),
        h('button', { class: 'icon-btn', type: 'button', title: 'Remove from queue', 'aria-label': `Remove ${mapName(item.map)} round ${item.highlight.round} from queue`,
          onclick: () => hlToggleQueue(item) }, icon(ICONS.x))))) : null),
    !queued.length ? h('span', { class: 'hl-queue-hint' }, 'Click highlights to add clips') : null,
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn', type: 'button', disabled: !queued.length,
      onclick: () => { state.hl.queue.clear(); renderHighlights(false); } }, 'Clear queue'),
    h('button', { class: `btn ${queued.length ? 'primary' : ''}`, type: 'button', disabled: !queued.length || !!state.recording || !!state.recordStarting,
      onclick: hlRecordQueue }, icon(ICONS.rec), `Record queue (${queued.length})`));
}

function hlCard(item) {
  const hl = item.highlight, kills = hl.kills || [], rating = hlRating(hl), queued = state.hl.queue.has(hlQueueKey(item));
  const words = hl.tags.filter(t => t.type !== 'special' || !HL_MARKS[t.key]), marks = hl.tags.filter(t => t.type === 'special' && HL_MARKS[t.key]);
  return h('article', { class: `dcard hl-card ${queued ? 'queued' : ''}` },
    h('button', { class: 'hl-card-pick', type: 'button', title: queued ? 'Remove from clip queue' : 'Add to clip queue',
      'aria-pressed': String(queued), 'aria-label': `${queued ? 'Remove from' : 'Add to'} clip queue: ${mapName(item.map)}, round ${hl.round}, ${item.player.name}`,
      onclick: () => hlToggleQueue(item) },
    h('div', { class: 'hl-card-head' }, mapEmblem(item.map, 'hl-card-emblem'),
      h('div', { class: 'hl-card-when' },
        h('div', { class: 'hl-card-map' }, h('b', {}, mapName(item.map)), sideTag(hl.side), h('span', {}, `Round ${hl.round}`)),
        h('div', { class: 'hl-card-date' }, fmtDate(item.demo.date)),
        item.demo.customName ? h('div', { class: 'hl-card-file' }, item.demo.customName) : null),
      h('span', { class: 'hl-card-stars', title: `${rating} star${rating > 1 ? 's' : ''}` }, starRow(rating))),
    h('div', { class: 'hl-card-tags' }, ...words.map(t => h('b', { title: tagTitle(t, kills.length) }, tagLabel(t, kills.length))), ...marks.map(tagMark)),
    h('div', { class: 'hl-feed' }, ...kills.map(k => { const f = killFeedParts(k); return h('div', { class: 'hl-feed-row' },
      ...f.before,
      h('span', { class: 'hl-feed-gun', title: k.weapon }, weaponIcon(k.code || 'knife')),
      ...f.after,
      h('span', { class: `hl-feed-victim side-${hl.side === 'T' ? 'CT' : 'T'}` }, k.victim)); })),
    h('div', { class: 'hl-card-stats' }, `${kills.length} kill${kills.length === 1 ? '' : 's'} · ${fmtDur(hl.duration)}`)),
    h('div', { class: 'hl-card-foot' },
      h('button', { class: `hl-queue-status ${queued ? 'on' : ''}`, type: 'button', 'aria-pressed': String(queued),
        onclick: () => hlToggleQueue(item) }, queued ? icon(ICONS.check) : icon(PLUS), queued ? 'Queued' : 'Add to queue'),
      h('button', { class: 'hl-open', type: 'button', onclick: e => { e.stopPropagation(); openHighlight(item); } }, 'Match page →')));
}

function renderHighlights(check = true) {
  const st = state.hl, view = $('#view-highlights');
  if (st.who !== state.who) { st.request = (st.request || 0) + 1; st.loading = false; st.items = null; st.who = state.who; check = true; }
  // Each visit reads the list again (new demos, player or detection rules); internal renders never fetch.
  if (check && !st.loading) { loadHighlights(); return; }
  const change = patch => { Object.assign(st, patch); st.limit = 60; renderHighlights(false); };
  const all = st.items || [], tags = new Map(), mapCounts = new Map();
  for (const item of all) {
    for (const t of new Map(item.highlight.tags.map(t => [hlTag(t), t])).values()) {
      const e = tags.get(hlTag(t)) || tags.set(hlTag(t), { tag: t, n: 0 }).get(hlTag(t));
      e.n++;
    }
    mapCounts.set(item.map, (mapCounts.get(item.map) || 0) + 1);
  }
  const clipped = st.notClipped ? hlClipKeys() : null, q = st.q.trim().toLowerCase();
  let items = all.filter(item => {
    const hl = item.highlight, kills = hl.kills || [];
    if (st.bannedMaps.has(item.map) || st.maps.size && !st.maps.has(item.map)) return false;
    if (st.side !== 'all' && st.side !== hl.side) return false;
    if (st.weapons.size && ![...hlCodes(hl)].some(c => st.weapons.has(c))) return false;
    if (st.tags.size && !hl.tags.some(t => st.tags.has(hlTag(t)))) return false;
    if (st.hsOnly && (!kills.length || !kills.every(k => k.headshot))) return false;
    if (clipped && hlIsClipped(item, clipped)) return false;
    return !q || [item.demo.name, item.demo.customName, item.map, mapName(item.map), hl.title,
      ...(hl.weapons || []), ...hl.tags.map(t => t.label), ...kills.flatMap(k => [k.victim, k.weapon])].join(' ').toLowerCase().includes(q);
  });
  const counts = [0, 0, 0, 0, 0, 0];
  for (const item of items) counts[hlRating(item.highlight)]++;
  if (st.stars) items = items.filter(item => hlRating(item.highlight) === st.stars);
  items.sort((a, b) => st.sort === 'date' ? new Date(b.demo.date) - new Date(a.demo.date) || b.highlight.score - a.highlight.score
    : b.highlight.score - a.highlight.score || new Date(b.demo.date) - new Date(a.demo.date));

  const group = (label, ...body) => h('section', { class: 'hl-group' }, h('h4', {}, label), ...body);
  const search = h('input', { id: 'hlSearch', type: 'search', value: st.q, placeholder: 'Victim, weapon, map, match…',
    'aria-label': 'Search highlights', oninput: e => {
      const start = e.target.selectionStart, end = e.target.selectionEnd;
      change({ q: e.target.value });
      const input = $('#hlSearch'); input.focus(); input.setSelectionRange(start, end);
    } });
  const picker = h('div', { class: `clip-stars-pick ${st.stars ? 'set' : ''}`, role: 'group', 'aria-label': 'Exact star rating' },
    ...[5, 4, 3, 2, 1].map(n => h('button', { type: 'button', class: n === st.stars ? 'on' : '', 'aria-pressed': String(st.stars === n),
      title: `${n}-star highlights (${counts[n]}). Click again to clear.`, 'aria-label': `${n} stars, ${counts[n]} highlights`,
      onclick: () => change({ stars: st.stars === n ? 0 : n }) }, `${n}★`, h('small', {}, counts[n]))));
  const weaponsBtn = weaponBuyButton(st.weapons, hlWeaponMenu);
  const tagChips = h('div', { class: 'hl-chips', title: 'Shows highlights with any picked kill type' },
    ...[...tags.values()].sort((a, b) => b.n - a.n).map(({ tag, n }) => {
      const key = hlTag(tag), on = st.tags.has(key);
      return h('button', { class: `hl-chip ${on ? 'on' : ''}`, type: 'button', 'aria-pressed': String(on), title: key,
        onclick: () => { on ? st.tags.delete(key) : st.tags.add(key); change({}); } },
      tag.type === 'clutch' ? h('span', { class: 'hl-mark-text' }, 'Clutch') : tagMark(tag),
      tag.type === 'special' && HL_CHIP_WORDS[tag.key] ? h('span', { class: 'hl-chip-word' }, HL_CHIP_WORDS[tag.key]) : null, h('small', {}, n));
    }));
  const maps = [...mapCounts].sort((a, b) => b[1] - a[1] || mapName(a[0]).localeCompare(mapName(b[0])));
  const cycleMap = m => {
    if (st.maps.has(m)) { st.maps.delete(m); st.bannedMaps.add(m); }
    else if (st.bannedMaps.has(m)) st.bannedMaps.delete(m);
    else st.maps.add(m);
    change({});
  };
  const mapList = h('div', { class: 'hl-maps' },
    h('button', { class: `hl-map ${!st.maps.size && !st.bannedMaps.size ? 'on' : ''}`, type: 'button',
      onclick: () => change({ maps: new Set(), bannedMaps: new Set() }) }, h('span', { class: 'hl-map-all' }), 'All maps', h('small', {}, all.length)),
    ...maps.map(([m, n]) => {
      const selected = st.maps.has(m), banned = st.bannedMaps.has(m);
      const status = selected ? 'Selected' : banned ? 'Banned' : 'Any';
      return h('button', { class: `hl-map ${selected ? 'on' : banned ? 'banned' : ''}`, type: 'button',
        'aria-label': `${mapName(m)}: ${status}. Click to ${selected ? 'ban' : banned ? 'reset' : 'select'}.`,
        title: `${status} · Click to ${selected ? 'ban' : banned ? 'reset' : 'select'}`, onclick: () => cycleMap(m) },
      mapEmblem(m, 'hl-map-emblem'), h('span', { class: 'hl-map-name' }, mapName(m)),
      selected || banned ? h('span', { class: 'hl-map-status', 'aria-hidden': 'true' }, selected ? '✓' : '⊘') : null, h('small', {}, n));
    }));
  const sideEmblem = team => h('img', { class: 'hl-team-emblem', src: `img/team-${team.toLowerCase()}.png`, alt: '', 'aria-hidden': 'true' });
  const sides = h('div', { class: 'hl-seg', role: 'group', 'aria-label': 'Team filter' },
    ...[['all', 'Both', 'Both teams'], ['T', 'T', 'Terrorists'], ['CT', 'CT', 'Counter-Terrorists']].map(([v, l, label]) =>
      h('button', { class: `${st.side === v ? 'on' : ''} ${v !== 'all' ? `side-${v}` : ''}`, type: 'button',
        title: label, 'aria-label': label, 'aria-pressed': String(st.side === v), onclick: () => change({ side: v }) },
      v === 'all' ? h('span', { class: 'hl-team-pair', 'aria-hidden': 'true' }, sideEmblem('T'), sideEmblem('CT')) : sideEmblem(v))));
  const toggle = (key, label, mark) => h('button', { class: `hl-chip hl-icon-toggle ${st[key] ? 'on' : ''}`, type: 'button',
    'aria-label': label, 'aria-pressed': String(st[key]), title: label,
    onclick: () => change({ [key]: !st[key] }) }, mark);
  const active = q || st.weapons.size || st.tags.size || st.stars || st.maps.size || st.bannedMaps.size || st.side !== 'all' || st.hsOnly || st.notClipped;
  const side = h('aside', { class: 'hl-side' },
    search,
    group('Rating', picker),
    group('Weapon', weaponsBtn),
    tags.size ? group('Kill type', tagChips) : null,
    group('Side', sides),
    group('Kills', h('div', { class: 'hl-chips' },
      toggle('hsOnly', 'Headshots only', hlMark('headshot', 'Headshots only')),
      toggle('notClipped', 'Not clipped yet', icon(ICONS.film + '<path d="M2 2l20 20" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>', 'aria-hidden="true"')))),
    maps.length ? group('Map', mapList) : null,
    active ? h('button', { class: 'link-btn hl-clear', onclick: () => change({ q: '', weapons: new Set(), stars: 0, tags: new Set(), maps: new Set(), bannedMaps: new Set(), side: 'all', hsOnly: false, notClipped: false }) }, 'Clear filters') : null);

  const body = st.loading && !st.items ? h('div', { class: 'empty' }, spinner(28), h('h2', {}, 'Loading highlights…'))
    : !all.length ? h('div', { class: 'empty' }, h('h2', {}, st.parsed < st.total ? 'Matches are still being parsed' : 'No highlights yet'),
      h('div', {}, st.parsed < st.total ? 'Refresh as parsing progresses to see new highlights.' : 'Highlights from parsed matches appear here. Check your match folders and highlight rules in Settings.'))
      : !items.length ? h('div', { class: 'empty' }, h('h2', {}, 'No highlights match'), h('div', {}, 'Try clearing a filter or searching for another victim, weapon or map.'))
        : h('div', { class: 'hl-grid' }, ...items.slice(0, st.limit).map(hlCard));
  view.replaceChildren(h('div', { class: 'page hl-page' }, side,
    h('div', { class: 'hl-main' },
      h('div', { class: 'page-head' }, h('h2', {}, 'Highlights'), playerMenu(), h('span', { class: 'hl-summary', 'aria-live': 'polite' }, `${items.length} of ${all.length}`),
        h('span', { class: 'spacer' }), select(st.sort, [['score', 'Best rated', () => pickSvg(PICK_ICONS.sort)], ['date', 'Newest match', () => pickSvg(PICK_ICONS.calendar)]], sort => change({ sort }), { seg: true, title: 'Sort highlights' }),
        h('button', { class: 'btn', disabled: st.loading, onclick: () => loadHighlights() }, st.loading ? spinner(14) : icon('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" fill="none" stroke="currentColor" stroke-width="2"/>'), 'Refresh')),
      st.parsed < st.total ? h('div', { class: 'hl-progress', role: 'status' }, `${st.parsed} of ${st.total} matches parsed · Refresh to include newly parsed matches.`) : null,
      st.error ? h('div', { class: 'hl-error', role: 'alert' }, `Could not load highlights: ${st.error}`, h('button', { class: 'link-btn', onclick: () => loadHighlights() }, 'Try again')) : null,
      hlQueueBar(),
      body,
      items.length > st.limit ? h('button', { class: 'link-btn hl-more', onclick: () => { st.limit += 60; renderHighlights(false); } }, `Show more (${items.length - st.limit} remaining)`) : null)));
}
