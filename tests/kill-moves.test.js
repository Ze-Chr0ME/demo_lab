const test = require('node:test');
const assert = require('node:assert/strict');
const { sweepOf, reactionsOf, markKills, crosshairOn, bulletOf, isLucky, FLICK_DEG } = require('../src/lib/killMoves');
const { buildHighlights } = require('../src/lib/highlights');

const ME = '76561190000000001', FOE = '76561190000000002', FOE2 = '76561190000000003';
const kill = (tick, victim, extra = {}) => ({ tick, round: 1, attacker: ME, attackerTeam: 'T', victim, victimName: 'Foe', victimTeam: 'CT', weapon: 'ak47', ...extra });

test('sweepOf measures the largest turn in the quarter second before the kill, across the yaw wrap', () => {
  const views = new Map();
  for (let t = 984; t <= 1000; t++) views.set(t, [0, t < 995 ? 170 : -170]); // 20° turn through ±180
  assert.equal(sweepOf(views, 1000), 20);
  const still = new Map([[999, [5, 90]], [1000, [5, 90]]]);
  assert.equal(sweepOf(still, 1000), 0);
  assert.equal(sweepOf(new Map(), 1000), -1);
});

test('reactionsOf times the first fresh aimed shot after the victim came into view', () => {
  const core = { tickrate: 64, kills: [kill(1100, FOE), kill(2000, FOE2, { weapon: 'knife' })] };
  const aim = { tickrate: 64, players: { [ME]: {
    eng: [[900, FOE, 3, 800, 10, 1, 1], [1000, FOE, 2, 800, 10, 1, 1]],
    shots: [[1004, 0, 10, 0, 255, 0], [1008, 0, 10, 8, 255, 2]], // the first isn't aimed at anyone
  } } };
  assert.deepEqual(reactionsOf(aim, core), [125, null]); // (1008 - 1000) ticks; knife kills don't count
});

test('flick and fast reaction kills become highlights with their tags', () => {
  const core = {
    tickrate: 64, players: [{ steamid: ME, name: 'Me' }],
    rounds: [{ num: 1, startTick: 0, freezeEndTick: 64, endTick: 6400, winner: 'T', roster: { [ME]: { team: 'T', alive: true }, [FOE]: { team: 'CT', alive: true }, [FOE2]: { team: 'CT', alive: true } } }],
    kills: [kill(1000, FOE), kill(3000, FOE2)],
  };
  const opts = { minMultiKill: 3, clutch: false, minClutch: 2, specials: { flick: true, fastReaction: true }, padBefore: 3, padAfter: 2, mergeGap: 4 };
  assert.equal(buildHighlights(core, ME, opts).highlights.length, 0);
  const kills = markKills(core.kills, { sweep: [FLICK_DEG + 5, 3] }, [400, 150]);
  const [hl] = buildHighlights({ ...core, kills }, ME, opts).highlights;
  assert.deepEqual(hl.tags.map(t => t.key), ['flick', 'fastReaction']);
  assert.deepEqual(hl.kills.map(k => k.flags), [['Flick'], ['Fast reaction']]);
  assert.equal(buildHighlights({ ...core, kills }, ME, { ...opts, specials: {} }).highlights.length, 0);
});

test('crosshairOn: on the body is no miss; aimed over the head is a miss with the body below', () => {
  const a = { X: 0, Y: 0, Z: 0, pitch: 0, yaw: 0, duck_amount: 0 }, v = { X: 1000, Y: 0, Z: 0, duck_amount: 0 };
  assert.equal(crosshairOn(a, a, v).miss, 0);
  const high = crosshairOn({ ...a, pitch: -8 }, { ...a, pitch: -8 }, v); // looking 8° up
  assert.ok(high.miss > 3 && high.above < 0 && high.side === 0 && high.turn === 0);
  const wide = crosshairOn({ ...a, yaw: 6 }, { ...a, yaw: 6 }, v);
  assert.ok(wide.side > 4 && wide.above === 0);
});

test('bulletOf counts the place in the spray, per player and weapon', () => {
  const shots = [[100, 1, 'A', 0, 0, 0, 'ak47'], [108, 1, 'A', 0, 0, 0, 'ak47'], [116, 1, 'A', 0, 0, 0, 'ak47'], [117, 1, 'B', 0, 0, 0, 'ak47'], [300, 1, 'A', 0, 0, 0, 'ak47']];
  assert.deepEqual(bulletOf(shots, [{ attacker: 'A', tick: 116 }, { attacker: 'A', tick: 301 }, { attacker: 'A', tick: 200 }, { attacker: 'C', tick: 116 }]), [2, 0, -1, -1]);
});

test('isLucky: off target on the first bullets or sideways; not recoil control, flicks or shotguns', () => {
  const ak = { weapon: 'ak47', distance: 15 };
  assert.equal(isLucky(ak, [4, 2, 0, 0.2, 0]), true);   // first bullet, 4° over the body
  assert.equal(isLucky({ ...ak, distance: 3 }, [4, 2, 0, 0.2, 0]), false); // point blank: 4° is a few units
  assert.equal(isLucky(ak, [4, 6, 0, 0.2, 8]), false);  // 9th bullet, victim above the crosshair: recoil
  assert.equal(isLucky(ak, [4, 0, 3, 0.2, 8]), false);  // ... or a little to the side: recoil sway
  assert.equal(isLucky(ak, [4, 6, 4, 0.2, 8]), true);   // ... but far off to the side
  assert.equal(isLucky(ak, [4, -3, 0, 0.2, 8]), true);  // victim below the crosshair: recoil can't do that
  assert.equal(isLucky(ak, [4, 2, 0, 5, 0]), false);    // view turning fast that tick
  assert.equal(isLucky(ak, [2, 2, 0, 0.2, 0]), false);  // close enough to be spread
  assert.equal(isLucky({ weapon: 'nova' }, [6, 2, 6, 0.2, 0]), false);
  assert.equal(isLucky(ak, null), false);
  const [k] = markKills([{ ...ak }], { sweep: [0], aim: [[4, 2, 0, 0.2, 0]] }, null);
  assert.equal(k.lucky, true);
});
