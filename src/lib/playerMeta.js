// Per player of a demo: the rank CS2 showed in that match and their crosshair code. One parseTicks pass on
// two ticks (the first and the last round's freeze end), so it's cheap compared to the other passes.
//   rankType: 11 Premier (rank = CS Rating), 12 Competitive (rank = skill group 1-18, per map),
//             7 Wingman (skill group 1-18), 0 none (casual, rush, deathmatch...).
//   rank 0 = unranked or hidden. ifWin / ifLoss: the Premier rating the match would give (0 when unknown).
const parser = require('./parser');

const META_VERSION = 1;
const RANK_TYPES = { 11: 'premier', 12: 'competitive', 7: 'wingman' };

function extractMeta(file, core) {
  const rounds = core?.rounds || [];
  const ticks = [...new Set([rounds[0]?.freezeEndTick, rounds[rounds.length - 1]?.freezeEndTick].filter(t => t > 0))];
  if (!ticks.length) ticks.push(1000);
  const rows = parser.parseTicks(file, ['rank', 'comp_rank_type', 'comp_wins', 'rank_if_win', 'rank_if_loss', 'crosshair_code'], ticks);
  const players = {};
  for (const r of rows) {
    const sid = r.steamid != null ? String(r.steamid) : '';
    if (!/^7656\d{13}$/.test(sid)) continue;
    const p = players[sid] ||= { rank: 0, rankType: 0, wins: 0, ifWin: 0, ifLoss: 0, crosshair: '' };
    if (r.comp_rank_type) p.rankType = r.comp_rank_type;
    if (r.rank) p.rank = r.rank;
    if (r.comp_wins) p.wins = r.comp_wins;
    if (r.rank_if_win) p.ifWin = r.rank_if_win;
    if (r.rank_if_loss) p.ifLoss = r.rank_if_loss;
    if (r.crosshair_code && !p.crosshair) p.crosshair = r.crosshair_code;
  }
  return { version: META_VERSION, players };
}

module.exports = { extractMeta, META_VERSION, RANK_TYPES };
