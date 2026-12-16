// Pro players' and teams' stats from hltv.org, for the Compare page. HLTV sits behind a Cloudflare check
// that hidden windows can't pass, so the update opens a normal window (its own persistent session) where
// you may have to tick the check once; the stats pages are then read one by one in that window and the
// result is kept in hltv.json. Only run when you click "Update from HLTV".
//
// Read: the players table of the last 3 months (top-30 teams), each listed player's overview page (ADR,
// KAST, HS %, kills / deaths per round, grenade damage), and the teams table.
const fs = require('fs');
const path = require('path');
const { BrowserWindow } = require('electron');

const PARTITION = 'persist:hltv';
const SITE = 'https://www.hltv.org';
const MAX_PLAYERS = 80;
const PAGE_TIMEOUT = 90000; // includes the time you may need for the Cloudflare check

const day = t => new Date(t).toISOString().slice(0, 10);
const num = s => { const v = parseFloat(String(s ?? '').replace(/[^\d.+-]/g, '')); return Number.isFinite(v) ? v : null; };

// HLTV's labels (they change with rating versions) -> our stat keys.
const LABELS = [
  [/^rating/i, 'rating'], [/damage\s*\/\s*round|^adr$/i, 'adr'], [/^kast/i, 'kast'], [/headshot/i, 'hs'],
  [/^k\/d ratio|^k\/d$/i, 'kd'], [/^kills\s*\/\s*round|^kpr$/i, 'kpr'], [/^deaths\s*\/\s*round|^dpr$/i, 'dpr'],
  [/^assists\s*\/\s*round/i, 'apr'], [/grenade\s*dmg|utility\s*dmg|utility damage/i, 'utilDmg'],
  [/^maps played/i, 'maps'], [/^rounds played/i, 'rounds'], [/opening.*success|opening kill ratio|opening success/i, 'openWin'],
];
function statsFromPairs(pairs) {
  const out = {};
  for (const [label, value] of pairs) {
    const hit = LABELS.find(([re]) => re.test(label.trim()));
    if (hit && out[hit[1]] == null && num(value) != null) out[hit[1]] = num(value);
  }
  return out;
}

// Runs in the page: every "label / value" pair the stats layouts use, plus the tables.
const SCRAPE = `(() => {
  const txt = el => (el?.textContent || '').replace(/\\s+/g, ' ').trim();
  const pairs = [];
  document.querySelectorAll('.stats-row').forEach(r => { const s = r.querySelectorAll('span'); if (s.length >= 2) pairs.push([txt(s[0]), txt(s[s.length - 1])]); });
  document.querySelectorAll('.summaryStatBreakdown, .player-summary-stat-box-data-wrapper, .player-summary-stat-box').forEach(b => {
    const label = txt(b.querySelector('.summaryStatBreakdownSubHeader, .player-summary-stat-box-name, [class*="name"], [class*="Header"]'));
    const value = txt(b.querySelector('.summaryStatBreakdownDataValue, .player-summary-stat-box-data, [class*="DataValue"], [class*="data"]'));
    if (label && value) pairs.push([label, value]);
  });
  const rows = [...document.querySelectorAll('table.stats-table tbody tr')].map(tr => {
    const a = tr.querySelector('a[href*="/stats/players/"], a[href*="/stats/teams/"]');
    return { href: a?.getAttribute('href') || '', name: txt(a), team: tr.querySelector('.teamCol img')?.getAttribute('title') || txt(tr.querySelector('.teamCol')),
      cells: [...tr.querySelectorAll('td')].map(txt), flag: tr.querySelector('img.flag')?.getAttribute('title') || '' };
  });
  const head = [...document.querySelectorAll('table.stats-table thead th')].map(txt);
  const challenge = /just a moment|un instant|attention required|checking your browser/i.test(document.title) || !!document.querySelector('#challenge-form, #cf-challenge-running');
  return { title: document.title, pairs, rows, head, challenge, name: txt(document.querySelector('.summaryNickname, .player-summary-stat-box-left-nickname, h1')) };
})()`;

class Hltv {
  constructor(file) { this.file = file; this.running = null; }

  get() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; }
  }

  async refresh({ log = () => {}, onProgress = () => {} } = {}) {
    if (this.running) return this.running;
    this.running = this._refresh(log, onProgress).finally(() => { this.running = null; });
    return this.running;
  }

  async _refresh(log, onProgress) {
    const w = new BrowserWindow({
      width: 1100, height: 800, show: true, autoHideMenuBar: true, title: 'Reading HLTV stats…', backgroundColor: '#1f1f1f',
      webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const ua = w.webContents.getUserAgent().replace(/\s(Electron|cs2-demolab|CS2 DemoLab)\/\S+/gi, '');
    let closed = false;
    w.on('closed', () => { closed = true; });
    const page = async (url, ready) => {
      if (closed) throw new Error('The HLTV window was closed.');
      await w.loadURL(url, { userAgent: ua }).catch(() => {});
      const end = Date.now() + PAGE_TIMEOUT;
      while (Date.now() < end) {
        if (closed) throw new Error('The HLTV window was closed.');
        const r = await w.webContents.executeJavaScript(SCRAPE).catch(() => null);
        if (r && !r.challenge && ready(r)) return r;
        if (r?.challenge) w.setTitle('HLTV: complete the check to continue');
        await new Promise(res => setTimeout(res, 800));
      }
      throw new Error(`HLTV did not load ${url}`);
    };
    try {
      const end = Date.now(), start = end - 91 * 864e5;
      const range = `startDate=${day(start)}&endDate=${day(end)}&rankingFilter=Top30`;
      onProgress({ step: 'players', done: 0, total: 1 });
      const list = await page(`${SITE}/stats/players?${range}`, r => r.rows.length > 5);
      const ratingCol = Math.max(0, list.head.findIndex(h => /rating/i.test(h)));
      const players = list.rows.filter(r => /\/stats\/players\/\d+\//.test(r.href)).map(r => {
        const [, id, slug] = /\/stats\/players\/(\d+)\/([^/?#]+)/.exec(r.href);
        return { id: +id, slug, name: r.name, team: r.team, country: r.flag, stats: { rating: num(r.cells[ratingCol >= 0 ? ratingCol : r.cells.length - 1]) } };
      }).slice(0, MAX_PLAYERS);
      log(`hltv: ${players.length} players listed`);
      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        onProgress({ step: 'player', name: p.name, done: i, total: players.length });
        w.setTitle(`Reading HLTV stats: ${p.name} (${i + 1}/${players.length})`);
        try {
          const r = await page(`${SITE}/stats/players/${p.id}/${p.slug}?${range}`, x => x.pairs.length > 3);
          p.stats = { ...p.stats, ...statsFromPairs(r.pairs) };
        } catch (e) { log('hltv player', p.name, e.message); }
      }
      onProgress({ step: 'teams', done: players.length, total: players.length });
      let teams = [];
      try {
        const t = await page(`${SITE}/stats/teams?${range}`, r => r.rows.length > 5);
        const rc = t.head.findIndex(h => /rating/i.test(h)), kdc = t.head.findIndex(h => /^k\/d$/i.test(h));
        teams = t.rows.filter(r => /\/stats\/teams\/\d+\//.test(r.href)).map(r => ({
          id: +/\/stats\/teams\/(\d+)/.exec(r.href)[1], name: r.name,
          stats: { rating: num(r.cells[rc >= 0 ? rc : r.cells.length - 1]), kd: kdc >= 0 ? num(r.cells[kdc]) : null },
        }));
      } catch (e) { log('hltv teams', e.message); }
      const data = { t: Date.now(), from: day(start), to: day(end), players: players.filter(p => Object.keys(p.stats).length > 1), teams };
      if (!data.players.length) throw new Error('HLTV gave no player stats.');
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(data));
      log(`hltv: saved ${data.players.length} players, ${teams.length} teams`);
      return data;
    } finally {
      if (!closed) w.destroy();
    }
  }
}

module.exports = { Hltv, statsFromPairs };
