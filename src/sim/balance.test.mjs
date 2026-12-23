// Balance bot simulation + economy sanity checks.
// Run: node src/sim/balance.test.mjs   (Node >= 22.6 strips TS types)
// Three play styles x 60 simulated minutes: greedy (best payback),
// random (random affordable buys), click-only (no buys, floor baseline).
// Human model: 1.5 clicks/sec sustained, shared between guest clicks and
// manual station serves. Bots prestige at the recommended reset point:
// pending stars >= max(15, 2x current stars) — first reset +150% permanent,
// later resets at least triple the star count (see DESIGN.md).

import {
  STATIONS, UPGRADES, BALANCE, createState, tick, click, buyStation,
  buyManager, buyUpgrade, pendingStars, prestige, stationCost,
  stationRawOutput, potentialCps, autoCps, clickValue, baseMultiplier,
  milestoneMultiplier, cheapestNextPurchase, offlineEarnings, grantBoost,
  serialize, deserialize,
} from './economy.ts';

const CLICK_RATE = 1.5; // sustained clicks/sec, casual-player model
const DT = 0.25;
const MINUTES = 60;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fmt = (n) => {
  const units = [[1e15, 'Qa'], [1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [v, u] of units) if (n >= v) return `${(n / v).toFixed(2)}${u}`;
  return `${Math.round(n)}`;
};
const mmss = (s) => s === null ? '  --  ' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Estimated effective coins/sec right now (auto + manual avg + clicking). */
function incomeRate(state) {
  let manual = 0;
  for (const s of STATIONS) {
    const st = state.stations[s.id];
    if (st.owned > 0 && !st.manager) {
      manual += stationRawOutput(state, s.id) * baseMultiplier(state)
        * (BALANCE.manualPayoutSec / BALANCE.manualCooldownSec);
    }
  }
  return autoCps(state) + manual + CLICK_RATE * clickValue(state);
}

/** All purchasables with cost and estimated income gain/sec (for payback). */
function candidates(state) {
  const list = [];
  const bm = baseMultiplier(state);
  const manualEff = BALANCE.manualPayoutSec / BALANCE.manualCooldownSec;
  for (const s of STATIONS) {
    const st = state.stations[s.id];
    const upMult = st.owned > 0
      ? stationRawOutput(state, s.id) / (st.owned * s.baseOutput * milestoneMultiplier(st.owned))
      : 1;
    const deltaRaw = (st.owned + 1) * s.baseOutput * milestoneMultiplier(st.owned + 1) * upMult
      - stationRawOutput(state, s.id);
    list.push({
      kind: 'station', id: s.id, cost: stationCost(state, s.id),
      gain: deltaRaw * bm * (st.manager ? 1 : manualEff),
    });
    if (st.owned > 0 && !st.manager) {
      list.push({
        kind: 'manager', id: s.id, cost: s.managerCost,
        gain: stationRawOutput(state, s.id) * bm * (1 - manualEff),
      });
    }
  }
  const income = incomeRate(state);
  for (const u of UPGRADES) {
    if (state.upgrades.includes(u.id)) continue;
    if (u.stationId && state.stations[u.stationId].owned < (u.requiresOwned ?? 0)) continue;
    let gain;
    if (u.kind === 'station') {
      const st = state.stations[u.stationId];
      gain = stationRawOutput(state, u.stationId) * bm * (st.manager ? 1 : manualEff);
    } else if (u.kind === 'global') {
      gain = income * (u.multiplier - 1);
    } else if (u.kind === 'click') {
      gain = CLICK_RATE * (clickValue(state) * (u.multiplier - 1)
        + potentialCps(state) * (u.clickCpsPct ?? 0) * bm);
    } else {
      gain = income * 0.04; // event upgrades: rough expected value
    }
    list.push({ kind: 'upgrade', id: u.id, cost: u.cost, gain });
  }
  return list.filter((c) => c.gain > 0);
}

function applyBuy(state, c) {
  if (c.kind === 'station') return buyStation(state, c.id).ok;
  if (c.kind === 'manager') return buyManager(state, c.id).ok;
  return buyUpgrade(state, c.id).ok;
}

function greedyBuy(state) {
  for (let i = 0; i < 30; i++) {
    const list = candidates(state).sort((a, b) => a.cost / a.gain - b.cost / b.gain);
    const best = list[0];
    if (!best) return;
    if (state.coins >= best.cost) { applyBuy(state, best); continue; }
    // Save for the best item only if it is much better and reachable soon.
    const affordable = list.find((c) => state.coins >= c.cost);
    if (best.cost <= state.coins + incomeRate(state) * 20
        && (!affordable || best.cost / best.gain < 0.6 * (affordable.cost / affordable.gain))) return;
    if (!affordable) return;
    applyBuy(state, affordable);
  }
}

function randomBuy(state, rng) {
  if (rng() > 0.7) return;
  const affordable = candidates(state).filter((c) => state.coins >= c.cost);
  if (affordable.length) applyBuy(state, affordable[Math.floor(rng() * affordable.length)]);
}

function simulate(strategy, seed) {
  const rng = mulberry32(seed);
  const startEpoch = 1_700_000_000_000;
  const state = createState(startEpoch);
  const unlockAt = {};
  let firstManagerAt = null;
  let firstStarAt = null;
  let firstPrestigeAt = null;
  const curve = {};
  let clickBudget = 0;

  for (let t = DT; t <= MINUTES * 60; t += DT) {
    tick(state, DT, rng, startEpoch + t * 1000);

    if (strategy !== 'clickOnly') {
      if (strategy === 'greedy') greedyBuy(state);
      else if (Math.abs(t % 1) < DT / 2) randomBuy(state, rng);
    }

    clickBudget += CLICK_RATE * DT;
    while (clickBudget >= 1) {
      clickBudget -= 1;
      if (strategy === 'clickOnly') { click(state); continue; }
      const ready = STATIONS.filter((s) => {
        const st = state.stations[s.id];
        return st.owned > 0 && !st.manager && st.manualCooldownSec <= 0;
      });
      if (ready.length && (strategy === 'greedy' || rng() < 0.7)) {
        const target = strategy === 'greedy'
          ? ready.reduce((a, b) => (stationRawOutput(state, a.id) > stationRawOutput(state, b.id) ? a : b))
          : ready[Math.floor(rng() * ready.length)];
        click(state, target.id);
      } else {
        click(state);
      }
    }

    for (const s of STATIONS) {
      if (unlockAt[s.id] === undefined && state.stations[s.id].owned > 0) unlockAt[s.id] = t;
      if (firstManagerAt === null && state.stations[s.id].manager) firstManagerAt = t;
    }
    if (firstStarAt === null && pendingStars(state) >= 1) firstStarAt = t;
    if (strategy !== 'clickOnly' && pendingStars(state) >= Math.max(BALANCE.prestigeRecommendedStars, state.stars * 2)) {
      if (prestige(state, rng).ok && firstPrestigeAt === null) firstPrestigeAt = t;
    }
    for (const m of [1, 3, 5, 10, 20, 30, 45, 60]) {
      if (curve[m] === undefined && t >= m * 60) {
        curve[m] = { lifetime: state.allTimeLifetime, autoCps: autoCps(state) };
      }
    }
  }

  const cheapest = cheapestNextPurchase(state);
  const secsToNext = Math.max(0, cheapest - state.coins) / Math.max(incomeRate(state), 1e-9);
  return { state, unlockAt, firstManagerAt, firstStarAt, firstPrestigeAt, curve, cheapest, secsToNext };
}

// ------------------------------------------------------------- sanity ---
let failures = 0;
const check = (label, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
};
{
  const s = createState(0);
  s.coins = 1000;
  check('buy milk + manager', buyStation(s, 'milkSaucer').ok && buyManager(s, 'milkSaucer').ok);
  check('milestone x2 at 10', milestoneMultiplier(10) === 2 && milestoneMultiplier(100) === 16);
  check('cost growth 1.15', Math.abs(stationCost(s, 'milkSaucer') - 15 * 1.15) < 1e-9);
  const before = s.coins;
  tick(s, 10, () => 0.99, 10000);
  check('auto income ticks', s.coins > before);
  const off = offlineEarnings(s, 100 * 3600, 20000);
  check('offline capped 8h @50%', off.creditedSec === 8 * 3600 && off.rate === 0.5);
  check('ad instant 2h grants', grantBoost(s, 'adInstant2h') > 0);
  grantBoost(s, 'adDouble4h');
  check('ad double active', autoCps(s) > autoCps(s, false));
  const round = deserialize(serialize(s), 30000);
  check('save roundtrip v1', round.coins === s.coins && round.stations.milkSaucer.manager === true);
  s.runLifetime = 4e6;
  check('pending stars sqrt formula', pendingStars(s) === 2);
  check('prestige resets run, keeps stars', prestige(s, () => 0.5).ok
    && s.stars === 2 && s.coins === 0 && s.stations.milkSaucer.owned === 0);
  const m = createState(0);
  m.coins = 100;
  buyStation(m, 'milkSaucer');
  const c1 = click(m, 'milkSaucer');
  const c2 = click(m, 'milkSaucer');
  check('manual serve + cooldown', c1.gained === 1 && c2.blocked === true);
}

// --------------------------------------------------------------- bots ---
console.log('\n=== 60-minute bot simulation (1.5 clicks/sec) ===');
const results = {};
for (const [strategy, seed] of [['greedy', 42], ['random', 7], ['clickOnly', 1]]) {
  const r = simulate(strategy, seed);
  results[strategy] = r;
  console.log(`\n[${strategy}] first manager ${mmss(r.firstManagerAt)} | 1st star ${mmss(r.firstStarAt)}`
    + ` | first prestige (>=15 stars) ${mmss(r.firstPrestigeAt)} | prestiges ${r.state.prestigeCount}`
    + ` | stars ${r.state.stars} | achievements ${r.state.achievements.length}/20`
    + ` | story ch.${r.state.storyChapter + 1}/5`);
  console.log('  unlocks: ' + STATIONS.map((s) => `${s.name} ${mmss(r.unlockAt[s.id] ?? null)}`).join(' | '));
  console.log('  curve: ' + Object.entries(r.curve)
    .map(([m, v]) => `${m}m life=${fmt(v.lifetime)} auto=${fmt(v.autoCps)}/s`).join(' | '));
  console.log(`  at 60m: coins=${fmt(r.state.coins)} cheapest next=${fmt(r.cheapest)}`
    + ` (~${r.secsToNext.toFixed(0)}s away) units=${STATIONS.reduce((n, s) => n + r.state.stations[s.id].owned, 0)}`);
}

const g = results.greedy;
console.log('\n=== acceptance ===');
check(`greedy first manager 2:00-3:30 (got ${mmss(g.firstManagerAt)})`,
  g.firstManagerAt >= 120 && g.firstManagerAt <= 210);
check(`greedy first prestige 20:00-40:00 (got ${mmss(g.firstPrestigeAt)})`,
  g.firstPrestigeAt >= 1200 && g.firstPrestigeAt <= 2400);
check('greedy unlocks all 8 stations within 60m',
  STATIONS.every((s) => g.unlockAt[s.id] !== undefined));
check(`greedy not stuck at 60m (next buy ~${g.secsToNext.toFixed(0)}s away)`, g.secsToNext < 300);
check(`random not stuck at 60m (next buy ~${results.random.secsToNext.toFixed(0)}s away)`,
  results.random.secsToNext < 600);

process.exit(failures ? 1 : 0);
