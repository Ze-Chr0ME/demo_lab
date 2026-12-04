const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { aimOddity, summarizeAim } = require('../src/lib/aim');
const { buildMatchStats } = require('../src/lib/stats');
const { scoreIntegrity } = require('../src/lib/integrity');

const A = '76561190000000001', B = '76561190000000002', C = '76561190000000003';
const core = {
  tickrate: 64,
  players: [{ steamid: A, name: 'Ann' }, { steamid: B, name: 'Bob' }, { steamid: C, name: 'Cat' }],
  rounds: [{ num: 1, startTick: 0, freezeEndTick: 100, endTick: 50000, winner: 'T',
    roster: { [A]: { team: 'T', alive: true }, [B]: { team: 'T', alive: true }, [C]: { team: 'CT', alive: true } } }],
  kills: [],
};

test('aimOddity flags only numbers past the thresholds, and only with enough samples', () => {
  assert.deepEqual(aimOddity({ reaction: 450, reactionN: 30, fastReactions: 0.05, timeToDamage: 520, timeToDamageN: 20, crosshair: 5, crosshairN: 40, firstBullet: 0.3, firstBulletN: 30 }), {});
  assert.deepEqual(aimOddity({ reaction: 330, reactionN: 30, fastReactions: 0.25, crosshair: 1.5, crosshairN: 40, timeToDamage: 350, timeToDamageN: 12 }),
    { reaction: 'unusual', fastReactions: 'very', crosshair: 'very', timeToDamage: 'unusual' });
  assert.deepEqual(aimOddity({ reaction: 200, reactionN: 14, fastReactions: 0.9, firstBullet: 0.9, firstBulletN: 3 }), {});
});

test('match stats count utility thrown and harm done to teammates, per side too', () => {
  const events = {
    damage: [
      { attacker: A, attackerTeam: 'T', victim: C, victimTeam: 'CT', dmg: 40, weapon: 'hegrenade' },
      { attacker: A, attackerTeam: 'T', victim: C, victimTeam: 'CT', dmg: 20, weapon: 'inferno' },
      { attacker: A, attackerTeam: 'T', victim: B, victimTeam: 'T', dmg: 30, weapon: 'ak47' },
      { attacker: A, attackerTeam: 'T', victim: B, victimTeam: 'T', dmg: 15, weapon: 'hegrenade' },
      { attacker: A, attackerTeam: 'T', victim: B, victimTeam: 'T', dmg: 8, weapon: 'molotov' },
      { attacker: A, attackerTeam: 'T', victim: A, victimTeam: 'T', dmg: 50, weapon: 'hegrenade' },
    ],
    blinds: [
      { attacker: A, attackerTeam: 'T', victim: C, victimTeam: 'CT', duration: 2.5 },
      { attacker: A, attackerTeam: 'T', victim: C, victimTeam: 'CT', duration: 0.3 },
      { attacker: A, attackerTeam: 'T', victim: B, victimTeam: 'T', duration: 1.25 },
      { attacker: A, attackerTeam: 'T', victim: A, victimTeam: 'T', duration: 3 },
    ],
    throws: [[200, 1, A, 0, 0, 0, 'flashbang'], [300, 1, A, 0, 0, 0, 'hegrenade'], [400, 1, A, 0, 0, 0, 'incgrenade'], [500, 1, A, 0, 0, 0, 'smokegrenade'], [600, 1, C, 0, 0, 0, 'molotov']],
  };
  const st = buildMatchStats(core, events, A, { sides: true });
  const a = st.teams.flatMap(t => t.players).find(p => p.steamid === A);
  assert.equal(a.damage, 60);
  assert.equal(a.heDamage, 40);
  assert.equal(a.fireDamage, 20);
  assert.equal(a.teamDamage, 53);
  assert.equal(a.teamHeDamage, 15);
  assert.equal(a.teamFireDamage, 8);
  assert.equal(a.enemiesFlashed, 1);
  assert.equal(a.enemyBlindTime, 2.5);
  assert.equal(a.teamFlashed, 1);
  assert.equal(a.teamBlindTime, 1.25);
  assert.deepEqual(a.thrown, { flash: 1, he: 1, fire: 1, smoke: 1, decoy: 0 });
  const ct = st.sides.CT.teams.flatMap(t => t.players);
  assert.equal(ct.find(p => p.steamid === A)?.thrown.flash ?? 0, 0);
  assert.equal(ct.find(p => p.steamid === C).thrown.fire, 1);
});

// 20 enemies coming into view, each shot at `delay` ticks later with a fresh, aimed first bullet.
function aimFacts(delay) {
  const eng = [], shots = [];
  for (let i = 0; i < 20; i++) {
    const t = 1000 + i * 1000;
    eng.push([t, C, 3, 800, -1, 0, 0]);
    shots.push([t + delay, 0, 0, 8, 255, 0]);
  }
  return { version: 1, tickrate: 64, weapons: ['ak47'], players: { [A]: { shots, eng }, [B]: { shots: [], eng: [] } } };
}
const facts = () => {
  const p = () => ({ aliveTicks: 40000, kills: 5, hs: 2, snaps: { list: [] }, hidden: { on: 0, n: 0, tracks: [] }, contact: { on: 0, n: 0, list: [] }, wallHits: [] });
  return { tickrate: 64, los: true, players: { [A]: p(), [B]: p(), [C]: p() } };
};

test('instant reactions raise the integrity level; normal ones do not, and no aim data shows —', () => {
  const sig = (aim, id = A) => scoreIntegrity(facts(), core, A, aim).players.find(p => p.steamid === id);
  const fast = sig(aimFacts(6)); // 94 ms
  assert.equal(fast.signals.find(s => s.key === 'reaction').level, 'very');
  assert.equal(fast.level, 'very');
  assert.match(fast.signals.find(s => s.key === 'reaction').display, /^100% · median 94 ms$/);
  const human = sig(aimFacts(28)); // 438 ms
  assert.equal(human.signals.find(s => s.key === 'reaction').level, 'normal');
  assert.equal(human.level, 'normal');
  assert.equal(sig(null).signals.find(s => s.key === 'reaction').display, '—');
  assert.equal(sig(aimFacts(6), B).signals.find(s => s.key === 'reaction').display, '—');
});

test('the Aim summary carries reaction time and its warnings', () => {
  const p = summarizeAim(aimFacts(6), core, A).players.find(x => x.steamid === A);
  assert.equal(p.reaction, 94);
  assert.equal(p.reactionN, 20);
  assert.equal(p.fastReactions, 1);
  assert.deepEqual(p.odd, { reaction: 'very', fastReactions: 'very' });
  assert.equal(p.rounds[0][9].length, 20);
});

test('scoreboard behaviour flags and integrity warnings', () => {
  const source = fs.readFileSync(require.resolve('../src/renderer/app.js'), 'utf8');
  const context = vm.createContext({ WARN_LABEL: { unusual: 'Unusual', very: 'Very unusual' } });
  vm.runInContext(source.slice(source.indexOf('const sbAvg ='), source.indexOf('const SB_LENSES =')) + source.slice(source.indexOf("// One player's integrity warning"), source.indexOf('function scoreboardView'))
    + '\nthis.SB_BEHAVIOUR = SB_BEHAVIOUR; this.SB_UTILITY = SB_UTILITY; this.integWarn = integWarn;', context);
  const flag = (k, p) => context.SB_BEHAVIOUR.find(c => c[0] === k)[5](p);
  assert.equal(flag('TDMG', { teamDamage: 99 }), null);
  assert.equal(flag('TDMG', { teamDamage: 100 }), 'unusual');
  assert.equal(flag('TK', { teamKills: 1 }), 'unusual');
  assert.equal(flag('TF', { teamFlashed: 7 }), null);
  const blind = context.SB_UTILITY.find(c => c[0] === 'Blind');
  assert.equal(blind[3]({ enemyBlindTime: 5, enemiesFlashed: 2 }), '2.50 s');
  assert.equal(blind[3]({ enemyBlindTime: 0, enemiesFlashed: 0 }), '—');
  assert.equal(context.integWarn({ level: 'normal', signals: [] }), null);
  const w = context.integWarn({ level: 'very', signals: [{ label: 'Instant reactions', display: '40%', level: 'very' }, { label: 'Wall hits', display: '0', level: 'normal' }] });
  assert.equal(w.level, 'very');
  assert.match(w.text, /Instant reactions: 40%/);
  assert.doesNotMatch(w.text, /Wall hits/);
});
