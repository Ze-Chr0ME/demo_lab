// What each player did with their grenades in one demo, from the stored events (no demo read needed).
// One compact array per player (see UTIL_FIELDS), summed over matches by the renderer, which turns the
// totals into the Utility ratings by comparing them with every player-match in your demos.
const { enemyKill } = require('./stats');

const UTIL_FIELDS = [
  'flashThrown', 'enemiesBlinded', 'enemyBlindSec', 'teamBlinded', 'flashAssists', 'flashKills',
  'heThrown', 'heDamage', 'heHits', 'heTeamDamage',
  'mollyThrown', 'mollyDamage', 'mollyTeamDamage',
  'smokeThrown',
];
const MIN_BLIND = 0.7; // shorter blinds barely matter (and include the edge of a flash behind you)

function utilityStats(core, events) {
  const tickrate = core.tickrate || 64;
  const out = {};
  const row = sid => (out[sid] ||= new Array(UTIL_FIELDS.length).fill(0));
  const F = Object.fromEntries(UTIL_FIELDS.map((k, i) => [k, i]));
  for (const t of events.throws || []) {
    const [, , sid, , , , weapon] = t;
    if (!sid) continue;
    const r = row(sid);
    if (weapon === 'flashbang') r[F.flashThrown]++;
    else if (weapon === 'hegrenade') r[F.heThrown]++;
    else if (weapon === 'molotov' || weapon === 'incgrenade') r[F.mollyThrown]++;
    else if (weapon === 'smokegrenade') r[F.smokeThrown]++;
  }
  const blinds = []; // enemy blinds, to credit the kills they made possible
  for (const b of events.blinds || []) {
    if (!b.attacker || b.attacker === b.victim || !(b.duration >= MIN_BLIND)) continue;
    const r = row(b.attacker);
    if (b.attackerTeam && b.attackerTeam === b.victimTeam) { r[F.teamBlinded]++; continue; }
    r[F.enemiesBlinded]++;
    r[F.enemyBlindSec] += b.duration;
    blinds.push(b);
  }
  for (const d of events.damage || []) {
    if (!d.attacker || d.attacker === d.victim) continue;
    const team = d.attackerTeam && d.attackerTeam === d.victimTeam;
    if (d.weapon === 'hegrenade') {
      const r = row(d.attacker);
      if (team) r[F.heTeamDamage] += d.dmg; else { r[F.heDamage] += d.dmg; r[F.heHits]++; }
    } else if (d.weapon === 'inferno' || d.weapon === 'molotov' || d.weapon === 'incgrenade') {
      const r = row(d.attacker);
      if (team) r[F.mollyTeamDamage] += d.dmg; else r[F.mollyDamage] += d.dmg;
    }
  }
  for (const k of core.kills || []) {
    if (!enemyKill(k)) continue;
    if (k.flashAssist && k.assister) row(k.assister)[F.flashAssists]++;
    // A kill on an enemy one of your flashes had blinded at that moment (yours or a teammate's kill).
    const b = blinds.find(x => x.victim === k.victim && x.attackerTeam === k.attackerTeam && k.tick >= x.tick && k.tick <= x.tick + x.duration * tickrate);
    if (b) row(b.attacker)[F.flashKills]++;
  }
  for (const r of Object.values(out)) r[F.enemyBlindSec] = Math.round(r[F.enemyBlindSec] * 10) / 10;
  return out;
}

module.exports = { utilityStats, UTIL_FIELDS };
