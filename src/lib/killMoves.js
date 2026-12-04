// How each kill was made, for the Flick, Fast reaction and Lucky highlight tags.
//  - sweep: how far the killer's crosshair turned (degrees) in the quarter second before the kill.
//  - aim: where the killer's crosshair was when the killing bullet left: [miss, above, side, turn, bullet]
//    miss  degrees between the crosshair and the victim's body (0 = on them)
//    above degrees the victim's body sat above the crosshair (negative: the crosshair was over their
//          head; 0: level with some part of the body)
//    side  degrees the crosshair was off the body sideways
//    turn  degrees the view moved during that tick (a fast turn makes the tick's angle unreliable)
//    bullet place of the shot in its spray (0 = first bullet, -1 = shot not found)
//    null when unknown. Recoil sends spray bullets up, and the demo doesn't carry the aim punch, so a
//    crosshair held under the victim later in a spray is recoil control, not luck: see LUCKY below.
//  Both from one small parser pass over the ticks before each kill (well under a second per demo),
//  stored as <id>.moves.json.
//  - reaction: ms from the victim coming into the killer's view to the killer's first aimed shot. Read
//    from the aim facts (<id>.aim.json, line of sight from the map geometry, see aim.js), so only demos
//    the Aim tab or "Analyze aim" has checked have it.
// All are stored raw per core.kills index; the thresholds below are applied at read time.
// Calibrated on the user's demos (November 2026): about 1 in 55 kills sweeps 25° or more, about 1 in 40
// has its first aimed shot within 200 ms, about 1 in 300 is lucky. First bullets almost never miss by
// more than 1.7° (97th percentile), so 3° off is a bullet that went somewhere the crosshair wasn't.
const parser = require('./parser');

const MOVES_VERSION = 2;
const SWEEP_TICKS = 16;      // a quarter second at 64 tick
const FLICK_DEG = 25;
const FAST_REACTION_MS = 200;
// miss also in units (from the kill distance): up close, lag compensation and strafing alone move the
// victim a few degrees from where the server's tick has them.
const LUCKY = { miss: 3, missUnits: 16, side: 3.5, maxTurn: 1.5, noRecoilBullets: 2, overHead: 1 };
const SPRAY = 12;            // aim.js: shots this close together belong to one spray
const FRESH = 32;            // aim.js: a first bullet comes after half a second without shooting
const BODY_RADIUS = 14;      // units
const NOT_GUNS = /grenade|flashbang|molotov|incgrenade|inferno|decoy|knife|bayonet|c4|taser|world/;
const SHOTGUNS = /^(nova|xm1014|mag7|sawedoff)$/; // pellets spread by design

const isGunKill = k => !!k.attacker && k.attacker !== k.victim && k.attackerTeam !== k.victimTeam && !NOT_GUNS.test(k.weapon || '');
const RAD = Math.PI / 180;
const wrap = d => ((d + 540) % 360) - 180;
const r1 = v => Math.round(v * 10) / 10;
const dir = (pitch, yaw) => [Math.cos(pitch * RAD) * Math.cos(yaw * RAD), Math.cos(pitch * RAD) * Math.sin(yaw * RAD), -Math.sin(pitch * RAD)];
const between = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / RAD;

// Largest angle between the view at the kill tick and any view in the SWEEP_TICKS before it.
// views: tick -> [pitch, yaw] of the killer.
function sweepOf(views, tick) {
  const at = views.get(tick);
  if (!at) return -1;
  const end = dir(at[0], at[1]);
  let max = 0;
  for (let j = 1; j <= SWEEP_TICKS; j++) {
    const v = views.get(tick - j);
    if (v) max = Math.max(max, between(end, dir(v[0], v[1])));
  }
  return r1(max);
}

// The crosshair against the victim's body. a, a0: the killer at the kill tick and the tick before
// ({ X, Y, Z, pitch, yaw, duck_amount }); v: the victim the tick before (still alive).
function crosshairOn(a, a0, v) {
  const eye = [a.X, a.Y, a.Z + (a.duck_amount > 0.5 ? 46 : 64)];
  const view = dir(a.pitch, a.yaw);
  const top = v.Z + (v.duck_amount > 0.5 ? 50 : 68), bottom = v.Z + 10;
  let best = Infinity, dist = 1;
  for (let z = bottom; z <= top; z += 2) {
    const w = [v.X - eye[0], v.Y - eye[1], z - eye[2]], len = Math.hypot(w[0], w[1], w[2]) || 1;
    const ang = between(view, [w[0] / len, w[1] / len, w[2] / len]);
    if (ang < best) { best = ang; dist = len; }
  }
  const radius = Math.atan(BODY_RADIUS / dist) / RAD;
  const flat = Math.hypot(v.X - eye[0], v.Y - eye[1]) || 1;
  const pitchTop = -Math.atan2(top - eye[2], flat) / RAD, pitchBottom = -Math.atan2(bottom - eye[2], flat) / RAD;
  const above = a.pitch < pitchTop ? a.pitch - pitchTop : a.pitch > pitchBottom ? a.pitch - pitchBottom : 0;
  const c = [v.X - eye[0], v.Y - eye[1], (top + bottom) / 2 - eye[2]];
  const pitchTo = -Math.asin(c[2] / (Math.hypot(c[0], c[1], c[2]) || 1)) / RAD;
  const side = Math.abs(wrap(Math.atan2(c[1], c[0]) / RAD - a.yaw)) * Math.cos(pitchTo * RAD);
  const turn = a0 && Number.isFinite(a0.yaw) ? Math.hypot(wrap(a.yaw - a0.yaw), a.pitch - a0.pitch) : 99;
  return { miss: Math.max(0, best - radius), above, side: Math.max(0, side - radius), turn };
}

// Place of each kill's bullet in its spray, from the shots [tick, round, steamid, x, y, z, weapon].
function bulletOf(shots, kills) {
  const by = new Map();
  for (const s of shots || []) (by.get(s[2]) || by.set(s[2], []).get(s[2])).push(s);
  return kills.map(k => {
    const list = by.get(k.attacker);
    if (!list) return -1;
    let i = -1;
    for (let j = 0; j < list.length && list[j][0] <= k.tick; j++) if (list[j][0] >= k.tick - 1) i = j;
    if (i < 0) return -1;
    let n = 0;
    while (i - n > 0 && list[i - n][0] - list[i - n - 1][0] <= SPRAY && list[i - n][6] === list[i - n - 1][6]) n++;
    return n;
  });
}

// shots: the demo's weapon_fire tuples (events.shots); read from the demo when not given.
function extractKillMoves(file, core, shots = null) {
  const guns = core.kills.map(isGunKill);
  const ticks = new Set();
  core.kills.forEach((k, i) => { if (guns[i]) for (let t = Math.max(1, k.tick - SWEEP_TICKS); t <= k.tick; t++) ticks.add(t); });
  const rows = new Map(); // `${tick}|${steamid}` -> row
  const views = new Map(); // steamid -> Map(tick -> [pitch, yaw])
  if (ticks.size) {
    for (const row of parser.parseTicks(file, ['pitch', 'yaw', 'X', 'Y', 'Z', 'duck_amount'], [...ticks].sort((a, b) => a - b))) {
      if (!row.steamid || !Number.isFinite(row.pitch) || !Number.isFinite(row.yaw)) continue;
      rows.set(`${row.tick}|${row.steamid}`, row);
      (views.get(row.steamid) || views.set(row.steamid, new Map()).get(row.steamid)).set(row.tick, [row.pitch, row.yaw]);
    }
  }
  if (!shots) {
    shots = parser.parseEvents(file, ['weapon_fire'], [], []).filter(e => e.user_steamid)
      .map(e => [e.tick, 0, e.user_steamid, 0, 0, 0, (e.weapon || '').replace(/^weapon_/, '')]).sort((a, b) => a[0] - b[0]);
  }
  const bullets = bulletOf(shots, core.kills);
  const sweep = core.kills.map((k, i) => (guns[i] && views.has(k.attacker) ? sweepOf(views.get(k.attacker), k.tick) : -1));
  const aim = core.kills.map((k, i) => {
    const a = guns[i] && rows.get(`${k.tick}|${k.attacker}`), v = rows.get(`${k.tick - 1}|${k.victim}`);
    if (!a || !v || !Number.isFinite(a.X) || !Number.isFinite(v.X)) return null;
    const c = crosshairOn(a, rows.get(`${k.tick - 1}|${k.attacker}`), v);
    return [r1(c.miss), r1(c.above), r1(c.side), r1(Math.min(99, c.turn)), bullets[i]];
  });
  return { version: MOVES_VERSION, sweep, aim };
}

// Per core.kills index: ms from the victim coming into view (the last time within 3 s before the kill)
// to the killer's first fresh, aimed shot within 1.5 s; null when unknown.
function reactionsOf(aim, core) {
  const tr = aim.tickrate || core.tickrate || 64;
  return core.kills.map(k => {
    const f = isGunKill(k) && aim.players?.[k.attacker];
    if (!f) return null;
    let seen = null;
    for (const e of f.eng) if (e[1] === k.victim && e[0] <= k.tick && k.tick - e[0] <= 3 * tr) seen = e[0];
    if (seen == null) return null;
    const shot = f.shots.find(s => s[0] >= seen && s[0] <= Math.min(k.tick, seen + 1.5 * tr) && (s[3] & 8) && s[4] >= FRESH);
    return shot ? Math.round((shot[0] - seen) * 1000 / tr) : null;
  });
}

// A bullet that hit where the crosshair wasn't, and not because of recoil: the first bullets of a spray
// have none; later, recoil only puts bullets above the crosshair (so the victim above it is expected),
// swaying a little sideways. A crosshair over the victim's head, or well off to their side, is luck.
function isLucky(k, x) {
  if (!x || SHOTGUNS.test(k.weapon || '')) return false;
  const [miss, above, side, turn, bullet] = x;
  if (bullet < 0 || turn > LUCKY.maxTurn || miss < LUCKY.miss) return false;
  if (Number.isFinite(k.distance) && Math.tan(miss * RAD) * k.distance * 39.37 < LUCKY.missUnits) return false; // distance is in metres
  return bullet < LUCKY.noRecoilBullets || above <= -LUCKY.overHead || side >= LUCKY.side;
}

// The kill flags highlights.js reads (k.flick, k.fastReaction, k.lucky), added to a copy of core.kills.
function markKills(kills, moves, reactions) {
  if (!moves && !reactions) return kills;
  return kills.map((k, i) => {
    const flick = (moves?.sweep?.[i] ?? -1) >= FLICK_DEG;
    const fastReaction = reactions?.[i] != null && reactions[i] <= FAST_REACTION_MS;
    const lucky = isLucky(k, moves?.aim?.[i]);
    return flick || fastReaction || lucky ? { ...k, flick, fastReaction, lucky } : k;
  });
}

module.exports = { extractKillMoves, reactionsOf, markKills, sweepOf, crosshairOn, bulletOf, isLucky, MOVES_VERSION, FLICK_DEG, FAST_REACTION_MS, LUCKY };
