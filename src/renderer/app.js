/* global api, OverviewLayout, OverviewEditor, OverviewModules, customizeOverview */
'use strict';

// ---------- Helpers ----------
// Dates and numbers follow the English interface, not the Windows region (no "lundi", "janv." or "2 477").
const UI_LOCALE = 'en-GB';
const $ = sel => document.querySelector(sel);
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [p, val] of Object.entries(v)) p.startsWith('--') ? el.style.setProperty(p, val) : (el.style[p] = val);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const icon = (d, extra = '') => { const s = document.createElement('span'); s.innerHTML = `<svg viewBox="0 0 24 24" ${extra}>${d}</svg>`; return s.firstChild; };
const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
  rec: '<circle cx="12" cy="12" r="6" fill="currentColor"/>',
  folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" stroke="currentColor" stroke-width="1.8"/>',
  demo: '<path d="M4 5h16v14H4zM4 9h16M9 5v14" fill="none" stroke="currentColor" stroke-width="1.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  screen: '<rect x="3" y="4" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 20h8M12 16v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  stats: '<path d="M5 20V11M12 20V4M19 20v-6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
};

function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 7000 : 3500);
}
async function guard(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); return r; } catch (e) { toast(e.message, 'error'); return undefined; }
}

const MAPS = {
  de_dust2: ['Dust II', '#c9a36b'], de_mirage: ['Mirage', '#d9a35f'], de_inferno: ['Inferno', '#c8693f'], de_nuke: ['Nuke', '#6b9ac9'],
  de_overpass: ['Overpass', '#6fa77a'], de_ancient: ['Ancient', '#5fa08a'], de_anubis: ['Anubis', '#d4b45a'], de_vertigo: ['Vertigo', '#8aa3c4'],
  de_train: ['Train', '#8c8f99'], cs_office: ['Office', '#9aa6b5'], cs_italy: ['Italy', '#c98c5a'], de_cache: ['Cache', '#7fa36b'],
  rush_001: ['Rush', '#c45b8a'], pg_training: ['Procedural map', '#7c8cff'],
};
const mapName = m => MAPS[m]?.[0] || (m || '?').replace(/^(de|cs|ar)_/, '').replace(/^\w/, c => c.toUpperCase());
const mapColor = m => MAPS[m]?.[1] || '#7a8494';
const fmtDate = ms => new Date(ms).toLocaleString(UI_LOCALE, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
// Short form for lists: the year only when it isn't this year ("3 Nov · 21:50")
const fmtShort = ms => { const d = new Date(ms), y = d.getFullYear() !== new Date().getFullYear();
  return `${d.toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short', ...(y ? { year: 'numeric' } : {}) })} · ${d.toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit' })}`; };
const fmtDur = s => { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fmtSize = b => `${(b / 1048576).toFixed(0)} MB`;
// An ace in a small mode (Rush 3v3, Wingman 2v2) has fewer than five kills: say how many, so "ACE" over 3 kills reads right.
const tagLabel = (t, kills) => (t.type === 'multikill' && t.label === 'ACE' && kills > 0 && kills < 5 ? `ACE ${kills}/${kills}` : t.label);
const tagTitle = (t, kills) => (t.type === 'multikill' && t.label === 'ACE' ? `Killed the whole enemy team (${kills})` : null);
// Always five glyphs: the filled ones first, the rest faint, the same way on every page.
const starRow = n => [h('b', {}, '★'.repeat(n)), '★'.repeat(5 - n)];
const stars = score => starRow(Math.max(1, Math.min(5, Math.round(score / 25))));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const pct = (a, b) => (b ? Math.round(100 * a / b) : 0);
const fmtNum = n => Math.round(n).toLocaleString(UI_LOCALE);
const resultOf = (mine, enemy) => (mine > enemy ? 'w' : mine < enemy ? 'l' : 'd');
const spinner = (px = 24) => h('span', { class: 'spinner', style: { width: `${px}px`, height: `${px}px` } });
// Warning marks for numbers sharper than legit players usually get (Aim, Integrity) or flagged
// behaviour (Scoreboard): ▲ unusual, a red ! very unusual. `level` is 'unusual' | 'very'.
const WARN_LABEL = { unusual: 'Unusual', very: 'Very unusual' };
const warnMark = (level, title) => (level === 'unusual' || level === 'very'
  ? h('span', { class: `warn-mark ${level}`, title: title || WARN_LABEL[level], 'aria-label': WARN_LABEL[level] }, level === 'very' ? '!' : '▲') : null);
const worseWarn = (...levels) => (levels.includes('very') ? 'very' : levels.includes('unusual') ? 'unusual' : null);
// The colour key under the tables: only the parts a table uses.
function warnKey({ aim = false, behaviour = false, rating = false } = {}) {
  return h('div', { class: 'warn-key' }, h('span', { class: 'wk-title' }, 'Key'),
    rating ? h('span', {}, h('b', {}, 'Rating'), h('i', { class: 'wk-dot good' }), '1.15+', h('i', { class: 'wk-dot' }), '0.85–1.14', h('i', { class: 'wk-dot bad' }), 'below 0.85') : null,
    aim ? h('span', {}, h('b', {}, 'Aim & reaction'), warnMark('unusual'), 'unusual', warnMark('very'), 'very unusual', h('small', {}, '(sharper than legit players usually get · not proof)')) : null,
    behaviour ? h('span', {}, h('b', {}, 'Behaviour'), warnMark('unusual'), 'flagged', h('small', {}, '(hurts the team)')) : null);
}

// ---------- State ----------
const state = {
  env: null, settings: null, demos: [], search: '',
  demo: null, analysis: null, analyzing: false, player: null,
  selected: new Set(),
  clips: [], clipFilter: 'all', montageSel: [],
  recording: null, view: 'overview',
};

// ---------- Navigation ----------
// Page navigation keeps the selected player.
document.querySelectorAll('.nav-btn, .brand').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.view === 'compare') state.cmp.a = state.who;
  // A picked page closes its group's menu until the pointer leaves the group
  const g = b.closest('.nav-group');
  if (g) { g.classList.add('shut'); document.activeElement?.blur(); }
  showView(b.dataset.view);
}));
// Grouped top bar: the group button opens the page last used in that group, its menu lists all of them.
document.querySelectorAll('.nav-group').forEach(g => {
  g.addEventListener('pointerleave', () => g.classList.remove('shut'));
  g.addEventListener('keydown', e => {
    const items = [...g.querySelectorAll('.nav-item')], i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { g.classList.add('shut'); g.querySelector('.nav-head').focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      g.classList.remove('shut');
      const step = e.key === 'ArrowDown' ? 1 : -1;
      items[i < 0 ? (step > 0 ? 0 : items.length - 1) : (i + step + items.length) % items.length].focus();
    } else return;
    e.preventDefault(); e.stopPropagation();
  });
  g.addEventListener('focusout', e => { if (!g.contains(e.relatedTarget)) g.classList.remove('shut'); });
});
function markNav(v) {
  if (v === 'utility') v = 'training'; // Utility is one of the Training page's cards
  document.querySelectorAll('.topnav > .nav-btn, .nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  document.querySelectorAll('.nav-group').forEach(g => {
    const on = !!g.querySelector(`.nav-item[data-view="${v}"]`);
    g.classList.toggle('active', on);
    g.querySelector('.nav-head').classList.toggle('active', on);
    if (on) g.querySelector('.nav-head').dataset.view = v;
  });
}
function showView(v) {
  markNav(v);
  $('#gearBtn').classList.toggle('active', v === 'themes' || v === 'settings');
  closeMeMenu();
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('active', s.id === `view-${v}`));
  state.view = v;
  document.documentElement.dataset.view = v; // lets a page tone down the backdrop behind it (Clips)
  if (v === 'overview') renderOverview();
  if (v === 'aim') renderAimPage();
  if (v === 'maps') renderMaps();
  if (v === 'utility') renderUtility();
  if (v === 'training') renderTraining();
  if (v === 'matches') { renderDemoList(); renderDetail(); }
  if (v === 'clips') loadClips();
  if (v === 'downloads') loadDownloads();
  if (v === 'themes') renderThemes();
  if (v === 'settings') renderSettings();
  if (v === 'compare') renderCompare();
  if (v === 'inventory') renderInventory();
  if (v === 'investments') renderInvestments();
  if (v === 'highlights') renderHighlights();
  pageBackdrop();
  Scene.follow($(`#view-${v}`));
}

// Repaints whatever page is showing (e.g. once the radar images' positions are known).
function rerender() {
  if (state.view === 'overview') renderOverview();
  if (state.view === 'aim') renderAimPage();
  if (state.view === 'maps') renderMaps();
  if (state.view === 'utility') renderUtility();
  if (state.view === 'training') renderTraining();
  if (state.view === 'compare') renderCompare();
  if (state.view === 'inventory') renderInventory();
  if (state.view === 'investments') renderInvestments();
  if (state.view === 'highlights') renderHighlights(false);
  if (state.view === 'matches') { renderDemoList(); renderDetail(); }
}

// ---------- UI scale ----------
// The layout is designed for a 1920 × 1000 window (1080p, maximized). Bigger windows (1440p, 4K at 100 %
// display scaling) get a matching zoom so text and charts don't shrink into a corner: a bit less than
// proportional, so they also gain some room. The smaller of width and height decides, so an ultrawide
// screen isn't zoomed past its height. Theme → Display can force a scale instead.
function autoFit() {
  const z = api.getZoom();
  return clamp(Math.min(window.innerWidth * z / 1920, window.innerHeight * z / 1000) ** 0.85, 1, 2);
}
const autoScale = () => Math.round(autoFit() * 20) / 20;
function applyScale() {
  const manual = state.settings?.uiScale;
  const cur = api.getZoom();
  // Automatic keeps the current zoom while it's still close to the ideal one: every zoom change resizes
  // the page, and a window right between two steps would otherwise flip back and forth.
  if (!manual && Math.abs(autoFit() - cur) < 0.035) return;
  const want = manual || autoScale();
  if (Math.abs(cur - want) > 0.001) api.setZoom(want);
}
let scaleTimer = 0;
window.addEventListener('resize', () => { clearTimeout(scaleTimer); scaleTimer = setTimeout(applyScale, 150); });

// ---------- Themes ----------
// base: background (all surfaces and lines are derived from it in styles.css), accent: buttons, active
// tab, rating and charts; data: selection and data highlights when they should differ from the accent.
// The backdrop (scene.js) moves with scrolling: map themes show a screenshot of the map from the CS2
// install (Settings lets you pick the angle), team themes the team's logo as a neon sign over a pattern
// (both read from CS2's files by lib/themeArt.js), the others just the pattern.
const THEMES = [
  { id: 'demolab', group: 'DemoLab', name: 'DemoLab', base: '#0b0f13', accent: '#2fd8a4', pattern: 'dots' },
  { id: 'classic', group: 'DemoLab', name: 'Classic', base: '#0a0e16', accent: '#ff9d2e', data: '#4f8dff', pattern: 'grid' },
  { id: 'midnight', group: 'DemoLab', name: 'Midnight', base: '#0c0b16', accent: '#9d8bff', pattern: 'tri' },
  { id: 'graphite', group: 'DemoLab', name: 'Graphite', base: '#0e0f11', accent: '#d9dee5', pattern: 'diag' },
  // Teams: HLTV's top 15 (October 2026) first, then the other teams CS2 has a logo for.
  { id: 'spirit', group: 'Teams', name: 'Team Spirit', logo: 'spir', base: '#0a0a0b', accent: '#f2f2f2', data: '#a7b0bd', pattern: 'tri' },
  { id: 'vitality', group: 'Teams', name: 'Vitality', logo: 'vita', base: '#0b0a05', accent: '#ffe500', pattern: 'hex' },
  { id: 'mouz', group: 'Teams', name: 'MOUZ', logo: 'mouz', base: '#0f0a0c', accent: '#ff3352', pattern: 'dots' },
  { id: 'furia', group: 'Teams', name: 'FURIA', logo: 'furi', base: '#0b0b0b', accent: '#f0f0f0', data: '#9aa4b1', pattern: 'diag' },
  { id: 'falcons', group: 'Teams', name: 'Team Falcons', logo: 'fal', base: '#07100b', accent: '#00c46a', pattern: 'hex' },
  { id: 'aurora', group: 'Teams', name: 'Aurora', logo: 'aura', base: '#06100f', accent: '#2ed3c4', pattern: 'tri' },
  { id: 'legacy', group: 'Teams', name: 'Legacy', logo: 'lgcy', base: '#0f0c05', accent: '#f5c021', pattern: 'hex' },
  { id: 'g2', group: 'Teams', name: 'G2 Esports', logo: 'g2', base: '#0b0b0c', accent: '#ff2b2b', data: '#ececec', pattern: 'grid' },
  { id: 'fut', group: 'Teams', name: 'FUT Esports', logo: 'fut', base: '#0f0909', accent: '#ef2b36', pattern: 'grid' },
  { id: 'navi', group: 'Teams', name: 'NAVI', logo: 'navi', base: '#080b11', accent: '#fff200', pattern: 'diag' },
  { id: 'parivision', group: 'Teams', name: 'PARIVISION', logo: 'pari', base: '#06100e', accent: '#14e0c4', pattern: 'diag' },
  { id: 'mibr', group: 'Teams', name: 'MIBR', logo: 'mibr', base: '#0b0c0e', accent: '#e9edf2', data: '#8fa3b8', pattern: 'hex' },
  { id: 'betboom', group: 'Teams', name: 'BetBoom', logo: 'bb', base: '#100709', accent: '#ff2d4b', pattern: 'diag' },
  { id: 'astralis', group: 'Teams', name: 'Astralis', logo: 'astr', base: '#0a0d18', accent: '#ff2d3c', pattern: 'tri' },
  { id: 'faze', group: 'Teams', name: 'FaZe Clan', logo: 'faze', base: '#0e0a0a', accent: '#e8392c', pattern: 'tri' },
  { id: 'mongolz', group: 'Teams', name: 'The MongolZ', logo: 'mngz', base: '#100c06', accent: '#f2b53a', pattern: 'hex' },
  { id: 'liquid', group: 'Teams', name: 'Team Liquid', logo: 'liq', base: '#08101c', accent: '#3fa0ff', pattern: 'diag' },
  { id: 'pain', group: 'Teams', name: 'paiN Gaming', logo: 'pain', base: '#0f0909', accent: '#ff2e3a', pattern: 'grid' },
  { id: '3dmax', group: 'Teams', name: '3DMAX', logo: '3dm', base: '#0f0809', accent: '#ff2e4d', pattern: 'diag' },
  { id: 'vp', group: 'Teams', name: 'Virtus.pro', logo: 'vp', base: '#100a06', accent: '#ff7a21', pattern: 'dots' },
  { id: 'heroic', group: 'Teams', name: 'HEROIC', logo: 'hero', base: '#0e0809', accent: '#ff3b4e', pattern: 'tri' },
  { id: 'nip', group: 'Teams', name: 'NiP', logo: 'nip', base: '#0a0d06', accent: '#c8f000', pattern: 'hex' },
  { id: 'fnatic', group: 'Teams', name: 'Fnatic', logo: 'fntc', base: '#0d0906', accent: '#ff5900', pattern: 'grid' },
  { id: 'ence', group: 'Teams', name: 'ENCE', logo: 'ence', base: '#0a0d16', accent: '#f7a428', pattern: 'dots' },
  { id: 'cloud9', group: 'Teams', name: 'Cloud9', logo: 'c9', base: '#071017', accent: '#19b5ff', pattern: 'dots' },
  { id: 'eternalfire', group: 'Teams', name: 'Eternal Fire', logo: 'eter', base: '#100b07', accent: '#ff7a1a', pattern: 'hex' },
  { id: 'tyloo', group: 'Teams', name: 'TYLOO', logo: 'tyl', base: '#100707', accent: '#e8262d', pattern: 'grid' },
  { id: 'dust2', group: 'Maps', name: 'Dust II', map: 'de_dust2', base: '#120f0a', accent: '#e6b872' },
  { id: 'mirage', group: 'Maps', name: 'Mirage', map: 'de_mirage', base: '#110e0b', accent: '#eda35c' },
  { id: 'inferno', group: 'Maps', name: 'Inferno', map: 'de_inferno', base: '#130c0a', accent: '#ec7546' },
  { id: 'nuke', group: 'Maps', name: 'Nuke', map: 'de_nuke', base: '#0a0f15', accent: '#ffd23f', data: '#5aa9e6' },
  { id: 'ancient', group: 'Maps', name: 'Ancient', map: 'de_ancient', base: '#09100c', accent: '#8fcf6a' },
  { id: 'anubis', group: 'Maps', name: 'Anubis', map: 'de_anubis', base: '#0c0f10', accent: '#e9c25a', data: '#3cc3bd' },
  { id: 'overpass', group: 'Maps', name: 'Overpass', map: 'de_overpass', base: '#0a0f10', accent: '#6cc4cc' },
  { id: 'vertigo', group: 'Maps', name: 'Vertigo', map: 'de_vertigo', base: '#0a0e14', accent: '#8ec5ff' },
  { id: 'train', group: 'Maps', name: 'Train', map: 'de_train', base: '#0d0e10', accent: '#e2683b', data: '#b8c0cc' },
  { id: 'cache', group: 'Maps', name: 'Cache', map: 'de_cache', base: '#0b0f0b', accent: '#b5d65a' },
  { id: 'office', group: 'Maps', name: 'Office', map: 'cs_office', base: '#0b0e12', accent: '#bfe3ff' },
  { id: 'italy', group: 'Maps', name: 'Italy', map: 'cs_italy', base: '#120d0a', accent: '#e9895a' },
];
// Names for the other logos CS2 ships, for the custom theme (codes without a name show in capitals).
const TEAM_NAMES = {
  ...Object.fromEntries(THEMES.filter(t => t.logo).map(t => [t.logo, t.name])),
  big: 'BIG', gl: 'GamerLegion', imp: 'Imperial', lynn: 'Lynn Vision', b8: 'B8', cplx: 'Complexity', og: 'OG', saw: 'SAW',
  mont: 'Monte', wcrd: 'Wildcard', fq: 'FlyQuest', gamb: 'Gambit', sk: 'SK Gaming', koi: 'KOI', m80: 'M80', nrg: 'NRG', optc: 'OpTic',
  ren: 'Renegades', spr: 'Sprout', thv: '100 Thieves', tsm: 'TSM', vega: 'Vega Squadron', evl: 'Evil Geniuses', clg: 'CLG', dig: 'Dignitas',
  nv: 'EnVyUs', hlr: 'HellRaisers', col: 'compLexity', god: 'GODSENT', nor: 'North', ad: 'Astana Dragons', amka: 'AMKAL', apex: 'Apeks',
  avg: 'AVANGAR', bne: 'Bad News Eagles', cw: 'Copenhagen Wolves', ent: 'Entropiq', flip: 'Flipsid3', forz: 'forZe', gray: 'Grayhound',
  intz: 'INTZ', king: 'Kinguin', meti: 'Metizport', mss: 'mousesports', nemi: 'Nemiga', out: 'Outsiders',
  rog: 'Rogue', spc: 'Space Soldiers', splc: 'Splyce', tit: 'Titan', wins: 'Winstrike', ecst: 'ECSTATIC', penta: 'PENTA',
};
const teamName = code => TEAM_NAMES[code] || code.toUpperCase();
const CUSTOM_THEME = { id: 'custom', group: 'Custom', name: 'Custom', base: '#0b0f13', accent: '#2fd8a4', data: '', map: '', shot: '', logo: '', pattern: 'dots' };
// The theme to apply: picture choices from the settings filled in, scene kind decided.
function themeById(id, custom = state.settings?.customTheme) {
  const st = state.settings || {};
  let t = THEMES.find(x => x.id === id) || THEMES[0];
  if (id === 'custom') {
    const c = { ...CUSTOM_THEME, ...custom };
    if (!c.map && c.art && !c.logo) c.map = c.art; // older settings: art = a radar in the background
    t = { ...c, id: 'custom', name: 'Custom' };
  }
  const shot = t.map ? (id === 'custom' ? t.shot : st.themeShots?.[t.id]) || t.map : '';
  return { ...t, shot, scene: t.map ? 'map' : t.logo ? 'team' : 'pattern' };
}
// Text on the accent color: dark on light accents (Vitality yellow), white on dark ones (FaZe red).
function inkFor(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#0a0a0a' : '#ffffff';
}
function themeColors(t) {
  const st = document.documentElement.style;
  st.setProperty('--base', t.base);
  st.setProperty('--accent', t.accent);
  st.setProperty('--accent-ink', inkFor(t.accent));
  if (t.data) st.setProperty('--blue', t.data); else st.removeProperty('--blue');
}
function applyTheme(t) {
  themeColors(t);
  const remember = x => { try { localStorage.setItem('theme', JSON.stringify(x)); } catch {} };
  // The picture URLs are cached with the theme so the next start shows them straight away.
  Scene.set(t, urls => { Object.assign(t, urls); remember(t); });
  remember(t);
  shownTheme = t; backdrop = '';
  windowIcon();
}
// Utility and My scenarios show their selected map behind the page, in the theme's colors. An open
// match or selected map in Maps uses that map's own theme (its screenshot and colors).
let shownTheme = null, backdrop = '';
function pageBackdrop() {
  const match = state.view === 'matches' && state.demo ? state.analysis?.map || state.demo.summary?.map || state.demo.failure?.map || '' : '';
  const themedMap = match || (state.view === 'maps' ? state.mp.map : '') || '';
  const map = themedMap || (state.view === 'utility' && state.ut.map !== 'all' ? state.ut.map
    : state.view === 'training' && state.tr?.drill === 'scenario' ? state.sc?.edit?.map || state.sc?.map : '') || '';
  const key = themedMap ? `map-theme:${themedMap}` : map;
  if (key === backdrop || !shownTheme) return;
  const wasMapTheme = backdrop.startsWith('map-theme:');
  backdrop = key;
  if (themedMap) return mapPageTheme(themedMap);
  if (wasMapTheme) themeColors(shownTheme);
  if (!map) return Scene.set(shownTheme);
  // No CS2 screenshot: the map name makes the scene fall back to its radar.
  mapShot(map).then(shot => { if (backdrop === map) Scene.set({ ...shownTheme, scene: 'map', map, shot: shot || map, photoUrl: '' }); });
}
// The map theme's colors (maps without one: a neutral base, the map's color as accent) and the
// screenshot mapShot picks; no CS2 screenshot falls back to the radar, as for a map theme.
function mapPageTheme(map) {
  const own = THEMES.find(t => t.map === map);
  const t = { ...(own || { base: '#0b0f13', accent: MAPS[map]?.[1] || shownTheme.accent }), scene: 'map', map, pattern: '', logo: '' };
  const key = backdrop;
  mapShot(map).then(shot => {
    if (backdrop !== key) return;
    themeColors(t);
    Scene.set({ ...t, shot: shot || map, photoUrl: '' });
  });
}
// The taskbar icon follows the theme: the top bar's logo, with its colors resolved, drawn at 256 px.
// Debounced, as dragging a custom color applies the theme many times a second.
let iconTimer = 0;
function windowIcon() {
  clearTimeout(iconTimer);
  iconTimer = setTimeout(() => {
    const live = document.querySelector('.brand-mark');
    if (!live || !window.api?.setWindowIcon) return;
    const svg = live.cloneNode(true), copies = svg.querySelectorAll('*');
    live.querySelectorAll('*').forEach((el, i) => {
      const cs = getComputedStyle(el);
      for (const p of ['fill', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stop-color']) copies[i].style.setProperty(p, cs.getPropertyValue(p));
    });
    svg.querySelector('.bm-badge').style.fill = 'url(#bmFill)';
    svg.querySelector('.bm-reticle').style.transform = '';
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.setAttribute('width', 256); svg.setAttribute('height', 256);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      c.getContext('2d').drawImage(img, 0, 0, 256, 256);
      try { window.api.setWindowIcon(c.toDataURL('image/png')).catch(() => {}); } catch {}
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  }, 150);
}
// The last theme is cached so the window opens in it before the settings have loaded.
try { const t = JSON.parse(localStorage.getItem('theme')); if (t?.base) applyTheme(t); } catch {}
const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------- Status ----------
function renderStatus() {
  const e = state.env;
  const rows = [
    ['CS2', e.cs2Dir ? (e.cs2Running ? 'ok' : 'warn') : 'bad', e.cs2Dir ? (e.cs2Running ? 'Running' : 'Installed') : 'Not found'],
    ['ffmpeg', e.ffmpeg ? 'ok' : 'bad', e.ffmpeg ? (e.encoder || '').replace('h264_', '').replace('lib', '') : 'Missing'],
    ['Recorder', e.hlae?.installed ? 'ok' : 'bad', e.hlae?.installed ? `HLAE ${e.hlae.version}` : 'HLAE missing'],
  ];
  $('#status').replaceChildren(...rows.map(([k, cls, v]) => h('div', { class: 'status-row', title: `${k}: ${v}` }, h('span', { class: `dot ${cls}` }), h('span', { class: 'lbl' }, k))));
  renderMeCard();
}

// The player box at the right of the top bar: whose stats are shown (you, or the player picked in the
// search). Clicking it turns it into the player search; the gear next to it holds Theme and Settings.
function renderMeCard() {
  const e = state.env;
  const el = $('#whoCard');
  if (state.who) {
    const name = state.other?.name || state.players?.players.find(p => p.steamid === state.who)?.name || 'Loading…';
    const n = state.other?.matches?.length;
    return el.replaceChildren(
      avatar(name, state.who),
      h('span', { class: 'me-text' },
        h('span', { class: 'me-name' }, name),
        h('span', { class: 'me-sub viewing' }, n != null ? `Viewing · ${n} match${n === 1 ? '' : 'es'}` : 'Viewing')),
      h('button', { class: 'ps-back', type: 'button', title: 'Back to your own stats',
        onmousedown: ev => ev.preventDefault(),
        onclick: ev => { ev.preventDefault(); ev.stopPropagation(); selectPlayer(null); } },
      icon('<path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>')));
  }
  const name = state.profile?.name || e?.steamUser?.name || 'Unknown player';
  const n = state.profile?.matches.length;
  el.replaceChildren(
    avatar(name, e?.mySteamId),
    h('span', { class: 'me-text' },
      h('span', { class: 'me-name' }, name),
      h('span', { class: `me-sub ${e?.mySteamId ? '' : 'bad'}` }, e?.mySteamId ? (n != null ? `${n} match${n === 1 ? '' : 'es'} analyzed` : 'Steam account') : 'Set your SteamID in Settings')));
}
$('#gearBtn').addEventListener('click', () => ($('#meMenu').classList.contains('hidden') ? openMeMenu() : closeMeMenu()));

// The gear menu: the Theme page, the Overview editor and Settings.
const ME_MENU = [
  ['themes', 'Theme', '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 3.5a8.5 8.5 0 0 0 0 17z" fill="currentColor"/>'],
  ['customize', 'Customize overview', '<rect x="3" y="3" width="8" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="13" y="3" width="8" height="5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="3" y="16" width="8" height="5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13.5 20.5v-2.6l5.2-5.2a1.8 1.8 0 0 1 2.6 2.6l-5.2 5.2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>'],
  ['settings', 'Settings', '<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" stroke="currentColor" stroke-width="1.8"/>'],
];
function openMeMenu() {
  const e = state.env;
  $('#meMenu').replaceChildren(
    e?.mySteamId ? h('div', { class: 'me-menu-id' }, state.profile?.name ? h('b', {}, state.profile.name) : null, `SteamID ${e.mySteamId}`) : null,
    ...ME_MENU.filter(([v]) => v !== 'customize' || e?.mySteamId).map(([v, label, d]) => h('button', {
      class: `me-item ${(v === 'customize' ? state.view === 'overview' && state.ovEdit : state.view === v) ? 'on' : ''}`,
      onclick: () => {
        if (v === 'customize') { if (state.view !== 'overview') showView('overview'); closeMeMenu(); return customizeOverview(); }
        showView(v);
      },
    }, icon(d), label)));
  $('#meMenu').classList.remove('hidden');
  $('#gearBtn').classList.add('open');
}
function closeMeMenu() {
  $('#meMenu').classList.add('hidden');
  $('#gearBtn').classList.remove('open');
}
document.addEventListener('mousedown', e => { if (!e.target.closest('.me-wrap')) closeMeMenu(); });
document.addEventListener('keydown', e => {
  if (e.target.closest('.cmp-menu, .pick-btn, .pick-seg')) return;
  if (e.key === 'Escape' && !$('#meMenu').classList.contains('hidden')) closeMeMenu(); });

async function refreshEnv() {
  state.env = await api.env();
  renderStatus();
}

// ---------- Demos ----------
$('#demoSearch').addEventListener('input', e => { state.search = e.target.value.toLowerCase(); renderDemoList(); });
$('#filterDemos').addEventListener('click', () => { state.mf.open = !state.mf.open; renderDemoList(); });
$('#refreshDemos').addEventListener('click', () => loadDemos());
$('#githubBtn').addEventListener('click', () => api.openGithub());

async function loadDemos() {
  $('#demoListSub').textContent = 'Scanning…';
  state.demos = await guard(() => api.listDemos()) || [];
  // Demos the parser already rejected stay rejected (until the app's parser changes): don't retry them.
  for (const d of state.demos) if (d.failure) d.failed = true;
  if (state.demo) state.demo = state.demos.find(d => d.path === state.demo.path) || state.demo;
  renderDemoList();
  loadProfile();
  backgroundAnalyze();
}

// My per-match numbers (overview, maps). Reloaded as background parsing adds matches.
async function loadProfile() {
  const p = await api.profile().catch(e => ({ error: e.message, matches: [] }));
  state.profile = p;
  state.players = null; // the player search index is rebuilt on next use
  if (state.cmp) state.cmp.playersStale = true; // retain the old picker list while refreshing
  renderMeCard();
  if (state.who) loadOther();
  else if (state.view === 'overview') renderOverview();
  if (state.view === 'maps' && !state.mp.map) renderMaps();
  if (state.view === 'aim') renderAimPage();
  if (state.view === 'compare') renderCompare();
}
let profileTimer = 0;
const reloadProfileSoon = () => { clearTimeout(profileTimer); profileTimer = setTimeout(loadProfile, 1500); };

// Another player's numbers over all my demos they are in, when the overview shows them (player search,
// teammates, scoreboard). state.who is their SteamID, null for me.
state.who = null;
state.other = null;
const shownProfile = () => (state.who ? state.other : state.profile);
async function loadOther() {
  const who = state.who;
  if (!who) return;
  const p = await api.profile(who).catch(e => ({ error: e.message, steamid: who, matches: [] }));
  if (state.who !== who) return;
  state.other = p;
  renderMeCard();
  rerender();
}
function selectPlayer(steamid) {
  const who = !steamid || steamid === state.env?.mySteamId ? null : steamid;
  const changed = state.who !== who;
  const povChanged = state.view === 'matches' && state.analysis &&
    state.analysis.player?.steamid !== (who || state.env?.mySteamId);
  if (changed) {
    state.who = who;
    state.other = null;
    if (who) loadOther();
    renderMeCard();
  }
  if (changed || povChanged) {
    state.demoRequest = (state.demoRequest || 0) + 1;
    state.analyzing = false;
    state.analysis = null;
    state.analysisError = null;
  }
  rerender();
}
function openPlayer(steamid) {
  selectPlayer(steamid);
  showView('overview');
  $('#view-overview').scrollTop = 0;
}

// Parses demos one by one in the background so the list can show map + highlight counts.
let bgRunning = false;
async function backgroundAnalyze() {
  if (bgRunning) return;
  bgRunning = true;
  try {
    for (;;) {
      const next = state.demos.find(d => !d.summary && !d.failed);
      if (!next) break;
      try {
        const a = await api.analyze(next.path);
        next.summary = { map: a.map, highlights: a.highlights?.length ?? null, best: Math.max(0, ...(a.highlights || []).map(x => x.score)), score: a.score, stats: a.stats };
        reloadProfileSoon();
      } catch (e) {
        next.failed = true;
        const m = /Rush match \((\w+)\)/.exec(e.message);
        if (m) next.failure = { map: m[1] };
      }
      renderDemoList();
    }
  } finally { bgRunning = false; renderDemoList(); }
}

// The name shown for a demo: the user's custom name, else the map (once known), else the file name.
function demoTitle(d) {
  if (d.customName) return d.customName;
  if (d.summary) return mapName(d.summary.map);
  if (isRush(d)) return 'Rush match';
  return /^match730_/.test(d.name) ? 'Premier / MM match' : d.name.replace(/.dem$/i, '');
}

// Swaps a title element for a text box; Enter or leaving the box saves, Escape cancels.
function editName(d, el) {
  const input = h('input', { type: 'text', class: 'name-edit', value: d.customName || '', placeholder: d.summary ? mapName(d.summary.map) : d.name.replace(/.dem$/i, ''), maxlength: 80 });
  let done = false;
  const finish = async save => {
    if (done) return;
    done = true;
    if (save && input.value.trim() !== (d.customName || '')) {
      const name = await guard(() => api.renameDemo(d.path, input.value));
      if (name !== undefined) for (const x of state.demos) if (x.id === d.id) x.customName = name;
      d.customName = name ?? d.customName;
    }
    renderDemoList();
    if (state.demo?.id === d.id) renderDetail();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); e.stopPropagation(); });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', e => e.stopPropagation());
  el.replaceWith(input);
  input.focus();
  input.select();
}

const PENCIL = '<path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>';

const isRush = d => /^rush/i.test(d?.failure?.map || '') || /Rush match/.test(d === state.demo ? state.analysisError || '' : '');

function playerDemos() {
  if (!state.who) return state.demos;
  const ids = new Set((state.other?.matches || []).map(m => m.id));
  return state.demos.filter(d => ids.has(d.id));
}

// ---------- Match list filters (the Filter button next to the search) ----------
// A match not read yet has no map, score or rating, so any filter on those hides it until it is read.
const MF_DEFAULTS = { result: 'all', map: 'all', mode: 'all', period: 'all', rating: 'all', highlights: 'all', source: 'all' };
state.mf = { open: false, ...MF_DEFAULTS };
const isValveDemo = d => /^match730_/.test(d.name);
const demoScore = (d, me) => (state.who && me?.score ? { mine: me.score[0], enemy: me.score[1] } : d.summary?.score);

// Which choices make sense for these demos; a filter with one choice is hidden (and reset).
function demoFilterOptions(demos, mine) {
  const maps = [...new Set(demos.map(d => d.summary?.map || mine.get(d.id)?.map).filter(Boolean))].sort((a, b) => mapName(a).localeCompare(mapName(b)));
  const modes = [...new Set(demos.map(d => mine.get(d.id)?.mode).filter(Boolean))].sort();
  const sources = new Set(demos.map(d => (isValveDemo(d) ? 'valve' : 'other')));
  const f = state.mf;
  if (!maps.includes(f.map)) f.map = 'all';
  if (!modes.includes(f.mode) || modes.length < 2) f.mode = 'all';
  if (sources.size < 2) f.source = 'all';
  if (state.who) f.highlights = 'all'; // highlight counts are for my own point of view
  return { maps, modes: modes.length > 1 ? modes : [], sources: sources.size > 1, highlights: !state.who };
}
const demoFilterCount = () => Object.keys(MF_DEFAULTS).filter(k => state.mf[k] !== MF_DEFAULTS[k]).length;

function filterDemos(demos, mine) {
  const f = state.mf;
  let list = demos.filter(d => {
    const s = d.summary, me = mine.get(d.id), sc = demoScore(d, me);
    if (f.result !== 'all' && (!sc || resultOf(sc.mine, sc.enemy) !== f.result)) return false;
    if (f.map !== 'all' && (s?.map || me?.map) !== f.map) return false;
    if (f.mode !== 'all' && me?.mode !== f.mode) return false;
    if (f.source !== 'all' && (isValveDemo(d) ? 'valve' : 'other') !== f.source) return false;
    if (f.rating !== 'all') {
      const r = me?.rating;
      if (r == null || (f.rating === 'low' ? r >= 1 : r < +f.rating)) return false;
    }
    if (f.highlights !== 'all' && (!s?.highlights || (f.highlights !== 'some' && Math.round((s.best || 0) / 25) < +f.highlights))) return false;
    return true;
  });
  if (/d$/.test(f.period)) { const since = Date.now() - parseInt(f.period, 10) * 86400000; list = list.filter(d => d.date >= since); }
  else if (f.period !== 'all') { const keep = new Set([...list].sort((a, b) => b.date - a.date).slice(0, +f.period)); list = list.filter(d => keep.has(d)); }
  return list;
}

let demoFiltersKey = '';
function renderDemoFilters(opts) {
  const f = state.mf, el = $('#demoFilters'), btn = $('#filterDemos'), n = demoFilterCount();
  btn.classList.toggle('on', f.open || n > 0);
  btn.setAttribute('aria-expanded', String(f.open));
  btn.title = n ? `Filter matches (${n} active)` : 'Filter matches';
  $('#filterCount').textContent = n || '';
  // Rebuilt only when the choices change, so a menu stays open while background reading refreshes the list.
  const key = JSON.stringify([f.open, opts]);
  if (key === demoFiltersKey) return;
  demoFiltersKey = key;
  el.classList.toggle('hidden', !f.open);
  if (!f.open) { el.replaceChildren(); return; }
  const svg = name => () => pickSvg(PICK_ICONS[name]);
  const row = (label, k, options, icon) => [h('span', { class: 'mf-label' }, label),
    select(f[k], options, v => { f[k] = v; renderDemoList(); }, { seg: false, icon, noun: label.toLowerCase() === 'map' ? 'maps' : 'options' })];
  el.replaceChildren(
    ...row('Result', 'result', [['all', 'Any result'], ['w', 'Wins'], ['l', 'Losses'], ['d', 'Draws']], () => pickSvg(PICK_ICONS.trophy)),
    ...(opts.maps.length > 1 ? row('Map', 'map', [['all', 'All maps'], ...opts.maps.map(m => [m, mapName(m)])], v => pickMap(v)) : []),
    ...(opts.modes.length ? row('Mode', 'mode', [['all', 'All modes'], ...opts.modes.map(m => [m, m])], v => pickSvg(PICK_ICONS[v === 'Wingman' ? 'user' : 'users'])) : []),
    ...row('Period', 'period', PERIODS, v => pickSvg(PICK_ICONS[v === 'all' ? 'clock' : 'calendar'])),
    ...row('Rating', 'rating', [['all', 'Any rating'], ['1.2', '1.20 and above'], ['1', '1.00 and above'], ['low', 'Below 1.00']], svg('speed')),
    ...(opts.highlights ? row('Highlights', 'highlights', [['all', 'Any'], ['some', 'With highlights'], ['3', '★★★ or better'], ['4', '★★★★ or better']], svg('star')) : []),
    ...(opts.sources ? row('Source', 'source', [['all', 'All demos'], ['valve', 'Valve matches'], ['other', 'Other demos']], svg('film')) : []),
    h('div', { class: 'mf-foot' }, h('button', { class: 'link-btn', onclick: clearDemoFilters }, 'Clear filters')),
  );
}
function clearDemoFilters() {
  Object.assign(state.mf, MF_DEFAULTS);
  demoFiltersKey = ''; // the pickers show the old values until rebuilt
  renderDemoList();
}

function renderDemoList() {
  const q = state.search;
  const demos = playerDemos();
  const mine = new Map((shownProfile()?.matches || []).map(m => [m.id, m]));
  renderDemoFilters(demoFilterOptions(demos, mine));
  const list = filterDemos(demos.filter(d => !q || d.name.toLowerCase().includes(q) || mapName(d.summary?.map).toLowerCase().includes(q) || (d.customName || '').toLowerCase().includes(q)), mine);
  const filtered = demoFilterCount() > 0;
  const pending = state.demos.filter(d => !d.summary && !d.failed).length;
  $('#matchCount').textContent = state.demos.length || '';
  $('#demoListSub').replaceChildren(
    playerMenu(),
    h('span', {}, list.length !== demos.length ? `${list.length} of ${demos.length} matches` : `${demos.length} match${demos.length === 1 ? '' : 'es'}`),
    state.who ? ` Matches with ${state.other?.name || 'this player'}` : '',
    pending ? h('span', {}, ' · ', h('span', { class: 'spinner', style: { width: '11px', height: '11px', borderWidth: '2px' } }), ` analyzing ${pending}…`) : '',
  );
  const empty = !list.length && demos.length ? h('div', { class: 'demos-empty' },
    filtered ? 'No matches for these filters' : 'No matches found',
    filtered ? h('button', { class: 'link-btn', onclick: clearDemoFilters }, 'Clear filters') : null) : null;
  $('#demos').replaceChildren(...(empty ? [empty] : []), ...list.map(d => {
    const s = d.summary;
    const me = mine.get(d.id);
    const sc = demoScore(d, me);
    const res = sc ? resultOf(sc.mine, sc.enemy) : null;
    const isMM = isValveDemo(d);
    const title = h('div', { class: 'demo-title', title: 'Double-click to rename', ondblclick: e => { e.stopPropagation(); editName(d, title); } }, demoTitle(d));
    const where = isRush(d) ? 'could not be read' : isMM ? 'Valve match' : d.name.replace(/\.dem$/i, '');
    return h('div', { class: `demo res-${res || 'none'} ${state.demo?.path === d.path ? 'active' : ''}`, onclick: () => openDemo(d) },
      mapThumb(s?.map, s ? null : isRush(d) ? 'RSH' : d.failed ? '!' : '…'),
      h('div', { style: { minWidth: 0 } },
        title,
        h('div', { class: 'demo-meta', title: `${fmtDate(d.date)}
${d.path}` }, `${fmtShort(d.date)} · ${d.customName && s ? mapName(s.map) : where}`),
      ),
      h('div', { class: 'demo-right' },
        sc ? h('div', { class: `demo-score score-${res}` }, `${sc.mine}:${sc.enemy}`) : h('div', { class: 'demo-score score-d' }, s ? '—' : ''),
        me ? h('div', { class: 'demo-kd' }, `${me.kills}–${me.deaths}`, me.rating != null ? h('span', { class: `rtg ${ratingClass(me.rating)}` }, me.rating.toFixed(2)) : null)
          : s?.stats ? h('div', { class: 'demo-kd' }, `${s.stats.kills}–${s.stats.deaths}`) : null,
      ));
  }));
  if (state.view === 'matches' && (!state.who || state.other)) {
    if (!demos.some(d => d.id === state.demo?.id)) {
      if (demos[0]) openDemo(demos[0]);
      else { state.demoRequest = (state.demoRequest || 0) + 1; state.demo = null; state.analysis = null; state.analyzing = false; renderDetail(); }
    } else if (state.demoSelection !== state.who || (!state.analysis && !state.analyzing && !state.analysisError)) openDemo(state.demo);
  }
}

// Official emblem, with initials until the art is ready.
function mapThumb(map, fallback) {
  return h('div', { class: 'map-thumb', style: { '--c': mapColor(map) } },
    map ? mapEmblem(map, 'map-thumb-emblem') : null,
    h('span', {}, map ? mapName(map).slice(0, 3).toUpperCase() : fallback));
}

async function openDemo(d, player = state.who || undefined, tab) {
  if (state.demo?.id !== d.id) { state.stats = null; state.tab = tab || 'scoreboard'; resetZoom(state.heat.view); resetZoom(state.radar.view); }
  else if (tab) state.tab = tab;
  // Set before showing the page, which would otherwise open the newest match (on its scoreboard) first.
  if (state.who && state.other && !playerDemos().some(x => x.id === d.id)) {
    d = playerDemos()[0];
    if (!d) return;
  }
  const request = state.demoRequest = (state.demoRequest || 0) + 1;
  state.demo = d;
  state.demoSelection = state.who;
  state.analyzing = true;
  state.analysis = null;
  state.analysisError = null;
  if (state.view !== 'matches') showView('matches');
  state.selected.clear();
  renderDemoList();
  renderDetail();
  try {
    const analysis = await api.analyze(d.path, player || undefined);
    if (state.demoRequest !== request) return;
    state.analysis = analysis;
    state.player = state.analysis.player || null;
    // preselect strong highlights that weren't clipped yet
    for (const hl of state.analysis.highlights || []) if (hl.score >= 40 && !clipsOf(hl).length) state.selected.add(hl.id);
    state.analysisError = null;
  } catch (e) { if (state.demoRequest !== request) return; state.analysisError = e.message; }
  state.analyzing = false;
  renderDetail();
  renderStatus();
}

function renderDetail() {
  pageBackdrop();
  const el = $('#detail');
  if (!state.demo) {
    el.replaceChildren(h('div', { class: 'empty' }, icon(ICONS.demo, 'class="big"'), h('h2', {}, 'Pick a match'),
      h('div', {}, 'Your Premier & matchmaking demos are found automatically. Download them in CS2 from Watch → Your Matches.')));
    return;
  }
  if (state.analyzing || (state.who && !state.other)) {
    el.replaceChildren(h('div', { class: 'empty' }, h('span', { class: 'spinner', style: { width: '28px', height: '28px' } }), h('h2', {}, 'Reading demo…'), h('div', {}, 'Reading rounds, kills and stats. Each demo is only read once.')));
    return;
  }
  const a = state.analysis;
  if (!a) {
    el.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Could not read this demo'),
      h('div', {}, isRush(state.demo)
        ? 'This Rush demo could not be read. If CS2 changed the Rush format again, the demo parser needs another update.'
        : 'The demo parser does not understand this file. This happens with new game modes or corrupted downloads.'),
      state.analysisError ? h('div', { class: 'err-box' }, state.analysisError) : null));
    return;
  }

  const d = state.demo;
  const playerSelect = cmpMenu({
    value: a.playerFound ? a.player?.steamid : '', search: true,
    trigger: a.playerFound ? a.player?.name : 'Choose a player…',
    items: [...a.players].sort((x, y) => x.name.localeCompare(y.name)).map(p => ({
      value: p.steamid, label: p.name,
      icon: () => avatar(p.name, p.steamid, 'sm'),
    })),
    onpick: steamid => selectPlayer(steamid),
  });
  playerSelect.setAttribute('aria-label', 'Point of view');

  const res = a.score ? resultOf(a.score.mine, a.score.enemy) : 'd';
  // Numbers of the point-of-view player: from the scoreboard once it's loaded (it has ADR and rating).
  const sb = matchStats()?.value?.teams.flatMap(t => t.players).find(p => p.steamid === a.player?.steamid);
  const stat = (k, v, cls = '') => h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: `v ${cls}` }, v));
  const hero = h('div', { class: 'hero', style: { '--hero-c': mapColor(a.map) } },
    h('div', { class: 'hero-top' },
      h('div', { class: 'hero-title' },
        h('div', { class: 'hero-kicker' }, d.customName ? mapName(a.map) : /^match730_/.test(d.name) ? 'Valve match' : 'Demo', a.playerFound ? h('span', { class: `result-pill r-${res}` }, res === 'w' ? 'Win' : res === 'l' ? 'Loss' : 'Draw') : null),
        h('div', { class: 'title-row' },
          h('h1', {}, d.customName || mapName(a.map)),
          h('button', { class: 'icon-btn rename', title: 'Rename this match (only in DemoLab, the file keeps its name)', onclick: e => editName(d, e.currentTarget.previousSibling) }, icon(PENCIL))),
        h('div', { class: 'sub' }, `${fmtDate(d.date)} · ${a.rounds} rounds · ${fmtSize(d.size)}`),
      ),
      a.playerFound ? h('div', { class: 'stat-row' },
        stat('Score', `${a.score.mine}:${a.score.enemy}`, `score-${res}`),
        stat('K–D', sb ? `${sb.kills}–${sb.deaths}` : `${a.stats.kills}–${a.stats.deaths}`),
        sb ? stat('ADR', sb.adr.toFixed(0)) : null,
        stat('HS %', `${sb ? sb.hsPct : a.stats.hsPct}%`),
        sb ? stat('Rating', sb.rating == null ? '—' : sb.rating.toFixed(2), ratingClass(sb.rating)) : null,
      ) : null,
    ),
    // Rounds and the point-of-view picker share one band; the picker drops under the rounds when they need the width.
    h('div', { class: 'hero-foot' },
      roundStrip(),
      h('div', { class: 'player-pick' }, 'Point of view', playerSelect,
        viewInCs2Button('View in CS2', 'btn', 'Opens this demo in CS2 (through HLAE) at the first round, in the eyes of the point-of-view player',
          () => ({ name: a.player?.name }), 'The demo is playing in the CS2 window.'))),
  );

  const tab = state.tab;
  const nHl = a.highlights?.length || 0;
  const tabs = h('div', { class: 'match-tabs' }, ...MATCH_TABS.map(([k, l]) =>
    h('button', { class: tab === k ? 'on' : '', onclick: () => { state.tab = k; renderDetail(); } }, l,
      k === 'highlights' && nHl ? h('span', { class: 'tab-count' }, nHl) : null)));
  const body = tab === 'scoreboard' ? scoreboardView()
    : tab === 'duels' ? duelsView()
      : tab === 'heatmap' ? heatmapView()
        : tab === 'radar' ? radarView()
          : tab === 'economy' ? economyView()
          : tab === 'deaths' ? deathsView()
          : tab === 'aim' ? aimView()
          : tab === 'weapons' ? weaponsView()
          : tab === 'integrity' ? integrityView()
            : highlightsView(a);
  el.replaceChildren(
    h('div', { class: 'detail-scroll' }, hero, tabs, ...[body].flat()),
    ...(tab === 'highlights' ? [actionBar()] : []),
  );
}

const MATCH_TABS = [['scoreboard', 'Scoreboard'], ['duels', 'Duels'], ['economy', 'Economy'], ['deaths', 'Deaths'], ['aim', 'Aim'], ['weapons', 'Weapons'], ['heatmap', 'Heatmap'], ['radar', 'Replay'], ['integrity', 'Integrity'], ['highlights', 'Highlights & clips']];
state.tab = 'scoreboard';

function highlightsView(a) {
  const hls = a.highlights || [];
  const list = !a.playerFound
    ? [h('div', { class: 'empty' }, h('h2', {}, 'You are not in this demo'), h('div', {}, 'Pick the player whose highlights you want above.'))]
    : !hls.length
      ? [h('div', { class: 'empty' }, h('h2', {}, 'No highlights in this match'), h('div', {}, 'No multi-kills, clutches or special kills with the current rules. You can loosen them in Settings.'))]
      : [h('div', { class: 'mhl-grid' }, ...hls.map(hl => highlightCard(hl)))]; // two per row on wide windows: a row is mostly empty otherwise
  const allOn = hls.length && hls.every(x => state.selected.has(x.id));
  return [
    hls.length ? h('div', { class: 'section-head' },
      h('h3', {}, 'Highlights'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'link-btn', onclick: () => { allOn ? state.selected.clear() : hls.forEach(x => state.selected.add(x.id)); renderDetail(); } }, allOn ? 'Select none' : 'Select all'),
    ) : null,
    ...list,
  ];
}

// ---------- Match stats (scoreboard, duels) ----------
// Loaded once per demo when a stats tab is first shown; computed in the main process from cached data.
function matchStats() {
  const d = state.demo;
  if (state.stats?.id === d.id) return state.stats;
  if (state.statsLoading !== d.id) {
    state.statsLoading = d.id;
    api.stats(d.path)
      .then(v => { state.stats = { id: d.id, value: v }; })
      .catch(e => { state.stats = { id: d.id, error: e.message }; })
      .finally(() => { state.statsLoading = null; if (state.demo?.id === d.id) renderDetail(); });
  }
  return null;
}

function statsPending() {
  const st = matchStats();
  if (!st) return h('div', { class: 'empty' }, h('span', { class: 'spinner', style: { width: '24px', height: '24px' } }), h('h2', {}, 'Computing stats…'));
  if (st.error) return h('div', { class: 'empty' }, h('h2', {}, 'No stats for this demo'), h('div', { class: 'err-box' }, st.error));
  return null;
}

const teamLabel = t => t.mine ? 'Your team' : 'Opponents';
const pick = steamid => () => { if (state.analysis?.player?.steamid !== steamid) openDemo(state.demo, steamid); };
const ratingClass = r => r == null ? '' : r >= 1.15 ? 'good' : r < 0.85 ? 'bad' : '';

// [header, tooltip, sort value, display (optional), cell class (optional)]
// The compact view shows the first SB_BASIC columns plus Rating.
const SB_COLS = [
  ['K', 'Kills', p => p.kills],
  ['D', 'Deaths', p => p.deaths],
  ['A', 'Assists (flash assists are counted separately, see FA)', p => p.assists],
  ['+/-', 'Kills minus deaths', p => p.diff, p => (p.diff > 0 ? '+' : '') + p.diff, p => p.diff > 0 ? 'good' : p.diff < 0 ? 'bad' : ''],
  ['K/D', 'Kills per death', p => p.kd, p => p.kd.toFixed(2)],
  ['ADR', 'Average damage per round', p => p.adr, p => p.adr.toFixed(1)],
  ['HS%', 'Share of kills that were headshots', p => p.hsPct, p => p.hsPct + '%'],
  ['KAST', 'Rounds with a Kill, Assist, Survival or Trade', p => p.kast, p => p.kast.toFixed(0) + '%'],
  ['Rating', 'Approximation of HLTV Rating 2.0 (HLTV does not publish its formula; usually within ±0.02)', p => p.rating ?? 0, p => p.rating == null ? '—' : p.rating.toFixed(2), p => ratingClass(p.rating)],
  ['FK', 'First kills (opening duels won)', p => p.firstKills],
  ['FD', 'First deaths (opening duels lost)', p => p.firstDeaths],
  ['Multi', 'Rounds with 2 / 3 / 4 / 5 kills', p => p.multi[2] + 2 * p.multi[3] + 4 * p.multi[4] + 8 * p.multi[5], p => [2, 3, 4, 5].map(n => p.multi[n]).join(' / ')],
  ['Clutch', 'Clutches won / played (last player alive on the team)', p => p.clutches.won * 10 + p.clutches.best, p => `${p.clutches.won} / ${p.clutches.played}`],
  ['Trades', 'Trade kills: killing an enemy who had just killed a teammate', p => p.tradeKills],
  ['UD', 'Utility damage (HE and molotov/incendiary)', p => p.utilityDamage],
  ['EF', 'Enemies flashed (for at least 0.5 s)', p => p.enemiesFlashed],
  ['FA', 'Flash assists', p => p.flashAssists],
];
const SB_BASIC = 9; // K … Rating

// Lenses: the same rows, another set of columns after K, D, A and +/-.
// [header, tooltip, sort value, display, cell class, warning level (optional)]
const sbAvg = (a, b) => (b ? a / b : null);
const sbFix = (v, d = 1, unit = '') => (v == null ? '—' : `${v.toFixed(d)}${unit}`);
const SB_UTILITY = [
  ['Flash', 'Flashbangs thrown', p => p.thrown?.flash ?? 0],
  ['EF', 'Enemies flashed (for at least 0.5 s)', p => p.enemiesFlashed],
  ['Blind', 'Average time each flashed enemy stayed blind', p => sbAvg(p.enemyBlindTime, p.enemiesFlashed) ?? -1, p => sbFix(sbAvg(p.enemyBlindTime, p.enemiesFlashed), 2, ' s')],
  ['EF / flash', 'Enemies flashed per flashbang thrown', p => sbAvg(p.enemiesFlashed, p.thrown?.flash) ?? -1, p => sbFix(sbAvg(p.enemiesFlashed, p.thrown?.flash), 2)],
  ['FA', 'Flash assists', p => p.flashAssists],
  ['HE', 'HE grenades thrown', p => p.thrown?.he ?? 0],
  ['HE dmg', 'Average damage to enemies per HE grenade thrown', p => sbAvg(p.heDamage, p.thrown?.he) ?? -1, p => sbFix(sbAvg(p.heDamage, p.thrown?.he))],
  ['Molly', 'Molotovs and incendiaries thrown', p => p.thrown?.fire ?? 0],
  ['Fire dmg', 'Average damage to enemies per molotov or incendiary thrown', p => sbAvg(p.fireDamage, p.thrown?.fire) ?? -1, p => sbFix(sbAvg(p.fireDamage, p.thrown?.fire))],
  ['Smoke', 'Smoke grenades thrown', p => p.thrown?.smoke ?? 0],
  ['UD', 'Utility damage to enemies (HE and molotov/incendiary)', p => p.utilityDamage],
];
// Flags: past what about 1 player in 20 does in a match (231 demos of the user's lobbies, Nov 2026).
const SB_BEHAVIOUR = [
  ['TDMG', 'Damage dealt to teammates, by guns and grenades. Flagged from 100.', p => p.teamDamage ?? 0, null, null, p => (p.teamDamage >= 100 ? 'unusual' : null)],
  ['TK', 'Teammates killed. Flagged from 1.', p => p.teamKills, null, null, p => (p.teamKills >= 1 ? 'unusual' : null)],
  ['TF', 'Teammates flashed (for at least 0.5 s). Flagged from 8.', p => p.teamFlashed ?? 0, null, null, p => (p.teamFlashed >= 8 ? 'unusual' : null)],
  ['Team blind', 'Seconds teammates spent blind from this player’s flashbangs, added up', p => p.teamBlindTime ?? 0, p => (p.teamBlindTime ? `${p.teamBlindTime.toFixed(1)} s` : '0')],
  ['HE-T', 'HE grenade damage to teammates', p => p.teamHeDamage ?? 0],
  ['Fire-T', 'Molotov and incendiary damage to teammates', p => p.teamFireDamage ?? 0],
];
const SB_LENSES = [['performance', 'Performance'], ['utility', 'Utility'], ['behaviour', 'Behaviour']];
const SB_DEFAULT_SORT = { performance: 'Rating', utility: 'UD', behaviour: 'TDMG' };

// The Integrity result for the scoreboard's warnings, only if this match was already checked
// (the check itself takes about 10 s, so the scoreboard never starts it).
function sbIntegrity() {
  const d = state.demo;
  if (state.integ?.id === d.id && state.integ.value) return state.integ.value;
  if (state.sbInteg?.id === d.id) return state.sbInteg.value;
  if (state.sbIntegLoading !== d.id) {
    state.sbIntegLoading = d.id;
    api.integrityCached(d.path)
      .then(v => { state.sbInteg = { id: d.id, value: v }; })
      .catch(() => { state.sbInteg = { id: d.id, value: null }; })
      .finally(() => { if (state.sbIntegLoading === d.id) state.sbIntegLoading = null; if (state.demo?.id === d.id && state.tab === 'scoreboard' && state.sbInteg?.value) renderDetail(); });
  }
  return null;
}
const openIntegrity = steamid => { state.integPlayer = steamid; state.tab = 'integrity'; renderDetail(); };
// One player's integrity warning: level and the signals behind it.
function integWarn(ip) {
  if (!ip || ip.level === 'normal') return null;
  const why = ip.signals.filter(s => s.level !== 'normal').map(s => `${s.label}: ${s.display}`);
  return { level: ip.level, text: `Integrity: ${WARN_LABEL[ip.level].toLowerCase()} · ${why.join(' · ')}\nNot proof. Click to see the moments behind it.` };
}

function scoreboardView() {
  const pending = statsPending();
  if (pending) return pending;
  const st = state.stats.value;
  const lens = SB_LENSES.some(([k]) => k === state.sbLens) ? state.sbLens : 'performance';
  const detailed = !!state.sbDetailed;
  const integ = sbIntegrity();
  const integBy = new Map((integ?.players || []).map(p => [p.steamid, p]));
  const integCol = ['Integrity', 'Overall result of the Integrity check (aim and game-sense anomalies). Not proof.', p => integBy.get(p.steamid)?.points ?? -1,
    p => { const w = integWarn(integBy.get(p.steamid)); return !integ ? '—' : !integBy.has(p.steamid) ? '—' : w ? [warnMark(w.level, w.text), WARN_LABEL[w.level]] : h('span', { class: 'integ-ok-text' }, 'Normal'); }];
  const cols = lens === 'utility' ? [...SB_COLS.slice(0, 4), ...SB_UTILITY]
    : lens === 'behaviour' ? [...SB_COLS.slice(0, 4), ...SB_BEHAVIOUR, integCol]
      : detailed ? SB_COLS : SB_COLS.slice(0, SB_BASIC);
  const sort0 = state.sbSort || { col: 'Rating', dir: -1 };
  const sort = cols.some(c => c[0] === sort0.col) ? sort0 : { col: SB_DEFAULT_SORT[lens], dir: -1 };
  const col = cols.find(c => c[0] === sort.col) || cols[0];
  const me = state.analysis?.player?.steamid;
  // Both sides, or only what everyone did as CT / as T (like HLTV). Older results have no `sides`.
  const side = st.sides && state.sbSide in st.sides ? state.sbSide : null;
  const teams = side ? st.sides[side].teams : st.teams;
  let flagged = false;
  const cellOf = ([, , val, fmt, cls, warn], p) => {
    const w = warn?.(p);
    if (w) flagged = true;
    return h('td', { class: [cls ? cls(p) : '', w ? `flag-${w}` : ''].join(' ').trim() }, w ? warnMark(w, 'Flagged: hurts the team') : null, fmt ? fmt(p) : val(p));
  };
  const table = t => {
    const other = teams.find(o => o !== t);
    // On one side the team score is the rounds won on it, so compare it with the rounds lost there.
    const lost = side ? t.played - t.score : other.score;
    const rows = [...t.players].sort((x, y) => sort.dir * (col[2](x) - col[2](y)) || x.name.localeCompare(y.name));
    return h('table', { class: `sb sb-score lens-${lens} ${detailed || lens !== 'performance' ? 'detailed' : ''}` },
      h('thead', {}, h('tr', {},
        h('th', { class: 'team' },
          h('span', { class: `team-score score-${t.score > lost ? 'w' : t.score < lost ? 'l' : 'd'}`, title: side ? `Rounds won as ${side}: ${t.score} of ${t.played}` : null }, side ? `${t.score}–${lost}` : t.score),
          teamLabel(t), side
            ? h('span', { class: `side side-${side}` }, `as ${side} · ${t.played} rounds`)
            : h('span', { class: `side side-tag side-${t.startSide}`, title: `Started on the ${t.startSide === 'T' ? 'Terrorist' : 'Counter-Terrorist'} side` }, 'started', sideIcon(t.startSide))),
        ...cols.map(([k, tip]) => h('th', {
          title: tip, class: `${sort.col === k ? 'sorted' : ''} ${k === 'Multi' || k === 'Clutch' ? 'wide' : ''}`,
          onclick: () => { state.sbSort = { col: k, dir: sort.col === k ? -sort.dir : -1 }; renderDetail(); },
        }, k, sort.col === k ? (sort.dir < 0 ? ' ▾' : ' ▴') : '')))),
      h('tbody', {}, ...rows.map(p => {
        const w = integWarn(integBy.get(p.steamid));
        return h('tr', { class: p.steamid === me ? 'me' : '', title: `View the match as ${p.name}`, onclick: pick(p.steamid) },
          h('td', { class: 'name' }, steamAvatar(p.name, p.steamid, 'sm'), p.name,
            w ? h('button', { class: 'sb-warn', title: w.text, onclick: e => { e.stopPropagation(); openIntegrity(p.steamid); } }, warnMark(w.level, w.text)) : null,
            h('button', { class: 'sb-profile', title: `${p.name}’s stats over all your demos`, onclick: e => { e.stopPropagation(); openPlayer(p.steamid); } }, icon(ICONS.stats))),
          ...cols.map(c => cellOf(c, p)));
      })),
    );
  };
  const tables = teams.map(t => h('div', { class: 'sb-wrap' }, table(t)));
  const anyWarn = !!integ?.players.some(p => p.level !== 'normal');
  return [
    h('div', { class: 'section-head' }, h('h3', {}, 'Scoreboard'),
      h('div', { class: 'tabs sb-lens', title: 'Which numbers to show next to kills and deaths' }, ...SB_LENSES.map(([k, l]) =>
        h('button', { class: lens === k ? 'on' : '', 'aria-pressed': String(lens === k), onclick: () => { state.sbLens = k; renderDetail(); } }, l))),
      lens === 'performance' ? h('button', { class: 'chip-toggle sb-mode', 'aria-pressed': String(detailed), title: 'Switch scoreboard detail', onclick: () => { state.sbDetailed = !detailed; renderDetail(); } }, pickSvg(PICK_ICONS[detailed ? 'layers' : 'list']), detailed ? 'Advanced' : 'Simple') : null,
      st.sides ? h('div', { class: 'tabs', title: 'Count everything, or only the rounds each player spent on one side' }, ...[[null, 'Both sides'], ['T', 'T side'], ['CT', 'CT side']].map(([v, l]) =>
        h('button', { class: `${side === v ? 'on' : ''} ${v ? 'side-' + v : ''}`, 'aria-pressed': String(side === v), title: l, 'aria-label': l, onclick: () => { state.sbSide = v; renderDetail(); } }, sideIcon(v || 'both')))) : null,
      h('span', { class: 'spacer' }), h('span', { class: 'hint' }, 'Sort by any column · click a player to see the match as them · the bars icon opens their stats')),
    lens === 'behaviour' && !integ ? h('div', { class: 'integ-note sb-integ-note' }, 'This match’s aim has not been checked yet, so the Integrity column and the warnings next to names are empty. ',
      h('button', { class: 'btn', onclick: () => { state.tab = 'integrity'; renderDetail(); } }, 'Check it now (about 10 s)')) : null,
    ...tables,
    warnKey({ rating: lens === 'performance', aim: anyWarn, behaviour: lens === 'behaviour' || flagged }),
  ];
}

function duelsView() {
  const pending = statsPending();
  if (pending) return pending;
  const st = state.stats.value;
  const mode = state.duelMode || 'all';
  const m = mode === 'opening' ? st.openings : st.duels;
  const [rowsT, colsT] = st.teams;
  const n = (a, b) => m[a]?.[b] || 0;
  const me = state.analysis?.player?.steamid;
  const verdict = (k, d) => !k && !d ? 'none' : k > d ? 'good' : k < d ? 'bad' : 'even';
  const cell = (a, b) => {
    const k = n(a.steamid, b.steamid), d = n(b.steamid, a.steamid);
    return h('td', { class: `duel ${verdict(k, d)}`, style: { '--d': Math.min(1, Math.abs(k - d) / 4) }, title: `${a.name} killed ${b.name} ${k}×, died to them ${d}×` }, `${k}–${d}`);
  };
  const total = a => {
    let k = 0, d = 0;
    for (const b of colsT.players) { k += n(a.steamid, b.steamid); d += n(b.steamid, a.steamid); }
    return h('td', { class: `duel total ${verdict(k, d)}` }, `${k}–${d}`);
  };
  return [
    h('div', { class: 'section-head' },
      h('h3', {}, 'Duels'),
      h('div', { class: 'tabs' }, ...[['all', 'All kills'], ['opening', 'Opening duels']].map(([k, l]) =>
        h('button', { class: mode === k ? 'on' : '', onclick: () => { state.duelMode = k; renderDetail(); } }, l))),
      h('span', { class: 'spacer' }),
      h('span', { class: 'hint' }, `Row player's kills on the column player – deaths to them${mode === 'opening' ? ', first kill of each round only' : ''}.`)),
    h('div', { class: 'sb-wrap' }, h('table', { class: 'sb duels' },
      h('thead', {}, h('tr', {},
        h('th', { class: 'team lead' }, `${teamLabel(rowsT)} ↓  vs  ${teamLabel(colsT)} →`),
        ...colsT.players.map(b => h('th', { class: `duel-head ${b.steamid === me ? 'me' : ''}`, title: b.name },
          steamAvatar(b.name, b.steamid), h('span', { class: 'duel-name' }, b.name))),
        h('th', { class: 'duel-total', title: 'Kills–deaths in player duels (world and self damage are not duels)' }, 'Vs opponents', h('small', {}, 'kills–deaths')))),
      h('tbody', {}, ...rowsT.players.map(a => h('tr', { class: a.steamid === me ? 'me' : '', onclick: pick(a.steamid) },
        h('td', { class: 'name', title: a.name }, steamAvatar(a.name, a.steamid, 'sm'), a.name),
        ...colsT.players.map(b => cell(a, b)),
        total(a)))))),
  ];
}

// ---------- Integrity (aim and game-sense anomalies) ----------
// Built once per demo in the main process (about 10 seconds the first time), then cached.
function integrityData() {
  const d = state.demo;
  if (state.integ?.id === d.id) return state.integ;
  if (state.integLoading !== d.id) {
    state.integLoading = d.id;
    state.integProgress = 0;
    state.integPhase = null;
    api.integrity(d.path)
      .then(v => { state.integ = { id: d.id, value: v }; })
      .catch(e => { state.integ = { id: d.id, error: e.message }; })
      .finally(() => { if (state.integLoading === d.id) state.integLoading = null; if (state.demo?.id === d.id && state.tab === 'integrity') renderDetail(); });
  }
  return null;
}
const integProgressText = () => state.integPhase === 'geometry'
  ? 'Downloading the map geometry first (57 MB, only once)…'
  : `${Math.round((state.integProgress || 0) * 100)}%`;
api.onIntegrityProgress(({ id, progress, phase }) => {
  if (state.integLoading !== id) return;
  state.integProgress = progress;
  state.integPhase = phase;
  const el = document.getElementById('integ-progress');
  if (el) el.textContent = integProgressText();
});

const INTEG_LEVEL = { normal: ['Normal', ''], unusual: ['Unusual', 'new'], very: ['Very unusual', 'bad'] };
const MOMENT_KIND = { snap: 'Aim without mouse', track: 'Followed through a wall', wallhit: 'Hit through a wall', contact: 'Aimed where they appeared' };

function integrityView() {
  const st = integrityData();
  if (!st) return h('div', { class: 'empty' }, spinner(24), h('h2', {}, 'Checking every player’s aim…'),
    h('div', {}, 'Going through every tick of the match: view angles, mouse movement and who could see whom through the map’s walls. Only the first time for each match: it takes about 10 seconds. ',
      h('b', { id: 'integ-progress' }, integProgressText())));
  if (st.error) return h('div', { class: 'empty' }, h('h2', {}, 'Could not check this demo'), h('div', { class: 'err-box' }, st.error));

  const { players } = st.value;
  if (!players.length) return h('div', { class: 'empty' }, h('h2', {}, 'No players to check'));
  const sel = players.find(p => p.steamid === state.integPlayer) || players[0];
  const teamName = p => p.team == null ? '' : p.team === st.value.myTeam ? 'Your team' : 'Opponents';
  const table = h('table', { class: 'sb integ' },
    h('thead', {}, h('tr', {},
      h('th', { class: 'team lead' }, 'Player', h('span', { class: 'team-key' }, h('i', { class: 'ally' }), 'your team', h('i', { class: 'foe' }), 'opponents')),
      h('th', { title: 'One very unusual signal, or two unusual ones, make a player very unusual' }, 'Overall'),
      ...sel.signals.map(c => h('th', { title: `${c.tip}\n\nNormal: ${c.normal}` }, c.label)),
      h('th', { title: 'Kills and headshot percentage, for context' }, 'K · HS%'))),
    h('tbody', {}, ...players.map(p => h('tr', { class: `${p.steamid === sel.steamid ? 'on' : ''} ${p.mine ? 'me' : ''} ${p.team == null ? '' : p.team === st.value.myTeam ? 'ally' : 'foe'}`, title: 'Show this player’s moments', onclick: () => { state.integPlayer = p.steamid; renderDetail(); } },
      h('td', { class: 'name', title: teamName(p) }, steamAvatar(p.name, p.steamid, 'sm'), p.name),
      h('td', {}, p.level === 'normal' ? h('span', { class: 'integ-ok-text' }, 'Normal') : h('span', { class: `pill ${INTEG_LEVEL[p.level][1]}` }, INTEG_LEVEL[p.level][0])),
      ...p.signals.map(s => { const m = /^(.*) · ([\d.]+×)$/.exec(s.display || '');
        return h('td', { class: `integ-${s.level}`, title: `Normal: ${s.normal}` }, m ? [m[1], h('small', { class: 'integ-x' }, `${m[2]} normal`)] : s.display); }),
      h('td', {}, `${p.context.kills} · ${p.context.hsPct}%`)))));

  return [
    h('div', { class: 'section-head' }, h('h3', {}, 'Integrity'), h('span', { class: 'spacer' }),
      h('span', { class: 'hint' }, 'Red flags read from the demo, not proof · pick a player to see their moments below · hover a column for what it measures')),
    st.value.lineOfSight ? null : h('div', { class: 'integ-note' }, 'No map geometry for this map (or it could not be downloaded), so who could see whom comes from the in-game radar, which lags behind quick peeks. The wall-related numbers are rougher than usual.'),
    h('div', { class: 'sb-wrap' }, table),
    ...integrityMoments(sel),
  ];
}

function integrityMoments(p) {
  const minor = p.moments.filter(m => m.minor);
  const showMinor = !!state.integMinor;
  const list = showMinor ? p.moments : p.moments.filter(m => !m.minor);
  const row = m => h('div', { class: `integ-moment ${m.strong ? 'strong' : ''}` },
    h('div', { class: 'round-box' }, h('div', { class: 'l' }, 'Round'), h('div', { class: 'n' }, m.round), h('div', { class: 'l' }, fmtDur(m.clock))),
    h('div', { class: 'integ-text' }, h('span', { class: `tag integ-${m.kind}` }, MOMENT_KIND[m.kind]), h('div', {}, m.text)),
    h('div', { class: 'integ-actions' },
      h('button', { class: 'btn', title: 'Open the 2D replay 2 s before this moment, viewing the match as this player', onclick: () => showInReplay(p.steamid, m.tick) }, icon(ICONS.play), '2D replay'),
      viewInCs2Button('View in CS2', 'btn', m.kind === 'snap'
        ? 'Opens the demo in CS2 in this player’s eyes 3 s before the snap and pauses right after it'
        : 'Opens the demo in CS2 in this player’s eyes 3 s before this moment',
      () => ({ tick: m.kind === 'snap' ? m.tick + 2 : m.tick, lead: 3, pause: m.kind === 'snap', name: p.name }),
      m.kind === 'snap' ? 'Paused right after the snap in CS2. Use the demo controls (Shift+F2) to step back and forth.' : 'The demo is playing in the CS2 window.')));
  return [
    h('div', { class: 'section-head' },
      h('h3', { class: 'with-avatar' }, steamAvatar(p.name, p.steamid, 'sm'), `Moments · ${p.name}`),
      minor.length ? toggle(`Show ${minor.length} weaker moment${minor.length > 1 ? 's' : ''}`, showMinor, v => { state.integMinor = v; renderDetail(); },
        'Every time the crosshair was already on an unknown enemy as they came into view (good crosshair placement does this too, so one by one they mean little), and snaps onto an enemy without a shot.') : null,
      h('span', { class: 'spacer' }),
      p.context.mouselessOther ? h('span', { class: 'hint', title: 'Snaps without mouse movement that were not onto an enemy followed by a shot: turn keys, a controller, lag or the server moving the view. Not counted.' },
        p.context.mouselessOther >= 20 ? `Often turns without the mouse (${p.context.mouselessOther}×): turn keys or a controller?` : `${p.context.mouselessOther} other snap${p.context.mouselessOther > 1 ? 's' : ''} without mouse (not counted)`) : null),
    list.length ? h('div', { class: 'integ-moments' }, ...list.map(row))
      : h('div', { class: 'integ-none' }, 'Nothing stood out for this player.'),
  ];
}

// Opens the 2D replay at a tick, viewing the match as that player.
function showInReplay(steamid, tick) {
  state.radar.jump = tick;
  state.radar.mode = '2d'; // these buttons say "2D replay"
  if (state.analysis?.player?.steamid !== steamid) openDemo(state.demo, steamid, 'radar');
  else { state.tab = 'radar'; renderDetail(); }
}

// ---------- Map pictures from CS2 (Maps page, map themes) ----------
// The map-picker screenshot (the one chosen for the map's theme, else the first) and the map's vector
// emblem, read from the player's CS2 install; null when CS2 or the picture isn't there.
function mapShot(map) {
  return Scene.list().then(l => {
    const shots = l?.maps?.[map] || [];
    const chosen = state.settings?.themeShots?.[THEMES.find(t => t.map === map)?.id];
    return shots.includes(chosen) ? chosen : shots[0];
  });
}
const mapShotUrl = (map, thumb = false) => mapShot(map).then(shot => (shot ? Scene.shotUrl(shot, thumb) : null));
const mapIconUrl = map => Scene.list().then(l => (l?.icons?.includes(map) ? Scene.mapIconUrl(map) : null));
// An <img> that fades in once loaded; one the browser already has shows at once, so pages that render
// again while demos are read don't blink. missing(img) runs when there is no picture.
function artImg(cls, url, missing = img => img.remove()) {
  const img = h('img', { class: cls, alt: '', draggable: 'false', onload: () => img.classList.add('ready') });
  url.then(u => {
    if (!u) return missing(img);
    img.src = u;
    if (img.complete) img.classList.add('ready');
  });
  return img;
}
const mapEmblem = (map, cls) => artImg(cls, mapIconUrl(map));

// ---------- Radar images (shared by the heatmaps, the Maps page and the 2D replay) ----------
// Bundled in radar/ by scripts/extract-radars.js: 1024 px images plus, per map, the world position of
// the image's upper-left corner and the world units per pixel. Two-floor maps have a _lower image.
const RADAR_SIZE = 1024;
let radarMaps = null;
const radarImages = new Map();
function radarInfo(map) {
  if (!radarMaps) {
    radarMaps = {};
    api.radarMaps().then(m => { radarMaps = m; rerender(); }).catch(() => {});
    return undefined; // still loading
  }
  return radarMaps[map] || radarMaps[(map || '').replace(/_(night|v\d)$/, '')] || null;
}
function radarImage(src) {
  if (!radarImages.has(src)) {
    const img = new Image();
    radarImages.set(src, new Promise(r => { img.onload = () => r(img); img.onerror = () => r(null); }));
    img.src = src;
  }
  return radarImages.get(src);
}
const radarName = (info, map) => Object.keys(radarMaps).find(k => radarMaps[k] === info) || map;
const toPx = (info, x, y) => [(x - info.x) / info.scale, (info.y - y) / info.scale];
// What one canvas shows: the whole map (optionally its lower floor) or, on Rush, one room's close-up.
function radarFrame(info, map, { room = null, lower = false } = {}) {
  const base = radarName(info, map);
  if (room && info.rooms?.[room]) return { ...info.rooms[room], src: `radar/${base}_${room}.png` };
  return { x: info.x, y: info.y, scale: info.scale, lowerBelow: info.lowerBelow, src: `radar/${base}${lower ? '_lower' : ''}.png` };
}
// The Rush room whose image covers the most of these world positions ([x, y] pairs).
function bestRoom(info, xy) {
  let best = null, most = 0;
  for (const [name, v] of Object.entries(info.rooms || {})) {
    const x1 = v.x + RADAR_SIZE * v.scale, y0 = v.y - RADAR_SIZE * v.scale;
    const n = xy.filter(([x, y]) => x >= v.x && x <= x1 && y >= y0 && y <= v.y).length;
    if (n > most) { most = n; best = name; }
  }
  return best;
}
const roomLabel = r => r === 'roomparty' ? 'Party room' : r === 'convoy' ? 'Convoy' : r.replace(/^room/, 'Room ');
function roomSelect(info, value, onchange, counts) {
  if (!info.rooms) return null;
  const rooms = Object.keys(info.rooms).filter(r => !counts || counts[r]).sort();
  return select(value, [['auto', 'Room: automatic'], ['overview', 'Whole hotel'], ...rooms.map(r => [r, roomLabel(r) + (counts ? ` (${counts[r]})` : '')])], onchange, { seg: false, icon: () => pickSvg(PICK_ICONS.layers), noun: 'rooms' });
}
const onLower = (info, z) => info.lowerBelow !== undefined && z < info.lowerBelow;

// ---------- Zoom & pan (heatmaps, Maps page, 2D replay) ----------
// Canvases draw in radar pixels (0…1024). A view is the zoom k plus the radar pixel (x, y) shown at the
// canvas' upper-left corner. The wheel zooms towards the cursor, dragging pans, double-click resets.
const MAX_ZOOM = 12;
const newView = () => ({ k: 1, x: 0, y: 0 });
const resetZoom = v => Object.assign(v, newView());
function clampView(v) {
  v.k = clamp(v.k, 1, MAX_ZOOM);
  const span = RADAR_SIZE - RADAR_SIZE / v.k;
  v.x = clamp(v.x, 0, span);
  v.y = clamp(v.y, 0, span);
}
// Zooms by f keeping the radar pixel under (mx, my) — canvas position in 0…1024 — where it is.
function zoomAt(v, mx, my, f) {
  const wx = v.x + mx / v.k, wy = v.y + my / v.k;
  v.k = clamp(v.k * f, 1, MAX_ZOOM);
  v.x = wx - mx / v.k;
  v.y = wy - my / v.k;
  clampView(v);
}
const viewScale = (canvas, v) => canvas.width / RADAR_SIZE * v.k;
// Canvas pixel where a radar pixel is drawn, and the 2D-context transform doing the same.
const viewPt = (canvas, v, x, y) => { const s = viewScale(canvas, v); return [(x - v.x) * s, (y - v.y) * s]; };
function applyView(ctx, canvas, v) { const s = viewScale(canvas, v); ctx.setTransform(s, 0, 0, s, -v.x * s, -v.y * s); }

// Makes a canvas zoomable and returns it wrapped with +/−/reset buttons. Several canvases can share
// one view (the heatmap's T and CT maps zoom together); redraw has to repaint all of them.
function zoomable(canvas, v, redraw) {
  const level = h('span', { class: 'zoom-level' });
  v.labels = [...(v.labels || []).filter(l => l.isConnected), level];
  const sync = () => {
    redraw();
    for (const l of v.labels) l.textContent = v.k > 1.01 ? `${v.k.toFixed(1)}×` : '';
    for (const c of document.querySelectorAll('canvas.zoomable')) if (c.zoomView === v) c.classList.toggle('zoomed', v.k > 1.01);
  };
  canvas.zoomView = v;
  canvas.classList.add('zoomable');
  canvas.classList.toggle('zoomed', v.k > 1.01);
  level.textContent = v.k > 1.01 ? `${v.k.toFixed(1)}×` : '';
  const at = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * RADAR_SIZE, (e.clientY - r.top) / r.height * RADAR_SIZE]; };
  canvas.addEventListener('wheel', e => { e.preventDefault(); const [mx, my] = at(e); zoomAt(v, mx, my, Math.exp(-e.deltaY * 0.0018)); sync(); }, { passive: false });
  let drag = null;
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 || v.k <= 1.01) return;
    drag = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag) return;
    const r = canvas.getBoundingClientRect();
    v.x -= (e.clientX - drag.x) / r.width * RADAR_SIZE / v.k;
    v.y -= (e.clientY - drag.y) / r.height * RADAR_SIZE / v.k;
    drag = { x: e.clientX, y: e.clientY };
    clampView(v);
    sync();
  });
  const end = () => { drag = null; canvas.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', () => { resetZoom(v); sync(); });
  const btn = (title, d, fn) => h('button', { title, onclick: e => { e.stopPropagation(); fn(); sync(); } }, icon(d));
  return h('div', { class: 'zoom-wrap' }, canvas,
    h('div', { class: 'zoom-ctl' },
      btn('Zoom in (mouse wheel)', '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>', () => zoomAt(v, RADAR_SIZE / 2, RADAR_SIZE / 2, 1.5)),
      btn('Zoom out', '<path d="M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>', () => zoomAt(v, RADAR_SIZE / 2, RADAR_SIZE / 2, 1 / 1.5)),
      btn('Whole map (double-click)', '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>', () => resetZoom(v)),
      level));
}

// ---------- Heatmaps ----------
const HEAT_LAYERS = [
  ['kill', 'Kill locations', '#3ee08f'],
  ['death', 'Death locations', '#ff3d5e'],
  ['shot', 'Shots', '#ffd23f'],
  ['dealt', 'Damage dealt', '#4cc9ff'],
  ['taken', 'Damage taken', '#ff8a3d'],
  ['smoke', 'Smokes', '#d9dee7'],
  ['flash', 'Flashes', '#fff59a'],
  ['he', 'HE grenades', '#ff6b6b'],
  ['molotov', 'Molotovs', '#ff9d2e'],
];
const GRENADE_KINDS = new Set(['smoke', 'flash', 'he', 'molotov']);
const WEAPON_KINDS = new Set([0, 2, 3]); // kill, shot, dealt: the weapon filter means "your weapon"
state.heat = { layers: new Set(['kill', 'death']), scope: 'match', weapon: new Set(), floor: 'upper', room: 'auto', display: 'heat', lines: true, data: null, loading: null, view: newView() };

function heatData() {
  const steamid = state.analysis?.player?.steamid;
  const key = `${state.demo.id}|${steamid}|${state.heat.scope}`;
  const hs = state.heat;
  if (hs.data?.key === key) return hs.data;
  if (hs.loading !== key) {
    hs.loading = key;
    api.heat(state.demo.path, steamid, hs.scope)
      .then(v => { hs.data = { key, ...v }; })
      .catch(e => { hs.data = { key, error: e.message }; })
      .finally(() => { if (hs.loading === key) hs.loading = null; if (state.tab === 'heatmap') renderDetail(); });
  }
  return null;
}

// Heat tuples store weaponName labels; damage can only identify a base weapon pair.
function heatWeaponCodes(p) {
  const name = String(p[2] || '').toLowerCase().replace(/^weapon_/, '');
  let code = HEAT_WEAPON_NAMES.get(name);
  if (/^(molotov|incgrenade|inferno)$/i.test(name)) code = 'inferno';
  if (/^(knife|bayonet)/i.test(name)) code = 'knife';
  if (!code) return [];
  const alias = { m4a1: 'm4a1_silencer', hkp2000: 'usp_silencer', mp7: 'mp5sd', deagle: 'revolver' };
  return p[0] === 3 && alias[code] ? [code, alias[code]] : [code];
}
function heatWeaponCounts(points, hs) {
  const counts = new Map();
  for (const p of points) if (WEAPON_KINDS.has(p[0])) for (const code of heatWeaponCodes(p)) counts.set(code, (counts.get(code) || 0) + 1);
  for (const code of hs.weapon) if (!counts.has(code)) hs.weapon.delete(code);
  return counts;
}
function heatWeaponButton(hs, counts, rerender) {
  return counts.size > 1 ? weaponBuyButton(hs.weapon, () => weaponBuyMenu({ picked: hs.weapon, counts, unit: 'point',
    subtitle: 'Kills, shots and damage dealt; base-name damage matches either weapon in its pair', onDone: rerender })) : null;
}

// Display controls shared by the match heatmap and the Maps page: blobs or dots, grenade throw lines.
function heatDisplayControls(hs, rerender) {
  const grenades = [...hs.layers].some(k => GRENADE_KINDS.has(k));
  return [
    h('div', { class: 'tabs' }, ...[['heat', 'Heat'], ['dots', 'Dots']].map(([k, l]) =>
      h('button', { class: hs.display === k ? 'on' : '', onclick: () => { hs.display = k; rerender(); } }, l))),
    grenades ? toggle('Throw lines', hs.lines, v => { hs.lines = v; rerender(); }, 'Draw a line from where each grenade was thrown to where it landed') : null,
  ];
}

// Layer toggles with the number of points each one has.
function heatLayerChips(hs, pts, rerender, available = () => true) {
  return h('div', { class: 'chips heat-layers' }, ...HEAT_LAYERS.map(([k, l, color], idx) => {
    if (!available(k)) return null;
    const on = hs.layers.has(k);
    const n = pts.reduce((s, p) => s + (p[0] === idx), 0);
    return h('button', { class: `chip-toggle heat-chip ${on ? 'on' : ''}`, style: { '--c': color }, onclick: () => { on ? hs.layers.delete(k) : hs.layers.add(k); rerender(); } },
      h('span', { class: 'swatch' }), l, h('span', { class: 'n' }, fmtNum(n)));
  }));
}

function heatmapView() {
  const a = state.analysis;
  if (!a.playerFound) return h('div', { class: 'empty' }, h('h2', {}, 'Pick a player'), h('div', {}, 'Choose whose heatmap to show in "Point of view" above.'));
  const info = radarInfo(a.map);
  if (info === null) return h('div', { class: 'empty' }, h('h2', {}, 'No radar for this map'), h('div', {}, `There is no radar image for ${mapName(a.map)} yet. Run scripts/extract-radars.js after a CS2 update to add new maps.`));
  const data = info && heatData();
  if (!data) return h('div', { class: 'empty' }, spinner(), h('h2', {}, 'Loading heatmap…'));
  if (data.error) return h('div', { class: 'empty' }, h('h2', {}, 'No heatmap for this demo'), h('div', { class: 'err-box' }, data.error));

  const hs = state.heat;
  const weaponCounts = heatWeaponCounts(data.points, hs);
  const floors = info.lowerBelow !== undefined;
  const pts = data.points.filter(p =>
    (!hs.weapon.size || !WEAPON_KINDS.has(p[0]) || heatWeaponCodes(p).some(code => hs.weapon.has(code))) &&
    (!floors || onLower(info, p[5]) === (hs.floor === 'lower')));
  // Rush: show the room with the most points (or the one picked), points per room in the picker.
  let room = null, roomCounts = null;
  if (info.rooms) {
    const shown = pts.filter(p => hs.layers.has(HEAT_LAYERS[p[0]][0]));
    roomCounts = {};
    for (const p of shown) { const r = bestRoom(info, [[p[3], p[4]]]); if (r) roomCounts[r] = (roomCounts[r] || 0) + 1; }
    room = hs.room === 'auto' ? Object.entries(roomCounts).sort((x, y) => y[1] - x[1])[0]?.[0] || null : hs.room === 'overview' ? null : hs.room;
  }
  const frame = radarFrame(info, a.map, { room, lower: floors && hs.floor === 'lower' });
  if (hs.frameSrc !== frame.src) { hs.frameSrc = frame.src; resetZoom(hs.view); }

  const controls = h('div', { class: 'heat-controls' },
    h('div', { class: 'tabs' }, ...[['match', 'This match'], ['map', `All my ${mapName(a.map)} matches`]].map(([k, l]) =>
      h('button', { class: hs.scope === k ? 'on' : '', onclick: () => { hs.scope = k; renderDetail(); } }, l))),
    heatWeaponButton(hs, weaponCounts, renderDetail),
    floors ? h('div', { class: 'tabs' }, ...[['upper', 'Upper floor'], ['lower', 'Lower floor']].map(([k, l]) =>
      h('button', { class: hs.floor === k ? 'on' : '', onclick: () => { hs.floor = k; renderDetail(); } }, l))) : null,
    roomSelect(info, hs.room, v => { hs.room = v; renderDetail(); }, roomCounts),
    ...heatDisplayControls(hs, renderDetail),
    h('span', { class: 'spacer' }),
    hs.scope === 'map' ? h('span', { class: 'hint' }, `${data.matches} analyzed match${data.matches === 1 ? '' : 'es'} with ${a.player.name}`) : null,
  );
  const layers = heatLayerChips(hs, pts, renderDetail);

  // T and CT side next to each other, zooming together.
  const v = hs.view, opts = { dots: hs.display === 'dots', lines: hs.lines };
  const painted = [];
  const redraw = () => painted.forEach(p => p && drawHeat(p.canvas, p.img, v, p.layers, opts));
  const maps = h('div', { class: 'heat-maps' }, ...[['T', 0], ['CT', 1]].map(([side, si]) => {
    const canvas = h('canvas', { width: 1280, height: 1280 });
    const prepared = prepareHeat(frame, pts.filter(p => p[1] === si), hs.layers);
    radarImage(frame.src).then(img => { painted[si] = { canvas, img, layers: prepared }; drawHeat(canvas, img, v, prepared, opts); });
    const n = pts.filter(p => p[1] === si && hs.layers.has(HEAT_LAYERS[p[0]]?.[0])).length;
    return h('div', { class: 'heat-map' }, h('div', { class: `heat-side side-${side}`, title: `${side} side` }, sideIcon(side), `${side} side`,
      h('span', {}, n ? `${fmtNum(n)} event${n === 1 ? '' : 's'} shown` : 'Nothing from the picked layers on this side')), zoomable(canvas, v, redraw));
  }));
  return [h('div', { class: 'section-head' }, h('h3', {}, 'Heatmap'), h('span', { class: 'spacer' }), h('span', { class: 'hint' }, 'Scroll to zoom · drag to move · double-click for the whole map')), controls, layers, maps];
}

// Each layer is a density grid (points splatted with a Gaussian), drawn as a colored, mostly
// transparent blob over the radar; with few points (or in dot mode) every position is drawn as a dot.
const HEAT_GRID = 256, HEAT_SIGMA = 2.6, HEAT_R = 7;
const HEAT_KERNEL = (() => {
  const k = [];
  for (let dy = -HEAT_R; dy <= HEAT_R; dy++) for (let dx = -HEAT_R; dx <= HEAT_R; dx++) {
    const v = Math.exp(-(dx * dx + dy * dy) / (2 * HEAT_SIGMA * HEAT_SIGMA));
    if (v > 0.02) k.push([dx, dy, v]);
  }
  return k;
})();

// Radar-pixel positions and density image of every visible layer; done once, redrawn on every zoom.
function prepareHeat(frame, pts, layers) {
  const out = [];
  HEAT_LAYERS.forEach(([k, , color], idx) => {
    if (!layers.has(k)) return;
    const px = [];
    for (const p of pts) {
      if (p[0] !== idx) continue;
      const [x, y] = toPx(frame, p[3], p[4]);
      px.push(p.length > 6 ? [x, y, ...toPx(frame, p[6], p[7])] : [x, y]);
    }
    if (px.length) out.push({ kind: k, color, px, density: null });
  });
  return out;
}

function densityImage(px, color) {
  const cell = RADAR_SIZE / HEAT_GRID;
  const grid = new Float32Array(HEAT_GRID * HEAT_GRID);
  for (const [x0, y0] of px) {
    const cx = Math.round(x0 / cell), cy = Math.round(y0 / cell);
    for (const [dx, dy, v] of HEAT_KERNEL) {
      const x = cx + dx, y = cy + dy;
      if (x >= 0 && y >= 0 && x < HEAT_GRID && y < HEAT_GRID) grid[y * HEAT_GRID + x] += v;
    }
  }
  let max = 0;
  for (const v of grid) if (v > max) max = v;
  const norm = Math.max(1, max * 0.75);
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  const tmp = document.createElement('canvas');
  tmp.width = tmp.height = HEAT_GRID;
  const tctx = tmp.getContext('2d');
  const img = tctx.createImageData(HEAT_GRID, HEAT_GRID);
  for (let i = 0; i < grid.length; i++) {
    const a = Math.min(1, grid[i] / norm);
    if (a < 0.05) continue;
    img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = Math.round(255 * Math.min(0.9, 0.25 + 0.7 * Math.pow(a, 0.8)));
  }
  tctx.putImageData(img, 0, 0);
  return tmp;
}

function drawHeat(canvas, img, v, layers, { dots = false, lines = false } = {}) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, W);
  applyView(ctx, canvas, v);
  if (img) { ctx.globalAlpha = 0.85; ctx.drawImage(img, 0, 0, RADAR_SIZE, RADAR_SIZE); ctx.globalAlpha = 1; }
  ctx.imageSmoothingEnabled = true;
  if (!dots) for (const l of layers) ctx.drawImage(l.density ||= densityImage(l.px, l.color), 0, 0, RADAR_SIZE, RADAR_SIZE);
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  // Dots and lines are drawn in canvas pixels so they stay sharp (and grow only a little) when zoomed.
  const base = W / RADAR_SIZE;
  const grow = Math.min(2.2, 0.8 + v.k * 0.2);
  const r = base * (dots ? 3.2 : 4) * grow;
  const pt = (x, y) => viewPt(canvas, v, x, y);
  const inside = (x, y) => x > -20 && y > -20 && x < W + 20 && y < W + 20;
  for (const l of layers) {
    if (!dots && l.px.length > 400) continue;
    if (lines && GRENADE_KINDS.has(l.kind)) {
      ctx.strokeStyle = l.color;
      ctx.lineWidth = Math.max(1, base * 1.3 * grow * 0.7);
      ctx.globalAlpha = 0.4;
      ctx.beginPath();
      for (const p of l.px) {
        if (p.length < 4) continue;
        const [x0, y0] = pt(p[2], p[3]), [x1, y1] = pt(p[0], p[1]);
        if (!inside(x0, y0) && !inside(x1, y1)) continue;
        ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
      }
      ctx.stroke();
      // Throw spots: small rings
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      for (const p of l.px) {
        if (p.length < 4) continue;
        const [x0, y0] = pt(p[2], p[3]);
        if (!inside(x0, y0)) continue;
        ctx.moveTo(x0 + r * 0.8, y0); ctx.arc(x0, y0, r * 0.8, 0, Math.PI * 2);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = l.color;
    ctx.strokeStyle = 'rgba(5,8,14,.75)';
    ctx.lineWidth = Math.max(1, base);
    ctx.beginPath();
    for (const p of l.px) {
      const [x, y] = pt(p[0], p[1]);
      if (!inside(x, y)) continue;
      ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// ---------- Radar (2D replay) ----------
// Positions come sampled 8 times per second (see lib/track.js) and are interpolated per frame; grenade
// flights, shots, damage and bomb events are exact to the tick.
const SMOKE_RADIUS = 144, MOLOTOV_RADIUS = 120;
const SMOKE_TICKS = 18 * 64, MOLOTOV_TICKS = 7 * 64, BURST_TICKS = 32, DECOY_TICKS = 15 * 64;
const PLANT_TICKS = 200, TRACER_TICKS = 8, TRACER_LEN = 1100, DMG_TICKS = 80, EXPLOSION_TICKS = 96, TRAIL_TICKS = 96;
const NADE_COLOR = { smoke: '#d9dee7', flash: '#fff59a', he: '#ff6b6b', molotov: '#ff9d2e', decoy: '#9aa6b5' };
const NADE_LABEL = { smoke: 'Smoke', flash: 'Flash', he: 'HE', molotov: 'Molotov', decoy: 'Decoy' };
const NADE_NAME = { smokegrenade: 'Smoke', flashbang: 'Flashbang', hegrenade: 'HE grenade', molotov: 'Molotov', incgrenade: 'Incendiary', decoy: 'Decoy' };
const KEY_LETTER = { FORWARD: 'W', LEFT: 'A', BACK: 'S', RIGHT: 'D' };
const isGun = w => !!w && !/grenade|inferno|molotov|flashbang|decoy|knife|bayonet|world|c4|taser/.test(w);
state.radar = {
  data: null, loading: null, round: 1, tick: 0, playing: false, speed: 2, floor: 'upper', room: 'auto', raf: 0, view: newView(),
  nade: null, hover: null, paths: false, shots: true, list: 'kills',
  // 2D (radar, in the page) or 3D (the native viewer in replay/, launched at the moment shown here).
  mode: localStorage.getItem('replayMode') === '3d' ? '3d' : '2d', pov3d: null, r3: null,
};

function replayData() {
  const r = state.radar, d = state.demo;
  if (r.data?.id === d.id) return r.data;
  if (r.loading !== d.id) {
    r.loading = d.id;
    api.replay(d.path)
      .then(v => {
        const data = { id: d.id, ...v };
        const bytes = v.track.data;
        data.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        data.names = Object.fromEntries(v.players.map(p => [p.steamid, p.name]));
        prepareReplay(data);
        r.data = data;
        r.nade = r.hover = null;
        setRadarRound(1, false);
        applyRadarJump();
      })
      .catch(e => { r.data = { id: d.id, error: e.message }; })
      .finally(() => { if (r.loading === d.id) r.loading = null; if (state.tab === 'radar') renderDetail(); });
  }
  return null;
}

// Sorts everything into rounds once, links each shot to the damage it did and each grenade flight to
// its detonation, so a frame only looks at the current round.
function prepareReplay(data) {
  const tr = data.tickrate;
  data.pidx = new Map(data.track.header.players.map((id, i) => [id, i]));
  const roundAt = tick => {
    for (let i = data.rounds.length - 1; i >= 0; i--) {
      const r = data.rounds[i];
      if (tick >= r.startTick) return tick < (r.nextStartTick ?? Infinity) ? r.num : null;
    }
    return null;
  };
  data.per = new Map(data.rounds.map(r => [r.num, { kills: [], shots: [], damage: [], nades: [], blinds: [], bomb: [], grenades: [] }]));
  const put = (key, tick, item) => { const n = roundAt(tick); if (n != null) data.per.get(n)[key].push(item); };

  for (const k of data.kills) put('kills', k.tick, k);
  for (const g of data.grenades) put('grenades', g.tick, g);
  for (const b of data.bomb) put('bomb', b.tick, b);
  for (const [tick, victim, duration] of data.blinds) if (duration >= 0.3) put('blinds', tick, { tick, victim, end: tick + duration * tr, duration });

  // [tick, attacker, victim, damage, hitgroup, weapon, victim x, victim y]
  const hits = new Map();
  for (const d of data.damage) {
    const dmg = { tick: d[0], attacker: d[1], victim: d[2], dmg: d[3], head: d[4] === 'head', weapon: d[5], x: d[6], y: d[7], gun: isGun(d[5]) };
    put('damage', dmg.tick, dmg);
    if (!dmg.gun || !dmg.attacker) continue;
    const key = `${dmg.tick}|${dmg.attacker}`;
    if (!hits.has(key)) hits.set(key, []);
    hits.get(key).push(dmg);
  }
  const players = data.track.header.players;
  for (const [tick, p, x, y, z, yaw] of data.shots || []) {
    const id = players[p];
    let hit = null;
    for (const dt of [0, 1, -1]) {
      const list = hits.get(`${tick + dt}|${id}`);
      if (list?.length) { hit = list.shift(); break; }
    }
    put('shots', tick, { tick, p, x, y, z, yaw, hit });
  }

  const effects = data.grenades.filter(g => !g.expire);
  (data.nades || []).forEach((n, i) => {
    n.i = i;
    n.pts = [];
    for (let k = 0; k < n.path.length; k += 4) n.pts.push([n.t0 + n.path[k], n.path[k + 1], n.path[k + 2], n.path[k + 3]]);
    n.land = n.pts.at(-1);
    n.round = roundAt(n.throw?.tick ?? n.t0);
    // Detonation: same entity, else the same player's same grenade type closest to where the flight ended.
    n.det = effects.find(g => g.type === n.type && g.entity === n.entity && g.tick >= n.t0 && g.tick <= n.t1 + 20 * tr)
      || effects.filter(g => g.type === n.type && g.thrower === n.thrower && Math.abs(g.tick - n.t1) <= tr).sort((a, b) => Math.abs(a.tick - n.t1) - Math.abs(b.tick - n.t1))[0]
      || null;
    const at = n.det?.tick ?? n.t1;
    const expire = n.det && data.grenades.find(g => g.expire && g.type === n.type && g.entity === n.det.entity && g.tick >= at);
    n.effectEnd = expire ? expire.tick
      : at + (n.type === 'smoke' ? SMOKE_TICKS : n.type === 'molotov' ? MOLOTOV_TICKS : n.type === 'decoy' ? DECOY_TICKS : BURST_TICKS);
    // Bounces: where the flight turns back horizontally or starts going up again.
    n.bounces = [];
    for (let k = 1; k < n.pts.length - 1; k++) {
      const [, x0, y0, z0] = n.pts[k - 1], [, x1, y1, z1] = n.pts[k], [, x2, y2, z2] = n.pts[k + 1];
      const back = (x1 - x0) * (x2 - x1) + (y1 - y0) * (y2 - y1) < 0;
      const up = z1 - z0 < -0.5 && z2 - z1 > 0.5;
      if (back || up) n.bounces.push(n.pts[k]);
    }
    if (n.round != null) data.per.get(n.round).nades.push(n);
  });
  for (const r of data.per.values()) for (const k of Object.keys(r)) r[k].sort((a, b) => a.tick !== undefined ? a.tick - b.tick : (a.throw?.tick ?? a.t0) - (b.throw?.tick ?? b.t0));
}

// "2D replay" from another tab: R.jump is the tick to show, applied once the replay is loaded.
function applyRadarJump() {
  const R = state.radar, data = R.data;
  if (R.jump == null || !data?.rounds?.length || data.id !== state.demo?.id) return;
  const tick = R.jump;
  R.jump = null;
  const rd = [...data.rounds].reverse().find(r => tick >= r.startTick) || data.rounds[0];
  setRadarRound(rd.num, false);
  R.tick = Math.max(rd.startTick, tick - 2 * data.tickrate);
  if (R.jumpNade != null) {
    const n = data.nades.find(x => x.throw?.tick === R.jumpNade);
    R.jumpNade = null;
    if (n) R.nade = n.i;
  }
}

const radarRound = () => state.radar.data.rounds.find(x => x.num === state.radar.round) || state.radar.data.rounds[0];
const roundStop = (data, r) => Math.min(r.nextStartTick ?? Infinity, r.endTick + 6 * data.tickrate);
function setRadarRound(num, play = state.radar.playing) {
  const r = state.radar;
  r.round = num;
  const rd = radarRound();
  r.tick = Math.max(rd.startTick, rd.freezeEndTick - 3 * r.data.tickrate);
  r.playing = play;
  if (r.nade != null && r.data.nades[r.nade]?.round !== rd.num) r.nade = null;
  r.hover = null;
}

// Where a grenade is at a (fractional) tick.
function nadePos(n, t) {
  const p = n.pts;
  if (t <= p[0][0]) return p[0];
  if (t >= n.land[0]) return n.land;
  let i = 1;
  while (p[i][0] < t) i++;
  const a = p[i - 1], b = p[i], f = (t - a[0]) / (b[0] - a[0]);
  return [t, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
}

// Bomb carrier, dropped bomb, plant, defuse and timer at tick t.
function bombState(data, rd, t) {
  const tr = data.tickrate, c4 = (data.timers?.c4 || 40) * tr;
  const st = { carrier: null, dropped: null, planted: null, ended: null, planting: null, defusing: null, explodeAt: null, c4 };
  for (const e of data.per.get(rd.num).bomb) {
    if (e.tick > t) break;
    if (e.type === 'pickup') { st.carrier = e.player; st.dropped = null; }
    else if (e.type === 'dropped') { st.carrier = null; st.dropped = e.pos; }
    else if (e.type === 'beginplant') st.planting = e;
    else if (e.type === 'planted') Object.assign(st, { planted: e, carrier: null, dropped: null, planting: null, explodeAt: e.tick + c4 });
    else if (e.type === 'begindefuse') st.defusing = e;
    else if (e.type === 'defused' || e.type === 'exploded') Object.assign(st, { ended: e, defusing: null });
  }
  // A plant or defuse stops early when the player moves away or dies (CS2 has no event for that).
  const going = (e, len) => {
    if (!e || t > e.tick + len) return null;
    const i = data.pidx.get(e.player);
    const p = i === undefined ? null : playerAt(data, i, t);
    if (!p?.alive || (e.pos && Math.hypot(p.x - e.pos[0], p.y - e.pos[1]) > 40)) return null;
    return { ...e, len, frac: (t - e.tick) / len };
  };
  st.planting = going(st.planting, PLANT_TICKS);
  st.defusing = st.planted && !st.ended ? going(st.defusing, (st.defusing?.kit ? 5 : 10) * tr) : null;
  if (st.defusing && t > st.explodeAt) st.defusing = null;
  return st;
}

// The in-game round clock at tick t: freeze time, round time left, or the bomb timer once planted.
function roundClock(data, rd, t, bs) {
  const tr = data.tickrate;
  if (t < rd.freezeEndTick) return { kind: 'freeze', time: (rd.freezeEndTick - t) / tr };
  if (bs?.planted && !bs.ended) return { kind: 'bomb', time: Math.max(0, (bs.explodeAt - t) / tr) };
  if (t >= rd.endTick) return { kind: 'end', time: null };
  return { kind: 'live', time: Math.max(0, (data.timers?.roundTime || 115) - (t - rd.freezeEndTick) / tr) };
}
const fmtClock = (s, tenths = false) => (tenths && s < 10 ? s.toFixed(1) : fmtDur(Math.ceil(s - 1e-6)));
// Round clock as a label for lists ("1:32", "bomb 0:21", "freeze")
function clockLabel(data, rd, tick) {
  const c = roundClock(data, rd, tick, bombState(data, rd, tick));
  return c.kind === 'freeze' ? 'freeze' : c.kind === 'bomb' ? `💣 ${fmtClock(c.time)}` : c.kind === 'end' ? 'after' : fmtClock(c.time);
}

function radarView() {
  const a = state.analysis;
  const info = radarInfo(a.map);
  if (info === null) return h('div', { class: 'empty' }, h('h2', {}, 'No radar for this map'), h('div', {}, `There is no radar image for ${mapName(a.map)} yet.`));
  const data = info && replayData();
  if (!data) return h('div', { class: 'empty' }, h('span', { class: 'spinner', style: { width: '24px', height: '24px' } }), h('h2', {}, 'Reading the replay…'), h('div', {}, 'Player positions, grenade flights, shots and the bomb. Only the first time for each match: it takes about 20 seconds.'));
  if (data.error) return h('div', { class: 'empty' }, h('h2', {}, 'No replay for this demo'), h('div', { class: 'err-box' }, data.error));

  const R = state.radar;
  applyRadarJump();
  const rd = radarRound();
  const rr = data.per.get(rd.num);
  const floors = info.lowerBelow !== undefined;
  // Rush rounds each happen in one room: by default show the room where the players start.
  let room = null;
  if (info.rooms) {
    const start = data.track.header.players.map((id, i) => playerAt(data, i, rd.freezeEndTick)).filter(p => p?.alive).map(p => [p.x, p.y]);
    room = R.room === 'auto' ? bestRoom(info, start) : R.room === 'overview' ? null : R.room;
  }
  const frame = radarFrame(info, a.map, { room, lower: floors && R.floor === 'lower' });
  R.info = frame;
  R.image = null;
  radarImage(frame.src).then(img => { if (R.info === frame) R.image = img; });

  const canvas = h('canvas', { width: 1400, height: 1400, class: 'radar-canvas' });
  if (R.frameSrc !== frame.src) { R.frameSrc = frame.src; resetZoom(R.view); }
  const stop = roundStop(data, rd);
  const slider = h('input', { type: 'range', class: 'radar-slider', min: rd.startTick, max: stop, step: 1, value: R.tick,
    oninput: e => { R.tick = +e.target.value; },
    // Only hold the knob still while it is being dragged: the slider keeps focus after release, so focus is no test.
    onpointerdown: () => { R.els.dragging = true; addEventListener('pointerup', () => { R.els.dragging = false; }, { once: true }); } });
  const playBtn = h('button', { class: 'icon-btn', title: 'Play / pause (Space)', onclick: () => { R.playing = !R.playing; if (R.tick >= stop) setRadarRound(R.round, true); } });
  const hud = h('div', { class: 'radar-hud' });
  const ro = { alive: h('div', { class: 'ro-alive' }), killfeed: h('div', { class: 'ro-feed' }), banner: h('div', { class: 'ro-banner-slot' }) };
  const overlay = h('div', { class: 'radar-overlay' }, ro.alive, ro.killfeed, ro.banner);
  const card = h('div', { class: 'nade-card-slot' });
  const feed = h('div', { class: 'radar-feed' });
  const teams = h('div', { class: 'radar-teams' });
  R.els = { canvas, slider, playBtn, hud, card, feed, teams, built: null, hudKey: null, overlay, ...ro, aliveKey: null, feedKey: null, bannerKey: null, feedRows: null };

  const rounds = h('div', { class: 'radar-rounds' }, ...data.rounds.map(x => h('button', {
    class: `rr win-${x.winner} ${x.num === R.round ? 'on' : ''}`, title: `Round ${x.num}: ${x.winner} won (${(x.reason || '').replace(/_/g, ' ')})`,
    onclick: () => { setRadarRound(x.num); renderDetail(); },
  }, x.num)));

  // Timeline marks under the slider: kills, grenades, plant, defuse/explosion. Click one to jump there.
  const span = stop - rd.startTick;
  const mark = (tick, cls, title, color, onclick) => h('button', {
    class: `tl-mark ${cls}`, title, style: { left: `${clamp((tick - rd.startTick) / span, 0, 1) * 100}%`, ...(color ? { '--c': color } : {}) },
    onclick: onclick || (() => { R.tick = tick - 2 * data.tickrate; }),
  });
  const marks = h('div', { class: 'tl-marks' },
    mark(rd.freezeEndTick, 'freeze', 'Freeze time ends'),
    ...rr.nades.filter(n => n.throw).map(n => mark(n.throw.tick, `nade ${n.i === R.nade ? 'sel' : ''}`, `${data.names[n.thrower] || '?'}: ${NADE_LABEL[n.type]}`, NADE_COLOR[n.type], () => selectNade(n.i, true))),
    ...rr.kills.map(k => mark(k.tick, `kill side-${k.victimTeam}`, `${data.names[k.attacker] || 'World'} killed ${data.names[k.victim] || '?'} (${k.weapon})`)),
    ...rr.bomb.filter(b => ['planted', 'defused', 'exploded'].includes(b.type)).map(b => mark(b.tick, `bomb ${b.type}`, `Bomb ${b.type}${b.player ? ` by ${data.names[b.player] || '?'}` : ''}`)),
  );
  const timeline = h('div', { class: 'radar-timeline' }, slider, marks);

  const controls = h('div', { class: 'radar-controls' },
    h('button', { class: 'icon-btn', title: 'Previous round (↑)', disabled: R.round <= 1, onclick: () => { setRadarRound(R.round - 1); renderDetail(); } }, icon('<path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2"/>')),
    playBtn,
    h('button', { class: 'icon-btn', title: 'Next round (↓)', disabled: R.round >= data.rounds.length, onclick: () => { setRadarRound(R.round + 1); renderDetail(); } }, icon('<path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2"/>')),
    timeline,
    select(String(R.speed), [['0.25', '0.25×'], ['0.5', '0.5×'], ['1', '1×'], ['2', '2×'], ['4', '4×'], ['8', '8×']], v => { R.speed = +v; }, { seg: true, icon: false, title: 'Playback speed' }),
  );
  const options = h('div', { class: 'radar-options' },
    toggle('Shots', R.shots, v => { R.shots = v; }, 'Bullet tracers, hits and damage numbers'),
    toggle('Grenade paths', R.paths, v => { R.paths = v; }, 'Keep the flight path of every grenade thrown so far this round on the map'),
    floors ? h('div', { class: 'tabs' }, ...[['upper', 'Upper'], ['lower', 'Lower']].map(([k, l]) =>
      h('button', { class: R.floor === k ? 'on' : '', onclick: () => { R.floor = k; renderDetail(); } }, l))) : null,
    roomSelect(info, R.room, v => { R.room = v; renderDetail(); }),
    h('span', { class: 'spacer' }),
    h('span', { class: 'hint', title: 'Space: play/pause · ←/→: 5 s (Shift: ⅛ s) · ↑/↓: round · Esc: close grenade' }, 'Click a grenade to see its throw · Space play/pause · ←/→ 5 s · ↑/↓ round'),
    viewInCs2Button('View from here', 'btn', 'Opens this demo in CS2 (through HLAE) 2 s before this moment, in the eyes of the point-of-view player',
      () => ({ tick: R.tick, lead: 2, name: state.analysis?.player?.name }), 'The demo is playing in the CS2 window.'),
  );

  // Clicking a grenade (in flight, its smoke/fire, or its path) opens how it was thrown.
  const toCanvas = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * canvas.width, (e.clientY - r.top) / r.height * canvas.height]; };
  let down = null;
  canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('click', e => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const n = nadeAt(...toCanvas(e));
    if (n || R.nade != null) selectNade(n ? n.i : null);
  });
  canvas.addEventListener('pointermove', e => {
    if (e.buttons) return;
    const n = nadeAt(...toCanvas(e));
    R.hover = n ? n.i : null;
    canvas.style.cursor = n ? 'pointer' : '';
  });
  canvas.addEventListener('pointerleave', () => { R.hover = null; });

  const wrap = zoomable(canvas, R.view, () => {});
  wrap.append(hud, overlay);
  const listTabs = h('div', { class: 'tabs side-tabs' }, ...[['kills', 'Kills'], ['utility', `Utility (${rr.nades.length})`]].map(([k, l]) =>
    h('button', { class: R.list === k ? 'on' : '', onclick: () => { R.list = k; R.els.built = null; renderSideTabs(); } }, l)));
  const renderSideTabs = () => listTabs.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', ['kills', 'utility'][i] === R.list));
  renderNadeCard();
  startRadarLoop();
  const three = R.mode === '3d';
  return [
    h('div', { class: 'section-head radar-head' }, replayModeSwitch(a.map), h('h3', {}, `Round ${R.round}`), h('span', { class: `pill side-${rd.winner}` }, `${rd.winner} win`), rounds),
    controls,
    options,
    h('div', { class: `radar-layout ${three ? 'mode-3d' : ''}` },
      h('div', { class: 'radar-main' }, three ? h('div', { class: 'r3d-stage' }, h('div', { class: 'r3d-preview' }, wrap), replay3dPanel(data, a)) : wrap),
      h('div', { class: 'radar-side' }, card, teams, h('div', { class: 'radar-list' }, listTabs, feed))),
  ];
}

const ICON_2D = '<path d="M3.5 6.5 9 4.5l6 2 5.5-2v13l-5.5 2-6-2-5.5 2z M9 4.5v13 M15 6.5v13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>';
const ICON_3D = '<path d="M12 2.8 20 7.3v9.4L12 21.2l-8-4.5V7.3z M12 12l8-4.7 M12 12v9.2 M12 12 4 7.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>';

// 2D or 3D: the radar drawn here, or the match on the real map in the native viewer (Dust II for now).
function replayModeSwitch(map) {
  const R = state.radar;
  const opts = [['2d', '2D', 'Radar', ICON_2D], ['3d', '3D', map === 'de_dust2' ? 'Real map' : 'Dust II only', ICON_3D]];
  return h('div', { class: 'replay-mode', role: 'group', 'aria-label': 'Replay view' }, ...opts.map(([k, label, sub, ic]) =>
    h('button', { type: 'button', class: `rm-opt rm-${k} ${R.mode === k ? 'on' : ''}`, 'aria-pressed': String(R.mode === k),
      title: k === '3d' ? 'Watch this moment in 3D: the real map with its textures and lighting, through a player\'s eyes or a free camera' : 'The 2D radar replay',
      onclick: () => { if (R.mode === k) return; R.mode = k; localStorage.setItem('replayMode', k); renderDetail(); } },
    h('span', { class: 'rm-ico' }, icon(ic)), h('span', { class: 'rm-text' }, h('b', {}, label), h('small', {}, sub)))));
}

// The 3D side of the Replay tab: what the viewer will open on (round, moment, point of view, all following
// the replay controls above) and the button that starts it. The live radar beside it is for finding the moment.
function replay3dPanel(data, a) {
  const R = state.radar, d = state.demo, map = a.map;
  const pov = R.pov3d && data.pidx.has(R.pov3d) ? R.pov3d : data.pidx.has(a.player?.steamid) ? a.player.steamid : data.track.header.players[0];
  const when = h('b', { class: 'r3d-when' });
  R.els.r3dWhen = when;
  const team = id => { const s = playerAt(data, data.pidx.get(id), radarRound().freezeEndTick); return s ? (s.ct ? 'CT' : 'T') : ''; };
  const people = data.track.header.players.map(id => [id, data.names[id] || id, team(id)]).sort((x, y) => x[2].localeCompare(y[2]) || x[1].localeCompare(y[1]));
  const povPick = select(pov, people.map(([id, name, side]) => [id, `${side ? side + ' · ' : ''}${name}`]), v => { R.pov3d = v; }, { title: 'Whose eyes the 3D replay opens in', seg: false, icon: v => avatar(data.names[v] || String(v), v, 'xs') });
  const body = h('div', { class: 'r3d-body' });
  const fact = (label, value) => h('div', { class: 'r3d-fact' }, h('small', {}, label), value);
  const KEYS = [['Space', 'play / pause'], ['Tab', 'next player'], ['F', 'free camera'], ['H', 'cinema'], ['F11', 'fullscreen']];
  const st = R.r3?.map === map ? R.r3.status : null;
  if (!st && R.r3?.loading !== map) {
    R.r3 = { map, loading: map, status: null };
    api.replay3dStatus(map).then(v => { R.r3 = { map, status: v }; }).catch(e => { R.r3 = { map, status: { error: e.message } }; })
      .finally(() => { if (state.tab === 'radar' && R.mode === '3d' && body.isConnected) body.replaceWith(replay3dPanel(data, a).querySelector('.r3d-body')); });
  }
  const dem = /\.dem$/i.test(d.path || '');
  let action, note = null;
  if (!st) action = h('button', { class: 'btn primary r3d-go', disabled: true }, spinner(14), 'Checking the 3D viewer…');
  else if (st.error) { action = null; note = st.error; }
  else if (!st.supported) {
    action = h('button', { class: 'btn r3d-go', onclick: () => { R.mode = '2d'; localStorage.setItem('replayMode', '2d'); renderDetail(); } }, icon(ICON_2D), 'Watch in 2D');
    note = `The 3D replay builds the map from CS2's own files and covers Dust II for now. ${mapName(map)} plays in 2D.`;
  } else if (!st.ready) {
    if (st.buildable) {
      const line = h('span', { class: 'r3d-progress' }, st.building ? 'Building…' : 'About 2–5 minutes the first time, at low priority.');
      const btn = h('button', { class: 'btn primary r3d-go', disabled: st.building, onclick: async () => {
        btn.disabled = true; btn.replaceChildren(spinner(14), 'Building the 3D viewer…');
        const off = api.onReplay3dProgress(l => { const m = /^(Compiling|Finished|Downloaded|Downloading)\b.*/.exec(l); if (m) line.textContent = m[0]; });
        try { await api.replay3dBuild(); toast('The 3D viewer is ready'); }
        catch (e) { toast(e.message, 'err'); }
        finally { off?.(); R.r3 = null; renderDetail(); }
      } }, icon(ICON_3D), 'Build the 3D viewer');
      action = h('div', { class: 'r3d-build' }, btn, line);
    } else note = 'The 3D viewer is not part of this install.';
  } else if (!dem) note = 'The 3D replay reads the match\'s .dem file, and this match has none.';
  else action = h('button', { class: 'btn primary r3d-go', onclick: async () => {
    R.playing = false;
    try {
      await api.replay3dOpen({ demo: d.path, map, tick: R.tick, steamid: R.pov3d || pov });
      toast('The 3D replay opens in its own window');
    } catch (e) { toast(e.message, 'err'); }
  } }, icon(ICON_3D), st.running ? 'Reopen in 3D here' : 'Open in 3D');
  body.append(
    h('div', { class: 'r3d-kicker' }, icon(ICON_3D), '3D replay', h('span', { class: 'r3d-tag' }, 'Native · OpenGL')),
    h('h3', { class: 'r3d-title' }, st && !st.supported ? `${mapName(map)} in 3D: not yet` : `${mapName(map)}, as you saw it`),
    h('p', { class: 'r3d-desc' }, 'The real map with its textures and lighting, read from your CS2 install. Watch through a player\'s eyes, recorded aim included, or fly a free camera.'),
    st && !st.supported ? null : h('div', { class: 'r3d-facts' }, fact('Opens at', when), fact('Point of view', povPick)),
    h('div', { class: 'r3d-actions' }, action, note ? h('p', { class: 'r3d-note' }, note) : null),
    st && !st.supported ? null : h('div', { class: 'r3d-keys' }, ...KEYS.map(([k, what]) => h('span', {}, h('kbd', {}, k), what))),
  );
  return h('div', { class: 'r3d-panel' }, body);
}

// The grenade under a canvas position, if any: in flight, its smoke/fire while it lasts, its drawn path or throw spot.
function nadeAt(mx, my) {
  const R = state.radar, data = R.data, info = R.info, canvas = R.els?.canvas;
  if (!data?.per || !info || !canvas) return null;
  const t = R.tick, tr = data.tickrate, v = R.view;
  const cp = (x, y) => viewPt(canvas, v, ...toPx(info, x, y));
  const reach = 14 * canvas.width / canvas.getBoundingClientRect().width;
  const toWorld = viewScale(canvas, v) / info.scale;
  let best = null, bd = Infinity;
  const consider = (n, d) => { if (d < bd) { bd = d; best = n; } };
  const seg = (ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const k = l ? clamp(((mx - ax) * dx + (my - ay) * dy) / l, 0, 1) : 0;
    return Math.hypot(mx - ax - k * dx, my - ay - k * dy);
  };
  for (const n of data.per.get(radarRound().num).nades) {
    const sel = n.i === R.nade;
    if (n.t0 > t && !sel) continue;
    if (t <= n.t1) { const [, x, y] = nadePos(n, t); consider(n, Math.hypot(mx - cp(x, y)[0], my - cp(x, y)[1])); }
    else if (t <= n.effectEnd) {
      const [x, y] = cp(n.land[1], n.land[2]);
      const radius = n.type === 'smoke' ? SMOKE_RADIUS : n.type === 'molotov' ? MOLOTOV_RADIUS : 0;
      consider(n, Math.max(0, Math.hypot(mx - x, my - y) - radius * toWorld));
    }
    if (sel || R.paths || t - n.t1 < TRAIL_TICKS) {
      const upto = sel ? n.t1 : Math.min(t, n.t1);
      let prev = null;
      for (const p of n.pts) {
        if (p[0] > upto) break;
        const c = cp(p[1], p[2]);
        if (prev) consider(n, seg(prev[0], prev[1], c[0], c[1]));
        prev = c;
      }
      if (n.throw && (sel || R.paths)) { const [x, y] = cp(n.throw.pos[0], n.throw.pos[1]); consider(n, Math.hypot(mx - x, my - y)); }
    }
  }
  return bd <= reach ? best : null;
}

function selectNade(i, jump = false) {
  const R = state.radar;
  R.nade = i;
  if (jump && i != null) { const n = R.data.nades[i]; R.tick = (n.throw?.tick ?? n.t0) - R.data.tickrate; R.playing = false; }
  R.els.built = null;
  renderNadeCard();
  R.els.slider.parentElement.querySelectorAll('.tl-mark.nade').forEach(m => m.classList.remove('sel'));
}

// Replays one throw on the map: zoomed onto its flight, from 2 s before the throw, at half speed.
function replayThrow(n) {
  const R = state.radar, data = R.data, info = R.info, v = R.view;
  const xy = n.pts.map(p => toPx(info, p[1], p[2]));
  if (n.throw) xy.push(toPx(info, n.throw.pos[0], n.throw.pos[1]));
  const xs = xy.map(p => p[0]), ys = xy.map(p => p[1]);
  const w = Math.max(...xs) - Math.min(...xs), hgt = Math.max(...ys) - Math.min(...ys);
  v.k = clamp(RADAR_SIZE * 0.6 / Math.max(w, hgt, 60), 1, 5);
  v.x = (Math.max(...xs) + Math.min(...xs)) / 2 - RADAR_SIZE / v.k / 2;
  v.y = (Math.max(...ys) + Math.min(...ys)) / 2 - RADAR_SIZE / v.k / 2;
  clampView(v);
  R.tick = (n.throw?.tick ?? n.t0) - 2 * data.tickrate;
  R.speed = 0.5;
  R.playing = true;
  R.nade = n.i;
  renderDetail();
}

// How a grenade was thrown, in words: movement, mouse buttons, keys.
function throwTechnique(th) {
  const keys = (th.keys || []).map(k => KEY_LETTER[k]).join(' + ');
  const moving = th.speed != null && th.speed >= 10;
  let move, kind;
  // The jump key held while already in the air also counts: the jump itself isn't always in the demo.
  if (th.air && (th.jumpAgo != null ? th.jumpAgo <= 4 : th.jumpKey)) {
    // Crouch held in the air (crouch-jump) is its own lineup technique: the grenade leaves from higher up.
    kind = th.duck ? 'crouchjump' : moving && keys ? 'runjump' : 'jump';
    const jump = th.duck ? 'crouching jump-throw' : 'jump-throw';
    move = moving && keys ? `Running ${jump}` : jump[0].toUpperCase() + jump.slice(1);
  }
  else if (th.air) { kind = 'jump'; move = th.jumpAgo != null ? `Thrown in the air, ${Math.round(th.jumpAgo / 64 * 1000)} ms after jumping` : 'Thrown while falling'; }
  else if (!moving) { kind = th.duck ? 'crouch' : 'stand'; move = th.duck ? 'Crouching, standing still' : 'Standing still'; }
  else if (th.duck) { kind = 'crouchwalk'; move = 'Crouch-walking'; }
  else if (th.walk) { kind = 'walk'; move = 'Walking (Shift)'; }
  else { kind = 'run'; move = 'Running'; }
  const click = th.left && th.right ? 'Left + right click · medium throw' : th.right ? 'Right click · short underhand throw' : 'Left click · full throw';
  return { move, kind, keys, click };
}

const setposCmd = th => {
  const p = th.air && th.jumpPos ? th.jumpPos : th.pos;
  return `setpos_exact ${p[0]} ${p[1]} ${p[2]}; setang_exact ${th.pitch} ${th.yaw} 0; noclip 0`;
};

// Button opening the current demo in CS2 at a moment (see demo:watch in main.js); opts() is read on click.
function viewInCs2Button(label, cls, title, opts, doneMsg) {
  const text = h('span', {}, label);
  const btn = h('button', { class: cls, title }, icon(ICONS.screen), text);
  btn.onclick = async () => {
    const file = state.demo.path, o = opts();
    btn.disabled = true;
    text.textContent = 'Opening CS2…';
    toast('Opening the demo in CS2. The first time takes a minute or two (CS2 starts, then loads the demo).');
    try { await api.watchDemo(file, o); toast(doneMsg, 'ok'); }
    catch (e) { toast(e.message.replace(/^.*HLAE_MISSING:\s*/, ''), 'error'); }
    btn.disabled = false;
    text.textContent = label;
  };
  return btn;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = h('textarea', {}, text);
    document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
}

function renderNadeCard() {
  const R = state.radar, els = R.els;
  if (!els) return;
  const n = R.nade != null ? R.data.nades[R.nade] : null;
  els.card.replaceChildren(n ? nadeCard(n) : '');
}

function nadeCard(n) {
  const R = state.radar, data = R.data, tr = data.tickrate, rd = radarRound();
  const th = n.throw;
  const name = data.names[n.thrower] || 'Unknown player';
  const pi = data.pidx.get(n.thrower);
  const side = pi === undefined ? '' : playerAt(data, pi, th?.tick ?? n.t0)?.ct ? 'CT' : 'T';
  const label = (th && NADE_NAME[th.weapon]) || NADE_LABEL[n.type];
  const start = th ? th.pos : n.pts[0].slice(1);
  const dist = Math.round(Math.hypot(n.land[1] - start[0], n.land[2] - start[1]));
  const flight = (n.t1 - (th?.tick ?? n.t0)) / tr;
  const tech = th && throwTechnique(th);
  const fact = (k, v, title) => h('div', { class: 'nc-fact', title }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v));

  const profile = h('canvas', { class: 'nc-profile', width: 560, height: 170 });
  requestAnimationFrame(() => drawProfile(profile, n));

  const watchBtn = viewInCs2Button('Watch in CS2', 'btn nc-btn',
    'Opens this demo in CS2 (through HLAE) in the thrower\'s eyes, 5 s before the throw, and pauses at the moment the grenade leaves the hand',
    () => ({ tick: th.tick, name, lead: 5, pause: true }),
    'CS2 plays the throw and pauses when the grenade leaves the hand (type demo_resume in the console to continue).');
  watchBtn.disabled = !th;

  return h('div', { class: 'nade-card', style: { '--c': NADE_COLOR[n.type] } },
    h('div', { class: 'nc-head' },
      h('span', { class: 'nc-dot' }),
      h('div', { class: 'nc-title' },
        h('div', { class: 'nc-type' }, label),
        h('div', { class: 'nc-who' }, h('span', { class: `side-${side}` }, name), h('span', { class: 'muted' }, ` · ${clockLabel(data, rd, th?.tick ?? n.t0)}`))),
      h('button', { class: 'nc-close', title: 'Close (Esc)', onclick: () => selectNade(null) }, icon(ICONS.x))),
    th ? h('div', { class: 'nc-tech' },
      h('div', { class: 'nc-move' }, tech.move),
      h('div', { class: 'nc-click' }, tech.click),
      tech.keys ? h('div', { class: 'nc-keys' }, 'Holding ', ...tech.keys.split(' + ').map(k => h('kbd', {}, k)), th.speed ? ` · ${th.speed} u/s` : '') : null)
      : h('div', { class: 'nc-tech muted' }, 'The throw itself is not in the demo.'),
    h('div', { class: 'nc-facts' },
      th ? fact('Aim', `${Math.abs(th.pitch).toFixed(1)}° ${th.pitch <= 0 ? 'up' : 'down'}`, `Pitch ${th.pitch}°, yaw ${th.yaw}°`) : null,
      fact('Flight', `${flight.toFixed(1)} s`, n.type === 'smoke' || n.type === 'decoy' ? 'From the throw until it stopped rolling' : 'From the throw until it went off'),
      fact('Distance', `${fmtNum(dist)} u`),
      fact('Bounces', n.bounces.length)),
    profile,
    h('div', { class: 'nc-actions' },
      h('button', { class: 'btn primary nc-btn', onclick: () => replayThrow(n) }, icon(ICONS.play), 'Replay throw'),
      watchBtn),
    th ? h('button', { class: 'nc-setpos', title: 'Copy. In a private server with sv_cheats 1, paste it in the console to stand where they threw from, aiming the same way.',
      onclick: async () => { await copyText(setposCmd(th)); toast('Copied. Paste it in the console of a private server with sv_cheats 1.', 'ok'); } },
    h('span', { class: 'mono' }, setposCmd(th)), h('span', { class: 'nc-copy' }, 'Copy')) : null,
    th && n.type !== 'decoy' ? h('button', { class: 'btn nc-btn nc-save', title: 'Keep this throw in your Utility lineups: position, aim and technique are filled in', onclick: () => editLineup(lineupFromNade(n, side, name)) },
      icon('<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>'), 'Save to Utility') : null,
  );
}

// Side view of a grenade's flight: height over the distance travelled, with the bounces.
function drawProfile(canvas, n) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, pad = 18;
  const d = [0];
  for (let k = 1; k < n.pts.length; k++) d.push(d[k - 1] + Math.hypot(n.pts[k][1] - n.pts[k - 1][1], n.pts[k][2] - n.pts[k - 1][2]));
  const zs = n.pts.map(p => p[3]);
  const zMin = Math.min(...zs), zMax = Math.max(...zs), total = Math.max(1, d.at(-1));
  const sx = (W - 2 * pad) / total, sz = (H - 2 * pad - 14) / Math.max(1, zMax - zMin);
  const s = Math.min(sx, sz * 3); // keep the arc's shape roughly true to scale
  const X = i => pad + d[i] * sx, Y = z => H - pad - (z - zMin) * Math.min(sz, s);
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = '#ffffff14'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(pad, Y(zMin)); ctx.lineTo(W - pad, Y(zMin)); ctx.stroke();
  const c = NADE_COLOR[n.type];
  ctx.strokeStyle = c; ctx.lineWidth = 4; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.beginPath();
  n.pts.forEach((p, i) => (i ? ctx.lineTo(X(i), Y(p[3])) : ctx.moveTo(X(i), Y(p[3]))));
  ctx.stroke();
  ctx.fillStyle = c;
  for (const b of n.bounces) { const i = n.pts.indexOf(b); ctx.beginPath(); ctx.arc(X(i), Y(b[3]), 6, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(X(0), Y(zs[0]), 7, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(X(n.pts.length - 1), Y(zs.at(-1)), 7, 0, Math.PI * 2); ctx.fill();
  const top = zs.indexOf(zMax);
  ctx.font = '600 22px "Segoe UI", sans-serif'; ctx.fillStyle = '#8d9ab2'; ctx.textAlign = 'center';
  if (zMax - zs[0] > 20) ctx.fillText(`+${Math.round(zMax - zs[0])} u`, clamp(X(top), 40, W - 40), Math.max(20, Y(zMax) - 10));
}

document.addEventListener('keydown', e => {
  if (e.target.closest('.cmp-menu, .pick-btn, .pick-seg')) return;
  if (state.tab !== 'radar' || !state.radar.data?.rounds || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range') return;
  const R = state.radar, tr = R.data.tickrate;
  const step = e.shiftKey ? 8 : 5 * tr;
  if (e.key === ' ') { R.playing = !R.playing; e.preventDefault(); }
  else if (e.key === 'ArrowRight') { R.tick += step; e.preventDefault(); }
  else if (e.key === 'ArrowLeft') { R.tick -= step; e.preventDefault(); }
  else if (e.key === 'ArrowDown' && R.round < R.data.rounds.length) { setRadarRound(R.round + 1); renderDetail(); e.preventDefault(); }
  else if (e.key === 'ArrowUp' && R.round > 1) { setRadarRound(R.round - 1); renderDetail(); e.preventDefault(); }
  else if (e.key === 'Escape' && R.nade != null) selectNade(null);
});

function startRadarLoop() {
  const R = state.radar;
  if (R.raf) return;
  let last = performance.now();
  const frame = now => {
    const dt = Math.min(100, now - last);
    last = now;
    if (state.tab !== 'radar' || !R.els?.canvas.isConnected || R.data?.id !== state.demo?.id) { R.raf = 0; R.playing = false; return; }
    const rd = radarRound(), stop = roundStop(R.data, rd);
    if (R.playing) R.tick += dt / 1000 * R.data.tickrate * R.speed;
    R.tick = Math.max(rd.startTick, Math.min(stop, R.tick));
    if (R.tick >= stop) R.playing = false;
    drawRadar();
    R.raf = requestAnimationFrame(frame);
  };
  R.raf = requestAnimationFrame(frame);
}

// One player's state at a (fractional) tick, interpolated between the two surrounding samples.
function playerAt(data, p, tick) {
  const { header } = data.track, v = data.view, P = header.players.length;
  const s = (tick - header.firstTick) / header.step;
  const s0 = Math.max(0, Math.min(header.samples - 1, Math.floor(s)));
  const s1 = Math.min(header.samples - 1, s0 + 1);
  const f = Math.max(0, Math.min(1, s - s0));
  const o0 = (s0 * P + p) * header.rec, o1 = (s1 * P + p) * header.rec;
  const flags = v.getUint8(o0 + 9);
  if (!(flags & 1)) return null;
  const lerp = (a, b) => a + (b - a) * f;
  const pres1 = v.getUint8(o1 + 9) & 1;
  const g = (o, k) => v.getInt16(o + k, true);
  let yaw0 = v.getUint8(o0 + 6), yaw1 = pres1 ? v.getUint8(o1 + 6) : yaw0;
  if (yaw1 - yaw0 > 128) yaw1 -= 256; else if (yaw0 - yaw1 > 128) yaw1 += 256;
  const w = v.getUint8(o0 + 8);
  return {
    x: pres1 ? lerp(g(o0, 0), g(o1, 0)) : g(o0, 0),
    y: pres1 ? lerp(g(o0, 2), g(o1, 2)) : g(o0, 2),
    z: g(o0, 4),
    yaw: lerp(yaw0, yaw1) / 256 * 360,
    hp: v.getUint8(o0 + 7),
    weapon: w === 255 ? '' : header.weapons[w],
    alive: !!(flags & 2),
    ct: !!(flags & 4),
  };
}

// ---------- 2D replay drawing ----------
// Effects are timed in demo ticks, so scrubbing shows the same frame as playing; only the idle motion (smoke
// drifting, flames flickering, pulses) follows the wall clock, so a paused replay still looks alive.
const TAU = Math.PI * 2;
const easeOut = k => 1 - (1 - clamp(k, 0, 1)) ** 3;
const easeBack = k => { k = clamp(k, 0, 1); const c = 1.9; return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2; };
const rgbOf = hex => { const n = parseInt(hex.slice(1, 7), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const rgba = (hex, a) => `rgba(${rgbOf(hex).join(',')},${clamp(a, 0, 1)})`;
const TEAM_COLOR = { CT: '#6ea8ff', T: '#e9b949' };
const DEATH_TICKS = 40, KILL_LINE_TICKS = 56, FEED_TICKS = 6 * 64, PLAYER_TRAIL = 18, TRAIL_STEP = 4;
// Deterministic random numbers per grenade, so a smoke keeps its shape while scrubbing.
function seeded(seed) {
  let s = (Math.imul(seed | 0, 2654435761) >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
function fillCircle(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, TAU); ctx.fill(); }

// Smoke: blooms out in under a second, a soft cloud of drifting puffs with a team-coloured rim, thins out at the end.
function drawSmokeCloud(ctx, x, y, r, age, left, team, seed, now) {
  const grow = easeOut(age / 55), out = clamp(left / 96, 0, 1);
  const R = r * (0.3 + 0.7 * grow) * (1 + 0.1 * (1 - out));
  const rand = seeded(seed);
  ctx.save();
  ctx.globalAlpha *= 0.25 + 0.75 * out;
  const base = ctx.createRadialGradient(x, y, R * 0.15, x, y, R * 1.02);
  base.addColorStop(0, 'rgba(206,212,222,0.9)'); base.addColorStop(0.72, 'rgba(184,191,203,0.78)'); base.addColorStop(1, 'rgba(160,168,182,0)');
  ctx.fillStyle = base; fillCircle(ctx, x, y, R * 1.02);
  for (let i = 0; i < 10; i++) {
    const a = rand() * TAU + now * 0.06 * (rand() - 0.5), d = R * (0.2 + 0.55 * rand()), pr = R * (0.32 + 0.22 * rand());
    const wob = Math.sin(now * (0.5 + rand()) + i * 1.3) * R * 0.04;
    const px = x + Math.cos(a) * (d + wob), py = y + Math.sin(a) * (d + wob);
    const g = ctx.createRadialGradient(px, py, 0, px, py, pr);
    g.addColorStop(0, 'rgba(240,243,248,0.5)'); g.addColorStop(1, 'rgba(240,243,248,0)');
    ctx.fillStyle = g; fillCircle(ctx, px, py, pr);
  }
  ctx.strokeStyle = rgba(TEAM_COLOR[team] || '#d9dee7', 0.6 * out); ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.arc(x, y, R * 0.98, 0, TAU); ctx.stroke();
  ctx.restore();
}
// Molotov: a glowing pool of flickering flames with embers rising, and a slowly turning dashed edge.
function drawFire(ctx, x, y, r, age, left, seed, now) {
  const grow = easeOut(age / 28), out = clamp(left / 40, 0, 1), R = r * (0.35 + 0.65 * grow);
  const rand = seeded(seed);
  ctx.save();
  ctx.globalAlpha *= out;
  const glow = ctx.createRadialGradient(x, y, 0, x, y, R * 1.2);
  glow.addColorStop(0, 'rgba(255,130,40,0.42)'); glow.addColorStop(0.7, 'rgba(230,70,20,0.25)'); glow.addColorStop(1, 'rgba(200,40,10,0)');
  ctx.fillStyle = glow; fillCircle(ctx, x, y, R * 1.2);
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 16; i++) {
    const a = rand() * TAU, d = R * Math.sqrt(rand()) * 0.82, fr = R * (0.16 + 0.12 * rand());
    const flick = 0.65 + 0.35 * Math.sin(now * (7 + 4 * rand()) + i * 1.7);
    const fx = x + Math.cos(a) * d, fy = y + Math.sin(a) * d;
    const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, fr * (0.85 + 0.3 * flick));
    g.addColorStop(0, `rgba(255,236,160,${0.75 * flick})`); g.addColorStop(0.4, `rgba(255,140,40,${0.55 * flick})`); g.addColorStop(1, 'rgba(200,40,10,0)');
    ctx.fillStyle = g; fillCircle(ctx, fx, fy, fr * 1.15);
  }
  for (let i = 0; i < 12; i++) {
    const a = rand() * TAU, d = R * Math.sqrt(rand()) * 0.8, phase = (now * (0.5 + 0.5 * rand()) + rand()) % 1;
    ctx.fillStyle = `rgba(255,${180 + 60 * rand() | 0},90,${(1 - phase) * 0.9})`;
    fillCircle(ctx, x + Math.cos(a) * d + Math.sin(now * 3 + i) * 2, y + Math.sin(a) * d - phase * R * 0.45, 1.6 + 1.2 * (1 - phase));
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = 'rgba(255,150,60,0.6)'; ctx.lineWidth = 2; ctx.setLineDash([7, 7]); ctx.lineDashOffset = -now * 14;
  ctx.beginPath(); ctx.arc(x, y, R, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
  ctx.restore();
}
// Flashbang: a white pop with rays.
function drawFlashPop(ctx, x, y, age, seed) {
  const k = clamp(age / BURST_TICKS, 0, 1), e = easeOut(k), rand = seeded(seed);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createRadialGradient(x, y, 0, x, y, 16 + 70 * e);
  g.addColorStop(0, `rgba(255,255,255,${1 - k})`); g.addColorStop(0.35, `rgba(255,252,210,${0.7 * (1 - k)})`); g.addColorStop(1, 'rgba(255,250,200,0)');
  ctx.fillStyle = g; fillCircle(ctx, x, y, 16 + 70 * e);
  ctx.strokeStyle = `rgba(255,255,235,${0.85 * (1 - k)})`; ctx.lineWidth = 2.5;
  const turn = rand() * TAU;
  for (let i = 0; i < 10; i++) {
    const a = turn + i * TAU / 10, r0 = 10 + 18 * e, r1 = r0 + (22 + 30 * rand()) * (0.4 + e);
    ctx.beginPath(); ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0); ctx.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1); ctx.stroke();
  }
  ctx.restore();
}
// HE: a fireball, a shockwave to its damage radius and sparks.
function drawHePop(ctx, x, y, age, blast, seed) {
  const k = clamp(age / (BURST_TICKS * 1.4), 0, 1), e = easeOut(k), rand = seeded(seed);
  ctx.save();
  ctx.strokeStyle = `rgba(255,120,80,${0.8 * (1 - k)})`; ctx.lineWidth = 2 + 6 * (1 - k);
  ctx.beginPath(); ctx.arc(x, y, 8 + blast * e, 0, TAU); ctx.stroke();
  ctx.globalCompositeOperation = 'lighter';
  const fr = 12 + 30 * e;
  const g = ctx.createRadialGradient(x, y, 0, x, y, fr);
  g.addColorStop(0, `rgba(255,240,180,${1 - k})`); g.addColorStop(0.45, `rgba(255,120,40,${0.8 * (1 - k)})`); g.addColorStop(1, 'rgba(160,30,10,0)');
  ctx.fillStyle = g; fillCircle(ctx, x, y, fr);
  for (let i = 0; i < 14; i++) {
    const a = rand() * TAU, d = (20 + 70 * rand()) * e;
    ctx.fillStyle = `rgba(255,${150 + 90 * rand() | 0},80,${1 - k})`;
    fillCircle(ctx, x + Math.cos(a) * d, y + Math.sin(a) * d, 2.4 * (1 - k) + 0.6);
  }
  ctx.restore();
}
// A death: a burst in the victim's team colour, then an X that pops in and stays.
function drawDeath(ctx, x, y, age, team) {
  const c = TEAM_COLOR[team] || '#ccc';
  if (age < DEATH_TICKS) {
    const k = age / DEATH_TICKS, e = easeOut(k);
    ctx.save();
    const g = ctx.createRadialGradient(x, y, 0, x, y, 12 + 30 * e);
    g.addColorStop(0, `rgba(255,70,70,${0.55 * (1 - k)})`); g.addColorStop(1, 'rgba(255,70,70,0)');
    ctx.fillStyle = g; fillCircle(ctx, x, y, 12 + 30 * e);
    ctx.strokeStyle = rgba(c, 1 - k); ctx.lineWidth = 1 + 4 * (1 - k);
    ctx.beginPath(); ctx.arc(x, y, 10 + 34 * e, 0, TAU); ctx.stroke();
    ctx.restore();
  }
  const s = 8 * easeBack(age / 12);
  ctx.save();
  ctx.globalAlpha *= age < DEATH_TICKS ? 1 : 0.75;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#0a0e16'; ctx.lineWidth = 7.5;
  ctx.beginPath(); ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y + s); ctx.moveTo(x + s, y - s); ctx.lineTo(x - s, y + s); ctx.stroke();
  ctx.strokeStyle = c; ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();
}

function drawRadar() {
  const R = state.radar, data = R.data, info = R.info, els = R.els;
  const ctx = els.canvas.getContext('2d');
  const t = R.tick, tr = data.tickrate, rd = radarRound(), rr = data.per.get(rd.num);
  const now = performance.now() / 1000;
  const lowerView = R.floor === 'lower';
  const fade = z => info.lowerBelow !== undefined && onLower(info, z) !== lowerView;
  // Markers are drawn in units of u canvas pixels, so their sizes below stay readable at any zoom:
  // they grow a little when zoomed in, while smokes and fires keep their real size.
  const canvas = els.canvas, v = R.view;
  const u = canvas.width / RADAR_SIZE * Math.min(1.8, 0.8 + 0.2 * v.k);
  const px = (x, y) => { const [cx, cy] = viewPt(canvas, v, ...toPx(info, x, y)); return [cx / u, cy / u]; };
  const units = w => w / info.scale * viewScale(canvas, v) / u;
  const circle = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, TAU); };
  const bs = bombState(data, rd, t);
  const sel = R.nade != null ? data.nades[R.nade] : null;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (R.image) {
    applyView(ctx, canvas, v);
    ctx.drawImage(R.image, 0, 0, RADAR_SIZE, RADAR_SIZE);
    // A soft vignette: the radar picture recedes, the action stands out.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const vg = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, canvas.width * 0.35, canvas.width / 2, canvas.height / 2, canvas.width * 0.75);
    vg.addColorStop(0, 'rgba(6,9,14,0)'); vg.addColorStop(1, 'rgba(6,9,14,0.45)');
    ctx.fillStyle = vg; ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.setTransform(u, 0, 0, u, 0, 0);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  // Grenade effects: smokes and fires last until their expire event, flashes and HEs are short bursts.
  const gr = rr.grenades;
  for (const g of gr) {
    if (g.expire || g.tick > t) continue;
    const end = g.type === 'smoke' || g.type === 'molotov' || g.type === 'decoy'
      ? (gr.find(x => x.expire && x.type === g.type && x.entity === g.entity && x.tick >= g.tick)?.tick ?? g.tick + (g.type === 'smoke' ? SMOKE_TICKS : g.type === 'decoy' ? DECOY_TICKS : MOLOTOV_TICKS))
      : g.tick + BURST_TICKS * 1.4;
    if (t > end) continue;
    const [x, y] = px(g.pos[0], g.pos[1]);
    const age = t - g.tick, left = end - t, seed = g.entity || g.tick;
    ctx.globalAlpha = fade(g.pos[2]) ? 0.3 : 1;
    if (g.type === 'smoke') drawSmokeCloud(ctx, x, y, units(SMOKE_RADIUS), age, left, g.team, seed, now);
    else if (g.type === 'molotov') drawFire(ctx, x, y, units(MOLOTOV_RADIUS), age, left, seed, now);
    else if (g.type === 'flash') { if (age <= BURST_TICKS) drawFlashPop(ctx, x, y, age, seed); }
    else if (g.type === 'he') drawHePop(ctx, x, y, age, units(350), seed);
    else if (g.type === 'decoy') {
      const k = (now * 1.6) % 1;
      ctx.strokeStyle = `rgba(190,200,215,${0.7 * (1 - k)})`; ctx.lineWidth = 2; circle(x, y, 6 + 22 * k); ctx.stroke();
      ctx.fillStyle = '#9aa6b5'; circle(x, y, 4); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // Grenade paths: each flight while in the air and shortly after, every flight this round with
  // "Grenade paths" on, and the selected one in full (dashed where it hasn't flown yet).
  const pathTo = (n, upto) => {
    ctx.beginPath();
    let i = 0;
    for (const p of n.pts) {
      if (p[0] > upto) break;
      const [x, y] = px(p[1], p[2]);
      i++ ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    if (upto > n.t0 && upto < n.t1) { const q = nadePos(n, upto); ctx.lineTo(...px(q[1], q[2])); }
  };
  for (const n of rr.nades) {
    if (n.t0 > t || n === sel) continue;
    const after = t - n.t1;
    if (!R.paths && after > TRAIL_TICKS) continue;
    const hover = R.hover === n.i;
    ctx.globalAlpha = (fade(n.land[3]) ? 0.3 : 1) * (hover ? 1 : after <= 0 ? 0.55 : R.paths ? 0.45 : 0.55 * (1 - after / TRAIL_TICKS));
    ctx.strokeStyle = NADE_COLOR[n.type]; ctx.lineWidth = hover ? 4 : 2; ctx.setLineDash([3, 6]);
    pathTo(n, Math.min(t, n.t1)); ctx.stroke(); ctx.setLineDash([]);
    if (R.paths && n.throw && after > 0) {
      const [x, y] = px(n.throw.pos[0], n.throw.pos[1]);
      ctx.lineWidth = 2; circle(x, y, 5); ctx.stroke();
    }
  }
  if (sel) {
    const c = NADE_COLOR[sel.type];
    ctx.globalAlpha = 1; ctx.strokeStyle = c; ctx.shadowColor = c; ctx.shadowBlur = 12;
    ctx.lineWidth = 4; ctx.setLineDash([2, 9]); ctx.lineDashOffset = -now * 30;
    pathTo(sel, sel.t1); ctx.stroke();
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
    if (t > sel.t0) { ctx.lineWidth = 5; pathTo(sel, Math.min(t, sel.t1)); ctx.stroke(); }
    ctx.shadowBlur = 0;
    ctx.fillStyle = c;
    for (const b of sel.bounces) { const [x, y] = px(b[1], b[2]); circle(x, y, 5); ctx.fill(); }
    // Landing spot, with a slow ping
    const [lx, ly] = px(sel.land[1], sel.land[2]);
    const pk = (now * 0.8) % 1;
    ctx.strokeStyle = rgba(c, 0.7 * (1 - pk)); ctx.lineWidth = 2; circle(lx, ly, 9 + 22 * pk); ctx.stroke();
    ctx.strokeStyle = '#0a0e16'; ctx.lineWidth = 3; circle(lx, ly, 9); ctx.fill(); ctx.stroke();
    // Throw spot with the direction they aimed
    if (sel.throw) {
      const th = sel.throw, [x, y] = px(th.pos[0], th.pos[1]), a = -th.yaw * Math.PI / 180;
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
      circle(x, y, 16); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x + Math.cos(a) * 16, y + Math.sin(a) * 16); ctx.lineTo(x + Math.cos(a) * 46, y + Math.sin(a) * 46); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * 54, y + Math.sin(a) * 54);
      ctx.lineTo(x + Math.cos(a + 0.35) * 40, y + Math.sin(a + 0.35) * 40);
      ctx.lineTo(x + Math.cos(a - 0.35) * 40, y + Math.sin(a - 0.35) * 40);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // Bomb: dropped, planted with its countdown ring and a radar ping that beeps faster near the end, explosion
  if (bs.dropped && !bs.planted) {
    const [x, y] = px(bs.dropped[0], bs.dropped[1]);
    const pulse = (Math.sin(now * 4) + 1) / 2;
    ctx.globalAlpha = fade(bs.dropped[2]) ? 0.3 : 1;
    ctx.strokeStyle = `rgba(255,77,77,${0.3 + 0.5 * pulse})`; ctx.lineWidth = 3; circle(x, y, 13 + 4 * pulse); ctx.stroke();
    bombIcon(ctx, x, y, 1);
  }
  const planted = bs.planted;
  if (planted?.pos) {
    const [x, y] = px(planted.pos[0], planted.pos[1]);
    const ended = bs.ended;
    ctx.globalAlpha = fade(planted.pos[2]) ? 0.4 : 1;
    if (!ended) {
      const left = clamp((bs.explodeAt - t) / bs.c4, 0, 1);
      const period = (0.18 + 0.82 * left) * tr; // CS2's beeps speed up as the timer runs out
      const ph = ((t - planted.tick) % period) / period;
      ctx.strokeStyle = `rgba(255,77,77,${0.8 * (1 - ph)})`; ctx.lineWidth = 3; circle(x, y, 18 + 46 * easeOut(ph)); ctx.stroke();
      ctx.fillStyle = `rgba(255,77,77,${0.12 + 0.3 * (1 - ph)})`; circle(x, y, 30); ctx.fill();
      ctx.strokeStyle = '#ffffff22'; ctx.lineWidth = 5; circle(x, y, 26); ctx.stroke();
      ctx.strokeStyle = left < 0.25 ? '#ff4d4d' : '#ff8a5c'; ctx.beginPath(); ctx.arc(x, y, 26, -Math.PI / 2, -Math.PI / 2 + TAU * left); ctx.stroke();
    }
    if (ended?.type === 'exploded' && t - ended.tick < EXPLOSION_TICKS) {
      const k = (t - ended.tick) / EXPLOSION_TICKS;
      const g = ctx.createRadialGradient(x, y, 0, x, y, units(300 + 900 * easeOut(k)));
      g.addColorStop(0, `rgba(255,220,120,${0.9 * (1 - k)})`); g.addColorStop(0.5, `rgba(255,90,40,${0.6 * (1 - k)})`); g.addColorStop(1, 'rgba(255,60,30,0)');
      ctx.fillStyle = g; circle(x, y, units(300 + 900 * easeOut(k))); ctx.fill();
      ctx.strokeStyle = `rgba(255,200,140,${1 - k})`; ctx.lineWidth = 6 * (1 - k) + 1; circle(x, y, units(200 + 1400 * easeOut(k))); ctx.stroke();
    }
    if (ended?.type === 'defused' && t - ended.tick < 64) {
      const k = (t - ended.tick) / 64;
      ctx.strokeStyle = `rgba(110,168,255,${1 - k})`; ctx.lineWidth = 4; circle(x, y, 20 + 50 * easeOut(k)); ctx.stroke();
    }
    if (ended?.type !== 'exploded' || t - ended.tick < 8) bombIcon(ctx, x, y, 1.2, ended?.type === 'defused' ? '#6ea8ff' : '#ff4d4d');
  }
  ctx.globalAlpha = 1;

  // Deaths so far this round
  for (const k of rr.kills) {
    if (k.tick > t || !k.victimPos) continue;
    const [x, y] = px(k.victimPos[0], k.victimPos[1]);
    ctx.globalAlpha = fade(k.victimPos[2]) ? 0.25 : 1;
    drawDeath(ctx, x, y, t - k.tick, k.victimTeam);
  }
  ctx.globalAlpha = 1;

  // Shots: a tracer from the shooter in the direction they fired, ending on the player when it hit.
  // Tracers stay a little longer at high playback speeds, so they don't vanish between frames.
  if (R.shots) {
    const win = TRACER_TICKS * Math.max(1, R.playing ? R.speed / 2 : 1);
    for (const s of rr.shots) {
      if (s.tick > t) break;
      const age = t - s.tick;
      if (age > win) continue;
      const k = 1 - age / win;
      const [x0, y0] = px(s.x, s.y);
      ctx.globalAlpha = fade(s.z) ? 0.3 : 1;
      if (s.hit) {
        const [x1, y1] = px(s.hit.x, s.hit.y);
        ctx.strokeStyle = `rgba(255,96,80,${k})`; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        ctx.fillStyle = `rgba(255,140,120,${k})`; circle(x1, y1, 4 + 6 * (1 - k)); ctx.fill();
      } else {
        const a = s.yaw * Math.PI / 180;
        const [x1, y1] = px(s.x + Math.cos(a) * TRACER_LEN, s.y + Math.sin(a) * TRACER_LEN);
        const g = ctx.createLinearGradient(x0, y0, x1, y1);
        g.addColorStop(0, `rgba(255,228,150,${0.95 * k})`); g.addColorStop(1, 'rgba(255,228,150,0)');
        ctx.strokeStyle = g; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      }
      if (age < 4) { // muzzle flash
        const a = -s.yaw * Math.PI / 180, f = 1 - age / 4;
        ctx.fillStyle = `rgba(255,214,110,${f})`; circle(x0 + Math.cos(a) * 12, y0 + Math.sin(a) * 12, 7 * f + 3); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  // Kill lines: killer to victim, flashing in the killer's colour for a moment.
  for (const k of rr.kills) {
    const age = t - k.tick;
    if (age < 0 || age > KILL_LINE_TICKS || !k.attackerPos || !k.victimPos || k.attacker === k.victim) continue;
    const kk = age / KILL_LINE_TICKS;
    const [x0, y0] = px(k.attackerPos[0], k.attackerPos[1]), [x1, y1] = px(k.victimPos[0], k.victimPos[1]);
    const c = TEAM_COLOR[k.attackerTeam] || '#fff';
    ctx.globalAlpha = fade(k.victimPos[2]) ? 0.3 : 1;
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, rgba(c, 0.15 * (1 - kk))); g.addColorStop(1, rgba(k.headshot ? '#ff5d5d' : c, 0.95 * (1 - kk)));
    ctx.strokeStyle = g; ctx.lineWidth = 3.5 * (1 - kk) + 1; ctx.setLineDash([10, 6]); ctx.lineDashOffset = -age * 1.5;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;

  // Players: a short motion trail, a view cone, the token with a health ring, the point-of-view player haloed.
  const pov = state.analysis?.player?.steamid;
  const players = data.track.header.players.map((id, i) => ({ id, i, name: data.names[id] || id, s: playerAt(data, i, t) })).filter(p => p.s);
  const blind = new Map();
  for (const b of rr.blinds) if (b.tick <= t && t < b.end) blind.set(b.victim, Math.max(blind.get(b.victim) || 0, (b.end - t) / (b.end - b.tick)));
  ctx.textAlign = 'center';
  const labels = [];
  for (const p of players) {
    if (!p.s.alive) continue;
    const color = p.s.ct ? '#6ea8ff' : '#e9b949';
    ctx.globalAlpha = fade(p.s.z) ? 0.3 : 1;
    let prev = px(p.s.x, p.s.y);
    for (let j = 1; j <= PLAYER_TRAIL; j++) {
      const q = playerAt(data, p.i, t - j * TRAIL_STEP);
      if (!q?.alive || Math.hypot(q.x - p.s.x, q.y - p.s.y) > 900) break;
      const cur = px(q.x, q.y), f = 1 - j / PLAYER_TRAIL;
      ctx.strokeStyle = rgba(color, 0.4 * f); ctx.lineWidth = 1 + 5 * f;
      ctx.beginPath(); ctx.moveTo(...prev); ctx.lineTo(...cur); ctx.stroke();
      prev = cur;
    }
  }
  for (const p of players) {
    if (!p.s.alive) continue;
    const [x, y] = px(p.s.x, p.s.y);
    const color = p.s.ct ? '#6ea8ff' : '#e9b949';
    const alpha = fade(p.s.z) ? 0.3 : 1;
    ctx.globalAlpha = alpha;
    const a = -p.s.yaw * Math.PI / 180;
    const cone = ctx.createRadialGradient(x, y, 8, x, y, 78);
    cone.addColorStop(0, rgba(color, 0.42)); cone.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = cone; ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, 78, a - 0.62, a + 0.62); ctx.closePath(); ctx.fill();
    const fl = blind.get(p.id);
    if (fl) {
      const g = ctx.createRadialGradient(x, y, 6, x, y, 34);
      g.addColorStop(0, `rgba(255,255,255,${0.95 * fl})`); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; circle(x, y, 34); ctx.fill();
    }
    if (p.id === pov) {
      const pk = (now * 1.2) % 1;
      ctx.strokeStyle = `rgba(255,255,255,${0.55 * (1 - pk)})`; ctx.lineWidth = 2; circle(x, y, 16 + 14 * pk); ctx.stroke();
    }
    // Token: shaded disc, a notch where they look, a health ring around it.
    ctx.shadowColor = '#000a'; ctx.shadowBlur = 8;
    const body = ctx.createRadialGradient(x - 3, y - 4, 1, x, y, 12);
    body.addColorStop(0, rgba(color, 1)); body.addColorStop(1, `rgba(${rgbOf(color).map(c => c * 0.6 | 0).join(',')},1)`);
    ctx.fillStyle = body; circle(x, y, 11); ctx.fill();
    ctx.shadowBlur = 0;
    if (fl) { ctx.fillStyle = `rgba(255,255,255,${0.8 * fl})`; circle(x, y, 11); ctx.fill(); }
    ctx.lineWidth = p.id === pov ? 3 : 2; ctx.strokeStyle = p.id === pov ? '#fff' : '#0a0e16'; circle(x, y, 11); ctx.stroke();
    ctx.fillStyle = p.id === pov ? '#fff' : '#0a0e16';
    ctx.beginPath(); ctx.moveTo(x + Math.cos(a) * 19, y + Math.sin(a) * 19);
    ctx.lineTo(x + Math.cos(a + 0.5) * 11, y + Math.sin(a + 0.5) * 11); ctx.lineTo(x + Math.cos(a - 0.5) * 11, y + Math.sin(a - 0.5) * 11); ctx.fill();
    const hp = clamp(p.s.hp / 100, 0, 1);
    ctx.strokeStyle = '#0a0e16bb'; ctx.lineWidth = 4; circle(x, y, 15); ctx.stroke();
    const low = hp <= 0.25 && (Math.sin(now * 8) > 0);
    ctx.strokeStyle = hp > 0.6 ? '#45d483' : hp > 0.3 ? '#f5c344' : low ? '#ff9aa8' : '#ff4d63'; ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.arc(x, y, 15, -Math.PI / 2, -Math.PI / 2 + TAU * hp); ctx.stroke();
    // Plant / defuse progress around the player
    const act = bs.planting?.player === p.id ? [bs.planting.frac, '#ff4d4d'] : bs.defusing?.player === p.id ? [bs.defusing.frac, '#6ea8ff'] : null;
    if (act) {
      ctx.strokeStyle = '#0a0e16aa'; ctx.lineWidth = 6; circle(x, y, 22); ctx.stroke();
      ctx.strokeStyle = act[1]; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(x, y, 22, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(act[0], 0, 1)); ctx.stroke();
    }
    if (bs.carrier === p.id) bombIcon(ctx, x + 14, y + 12, 0.75);
    ctx.font = '600 20px "Segoe UI", sans-serif';
    const label = p.name.length > 14 ? p.name.slice(0, 13) + '…' : p.name;
    labels.push({ x, y, label, w: ctx.measureText(label).width + 10, color: p.id === pov ? '#fff' : color, alpha, pov: p.id === pov });
  }
  // Name tags go on after every marker: players standing together (spawn, a stack) get their tags
  // stacked upward with a thin leader line instead of printed on top of each other.
  ctx.font = '600 20px "Segoe UI", sans-serif';
  const placed = [];
  for (const l of labels.sort((a, b) => b.pov - a.pov || b.y - a.y)) {
    let top = l.y - 46;
    for (let i = 0; i < 6 && placed.some(r => l.x - l.w / 2 < r.x + r.w && l.x + l.w / 2 > r.x && top < r.y + 24 && top + 24 > r.y); i++) top -= 26;
    placed.push({ x: l.x - l.w / 2, y: top, w: l.w });
    ctx.globalAlpha = l.alpha;
    if (top < l.y - 46) { ctx.strokeStyle = '#0a0e16aa'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(l.x, l.y - 16); ctx.lineTo(l.x, top + 24); ctx.stroke(); }
    ctx.fillStyle = '#0a0e16cc'; ctx.beginPath(); ctx.roundRect(l.x - l.w / 2, top, l.w, 24, 5); ctx.fill();
    ctx.fillStyle = l.color; ctx.fillText(l.label, l.x, top + 19);
  }
  ctx.globalAlpha = 1;

  // Grenades in the air, on top of everything: lifted by their height over a ground shadow, with a glowing tail.
  for (const n of rr.nades) {
    if (n.t0 > t || t > n.t1) continue;
    const [, wx, wy, wz] = nadePos(n, t);
    const lift = (z => clamp((z - n.pts[0][3] + 40) / 9, 0, 30));
    const [x, y] = px(wx, wy);
    const c = NADE_COLOR[n.type];
    ctx.globalAlpha = fade(wz) ? 0.35 : 1;
    ctx.fillStyle = 'rgba(0,0,0,0.4)'; ctx.beginPath(); ctx.ellipse(x, y, 6, 4, 0, 0, TAU); ctx.fill();
    ctx.beginPath();
    let first = true;
    for (let tt = Math.max(n.t0, t - 24); tt <= t; tt += 2) {
      const q = nadePos(n, tt), [qx, qy] = px(q[1], q[2]), ly = qy - lift(q[3]);
      first ? ctx.moveTo(qx, ly) : ctx.lineTo(qx, ly); first = false;
    }
    ctx.strokeStyle = rgba(c, 0.55); ctx.lineWidth = 4; ctx.stroke();
    const ly = y - lift(wz);
    ctx.shadowColor = c; ctx.shadowBlur = 14;
    ctx.fillStyle = c; ctx.strokeStyle = '#0a0e16'; ctx.lineWidth = 2.5;
    circle(x, ly, 6.5); ctx.fill(); ctx.stroke();
    ctx.shadowBlur = 0;
  }
  ctx.globalAlpha = 1;

  // Damage numbers floating up from whoever got hit
  if (R.shots) {
    ctx.font = '800 19px "Segoe UI", sans-serif';
    ctx.lineWidth = 4; ctx.strokeStyle = '#0a0e16';
    for (const d of rr.damage) {
      if (d.tick > t) break;
      const age = t - d.tick;
      if (age > DMG_TICKS || /inferno/.test(d.weapon) || !d.dmg) continue;
      const [x, y] = px(d.x, d.y);
      const pop = age < 8 ? 1 + 0.35 * (1 - age / 8) : 1;
      ctx.globalAlpha = 1 - age / DMG_TICKS;
      const yy = y - 54 - age * 0.35;
      const txt = `-${d.dmg}${d.head ? ' HS' : ''}`;
      ctx.save(); ctx.translate(x + 18, yy); ctx.scale(pop, pop);
      ctx.strokeText(txt, 0, 0);
      ctx.fillStyle = d.head ? '#ff5d5d' : '#ffd0c4'; ctx.fillText(txt, 0, 0);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  // Hover label
  const hv = R.hover != null && R.hover !== R.nade ? data.nades[R.hover] : null;
  if (hv) {
    const at = t >= hv.t0 && t <= hv.t1 ? nadePos(hv, t) : t > hv.t1 ? hv.land : hv.pts[0];
    const [x, y] = px(at[1], at[2]);
    const txt = `${NADE_LABEL[hv.type]} · ${data.names[hv.thrower] || '?'} — click for the throw`;
    ctx.font = '600 18px "Segoe UI", sans-serif'; ctx.textAlign = 'left';
    const w = ctx.measureText(txt).width + 16;
    ctx.fillStyle = '#0a0e16e6'; ctx.fillRect(x + 14, y + 10, w, 28);
    ctx.fillStyle = NADE_COLOR[hv.type]; ctx.fillRect(x + 14, y + 10, 4, 28);
    ctx.fillStyle = '#e8edf6'; ctx.fillText(txt, x + 24, y + 30);
    ctx.textAlign = 'center';
  }

  // Controls, HUD, team lists and side lists (DOM; only touched when something visible changed)
  if (!els.dragging) els.slider.value = t;
  if (els.playing !== R.playing) {
    els.playing = R.playing;
    els.playBtn.replaceChildren(icon(R.playing ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/>' : ICONS.play));
  }
  drawHud(data, rd, t, bs);
  drawMapOverlay(data, rd, rr, t, players);
  if (els.r3dWhen) { const when = `Round ${rd.num} · ${clockLabel(data, rd, t)}`; if (els.r3dWhen.textContent !== when) els.r3dWhen.textContent = when; }
  const sig = players.map(p => `${p.s.alive ? p.s.hp : 0}${p.s.weapon}${blind.has(p.id) ? 'f' : ''}`).join() + bs.carrier + !!bs.planting + !!bs.defusing
    + rr.kills.filter(k => k.tick <= t).length + '|' + rr.nades.filter(n => (n.throw?.tick ?? n.t0) <= t).length + R.list + R.nade;
  if (els.built !== sig) {
    els.built = sig;
    const side = ct => players.filter(p => p.s.ct === ct).sort((x, y) => x.name.localeCompare(y.name)).map(p =>
      h('div', { class: `rp ${p.s.alive ? '' : 'dead'} ${p.id === pov ? 'me' : ''}` },
        h('div', { class: 'rp-top' },
          (els.avatars ||= new Map()).get(p.id) || els.avatars.set(p.id, avatar(p.name, p.id, 'xs')).get(p.id), // reused, so animated pictures keep playing
          h('span', { class: 'rp-name' }, p.name),
          bs.carrier === p.id ? h('span', { class: 'rp-c4', title: 'Carries the bomb' }, 'C4') : null,
          blind.has(p.id) ? h('span', { class: 'rp-flash', title: 'Flashed' }, 'flashed') : null,
          h('span', { class: 'rp-hp' }, p.s.alive ? p.s.hp : '✕')),
        h('div', { class: 'rp-bar' }, h('div', { style: { width: `${p.s.alive ? p.s.hp : 0}%`, background: ct ? 'var(--ct)' : 'var(--t)' } })),
        h('div', { class: 'rp-w' }, !p.s.alive ? '' : bs.planting?.player === p.id ? 'Planting…' : bs.defusing?.player === p.id ? 'Defusing…' : p.s.weapon)));
    els.teams.replaceChildren(h('div', { class: 'rt side-CT' }, sideTag('CT', 'CT')), ...side(true), h('div', { class: 'rt side-T' }, sideTag('T', 'T')), ...side(false));
    if (R.list === 'utility') {
      els.feed.replaceChildren(...(rr.nades.length ? rr.nades.map(n => {
        const tick = n.throw?.tick ?? n.t0;
        const tech = n.throw && throwTechnique(n.throw);
        const team = n.thrower && data.pidx.has(n.thrower) ? (playerAt(data, data.pidx.get(n.thrower), tick)?.ct ? 'CT' : 'T') : '';
        return h('div', { class: `ru ${tick <= t ? '' : 'future'} ${n.i === R.nade ? 'on' : ''}`, style: { '--c': NADE_COLOR[n.type] }, title: 'Show how it was thrown', onclick: () => selectNade(n.i, true) },
          h('span', { class: 'rk-t' }, clockLabel(data, rd, tick)),
          h('span', { class: 'ru-type' }, h('span', { class: 'ru-dot' }), NADE_LABEL[n.type]),
          h('span', { class: `side-${team}` }, data.names[n.thrower] || '?'),
          tech ? h('span', { class: 'rk-w' }, tech.move.toLowerCase().replace(/,.*$/, '')) : null);
      }) : [h('div', { class: 'muted ru-empty' }, 'No grenades this round.')]));
    } else {
      els.feed.replaceChildren(...(rr.kills.length ? rr.kills.map(k => h('div', {
        class: `rk ${k.tick <= t ? '' : 'future'}`, title: 'Jump to this kill', onclick: () => { R.tick = k.tick - 2 * tr; },
      },
      h('span', { class: 'rk-t' }, clockLabel(data, rd, k.tick)),
      h('span', { class: `side-${k.attackerTeam}` }, data.names[k.attacker] || 'World'),
      h('span', { class: 'rk-w' }, k.weapon, k.headshot ? ' · HS' : '', k.wallbang ? ' · wallbang' : '', k.smoke ? ' · through smoke' : ''),
      h('span', { class: `side-${k.victimTeam}` }, data.names[k.victim] || '?'))) : [h('div', { class: 'muted ru-empty' }, 'No kills this round.')]));
    }
  }
}

// Replay kills name the gun as the scoreboard shows it ("AK-47", "Kukri Knife"); the icon wants its code.
const feedWeaponCode = w => {
  const name = String(w || '').toLowerCase();
  return /knife|bayonet|karambit|daggers/.test(name) ? 'knife' : HEAT_WEAPON_NAMES.get(name) || name;
};

// Over the map (DOM): players alive per side, a CS2-style kill feed of the last seconds, and banners when a
// round goes live or ends. Rebuilt only when what they show changes; the feed rows fade by themselves.
function drawMapOverlay(data, rd, rr, t, players) {
  const els = state.radar.els;
  if (!els.overlay) return;
  const alive = side => players.filter(p => p.s.ct === (side === 'CT') && p.s.alive).length;
  const total = side => players.filter(p => p.s.ct === (side === 'CT')).length;
  const aliveKey = `${alive('CT')}/${total('CT')}|${alive('T')}/${total('T')}`;
  if (els.aliveKey !== aliveKey) {
    els.aliveKey = aliveKey;
    const pips = side => h('span', { class: 'ro-pips' }, ...Array.from({ length: total(side) }, (_, i) => h('i', { class: i < alive(side) ? 'on' : '' })));
    els.alive.replaceChildren(
      h('span', { class: 'ro-side side-CT' }, h('b', {}, alive('CT')), pips('CT')),
      h('span', { class: 'ro-vs' }, 'vs'),
      h('span', { class: 'ro-side side-T' }, pips('T'), h('b', {}, alive('T'))));
  }
  const recent = rr.kills.filter(k => k.tick <= t && t - k.tick < FEED_TICKS).slice(-5);
  const feedKey = recent.map(k => k.tick + k.victim).join();
  if (els.feedKey !== feedKey) {
    const fresh = new Set(recent.filter(k => !els.feedRows?.has(k.tick + k.victim)).map(k => k.tick + k.victim));
    els.feedKey = feedKey;
    const rows = new Map();
    els.killfeed.replaceChildren(...recent.map(k => {
      const key = k.tick + k.victim;
      const parts = typeof killFeedParts === 'function' ? killFeedParts(k) : { before: [], after: [] };
      const row = els.feedRows?.get(key) || h('div', { class: `ro-kill ${k.attacker === state.analysis?.player?.steamid || k.victim === state.analysis?.player?.steamid ? 'mine' : ''}` },
        h('span', { class: `side-${k.attackerTeam}` }, data.names[k.attacker] || 'World'), ...parts.before,
        h('span', { class: 'ro-gun', title: k.weapon || '' }, weaponIcon(feedWeaponCode(k.weapon))), ...parts.after,
        h('span', { class: `side-${k.victimTeam}` }, data.names[k.victim] || '?'));
      if (fresh.has(key) && state.radar.playing) row.classList.add('enter');
      rows.set(key, row);
      return row;
    }));
    els.feedRows = rows;
  }
  for (const k of recent) {
    const row = els.feedRows.get(k.tick + k.victim), left = FEED_TICKS - (t - k.tick);
    if (row) row.style.opacity = String(clamp(left / 48, 0, 1));
  }
  // Banners: the round going live, and who won it.
  const tr = data.tickrate;
  const live = t >= rd.freezeEndTick && t - rd.freezeEndTick < 2 * tr;
  const over = t >= rd.endTick && t - rd.endTick < 4 * tr;
  const bannerKey = over ? `end${rd.num}` : live ? `live${rd.num}` : '';
  if (els.bannerKey !== bannerKey) {
    els.bannerKey = bannerKey;
    els.banner.replaceChildren(...(over ? [h('div', { class: `ro-banner win-${rd.winner}` }, h('b', {}, `${rd.winner === 'CT' ? 'Counter-Terrorists' : 'Terrorists'} win`),
      h('small', {}, (rd.reason || '').replace(/_/g, ' ')))]
      : live ? [h('div', { class: 'ro-banner live' }, h('b', {}, `Round ${rd.num}`), h('small', {}, 'Live'))] : []));
  }
}

// Small bomb marker: a red rounded square with "C4" written on it.
function bombIcon(ctx, x, y, s = 1, color = '#ff4d4d') {
  const w = 22 * s, hh = 15 * s;
  ctx.fillStyle = color; ctx.strokeStyle = '#0a0e16'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - hh / 2, w, hh, 3 * s); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#0a0e16'; ctx.font = `800 ${Math.round(11 * s)}px "Segoe UI", sans-serif`; ctx.textAlign = 'center';
  ctx.fillText('C4', x, y + 4 * s);
}

// Round clock over the map, and once the bomb is down: its timer, and any plant or defuse in progress.
function drawHud(data, rd, t, bs) {
  const els = state.radar.els, tr = data.tickrate;
  const c = roundClock(data, rd, t, bs);
  const deadline = bs.defusing ? bs.defusing.tick + bs.defusing.len : 0;
  const key = [c.kind, c.time == null ? '' : fmtClock(c.time, true), bs.planting?.player, Math.round((bs.planting?.frac || 0) * 50), bs.defusing?.player, Math.round((bs.defusing?.frac || 0) * 50), bs.ended?.type].join('|');
  if (els.hudKey === key) return;
  els.hudKey = key;
  const name = id => state.radar.data.names[id] || '?';
  const bar = (frac, cls) => h('div', { class: `hud-bar ${cls}` }, h('div', { style: { width: `${clamp(frac, 0, 1) * 100}%` } }));
  const parts = [];
  if (c.kind === 'bomb') {
    parts.push(h('div', { class: `hud-bomb ${c.time < 10 ? 'late' : ''}` },
      h('span', { class: 'hud-c4' }, 'C4'), h('span', { class: 'hud-time' }, fmtClock(c.time, true)),
      bar(c.time / (bs.c4 / tr), 'red')));
    if (bs.defusing) {
      const inTime = deadline <= bs.explodeAt;
      parts.push(h('div', { class: 'hud-sub' },
        h('span', {}, h('b', { class: 'side-CT' }, name(bs.defusing.player)), ` defusing${bs.defusing.kit ? ' with a kit' : ', no kit'} · ${Math.max(0, (deadline - t) / tr).toFixed(1)} s`),
        h('span', { class: inTime ? 'good' : 'bad' }, inTime ? 'in time' : 'too late'),
        bar(bs.defusing.frac, 'blue')));
    }
  } else {
    const label = c.kind === 'freeze' ? 'Freeze time' : c.kind === 'end' ? `${rd.winner} win · ${(rd.reason || '').replace(/_/g, ' ')}` : null;
    parts.push(h('div', { class: `hud-clock ${c.kind}` }, label ? h('span', { class: 'hud-label' }, label) : null, c.time == null ? null : h('span', { class: 'hud-time' }, fmtClock(c.time))));
    if (bs.ended) parts.push(h('div', { class: 'hud-sub' }, bs.ended.type === 'defused' ? h('span', { class: 'side-CT' }, `Bomb defused by ${name(bs.ended.player)}`) : h('span', { class: 'bad' }, 'Bomb exploded')));
    if (bs.planting) parts.push(h('div', { class: 'hud-sub' }, h('span', {}, h('b', { class: 'side-T' }, name(bs.planting.player)), ' planting the bomb'), bar(bs.planting.frac, 'red')));
  }
  els.hud.replaceChildren(...parts);
}

// ---------- Overview (dashboard) ----------
// Everything is added up here from the per-match summaries (api.profile), so filters are instant.
state.ov = { mode: 'all', map: 'all', period: 'all' };
const PERIODS = [['all', 'All time'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['20', 'Last 20 matches'], ['10', 'Last 10 matches']];

function filteredMatches(f = state.ov) {
  let list = (shownProfile()?.matches || []).filter(m => (f.mode === 'all' || m.mode === f.mode) && (f.map === 'all' || m.map === f.map));
  list.sort((a, b) => b.date - a.date);
  if (/d$/.test(f.period)) { const since = Date.now() - parseInt(f.period, 10) * 86400000; list = list.filter(m => m.date >= since); }
  else if (f.period !== 'all') list = list.slice(0, +f.period);
  return list;
}

function aggregate(list) {
  const side = () => ({ rounds: 0, won: 0, fk: 0, fd: 0 });
  const t = {
    played: list.length, won: 0, lost: 0, tied: 0, rounds: 0, kills: 0, deaths: 0, assists: 0, hs: 0, damage: 0, kastRounds: 0,
    ratingSum: 0, ratingRounds: 0, fk: 0, fd: 0, side: { T: side(), CT: side() },
    clutch: { 1: [0, 0], 2: [0, 0], 3: [0, 0], 4: [0, 0], 5: [0, 0] }, multi: { 2: 0, 3: 0, 4: 0, 5: 0 },
    trades: 0, utility: 0, flashed: 0, flashAssists: 0, weapons: {}, maps: {}, mates: {}, aim: { reaction: [], ttd: [] },
    util: null, utilRounds: 0, // grenade totals (UTIL_FIELDS of lib/utilityStats.js) over the matches that have them
  };
  for (const m of list) {
    t[m.result === 'W' ? 'won' : m.result === 'L' ? 'lost' : 'tied']++;
    t.rounds += m.rounds; t.kills += m.kills; t.deaths += m.deaths; t.assists += m.assists; t.hs += m.hsKills;
    t.damage += m.damage; t.kastRounds += m.kastRounds; t.fk += m.firstKills; t.fd += m.firstDeaths;
    t.trades += m.tradeKills; t.utility += m.utilityDamage; t.flashed += m.enemiesFlashed; t.flashAssists += m.flashAssists;
    t.aim.reaction.push(...(m.aim?.reaction || [])); t.aim.ttd.push(...(m.aim?.ttd || []));
    if (m.util) { t.util ||= m.util.map(() => 0); m.util.forEach((v, i) => { t.util[i] += v; }); t.utilRounds += m.rounds; }
    if (m.rating != null) { t.ratingSum += m.rating * m.rounds; t.ratingRounds += m.rounds; }
    for (const s of ['T', 'CT']) for (const k of ['rounds', 'won', 'fk', 'fd']) t.side[s][k] += m.side?.[s]?.[k] || 0;
    for (const n of [1, 2, 3, 4, 5]) { t.clutch[n][0] += m.clutches.vs?.[n]?.[0] || 0; t.clutch[n][1] += m.clutches.vs?.[n]?.[1] || 0; }
    for (const n of [2, 3, 4, 5]) t.multi[n] += m.multi[n] || 0;
    for (const [w, [k, hs]] of Object.entries(m.weapons)) { const r = t.weapons[w] ||= [0, 0]; r[0] += k; r[1] += hs; }
    const mp = t.maps[m.map] ||= { map: m.map, played: 0, won: 0, lost: 0, rounds: 0, kills: 0, deaths: 0, damage: 0, ratingSum: 0, ratingRounds: 0, side: { T: side(), CT: side() } };
    mp.played++; if (m.result === 'W') mp.won++; if (m.result === 'L') mp.lost++;
    mp.rounds += m.rounds; mp.kills += m.kills; mp.deaths += m.deaths; mp.damage += m.damage;
    if (m.rating != null) { mp.ratingSum += m.rating * m.rounds; mp.ratingRounds += m.rounds; }
    for (const s of ['T', 'CT']) for (const k of ['rounds', 'won']) mp.side[s][k] += m.side?.[s]?.[k] || 0;
    for (const [id, name] of m.mates || []) {
      const x = t.mates[id] ||= { id, name, played: 0, won: 0, lost: 0 };
      x.name = name; x.played++; if (m.result === 'W') x.won++; if (m.result === 'L') x.lost++;
    }
  }
  t.kd = t.deaths ? t.kills / t.deaths : t.kills;
  t.adr = t.rounds ? t.damage / t.rounds : 0;
  t.rating = t.ratingRounds ? t.ratingSum / t.ratingRounds : null;
  t.clutchWon = Object.values(t.clutch).reduce((s, c) => s + c[0], 0);
  t.clutchPlayed = Object.values(t.clutch).reduce((s, c) => s + c[1], 0);
  return t;
}

// Small building blocks
function card(title, body, { span = 1, extra = null, cls = '' } = {}) {
  return h('section', { class: `dcard span-${span} ${cls}` },
    title ? h('div', { class: 'dcard-head' }, h('h4', {}, title), h('span', { class: 'spacer' }), extra) : null,
    ...[body].flat());
}
const qualityClass = (v, good, bad) => (v >= good ? 'good' : v < bad ? 'bad' : 'mid');
function kv(rows) {
  return h('div', { class: 'kv' }, ...rows.map(([k, v, cls]) => h('div', { class: 'kv-row' }, h('span', {}, k), h('b', { class: cls || '' }, v))));
}
function barList(rows, { empty = 'Nothing yet' } = {}) {
  if (!rows.length) return h('div', { class: 'muted-note' }, empty);
  return h('div', { class: 'bars' }, ...rows.map(r => h('div', { class: `bar-row ${r.onclick ? 'clickable' : ''}`, onclick: r.onclick, title: r.title },
    h('div', { class: 'bar-top' }, r.lead || null, h('span', { class: 'bar-label' }, r.label), h('span', { class: 'spacer' }), r.note ? h('span', { class: 'bar-note' }, r.note) : null, h('b', { class: r.cls || '' }, r.value)),
    h('div', { class: 'bar-track' }, h('div', { class: `bar-fill ${r.fillCls || ''}`, style: { width: `${clamp(r.frac, 0, 1) * 100}%` } })))));
}

// A player's Steam profile picture, showing Steam's default picture (the CSS background) until (or
// unless) theirs arrives. Pictures are fetched once by the main process and cached on disk; late arrivals
// are patched into every .avatar[data-sid] on screen, so nothing needs re-rendering.
const avatarFiles = new Map(); // steamid -> picture file
const avatarAsked = new Set();
let avatarBatch = null;
function avatar(name, steamid, cls = '') {
  const el = h('span', { class: `avatar ${cls}`, 'data-sid': steamid || null });
  if (!steamid) return el;
  if (avatarFiles.has(steamid)) setAvatarPic(el, avatarFiles.get(steamid));
  else if (!avatarAsked.has(steamid)) {
    avatarAsked.add(steamid);
    if (!avatarBatch) {
      avatarBatch = [];
      setTimeout(() => { const ids = avatarBatch; avatarBatch = null; api.avatars(ids).then(gotAvatars, () => {}); });
    }
    avatarBatch.push(steamid);
  }
  return el;
}
// An avatar that opens the player's Steam profile in the browser (matches and the overview).
function steamAvatar(name, steamid, cls = '') {
  const el = avatar(name, steamid, cls);
  if (!/^7656\d{13}$/.test(steamid || '')) return el; // bots have no profile
  el.classList.add('steam-link');
  el.title = `Open ${name}’s Steam profile`;
  el.onclick = e => { e.stopPropagation(); api.openSteamProfile(steamid); };
  return el;
}
function setAvatarPic(el, file) {
  if (el.dataset.file === file) return;
  el.dataset.file = file;
  el.classList.add('pic');
  el.replaceChildren(h('img', { src: api.fileUrl(file), alt: '', draggable: 'false', onerror: () => { el.classList.remove('pic'); el.replaceChildren(); } }));
}
function gotAvatars(files) {
  for (const [id, file] of Object.entries(files || {})) {
    avatarFiles.set(id, file);
    for (const el of document.querySelectorAll(`.avatar[data-sid="${id}"]`)) setAvatarPic(el, file);
  }
}
api.onAvatars(gotAvatars);
const big = (value, unit, note) => h('div', { class: 'big-line' }, h('span', { class: 'big' }, value, unit ? h('small', {}, unit) : null), note ? h('span', { class: 'big-note' }, note) : null);

// The stat tiles: one value per match (null when it doesn't apply, e.g. no opening duel) for the
// histogram, and the value of the whole selection (weighted by rounds, or pooled aim samples).
const per = (a, b) => (b ? a / b : null);
const overviewMedian = values => {
  if (!values?.length) return null;
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const TILES = [
  { id: 'kd', k: 'K/D ratio', d: 2, m: m => (m.deaths ? m.kills / m.deaths : m.kills), t: t => t.kd },
  { id: 'adr', k: 'ADR', d: 1, m: m => per(m.damage, m.rounds), t: t => t.adr },
  { id: 'kills', k: 'Kills / round', d: 2, m: m => per(m.kills, m.rounds), t: t => per(t.kills, t.rounds) },
  { id: 'deaths', k: 'Deaths / round', d: 2, low: true, m: m => per(m.deaths, m.rounds), t: t => per(t.deaths, t.rounds) },
  { id: 'kast', k: 'KAST', u: '%', d: 1, m: m => per(100 * m.kastRounds, m.rounds), t: t => per(100 * t.kastRounds, t.rounds) },
  { id: 'opening', k: 'Opening duels won', u: '%', d: 0, m: m => per(100 * m.firstKills, m.firstKills + m.firstDeaths), t: t => per(100 * t.fk, t.fk + t.fd) },
  { id: 'multi', k: 'Multi-kill rounds', u: '%', d: 1, m: m => per(100 * Object.values(m.multi).reduce((a, b) => a + b, 0), m.rounds), t: t => per(100 * Object.values(t.multi).reduce((a, b) => a + b, 0), t.rounds) },
  { id: 'headshot', k: 'Headshot %', u: '%', d: 1, m: m => per(100 * m.hsKills, m.kills), t: t => per(100 * t.hs, t.kills) },
  { id: 'reaction', k: 'Reaction time', u: ' ms', d: 0, low: true, tip: 'Estimated time from an enemy coming into view to your first fresh shot aimed at a visible enemy (within 1.5 s).', m: m => overviewMedian(m.aim?.reaction), t: t => overviewMedian(t.aim.reaction) },
  { id: 'damageTime', k: 'Time to Damage', u: ' ms', d: 0, low: true, tip: 'Median time from an enemy coming into view to your first damage, when you hit first (within 1.5 s).', m: m => overviewMedian(m.aim?.ttd), t: t => overviewMedian(t.aim.ttd) },
  { id: 'utility', k: 'Utility damage / round', d: 1, m: m => per(m.utilityDamage, m.rounds), t: t => per(t.utility, t.rounds) },
  { id: 'flashed', k: 'Enemies flashed / round', d: 2, m: m => per(m.enemiesFlashed, m.rounds), t: t => per(t.flashed, t.rounds) },
];

// Distribution of a stat over the selected matches ({ v, m } items), with the selection's average and the
// last 10 matches as lines. Hovering a bar lists its matches (histPop), each one opens on click.
function histogram(items, avg, recent, fmt) {
  const W = 120, H = 38, n = 16;
  const s = items.map(it => it.v).sort((a, b) => a - b);
  const q = f => s[Math.min(s.length - 1, Math.floor(f * s.length))];
  let lo = q(0.03), hi = q(0.97);
  if (hi - lo < 1e-9) { lo -= 0.5; hi += 0.5; }
  const bins = Array.from({ length: n }, () => []);
  for (const it of items) bins[clamp(Math.floor((it.v - lo) / (hi - lo) * n), 0, n - 1)].push(it);
  const max = Math.max(1, ...bins.map(b => b.length));
  const x = v => (clamp((v - lo) / (hi - lo), 0, 1) * W).toFixed(1);
  const bw = W / n, avgBin = clamp(Math.floor((avg - lo) / (hi - lo) * n), 0, n - 1);
  const bars = bins.map((b, i) => b.length ? `<rect data-bar="${i}" x="${(i * bw + 0.8).toFixed(1)}" width="${(bw - 1.6).toFixed(1)}" y="${(H - 2 - (H - 6) * b.length / max).toFixed(1)}" height="${((H - 6) * b.length / max).toFixed(1)}" class="${i === avgBin ? 'on' : ''}"/>` : '').join('');
  // Full-height invisible targets, so short bars are easy to hover.
  const hits = bins.map((b, i) => b.length ? `<rect class="hit" data-b="${i}" x="${(i * bw).toFixed(1)}" width="${bw.toFixed(1)}" y="0" height="${H}"/>` : '').join('');
  const mark = (v, cls) => (v == null ? '' : `<line x1="${x(v)}" x2="${x(v)}" y1="0" y2="${H}" class="${cls}"/>`);
  const el = h('div', { class: 'tile-chart', html: `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="histo">${bars}<line x1="0" x2="${W}" y1="${H - 1}" y2="${H - 1}" class="base"/>${mark(avg, 'avg')}${mark(recent, 'rec')}${hits}</svg>` });
  // The scale: where the bars start and end (the 3rd and 97th percentile), so the shape has numbers.
  el.append(h('div', { class: 'histo-range', 'aria-hidden': 'true' }, h('span', {}, fmt(lo)), h('span', {}, fmt(hi))));
  el.addEventListener('mouseover', e => { const b = e.target.dataset?.b; if (b !== undefined) showHistPop(el, +b, n, bins[+b], fmt); });
  el.addEventListener('mouseleave', hideHistPopSoon);
  return el;
}

// The matches behind one histogram bar, in a popup above (or below) the bar. One shared element on
// <body> so tiles don't clip it; it stays open while the mouse moves from the bar into it.
const histPop = h('div', { class: 'hist-pop hidden', onmouseenter: () => clearTimeout(histPop.timer), onmouseleave: () => hideHistPopSoon() });
document.body.append(histPop);
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
function ago(ms) {
  const s = (ms - Date.now()) / 1000;
  for (const [u, n] of [['year', 31536e3], ['month', 2592e3], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u);
  return 'just now';
}
function showHistPop(chart, b, n, items, fmt) {
  clearTimeout(histPop.timer);
  if (histPop.chart === chart && histPop.bin === b && !histPop.classList.contains('hidden')) return;
  histPop.chart?.querySelector('rect.hl')?.classList.remove('hl');
  chart.querySelector(`rect[data-bar="${b}"]`)?.classList.add('hl');
  Object.assign(histPop, { chart, bin: b });
  const vs = items.map(it => it.v);
  const lo = fmt(Math.min(...vs)), hi = fmt(Math.max(...vs));
  const list = [...items].sort((x, y) => y.m.date - x.m.date);
  histPop.replaceChildren(
    h('div', { class: 'hp-head' }, h('span', {}, `${list.length} match${list.length === 1 ? '' : 'es'}`), h('span', {}, lo === hi ? lo : `${lo} – ${hi}`)),
    h('div', { class: 'hp-list' }, ...list.map(({ v, m }) => h('button', { class: 'hp-row', title: `${fmtDate(m.date)} · open the scoreboard`, onclick: () => { hideHistPop(); openMatch(m); } },
      mapThumb(m.map),
      h('span', { class: 'hp-t' }, h('b', {}, mapName(m.map)), h('small', {}, ago(m.date))),
      h('span', { class: 'hp-r' }, h('b', {}, fmt(v)),
        h('span', { class: `hp-res r-${m.result}` }, h('i', {}, m.result), `${m.score[0]}:${m.score[1]}`))))));
  histPop.classList.remove('hidden');
  // Centered on the bar, above the chart (below it when there's no room), kept inside the window.
  const r = chart.getBoundingClientRect(), p = histPop.getBoundingClientRect();
  const cx = r.left + (b + 0.5) / n * r.width;
  const top = r.top - p.height - 8 >= 8 ? r.top - p.height - 8 : r.bottom + 8;
  histPop.style.left = `${clamp(cx - p.width / 2, 8, window.innerWidth - p.width - 8)}px`;
  histPop.style.top = `${clamp(top, 8, window.innerHeight - p.height - 8)}px`;
}
function hideHistPop() {
  clearTimeout(histPop.timer);
  histPop.classList.add('hidden');
  histPop.chart?.querySelector('rect.hl')?.classList.remove('hl');
  histPop.chart = null;
}
function hideHistPopSoon() { clearTimeout(histPop.timer); histPop.timer = setTimeout(hideHistPop, 180); }
document.addEventListener('scroll', e => { if (!histPop.contains(e.target)) hideHistPop(); }, true);

// Fixed typical-player references, not live global averages or rank-specific percentiles.
// K/D, ADR and HS use CStrike's FACEIT player medians (Nov 2026):
// https://cstrike.gg/cs2-good-kd-ratio, /cs2-good-adr, /cs2-headshot-percentage.
// Other centers are approximate app reference values. Bands are UI tolerances, not measured percentiles.
const STAT_BENCHMARKS = {
  kd: { average: 1.04, band: 0.10 },
  adr: { average: 77.3, band: 5 },
  kills: { average: 0.70, band: 0.05, estimated: true },
  deaths: { average: 0.70, band: 0.05, estimated: true },
  kast: { average: 70, band: 3, estimated: true },
  opening: { average: 50, band: 5, estimated: true },
  multi: { average: 15, band: 3, estimated: true },
  headshot: { average: 46.5, band: 5 },
  reaction: { average: 300, band: 30, estimated: true },
  damageTime: { average: 500, band: 50, estimated: true },
  utility: { average: 5, band: 1, estimated: true },
  flashed: { average: 0.50, band: 0.10, estimated: true },
};
function statBenchmarkColor(def, value) {
  const benchmark = STAT_BENCHMARKS[def.id];
  if (!benchmark || value == null || !Number.isFinite(value)) return 'neutral';
  // Inclusive neutral band; epsilon keeps decimal endpoints neutral despite binary rounding.
  const difference = (value - benchmark.average) * (def.low ? -1 : 1);
  return Math.abs(difference) <= benchmark.band + 1e-9 ? 'neutral' : difference > 0 ? 'up' : 'down';
}

function statTile(def, list, t, last10, showHistogram = true) {
  const items = list.map(m => ({ v: def.m(m), m })).filter(it => it.v != null && Number.isFinite(it.v));
  const vals = items.map(it => it.v);
  const avg = def.t(t), rec = list.length > 10 ? def.t(last10) : null;
  const fmt = v => (v == null ? '—' : v.toFixed(def.d));
  const better = rec == null || avg == null || Math.abs(rec - avg) < 10 ** -def.d ? null : (rec > avg) !== !!def.low;
  const benchmark = STAT_BENCHMARKS[def.id];
  const benchmarkTip = benchmark
    ? `${benchmark.estimated ? 'Estimated average-player reference' : 'Typical FACEIT player (median)'}: ${fmt(benchmark.average)}${def.u || ''}. White within ±${fmt(benchmark.band)}${def.u || ''}; green is better, red is worse.${def.low ? ' Lower is better.' : ''}`
    : 'No average-player reference available.';
  return h('div', { class: 'tile' }, h('div', { class: 'tile-head', title: `${def.tip ? def.tip + '\n' : ''}${def.k}: distribution over ${vals.length} match${vals.length === 1 ? '' : 'es'}\nWhite line: the whole selection (${fmt(avg)}${def.u || ''})${rec != null ? `\nSolid line: your last 10 matches (${fmt(rec)}${def.u || ''})` : ''}\nHover a bar to see its matches.` },
      h('div', { class: 'tile-k' }, def.k),
      h('div', { class: 'tile-row' },
        h('div', { class: `tile-v ${statBenchmarkColor(def, avg)}`, title: benchmarkTip }, fmt(avg), def.u && avg != null ? h('small', {}, def.u) : null),
        h('div', { class: `tile-sub ${better == null ? '' : better ? 'up' : 'down'}` }, rec == null ? '' : [better == null ? null : h('b', {}, rec > avg ? '▲ ' : '▼ '), `last 10: ${fmt(rec)}${def.u || ''}`]))),
    showHistogram && vals.length >= 3 ? histogram(items, avg ?? 0, rec, v => `${fmt(v)}${def.u || ''}`) : null);
}

const RATING_LEVELS = [[1.2, 'Excellent'], [1.08, 'Good'], [0.95, 'Average'], [0.85, 'Below average'], [-Infinity, 'Poor']];
// Left panel: the rating as the headline number, with what it is made of.
function scorePanel(t, last10, list, layout = OverviewLayout.normalize(state.settings?.overviewLayout)) {
  const r = t.rating;
  const editing = !!state.ovEdit;
  const level = r == null ? null : RATING_LEVELS.find(([min]) => r >= min)[1];
  const kast = per(100 * t.kastRounds, t.rounds) || 0, hs = per(100 * t.hs, t.kills) || 0, wr = pct(t.won, t.played);
  const row = (entry, label, value, frac, title) => h('div', { class: 'sp-row', title, 'data-rating-stat': entry.id,
    style: { '--mspan': entry.span || 6, '--rh': entry.height ? `${entry.height}px` : null } },
    h('div', { class: 'sp-row-top' }, h('span', { class: 'sp-dot' }), label, h('span', { class: 'spacer' }), h('b', {}, value),
      editing ? OverviewEditor.hideRatingStat(entry) : null),
    frac == null ? null : h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: { width: `${clamp(frac, 0, 1) * 100}%` } })));
  const defaults = {
    winRate: ['Win rate', `${wr}%`, wr / 100, `${t.won} won · ${t.lost} lost${t.tied ? ` · ${t.tied} tied` : ''}`],
    kd: ['K/D', t.kd.toFixed(2), t.kd / 2, `${fmtNum(t.kills)} kills · ${fmtNum(t.deaths)} deaths`],
    adr: ['ADR', t.adr.toFixed(0), t.adr / 120, `${fmtNum(t.damage)} damage in ${fmtNum(t.rounds)} rounds`],
    kast: ['KAST', `${kast.toFixed(0)}%`, kast / 100, 'Rounds with a kill, assist, survival or trade'],
    headshot: ['Headshot %', `${hs.toFixed(0)}%`, hs / 100, `${fmtNum(t.hs)} headshot kills`],
  };
  const scales = { kills: 1.2, deaths: 1.2, opening: 100, multi: 100, reaction: 1000, damageTime: 1000, utility: 30, flashed: 1 };
  const rows = layout.ratingStats.filter(entry => !entry.hidden).map(entry => {
    let node;
    if (defaults[entry.id]) node = row(entry, ...defaults[entry.id]);
    else {
      const def = TILES.find(tile => tile.id === entry.id), value = def.t(t);
      const available = value != null && Number.isFinite(value);
      node = row(entry, def.k, available ? `${value.toFixed(def.d)}${def.u || ''}` : '—',
        available ? value / scales[entry.id] : null, def.tip);
    }
    return editing ? OverviewEditor.editable(node, 'ratingStat', entry, layout.ratingStats) : node;
  });
  const breakdown = h('div', { class: 'sp-breakdown' }, ...rows);
  if (editing) OverviewEditor.sortable(breakdown, layout.ratingStats);
  const last = list.slice(0, 10);
  return h('aside', { class: 'score-panel' },
    h('div', { class: 'ov-score-head' },
      h('div', { class: 'sp-k', title: 'Approximation of HLTV Rating 2.0 (HLTV does not publish its formula; usually within ±0.02)' }, 'Rating ≈ HLTV 2.0'),
      h('div', { class: 'sp-v' }, r == null ? '—' : r.toFixed(2)),
      level ? h('div', { class: 'sp-level' }, level) : null,
      h('div', { class: 'bar-track sp-bar' }, h('div', { class: 'bar-fill', style: { width: `${clamp((r ?? 0) / 2, 0, 1) * 100}%` } })),
      list.length > 10 && last10.rating != null && r != null ? h('div', { class: `sp-trend ${last10.rating > r + 0.005 ? 'up' : last10.rating < r - 0.005 ? 'down' : ''}` },
        `${last10.rating > r + 0.005 ? '▲' : last10.rating < r - 0.005 ? '▼' : '='} last 10: ${last10.rating.toFixed(2)}`) : null,
    ),
    rows.length || editing ? h('div', { class: 'sp-label' }, 'Breakdown') : null,
    editing ? OverviewEditor.chips('ratingStat', layout.ratingStats) : null,
    rows.length ? breakdown : null,
    editing && !rows.length ? h('div', { class: 'sp-breakdown-empty muted-note' }, 'No breakdown stats. Add them with the + buttons above.') : null,
    h('div', { class: 'sp-label' }, 'Form'),
    h('div', { class: 'form' }, ...last.map(m => h('button', { class: `form-m r-${m.result}`, onclick: () => openMatch(m),
      title: `${mapName(m.map)} · ${m.score[0]}:${m.score[1]} · ${fmtDate(m.date)}${m.rating != null ? `\nRating ${m.rating.toFixed(2)}` : ''}` }, m.result === 'T' ? 'D' : m.result))), // a draw is D, as on Maps (T reads as the T side)
  );
}

function renderOverview() {
  const view = $('#view-overview');
  const p = shownProfile();
  const other = !!state.who;
  const editing = state.ovEdit;
  if (editing && OverviewEditor.paused()) return; // the drop re-renders
  const layout = editing ? editing.draft : OverviewLayout.normalize(state.settings?.overviewLayout);
  const page = (...body) => {
    const node = h('div', { class: `page dash-page ov-page ov-density-${layout.density}${editing ? ' ov-editing' : ''}` }, ...body);
    view.replaceChildren(node);
    return node;
  };
  const back = playerMenu();
  if (!p) return page(back, h('div', { class: 'empty' }, spinner(28), h('h2', {}, other ? 'Loading this player’s stats…' : 'Loading your stats…')));
  if (other && !p.matches.length) {
    return page(h('div', { class: 'empty' }, icon(ICONS.demo, 'class="big"'),
      h('h2', {}, p.error ? 'Could not read this player’s stats' : 'No matches with this player'),
      h('div', {}, p.error || 'Stats come from your own demos only: this player is in none of the demos read so far.'),
      h('div', { style: { marginTop: '14px' } }, back)));
  }
  if (!p.steamid) return page(h('div', { class: 'empty' }, h('h2', {}, 'Which player are you?'), h('div', {}, 'No Steam account was found on this PC. Enter your SteamID64 in Settings → Counter-Strike 2.'),
    h('button', { class: 'btn primary', style: { marginTop: '14px' }, onclick: () => showView('settings') }, 'Open Settings')));
  const pending = state.demos.filter(d => !d.summary && !d.failed).length;
  if (!p.matches.length) {
    return page(h('div', { class: 'empty' }, pending ? spinner(28) : icon(ICONS.demo, 'class="big"'),
      h('h2', {}, pending ? `Reading your demos… ${pending} left` : 'No matches with you yet'),
      h('div', {}, pending ? 'Your stats appear here as soon as the first demos are read. Each demo is only read once.' : 'Download your matches in CS2 (Watch → Your Matches) or in the Downloads tab, and they show up here.')));
  }

  const f = state.ov;
  const all = p.matches;
  const modes = [...new Set(all.map(m => m.mode))];
  const maps = [...new Set(all.map(m => m.map))].sort((a, b) => mapName(a).localeCompare(mapName(b)));
  if (f.map !== 'all' && !maps.includes(f.map)) f.map = 'all';
  const list = filteredMatches();
  const t = aggregate(list);
  const last10 = aggregate(list.slice(0, 10));
  const rerender = () => renderOverview();

  // Another player: how often they were on my team or against me (from my own summaries of the same demos).
  let together = null;
  if (other) {
    const mine = new Map((state.profile?.matches || []).map(m => [m.id, m]));
    const both = list.filter(m => mine.has(m.id));
    const withMe = both.filter(m => mine.get(m.id).mates?.some(([id]) => id === p.steamid));
    const wonWith = withMe.filter(m => m.result === 'W').length;
    together = [
      withMe.length ? `${withMe.length} with you (${pct(wonWith, withMe.length)}% won)` : null,
      both.length - withMe.length ? `${both.length - withMe.length} against you` : null,
    ].filter(Boolean).join(' · ');
  }
  const filterMenu = (key, options) => cmpMenu({ value: f[key], search: key === 'map' && options.length > 10, noun: key === 'map' ? 'maps' : 'options', items: options.map(([value, label]) => ({ value, label, icon: () => cmpFilterIcon(key, value) })), onpick: v => { f[key] = v; rerender(); } });
  const head = h('div', { class: 'dash-head' },
    steamAvatar(p.name, p.steamid, 'large'),
    h('div', { class: 'dash-title' },
      h('h2', {}, playerMenu({ trigger: p.name || 'Your stats' }), other ? h('span', { class: 'dash-tag', title: `SteamID ${p.steamid}` }, 'Player') : null),
      h('div', { class: 'sub' }, `${t.played} match${t.played === 1 ? '' : 'es'} · ${fmtNum(t.rounds)} rounds`,
        together ? ` · ${together}` : null,
        pending ? h('span', {}, ' · ', spinner(11), ` reading ${pending} more`) : null)),
    h('span', { class: 'spacer' }),
    h('div', { class: 'cmp-filters' },
      modes.length > 1 ? filterMenu('mode', [['all', 'All modes'], ...modes.map(m => [m, m])]) : null,
      maps.length > 1 ? filterMenu('map', [['all', 'All maps'], ...maps.map(m => [m, mapName(m)])]) : null,
      filterMenu('period', PERIODS)),
  );
  const editBar = editing ? OverviewEditor.bar() : null;
  if (!list.length) return page(head, editBar, h('div', { class: 'empty' }, h('h2', {}, 'No matches for these filters'), h('div', {}, 'Pick another period, map or mode.')));

  const statTiles = layout.stats.filter(entry => !entry.hidden).map(entry => [entry, TILES.find(tile => tile.id === entry.id)]).filter(([, tile]) => tile);
  const tilesGrid = () => {
    const grid = h('div', { class: 'tiles' }, ...statTiles.map(([entry, d]) => {
      const tile = statTile(d, list, t, last10, layout.histograms);
      return editing ? OverviewEditor.editable(tile, 'stat', entry, layout.stats) : tile;
    }));
    return editing ? OverviewEditor.sortable(grid, layout.stats) : grid;
  };
  const modules = {
    rating: () => scorePanel(t, last10, list, layout),
    stats: () => h('div', { class: 'ov-stats' },
      h('div', { class: 'sec' }, h('h3', {}, 'Stats overview'),
        h('span', { class: 'hint legend-inline' }, h('i', { class: 'lg-avg' }), 'selection', list.length > 10 ? [h('i', { class: 'lg-rec' }), 'last 10'] : null,
          h('b', { class: 'lg-dot good' }), 'better than a typical player', h('b', { class: 'lg-dot mid' }), 'typical', h('b', { class: 'lg-dot bad' }), 'worse'),
        editing ? OverviewEditor.chips('stat', layout.stats) : null),
      statTiles.length ? tilesGrid()
        : h('div', { class: 'muted-note' }, editing ? 'Every stat is hidden. Add tiles back with the + buttons above.' : 'No stats selected. Choose your tiles in Customize overview.')),
    trend: () => trendCard(list), recent: () => recentCard(list),
    clutches: () => clutchCard(t), opening: () => entryCard(t), sides: () => sidesCard(t), multi: () => multiCard(t),
  };
  const sections = layout.sections.filter(entry => !entry.hidden).map(entry => {
    const own = layout.modules[entry.id];
    const visible = own.filter(module => !module.hidden);
    if (!visible.length) return editing ? OverviewEditor.section(entry, null) : null;
    const slot = node => h('div', { class: `ov-slot${entry.span === 12 ? ' ov-full' : ''}`,
      style: { '--span': entry.span, '--h': entry.height ? `${entry.height}px` : null } }, node);
    const custom = visible.some(module => module.span) ? ' ov-mgrid' : '';
    const cards = visible.map(module => {
      const node = (modules[module.id] || (() => OverviewModules[module.id]({ t, list, last10 })))();
      node.classList.add(`ov-module-${module.id}`);
      if (custom) node.style?.setProperty('--mspan', module.span || OverviewLayout.defaultModuleSpan(module.id));
      if (module.height) node.style?.setProperty('--mh', `${module.height}px`);
      return editing ? OverviewEditor.editable(node, 'module', module, own, entry.id) : node;
    });
    // While dragging, the two-column sections swap their column widths as soon as the cards swap.
    const firstClass = (grid, id, cls) => ids => grid.classList.toggle(cls, ids[0] === id);
    let node, grid;
    if (entry.id === 'performance') node = grid = h('section', {
      class: `ov-top ${visible.length === 1 ? 'ov-single' : ''} ${visible[0].id === 'stats' ? 'ov-stats-first' : ''}${custom}`,
    }, ...cards);
    else if (entry.id === 'history') node = grid = h('section', {
      class: `ov-history ${visible.length === 1 ? 'ov-single' : ''} ${visible[0].id === 'recent' ? 'ov-recent-first' : ''}${custom}`,
    }, ...cards);
    else node = h('section', { class: 'ov-sec' }, editing ? null : h('div', { class: 'sec' }, h('h3', {}, OverviewLayout.sections.find(s => s.id === entry.id).label)),
      grid = h('div', { class: `dash ov-modules ov-modules-${entry.id}${custom}` }, ...cards));
    if (!editing) return slot(node);
    OverviewEditor.sortable(grid, own, entry.id === 'performance' ? firstClass(grid, 'stats', 'ov-stats-first')
      : entry.id === 'history' ? firstClass(grid, 'recent', 'ov-recent-first') : null);
    return OverviewEditor.section(entry, node);
  }).filter(Boolean);
  const emptyNote = editing
    ? h('div', { class: 'empty' }, h('h2', {}, 'Everything is hidden'), h('div', {}, 'Add sections back from the Hidden tray above.'))
    : h('div', { class: 'empty' },
      h('h2', {}, 'Your Overview, your way'), h('div', {}, 'All modules are hidden. Customize overview brings them back.'),
      h('button', { class: 'btn primary', onclick: customizeOverview }, 'Choose modules'));
  // Sections sit on a 12-column grid by their saved width. When all are full width they stack in a column, so the
  // match history can still take the window's spare height.
  const stacked = !editing && layout.sections.every(entry => entry.hidden || entry.span === 12);
  const grid = sections.length ? h('div', { class: `ov-sections${stacked ? ' ov-stack' : ''}` }, ...sections) : emptyNote;
  page(head, editBar, grid);
  if (editing && sections.length) OverviewEditor.sortable(grid, layout.sections);

}

function clutchCard(t) {
  return card('Clutches', [
    big(`${pct(t.clutchWon, t.clutchPlayed)}`, '%', `${t.clutchWon} won of ${t.clutchPlayed}`),
    barList([1, 2, 3, 4, 5].map(n => {
      const [w, p] = t.clutch[n];
      return { label: `1v${n}`, note: `${w}/${p}`, value: p ? `${pct(w, p)}%` : '—', frac: p ? w / p : 0, title: `1v${n}: won ${w} of ${p}` };
    })),
  ]);
}

function entryCard(t) {
  const row = (label, s, cls) => ({ label, note: `${s.fk}–${s.fd}`, value: `${pct(s.fk, s.fk + s.fd)}%`, frac: (s.fk + s.fd) ? s.fk / (s.fk + s.fd) : 0, fillCls: cls,
    title: `${s.fk} opening kills, ${s.fd} opening deaths · in the opening duel in ${pct(s.fk + s.fd, s.rounds)}% of ${s.rounds} rounds` });
  return card('Opening duels', [
    big(`${pct(t.fk, t.fk + t.fd)}`, '%', `won · you took ${pct(t.fk + t.fd, t.rounds)}% of them`),
    barList([row('T side', t.side.T, 't'), row('CT side', t.side.CT, 'ct')]),
  ]);
}

// Rating per match, oldest to newest, with the 1.00 line and a 5-match average.
// Monotone cubic interpolation rounds the joins without inventing peaks between matches.
function smoothRatingPath(points) {
  if (!points.length) return '';
  const fmt = point => point.map(v => v.toFixed(2)).join(',');
  let path = `M${fmt(points[0])}`;
  if (points.length === 1) return path;
  const slopes = points.slice(1).map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]));
  const tangents = points.map((_, i) => {
    if (!i) return slopes[0];
    if (i === points.length - 1) return slopes[i - 1];
    const a = slopes[i - 1], b = slopes[i];
    return a * b <= 0 ? 0 : 2 * a * b / (a + b);
  });
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1], [x1, y1] = points[i], third = (x1 - x0) / 3;
    path += `C${fmt([x0 + third, y0 + tangents[i - 1] * third])} ${fmt([x1 - third, y1 - tangents[i] * third])} ${fmt(points[i])}`;
  }
  return path;
}

function trendCard(list) {
  const ms = list.filter(m => m.rating != null).slice(0, 40).reverse();
  if (ms.length < 2) return card('Rating per match', h('div', { class: 'muted-note' }, 'Needs at least two matches.'));
  const el = h('div', { class: 'trend-wrap' });
  const draw = () => {
    const W = Math.max(200, el.clientWidth), H = Math.max(70, el.clientHeight), padL = 34, padR = 12, padT = 12, padB = 22;
    const vals = ms.map(m => m.rating);
    const rawLo = Math.min(0.4, Math.min(...vals)), rawHi = Math.max(1.6, Math.max(...vals));
    const step = Math.max(.5, Math.ceil((rawHi - rawLo) / Math.max(1, (H - padT - padB) / 18) * 2) / 2);
    const lo = Math.floor(rawLo / step) * step, hi = Math.ceil(rawHi / step) * step; // grid snapped to the data so no point sits past the last line
    const x = i => padL + (W - padL - padR) * (ms.length === 1 ? 0.5 : i / (ms.length - 1));
    const y = v => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo));
    const avg = vals.map((_, i) => { const s = vals.slice(Math.max(0, i - 4), i + 1); return s.reduce((a, b) => a + b, 0) / s.length; });
    const grid = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) grid.push(`<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" class="${Math.abs(v - 1) < 1e-9 ? 'g-one' : 'g'}"/><text x="${padL - 6}" y="${y(v) + 4}" class="g-t">${v.toFixed(1)}</text>`);
    if (Math.abs(1 / step - Math.round(1 / step)) > 1e-9) grid.push(`<line x1="${padL}" x2="${W - padR}" y1="${y(1)}" y2="${y(1)}" class="g-one"/>`);
    const line = pts => smoothRatingPath(pts.map((v, i) => [x(i), y(v)]));
    const ratingPath = line(vals);
    const area = `${ratingPath}L${x(vals.length - 1)},${H - padB}L${x(0)},${H - padB}Z`;
    const svg = `<svg viewBox="0 0 ${W} ${H}" class="trend-svg"><defs><linearGradient id="tFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="t-stop-a"/><stop offset="1" class="t-stop-b"/></linearGradient></defs>${grid.join('')}
      <path d="${area}" class="t-area"/><path d="${ratingPath}" class="t-line"/><path d="${line(avg)}" class="t-avg"/>
      ${ms.map((m, i) => `<circle cx="${x(i)}" cy="${y(m.rating)}" r="4.5" class="t-pt r-${m.result}" data-i="${i}"><title>${mapName(m.map).replace(/[<&]/g, '')} ${m.score[0]}:${m.score[1]} · rating ${m.rating.toFixed(2)} · ${fmtShort(m.date)}</title></circle>`).join('')}</svg>`;
    el.innerHTML = svg;
  };
  const observer = new ResizeObserver(() => {
    if (!el.isConnected) return observer.disconnect();
    draw();
  });
  observer.observe(el);
  el.addEventListener('click', e => { const i = e.target.dataset?.i; if (i !== undefined) openMatch(ms[+i]); });
  return card('Rating per match', [el, h('div', { class: 'legend' }, h('span', { class: 'lg l-line' }, 'Rating'), h('span', { class: 'lg l-avg' }, '5-match average'), h('span', { class: 'lg l-w' }, 'Win'), h('span', { class: 'lg l-l' }, 'Loss'))],
    { extra: h('span', { class: 'hint' }, `last ${ms.length} matches · click a point to open it`) });
}

function multiCard(t) {
  const rounds = Object.values(t.multi).reduce((a, b) => a + b, 0);
  return card('Multi-kills', [
    big(fmtNum(rounds), null, `rounds with 2+ kills · ${pct(rounds, t.rounds)}%`),
    h('div', { class: 'multi' }, ...[[2, '2K'], [3, '3K'], [4, '4K'], [5, 'ACE']].map(([n, l]) => h('div', { class: `multi-c m${n}` }, h('div', { class: 'v' }, t.multi[n]), h('div', { class: 'k' }, l)))),
    kv([['Trade kills', fmtNum(t.trades)], ['Flash assists', fmtNum(t.flashAssists)]]),
  ]);
}

function sidesCard(t) {
  const row = (s, cls) => {
    const d = t.side[s];
    return { label: `${s} side`, note: `${fmtNum(d.won)}/${fmtNum(d.rounds)}`, value: `${pct(d.won, d.rounds)}%`, frac: d.rounds ? d.won / d.rounds : 0, fillCls: cls, title: `${d.won} of ${d.rounds} rounds won` };
  };
  return card('Rounds won', [
    big(`${pct(t.side.T.won + t.side.CT.won, t.side.T.rounds + t.side.CT.rounds)}`, '%', `of ${fmtNum(t.rounds)} rounds`),
    barList([row('T', 't'), row('CT', 'ct')]),
  ]);
}

function recentCard(list) {
  const last = list.slice(0, 8);
  return card('Last matches', h('div', { class: 'recent' }, ...last.map(m => h('button', { class: `recent-m r-${m.result}`, onclick: () => openMatch(m), title: `${fmtDate(m.date)} · open the scoreboard` },
    mapThumb(m.map),
    h('span', { class: 'recent-t' }, h('b', {}, mapName(m.map)), h('small', {}, new Date(m.date).toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short' }))),
    h('span', { class: `recent-sc score-${m.result === 'W' ? 'w' : m.result === 'L' ? 'l' : 'd'}` }, `${m.score[0]}:${m.score[1]}`),
    h('span', { class: 'recent-kd' }, `${m.kills}–${m.deaths}`),
    h('span', { class: `rtg ${ratingClass(m.rating)}` }, m.rating == null ? '—' : m.rating.toFixed(2))))),
  { extra: h('button', { class: 'link-btn', onclick: () => showView('matches') }, 'All matches →') });
}


// Opens a match from the dashboard or the Maps page (on its scoreboard).
function openMatch(m) {
  const d = state.demos.find(x => x.id === m.id) || state.demos.find(x => x.path === m.path);
  if (!d) return toast('This demo is no longer in your demo folders.', 'error');
  const player = state.who;
  showView('matches');
  openDemo(d, player || undefined, 'scoreboard');
}

// ---------- Player search (top bar) ----------
// Anyone from my parsed demos, by any name they used, SteamID64 or Steam profile link; opens their stats
// on the overview. An empty box lists the players I met most.
state.players = null; // { self, players } from api.players(); dropped whenever the profile reloads
const ps = { input: $('#playerSearchInput'), list: $('#playerSearchList'), sel: 0, rows: [], id: null, seq: 0 };

function searchPlayers(q, idx) {
  q = q.trim();
  const id = /^(?:.*\/profiles\/)?(7656\d{13})\/?$/.exec(q)?.[1] || null;
  const s = q.toLowerCase();
  let rows;
  if (!s) {
    const me = idx.players.find(p => p.steamid === idx.self);
    rows = [...(me ? [me] : []), ...idx.players.filter(p => p.steamid !== idx.self).sort((a, b) => b.matches - a.matches || b.last - a.last)];
  }
  else {
    rows = idx.players.map(p => {
      if (id) return [p.steamid === id ? 3 : 0, p];
      const names = (p.names.length ? p.names : [p.name || '']).map(n => n.toLowerCase());
      return [names[0].startsWith(s) ? 3 : names[0].includes(s) ? 2 : names.some(n => n.includes(s)) || p.steamid.startsWith(s) ? 1 : 0, p];
    }).filter(([score]) => score).sort((a, b) => b[0] - a[0] || b[1].matches - a[1].matches).map(([, p]) => p);
  }
  return { rows, id };
}

async function renderPlayerSearch() {
  const seq = ++ps.seq;
  if (!state.players) {
    ps.list.replaceChildren(h('div', { class: 'ps-note' }, spinner(11), ' Reading players…'));
    ps.list.classList.remove('hidden');
    state.players = await api.players().catch(() => null);
  }
  if (seq !== ps.seq || document.activeElement !== ps.input) return;
  const idx = state.players;
  if (!idx) return ps.list.replaceChildren(h('div', { class: 'ps-note' }, 'Could not read the players of your demos.'));
  const q = ps.input.value.trim();
  const { rows, id } = searchPlayers(q, idx);
  ps.rows = rows.slice(0, 8);
  ps.id = id;
  ps.sel = clamp(ps.sel, 0, Math.max(0, ps.rows.length - 1));
  const short = ms => new Date(ms).toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
  const body = ps.rows.map((p, i) => h('button', {
    class: `ps-row ${i === ps.sel ? 'on' : ''}`, title: `SteamID ${p.steamid}${p.names.length > 1 ? `\nAlso played as: ${p.names.slice(1).join(', ')}` : ''}`,
    onmousedown: e => { e.preventDefault(); choosePlayer(p.steamid); },
    onmousemove: () => { if (ps.sel !== i) { ps.sel = i; markPlayerRow(); } },
  },
  avatar(p.name, p.steamid, 'sm'),
  h('span', { class: 'ps-main' },
    h('span', { class: 'ps-name' }, h('b', {}, p.name || p.steamid), p.steamid === idx.self ? h('span', { class: 'ps-you' }, 'you') : null,
      p.names.length > 1 ? h('span', { class: 'ps-aka' }, `aka ${p.names.slice(1, 3).join(', ')}${p.names.length > 3 ? '…' : ''}`) : null),
    h('span', { class: 'ps-sub' }, p.steamid === idx.self ? `Your stats · ${p.matches} match${p.matches === 1 ? '' : 'es'}` : [p.with === p.matches ? `${p.matches} match${p.matches === 1 ? '' : 'es'} with you` : p.against === p.matches ? `${p.matches} match${p.matches === 1 ? '' : 'es'} against you` : `${p.matches} match${p.matches === 1 ? '' : 'es'}`, p.with && p.with !== p.matches ? `${p.with} with you` : null, p.against && p.against !== p.matches ? `${p.against} against you` : null,
      `last ${short(p.last)}`].filter(Boolean).join(' · ')))));
  const title = q ? `${rows.length} player${rows.length === 1 ? '' : 's'}${rows.length > ps.rows.length ? ` · showing ${ps.rows.length}, type more to narrow` : ''}` : 'You and the players you met most';
  ps.list.replaceChildren(
    h('div', { class: 'ps-head' }, title),
    ...(body.length ? body : [h('div', { class: 'ps-note' }, id
      ? 'This SteamID is in none of your demos. Stats come from your own demos only.'
      : idx.players.length ? 'No player with that name in your demos.' : 'No demos read yet.')]));
  ps.list.classList.remove('hidden');
}
const markPlayerRow = () => ps.list.querySelectorAll('.ps-row').forEach((r, i) => r.classList.toggle('on', i === ps.sel));

function choosePlayer(steamid) {
  ps.input.value = '';
  ps.input.blur();
  openPlayer(steamid);
}

ps.input.addEventListener('focus', () => { ps.sel = 0; renderPlayerSearch(); });
ps.input.addEventListener('input', () => { ps.sel = 0; renderPlayerSearch(); });
ps.input.addEventListener('blur', () => { ps.seq++; ps.list.classList.add('hidden'); });
ps.input.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (ps.rows.length) { ps.sel = (ps.sel + (e.key === 'ArrowDown' ? 1 : -1) + ps.rows.length) % ps.rows.length; markPlayerRow(); }
  } else if (e.key === 'Enter') {
    if (ps.rows[ps.sel]) choosePlayer(ps.rows[ps.sel].steamid);
  } else if (e.key === 'Escape') {
    ps.input.value = '';
    ps.input.blur();
  }
});
document.addEventListener('keydown', e => {
  if (e.target.closest('.cmp-menu')) return;
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); ps.input.focus(); ps.input.select(); }
});

// ---------- Maps ----------
// Every map with parsed demos; per map one big zoomable radar with kills, deaths, damage and grenades
// from all its matches, for you or for everyone.
state.mp = { map: null, who: 'me', side: 'both', layers: new Set(['kill', 'death']), display: 'heat', lines: true, weapon: new Set(), floor: 'upper', room: 'auto', data: null, loading: null, view: newView() };

function mapsIndex() {
  const by = new Map();
  const seen = new Set();
  for (const d of playerDemos()) {
    const m = d.summary?.map;
    if (!m || seen.has(d.id)) continue;
    seen.add(d.id);
    const e = by.get(m) || by.set(m, { map: m, demos: 0, last: 0 }).get(m);
    e.demos++;
    e.last = Math.max(e.last, d.date);
  }
  const mine = aggregate(shownProfile()?.matches || []).maps;
  return [...by.values()].map(e => ({ ...e, me: mine[e.map] })).sort((a, b) => b.demos - a.demos || b.last - a.last);
}

function renderMaps() {
  const view = $('#view-maps');
  pageBackdrop();
  if (state.mp.map) return view.replaceChildren(mapDetail());
  const maps = mapsIndex();
  const pending = state.demos.filter(d => !d.summary && !d.failed).length;
  view.replaceChildren(h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, 'Maps'), playerMenu(), h('span', { class: 'dl-head-info' }, 'Kills, deaths, damage and grenades of every match on a map, in one zoomable radar.'),
      h('span', { class: 'spacer' }), pending ? h('span', { class: 'hint' }, spinner(11), ` reading ${pending} demos…`) : null),
    maps.length ? h('div', { class: 'map-grid' }, ...maps.map(e => {
      const info = radarMaps ? radarInfo(e.map) : null;
      const me = e.me;
      const wr = me ? pct(me.won, me.played) : null;
      // Without CS2's screenshot, the radar stands in for it.
      const radar = img => { if (!info) return img.remove(); img.classList.add('radar'); img.src = `radar/${radarName(info, e.map)}.png`; };
      return h('button', { class: 'map-card', style: { '--c': mapColor(e.map) }, onclick: () => { state.mp.map = e.map; resetZoom(state.mp.view); renderMaps(); } },
        artImg('map-card-photo', mapShotUrl(e.map), radar),
        h('div', { class: 'map-card-body' },
          h('div', { class: 'map-card-title' },
            mapEmblem(e.map, 'map-card-icon'),
            h('div', { class: 'map-card-t' },
              h('div', { class: 'map-card-name' }, mapName(e.map)),
              h('div', { class: 'map-card-sub' }, `${e.demos} demo${e.demos === 1 ? '' : 's'}${me && me.played !== e.demos ? ` · ${me.played} played` : ''} · last ${new Date(e.last).toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short' })}`))),
          me ? h('div', { class: 'map-card-rec' },
            h('span', {}, `${me.won} W · ${me.lost} L${me.played > me.won + me.lost ? ` · ${me.played - me.won - me.lost} D` : ''}`), h('b', { class: wr >= 50 ? 'good' : 'bad' }, `${wr}%`),
            h('div', { class: 'bar-track' }, h('div', { class: `bar-fill ${wr >= 50 ? 'good' : 'bad'}`, style: { width: `${wr}%` } }))) : h('div', { class: 'map-card-rec muted' }, state.who ? 'This player is in none of these demos' : 'You are in none of these demos'),
          info ? null : h('div', { class: 'map-card-sub' }, 'No radar image for this map')));
    })) : h('div', { class: 'empty' }, pending ? spinner(28) : icon(ICONS.demo, 'class="big"'), h('h2', {}, pending ? 'Reading your demos…' : 'No maps yet'), h('div', {}, 'Maps appear once their demos have been read.')),
  ));
}

function mapHeatData() {
  const mp = state.mp;
  const n = state.demos.filter(d => d.summary?.map === mp.map).length;
  const key = `${mp.map}|${mp.who}|${state.who}|${n}`;
  if (mp.data?.key === key) return mp.data;
  if (mp.loading !== key) {
    mp.loading = key;
    api.mapHeat(mp.map, mp.who === 'all' ? 'all' : state.who)
      .then(v => { if (mp.loading === key) mp.data = { key, ...v }; })
      .catch(e => { if (mp.loading === key) mp.data = { key, error: e.message }; })
      .finally(() => { if (mp.loading === key) mp.loading = null; if (state.view === 'maps') renderMaps(); });
  }
  return null;
}

function mapDetail() {
  const mp = state.mp, map = mp.map;
  const info = radarInfo(map);
  const rerender = () => renderMaps();
  const maps = mapsIndex();
  const head = h('div', { class: 'page-head map-head' },
    h('button', { class: 'btn ghost', onclick: () => { mp.map = null; rerender(); } }, icon('<path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2"/>'), 'All maps'),
    h('h2', { class: 'map-title' }, mapEmblem(map, 'map-title-icon'), mapName(map)),
    maps.length > 1 ? select(map, maps.map(e => [e.map, `${mapName(e.map)} (${e.demos})`]), v => { mp.map = v; resetZoom(mp.view); rerender(); }, { seg: false, icon: pickMap, noun: 'maps' }) : null,
    h('span', { class: 'spacer' }), playerMenu(),
    h('div', { class: 'tabs' }, ...[['me', state.who ? 'Player' : 'Me'], ['all', 'Everyone']].map(([k, l]) =>
      h('button', { class: mp.who === k ? 'on' : '', onclick: () => { mp.who = k; if (k === 'all') mp.layers.delete('shot'); rerender(); } }, l))),
  );
  const wrap = (...body) => h('div', { class: 'page map-page' }, head, ...body);
  if (info === null) return wrap(h('div', { class: 'empty' }, h('h2', {}, 'No radar for this map'), h('div', {}, `There is no radar image for ${mapName(map)} yet. Run scripts/extract-radars.js after a CS2 update to add new maps.`)));
  const data = info && mapHeatData();
  if (!data) return wrap(h('div', { class: 'empty' }, spinner(28), h('h2', {}, 'Collecting every match on this map…')));
  if (data.error) return wrap(h('div', { class: 'err-box' }, data.error));

  const weaponCounts = heatWeaponCounts(data.points, mp);
  const floors = info.lowerBelow !== undefined;
  const pts = data.points.filter(p =>
    (mp.side === 'both' || p[1] === (mp.side === 'T' ? 0 : 1)) &&
    (!mp.weapon.size || !WEAPON_KINDS.has(p[0]) || heatWeaponCodes(p).some(code => mp.weapon.has(code))) &&
    (!floors || onLower(info, p[5]) === (mp.floor === 'lower')));
  let room = null, roomCounts = null;
  if (info.rooms) {
    roomCounts = {};
    for (const p of pts) if (mp.layers.has(HEAT_LAYERS[p[0]][0])) { const r = bestRoom(info, [[p[3], p[4]]]); if (r) roomCounts[r] = (roomCounts[r] || 0) + 1; }
    room = mp.room === 'auto' ? Object.entries(roomCounts).sort((x, y) => y[1] - x[1])[0]?.[0] || null : mp.room === 'overview' ? null : mp.room;
  }
  const frame = radarFrame(info, map, { room, lower: floors && mp.floor === 'lower' });
  if (mp.frameSrc !== frame.src) { mp.frameSrc = frame.src; resetZoom(mp.view); }

  const canvas = h('canvas', { width: 1800, height: 1800 });
  const prepared = prepareHeat(frame, pts, mp.layers);
  const opts = { dots: mp.display === 'dots', lines: mp.lines };
  let img = null;
  const redraw = () => drawHeat(canvas, img, mp.view, prepared, opts);
  radarImage(frame.src).then(i => { img = i; redraw(); });

  const controls = card('Show', [
    h('div', { class: 'ctl-row' }, h('label', {}, 'Side'), h('div', { class: 'tabs' }, ...[['both', 'Both'], ['T', 'T'], ['CT', 'CT']].map(([k, l]) =>
      h('button', { class: `${mp.side === k ? 'on' : ''} ${k !== 'both' ? 'side-' + k : ''}`, 'aria-pressed': String(mp.side === k), title: k === 'both' ? 'Both sides' : `${k} side`, 'aria-label': k === 'both' ? 'Both sides' : `${k} side`, onclick: () => { mp.side = k; rerender(); } }, sideIcon(k))))),
    h('div', { class: 'ctl-row' }, h('label', {}, 'Display'), ...heatDisplayControls(mp, rerender)),
    weaponCounts.size > 1 ? h('div', { class: 'ctl-row' }, h('label', {}, 'Weapon'), heatWeaponButton(mp, weaponCounts, rerender)) : null,
    floors ? h('div', { class: 'ctl-row' }, h('label', {}, 'Floor'), h('div', { class: 'tabs' }, ...[['upper', 'Upper'], ['lower', 'Lower']].map(([k, l]) =>
      h('button', { class: mp.floor === k ? 'on' : '', onclick: () => { mp.floor = k; rerender(); } }, l)))) : null,
    info.rooms ? h('div', { class: 'ctl-row' }, h('label', {}, 'Room'), roomSelect(info, mp.room, v => { mp.room = v; rerender(); }, roomCounts)) : null,
    h('div', { class: 'sub-head' }, 'Layers'),
    heatLayerChips(mp, pts, rerender, k => !(mp.who === 'all' && k === 'shot')),
    h('div', { class: 'hint' }, `${data.matches} match${data.matches === 1 ? '' : 'es'} · ${mp.who === 'all' ? 'all players' : state.who ? 'selected player' : 'only you'}${mp.display === 'dots' ? '' : ' · switch to Dots to see single positions'}`),
  ], { cls: 'map-controls' });

  const me = aggregate((shownProfile()?.matches || []).filter(m => m.map === map));
  const mine = (shownProfile()?.matches || []).filter(m => m.map === map).sort((a, b) => b.date - a.date);
  const stats = me.played ? card((state.who ? (state.other?.name || 'Player') : 'You') + ' on ' + mapName(map), [
    h('div', { class: 'mini-stats' },
      ...[['Win rate', `${pct(me.won, me.played)}%`, pct(me.won, me.played) >= 50 ? 'good' : 'bad'], ['Rating', me.rating == null ? '—' : me.rating.toFixed(2), me.rating == null ? '' : ratingClass(me.rating)],
        ['K/D', me.kd.toFixed(2), qualityClass(me.kd, 1.05, 0.95)], ['ADR', me.adr.toFixed(0)]].map(([k, v, cls]) => h('div', { class: 'mini-stat' }, h('div', { class: 'k' }, k), h('div', { class: `v ${cls || ''}` }, v)))),
    barList([
      { label: 'T rounds won', value: `${pct(me.side.T.won, me.side.T.rounds)}%`, frac: me.side.T.rounds ? me.side.T.won / me.side.T.rounds : 0, fillCls: 't' },
      { label: 'CT rounds won', value: `${pct(me.side.CT.won, me.side.CT.rounds)}%`, frac: me.side.CT.rounds ? me.side.CT.won / me.side.CT.rounds : 0, fillCls: 'ct' },
    ]),
    h('div', { class: 'sub-head' }, `Matches (${me.won}W – ${me.lost}L${me.tied ? ` – ${me.tied}T` : ''})`),
    h('div', { class: 'map-matches' }, ...mine.slice(0, 8).map(m => h('button', { class: `mm r-${m.result}`, onclick: () => openMatch(m) },
      h('span', { class: 'rdot' }), h('span', { class: 'mm-date' }, new Date(m.date).toLocaleDateString(UI_LOCALE, { day: '2-digit', month: 'short' })),
      h('b', {}, `${m.score[0]}:${m.score[1]}`), h('span', { class: 'mm-kd' }, `${m.kills}–${m.deaths}`),
      h('span', { class: `rtg ${m.rating == null ? '' : ratingClass(m.rating)}` }, m.rating == null ? '' : m.rating.toFixed(2))))),
  ], { cls: 'map-stats' }) : null;

  return wrap(h('div', { class: 'map-layout' },
    h('div', { class: 'map-stage' }, zoomable(canvas, mp.view, redraw), h('div', { class: 'stage-hint' }, 'Scroll to zoom · drag to move · double-click for the whole map')),
    h('div', { class: 'map-side' }, controls, stats, positionsCard(map))));
}

// ---------- Utility (lineups) ----------
// Grenade lineups to remember: where to stand, where to aim, how to throw, with screenshots. Made by hand
// (paste CS2's getpos, click the radar) or from a grenade in a match's 2D replay. Stored by main.js.
const UT_TYPES = [['smoke', 'Smoke'], ['flash', 'Flash'], ['molotov', 'Molotov'], ['he', 'HE']];
const UT_MOVES = [['stand', 'Standing still'], ['crouch', 'Crouching'], ['jump', 'Jump-throw'], ['crouchjump', 'Crouching jump-throw'], ['runjump', 'Running jump-throw'], ['walk', 'Walking (Shift)'], ['crouchwalk', 'Crouch-walking'], ['run', 'Running']];
const UT_CLICKS = [['left', 'Left click · full throw'], ['right', 'Right click · short underhand throw'], ['both', 'Left + right click · medium throw']];
const UT_PLURAL = { smoke: 'Smokes', flash: 'Flashes', molotov: 'Molotovs', he: 'HEs' };
const UT_SORTS = [['new', 'Newest first'], ['name', 'By name'], ['practice', 'Least practiced first']];
const utLabel = (list, k) => list.find(x => x[0] === k)?.[1] || '';
// Commands for a private practice server (paste in the console once the map is loaded).
const PRACTICE_CMDS = 'sv_cheats 1; bot_kick; mp_warmup_end; mp_freezetime 0; mp_roundtime_defuse 60; mp_buy_anywhere 1; mp_maxmoney 60000; mp_startmoney 60000; sv_infinite_ammo 1; ammo_grenade_limit_total 5; sv_grenade_trajectory_prac_pipreview 1; mp_restartgame 1';
const STAR = '<path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" fill="currentColor"/>';
const PLUS = '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';

state.ut = { items: [], imageDir: '', loaded: false, map: 'all', type: 'all', side: 'both', search: '', sort: 'new', sel: null, floor: 'upper', view: newView() };

async function loadUtility() {
  const r = await guard(() => api.utilityList());
  if (r) Object.assign(state.ut, { items: r.items, imageDir: r.imageDir, loaded: true });
  $('#utilCount').textContent = state.ut.items.length || '';
  if (state.view === 'utility') renderUtility();
}
const utImg = f => {
  const x = state.ut.items.find(x => x.images?.includes(f));
  return x?.missingImages?.includes(f) && x.remote?.[f] ? `https://qu.ax/x/${x.remote[f].slice(2)}` : api.fileUrl(`${state.ut.imageDir}\\${f}`);
};
// Lineups are filed under the radar's map name, so de_ancient_night ones show with de_ancient.
const utMapKey = m => { const info = radarMaps && radarInfo(m); return info ? radarName(info, m) : m; };
const utMoved = x => [x.move && utLabel(UT_MOVES, x.move), x.click && { left: 'left click', right: 'right click', both: 'left + right' }[x.click]].filter(Boolean).join(' · ');
const utSetpos = x => (x.from && x.from[2] != null ? `setpos_exact ${x.from.join(' ')}; setang_exact ${x.angle ? `${x.angle[0]} ${x.angle[1]}` : '0 0'} 0; noclip 0` : null);

function utFiltered(map = state.ut.map) {
  const u = state.ut, q = u.search;
  const order = { new: (a, b) => b.createdAt - a.createdAt, name: (a, b) => a.name.localeCompare(b.name), practice: (a, b) => (a.lastPracticed || 0) - (b.lastPracticed || 0) }[u.sort];
  return u.items.filter(x => (map === 'all' || x.map === map) && (u.type === 'all' || x.type === u.type)
    && (u.side === 'both' || x.side === u.side || x.side === 'both')
    && (!q || `${x.name} ${x.aim} ${x.notes} ${mapName(x.map)}`.toLowerCase().includes(q)))
    .sort((a, b) => (b.fav - a.fav) || order(a, b));
}

function renderUtility() {
  const u = state.ut, view = $('#view-utility');
  if (!u.loaded) return view.replaceChildren(h('div', { class: 'empty' }, spinner(28)));
  const counts = {};
  for (const x of u.items) counts[x.map] = (counts[x.map] || 0) + 1;
  const maps = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || mapName(a).localeCompare(mapName(b)));
  if (u.map !== 'all' && !counts[u.map]) u.map = 'all';
  if (u.sel && !u.items.some(x => x.id === u.sel)) u.sel = null;
  pageBackdrop();

  const body = h('div', { class: 'ut-body' });
  const onMap = u.map !== 'all';
  let updateMapSearch;
  const search = h('input', { type: 'search', placeholder: 'Search lineups…', value: u.search, class: 'ut-search',
    oninput: e => { u.search = e.target.value.toLowerCase(); if (onMap) updateMapSearch(utFiltered()); else body.replaceChildren(...utBody()); } });
  const chip = (on, label, onclick, extra = {}) => h('button', { class: `chip-toggle ${on ? 'on' : ''}`, onclick, ...extra }, label);
  const mapChips = onMap && maps.length > 1 ? h('div', { class: 'chips ut-maps' },
    ...maps.map(m => chip(u.map === m, [mapEmblem(m, 'ut-chip-emblem'), `${mapName(m)} (${counts[m]})`], () => { u.map = m; u.sel = null; resetZoom(u.view); renderUtility(); }, { style: { '--c': mapColor(m) } }))) : null;
  const head = h('div', { class: 'page-head ut-head' },
    onMap ? h('button', { class: 'link-btn', onclick: () => { u.map = 'all'; u.sel = null; renderUtility(); } }, '← All maps')
      : h('button', { class: 'btn ghost', onclick: () => { state.tr.drill = null; showView('training'); } }, icon('<path d="M15 18l-6-6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'), 'Training'),
    onMap ? h('h2', { class: 'ut-title' }, mapEmblem(u.map, 'ut-title-emblem'), mapName(u.map), h('span', { class: 'ut-title-k' }, 'lineups')) : h('h2', {}, 'Utility'),
    mapChips,
    h('span', { class: 'spacer' }),
    !onMap && u.items.length ? search : null,
    h('div', { class: 'ut-toolbar', role: 'group', 'aria-label': 'Lineup actions' },
      h('button', { class: 'btn', title: `Copy commands for a private practice server (sv_cheats, infinite ammo and grenades, grenade preview, no bots). Paste them in the CS2 console after "map ${u.map === 'all' ? 'de_mirage' : u.map}".`,
        onclick: async () => { await copyText(PRACTICE_CMDS); toast('Practice commands copied. In CS2 start a private map (e.g. "map de_mirage" in the console), then paste them.', 'ok'); } }, icon('<rect x="8" y="8" width="12" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15 8V3H3v12h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>'), 'Practice commands'),
      u.items.length ? h('button', { class: 'btn', title: 'Test yourself: where does it land, where is it thrown from, which lineup is this picture', onclick: () => quizSetup() }, icon(ICONS.play), 'Quiz') : null,
      h('button', { class: 'btn', title: 'Add lineups from a code a friend shared (DLU2-…)', onclick: () => importDialog() }, icon(ICONS.folder), 'Import'),
      onMap ? h('button', { class: 'btn', title: 'Copy the lineups shown below as one code to paste in Discord or a chat', onclick: () => lineupShareDialog(utFiltered()) }, icon('<path d="M12 16V3m-5 5l5-5 5 5M5 13v8h14v-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'), 'Share') : null),
    h('button', { class: 'btn primary ut-new', style: onMap ? { '--c': mapColor(u.map) } : {}, onclick: () => editLineup({ map: u.map !== 'all' ? u.map : undefined }) }, icon(PLUS), 'New lineup'));

  if (!u.items.length) {
    return view.replaceChildren(h('div', { class: 'page' }, head, h('div', { class: 'empty ut-empty' },
      icon('<circle cx="11" cy="14.5" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M9 8.8V6h4v2.8M13 6.5l5-2.5M16.5 12.5h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>', 'class="big"'),
      h('h2', {}, 'No lineups yet'),
      h('div', {}, 'Save the smokes, flashes and molotovs you want to remember.'),
      h('ol', { class: 'ut-howto' },
        h('li', {}, h('b', {}, 'New lineup'), ': in CS2 stand on the spot, aim, type ', h('kbd', {}, 'getpos_exact'), ' in the console and paste its line. Then click where it lands on the radar.'),
        h('li', {}, h('b', {}, 'From a match'), ': in a match\'s 2D Replay, click a grenade and press ', h('b', {}, 'Save to Utility'), '. Position, aim and technique are filled in.'),
        h('li', {}, 'Add screenshots of the spot and the aim point: paste them (Ctrl+V), drop them, or pick your CS2 screenshots (F12).')),
      h('button', { class: 'btn primary', onclick: () => editLineup() }, icon(PLUS), 'New lineup'))));
  }

  // one map at a time: the landing page is the maps, a map shows its lineups with the filters
  const filterRow = !onMap ? null : h('div', { class: 'ut-filter-row' },
    h('div', { class: 'tabs' }, ...[['all', 'All'], ...UT_TYPES].map(([k, l]) =>
      h('button', { class: u.type === k ? 'on' : '', onclick: () => { u.type = k; renderUtility(); } }, k !== 'all' ? h('span', { class: 'ut-dot', style: { '--c': NADE_COLOR[k] } }) : null, l))),
    h('div', { class: 'tabs' }, ...[['both', 'Both sides'], ['T', 'T'], ['CT', 'CT']].map(([k, l]) =>
      h('button', { class: `${u.side === k ? 'on' : ''} ${k !== 'both' ? 'side-' + k : ''}`, 'aria-pressed': String(u.side === k), title: k === 'both' ? 'Both sides' : `${k} side`, 'aria-label': k === 'both' ? 'Both sides' : `${k} side`, onclick: () => { u.side = k; renderUtility(); } }, sideIcon(k)))),
    search,
    select(u.sort, UT_SORTS, v => { u.sort = v; renderUtility(); }, { seg: false, label: 'Sort', icon: v => pickSvg(PICK_ICONS[v === 'new' ? 'calendar' : v === 'name' ? 'list' : 'repeat']) }));

  function utBody() {
    const list = utFiltered();
    if (u.map === 'all' && !u.search) return [h('div', { class: 'ut-map-grid' }, ...maps.map(m => utMapCard(m, u.items.filter(x => x.map === m))),
      // A quiet way to start another map, so a short list doesn't end in an empty page
      h('button', { class: 'ut-add-card', onclick: () => editLineup() }, icon(PLUS), h('b', {}, 'New lineup'), h('span', {}, 'on this or another map')))];
    if (u.map === 'all') {
      if (!list.length) return [h('div', { class: 'muted-note' }, 'No lineup matches this search.')];
      const byMap = maps.map(m => [m, list.filter(x => x.map === m)]).filter(([, l]) => l.length);
      return byMap.map(([m, l]) => h('div', {},
        h('div', { class: 'section-head' }, h('h3', {}, mapName(m)), h('span', { class: 'hint' }, `${l.length} lineup${l.length > 1 ? 's' : ''}`),
          h('button', { class: 'link-btn', onclick: () => { u.map = m; u.sel = null; resetZoom(u.view); renderUtility(); } }, 'Show on the radar')),
        h('div', { class: 'ut-grid' }, ...l.map(x => utCard(x, () => { u.map = x.map; u.sel = x.id; resetZoom(u.view); renderUtility(); })))));
    }
    return [utMapView(list, filterRow, update => { updateMapSearch = update; })];
  }
  body.replaceChildren(...utBody());
  view.replaceChildren(h('div', { class: `page ${u.map !== 'all' ? 'map-page' : ''}` }, head, body));
}

// A map on the Utility landing page: its picture, how many lineups of each grenade, starred and side.
function utMapCard(m, list) {
  const u = state.ut;
  const n = t => list.filter(x => x.type === t).length;
  const fav = list.filter(x => x.fav).length;
  const side = s => list.filter(x => x.side === s).length;
  return h('button', { class: 'map-card ut-map-card', style: { '--c': mapColor(m) }, onclick: () => { u.map = m; u.sel = null; resetZoom(u.view); renderUtility(); } },
    artImg('map-card-photo', mapShotUrl(m)),
    h('div', { class: 'map-card-body' },
      h('div', { class: 'map-card-title' }, mapEmblem(m, 'map-card-icon'),
        h('div', { class: 'map-card-t' }, h('div', { class: 'map-card-name' }, mapName(m)),
          h('div', { class: 'map-card-sub' }, ...[`${list.length} lineup${list.length === 1 ? '' : 's'}`, side('T') ? sideTag('T', `${side('T')}`) : null, side('CT') ? sideTag('CT', `${side('CT')}`) : null, fav ? `${fav} starred` : null]
            .filter(Boolean).flatMap((x, i) => i ? [' · ', x] : [x])))),
      h('div', { class: 'ut-types' }, ...UT_TYPES.filter(([k]) => n(k)).map(([k, l]) =>
        h('span', { class: 'ut-type', style: { '--c': NADE_COLOR[k] } }, h('span', { class: 'ut-dot' }), h('b', {}, n(k)), n(k) === 1 ? l : UT_PLURAL[k])))));
}

function utCard(x, onclick) {
  return h('button', { class: `ut-card ${state.ut.sel === x.id ? 'sel' : ''}`, style: { '--c': NADE_COLOR[x.type] }, onclick },
    h('div', { class: 'ut-thumb', style: x.images[0] ? { backgroundImage: `url("${utImg(x.images[0])}")` } : { '--m': mapColor(x.map) } },
      x.images[0] ? null : h('span', {}, utLabel(UT_TYPES, x.type)),
      x.images.length > 1 ? h('span', { class: 'ut-count' }, `${x.images.length} pics`) : null),
    h('div', { class: 'ut-card-body' },
      h('div', { class: 'ut-name' }, h('span', { class: 'ut-dot' }), h('span', { class: 'ut-name-t' }, x.name), x.fav ? icon(STAR, 'class="ut-fav-ic"') : null),
      h('div', { class: 'ut-sub' }, x.side !== 'both' ? sideTag(x.side) : null, x.side !== 'both' ? ' · ' : '', utLabel(UT_TYPES, x.type), utMoved(x) ? ` · ${utMoved(x)}` : ''),
      x.aim ? h('div', { class: 'ut-aim' }, x.aim) : null));
}

// One map: every lineup drawn on the radar, the list (or the picked lineup) beside it.
function utMapView(list, filterRow, bindSearch) {
  const u = state.ut, map = u.map;
  const info = radarInfo(map);
  const sel = u.items.find(x => x.id === u.sel) || null;
  const floors = info?.lowerBelow !== undefined;
  // Opening a lineup shows its floor; the floor tabs still work while it is open.
  if (sel && u.floorFor !== sel.id && floors) u.floor = sel.lower ? 'lower' : 'upper';
  u.floorFor = sel?.id || null;
  const cards = new Map();
  let hover = null, redraw = () => {};
  let shown = sel && !list.includes(sel) ? [...list, sel] : list;
  const renderContent = () => sel ? utDetail(sel) : list.length ? h('div', { class: 'ut-map-lineups' }, ...list.map(x => {
      const card = utCard(x, () => { u.sel = x.id; renderUtility(); });
      card.onpointerenter = () => setHover(x.id);
      card.onpointerleave = () => setHover(null);
      cards.set(x.id, card);
      return card;
    }))
      : h('div', { class: 'muted-note' }, 'No lineup on this map matches these filters.');
  let content = renderContent();
  const side = h('div', { class: 'map-side ut-side' }, filterRow, content);
  // Keep the filters mounted so search retains focus and its caret.
  bindSearch?.(next => {
    list = next;
    shown = sel && !list.includes(sel) ? [...list, sel] : list;
    cards.clear();
    content.replaceWith(content = renderContent());
    hover = null;
    redraw();
  });
  function setHover(id) {
    if (!info || hover === id) return;
    cards.get(hover)?.classList.remove('radar-hover');
    hover = id;
    cards.get(hover)?.classList.add('radar-hover');
    redraw();
  }
  if (!info) return h('div', { class: 'map-layout' }, h('div', { class: 'map-stage' }, h('div', { class: 'empty' }, h('h2', {}, 'No radar for this map'))), side);

  const frame = radarFrame(info, map, { lower: floors && u.floor === 'lower' });
  const canvas = h('canvas', { width: 1800, height: 1800 });
  let img = null;
  redraw = () => drawUtility(canvas, img, frame, info, shown, u.sel, hover);
  radarImage(frame.src).then(i => { img = i; redraw(); });

  // Clicking a throw spot, its flight or where it lands opens the lineup. Where several are under the
  // cursor (often: thrown from the same spot) a menu lists them.
  const toCanvas = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * canvas.width, (e.clientY - r.top) / r.height * canvas.height]; };
  const lineupsAt = ([mx, my]) => {
    const reach = 16 * canvas.width / canvas.getBoundingClientRect().width;
    const hits = [];
    for (const x of shown) {
      let bd = Infinity;
      for (const p of [x.from, x.to, ...(x.path || [])]) {
        if (!p) continue;
        const [cx, cy] = viewPt(canvas, u.view, ...toPx(frame, p[0], p[1]));
        bd = Math.min(bd, Math.hypot(mx - cx, my - cy));
      }
      if (bd <= reach) hits.push([x, bd]);
    }
    hits.sort((a, b) => a[1] - b[1]);
    const list = hits.map(([x]) => x);
    // Lineups thrown from the spot that was hit come along even when zoomed in far enough to separate them.
    if (list[0]) list.push(...shown.filter(x => !list.includes(x) && utSameSpot(x, list[0])));
    return list;
  };
  let down = null, menu = null;
  const outside = e => { if (menu && !menu.contains(e.target)) closeMenu(); };
  const closeMenu = () => { menu?.remove(); menu = null; document.removeEventListener('pointerdown', outside, true); };
  u.closeMenu = () => { const open = !!menu?.isConnected; closeMenu(); return open; };
  const openMenu = (e, list) => {
    closeMenu();
    const wrapEl = canvas.parentElement, r = wrapEl.getBoundingClientRect(), zoom = r.width / wrapEl.offsetWidth || 1;
    menu = h('div', { class: 'ut-menu', onpointerleave: () => setHover(null) },
      h('div', { class: 'ut-menu-head' }, `${list.length} lineups here`),
      ...list.map(x => h('button', { class: `ut-menu-item ${x.id === u.sel ? 'on' : ''}`, style: { '--c': NADE_COLOR[x.type] },
        onpointerenter: () => setHover(x.id),
        onclick: () => { closeMenu(); u.sel = x.id; renderUtility(); } },
        h('span', { class: 'ut-dot' }),
        h('span', { class: 'ut-menu-t' }, h('b', {}, x.name),
          h('span', { class: 'ut-sub' }, [utLabel(UT_TYPES, x.type), x.side !== 'both' ? x.side : '', utLabel(UT_MOVES, x.move)].filter(Boolean).join(' · '))),
        x.fav ? icon(STAR, 'class="ut-fav-ic"') : null)));
    wrapEl.append(menu);
    const mx = (e.clientX - r.left) / zoom, my = (e.clientY - r.top) / zoom;
    menu.style.left = `${Math.max(4, Math.min(mx + 10, wrapEl.offsetWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(my + 10, wrapEl.offsetHeight - menu.offsetHeight - 4))}px`;
    setTimeout(() => document.addEventListener('pointerdown', outside, true));
  };
  canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('click', e => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const hits = lineupsAt(toCanvas(e));
    if (hits.length > 1) return openMenu(e, hits);
    closeMenu();
    const x = hits[0];
    if (x ? x.id !== u.sel : u.sel) { u.sel = x?.id || null; renderUtility(); }
  });
  canvas.addEventListener('pointermove', e => {
    if (e.buttons || menu) return;
    const hits = lineupsAt(toCanvas(e));
    canvas.style.cursor = hits.length ? 'pointer' : '';
    canvas.title = hits.length > 1 ? `${hits.length} lineups here: click to choose` : '';
    setHover(hits[0]?.id || null);
  });
  canvas.addEventListener('pointerleave', () => { if (!menu) setHover(null); });

  return h('div', { class: 'map-layout' },
    h('div', { class: 'map-stage' },
      floors ? h('div', { class: 'tabs' }, ...[['upper', 'Upper floor'], ['lower', 'Lower floor']].map(([k, l]) =>
        h('button', { class: u.floor === k ? 'on' : '', onclick: () => { u.floor = k; resetZoom(u.view); renderUtility(); } }, l))) : null,
      zoomable(canvas, u.view, redraw),
      h('div', { class: 'stage-hint' }, 'Click a lineup to open it · scroll to zoom · drag to move')),
    side);
}

// Lineups on a radar: the flight (or a straight line), the throw spot with the aim direction, and
// what the grenade covers where it lands. The picked one is drawn on top, the others faded.
function drawUtility(canvas, img, frame, info, list, selId, hoverId, v = state.ut.view) {
  const ctx = canvas.getContext('2d');
  const k = canvas.width / RADAR_SIZE * Math.min(1.8, 0.8 + 0.2 * v.k);
  const px = (x, y) => { const [cx, cy] = viewPt(canvas, v, ...toPx(frame, x, y)); return [cx / k, cy / k]; };
  const units = w => w / frame.scale * viewScale(canvas, v) / k;
  const lowerView = frame.src.endsWith('_lower.png');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (img) { applyView(ctx, canvas, v); ctx.globalAlpha = 0.85; ctx.drawImage(img, 0, 0, RADAR_SIZE, RADAR_SIZE); ctx.globalAlpha = 1; }
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const ordered = [...list].sort((a, b) => (a.id === selId) - (b.id === selId) || (a.id === hoverId) - (b.id === hoverId));
  for (const x of ordered) {
    const c = NADE_COLOR[x.type];
    const focus = x.id === selId || x.id === hoverId;
    const otherFloor = info.lowerBelow !== undefined && !!x.lower !== lowerView;
    ctx.globalAlpha = otherFloor ? 0.18 : selId && !focus ? 0.3 : 1;
    const from = x.from && px(x.from[0], x.from[1]), to = x.to && px(x.to[0], x.to[1]);
    // Flight
    if (from && to) {
      ctx.strokeStyle = c; ctx.lineWidth = focus ? 3 : 2;
      ctx.beginPath();
      if (x.path?.length > 1) x.path.forEach((p, i) => { const [a, b] = px(p[0], p[1]); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
      else { ctx.setLineDash([6, 6]); ctx.moveTo(...from); ctx.lineTo(...to); }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Landing: smoke and fire at their real size, flashes and HEs as a burst.
    if (to) {
      const r = x.type === 'smoke' ? units(SMOKE_RADIUS) : x.type === 'molotov' ? units(MOLOTOV_RADIUS) : 0;
      if (r) {
        ctx.fillStyle = c + (focus ? '55' : '33'); ctx.strokeStyle = c; ctx.lineWidth = focus ? 2.5 : 1.5;
        ctx.beginPath(); ctx.arc(...to, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      } else {
        ctx.fillStyle = c; ctx.strokeStyle = '#0a0e16'; ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8, rr = i % 2 ? 4 : 9; ctx.lineTo(to[0] + Math.cos(a) * rr, to[1] + Math.sin(a) * rr); }
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
    }
    // Throw spot, with a tick pointing where you aim
    if (from) {
      if (x.angle) {
        const yaw = x.angle[1] * Math.PI / 180;
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(...from); ctx.lineTo(from[0] + Math.cos(yaw) * 17, from[1] - Math.sin(yaw) * 17); ctx.stroke();
      }
      ctx.fillStyle = c; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(...from, focus ? 7 : 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (focus && (to || from)) {
      const at = to || from;
      ctx.font = '700 13px "Segoe UI", sans-serif'; ctx.textAlign = 'center';
      ctx.lineWidth = 4; ctx.strokeStyle = '#05080ecc'; ctx.fillStyle = '#fff';
      ctx.strokeText(x.name, at[0], at[1] - 16); ctx.fillText(x.name, at[0], at[1] - 16);
    }
  }
  // How many lineups share a throw spot (they overlap into one dot).
  ctx.globalAlpha = 1;
  const groups = [];
  for (const x of list) {
    if (!x.from || (info.lowerBelow !== undefined && !!x.lower !== lowerView)) continue;
    const p = px(x.from[0], x.from[1]);
    const g = groups.find(g => Math.hypot(g.p[0] - p[0], g.p[1] - p[1]) < 9);
    if (g) g.n++; else groups.push({ p, n: 1 });
  }
  ctx.font = '800 10.5px "Segoe UI", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const { p, n } of groups) {
    if (n < 2) continue;
    const bx = p[0] + 8, by = p[1] - 8;
    ctx.fillStyle = cssVar('--blue') || '#4f8dff'; ctx.strokeStyle = '#0a0e16'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(bx, by, 7.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.fillText(n, bx, by + 0.5);
  }
  ctx.textBaseline = 'alphabetic';
}

// Thrown from the same place: within about a player's width, on the same floor.
const SAME_SPOT = 48;
const utSameSpot = (a, b) => a !== b && a.id !== b.id && a.map === b.map && !!a.from && !!b.from
  && Math.hypot(a.from[0] - b.from[0], a.from[1] - b.from[1]) < SAME_SPOT
  && (a.from[2] == null || b.from[2] == null ? !!a.lower === !!b.lower : Math.abs(a.from[2] - b.from[2]) < 64);

function utDetail(x) {
  const u = state.ut;
  const tech = h('div', { class: 'nc-tech' },
    h('div', { class: 'nc-move' }, utLabel(UT_MOVES, x.move) || 'Technique not set'),
    x.click ? h('div', { class: 'nc-click' }, utLabel(UT_CLICKS, x.click)) : null);
  const fact = (k, v, title) => h('div', { class: 'nc-fact', title }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v));
  const dist = x.from && x.to ? Math.round(Math.hypot(x.to[0] - x.from[0], x.to[1] - x.from[1])) : null;
  const setpos = utSetpos(x);
  const sameSpot = u.items.filter(y => utSameSpot(x, y));
  const demo = x.source && (state.demos.find(d => d.id === x.source.demoId) || state.demos.find(d => d.path === x.source.demoPath));
  let profile = null;
  if (x.path?.length > 2 && x.path.every(p => p[2] != null)) {
    profile = h('canvas', { class: 'nc-profile', width: 560, height: 170 });
    requestAnimationFrame(() => drawProfile(profile, { type: x.type, pts: x.path.map(p => [0, ...p]), bounces: [] }));
  }
  const patch = async (fields, msg) => {
    const it = await guard(() => api.utilityPatch(x.id, fields), msg);
    if (it) { Object.assign(x, it); renderUtility(); }
  };
  const watch = h('button', { class: 'btn nc-btn', title: 'Opens the match in CS2 (through HLAE) in the thrower\'s eyes, 5 s before the throw, and pauses when the grenade leaves the hand' }, icon(ICONS.screen), 'Watch in CS2');
  watch.onclick = async () => {
    watch.disabled = true;
    toast('Opening the demo in CS2. The first time takes a minute or two (CS2 starts, then loads the demo).');
    try { await api.watchDemo(demo.path, { tick: x.source.tick, name: x.source.player, lead: 5, pause: true }); toast('CS2 plays the throw and pauses when the grenade leaves the hand.', 'ok'); }
    catch (e) { toast(e.message.replace(/^.*HLAE_MISSING:\s*/, ''), 'error'); }
    watch.disabled = false;
  };

  return h('div', { class: 'nade-card ut-detail', style: { '--c': NADE_COLOR[x.type] } },
    h('div', { class: 'nc-head' },
      h('span', { class: 'nc-dot' }),
      h('div', { class: 'nc-title' },
        h('div', { class: 'nc-type' }, x.name),
        h('div', { class: 'nc-who' }, utLabel(UT_TYPES, x.type), ' · ', mapName(x.map), x.side !== 'both' ? [' · ', sideTag(x.side)] : ' · both sides')),
      h('button', { class: `nc-close ut-star ${x.fav ? 'on' : ''}`, title: x.fav ? 'Unpin' : 'Pin to the top', onclick: () => patch({ fav: !x.fav }) }, icon(STAR)),
      h('button', { class: 'nc-close', title: 'Back to the list (Esc)', onclick: () => { u.sel = null; renderUtility(); } }, icon(ICONS.x))),
    x.images.length ? h('div', { class: 'ut-shots' },
      h('img', { class: 'ut-cover', src: utImg(x.images[0]), onclick: () => utLightbox(x, 0) }),
      x.images.length > 1 ? h('div', { class: 'ut-thumbs' }, ...x.images.slice(1).map((f, i) => h('img', { src: utImg(f), onclick: () => utLightbox(x, i + 1) }))) : null) : null,
    tech,
    x.aim ? h('div', { class: 'ut-aim-box' }, h('span', { class: 'k' }, 'Aim'), x.aim) : null,
    h('div', { class: 'nc-facts' },
      x.angle ? fact('Aim', `${Math.abs(x.angle[0]).toFixed(1)}° ${x.angle[0] <= 0 ? 'up' : 'down'}`, `Pitch ${x.angle[0]}°, yaw ${x.angle[1]}°`) : null,
      dist != null ? fact('Distance', `${fmtNum(dist)} u`) : null,
      fact('Practiced', x.practiced ? `${x.practiced}×` : 'Never', x.lastPracticed ? `Last time: ${fmtDate(x.lastPracticed)}` : null),
      x.quiz ? fact('Quiz', `${x.quiz.right} right · ${x.quiz.wrong} wrong`, x.quiz.last ? `Last asked: ${fmtDate(x.quiz.last)}` : null) : null,
      x.source ? fact('From', x.source.player || 'a demo', demo ? `${demoTitle(demo)} · ${fmtDate(demo.date)}` : 'The demo is no longer in your folders') : null),
    x.notes ? h('div', { class: 'ut-notes' }, x.notes) : null,
    sameSpot.length ? h('div', { class: 'ut-same' },
      h('span', { class: 'k' }, `Also thrown from here (${sameSpot.length})`),
      ...sameSpot.map(y => h('button', { class: 'ut-same-item', style: { '--c': NADE_COLOR[y.type] }, onclick: () => { u.sel = y.id; renderUtility(); } },
        h('span', { class: 'ut-dot' }), h('span', { class: 'ut-name-t' }, y.name), h('span', { class: 'ut-sub' }, utLabel(UT_TYPES, y.type))))) : null,
    profile,
    setpos ? h('button', { class: 'nc-setpos', title: 'Copy. In a private server with sv_cheats 1, paste it in the console to stand on the spot, aiming the same way.',
      onclick: async () => { await copyText(setpos); toast('Copied. Paste it in the console of a private server with sv_cheats 1.', 'ok'); } },
    h('span', { class: 'mono' }, setpos), h('span', { class: 'nc-copy' }, 'Copy')) : null,
    demo ? h('div', { class: 'nc-actions' },
      h('button', { class: 'btn nc-btn', title: 'Open the match\'s 2D replay at this throw', onclick: () => utOpenReplay(x, demo) }, icon(ICONS.play), '2D replay'),
      watch) : null,
    practiceButton(x) ? h('div', { class: 'nc-actions' }, practiceButton(x)) : null,
    h('div', { class: 'nc-actions' },
      h('button', { class: 'btn primary nc-btn', title: 'Count one more practice session', onclick: () => patch({ practiced: true }, 'Nice. Marked as practiced.') }, icon(ICONS.check), 'Practiced'),
      h('button', { class: 'btn nc-btn', onclick: () => editLineup(x) }, icon(PENCIL), 'Edit'),
      h('button', { class: 'btn nc-btn', title: 'Copy this lineup as a code to paste in Discord or a chat', onclick: () => lineupShareDialog([x]) }, 'Share'),
      h('button', { class: 'btn nc-btn danger ut-del', title: 'Delete this lineup', onclick: () => deleteLineup(x) }, icon(ICONS.trash))));
}

function utOpenReplay(x, d) {
  state.radar.jump = x.source.tick;
  state.radar.jumpNade = x.source.tick;
  showView('matches');
  openDemo(d, undefined, 'radar');
}

function utLightbox(x, i) {
  const show = () => {
    const n = x.images.length;
    modal([
      h('img', { class: 'ut-big', src: utImg(x.images[i]) }),
      h('div', { class: 'video-foot' },
        h('div', { class: 't' }, x.name, h('span', { class: 'muted' }, n > 1 ? `  ·  ${i + 1} / ${n}` : '')),
        n > 1 ? h('button', { class: 'btn', onclick: () => { i = (i + n - 1) % n; show(); } }, '‹ Previous') : null,
        n > 1 ? h('button', { class: 'btn', onclick: () => { i = (i + 1) % n; show(); } }, 'Next ›') : null,
        h('button', { class: 'btn', onclick: () => closeModal() }, 'Close')),
    ], { wide: true });
  };
  show();
}

function deleteLineup(x) {
  modal([
    h('h2', {}, `Delete "${x.name}"?`),
    h('p', {}, x.images.length ? `The lineup and its ${x.images.length} picture${x.images.length > 1 ? 's' : ''} are deleted for good.` : 'The lineup is deleted for good.'),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
      h('button', { class: 'btn danger', onclick: async () => {
        closeModal();
        if (await guard(() => api.utilityDelete(x.id), 'Lineup deleted.')) { state.ut.sel = null; loadUtility(); }
      } }, icon(ICONS.trash), 'Delete')),
  ]);
}

// "setpos 1.2 3.4 5.6;setang 7.8 9.0 0" as printed by getpos (or getpos_exact) in the CS2 console.
function parseGetpos(s) {
  const n = '(-?\\d+(?:\\.\\d+)?)';
  const p = new RegExp(`setpos(?:_exact)?\\s+${n}\\s+${n}\\s+${n}`).exec(s || '');
  const a = new RegExp(`setang(?:_exact)?\\s+${n}\\s+${n}`).exec(s || '');
  return { from: p ? p.slice(1, 4).map(Number) : null, angle: a ? a.slice(1, 3).map(Number) : null };
}

// A lineup saved from a grenade in the 2D replay (side and player as shown on its card).
function lineupFromNade(n, side, player) {
  const th = n.throw, data = state.radar.data, a = state.analysis;
  const tech = throwTechnique(th);
  const from = th.air && th.jumpPos ? th.jumpPos : th.pos;
  const step = Math.max(1, Math.ceil(n.pts.length / 200));
  const info = radarInfo(a.map);
  return {
    name: `${NADE_LABEL[n.type]} · ${player}`,
    map: utMapKey(a.map), type: n.type, side: side || 'both',
    from: from.map(v => Math.round(v * 10) / 10), angle: [th.pitch, th.yaw], to: n.land.slice(1).map(v => Math.round(v)),
    path: n.pts.filter((_, i) => i % step === 0 || i === n.pts.length - 1).map(p => p.slice(1)),
    lower: !!info && onLower(info, from[2]),
    move: tech.kind, click: th.left && th.right ? 'both' : th.right ? 'right' : 'left',
    aim: '', notes: `${tech.move} · ${tech.click}${tech.keys ? ` · holding ${tech.keys}` : ''}. Seen in round ${n.round} (${clockLabel(data, radarRound(), th.tick)}).`,
    images: [],
    source: { demoPath: state.demo.path, demoId: state.demo.id, tick: th.tick, player },
  };
}

// New lineup (seed without id, possibly prefilled) or edit of an existing one.
function editLineup(seed = {}) {
  const u = state.ut;
  const d = { type: 'smoke', side: 'T', move: 'stand', click: 'left', name: '', aim: '', notes: '', images: [], from: null, to: null, angle: null, ...JSON.parse(JSON.stringify(seed)) };
  const knownMaps = Object.keys(radarMaps || {}).filter(m => !/_(night|v\d)$/.test(m));
  d.map = d.map || u.items[0]?.map || (knownMaps.includes('de_mirage') ? 'de_mirage' : knownMaps[0]) || 'de_mirage';
  const pick = { mode: d.from ? 'to' : 'from', view: newView(), floor: d.lower ? 'lower' : 'upper' };
  const isNew = !d.id;

  const seg = (list, key, onchange) => {
    const wrap = h('div', { class: 'tabs' });
    const paint = () => wrap.querySelectorAll('button').forEach((b, i) => { b.classList.toggle('on', list[i][0] === d[key]); b.setAttribute('aria-pressed', String(list[i][0] === d[key])); });
    wrap.append(...list.map(([k, l]) => h('button', { class: key === 'side' && k !== 'both' ? `side-${k}` : '', title: key === 'side' ? (k === 'both' ? 'Both sides' : `${k} side`) : l, 'aria-label': key === 'side' ? (k === 'both' ? 'Both sides' : `${k} side`) : l, onclick: () => { d[key] = k; paint(); onchange?.(); } },
      key === 'side' ? sideIcon(k) : key === 'type' ? h('span', { class: 'ut-dot', style: { '--c': NADE_COLOR[k] } }) : null, key === 'side' ? null : l)));
    paint();
    return wrap;
  };
  const field = (label, ctl, hint) => h('div', { class: 'ut-field' }, h('label', {}, label), ctl, hint ? h('div', { class: 'hint' }, hint) : null);

  // Position: pasted getpos line, and/or clicks on the radar.
  const posStatus = h('div', { class: 'hint' });
  const paintPos = () => {
    const f = d.from, t = d.to;
    posStatus.replaceChildren(
      f ? h('span', { class: 'good' }, `Throw spot ${Math.round(f[0])}, ${Math.round(f[1])}${f[2] != null ? `, ${Math.round(f[2])}` : ' (from the radar)'}`) : h('span', {}, 'No throw spot yet'),
      d.angle ? ` · aim ${d.angle[0]}°, ${d.angle[1]}°` : '',
      ' · ', t ? h('span', { class: 'good' }, 'landing spot set') : h('span', {}, 'no landing spot yet'));
  };
  const getpos = h('input', { type: 'text', class: 'mono', placeholder: 'setpos_exact -1234.5 567.8 -160.0;setang_exact 4.2 -120.6 0.0', value: d.from?.[2] != null ? utSetpos(d) : '',
    oninput: e => {
      const r = parseGetpos(e.target.value);
      if (!r.from) return;
      d.from = r.from; d.angle = r.angle || d.angle;
      d.path = null; // a moved throw spot no longer matches the recorded flight
      const info = radarInfo(d.map);
      if (info) { d.lower = onLower(info, r.from[2]); pick.floor = d.lower ? 'lower' : 'upper'; }
      pick.mode = 'to';
      paintPos(); radarBox.replaceChildren(pickRadar());
    } });

  const radarBox = h('div', { class: 'ut-pick' });
  function pickRadar() {
    const info = radarInfo(d.map);
    if (!info) return h('div', { class: 'muted-note' }, `No radar image for ${mapName(d.map)}: positions can only come from getpos_exact.`);
    const floors = info.lowerBelow !== undefined;
    const frame = radarFrame(info, d.map, { lower: floors && pick.floor === 'lower' });
    const canvas = h('canvas', { width: 1200, height: 1200 });
    let img = null;
    const others = u.items.filter(x => x.map === d.map && x.id !== d.id);
    const redraw = () => drawUtility(canvas, img, frame, info, [...others, { ...d, id: '__edit', name: d.name || 'This lineup' }], '__edit', null, pick.view);
    radarImage(frame.src).then(i => { img = i; redraw(); });
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener('click', e => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const r = canvas.getBoundingClientRect(), v = pick.view;
      const rx = v.x + (e.clientX - r.left) / r.width * RADAR_SIZE / v.k, ry = v.y + (e.clientY - r.top) / r.height * RADAR_SIZE / v.k;
      const w = [Math.round(frame.x + rx * frame.scale), Math.round(frame.y - ry * frame.scale), null];
      if (pick.mode === 'from') {
        d.from = w; d.angle = null; d.path = null; getpos.value = '';
        if (floors) d.lower = pick.floor === 'lower';
        pick.mode = 'to';
      } else {
        d.to = w;
        d.path = null; // a hand-placed spot no longer matches the recorded flight
      }
      paintMode(); paintPos(); redraw();
    });
    const modeTabs = h('div', { class: 'tabs' }, ...[['from', 'Throw spot'], ['to', 'Landing spot']].map(([k, l]) => h('button', { 'data-k': k, onclick: () => { pick.mode = k; paintMode(); } }, l)));
    const paintMode = () => modeTabs.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === pick.mode));
    paintMode();
    return h('div', {},
      h('div', { class: 'ut-pick-head' }, h('span', { class: 'hint' }, 'A click sets the'), modeTabs, h('span', { class: 'spacer' }),
        floors ? h('div', { class: 'tabs' }, ...[['upper', 'Upper'], ['lower', 'Lower']].map(([k, l]) =>
          h('button', { class: pick.floor === k ? 'on' : '', onclick: () => { pick.floor = k; resetZoom(pick.view); radarBox.replaceChildren(pickRadar()); } }, l))) : null),
      zoomable(canvas, pick.view, redraw));
  }

  // Pictures: pasted, dropped, browsed or picked from the CS2 screenshots.
  const shots = h('div', { class: 'ut-edit-imgs' });
  const paintShots = () => shots.replaceChildren(...d.images.map((f, i) => h('div', { class: 'ut-edit-img' },
    h('img', { src: utImg(f) }),
    i === 0 ? h('span', { class: 'ut-cover-tag' }, 'Cover') : h('button', { class: 'ut-img-btn left', title: 'Make it the cover', onclick: () => { d.images.unshift(...d.images.splice(i, 1)); paintShots(); } }, '★'),
    h('button', { class: 'ut-img-btn', title: 'Remove', onclick: () => { d.images.splice(i, 1); paintShots(); } }, icon(ICONS.x)))),
  drop);
  const addFiles = async files => {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      const ext = f.type.split('/')[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg');
      const name = await guard(async () => api.utilityAddImage({ bytes: new Uint8Array(await f.arrayBuffer()), ext }));
      if (name) d.images.push(name);
    }
    paintShots();
  };
  const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', multiple: true, style: { display: 'none' }, onchange: e => addFiles([...e.target.files]) });
  const drop = h('button', { class: 'ut-drop', title: 'Paste with Ctrl+V, drop images here, or click to browse', onclick: () => fileInput.click() },
    icon(PLUS), h('span', {}, 'Paste, drop', h('br'), 'or browse'));
  const csShots = h('div', { class: 'ut-cs-shots' });
  const loadCsShots = async () => {
    csShots.replaceChildren(spinner(16));
    const list = await guard(() => api.utilityScreenshots()) || [];
    csShots.replaceChildren(...(list.length ? list.map(s => h('button', { class: 'ut-cs-shot', title: `${fmtDate(s.time)} · click to add`,
      onclick: async e => {
        const b = e.currentTarget; b.disabled = true;
        const name = await guard(() => api.utilityAddImage({ file: s.file }));
        if (name) { d.images.push(name); paintShots(); b.classList.add('added'); } else b.disabled = false;
      } }, h('img', { src: api.fileUrl(s.thumb), loading: 'lazy' }), h('span', {}, new Date(s.time).toLocaleString(UI_LOCALE, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }))))
      : [h('div', { class: 'muted-note' }, 'No CS2 screenshots found. In game, press F12 (Steam\'s screenshot key) to take one.')]));
  };
  const onPaste = e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    addFiles(files);
  };
  const onDrop = e => { e.preventDefault(); addFiles([...(e.dataTransfer?.files || [])]); };
  const onDragOver = e => e.preventDefault();
  document.addEventListener('paste', onPaste);
  const cleanup = () => document.removeEventListener('paste', onPaste);

  const name = h('input', { type: 'text', value: d.name, placeholder: 'e.g. Window smoke from T spawn', maxlength: 120, oninput: e => { d.name = e.target.value; } });
  const save = async () => {
    if (!d.name.trim()) { name.focus(); return toast('Give the lineup a name.', 'error'); }
    const it = await guard(() => api.utilitySave(d), isNew ? (state.view === 'utility' ? 'Lineup saved.' : 'Saved to Utility.') : 'Lineup updated.');
    if (!it) return;
    cleanup();
    closeModal();
    Object.assign(u, { map: it.map, sel: it.id });
    loadUtility(); // saving from a 2D replay stays there; the Utility page opens on this lineup
  };
  const m = modal(h('div', { class: 'ut-editor', ondrop: onDrop, ondragover: onDragOver },
    h('div', { class: 'ut-editor-head' }, h('h2', {}, isNew ? 'New lineup' : 'Edit lineup'),
      d.source && isNew ? h('span', { class: 'hint' }, `From ${d.source.player}'s throw — position, aim and technique are filled in.`) : null),
    h('div', { class: 'ut-editor-grid' },
      h('div', { class: 'ut-editor-form' },
        field('Name', name),
        h('div', { class: 'ut-field-row' },
          field('Map', select(d.map, [...new Set([d.map, ...knownMaps])].map(m => [m, mapName(m)]), v => { d.map = v; resetZoom(pick.view); radarBox.replaceChildren(pickRadar()); }, { seg: false, icon: pickMap, noun: 'maps' })),
          field('Side', seg([['T', 'T'], ['CT', 'CT'], ['both', 'Both']], 'side'))),
        field('Grenade', seg(UT_TYPES, 'type', () => radarBox.replaceChildren(pickRadar()))),
        field('Position', getpos, h('span', {}, 'In CS2, stand on the spot and aim, type ', h('kbd', {}, 'getpos_exact'), ' in the console and paste the line here. Or click the radar.')),
        posStatus,
        h('div', { class: 'ut-field-row' },
          field('Movement', select(d.move, UT_MOVES, v => { d.move = v; }, { seg: false, icon: () => pickSvg(PICK_ICONS.speed), noun: 'movements' })),
          field('Mouse', select(d.click, UT_CLICKS, v => { d.click = v; }, { seg: false, icon: () => pickSvg(PICK_ICONS.mouse) }))),
        field('Where to aim', h('input', { type: 'text', value: d.aim, maxlength: 500, placeholder: 'e.g. Crosshair on the left edge of the antenna, bottom of the cloud', oninput: e => { d.aim = e.target.value; } })),
        field('Notes', h('textarea', { rows: 3, maxlength: 4000, placeholder: 'Timing, what it blocks, who throws it…', oninput: e => { d.notes = e.target.value; } }, d.notes)),
        field('Pictures', h('div', {}, shots, fileInput), 'The spot you stand on and your crosshair are the two that help most. The first picture is the cover.'),
        h('details', { class: 'ut-cs-details', ontoggle: e => { if (e.target.open && !csShots.childElementCount) loadCsShots(); } },
          h('summary', {}, 'Add from your CS2 screenshots'), csShots)),
      radarBox),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => closeModal(cleanup) }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: save }, icon(ICONS.check), isNew ? 'Save lineup' : 'Save changes'))), { wide: true, onClose: cleanup });
  m.classList.add('ut-modal');
  paintPos();
  paintShots();
  radarBox.replaceChildren(pickRadar());
  if (isNew && !d.name) setTimeout(() => name.focus(), 50);
}

document.addEventListener('keydown', e => {
  if (e.target.closest('.cmp-menu, .pick-btn, .pick-seg')) return;
  if (state.view !== 'utility' || e.key !== 'Escape' || !$('#overlay').classList.contains('hidden')) return;
  if (state.ut.closeMenu?.() || !state.ut.sel) return;
  state.ut.sel = null;
  renderUtility();
});

// ---------- Highlights & recording ----------
// Clips in the library recorded from this highlight: same demo, round and point-of-view player.
// Clips made before demo ids were stored only know the demo's file name and the player's name.
function clipsOf(hl) {
  const d = state.demo, p = state.analysis?.player;
  if (!d || !p) return [];
  const base = d.path.split(/[\\/]/).pop();
  return (state.clips || []).filter(c => c.kind === 'clip' && c.round === hl.round
    && (c.demoId ? c.demoId === d.id : c.demo === base)
    && (c.steamid ? c.steamid === p.steamid : c.player === p.name));
}

function highlightCard(hl) {
  const sel = state.selected.has(hl.id);
  const done = clipsOf(hl);
  const clipped = done.length ? h('span', {
    class: 'tag clipped',
    title: `Already in your clips: ${done.map(c => c.file.split(/[\\/]/).pop()).join(', ')}. Recording it again makes a duplicate.`,
  }, icon(ICONS.check), done.length > 1 ? `Clipped ×${done.length}` : 'Already clipped') : null;
  return h('div', { class: `hl ${sel ? 'selected' : ''} ${done.length ? 'is-clipped' : ''}`, onclick: () => { sel ? state.selected.delete(hl.id) : state.selected.add(hl.id); renderDetail(); } },
    h('div', { class: 'check' }, icon(ICONS.check)),
    h('div', { class: 'round-box' }, h('div', { class: 'l' }, 'Round'), h('div', { class: 'n' }, hl.round), h('div', { class: 'l' }, sideTag(hl.side))),
    h('div', {},
      h('div', { class: 'hl-title' }, ...hl.tags.filter(t => t.type !== 'special' || !hl.kills.some(k => k.flags.includes(t.label))).map(t => h('span', { class: `tag ${t.type}`, title: tagTitle(t, hl.kills.length) }, tagLabel(t, hl.kills.length))), clipped), // a special already on its kill line is not repeated
      // Each kill as CS2's kill feed draws it (highlights.js killFeedParts): marks around the gun, then the victim.
      h('div', { class: 'kills' }, ...hl.kills.map(k => { const f = killFeedParts(k); return h('div', { class: 'kill' },
        ...f.before,
        h('span', { class: 'w', title: k.weapon }, k.code ? weaponIcon(k.code) : k.weapon),
        ...f.after,
        h('span', { class: 'v' }, k.victim),
      ); })),
    ),
    h('div', { class: 'hl-right' },
      h('div', { class: 'stars' }, stars(hl.score)),
      h('div', {}, `${Math.round(hl.duration)}s long`),
      hl.segments.length > 1 ? h('div', {}, `${hl.segments.length} cuts`) : null,
      h('div', {}, `starts ${fmtDur(hl.time)}`),
    ),
  );
}

function estimateSeconds(hls) {
  const t = state.settings.timing;
  // The cross-match Highlights list carries a count instead of the full segment data.
  // Fall back to one for lists loaded before the main process was updated.
  const segs = hls.reduce((n, x) => n + (x.segments?.length ?? x.segmentCount ?? 1), 0);
  const play = hls.reduce((n, x) => n + x.duration, 0);
  // CS2 start + demo load + ~1.3x game time (more if CS2 is minimized) + closing CS2.
  return t.startupWait + 40 + 15 + segs * 6 + play * 1.3 + hls.length * 4 + 20;
}

function actionBar() {
  const hls = (state.analysis?.highlights || []).filter(x => state.selected.has(x.id));
  const n = hls.length;
  const dup = hls.filter(x => clipsOf(x).length).length;
  return h('div', { class: 'action-bar' },
    h('div', { class: 'info' }, n ? h('span', {}, h('b', {}, `${n} highlight${n > 1 ? 's' : ''}`), ` selected · about ${Math.ceil(estimateSeconds(hls) / 60)} min to record`,
      dup ? h('span', { class: 'dup-warn' }, ` · ${dup} already clipped`) : null) : 'Select highlights to record'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn primary', disabled: !n || !!state.recording, onclick: () => confirmRecord(hls) }, icon(ICONS.rec), `Record ${n || ''} clip${n === 1 ? '' : 's'}`),
  );
}

// ---------- Recording ----------
function modal(content, { wide = false, onClose } = {}) {
  const ov = $('#overlay');
  const m = h('div', { class: `modal ${wide ? 'wide' : ''}` }, content);
  ov.replaceChildren(m);
  ov.classList.remove('hidden');
  ov.onclick = e => { if (e.target === ov && onClose !== false) closeModal(onClose); };
  return m;
}
function closeModal(cb) { $('#overlay').classList.add('hidden'); $('#overlay').replaceChildren(); if (typeof cb === 'function') cb(); }

// "Video size" window shown before recording clips or building a montage. kind: 'clip' | 'montage';
// clips: [{ label, seconds }] (each recorded clip gets the target) or ids (the montage as a whole gets it).
const SIZE_PRESETS = [50, 25, 10];
const SIZE_ICONS = Object.fromEntries(Object.entries({
  pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6"/>',
  undo: '<path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
}).map(([k, svg]) => [k, `<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${svg}</g>`]));
function sizeDialog({ kind, title, clips = [], ids, goLabel, goIcon, onBack, onGo }) {
  let mb = state.settings.videoSize?.[kind] || 0;
  let isCustom = mb > 0 && !SIZE_PRESETS.includes(mb);
  const custom = h('input', { type: 'number', min: 1, max: 4000, step: 1, placeholder: 'MB', class: 'size-custom',
    value: isCustom ? mb : '',
    oninput: e => { const v = Math.round(+e.target.value); if (v >= 1) { mb = v; refresh(); } } });
  const customWrap = h('span', { class: 'size-custom-wrap', style: { '--c': '#8da2c0' } }, custom, ' MB');
  // Built once (refresh only flips classes) so the custom field keeps focus while typing.
  const tone = v => !v ? '#5fd38d' : v >= 50 ? '#e8c547' : v >= 25 ? '#f0a64a' : '#ff6b7a';
  const pick = (v, label) => h('button', { class: 'chip-toggle', style: { '--c': tone(v) }, onclick: () => { mb = v; isCustom = false; refresh(); } }, label);
  const presets = [[0, pick(0, 'Best quality')], ...SIZE_PRESETS.map(v => [v, pick(v, `${v} MB`)])];
  const customBtn = h('button', { class: 'chip-toggle', style: { '--c': '#8da2c0' }, onclick: () => {
    isCustom = true;
    mb = Math.round(+custom.value) || mb || 75;
    custom.value = mb;
    refresh();
    custom.focus();
    custom.select();
  } }, 'Custom');
  const chips = h('div', { class: 'chips size-chips' }, ...presets.map(p => p[1]), customBtn, customWrap);
  const out = h('div', { class: 'size-plan' });
  const fmtRate = k => k >= 1000 ? `${(k / 1000).toFixed(1)} Mbps` : `${k} kbps`;
  const fmtSize = bytes => { const mb = bytes / 1048576; return mb.toFixed(mb < 10 ? 1 : 0); };
  let seq = 0, timer;
  const overrides = clips.map(() => null);
  const snapshot = () => overrides.map(v => v ? { ...v } : null);
  const rows = kind === 'clip' ? clips.map((c, i) => {
    const set = (key, value, delay = 0) => {
      const v = { ...overrides[i] };
      if (value === undefined) delete v[key]; else v[key] = value;
      if (key === 'videoKbps') { delete v.mb; size.value = ''; }
      if (key === 'mb') { delete v.videoKbps; rate.value = ''; }
      overrides[i] = Object.keys(v).length ? v : null;
      mark();
      // Invalidate in-flight plans immediately, including during the debounce.
      ++seq;
      clearTimeout(timer);
      if (delay) timer = setTimeout(refresh, delay); else refresh();
    };
    // The app's rounded menu, its button laid invisibly over the whole field so all of it is the hit box.
    const picker = (key, name, suffix) => {
      const shown = h('span', { class: 'size-field-v' }), hit = h('span', { class: 'size-field-hit' });
      let value = '', items = [{ value: '', label: 'Auto' }], drawn = '';
      const draw = () => {
        const sig = `${value}|${items.map(o => o.label).join(',')}`;
        if (sig === drawn) return; // keeps an open menu alive while other rows re-plan
        drawn = sig;
        shown.textContent = items.find(o => o.value === value)?.label || items[0].label;
        const had = hit.contains(document.activeElement);
        const btn = cmpMenu({ value, items, cls: 'size-pick', noun: name.toLowerCase(), onpick: v => { value = v; draw(); set(key, +v || undefined); } });
        btn.setAttribute('aria-label', `${name}: ${shown.textContent}`);
        hit.replaceChildren(btn);
        if (had) btn.focus({ preventScroll: true });
      };
      draw();
      return { shown, hit, get value() { return value; }, set value(v) { value = String(v); draw(); },
        options(values, auto) {
          items = [{ value: '', label: `Auto (${auto}${suffix})` }, ...values.map(v => ({ value: String(v), label: `${v}${suffix}` }))];
          if (!items.some(o => o.value === value)) value = '';
          draw();
        } };
    };
    const height = picker('height', 'Resolution', 'p'), fps = picker('fps', 'Frame rate', ' fps');
    const rate = h('input', { type: 'number', min: 0.1, step: 0.1, 'aria-label': 'Bitrate in Mbps', placeholder: 'Auto',
      oninput: e => set('videoKbps', Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber > 0 ? Math.round(e.target.valueAsNumber * 1000) : undefined, 250) });
    const size = h('input', { type: 'number', min: 0, max: 4000, step: 1, 'aria-label': 'Size in MB', title: 'Empty follows global size; 0 = best quality', placeholder: 'Global',
      oninput: e => set('mb', Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber >= 0 ? e.target.valueAsNumber : undefined, 250) });
    const reset = h('button', { class: 'icon-btn size-reset hidden', title: 'Reset clip to auto', 'aria-label': `Reset ${c.label} to auto`, onclick: () => {
      overrides[i] = null;
      height.value = fps.value = rate.value = size.value = '';
      mark();
      refresh();
    } }, icon(SIZE_ICONS.undo));
    const sz = h('span', { class: 'sz' }), quality = h('span', { class: 'q' });
    const field = (ic, label, control, tail) => h(control.hit ? 'div' : 'label', { class: `size-field ${control.hit ? 'is-pick' : ''}` },
      h('span', { class: 'size-field-ic' }, icon(ic)),
      h('span', { class: 'size-field-body' }, h('span', { class: 'size-field-l' }, label), control.shown || control),
      h('span', { class: 'size-field-x' }, tail || icon(SIZE_ICONS.chevron)), control.hit || null);
    const fields = { height: field(PICK_ICONS.monitor, 'Resolution', height), fps: field(PICK_ICONS.speed, 'Frame rate', fps),
      videoKbps: field(SIZE_ICONS.pulse, 'Bitrate', rate, 'Mbps'), mb: field(SIZE_ICONS.file, 'Size', size, 'MB') };
    const mark = () => {
      for (const [k, f] of Object.entries(fields)) f.classList.toggle('set', overrides[i]?.[k] !== undefined);
      reset.classList.toggle('hidden', !overrides[i]);
    };
    const el = h('div', { class: 'size-row size-clip-row' },
      h('div', { class: 'size-card-head' },
        h('span', { class: 'size-card-ic' }, icon(ICONS.film)),
        h('span', { class: 't', title: c.label }, c.label),
        h('span', { class: 'size-card-dur' }, icon(PICK_ICONS.clock), `${Math.round(c.seconds)} s`),
        sz, quality, reset),
      h('div', { class: 'size-fields' }, ...Object.values(fields)));
    return { el, update: p => {
      el.className = `size-row size-clip-row q-${p.quality}`;
      const src = p.src || state.settings.hlae || {};
      height.options([2160, 1440, 1080, 720, 540, 480, 360].filter(v => v <= src.height), p.height);
      fps.options([240, 144, 120, 60, 30].filter(v => v <= src.fps), p.fps);
      rate.placeholder = `Auto (${(p.videoKbps / 1000).toFixed(1)})`;
      size.placeholder = `Global (~${fmtSize(p.bytes)})`;
      sz.textContent = `~${fmtSize(p.bytes)} MB`;
      quality.textContent = p.quality === 'low' ? 'low quality — pick a bigger size' : `${p.quality} quality`;
    } };
  }) : [];
  out.append(...rows.map(r => r.el));
  async function refresh() {
    clearTimeout(timer);
    presets.forEach(([v, b]) => b.classList.toggle('on', !isCustom && mb === v));
    customBtn.classList.toggle('on', isCustom);
    customWrap.classList.toggle('hidden', !isCustom);
    const n = ++seq;
    const plans = await guard(() => api.sizePlan({ mb, ids, seconds: clips.map(c => c.seconds), ...(kind === 'clip' ? { overrides: snapshot() } : {}) }));
    if (n !== seq || !plans) return;
    if (kind === 'clip') {
      rows.forEach((r, i) => { if (plans[i]) r.update(plans[i].kept ? { ...plans[i], quality: 'best', estimated: true } : plans[i]); });
      return;
    }
    const line = (p, label) => {
      if (p.kept) p = { ...p, quality: 'best', estimated: true };
      return h('div', { class: `size-row q-${p.quality}` },
        label ? h('span', { class: 't' }, label) : null,
        h('span', {}, `${p.width}×${p.height} · ${p.fps} fps · ${p.estimated ? '~' : ''}${fmtRate(p.videoKbps)}`),
        h('span', { class: 'sz' }, `~${fmtSize(p.bytes)} MB`),
        h('span', { class: 'q' }, p.quality === 'low' ? 'low quality — pick a bigger size' : `${p.quality} quality`));
    };
    out.replaceChildren(line(plans[0], `${fmtDur(plans[0].seconds)} montage`));
  }
  const dialog = modal([
    h('h2', {}, title),
    chips, out,
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => onBack ? onBack() : closeModal() }, onBack ? 'Back' : 'Cancel'),
      h('button', { class: 'btn primary', onclick: () => {
        if ((state.settings.videoSize?.[kind] || 0) !== mb) save({ videoSize: { [kind]: mb } });
        clearTimeout(timer);
        onGo(mb, kind === 'clip' ? snapshot() : undefined);
      } }, goIcon ? icon(goIcon) : null, goLabel),
    ),
  ]);
  if (kind === 'clip') dialog.classList.add('size-dialog');
  refresh();
}

function confirmRecord(hls, context = {}) {
  const mins = Math.ceil((estimateSeconds(hls) + Math.max(0, (context.demoCount || 1) - 1) * 40) / 60);
  const steps = [
    h('li', {}, 'CS2 opens ', h('b', {}, 'in a window through HLAE'), '. ', h('b', {}, 'Keep using your PC'), ': put other windows over it or minimize it (it renders a bit slower when minimized).'),
    state.env.cs2Running ? h('li', {}, h('b', {}, 'Close your running CS2 first'), ' — the recording session needs its own CS2.') : null,
    h('li', {}, 'CS2 runs with ', h('code', {}, '-insecure'), ' (no VAC servers) and ', h('b', {}, 'is closed automatically'), ' when done. Never join matches from that session.'),
    h('li', {}, 'Clips are saved to ', h('code', {}, state.env.outputDir)),
  ];
  const dup = hls.filter(x => context.isClipped ? context.isClipped(x) : clipsOf(x).length);
  const fresh = hls.filter(x => !dup.includes(x));
  modal([
    h('h2', {}, `Record ${hls.length} clip${hls.length > 1 ? 's' : ''}?`),
    h('p', {}, `CS2 will play the demo in the background and HLAE will record each highlight frame by frame. This takes about ${mins} minute${mins > 1 ? 's' : ''}.`),
    dup.length ? h('div', { class: 'warn-box' }, h('b', {}, `${dup.length === hls.length ? (dup.length > 1 ? 'All of these were' : 'This one was') : `${dup.length} of these ${dup.length > 1 ? 'were' : 'was'}`} already clipped`),
      ` (round${dup.length > 1 ? 's' : ''} ${dup.map(x => x.round).join(', ')}). Recording ${dup.length > 1 ? 'them' : 'it'} again makes duplicates.`) : null,
    h('ul', { class: 'steps' }, ...steps),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
      dup.length && fresh.length ? h('button', { class: 'btn', onclick: () => pickRecordSize(hls, fresh, context) }, `Skip clipped · record ${fresh.length}`) : null,
      h('button', { class: 'btn primary', onclick: () => pickRecordSize(hls, hls, context) }, dup.length ? `Record all ${hls.length}` : 'Next'),
    ),
  ]);
}

function pickRecordSize(all, hls, context = {}) {
  sizeDialog({
    kind: 'clip', title: `Video size · ${hls.length} clip${hls.length > 1 ? 's' : ''}`,
    clips: hls.map(x => ({ label: `R${x.round} ${x.title}`, seconds: x.duration })),
    goLabel: 'Start recording', goIcon: ICONS.rec, onBack: () => confirmRecord(all, context), onGo: (mb, overrides) => startRecord(hls, mb, context, overrides),
  });
}

async function startRecord(hls, mb = state.settings.videoSize?.clip || 0, context = {}, overrides = []) {
  if (state.recording || state.recordStarting) return;
  const items = context.itemsFor ? context.itemsFor(hls) : hls.map(x => ({ demoPath: state.demo.path, highlightId: x.id }));
  items.forEach((item, i) => { if (overrides[i]) item.video = { ...overrides[i] }; });
  const steamid = context.itemsFor ? undefined : state.analysis.player?.steamid;
  state.recordStarting = true;
  try {
    const r = await api.record(items, steamid, { mb });
    state.recording = { total: r.count, log: [] };
    context.onStarted?.(hls);
    renderRecording({ state: 'running', step: 'Starting…', progress: 0 });
  } catch (e) {
    const hlaeMissing = e.message.includes('HLAE_MISSING:');
    const msg = e.message.replace(/^.*HLAE_MISSING:\s*/, '');
    const status = h('div', { class: 'hint' });
    const install = hlaeMissing ? h('button', { class: 'btn primary', onclick: async ev => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      status.textContent = 'Downloading the latest HLAE from advancedfx (GitHub)…';
      try {
        const r = await api.hlaeUpdate();
        toast(`HLAE ${r.version} installed`, 'ok');
        await refreshEnv();
        closeModal();
        startRecord(hls, mb, context, overrides);
      } catch (err) { status.textContent = '✗ ' + err.message; btn.disabled = false; }
    } }, 'Install HLAE') : null;
    modal([h('h2', {}, 'Could not start'), h('div', { class: 'err-box' }, msg), status,
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => closeModal() }, 'Close'), install)]);
  } finally { state.recordStarting = false; }
}

function renderRecording(u) {
  const r = state.recording || { log: [] };
  if (u.log) r.log.push(u.log);
  if (u.step) r.step = u.step;
  if (u.progress !== undefined) r.progress = u.progress;
  if (u.state) r.state = u.state;
  if (u.error) r.error = u.error;
  state.recording = r;
  const done = ['done', 'error', 'cancelled'].includes(r.state);
  modal([
    h('h2', {}, r.state === 'done' ? 'Clips ready 🎬' : r.state === 'error' ? 'Recording failed' : r.state === 'cancelled' ? 'Recording cancelled' : 'Recording highlights…'),
    h('div', { class: 'step' }, r.step || ''),
    h('div', { class: `progress ${r.state === 'running' && !r.progress ? 'indet' : ''}` }, h('div', { style: { width: `${Math.round((r.progress || 0) * 100)}%` } })),
    r.state === 'running' ? h('div', { class: 'info-box' }, 'Recording in the background — keep using your PC. CS2 can stay behind other windows or minimized.') : null,
    r.error ? h('div', { class: 'err-box' }, r.error) : null,
    r.log.length ? h('div', { class: 'log' }, ...r.log.map(l => h('div', {}, l))) : null,
    h('div', { class: 'actions' },
      done
        ? [h('button', { class: 'btn', onclick: () => { state.recording = null; closeModal(); if (state.view === 'highlights') renderHighlights(false); else renderDetail(); } }, 'Close'),
          r.state === 'done' ? h('button', { class: 'btn primary', onclick: () => { state.recording = null; closeModal(); showView('clips'); } }, icon(ICONS.film), 'View clips') : null]
        : h('button', { class: 'btn danger', onclick: () => api.cancelRecord() }, 'Cancel'),
    ),
  ], { onClose: false });
  if (done) { refreshEnv(); loadClipCount().then(() => { if (state.view === 'matches' && state.demo) renderDetail(); }); }
}
api.onRecord(u => renderRecording(u));

// ---------- Clips ----------
async function loadClipCount() {
  state.clips = await guard(() => api.listClips()) || [];
  $('#clipCount').textContent = state.clips.length || '';
  if (state.view === 'highlights') renderHighlights(false); // "Not clipped yet" changes as clips finish
}
async function loadClips() { await loadClipCount(); renderClips(); }

// Buy-menu codes map to the display names stored in clip records.
const CLIP_WEAPON_NAMES = {
  taser: ['Zeus'], hkp2000: ['P2000'], usp_silencer: ['USP-S'], m4a1_silencer: ['M4A1-S'], m4a1: ['M4A4'],
  cz75a: ['CZ75'], deagle: ['Deagle'], revolver: ['R8'], mp5sd: ['MP5-SD'], ssg08: ['Scout'], awp: ['AWP'],
  ak47: ['AK-47'], galilar: ['Galil'], famas: ['FAMAS'], aug: ['AUG'], sg556: ['SG 553'], glock: ['Glock'],
  p250: ['P250'], fiveseven: ['Five-SeveN'], tec9: ['Tec-9'], elite: ['Dualies'], mac10: ['MAC-10'], mp9: ['MP9'],
  mp7: ['MP7'], ump45: ['UMP-45'], p90: ['P90'], bizon: ['PP-Bizon'], nova: ['Nova'], xm1014: ['XM1014'],
  mag7: ['MAG-7'], sawedoff: ['Sawed-Off'], m249: ['M249'], negev: ['Negev'], g3sg1: ['G3SG1'], scar20: ['SCAR-20'],
  hegrenade: ['HE'], knife: ['Knife'], inferno: ['Molotov', 'Incendiary'],
};

const HEAT_WEAPON_NAMES = new Map(Object.entries(CLIP_WEAPON_NAMES).flatMap(([code, names]) => [code, ...names].map(name => [name.toLowerCase(), code])));

// The weapon a clip is "about": the one with the most kills (older clips only know the weapon list).
function mainWeapon(c) {
  const kills = c.killWeapons?.length ? c.killWeapons : c.weapons || [];
  if (!kills.length) return null;
  const count = {};
  for (const w of kills) count[w] = (count[w] || 0) + 1;
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
}

function clipTime(c) {
  for (const value of [c.createdAt, c.matchDate]) {
    const ms = value ? new Date(value).getTime() : 0;
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

// Star rating 1-5, the same scale stars() draws. Montages have no rating of their own.
const clipStars = c => (c.kind === 'montage' || !Number.isFinite(c.score) ? 0 : clamp(Math.round(c.score / 25), 1, 5));

function clipDayLabel(day, now = new Date()) {
  if (!day) return 'Unknown date';
  // Calendar-day distances stay correct across daylight saving changes.
  const dayNumber = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
  const date = new Date(day), age = dayNumber(now) - dayNumber(date);
  const label = age === 0 ? 'Today' : age === 1 ? 'Yesterday'
    : age > 1 && age < 7 ? date.toLocaleDateString(UI_LOCALE, { weekday: 'long', day: 'numeric', month: 'short' })
      : date.toLocaleDateString(UI_LOCALE, { weekday: 'long', day: 'numeric', month: 'long', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function renderClips() {
  const view = $('#view-clips');
  const picked = state.clipWeapons ||= new Set();
  const sf = state.starFilter || 0;
  let items = state.clips.filter(c => state.clipFilter === 'all' || c.kind === state.clipFilter);
  const counts = new Map();
  for (const [code, names] of Object.entries(CLIP_WEAPON_NAMES)) {
    counts.set(code, items.filter(c => names.some(name => (c.weapons || []).includes(name))).length);
  }
  const names = new Set([...picked].flatMap(code => CLIP_WEAPON_NAMES[code] || []));
  if (picked.size) items = items.filter(c => (c.weapons || []).some(w => names.has(w)));
  // Counted before the star filter so each star can say how many clips it would show.
  const perStar = [0, 0, 0, 0, 0, 0];
  for (const c of items) perStar[clipStars(c)]++;
  if (sf) items = items.filter(c => clipStars(c) === sf);
  items.sort((a, b) => clipTime(b) - clipTime(a));

  const weaponsBtn = weaponBuyButton(picked, () => weaponBuyMenu({
    picked, counts, unit: 'clip',
    subtitle: 'Shows clips with a kill from any picked weapon', onDone: renderClips,
  }));
  // Click a star for the clips rated exactly that many stars; click it again to show them all.
  const starPicker = h('div', { class: `clip-stars-pick ${sf ? 'set' : ''}` }, ...[5, 4, 3, 2, 1].map(n =>
    h('button', { class: n <= sf ? 'on' : '', title: sf === n ? 'Show all ratings' : `${n}-star clips (${perStar[n]})`,
      onclick: () => { state.starFilter = sf === n ? 0 : n; renderClips(); } }, '★')));
  const starGroup = h('div', { class: 'clip-rating' }, h('span', { class: 'clip-rating-k' }, sf ? `Only ${sf}★` : 'Filter by rating'), starPicker);

  const head = h('div', { class: 'page-head' },
    h('div', { class: 'clips-heading' }, h('h2', {}, 'Clips'),
      h('span', { class: 'clips-stats' }, `${items.length} clip${items.length === 1 ? '' : 's'} · ${fmtDur(items.reduce((s, c) => s + (c.duration || 0), 0))}`)),
    h('div', { class: 'tabs' }, ...[['all', 'All'], ['clip', 'Clips'], ['montage', 'Montages'], ['share', 'Shared']].map(([k, l]) =>
      h('button', { class: state.clipFilter === k ? 'on' : '', onclick: () => { state.clipFilter = k; renderClips(); } }, l))),
    weaponsBtn, starGroup,
    h('span', { class: 'spacer' }),
    galleryHeadButton(),
    h('button', { class: 'btn clips-folder', title: 'Open folder', onclick: () => api.open(state.env.outputDir) }, icon(ICONS.folder), h('span', {}, 'Open folder')),
  );

  // One section per day the clips were made, newest first.
  let body;
  if (!items.length) {
    body = h('div', { class: 'empty' }, icon(ICONS.film, 'class="big"'),
      h('h2', {}, state.clips.length ? 'No clips match' : 'No clips yet'),
      h('div', {}, state.clips.length ? (sf ? `No ${sf}-star clips here. Click the star again to show them all.` : 'Try another weapon filter.') : 'Record highlights from a match’s Highlights & clips tab and they will show up here.'));
  } else {
    const groups = new Map();
    for (const c of items) {
      const ms = clipTime(c), d = new Date(ms);
      const key = ms ? new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() : 0;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    const now = new Date();
    body = h('div', {}, ...[...groups].sort(([a], [b]) => b - a).map(([day, list]) => {
      const clips = list.filter(c => c.kind === 'clip');
      const selected = clips.length > 0 && clips.every(c => state.montageSel.includes(c.id));
      const maps = [...new Set(list.flatMap(c => (c.map || '').split(',').map(m => m.trim()).filter(Boolean)))];
      return h('section', { class: 'clip-day' },
        h('div', { class: 'clip-day-head' },
          h('h3', {}, clipDayLabel(day, now)),
          h('span', { class: 'clips-stats' }, `${list.length} clip${list.length === 1 ? '' : 's'} · ${fmtDur(list.reduce((s, c) => s + (c.duration || 0), 0))}`),
          ...maps.map(m => h('span', { class: 'clip-day-map' }, mapEmblem(m, 'clip-emblem'), mapName(m))),
          h('span', { class: 'clip-day-rule' }),
          clips.length ? h('button', { class: 'link-btn clip-day-select', onclick: () => {
            const ids = new Set(clips.map(c => c.id));
            if (selected) state.montageSel = state.montageSel.filter(id => !ids.has(id));
            else for (const c of [...clips].sort((a, b) => clipTime(a) - clipTime(b))) if (!state.montageSel.includes(c.id)) state.montageSel.push(c.id);
            renderClips();
          } }, selected ? 'Deselect day' : 'Select day') : null),
        h('div', { class: 'grid' }, ...list.map(clipCard)));
    }));
  }
  const hint = state.clips.some(c => c.kind === 'clip') ? h('div', { class: 'clips-hint' }, 'Click clips to select them for a montage · joined in the order you click them') : null;
  view.replaceChildren(h('div', { class: `page clips-page ${state.montageSel.length ? 'has-montage' : ''}` }, head, hint, body), montageBar());
}

function clipCard(c) {
  const order = state.montageSel.indexOf(c.id);
  const thumbStyle = c.thumb ? { backgroundImage: `url("${api.fileUrl(c.thumb)}")` } : {};
  const thumb = h('div', { class: `thumb ${c.thumb ? '' : 'clip-placeholder'}`, style: thumbStyle },
    !c.thumb ? h('div', { class: 'clip-placeholder-icon' }, icon(ICONS.film)) : null,
    order >= 0 ? h('div', { class: 'order' }, order + 1) : null,
    c.kind === 'montage' ? h('div', { class: 'kind' }, 'MONTAGE') : null,
    c.kind === 'share' ? h('div', { class: 'kind' }, shareBadge(c)) : null,
    galleryBadge(c),
    h('div', { class: 'dur' }, fmtDur(c.duration || 0)));
  const ms = clipTime(c), rating = clipStars(c);
  const main = mainWeapon(c);
  const weapons = [...new Set([main, ...(c.weapons || [])].filter(Boolean))];
  let video = null;
  const card = h('div', {
    class: `clip ${order >= 0 ? 'selected' : ''}`,
    style: { '--clip-map': mapColor(c.map) },
    onclick: () => {
      if (c.kind !== 'clip') return playClip(c);
      const i = state.montageSel.indexOf(c.id);
      i >= 0 ? state.montageSel.splice(i, 1) : state.montageSel.push(c.id);
      renderClips();
    },
    onmouseenter: () => { video = h('video', { src: api.fileUrl(c.file), muted: true, autoplay: true, loop: true }); video.muted = true; thumb.prepend(video); },
    onmouseleave: () => { video?.remove(); video = null; },
  },
  thumb,
  h('div', { class: 'clip-actions' },
    h('button', { title: 'Play', onclick: e => { e.stopPropagation(); playClip(c); } }, icon(ICONS.play)),
    c.kind !== 'share' ? h('button', { title: 'Export for sharing: vertical, slow motion, kill feed, music', onclick: e => { e.stopPropagation(); shareDialog(c); } }, icon(SHARE_ICON)) : null,
    galleryAction(c),
    h('button', { title: 'Show in folder', onclick: e => { e.stopPropagation(); api.reveal(c.file); } }, icon(ICONS.folder)),
    h('button', { title: 'Delete (to Recycle Bin)', onclick: e => { e.stopPropagation(); deleteClip(c); } }, icon(ICONS.trash)),
  ),
  h('div', { class: 'clip-body' },
    h('div', { class: 'clip-top' },
      h('div', { class: 'clip-title', title: c.title }, c.title),
      rating ? h('span', { class: 'clip-score', title: `Score ${Math.round(c.score)}` }, ...starRow(rating)) : null),
    h('div', { class: 'clip-meta' },
      c.kind === 'clip' && c.map ? mapEmblem(c.map, 'clip-emblem') : null,
      h('span', {}, c.kind === 'share' ? shareBadge(c) : c.kind === 'montage' ? `${c.tags?.[0] || 'Montage'} · ${(c.map || '').split(',').map(m => mapName(m.trim())).join(', ')}` : `${mapName(c.map)} · Round ${c.round ?? '?'}`),
      ms ? h('time', { datetime: new Date(ms).toISOString(), title: fmtDate(ms) }, new Date(ms).toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit' })) : null),
    c.kind === 'clip' && weapons.length ? h('div', { class: 'clip-weapons' }, ...weapons.map((w, i) => h('span', { class: i ? '' : 'main' }, w))) : null,
  ));
  return card;
}

function playClip(c) {
  modal([
    h('video', { src: api.fileUrl(c.file), controls: true, autoplay: true }),
    h('div', { class: 'video-foot' },
      h('div', { class: 't' }, c.title),
      c.kind !== 'share' ? h('button', { class: 'btn', onclick: () => shareDialog(c) }, icon(SHARE_ICON), 'Export for sharing') : null,
      galleryPlayButton(c),
      h('button', { class: 'btn', onclick: () => api.reveal(c.file) }, icon(ICONS.folder), 'Show in folder'),
      h('button', { class: 'btn', onclick: () => closeModal() }, 'Close'),
    ),
  ], { wide: true });
}

function deleteClip(c) {
  modal([
    h('h2', {}, 'Delete this clip?'),
    h('p', {}, `"${c.title}" will be moved to the Recycle Bin.`),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: async () => {
        closeModal();
        await guard(() => api.deleteClip(c.id));
        state.montageSel = state.montageSel.filter(id => id !== c.id);
        loadClips();
      } }, 'Delete'),
    ),
  ]);
}

function montageBar() {
  const n = state.montageSel.length;
  const total = state.montageSel.reduce((s, id) => s + (state.clips.find(c => c.id === id)?.duration || 0), 0);
  const name = h('input', { type: 'text', placeholder: 'Montage name (optional)' });
  return h('div', { class: `montage-bar ${n ? 'show' : ''}` },
    h('div', { class: 'info' }, h('b', { class: 'montage-count' }, n), h('span', {}, `clip${n === 1 ? '' : 's'} selected`), h('span', { class: 'clips-stats' }, fmtDur(total))),
    h('button', { class: 'link-btn', onclick: () => { state.montageSel = []; renderClips(); } }, 'Clear'),
    h('span', { style: { flex: 1 } }),
    name,
    h('button', { class: 'btn primary', disabled: n < 2, onclick: () => pickMontageSize(name.value.trim()) }, icon(ICONS.film), 'Create montage'),
  );
}

function pickMontageSize(name) {
  sizeDialog({
    kind: 'montage', title: 'Video size · montage', ids: [...state.montageSel],
    goLabel: 'Build montage', goIcon: ICONS.film, onGo: mb => makeMontage(name, mb),
  });
}

async function makeMontage(name, mb = 0) {
  const ids = [...state.montageSel];
  const progress = h('div', {});
  modal([h('h2', {}, 'Building montage…'), h('div', { class: 'progress' }, progress), h('p', {}, mb ? `Joining clips with ffmpeg and fitting them into ${mb} MB (may take a second pass).` : 'Joining clips with ffmpeg.')], { onClose: false });
  const off = api.onMontage(u => { if (u.progress !== undefined) progress.style.width = `${Math.round(u.progress * 100)}%`; });
  try {
    const item = await api.montage(ids, name, { mb });
    state.montageSel = [];
    closeModal();
    await loadClips();
    playClip(item);
  } catch (e) {
    modal([h('h2', {}, 'Montage failed'), h('div', { class: 'err-box' }, e.message), h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => closeModal() }, 'Close'))]);
  } finally { off(); }
}

// ---------- Settings ----------
async function save(patch, reanalyze = false) {
  state.settings = await guard(() => api.setSettings(patch)) || state.settings;
  if (reanalyze) {
    state.demos.forEach(d => { d.summary = null; d.failed = false; });
    loadDemos();
    if (state.demo) openDemo(state.demo, state.analysis?.player?.steamid);
  }
}

function row(label, ctl, hint) {
  return h('div', { class: 'row' }, h('label', {}, label), h('div', { class: 'ctl' }, ctl, hint ? h('div', { class: 'hint' }, hint) : null));
}
function num(value, onchange, { min = 0, max = 999, step = 1 } = {}) {
  return h('input', { type: 'number', value, min, max, step, onchange: e => onchange(Number(e.target.value)) });
}
function text(value, onchange, attrs = {}) { return h('input', { type: 'text', value: value ?? '', ...attrs, onchange: e => onchange(e.target.value.trim()) }); }
function toggle(label, on, onchange, title) {
  return h('button', { class: `chip-toggle ${on ? 'on' : ''}`, title, onclick: e => { on = !on; e.currentTarget.classList.toggle('on', on); onchange(on); } }, label);
}
// Shared icons and pickers; long lists use the body-portal menu from review.js.
const PICK_ICONS = Object.fromEntries(Object.entries({
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  sort: '<path d="M4 6h16M4 12h11M4 18h6m8-8v11m-3-3 3 3 3-3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18m-14 4h3m4 0h3"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M15 8H10a2 2 0 0 0 0 4h4a2 2 0 0 1 0 4H9m3-10v12"/>',
  sticker: '<path d="M21 12V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7l9-9Zm-9 9v-7a2 2 0 0 1 2-2h7"/>',
  speed: '<path d="M4 17a9 9 0 1 1 16 0M12 13l5-6M6 13h1m10 0h1M8 7l1 1"/><circle cx="12" cy="13" r="2"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16m10-16v16M3 9h4m-4 6h4m10-6h4m-4 6h4"/>',
  monitor: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-4 0h8"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 9h6v6H9zM9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M3 6h1m-1 6h1m-1 6h1"/>',
  hash: '<path d="M10 3 8 21M16 3l-2 18M4 8h17M3 16h17"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v3m1-16a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v3"/>',
  swords: '<path d="m4 3 3 1 13 15m-4 1 5-5M3 4l1 3 15 13M20 3l-3 1-5 6M21 4l-1 3-6 5M3 15l6 6m-5-1 5-5"/>',
  flag: '<path d="M5 22V3m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0"/>',
  timer: '<circle cx="12" cy="14" r="8"/><path d="M9 2h6m-3 0v4m0 4v5m6-9 2-2"/>',
  trophy: '<path d="M7 3h10v6a5 5 0 0 1-10 0Zm0 2H3v3a4 4 0 0 0 5 4m9-7h4v3a4 4 0 0 1-5 4m-4 2v7m-4 0h8"/>',
  repeat: '<path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/>',
  map: '<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2Zm6-2v16m6-14v16"/>',
  mouse: '<rect x="6" y="2" width="12" height="20" rx="6"/><path d="M12 2v8M6 10h12"/>',
}).map(([k, svg]) => [k, `<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${svg}</g>`]));
function pickSvg(svg) { return h('span', { class: 'pick-ic', 'aria-hidden': 'true' }, icon(svg)); }
function sideIcon(side) {
  if (side === 'both' || side === 'all') return h('span', { class: 'pick-sides', 'aria-hidden': 'true' }, sideIcon('T'), sideIcon('CT'));
  return h('img', { class: 'pick-side', src: `img/team-${String(side).toLowerCase()}.png`, alt: '', 'aria-hidden': 'true' });
}
// A team side shown as its icon (never as "T"/"CT" text); the name is in the tooltip.
function sideTag(side, ...text) {
  return h('span', { class: `side-tag side-${side}`, title: side === 'T' ? 'Terrorist side' : 'Counter-Terrorist side' }, ...text, sideIcon(side));
}
function pickMap(m) { return !m || m === 'all' ? pickSvg(PICK_ICONS.map) : mapEmblem(m, 'pick-emblem'); }
function pickWeapon(code) { return code === 'all' ? pickSvg(PICK_ICONS.grid) : h('span', { class: 'pick-wpn', 'aria-hidden': 'true' }, weaponIcon(code)); }
function select(value, options, onchange, opts = {}) {
  const same = (a, b) => String(a) === String(b);
  const seg = opts.seg === true || (opts.seg !== false && options.length <= 4 && options.every(([, l]) => String(l).length <= 18));
  // Segments show an icon only when each option has its own; the same glyph on every option says nothing
  const image = ([v, , factory]) => factory ? factory() : opts.icon === false ? null : opts.icon ? opts.icon(v) : seg ? null : pickSvg(PICK_ICONS.grid);
  const prefix = () => opts.label ? h('span', { class: 'pick-prefix' }, opts.label) : null;
  if (seg) {
    const root = h('div', { class: `tabs pick-seg ${opts.cls || ''}`, title: opts.title, role: 'group', 'aria-label': opts.label || opts.title });
    const buttons = options.map(o => h('button', { type: 'button', class: `${same(o[0], value) ? 'on' : ''} ${['T', 'CT'].includes(o[0]) ? 'side-' + o[0] : ''}`,
      'aria-pressed': String(same(o[0], value)), ...(opts.iconOnly ? { title: o[1], 'aria-label': o[1] } : {}), onclick: () => {
        buttons.forEach((b, i) => { const on = same(options[i][0], o[0]); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
        onchange(o[0]);
      } }, image(o), opts.iconOnly ? null : h('span', { class: 'pick-label' }, o[1])));
    root.append(...[prefix(), ...buttons].filter(Boolean));
    return root;
  }
  const items = options.map(o => ({ value: String(o[0]), label: String(o[1]), icon: () => image(o) }));
  const build = current => {
    const btn = cmpMenu({ value: String(current), items, search: opts.search ?? options.length > 10, noun: opts.noun || 'options', right: opts.right,
      cls: `pick-btn ${opts.cls || ''}`, onpick: v => {
        const next = build(v), focused = document.activeElement === btn;
        btn.replaceWith(next);
        if (focused) next.focus({ preventScroll: true });
        onchange(options.find(o => same(o[0], v))[0]);
      } });
    if (opts.label) btn.prepend(prefix());
    if (opts.title) btn.title = opts.title;
    return btn;
  };
  return build(value);
}

// ---------- HLAE updates ----------
state.hlaeUpdate = null; // { installed, latest, updateAvailable, ... } once checked

function hlaeUpdateCtl() {
  const u = state.hlaeUpdate;
  const status = h('span', { class: 'hint' },
    !u ? 'Not checked yet' : u.updateAvailable ? `HLAE ${u.latest} is available (${new Date(u.published).toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' })})` : `Up to date (latest is ${u.latest})`);
  const checkBtn = h('button', { class: 'btn', onclick: async () => {
    status.textContent = 'Checking…';
    try { state.hlaeUpdate = await api.hlaeCheck(); } catch (e) { status.textContent = '✗ ' + e.message; return; }
    renderSettings();
  } }, 'Check for updates');
  const updateBtn = u?.updateAvailable ? h('button', { class: 'btn primary', onclick: async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    status.textContent = `Downloading HLAE ${u.latest} (${(u.size / 1e6).toFixed(0)} MB)…`;
    try {
      const r = await api.hlaeUpdate();
      toast(`HLAE updated to ${r.version}`, 'ok');
      state.hlaeUpdate = { ...u, installed: r.version, updateAvailable: false };
      await refreshEnv();
      renderSettings();
    } catch (err) { status.textContent = '✗ ' + err.message; btn.disabled = false; }
  } }, `${u.installed ? 'Update to' : 'Install'} HLAE ${u.latest}`) : null;
  return h('div', { class: 'ctl' }, checkBtn, updateBtn, status);
}

api.onHlaeUpdate(u => {
  state.hlaeUpdate = u;
  toast(`HLAE ${u.latest} is available — update it in Settings → Recording so recording keeps working after CS2 updates.`, 'ok');
  if (state.view === 'settings') renderSettings();
});

// ---------- DemoLab updates ----------
// The main process checks GitHub releases and downloads new versions in the background; the top bar
// shows "Restart to update" once one is ready, Settings → Updates has the details.
state.update = null; // { current, installed, status, latest, notes, progress, error, ... } (lib/updater.js)

async function installUpdate(btn) {
  if (btn) btn.disabled = true;
  try { await api.updateInstall(); toast(`Installing DemoLab ${state.update.latest}… it starts again in a few seconds.`, 'ok'); } catch (e) { toast(e.message, 'error'); if (btn) btn.disabled = false; }
}

function renderUpdatePill() {
  const u = state.update, pill = $('#updatePill');
  const show = !!u?.installed && u.status === 'ready';
  pill.classList.toggle('hidden', !show);
  if (!show) return;
  pill.disabled = false;
  pill.replaceChildren(icon('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'), h('span', {}, 'Update'));
  pill.title = `DemoLab ${u.latest} is downloaded. Click to restart DemoLab and install it now, or it installs when you close DemoLab.`;
}
$('#updatePill').onclick = e => installUpdate(e.currentTarget);

// GitHub release notes are Markdown: shown as plain text, without the markup.
const plainNotes = md => md.replace(/\r/g, '')
  .replace(/^#{1,6}\s*/gm, '').replace(/^\s*[*-]\s+/gm, '• ')
  .replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  .replace(/\n{3,}/g, '\n\n').trim();

function appUpdateCard() {
  const u = state.update || {}, auto = state.settings.updates?.auto !== false;
  const mb = u.size ? ` (${(u.size / 1e6).toFixed(0)} MB)` : '';
  const line = {
    idle: 'Not checked yet',
    checking: 'Checking…',
    current: u.latest ? `Up to date (latest release is ${u.latest})` : 'Up to date (no release published yet)',
    available: `DemoLab ${u.latest} is available${mb}`,
    downloading: `Downloading DemoLab ${u.latest}… ${Math.round((u.progress || 0) * 100)}%`,
    ready: `DemoLab ${u.latest} is downloaded and ready to install`,
    error: `✗ ${u.error}`,
  }[u.status] || '';
  const status = h('span', { class: 'hint' }, line, u.error && u.status !== 'error' ? ` — last try failed: ${u.error}` : '');
  const buttons = [h('button', { class: 'btn', disabled: u.status === 'checking' || u.status === 'downloading', onclick: async () => {
    status.textContent = 'Checking…';
    try { state.update = await api.updateCheck(); } catch (e) { status.textContent = '✗ ' + e.message; return; }
    renderSettings();
  } }, 'Check now')];
  if (u.status === 'available' && u.installed) buttons.push(h('button', { class: 'btn primary', onclick: e => { e.currentTarget.disabled = true; api.updateDownload().catch(err => toast(err.message, 'error')); } }, `Download ${u.latest}`));
  if (u.status === 'ready') buttons.push(h('button', { class: 'btn primary', onclick: e => installUpdate(e.currentTarget) }, 'Restart to update'));
  if (u.page && ['available', 'downloading', 'ready'].includes(u.status)) buttons.push(h('button', { class: 'link-btn', onclick: () => api.updatePage() }, 'Release page'));
  const fresh = ['available', 'downloading', 'ready'].includes(u.status);
  return h('div', { class: 'card', id: 'updateCard' },
    h('h3', {}, 'Updates'),
    h('div', { class: 'desc' }, u.installed === false
      ? 'DemoLab runs from its source code here, so it can’t replace itself: get new versions with git pull. The check below still shows the latest release.'
      : 'New versions come from DemoLab’s GitHub releases. They download in the background and install when you click “Restart to update” or close DemoLab. Your matches, settings and lineups are kept.'),
    row('Version', h('div', { class: 'ctl' }, h('span', { class: 'pill' }, `DemoLab ${u.current || '?'}`), ...buttons, status)),
    u.installed === false ? null : row('Automatic updates', toggle('Check and download automatically', auto, v => save({ updates: { auto: v } })),
      'Looks for a new release when DemoLab starts and every 6 hours. Turned off, use “Check now”.'),
    fresh && u.notes ? row(`What’s new in ${u.latest}`, h('div', { class: 'update-notes' }, plainNotes(u.notes))) : null,
  );
}

api.onUpdate(u => {
  const was = state.update?.status;
  state.update = u;
  renderUpdatePill();
  if (u.status === 'ready' && was && was !== 'ready') toast(`DemoLab ${u.latest} is ready — click “Restart to update” in the top bar, or it installs when you close DemoLab.`, 'ok');
  if (state.view === 'settings') $('#updateCard')?.replaceWith(appUpdateCard());
});
api.updateState().then(u => { state.update = u; renderUpdatePill(); }).catch(() => {});

// Theme gallery (DemoLab, teams, maps) plus a custom theme. Previews use the same pictures as the
// backdrop; a map theme also offers the other screenshots CS2 has of that map.
const PATTERN_NAMES = [['', 'None'], ['hex', 'Hexagons'], ['tri', 'Triangles'], ['grid', 'Grid'], ['diag', 'Stripes'], ['dots', 'Dots']];
// A map theme shows the map's emblem with the two bars beside it, like a title next to an icon.
function themePreview(t) {
  const p = h('span', { class: `theme-prev ${t.group === 'Maps' ? 'map' : ''}`, style: { '--sw-base': t.base, '--sw-accent': t.accent, '--sw-data': t.data || t.accent } });
  const tile = !t.map && Scene.patternTile(t.pattern, t.accent);
  if (tile) p.append(h('i', { class: 'tp-pattern', style: { backgroundImage: tile.url, backgroundSize: `${tile.w / 2}px ${tile.h / 2}px` } }));
  if (t.map) {
    p.append(artImg('tp-photo', Scene.shotUrl(t.shot, true), img => { img.classList.add('radar'); img.src = `radar/${t.map}.png`; }));
    if (t.group === 'Maps') p.append(mapEmblem(t.map, 'tp-emblem'));
  }
  if (t.logo) {
    // Shown once both the picture and its look (neon or lit, see Scene.teamLook) are known.
    let waiting = 2;
    const ready = () => { if (!--waiting) img.classList.add('ready'); };
    const img = h('img', { class: 'tp-logo', alt: '', onload: ready });
    Scene.teamUrl(t.logo).then(u => { if (u) img.src = u; });
    Scene.teamLook(t.logo).then(look => { img.style.filter = Scene.neonFilter(`sw-neon-${t.id}`, t.accent, 0.32, look); ready(); });
    p.append(img);
  }
  p.append(h('i', { class: 'tp-nav' }), h('i', { class: 'tp-bar' }), h('i', { class: 'tp-bar data' }));
  return p;
}
function themeCard() {
  const cur = state.settings.theme || 'demolab';
  const curT = themeById(cur);
  const pick = async id => { applyTheme(themeById(id)); await save({ theme: id }); renderThemes(); };
  const swatch = t => h('button', { class: `theme-sw ${t.id === cur ? 'on' : ''}`, title: t.name, onclick: () => pick(t.id) },
    themePreview(t), h('span', { class: 'theme-name' }, t.name, t.id === cur ? icon(ICONS.check) : null));
  const group = (title, list) => [h('div', { class: 'sub-head' }, title), h('div', { class: 'theme-grid' }, ...list.map(t => swatch(themeById(t.id))))];

  // The screenshots CS2 has of the current map theme's map.
  const shots = h('div', { class: 'theme-shots' });
  const setShot = async name => {
    if (cur === 'custom') await save({ customTheme: { ...state.settings.customTheme, shot: name } });
    else await save({ themeShots: { [cur]: name } });
    applyTheme(themeById(cur));
    renderThemes();
  };
  if (curT.map) {
    Scene.list().then(l => {
      const names = l?.maps?.[curT.map] || [];
      if (!names.length) { shots.replaceChildren(h('div', { class: 'hint' }, 'CS2 wasn’t found, so the map’s radar is shown instead of a picture.')); return; }
      shots.replaceChildren(...names.map((n, i) => h('button', { class: `theme-shot ${n === curT.shot ? 'on' : ''}`, title: `Picture ${i + 1}`, onclick: () => setShot(n) },
        artImg('', Scene.shotUrl(n, true), () => {}),
        h('span', { class: 'theme-shot-n' }, n === curT.shot ? icon(ICONS.check) : i + 1))));
    });
  }
  const shotPicker = curT.map ? [h('div', { class: 'sub-head' }, `${curT.name === 'Custom' ? mapName(curT.map) : curT.name} — picture`), shots] : [];

  const c = themeById('custom');
  const edit = (patch, live) => {
    const next = { ...state.settings.customTheme, ...patch };
    applyTheme(themeById('custom', next));
    if (!live) save({ theme: 'custom', customTheme: next }).then(renderThemes);
  };
  const color = (key, label, value, fallback) => h('label', { class: 'theme-color' },
    h('input', { type: 'color', value: value || fallback, oninput: e => edit({ [key]: e.target.value }, true), onchange: e => edit({ [key]: e.target.value }, false) }), label);
  const teamIcon = code => code ? artImg('pick-emblem', Scene.teamUrl(code)) : pickSvg(PICK_ICONS.users);
  const teamSelect = h('span', {}, select(c.logo || '', [['', 'No logo'], ...(c.logo ? [[c.logo, teamName(c.logo)]] : [])], () => {}, { seg: false, search: true, icon: teamIcon, noun: 'teams' }));
  Scene.list().then(l => {
    const codes = (l?.teams || []).slice().sort((a, b) => teamName(a).localeCompare(teamName(b)));
    teamSelect.replaceChildren(select(c.logo || '', [['', 'No logo'], ...codes.map(code => [code, teamName(code)])], v => edit({ logo: v, map: v ? '' : c.map, art: '' }, false), { seg: false, search: true, icon: teamIcon, noun: 'teams' }));
  });
  const maps = Object.keys(MAPS);
  return h('div', { class: 'card' },
    h('div', { class: 'desc' }, 'Colors and a backdrop that moves as you scroll. Map themes use the map’s screenshots and team themes the team’s logo, both from your CS2 install.'),
    ...group('DemoLab', THEMES.filter(t => t.group === 'DemoLab')),
    ...group('Teams', THEMES.filter(t => t.group === 'Teams')),
    ...group('Maps', THEMES.filter(t => t.group === 'Maps')),
    ...(cur !== 'custom' ? shotPicker : []),
    h('div', { class: 'sub-head' }, 'Your own'),
    h('div', { class: 'theme-custom' },
      swatch(c),
      h('div', { class: 'theme-custom-ctl' },
        color('base', 'Background', c.base, CUSTOM_THEME.base),
        color('accent', 'Accent', c.accent, CUSTOM_THEME.accent),
        color('data', 'Highlights', c.data, c.accent),
        c.data ? h('button', { class: 'link-btn', onclick: () => edit({ data: '' }, false) }, 'Highlights = accent') : null),
      h('div', { class: 'theme-custom-ctl' },
        h('label', { class: 'theme-color' }, select(c.map || '', [['', 'No map'], ...maps.map(m => [m, mapName(m)])], v => edit({ map: v, shot: '', logo: v ? '' : c.logo, art: '' }, false), { seg: false, icon: pickMap, noun: 'maps' }), 'Map picture'),
        h('label', { class: 'theme-color' }, teamSelect, 'Team logo'),
        h('label', { class: 'theme-color' }, select(c.pattern || '', PATTERN_NAMES, v => edit({ pattern: v }, false), { seg: true, cls: 'pick-patterns', icon: v => { const tile = Scene.patternTile(v, c.accent); return tile ? h('span', { class: 'pick-pattern', style: { backgroundImage: tile.url }, 'aria-hidden': 'true' }) : pickSvg(PICK_ICONS.grid); } }), 'Pattern'))),
    ...(cur === 'custom' ? shotPicker : []),
  );
}

// The Theme page: theme gallery and interface size.
function renderThemes() {
  const st = state.settings;
  $('#view-themes').replaceChildren(h('div', { class: 'page theme-page' }, h('div', { class: 'page-head' }, h('h2', {}, 'Theme')),
    themeCard(),
    h('div', { class: 'card' },
      h('h3', {}, 'Display'),
      row('Interface size', select(String(st.uiScale || 0), [['0', `Automatic (now ${Math.round((st.uiScale ? autoScale() : api.getZoom()) * 100)}%)`], ['0.9', '90%'], ['1', '100%'], ['1.1', '110%'], ['1.25', '125%'], ['1.4', '140%'], ['1.6', '160%'], ['1.8', '180%'], ['2', '200%']],
        v => save({ uiScale: +v }).then(() => { applyScale(); renderThemes(); }), { seg: false, icon: () => pickSvg(PICK_ICONS.monitor) }), 'Automatic follows the window: everything is drawn bigger on large screens, about 30% at 2560 × 1440 and 80% at 3840 × 2160.'),
    )));
}

function renderSettings() {
  const st = state.settings, e = state.env;
  const d = st.detection, t = st.timing;
  const SPECIAL_LABELS = { noscope: 'No-scope', wallbang: 'Wallbang', smoke: 'Through smoke', blind: 'While flashed', jumpshot: 'Jumpshot', knife: 'Knife', zeus: 'Zeus', flick: 'Flick', fastReaction: 'Fast reaction', lucky: 'Lucky', collateral: 'Collateral' };

  const cards = [
    appUpdateCard(),

    h('div', { class: 'card' },
      h('h3', {}, 'Highlights'),
      h('div', { class: 'desc' }, 'What counts as a highlight. Each round becomes at most one clip.'),
      row('Multi-kill from', select(String(d.minMultiKill), [['2', '2 kills'], ['3', '3 kills (3K)'], ['4', '4 kills (4K)'], ['5', 'Aces only']], v => save({ detection: { minMultiKill: +v } }, true), { seg: true, icon: false })),
      row('Clutches', h('div', { class: 'ctl' },
        toggle('Include clutches', d.clutch, v => save({ detection: { clutch: v } }, true)),
        select(String(d.minClutch), [['1', 'from 1v1'], ['2', 'from 1v2'], ['3', 'from 1v3'], ['4', 'from 1v4'], ['5', '1v5 only']], v => save({ detection: { minClutch: +v } }, true), { seg: true, icon: false }))),
      row('Special kills', h('div', { class: 'chips' }, ...Object.entries(SPECIAL_LABELS).map(([k, l]) => toggle(l, d.specials[k], v => save({ detection: { specials: { [k]: v } } }, true))))),
      row('Seconds before / after', h('div', { class: 'ctl' },
        h('span', { class: 'ctl-k' }, 'Before'), num(t.padBefore, v => save({ timing: { padBefore: v } }, true), { max: 15, step: 0.5 }), h('span', { class: 'unit' }, 's'),
        h('span', { class: 'ctl-k' }, 'After'), num(t.padAfter, v => save({ timing: { padAfter: v } }, true), { max: 15, step: 0.5 }), h('span', { class: 'unit' }, 's')), 'Footage kept around each kill.'),
      row('Cut gaps longer than', h('div', { class: 'ctl' }, num(t.mergeGap, v => save({ timing: { mergeGap: v } }, true), { max: 120, step: 1 }), h('span', { class: 'unit' }, 's')), 'Long waits between kills are cut out. Set high (e.g. 60) to keep full sequences.'),
    ),

    h('div', { class: 'card' },
      h('h3', {}, 'Recording'),
      h('div', { class: 'desc' }, 'CS2 runs through HLAE, which records in the background while you keep using your PC.'),
      row('HLAE folder', h('div', { class: 'ctl' },
        h('span', { class: 'mono', style: { flex: 1 } }, e.hlae?.dir || ''),
        h('span', { class: `pill ${e.hlae?.installed ? 'ok' : 'bad'}` }, e.hlae?.installed ? `HLAE ${e.hlae.version}` : 'Not found'),
        h('button', { class: 'btn', onclick: async () => { const p = await api.pickFolder('HLAE folder (contains HLAE.exe)'); if (p) { await save({ hlae: { path: p } }); await refreshEnv(); renderSettings(); } } }, 'Browse')),
        'HLAE must match your CS2 version. After a CS2 update, recording can fail until HLAE is updated.'),
      row('HLAE updates', hlaeUpdateCtl()),
      row('Resolution', select(`${st.hlae.width}x${st.hlae.height}`, [['1280x720', '1280 × 720'], ['1920x1080', '1920 × 1080'], ['2560x1440', '2560 × 1440']],
        v => { const [w, hh] = v.split('x').map(Number); save({ hlae: { width: w, height: hh } }); }, { seg: true, icon: () => pickSvg(PICK_ICONS.monitor) })),
      row('Frame rate', select(String(st.hlae.fps), [['30', '30 fps'], ['60', '60 fps'], ['120', '120 fps']], v => save({ hlae: { fps: +v } }), { seg: true, icon: () => pickSvg(PICK_ICONS.film) })),
      row('Lowest auto size', select(`${st.videoSize?.minHeight ?? 360}p${st.videoSize?.minFps ?? 30}`, [['1080p60', '1080p 60'], ['720p60', '720p 60'], ['720p30', '720p 30'], ['540p30', '540p 30'], ['360p30', '360p 30 (any)']],
        v => { const [hh, f] = v.split('p').map(Number); save({ videoSize: { minHeight: hh, minFps: f } }); }, { seg: false, icon: () => pickSvg(PICK_ICONS.monitor) })),
    ),

    h('div', { class: 'card' },
      h('h3', {}, 'Counter-Strike 2'),
      row('CS2 folder', h('div', { class: 'ctl' }, text(st.cs2Dir || e.cs2Dir || '', v => save({ cs2Dir: v }).then(refreshEnv), { class: 'mono' }),
        h('button', { class: 'btn', onclick: async () => { const p = await api.pickFolder('Counter-Strike Global Offensive folder'); if (p) { await save({ cs2Dir: p }); await refreshEnv(); renderSettings(); } } }, 'Browse'))),
      row('Your SteamID64', text(st.steamId, v => save({ steamId: v }, true).then(refreshEnv), { placeholder: e.steamUser ? `${e.steamUser.steamid} (${e.steamUser.name}, auto)` : '7656119…', class: 'mono' }), 'Leave empty to use the Steam account logged in on this PC.'),
    ),

    autoProcessCard(),

    h('div', { class: 'card' },
      h('h3', {}, 'Demo folders'),
      h('div', { class: 'desc' }, 'Your CS2 replays folder is always scanned. Add folders with other demos (scrims, community servers…).'),
      h('div', { class: 'folder-list' },
        ...[e.csgoDir && `${e.csgoDir}\\replays`, e.csgoDir].filter(Boolean).map(f => h('div', { class: 'folder-item' }, h('span', { class: 'mono' }, f), h('span', { class: 'hint', style: { flex: 'none' } }, 'auto'))),
        ...st.demoFolders.map(f => h('div', { class: 'folder-item' }, h('span', { class: 'mono' }, f),
          h('button', { class: 'icon-btn', style: { width: '28px', height: '28px' }, onclick: async () => { await save({ demoFolders: st.demoFolders.filter(x => x !== f) }); renderSettings(); loadDemos(); } }, icon(ICONS.x)))),
      ),
      h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn', onclick: async () => {
        const p = await api.pickFolder('Folder with .dem files');
        if (p && !st.demoFolders.includes(p)) { await save({ demoFolders: [...st.demoFolders, p] }); renderSettings(); loadDemos(); }
      } }, icon(ICONS.folder), 'Add folder')),
    ),

    h('div', { class: 'card' },
      h('h3', {}, 'Output'),
      row('Save clips to', h('div', { class: 'ctl' }, h('span', { class: 'mono', style: { flex: 1 } }, e.outputDir),
        h('button', { class: 'btn', onclick: async () => { const p = await api.pickFolder('Where to save clips'); if (p) { await save({ outputDir: p }); await refreshEnv(); renderSettings(); } } }, 'Change'))),
      row('Video encoder', select(st.encoder, [['auto', `Auto (using ${e.encoder})`], ['libx264', 'CPU (x264)'], ['h264_nvenc', 'NVIDIA (NVENC)'], ['h264_amf', 'AMD (AMF)'], ['h264_qsv', 'Intel (QuickSync)']], v => save({ encoder: v }).then(refreshEnv), { seg: false, icon: () => pickSvg(PICK_ICONS.chip) })),
      row('Montage fade', h('div', { class: 'ctl' }, num(st.montage.fade, v => save({ montage: { fade: v } }), { max: 2, step: 0.05 }), h('span', { class: 'unit' }, 's'))),
      row('Keep raw recordings', toggle('Keep', st.keepRaw, v => save({ keepRaw: v })), "Keeps HLAE's separate video and audio files in a _raw folder."),
      row('ffmpeg', h('div', { class: 'ctl' }, h('span', { class: 'mono', style: { flex: 1 } }, e.ffmpeg || 'not found'),
        h('button', { class: 'btn', onclick: async () => { const p = await api.pickFile('ffmpeg.exe', [{ name: 'ffmpeg', extensions: ['exe'] }]); if (p) { await save({ ffmpegPath: p }); await refreshEnv(); renderSettings(); } } }, 'Browse'))),
    ),

    h('div', { class: 'card' },
      h('h3', {}, 'Performance'),
      row('Low-end PC', toggle('Low-end mode', st.lowEnd, v => save({ lowEnd: v })),
        'Reads demos on about 2 cores, one step at a time, using up to 40% less memory. Measuring a match then takes about 2–3 times as long, building its 2D replay about 1.7 times. Fully applies after restarting DemoLab.'),
    ),

    h('div', { class: 'card' },
      h('h3', {}, 'Advanced timing & commands'),
      h('div', { class: 'desc' }, 'Increase the startup wait if the first clip fails right after CS2 opens. Setup commands run once when CS2 starts, separated by ";".'),
      row('CS2 startup wait', h('div', { class: 'ctl' }, num(t.startupWait, v => save({ timing: { startupWait: v } }), { max: 300 }), h('span', { class: 'unit' }, 's'))),
      row('Setup commands', text(st.commands.setup, v => save({ commands: { setup: v } }), { class: 'mono' })),
    ),
  ];
  $('#view-settings').replaceChildren(h('div', { class: 'page settings' }, h('div', { class: 'page-head' }, h('h2', {}, 'Settings')), ...cards));
}

// ---------- Downloads ----------
state.dl = { matches: [], lastCheck: null, checking: false, progress: null, error: null, notes: [], community: 'unknown', faceit: { state: 'signedOut', nickname: '' } };

async function loadDownloads() {
  const r = await guard(() => api.listDownloads());
  if (r) Object.assign(state.dl, r);
  renderDownloads();
}

async function checkNow() {
  state.dl.checking = true;
  state.dl.error = null;
  state.dl.notes = [];
  renderDownloads();
  try {
    const r = await api.checkDownloads();
    Object.assign(state.dl, r);
    const auto = state.settings.downloads.auto;
    toast(r.newCount ? `${r.newCount} new match${r.newCount > 1 ? 'es' : ''} found${auto ? ', downloading' : ''}` : 'No new matches', r.newCount ? 'ok' : '');
  } catch (e) {
    state.dl.error = e.message;
    const r = await api.listDownloads().catch(() => null);
    if (r) Object.assign(state.dl, { community: r.community, faceit: r.faceit });
  }
  state.dl.checking = false;
  renderDownloads();
}

async function steamSignIn() {
  const ok = await guard(() => api.communitySignIn());
  if (ok) { toast('Signed in to Steam Community', 'ok'); checkNow(); } else renderDownloads();
}

async function faceitSignIn() {
  const account = await guard(() => api.faceitSignIn());
  if (account) { toast(`Signed in to FACEIT${account.nickname ? ` as ${account.nickname}` : ''}`, 'ok'); checkNow(); } else loadDownloads();
}

api.onDownloads(async e => {
  if (e.progress) {
    state.dl.progress = e.progress;
    const bar = document.querySelector(`[data-dl-progress="${e.progress.id}"]`);
    if (bar && e.progress.total) { bar.style.width = `${Math.round(100 * e.progress.received / e.progress.total)}%`; return; }
  }
  if (e.done) { toast('Match downloaded — added to Matches', 'ok'); state.dl.progress = null; loadDemos(); }
  if (e.failed) { toast(`Download failed: ${e.error}`, 'error'); state.dl.progress = null; }
  if (e.waiting) toast('FACEIT opened: click "Watch demo" there', '');
  if (e.found) toast(`${e.found} new match${e.found > 1 ? 'es' : ''} found`, 'ok');
  if (e.autoError) state.dl.error = e.autoError;
  const r = await api.listDownloads().catch(() => null);
  if (r) Object.assign(state.dl, r);
  if (state.view === 'downloads') renderDownloads(); else updateDlCount();
});

function updateDlCount() {
  const n = state.dl.matches.filter(m => ['available', 'queued', 'downloading', 'waiting'].includes(m.status)).length;
  $('#dlCount').textContent = n || '';
  $('.nav-group[data-group="matches"]')?.classList.toggle('has-new', n > 0);
}

function renderDownloads() {
  updateDlCount();
  const d = state.dl;
  const STATUS = {
    downloaded: ['', 'On your PC'], available: ['new', 'Not downloaded'], queued: ['', 'Queued'],
    downloading: ['new', 'Downloading'], removed: ['', 'Deleted / moved'], expired: ['', 'Expired'],
    waiting: ['new', 'Waiting for you'], // FACEIT room open: you click "Watch demo" there
  };
  const autoToggle = toggle('Auto-download new matches', state.settings.downloads.auto, async v => { await save({ downloads: { auto: v } }); });
  const head = h('div', { class: 'page-head' },
    h('h2', {}, 'Match downloads'),
    h('span', { class: 'dl-head-info' }, d.lastCheck ? `Last checked ${fmtDate(d.lastCheck)}` : 'Never checked'),
    h('span', { class: 'spacer' }),
    autoToggle,
    h('button', { class: 'btn', disabled: d.checking, onclick: checkNow }, d.checking ? h('span', { class: 'spinner' }) : icon('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" fill="none" stroke="currentColor" stroke-width="2"/>'), d.checking ? 'Checking…' : 'Check now'),
  );

  const signedIn = d.community === 'ok';
  const steamCard = h('div', { class: 'info-box steam-box' },
    h('div', { style: { flex: 1 } },
      h('b', {}, 'Steam Community match history '),
      signedIn ? h('span', { class: 'pill ok' }, 'Signed in') : d.community === 'signedOut' ? h('span', { class: 'pill bad' }, 'Not signed in') : null,
      h('div', {}, 'Scrimmage and Rush replays are only listed on your private Steam page (Personal Game Data). DemoLab reads its Scrimmage, Rush, Premier, Competitive and Wingman tabs. Sign in once in Steam’s own login window — the app never sees your password.')),
    signedIn
      ? h('button', { class: 'btn', onclick: async () => { await guard(() => api.communitySignOut()); loadDownloads(); } }, 'Sign out')
      : h('button', { class: 'btn primary', onclick: steamSignIn }, 'Sign in to Steam'),
  );
  const fc = d.faceit || {};
  const faceitIn = fc.state === 'ok' || fc.state === 'unknown'; // 'unknown': account saved, session not checked yet
  const faceitCard = h('div', { class: 'info-box steam-box' },
    h('div', { style: { flex: 1 } },
      h('b', {}, 'FACEIT '),
      faceitIn ? h('span', { class: 'pill ok' }, fc.nickname || 'Signed in') : fc.state === 'signedOut' && fc.nickname ? h('span', { class: 'pill bad' }, 'Signed out') : null,
      h('div', {}, 'Lists your FACEIT matches. FACEIT only hands out demos on its own page, so “Get demo” opens the match there: click ', h('b', {}, 'Watch demo'), ' (and solve the captcha if FACEIT shows one) and DemoLab takes the file from there.')),
    faceitIn
      ? h('button', { class: 'btn', onclick: async () => { await guard(() => api.faceitSignOut()); loadDownloads(); } }, 'Sign out')
      : h('button', { class: 'btn primary', onclick: faceitSignIn }, 'Sign in to FACEIT'),
  );
  const info = h('div', { class: 'info-box' },
    h('b', { class: 'info-title' }, 'Valve match list'), 'Also asks Valve for your latest matches through your Steam client (like CS2’s ', h('b', {}, 'Watch → Your Matches'), ') when CS2 is closed. ',
    state.settings.downloads.auto ? `Checks automatically every ${state.settings.downloads.intervalMin} minutes and downloads new demos to your replays folder.` : 'Automatic checking is off.');

  const items = d.matches.map(m => {
    const [cls, label] = STATUS[m.status] || ['', m.status];
    const prog = d.progress?.id === m.id ? d.progress : null;
    let action = null;
    if (m.status === 'available' || m.status === 'waiting') action = h('button', { class: 'btn', onclick: async () => { await guard(() => api.download(m.id)); loadDownloads(); } }, m.source !== 'faceit' ? 'Download' : m.status === 'waiting' ? 'Show FACEIT' : 'Get demo');
    else if (m.status === 'removed') action = h('button', { class: 'btn', title: 'You downloaded this before and then deleted or moved it', onclick: async () => { await guard(() => api.download(m.id)); loadDownloads(); } }, 'Download again');
    else if (m.status === 'downloaded') action = h('button', { class: 'btn', title: m.file || '', onclick: () => {
      const demo = state.demos.find(x => x.path === m.file) || state.demos.find(x => x.name === m.fileBase + '.dem');
      showView('matches');
      if (demo) openDemo(demo);
    } }, 'Open');
    else if (m.status === 'downloading') action = h('div', { class: 'mini-progress' }, h('div', { 'data-dl-progress': m.id, style: { width: prog?.total ? `${Math.round(100 * prog.received / prog.total)}%` : '3%' } }));
    const renamed = m.status === 'downloaded' && m.file && m.fileBase && !m.file.endsWith(m.fileBase + '.dem');
    return h('div', { class: `dl ${m.status === 'expired' ? 'stale' : ''}` },
      h('div', { class: 'when' }, m.time ? new Date(m.time).toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }) : '?',
        h('small', {}, m.time ? new Date(m.time).toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit' }) : '')),
      h('div', { class: 'mode' },
        h('span', { class: 'mode-name' }, m.mode), m.mapLabel ? ` · ${m.mapLabel}` : '', m.durationMin ? ` · ${m.durationMin} min` : '',
        renamed ? h('div', { class: 'hint' }, `Already on your PC as ${m.file.split(/[\\/]/).pop()}`) : null),
      h('div', { class: `sc ${m.score?.length === 2 ? '' : 'none'}` }, m.score?.length === 2 ? `${m.score[0]}:${m.score[1]}` : '—'),
      h('div', { class: 'act' }, m.status === 'downloaded' ? h('span', { class: 'dl-have' }, icon(ICONS.check), label) : h('span', { class: `pill ${cls}` }, label), action),
    );
  });
  // The match list, with the Steam sign-in and how checking works beside it (above it in narrow windows).
  $('#view-downloads').replaceChildren(h('div', { class: 'page dl-page' },
    head,
    h('div', { class: 'dl-layout' },
      h('aside', { class: 'dl-side' }, steamCard, faceitCard, info),
      h('div', { class: 'dl-main' },
        d.error ? h('div', { class: 'err-box' }, d.error) : null,
        d.notes?.length && !d.error ? h('div', { class: 'warn-box' }, d.notes.join('\n')) : null,
        items.length ? h('div', { class: 'dl-list' }, h('div', { class: 'dl dl-cols', 'aria-hidden': 'true' }, h('span', {}, 'Date'), h('span', {}, 'Match'), h('span', { class: 'sc' }, 'Score'), h('span', { class: 'act' }, 'Status')), ...items)
          : h('div', { class: 'empty' }, h('h2', {}, 'No matches yet'), h('div', {}, signedIn ? 'Click "Check now" to look for your latest matches.' : 'Sign in to Steam, then click "Check now".')))),
  ));
}

// ---------- Boot ----------
(async () => {
  // insights.js (loaded after this file) adds cards and tabs used by the first render.
  if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }));
  state.settings = await api.getSettings();
  applyTheme(themeById(state.settings.theme));
  applyScale();
  radarMaps = await api.radarMaps().catch(() => ({}));
  await refreshEnv();
  renderOverview();
  renderDetail();
  loadClipCount();
  loadUtility();
  api.listDownloads().then(r => { Object.assign(state.dl, r); updateDlCount(); }).catch(() => {});
  await loadDemos();
  setInterval(refreshEnv, 10000);
})();
