// Balance bot simulation + economy sanity checks.
// Run: node src/sim/balance.test.mjs   (Node >= 22.6 strips TS types)
// Three play styles x 60 simulated minutes: greedy (best payback),
// random (random affordable buys), click-only (no buys, floor baseline).
// Human model: 1.5 clicks/sec sustained, shared between guest clicks and
// manual station serves. Bots prestige at the recommended reset point:
// pending stars >= max(20, 2x current stars) — first reset +200% permanent,
// later resets at least triple the star count (see DESIGN.md).

import {
  STATIONS, UPGRADES, BALANCE, createState, tick, click, buyStation,
  buyManager, buyUpgrade, pendingStars, prestige, stationCost,
  stationRawOutput, potentialCps, autoCps, clickValue, baseMultiplier,
  milestoneMultiplier, cheapestNextPurchase, offlineEarnings, grantBoost,
  serialize, deserialize, SPECIALIZATIONS, TALENTS, specsForStation,
  pendingSpecializations, chooseSpecialization, chooseTalent, talentCount,
  manualPayout, hasSpecKind,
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

// Build routes: same greedy shopper, different choices. Click route taps a
// bit more and buys tap upgrades first; auto route hires managers first and
// taps less; event route buys event upgrades first. Spec/talent picks follow
// the route. Acceptance: 60-min lifetime spread across routes <= 2x, i.e.
// no single correct build.
const ROUTES = {
  click: {
    clickRate: 1.8, talentRoute: 'click',
    weights: { station: 1, manager: 0.7, click: 2.2, event: 0.8, global: 1 },
    specKinds: ['clickFeed', 'critLink', 'manualMaster', 'double', 'rushSurge', 'vipLink', 'pawSurge', 'managerSynergy', 'offlineCalm', 'starResonance'],
  },
  auto: {
    clickRate: 1.2, talentRoute: 'auto',
    weights: { station: 1, manager: 1.7, click: 0.7, event: 0.7, global: 1.1 },
    specKinds: ['double', 'managerSynergy', 'offlineCalm', 'starResonance', 'vipLink', 'rushSurge', 'pawSurge', 'clickFeed', 'critLink', 'manualMaster'],
  },
  event: {
    clickRate: 1.5, talentRoute: 'event',
    weights: { station: 1, manager: 1, click: 0.8, event: 3, global: 1 },
    specKinds: ['rushSurge', 'vipLink', 'pawSurge', 'double', 'managerSynergy', 'clickFeed', 'critLink', 'manualMaster', 'offlineCalm', 'starResonance'],
  },
};

function pickSpec(state, stationId, strategy, route, rng) {
  const options = specsForStation(stationId);
  let pick;
  if (strategy === 'random') pick = options[Math.floor(rng() * options.length)];
  else if (route) {
    const rank = (o) => {
      let r = route.specKinds.indexOf(o.kind);
      // Star Resonance only beats the steady branch once stars pile up.
      if (o.kind === 'starResonance' && route.talentRoute === 'auto') r = state.stars >= 60 ? -1 : 99;
      return r;
    };
    pick = [...options].sort((a, b) => rank(a) - rank(b))[0];
  } else {
    pick = (state.stars >= 60 && options.find((o) => o.kind === 'starResonance'))
      || options.find((o) => o.kind === 'double') || options[0];
  }
  chooseSpecialization(state, stationId, pick.id);
}

function pickTalent(state, strategy, route, rng) {
  const offer = state.pendingTalentOffer;
  if (!offer.length) return;
  let pick = offer[0];
  if (strategy === 'random') pick = offer[Math.floor(rng() * offer.length)];
  else if (route) {
    pick = offer.find((id) => TALENTS.find((t) => t.id === id)?.route === route.talentRoute) ?? offer[0];
  }
  chooseTalent(state, pick);
}

/** Estimated effective coins/sec right now (auto + manual avg + clicking). */
function incomeRate(state, clickRate = CLICK_RATE) {
  let manual = 0;
  for (const s of STATIONS) {
    const st = state.stations[s.id];
    if (st.owned > 0 && !st.manager) {
      manual += stationRawOutput(state, s.id) * baseMultiplier(state)
        * (BALANCE.manualPayoutSec / BALANCE.manualCooldownSec);
    }
  }
  return autoCps(state) + manual + clickRate * clickValue(state);
}

/** All purchasables with cost and estimated income gain/sec (for payback). */
function candidates(state, route = null) {
  const clickRate = route?.clickRate ?? CLICK_RATE;
  const w = route?.weights ?? {};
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
      gain: deltaRaw * bm * (st.manager ? 1 : manualEff) * (w.station ?? 1),
    });
    if (st.owned > 0 && !st.manager) {
      list.push({
        kind: 'manager', id: s.id, cost: s.managerCost,
        gain: stationRawOutput(state, s.id) * bm * (1 - manualEff) * (w.manager ?? 1),
      });
    }
  }
  const income = incomeRate(state, clickRate);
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
      gain = clickRate * (clickValue(state) * (u.multiplier - 1)
        + potentialCps(state) * (u.clickCpsPct ?? 0) * bm);
    } else {
      gain = income * 0.04; // event upgrades: rough expected value
    }
    list.push({ kind: 'upgrade', id: u.id, cost: u.cost, gain: gain * (w[u.kind] ?? 1) });
  }
  return list.filter((c) => c.gain > 0);
}

function applyBuy(state, c) {
  if (c.kind === 'station') return buyStation(state, c.id).ok;
  if (c.kind === 'manager') return buyManager(state, c.id).ok;
  return buyUpgrade(state, c.id).ok;
}

function greedyBuy(state, route = null) {
  for (let i = 0; i < 30; i++) {
    const list = candidates(state, route).sort((a, b) => a.cost / a.gain - b.cost / b.gain);
    const best = list[0];
    if (!best) return;
    if (state.coins >= best.cost) { applyBuy(state, best); continue; }
    // Save for the best item only if it is much better and reachable soon.
    const affordable = list.find((c) => state.coins >= c.cost);
    if (best.cost <= state.coins + incomeRate(state, route?.clickRate ?? CLICK_RATE) * 20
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

function simulate(strategy, seed, route = null) {
  const clickRate = route?.clickRate ?? CLICK_RATE;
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
      if (strategy === 'greedy') greedyBuy(state, route);
      else if (Math.abs(t % 1) < DT / 2) randomBuy(state, rng);
      for (const sid of pendingSpecializations(state)) pickSpec(state, sid, strategy, route, rng);
    }

    clickBudget += clickRate * DT;
    while (clickBudget >= 1) {
      clickBudget -= 1;
      if (strategy === 'clickOnly') { click(state, undefined, rng); continue; }
      const ready = STATIONS.filter((s) => {
        const st = state.stations[s.id];
        return st.owned > 0 && st.manualCooldownSec <= 0
          && (!st.manager || hasSpecKind(state, s.id, 'manualMaster'));
      });
      if (ready.length && (strategy === 'greedy' || rng() < 0.7)) {
        const target = strategy === 'greedy'
          ? ready.reduce((a, b) => (manualPayout(state, a.id) > manualPayout(state, b.id) ? a : b))
          : ready[Math.floor(rng() * ready.length)];
        click(state, target.id, rng);
      } else {
        click(state, undefined, rng);
      }
    }

    for (const s of STATIONS) {
      if (unlockAt[s.id] === undefined && state.stations[s.id].owned > 0) unlockAt[s.id] = t;
      if (firstManagerAt === null && state.stations[s.id].manager) firstManagerAt = t;
    }
    if (firstStarAt === null && pendingStars(state) >= 1) firstStarAt = t;
    if (strategy !== 'clickOnly' && pendingStars(state) >= Math.max(BALANCE.prestigeRecommendedStars, state.stars * 2)) {
      if (prestige(state, rng).ok) {
        if (firstPrestigeAt === null) firstPrestigeAt = t;
        pickTalent(state, strategy, route, rng);
      }
    }
    for (const m of [1, 3, 5, 10, 20, 30, 45, 60]) {
      if (curve[m] === undefined && t >= m * 60) {
        curve[m] = { lifetime: state.allTimeLifetime, autoCps: autoCps(state) };
      }
    }
  }

  const cheapest = cheapestNextPurchase(state);
  const secsToNext = Math.max(0, cheapest - state.coins) / Math.max(incomeRate(state, clickRate), 1e-9);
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
{ // specializations + talents
  const s = createState(0);
  check('16 specs / 9 talents, 3 routes x3', SPECIALIZATIONS.length === 16
    && TALENTS.length === 9
    && ['click', 'auto', 'event'].every((r) => TALENTS.filter((t) => t.route === r).length === 3));
  check('spec locked before 25 units', !chooseSpecialization(s, 'milkSaucer', 'milkWarmRefill').ok);
  s.stations.milkSaucer.owned = 25;
  check('spec pending at 25', pendingSpecializations(s).includes('milkSaucer'));
  const plain = click(s, undefined, () => 0.99).gained;
  check('choose spec once only', chooseSpecialization(s, 'milkSaucer', 'milkWarmRefill').ok
    && !chooseSpecialization(s, 'milkSaucer', 'milkDoubleCream').ok
    && !chooseSpecialization(s, 'espresso', 'milkDoubleCream').ok);
  const fed = click(s, undefined, () => 0.99).gained;
  check('clickFeed pays per tap', fed > plain + 10);
  const e = createState(0);
  e.stations.espresso.owned = 25;
  chooseSpecialization(e, 'espresso', 'espressoRushRoast');
  const calmRaw = stationRawOutput(e, 'espresso');
  e.rushUntilSec = 100;
  check('rushSurge spikes in Rush only', stationRawOutput(e, 'espresso') === calmRaw * 5);
  const t = createState(0);
  t.stations.rooftopTerrace.owned = 25;
  t.stations.rooftopTerrace.manager = true;
  chooseSpecialization(t, 'rooftopTerrace', 'terraceHandPoured');
  check('manualMaster serves with manager x5', click(t, 'rooftopTerrace', () => 0.99).gained > 0
    && manualPayout(t, 'rooftopTerrace') > stationRawOutput(t, 'rooftopTerrace') * 4);
  const off = (specId) => {
    const o = createState(0);
    o.stations.matchaBar.owned = 25;
    o.stations.matchaBar.manager = true;
    chooseSpecialization(o, 'matchaBar', specId);
    return offlineEarnings(o, 3600, 1000).coins;
  };
  check('offlineCalm beats double offline', off('matchaCalmShift') > off('matchaDoubleWhisk') * 2);
  // prestige draft: 3 distinct offered, pick stacks, specs reset, talent kept
  s.runLifetime = 225e6;
  const pr = prestige(s, mulberry32(3));
  check('prestige drafts 1 talent per route', pr.ok && pr.talentOffer.length === 3
    && new Set(pr.talentOffer.map((id) => TALENTS.find((t) => t.id === id).route)).size === 3);
  check('specs reset on prestige', Object.keys(s.specializations).length === 0);
  const notOffered = TALENTS.map((x) => x.id).find((id) => !pr.talentOffer.includes(id));
  check('cannot pick unoffered talent', !chooseTalent(s, notOffered).ok);
  check('pick talent', chooseTalent(s, pr.talentOffer[0]).ok
    && talentCount(s, pr.talentOffer[0]) === 1 && s.pendingTalentOffer.length === 0);
  s.talents.heavyPaws = 1;
  check('heavyPaws crit at 9%', click(s, undefined, () => 0.07).crit === true);
  s.talents.comboClaws = 1;
  let comboSeen = false;
  for (let i = 0; i < 25; i++) comboSeen = click(s, undefined, () => 0.99).combo || comboSeen;
  check('comboClaws fires on 25th tap', comboSeen);
  const ss = createState(0);
  ss.stations.milkSaucer.owned = 10;
  ss.talents.selfService = 2;
  check('selfService earns unmanaged', autoCps(ss) > 0);
  const ns = createState(0);
  ns.stations.milkSaucer.owned = 10;
  ns.stations.milkSaucer.manager = true;
  ns.talents.nightShift = 1;
  const nsOff = offlineEarnings(ns, 100 * 3600, 1000);
  check('nightShift offline 75% / 12h cap', nsOff.rate === 0.75 && nsOff.creditedSec === 12 * 3600);
  const round = deserialize(serialize(s), 30000);
  check('talents survive save roundtrip', talentCount(round, 'heavyPaws') === 1);
}

// --------------------------------------------------------------- bots ---
console.log('\n=== 60-minute bot simulation (1.5 clicks/sec) ===');
const results = {};
for (const [strategy, seed] of [['greedy', 42], ['random', 7], ['clickOnly', 1]]) {
  const r = simulate(strategy, seed);
  results[strategy] = r;
  console.log(`\n[${strategy}] first manager ${mmss(r.firstManagerAt)} | 1st star ${mmss(r.firstStarAt)}`
    + ` | first prestige (>=20 stars) ${mmss(r.firstPrestigeAt)} | prestiges ${r.state.prestigeCount}`
    + ` | stars ${r.state.stars} | achievements ${r.state.achievements.length}/20`
    + ` | story ch.${r.state.storyChapter + 1}/5`);
  console.log('  unlocks: ' + STATIONS.map((s) => `${s.name} ${mmss(r.unlockAt[s.id] ?? null)}`).join(' | '));
  console.log('  curve: ' + Object.entries(r.curve)
    .map(([m, v]) => `${m}m life=${fmt(v.lifetime)} auto=${fmt(v.autoCps)}/s`).join(' | '));
  console.log(`  at 60m: coins=${fmt(r.state.coins)} cheapest next=${fmt(r.cheapest)}`
    + ` (~${r.secsToNext.toFixed(0)}s away) units=${STATIONS.reduce((n, s) => n + r.state.stations[s.id].owned, 0)}`);
}

// ------------------------------------------------------------ routes ---
console.log('\n=== build routes: click vs auto vs event (60m, 3 seeds, median) ===');
const routeMedians = {};
for (const [name, route] of Object.entries(ROUTES)) {
  const routeSeeds = process.env.ROUTE_SEEDS ? process.env.ROUTE_SEEDS.split(',').map(Number) : [42, 7, 123];
  const runs = routeSeeds.map((seed) => simulate('greedy', seed, route));
  const lifetimes = runs.map((r) => r.state.allTimeLifetime).sort((a, b) => a - b);
  routeMedians[name] = lifetimes[Math.floor(lifetimes.length / 2)];
  const r = runs[0];
  console.log(`[${name}] median lifetime@60m=${fmt(routeMedians[name])}`
    + ` (seeds ${lifetimes.map(fmt).join(' / ')})`
    + ` | seed42: prestiges ${r.state.prestigeCount} stars ${fmt(r.state.stars)}`
    + ` talents ${JSON.stringify(r.state.talents)}`
    + ` specs ${Object.values(r.state.specializations).join(',') || 'none'}`);
}
const routeValues = Object.values(routeMedians);
const routeSpread = Math.max(...routeValues) / Math.min(...routeValues);
console.log(`route spread max/min = ${routeSpread.toFixed(2)}x (acceptance <= 2.00x)`);

const g = results.greedy;
console.log('\n=== acceptance ===');
check(`three build routes within 2x at 60m (got ${routeSpread.toFixed(2)}x)`, routeSpread <= 2);
check(`greedy first manager 2:00-3:30 (got ${mmss(g.firstManagerAt)})`,
  g.firstManagerAt >= 120 && g.firstManagerAt <= 210);
check(`greedy first prestige 18:00-40:00 (got ${mmss(g.firstPrestigeAt)})`,
  g.firstPrestigeAt >= 1080 && g.firstPrestigeAt <= 2400);
check('greedy unlocks all 8 stations within 60m',
  STATIONS.every((s) => g.unlockAt[s.id] !== undefined));
check(`greedy not stuck at 60m (next buy ~${g.secsToNext.toFixed(0)}s away)`, g.secsToNext < 300);
check(`random not stuck at 60m (next buy ~${results.random.secsToNext.toFixed(0)}s away)`,
  results.random.secsToNext < 600);

process.exit(failures ? 1 : 0);
