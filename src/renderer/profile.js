/* global h, card, kv, big, icon, ICONS, pct, fmtNum, fmtDate, mapName, mapIconUrl, artImg, state, api, modal, closeModal, toast, clamp,
   rerender, copyText, spinner, UI_LOCALE, OverviewModules, weaponIcon, drawCrosshair, crosshairKey, shownProfile, ratingClass, avatar, selectPlayer */
// The player card modules of the Overview (Ranks, Crosshair, Party size, Utility rating) and the helpers the
// Compare page shares with them (rank badges, utility ratings).

// icon() always uses a 24x24 viewBox; these need their own.
const ico = (d, vb = '0 0 24 24') => { const s = document.createElement('span'); s.innerHTML = `<svg viewBox="${vb}" aria-hidden="true">${d}</svg>`; return s.firstChild; };

// ---------- Ranks ----------
// rankType from the demos: 11 Premier (CS Rating), 12 Competitive (skill group, per map), 7 Wingman (skill group).
const SKILL_GROUPS = ['Unranked', 'Silver I', 'Silver II', 'Silver III', 'Silver IV', 'Silver Elite', 'Silver Elite Master',
  'Gold Nova I', 'Gold Nova II', 'Gold Nova III', 'Gold Nova Master', 'Master Guardian I', 'Master Guardian II', 'Master Guardian Elite',
  'Distinguished Master Guardian', 'Legendary Eagle', 'Legendary Eagle Master', 'Supreme Master First Class', 'Global Elite'];
const SKILL_SHORT = ['—', 'S I', 'S II', 'S III', 'S IV', 'SE', 'SEM', 'GN I', 'GN II', 'GN III', 'GNM', 'MG I', 'MG II', 'MGE', 'DMG', 'LE', 'LEM', 'SMFC', 'GE'];
const PREMIER_TIERS = [[30000, '#ffd700'], [25000, '#eb4b4b'], [20000, '#d32ce6'], [15000, '#8847ff'], [10000, '#4b69ff'], [5000, '#5e98d9'], [0, '#b0c3d9']];
const premierColor = r => PREMIER_TIERS.find(([min]) => r >= min)[1];
const skillTier = g => (g >= 18 ? 'ge' : g >= 15 ? 'eagle' : g >= 11 ? 'mg' : g >= 7 ? 'nova' : 'silver');
const FACEIT_COLORS = ['#eeeeee', '#eeeeee', '#1ce400', '#1ce400', '#ffc800', '#ffc800', '#ffc800', '#ffc800', '#ff6309', '#ff6309', '#fe1f00'];

// CS2's Premier plate: a slanted plate in the tier colour, stripes on the left, the rating in italics.
function premierBadge(r, { small = false, title } = {}) {
  if (!r) return h('span', { class: 'rank-none', title: title || 'No CS Rating in these demos' }, '—');
  const [k, rest] = [Math.floor(r / 1000), String(r % 1000).padStart(3, '0')];
  return h('span', { class: `prem-badge${small ? ' sm' : ''}`, style: { '--pc': premierColor(r) }, title: title || `CS Rating ${fmtNum(r)}` },
    h('i', { class: 'prem-stripes', 'aria-hidden': 'true' }), h('b', {}, k ? [`${k},`, h('small', {}, rest)] : rest));
}
// Skill groups: a chevron badge in the group's colour family and the short name.
function skillBadge(g, { title } = {}) {
  if (!g) return h('span', { class: 'rank-none', title: title || 'Unranked' }, '—');
  const n = g >= 15 ? 0 : g >= 11 ? (g - 10) : g >= 7 ? (g - 6) : Math.min(g, 4);
  const chevrons = Array.from({ length: Math.max(1, Math.min(4, n)) }, (_, i) => `<path d="M3 ${12 - i * 3.2}l7-3.6 7 3.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>`).join('');
  const art = g >= 15 ? '<path d="M10 3l2.1 4.6 5 .5-3.8 3.3 1.1 4.9L10 13.8l-4.4 2.5 1.1-4.9L2.9 8.1l5-.5z" fill="currentColor"/>' : chevrons;
  return h('span', { class: `skill-badge sk-${skillTier(g)}`, title: title || SKILL_GROUPS[g] },
    ico(art, '0 0 20 18'), h('b', {}, SKILL_SHORT[g]));
}
// FACEIT: the level gauge (an arc filled by level) with the number in the middle.
function faceitBadge(level, { title } = {}) {
  if (!level) return h('span', { class: 'rank-none', title: title || 'No FACEIT level' }, '—');
  const c = FACEIT_COLORS[level] || '#fff', frac = level / 10, r = 9, len = 2 * Math.PI * r * 0.8;
  const svg = `<circle cx="12" cy="12" r="${r}" fill="none" stroke="#ffffff22" stroke-width="2.6" stroke-dasharray="${len} 100" transform="rotate(126 12 12)" stroke-linecap="round"/>`
    + `<circle cx="12" cy="12" r="${r}" fill="none" stroke="${c}" stroke-width="2.6" stroke-dasharray="${len * frac} 100" transform="rotate(126 12 12)" stroke-linecap="round"/>`
    + `<text x="12" y="16" text-anchor="middle" font-size="10" font-weight="800" fill="${c}">${level}</text>`;
  return h('span', { class: 'faceit-badge', title: title || `FACEIT level ${level}` }, ico(svg, '0 0 24 24'));
}

// Everything the demos tell about a player's ranks, oldest first.
function rankData(p) {
  const out = { premier: [], competitive: [], wingman: [] };
  for (const m of [...(p?.matches || [])].sort((a, b) => a.date - b.date)) {
    const x = m.meta;
    if (!x || !x.rank) continue;
    // Premier: the rating after the match is the one CS2 promised for that result.
    const after = x.rankType === 11 ? (m.result === 'W' ? x.ifWin : m.result === 'L' ? x.ifLoss : 0) || x.rank : x.rank;
    const row = { date: m.date, map: m.map, rank: x.rank, after, result: m.result, id: m.id, wins: x.wins };
    if (x.rankType === 11) out.premier.push(row);
    else if (x.rankType === 12) out.competitive.push(row);
    else if (x.rankType === 7) out.wingman.push(row);
  }
  const best = rows => rows.reduce((b, r) => Math.max(b, r.rank, r.after || 0), 0);
  const last = rows => rows[rows.length - 1] || null;
  const byMap = rows => {
    const maps = new Map();
    for (const r of rows) { const e = maps.get(r.map) || { map: r.map, current: 0, best: 0, n: 0, date: 0 }; e.current = r.rank; e.best = Math.max(e.best, r.rank); e.n++; e.date = r.date; maps.set(r.map, e); }
    return [...maps.values()].sort((a, b) => b.date - a.date);
  };
  return {
    premier: { rows: out.premier, current: last(out.premier)?.after || 0, best: best(out.premier), last: last(out.premier) },
    competitive: { rows: out.competitive, current: last(out.competitive)?.rank || 0, best: best(out.competitive), last: last(out.competitive), maps: byMap(out.competitive) },
    wingman: { rows: out.wingman, current: last(out.wingman)?.rank || 0, best: best(out.wingman), last: last(out.wingman), maps: byMap(out.wingman) },
  };
}

// FACEIT level of the shown player when it's you (signed-in account or the nickname typed here).
state.faceitInfo = null;
function faceitInfo(refresh = false, nickname) {
  if (state.faceitInfo && !refresh) return state.faceitInfo;
  state.faceitInfo = { ...(state.faceitInfo || {}), loading: true };
  api.faceitPlayer(nickname).then(v => { state.faceitInfo = { ...v, loading: false }; }, e => { state.faceitInfo = { loading: false, error: e.message, nickname: nickname || state.faceitInfo?.nickname || '' }; })
    .finally(() => { if (state.view === 'overview' || state.view === 'compare') rerender(); });
  return state.faceitInfo;
}
function editFaceitName() {
  const cur = state.faceitInfo?.nickname || '';
  const input = h('input', { type: 'text', class: 'faceit-input', value: cur, placeholder: 'FACEIT nickname', spellcheck: 'false', maxlength: '40' });
  const save = () => { faceitInfo(true, input.value.trim()); closeModal(); };
  input.onkeydown = e => { if (e.key === 'Enter') save(); };
  modal(h('div', {}, h('h2', {}, 'Your FACEIT account'),
    h('p', {}, 'Your level and Elo are read from your public FACEIT profile. Signing in to FACEIT on the Downloads page fills this in for you.'),
    input, h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save'))));
  setTimeout(() => input.focus(), 30);
}

function ranksCard({ list }) {
  const p = shownProfile();
  const mine = !state.who;
  const d = rankData(p);
  const fi = mine ? faceitInfo() : null;
  const compTitle = (x, what) => (x.last ? `${SKILL_GROUPS[x.current]} on ${mapName(x.last.map)}, ${fmtDate(x.last.date)} · ${x.maps.length} map${x.maps.length === 1 ? '' : 's'} ranked\n${what}` : what);
  const fiPlayer = fi?.player;
  const faceitCells = !mine ? [h('span', { class: 'rank-none' }, '—'), h('span', { class: 'rank-none' }, '—')]
    : fi?.loading && !fiPlayer ? [spinner(14), h('span')]
    : fiPlayer ? [h('button', { class: 'rank-cell-btn', onclick: editFaceitName, title: `${fiPlayer.nickname} · change the FACEIT account` }, faceitBadge(fiPlayer.level), h('span', { class: 'faceit-elo' }, fmtNum(fiPlayer.elo), h('small', {}, ' Elo'))),
      h('span', { class: 'rank-sub', title: 'FACEIT only shows the current level' }, fiPlayer.nickname)]
    : [h('button', { class: 'link-btn', onclick: editFaceitName, title: fi?.error || '' }, fi?.nickname ? 'Not found · change' : 'Add FACEIT'), h('span')];
  const row = (label, iconEl, cur, best, extra = {}) => h('div', { class: 'rank-row', title: extra.title || '' },
    h('span', { class: 'rank-platform' }, iconEl, label, extra.note ? h('small', {}, extra.note) : null), h('span', { class: 'rank-cell' }, cur), h('span', { class: 'rank-cell' }, best));
  const pIcon = h('span', { class: 'rank-ico prem' }, ico('<path d="M4 18 9 6h3L7 18zm6 0 5-12h3l-5 12z" fill="currentColor"/>', '0 0 22 24'));
  const cIcon = h('span', { class: 'rank-ico comp' }, ico('<path d="M12 3 4 7v5c0 4 3.4 7.4 8 9 4.6-1.6 8-5 8-9V7z" fill="none" stroke="currentColor" stroke-width="2"/>', '0 0 24 24'));
  const wIcon = h('span', { class: 'rank-ico wing' }, ico('<circle cx="8" cy="9" r="3" fill="currentColor"/><circle cx="16" cy="9" r="3" fill="currentColor"/><path d="M3 20c0-3 2.2-5 5-5s5 2 5 5M11 20c0-3 2.2-5 5-5s5 2 5 5" fill="none" stroke="currentColor" stroke-width="2"/>', '0 0 24 24'));
  const fIcon = h('span', { class: 'rank-ico faceit' }, ico('<path d="M21 3 9.5 9.2 3 9.4 8.3 12l-3 9L21 3z" fill="currentColor"/>', '0 0 24 24'));
  const premTip = d.premier.last ? `Last Premier match ${fmtDate(d.premier.last.date)}: ${fmtNum(d.premier.last.rank)} before it, ${fmtNum(d.premier.current)} after (${d.premier.last.result === 'W' ? 'won' : d.premier.last.result === 'L' ? 'lost' : 'tied'})` : 'No Premier match in your demos';
  const any = d.premier.rows.length || d.competitive.rows.length || d.wingman.rows.length;
  return card('Ranks', [h('div', { class: 'rank-table' },
    h('div', { class: 'rank-row rank-head' }, h('span', {}, 'Platform'), h('span', {}, 'Current'), h('span', {}, 'Best')),
    row('Premier', pIcon, premierBadge(d.premier.current, { title: premTip }), premierBadge(d.premier.best, { title: 'Highest CS Rating in your demos' }), { note: d.premier.rows.length ? `${d.premier.rows.length} matches` : '' }),
    row('Competitive', cIcon, skillBadge(d.competitive.current, { title: compTitle(d.competitive, 'Latest map rank') }), skillBadge(d.competitive.best, { title: 'Best map rank in your demos' }),
      { note: d.competitive.maps.length ? `${d.competitive.maps.length} map${d.competitive.maps.length === 1 ? '' : 's'}` : '' }),
    row('Wingman', wIcon, skillBadge(d.wingman.current), skillBadge(d.wingman.best)),
    row('FACEIT', fIcon, faceitCells[0], faceitCells[1]),
    !any ? h('div', { class: 'muted-note' }, 'Ranks appear as your demos are read (casual and Rush matches have none).') : null,
  ), premierSpark(d.premier.rows)], { extra: h('button', { class: 'btn sm', onclick: () => rankHistory(p, d), disabled: !any }, 'Rank history'), cls: 'rank-card' });
}

// The last Premier matches as a small line under the ranks table (click: the full history).
function premierSpark(all) {
  const rows = all.slice(-12);
  if (rows.length < 2) return null;
  const W = 300, H = 54, vals = rows.map(r => r.after), lo = Math.min(...vals), hi = Math.max(...vals), span = Math.max(1, hi - lo);
  const x = i => 4 + i * (W - 8) / (rows.length - 1), y = v => 6 + (1 - (v - lo) / span) * (H - 12);
  const path = rows.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r.after).toFixed(1)}`).join('');
  const delta = rows[rows.length - 1].after - rows[0].after;
  const el = h('div', { class: 'prem-spark', title: rows.map(r => `${fmtDate(r.date)}: ${fmtNum(r.after)} (${r.result})`).join('\n') });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${path}L${x(rows.length - 1)},${H}L${x(0)},${H}Z" fill="${premierColor(hi)}" opacity=".12"/>`
    + `<path class="rank-line" d="${path}" fill="none" stroke="${premierColor(hi)}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`
    + rows.map((r, i) => `<circle cx="${x(i)}" cy="${y(r.after)}" r="2.6" fill="${r.result === 'W' ? 'var(--win)' : r.result === 'L' ? 'var(--loss)' : 'var(--muted)'}"/>`).join('') + '</svg>';
  return h('div', { class: 'prem-spark-wrap' }, h('div', { class: 'prem-spark-head' }, h('span', {}, `Last ${rows.length} Premier matches`),
    h('b', { class: delta >= 0 ? 'good' : 'bad' }, `${delta >= 0 ? '+' : ''}${fmtNum(delta)}`)), el);
}

// Premier line chart plus the Competitive and Wingman ranks per map.
function rankHistory(p, d = rankData(p)) {
  const W = 760, H = 240, pad = { l: 52, r: 14, t: 14, b: 26 };
  const rows = d.premier.rows;
  let chart = h('div', { class: 'muted-note' }, 'No Premier matches in your demos.');
  if (rows.length) {
    const vals = rows.flatMap(r => [r.rank, r.after]);
    const lo = Math.max(0, Math.floor((Math.min(...vals) - 600) / 1000) * 1000), hi = Math.ceil((Math.max(...vals) + 600) / 1000) * 1000;
    const x = i => pad.l + (rows.length === 1 ? (W - pad.l - pad.r) / 2 : i * (W - pad.l - pad.r) / (rows.length - 1));
    const y = v => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
    const bands = PREMIER_TIERS.map(([min, c], i) => [min, i ? PREMIER_TIERS[i - 1][0] : 99999, c]).filter(([a, b]) => b > lo && a < hi)
      .map(([a, b, c]) => `<rect x="${pad.l}" width="${W - pad.l - pad.r}" y="${y(Math.min(b, hi))}" height="${y(Math.max(a, lo)) - y(Math.min(b, hi))}" fill="${c}" opacity=".07"/>`).join('');
    const grid = [];
    for (let v = lo; v <= hi; v += (hi - lo > 6000 ? 2000 : 1000)) grid.push(`<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="#ffffff14"/><text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#9aa4b1">${fmtNum(v)}</text>`);
    const pts = rows.map((r, i) => [x(i), y(r.after)]);
    const step = Math.max(1, Math.ceil(rows.length / 8));
    for (let i = 0; i < rows.length; i += step) grid.push(`<text x="${x(i)}" y="${H - 6}" text-anchor="middle" font-size="10.5" fill="#7d8794">${new Date(rows[i].date).toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short' })}</text>`);
    const path = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
    const area = `${path}L${pts[pts.length - 1][0]},${H - pad.b}L${pts[0][0]},${H - pad.b}Z`;
    const svg = h('div', { class: 'rank-chart' });
    svg.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="rkfill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".35"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>${bands}${grid.join('')}<path d="${area}" fill="url(#rkfill)"/><path class="rank-line" d="${path}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round"/>${pts.map(([px, py], i) => `<circle class="rank-pt" cx="${px}" cy="${py}" r="3.6" fill="${premierColor(rows[i].after)}" stroke="#0b0f13" stroke-width="1.5"><title>${fmtDate(rows[i].date)} · ${mapName(rows[i].map)} · ${rows[i].result}\n${fmtNum(rows[i].rank)} → ${fmtNum(rows[i].after)}</title></circle>`).join('')}</svg>`;
    const first = rows[0], last = rows[rows.length - 1], delta = last.after - first.after;
    chart = h('div', {}, h('div', { class: 'rank-chart-head' }, premierBadge(last.after), h('span', { class: `rank-delta ${delta >= 0 ? 'good' : 'bad'}` }, `${delta >= 0 ? '+' : ''}${fmtNum(delta)}`),
      h('span', { class: 'muted-note' }, `since ${fmtDate(first.date)} · ${rows.length} Premier matches · best ${fmtNum(d.premier.best)}`)), svg);
  }
  const mapGrid = (title, x) => (x.maps.length ? h('div', { class: 'rank-maps' }, h('h4', {}, title),
    h('div', { class: 'rank-maps-grid' }, ...x.maps.map(m => h('div', { class: 'rank-map', title: `${mapName(m.map)}: ${m.n} ranked match${m.n === 1 ? '' : 'es'}, last ${fmtDate(m.date)}` },
      artImg('rank-map-emblem', mapIconUrl(m.map).catch(() => null)), h('span', { class: 'rank-map-name' }, mapName(m.map)), skillBadge(m.current),
      m.best > m.current ? h('small', {}, 'best ', SKILL_SHORT[m.best]) : null)))) : null);
  modal(h('div', { class: 'rank-history' }, h('div', { class: 'rank-history-head' }, h('h2', {}, 'Rank history'), h('span', { class: 'spacer' }), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => closeModal() }, icon(ICONS.x || '<path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2"/>'))),
    h('h4', {}, 'Premier'), chart, mapGrid('Competitive', d.competitive),
    d.wingman.rows.length ? h('div', { class: 'rank-maps' }, h('h4', {}, 'Wingman'), h('div', { class: 'rank-wing' }, skillBadge(d.wingman.current),
      h('span', {}, SKILL_GROUPS[d.wingman.current]), h('span', { class: 'muted-note' }, `${d.wingman.rows.length} ranked match${d.wingman.rows.length === 1 ? '' : 'es'} · last ${fmtDate(d.wingman.last.date)} · best ${SKILL_GROUPS[d.wingman.best]}`))) : null), { wide: true });
}

// ---------- Crosshair ----------
// Periods of the same crosshair, oldest first: { x (decoded), code, from, to, n }.
function crosshairHistory(p) {
  const out = [];
  for (const m of [...(p?.matches || [])].sort((a, b) => a.date - b.date)) {
    const x = m.meta?.xhair;
    if (!x) continue;
    const key = crosshairKey(x), last = out[out.length - 1];
    if (last && last.key === key) { last.to = m.date; last.n++; last.code = m.meta.crosshair; continue; }
    // A crosshair used before comes back as a new period (switching back is a change too).
    out.push({ key, x, code: m.meta.crosshair, from: m.date, to: m.date, n: 1 });
  }
  return out;
}
function crosshairCanvas(x, size, zoom) {
  const dpr = window.devicePixelRatio || 1;
  const c = h('canvas', { class: 'xh-canvas', width: size * dpr, height: size * dpr, style: { width: `${size}px`, height: `${size}px` } });
  const ctx = c.getContext('2d');
  ctx.scale(dpr, dpr);
  // Thumbnails zoom so tiny and huge crosshairs both stay readable at a glance.
  const extent = Math.max(2, x.gap + x.thickness / 2 + x.length + (x.outline ? 1 : 0));
  if (zoom === 'fit') zoom = clamp(Math.floor(size * 0.4 / extent), 1, 4);
  else if (zoom === 'stage') zoom = clamp(Math.floor(size * 0.25 / extent), 2, 4);
  drawCrosshair(ctx, x, Math.floor(size / 2), Math.floor(size / 2), zoom);
  return c;
}
function crosshairCard() {
  const p = shownProfile();
  const periods = crosshairHistory(p);
  if (!periods.length) return card('Crosshair', h('div', { class: 'muted-note' }, 'No crosshair in these demos yet. It is read from each demo with the ranks.'));
  const sel = state.xhSel && periods.find(x => x.key === state.xhSel.key && x.from === state.xhSel.from) || periods[periods.length - 1];
  const x = sel.x;
  const current = sel === periods[periods.length - 1];
  const hex = c => `#${c.slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('')}`;
  // History: one row per period (newest first) with its dates and its share of the matches.
  const total = periods.reduce((a, per) => a + per.n, 0);
  const short = t => new Date(t).toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short', ...(new Date(t).getFullYear() !== new Date().getFullYear() ? { year: '2-digit' } : {}) });
  const thumbs = periods.slice().reverse().slice(0, 8).map((per, i) => h('button', { class: `xh-thumb ${per === sel ? 'on' : ''}`, type: 'button',
    title: `${fmtDate(per.from)}${per.to !== per.from ? ` – ${fmtDate(per.to)}` : ''} · ${per.n} match${per.n === 1 ? '' : 'es'}`,
    onclick: () => { state.xhSel = per; rerender(); } },
    h('span', { class: 'xh-thumb-tile' }, crosshairCanvas(per.x, 40, 'fit')),
    h('span', { class: 'xh-thumb-text' },
      h('b', {}, i ? `${short(per.from)} – ${short(per.to)}` : `Since ${short(per.from)}`),
      h('small', {}, `${per.n} match${per.n === 1 ? '' : 'es'}`, per.x.raw ? ` · gap ${per.x.raw.gap} · length ${per.x.raw.length}` : ''),
      h('span', { class: 'xh-share' }, h('i', { style: { width: `${Math.max(3, Math.round(100 * per.n / total))}%`, background: `rgb(${per.x.color.slice(0, 3).join(',')})` } })))));
  return card('Crosshair', h('div', { class: 'xh-wrap' },
    h('div', { class: 'xh-main' },
      h('div', { class: 'xh-stage' }, crosshairCanvas(x, 132, 'stage')),
      h('div', { class: 'xh-facts' },
        h('div', { class: 'xh-when' }, current ? h('b', {}, 'Current') : h('b', {}, 'Earlier'), ` · ${current ? 'since' : 'from'} ${fmtDate(sel.from)}${current ? '' : ` to ${fmtDate(sel.to)}`}`),
        h('div', { class: 'xh-chips' },
          h('span', { class: 'xh-chip' }, h('i', { style: { background: hex(x.color) } }), hex(x.color).toUpperCase()),
          ...(x.raw ? [['Gap', x.raw.gap], ['Length', x.raw.length], ['Thickness', x.raw.thickness]] : []).map(([k, v]) => h('span', { class: 'xh-chip' }, `${k} ${v}`)),
          x.style != null ? h('span', { class: 'xh-chip' }, `Style ${x.style}`) : null,
          x.outline ? h('span', { class: 'xh-chip' }, 'Outline') : null, x.dot ? h('span', { class: 'xh-chip' }, 'Dot') : null, x.tStyle ? h('span', { class: 'xh-chip' }, 'T-style') : null),
        h('div', { class: 'xh-actions' },
          h('button', { class: 'btn sm', title: sel.code, onclick: () => copyText(sel.code).then(() => toast('Crosshair code copied')) }, 'Copy code'),
          h('span', { class: 'muted-note' }, `${sel.n} match${sel.n === 1 ? '' : 'es'}`)))),
    periods.length > 1 ? h('div', { class: 'xh-history' }, h('div', { class: 'xh-history-head' }, `History · ${periods.length} crosshairs`), h('div', { class: 'xh-thumbs' }, ...thumbs)) : null,
  ), { cls: 'xh-card' });
}

// ---------- Party size ----------
// Demos don't say who queued together, so a teammate counts as your party when they were on your team in
// 3 or more of your matches (randoms almost never come back that often).
function partyData(list) {
  const p = shownProfile();
  const mates = new Map(); // party mates in these matches: id -> { id, name, n, won }
  const together = new Map();
  for (const m of p?.matches || []) for (const [id] of m.mates || []) together.set(id, (together.get(id) || 0) + 1);
  const groups = { solo: [], stack: [], five: [] };
  for (const m of list) {
    if (m.mode !== '5v5' && m.mode !== 'Wingman') continue;
    const party = (m.mates || []).filter(([id]) => together.get(id) >= 3);
    const size = 1 + party.length;
    for (const [id, name] of party) { const x = mates.get(id) || { id, name, n: 0, won: 0 }; x.name = name; x.n++; if (m.result === 'W') x.won++; mates.set(id, x); }
    const g = size === 1 ? 'solo' : size >= 5 ? 'five' : 'stack';
    groups[g].push(m);
  }
  groups.mates = [...mates.values()].sort((a, b) => b.n - a.n);
  return groups;
}
function partyCard({ list }) {
  const g = partyData(list);
  const n = g.solo.length + g.stack.length + g.five.length;
  if (!n) return card('Party size', h('div', { class: 'muted-note' }, 'No 5v5 or Wingman matches for these filters.'));
  const parts = [['solo', 'Solo', 'var(--muted)'], ['stack', '2–4 stack', 'var(--ct)'], ['five', '5 stack', '#d77cf0']];
  const stats = ms => {
    const won = ms.filter(m => m.result === 'W').length, rated = ms.filter(m => m.rating != null);
    const r = rated.length ? rated.reduce((s, m) => s + m.rating * m.rounds, 0) / rated.reduce((s, m) => s + m.rounds, 0) : null;
    return { won, r };
  };
  return card('Party size', [
    h('div', { class: 'party-heads' }, ...parts.map(([k, label, c]) => h('div', { class: `party-head ${k}`, style: { '--pc': c } },
      ico(k === 'solo' ? '<circle cx="12" cy="8" r="4" fill="currentColor"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" fill="currentColor"/>'
        : k === 'stack' ? '<circle cx="9" cy="8" r="3.4" fill="currentColor"/><circle cx="17" cy="9" r="2.8" fill="currentColor" opacity=".7"/><path d="M2 21c0-4 3-6.5 7-6.5s7 2.5 7 6.5M15 14.6c3.6-.4 7 1.6 7 5.4" fill="currentColor"/>'
          : '<circle cx="12" cy="7" r="3" fill="currentColor"/><circle cx="5" cy="9" r="2.4" fill="currentColor" opacity=".75"/><circle cx="19" cy="9" r="2.4" fill="currentColor" opacity=".75"/><path d="M6 21c0-3.6 2.7-6 6-6s6 2.4 6 6M0 20c0-3 2-5 5-5 1 0 2 .3 2.6.7M24 20c0-3-2-5-5-5-1 0-2 .3-2.6.7" fill="currentColor"/>', '0 0 24 24'),
      h('span', {}, label), h('b', {}, `${pct(g[k].length, n)}%`)))),
    h('div', { class: 'party-bar', role: 'img', 'aria-label': parts.map(([k, l]) => `${l} ${pct(g[k].length, n)}%`).join(', ') },
      ...parts.map(([k, label, c]) => (g[k].length ? h('i', { style: { flex: g[k].length, background: c }, title: `${label}: ${g[k].length} of ${n} matches` }) : null))),
    h('div', { class: 'party-rows' }, ...parts.map(([k, label]) => {
      const s = stats(g[k]);
      return h('div', { class: 'party-row' }, h('span', {}, label), h('span', { class: 'muted-note' }, `${g[k].length} match${g[k].length === 1 ? '' : 'es'}`),
        h('b', { class: g[k].length ? (pct(s.won, g[k].length) >= 55 ? 'good' : pct(s.won, g[k].length) < 45 ? 'bad' : '') : '' }, g[k].length ? `${pct(s.won, g[k].length)}% won` : '—'),
        h('b', { class: ratingClass(s.r) }, s.r == null ? '—' : s.r.toFixed(2)));
    })),
    g.mates.length ? h('div', { class: 'party-mates' }, h('div', { class: 'party-mates-head' }, 'Queued most with'),
      ...g.mates.slice(0, 4).map(x => h('button', { class: 'party-mate', type: 'button', onclick: () => selectPlayer(x.id), title: `${x.name}: ${x.n} matches together, ${pct(x.won, x.n)}% won · open their overview` },
        avatar(x.name, x.id, 'sm'), h('span', { class: 'party-mate-name' }, x.name), h('small', {}, `${x.n} · ${pct(x.won, x.n)}%`)))) : null,
    h('div', { class: 'hint' }, 'Estimated: teammates on your side in 3+ of your matches count as your party.'),
  ], { cls: 'party-card' });
}

// ---------- Utility rating ----------
// Each grenade's rating is where your numbers land among every player-match in your demos (10+ rounds):
// 50 is the middle of your lobbies, 90 better than 9 in 10 of them.
const UF = Object.fromEntries(['flashThrown', 'enemiesBlinded', 'enemyBlindSec', 'teamBlinded', 'flashAssists', 'flashKills',
  'heThrown', 'heDamage', 'heHits', 'heTeamDamage', 'mollyThrown', 'mollyDamage', 'mollyTeamDamage', 'smokeThrown'].map((k, i) => [k, i]));
const UTIL_KINDS = [
  { k: 'flash', label: 'Flashbang', weapon: 'flashbang', w: 0.35, min: u => u[UF.flashThrown] >= 3, parts: [
    { label: 'Enemies blinded / flash', d: 2, w: 0.35, v: (u, r) => (u[UF.flashThrown] ? u[UF.enemiesBlinded] / u[UF.flashThrown] : null) },
    { label: 'Blind time / round', u: ' s', d: 2, w: 0.2, v: (u, r) => u[UF.enemyBlindSec] / r },
    { label: 'Flash kills / round', d: 3, w: 0.3, tip: 'Kills on enemies your flash had blinded, plus flash assists', v: (u, r) => (u[UF.flashKills] + u[UF.flashAssists]) / r },
    { label: 'Teammates blinded / flash', d: 2, w: 0.15, low: true, v: (u, r) => (u[UF.flashThrown] ? u[UF.teamBlinded] / u[UF.flashThrown] : null) },
  ] },
  { k: 'smoke', label: 'Smoke', weapon: 'smokegrenade', w: 0.25, min: u => u[UF.smokeThrown] >= 3, parts: [
    { label: 'Smokes / round', d: 2, w: 1, v: (u, r) => u[UF.smokeThrown] / r },
  ] },
  { k: 'he', label: 'HE grenade', weapon: 'hegrenade', w: 0.2, min: u => u[UF.heThrown] >= 3, parts: [
    { label: 'Damage / HE', d: 1, w: 0.5, v: (u, r) => (u[UF.heThrown] ? u[UF.heDamage] / u[UF.heThrown] : null) },
    { label: 'HE damage / round', d: 1, w: 0.35, v: (u, r) => u[UF.heDamage] / r },
    { label: 'Team damage / HE', d: 1, w: 0.15, low: true, v: (u, r) => (u[UF.heThrown] ? u[UF.heTeamDamage] / u[UF.heThrown] : null) },
  ] },
  { k: 'molly', label: 'Molotov', weapon: 'molotov', w: 0.2, min: u => u[UF.mollyThrown] >= 3, parts: [
    { label: 'Damage / molotov', d: 1, w: 0.5, v: (u, r) => (u[UF.mollyThrown] ? u[UF.mollyDamage] / u[UF.mollyThrown] : null) },
    { label: 'Fire damage / round', d: 1, w: 0.35, v: (u, r) => u[UF.mollyDamage] / r },
    { label: 'Team damage / molotov', d: 1, w: 0.15, low: true, v: (u, r) => (u[UF.mollyThrown] ? u[UF.mollyTeamDamage] / u[UF.mollyThrown] : null) },
  ] },
];
let utilDistCache = null;
// Sorted values of every part over the lobby rows (row[1] rounds, row[19] utility).
function utilDists(lobby) {
  if (utilDistCache?.lobby === lobby) return utilDistCache.d;
  const d = new Map();
  for (const kind of UTIL_KINDS) for (const part of kind.parts) d.set(part, []);
  for (const m of lobby?.matches || []) for (const r of m.rows) {
    if (r[1] < 10 || !r[19]) continue;
    for (const kind of UTIL_KINDS) for (const part of kind.parts) { const v = part.v(r[19], r[1]); if (v != null && Number.isFinite(v)) d.get(part).push(v); }
  }
  for (const arr of d.values()) arr.sort((a, b) => a - b);
  utilDistCache = { lobby, d };
  return d;
}
function percentile(sorted, v, low) {
  if (v == null || !sorted.length) return null;
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; }
  let eq = lo;
  while (eq < sorted.length && sorted[eq] === v) eq++;
  const below = (lo + eq) / 2 / sorted.length;
  return low ? 1 - below : below;
}
// -> { overall, kinds: [{ kind, rating, parts: [{ part, value, rank }] }] } or null without lobby numbers.
function utilityRatings(u, rounds, lobby) {
  if (!u || !rounds || !lobby?.matches?.length) return null;
  const d = utilDists(lobby);
  if (![...d.values()].some(a => a.length >= 30)) return null;
  const kinds = UTIL_KINDS.map(kind => {
    const parts = kind.parts.map(part => { const value = part.v(u, rounds); return { part, value, rank: percentile(d.get(part), value, part.low) }; });
    const used = parts.filter(x => x.rank != null);
    const wsum = used.reduce((s, x) => s + x.part.w, 0);
    const rating = kind.min(u) && wsum ? Math.round(100 * used.reduce((s, x) => s + x.rank * x.part.w, 0) / wsum) : null;
    return { kind, rating, parts };
  });
  const rated = kinds.filter(x => x.rating != null);
  const w = rated.reduce((s, x) => s + x.kind.w, 0);
  return { overall: w ? Math.round(rated.reduce((s, x) => s + x.rating * x.kind.w, 0) / w) : null, kinds };
}
const utilClass = r => (r == null ? '' : r >= 65 ? 'good' : r < 35 ? 'bad' : 'mid');
function lobbyForRatings() {
  const c = state.cmp;
  if (!c.lobbyAsked) {
    c.lobbyAsked = true;
    api.lobby().then(v => { c.lobby = v; }).catch(e => { c.lobby = { error: e.message, matches: [] }; }).finally(() => { if (state.view === 'overview' || state.view === 'compare') rerender(); });
  }
  return c.lobby;
}
function ratingRing(v, size = 92, label = 'Utility') {
  const r = size / 2 - 7, len = 2 * Math.PI * r, frac = v == null ? 0 : clamp(v / 100, 0, 1);
  const el = h('div', { class: `util-ring ${utilClass(v)}`, style: { '--rs': `${size}px` } });
  el.innerHTML = `<svg viewBox="0 0 ${size} ${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--track)" stroke-width="7"/>`
    + `<circle class="util-ring-arc" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round" stroke-dasharray="${len}" stroke-dashoffset="${len * (1 - frac)}" transform="rotate(-90 ${size / 2} ${size / 2})" style="--len:${len}"/></svg>`;
  el.append(h('div', { class: 'util-ring-v' }, h('b', {}, v == null ? '—' : v), h('small', {}, label)));
  return el;
}
function utilityRatingCard({ t }) {
  const lobby = lobbyForRatings();
  if (!t.util) return card('Utility rating', h('div', { class: 'muted-note' }, 'No grenade numbers in these matches yet.'));
  if (!lobby) return card('Utility rating', h('div', { class: 'muted-note' }, spinner(12), ' Reading everyone’s grenades in your demos…'));
  const ur = utilityRatings(t.util, t.utilRounds, lobby);
  if (!ur) return card('Utility rating', h('div', { class: 'muted-note' }, 'Not enough player-matches in your demos to rate utility yet.'));
  const fmt = (part, v) => (v == null ? '—' : `${v.toFixed(part.d)}${part.u || ''}`);
  const thrown = { flash: t.util[UF.flashThrown], smoke: t.util[UF.smokeThrown], he: t.util[UF.heThrown], molly: t.util[UF.mollyThrown] };
  return card('Utility rating', h('div', { class: 'util-wrap' },
    h('div', { class: 'util-overall', title: '50 = the middle of the players in your demos' }, ratingRing(ur.overall, 104, 'Utility'),
      h('div', { class: 'muted-note' }, `${fmtNum(Object.values(thrown).reduce((a, b) => a + b, 0))} grenades · ${fmtNum(t.utilRounds)} rounds`)),
    h('div', { class: 'util-kinds' }, ...ur.kinds.map(x => h('div', { class: `util-kind ${utilClass(x.rating)}`,
      title: `${x.rating == null ? `Not enough ${x.kind.label.toLowerCase()}s thrown to rate (3+ needed)` : `${x.kind.label}: better than ${x.rating}% of the players in your demos`}\n${x.parts.map(({ part, value }) => `${part.label}: ${fmt(part, value)}`).join('\n')}` },
    h('div', { class: 'util-kind-head' }, h('span', { class: 'util-ico' }, weaponIcon(x.kind.weapon)), h('span', { class: 'util-name' }, x.kind.label),
      h('span', { class: 'util-thrown' }, `${fmtNum(thrown[x.kind.k])} thrown`), h('b', { class: 'util-score' }, x.rating == null ? '—' : x.rating)),
    h('div', { class: 'util-track' }, h('i', { style: { '--w': `${x.rating ?? 0}%` } }), h('span', { class: 'util-mid', title: 'Middle of your lobbies' })),
    h('div', { class: 'util-parts' }, ...x.parts.map(({ part, value, rank }) => h('span', { class: 'util-part', title: `${part.tip ? part.tip + '\n' : ''}${rank == null ? '' : `Better than ${Math.round(rank * 100)}% of your lobbies`}${part.low ? ' (lower is better)' : ''}` },
      h('small', {}, part.label), h('b', { class: rank == null ? '' : utilClass(rank * 100) }, fmt(part, value))))))))), { cls: 'util-card' });
}

Object.assign(OverviewModules, { ranks: ranksCard, crosshair: crosshairCard, party: partyCard, utilityRating: utilityRatingCard });
