// Cozy Cat Café — economy simulation. Pure logic: zero DOM / engine deps.
// All state is a plain JSON-serializable object (schema v1). Functions mutate
// the passed state and return a small result object; the render loop owns
// timing and calls tick(dt) + click() / buy*() from input.

import type {
  AchievementDef,
  BoostKind,
  BuyResult,
  ClickResult,
  EventDef,
  EventId,
  GameState,
  OfflineResult,
  PrestigeResult,
  StationDef,
  StationId,
  StationState,
  StoryChapterDef,
  TickResult,
  UpgradeDef,
} from './types.ts';

export const BALANCE = {
  costGrowth: 1.15,
  milestoneLevels: [10, 25, 50, 100],
  milestoneMultiplier: 2,
  managerCostMultiple: 20,
  clickBase: 1,
  /** Tap crit: small chance of a big payout — the moment-to-moment juice. */
  clickCritChance: 0.05,
  clickCritMultiplier: 7,
  /** Manual serve pays 1 second of station output, then cools down 4s,
   *  so a hand-served station runs at ~25% of its automated rate. Hiring
   *  the cat manager is therefore a real quadrupling, not just convenience. */
  manualPayoutSec: 1,
  manualCooldownSec: 4,
  prestigeDivisor: 1e6,
  prestigeBonusPerStar: 0.1,
  /** UI/bot guidance: prompt prestige at pending >= max(this, 2x current stars);
   *  resetting below that wastes the run (+10%/star). */
  prestigeRecommendedStars: 15,
  eventIntervalMinSec: 90,
  eventIntervalMaxSec: 150,
  firstEventAtSec: 90,
  rushMultiplier: 3,
  rushDurationSec: 30,
  goldenPawMultiplier: 10,
  goldenPawDurationSec: 15,
  vipTipPotentialCpsSec: 15,
  vipTipMin: 50,
  luckyNapOfflineRate: 1.0,
  luckyNapChargeHours: 12,
  offlineRate: 0.5,
  offlineCapSec: 8 * 3600,
  adDoubleDurationSec: 4 * 3600,
  adInstantSec: 2 * 3600,
} as const;

export const STATIONS: StationDef[] = [
  { id: 'milkSaucer', name: 'Milk Saucer', nameKey: 'station.milkSaucer.name', descKey: 'station.milkSaucer.desc', baseCost: 15, baseOutput: 1, managerCost: 300, managerNameKey: 'manager.milkSaucer.name' },
  { id: 'espresso', name: 'Espresso', nameKey: 'station.espresso.name', descKey: 'station.espresso.desc', baseCost: 100, baseOutput: 5, managerCost: 2000, managerNameKey: 'manager.espresso.name' },
  { id: 'croissantOven', name: 'Croissant Oven', nameKey: 'station.croissantOven.name', descKey: 'station.croissantOven.desc', baseCost: 600, baseOutput: 25, managerCost: 12000, managerNameKey: 'manager.croissantOven.name' },
  { id: 'cakeStand', name: 'Cake Stand', nameKey: 'station.cakeStand.name', descKey: 'station.cakeStand.desc', baseCost: 3600, baseOutput: 120, managerCost: 72000, managerNameKey: 'manager.cakeStand.name' },
  { id: 'matchaBar', name: 'Matcha Bar', nameKey: 'station.matchaBar.name', descKey: 'station.matchaBar.desc', baseCost: 20000, baseOutput: 550, managerCost: 400000, managerNameKey: 'manager.matchaBar.name' },
  { id: 'iceCreamCart', name: 'Ice Cream Cart', nameKey: 'station.iceCreamCart.name', descKey: 'station.iceCreamCart.desc', baseCost: 120000, baseOutput: 2600, managerCost: 2400000, managerNameKey: 'manager.iceCreamCart.name' },
  { id: 'rooftopTerrace', name: 'Rooftop Terrace', nameKey: 'station.rooftopTerrace.name', descKey: 'station.rooftopTerrace.desc', baseCost: 700000, baseOutput: 12000, managerCost: 14000000, managerNameKey: 'manager.rooftopTerrace.name' },
  { id: 'goldenCatStatue', name: 'Golden Cat Statue', nameKey: 'station.goldenCatStatue.name', descKey: 'station.goldenCatStatue.desc', baseCost: 4000000, baseOutput: 55000, managerCost: 80000000, managerNameKey: 'manager.goldenCatStatue.name' },
];

export const STATION_BY_ID: Record<StationId, StationDef> = Object.fromEntries(
  STATIONS.map((s) => [s.id, s]),
) as Record<StationId, StationDef>;

// 29 upgrades: 16 station (x2 at 10 / 25 owned) + 4 global + 6 click + 3 event.
const stationUpgrades: UpgradeDef[] = STATIONS.flatMap((s) => [
  {
    id: `${s.id}Mastery1`, kind: 'station' as const, stationId: s.id,
    name: `${s.name} Mastery I`, nameKey: `upgrade.${s.id}Mastery1.name`,
    descKey: `upgrade.${s.id}Mastery1.desc`,
    cost: s.baseCost * 600, requiresOwned: 10, multiplier: 2,
  },
  {
    id: `${s.id}Mastery2`, kind: 'station' as const, stationId: s.id,
    name: `${s.name} Mastery II`, nameKey: `upgrade.${s.id}Mastery2.name`,
    descKey: `upgrade.${s.id}Mastery2.desc`,
    cost: s.baseCost * 6000, requiresOwned: 25, multiplier: 2,
  },
]);

export const UPGRADES: UpgradeDef[] = [
  ...stationUpgrades,
  { id: 'cozyAmbience', kind: 'global', name: 'Cozy Ambience', nameKey: 'upgrade.cozyAmbience.name', descKey: 'upgrade.cozyAmbience.desc', cost: 5000000, multiplier: 1.5 },
  { id: 'fiveStarReviews', kind: 'global', name: 'Five-Star Reviews', nameKey: 'upgrade.fiveStarReviews.name', descKey: 'upgrade.fiveStarReviews.desc', cost: 200000000, multiplier: 1.5 },
  { id: 'catInfluencer', kind: 'global', name: 'Cat Influencer', nameKey: 'upgrade.catInfluencer.name', descKey: 'upgrade.catInfluencer.desc', cost: 5000000000, multiplier: 2 },
  { id: 'franchiseDreams', kind: 'global', name: 'Franchise Dreams', nameKey: 'upgrade.franchiseDreams.name', descKey: 'upgrade.franchiseDreams.desc', cost: 100000000000, multiplier: 2 },
  // Click line: flat multiplier tiers, later tiers also add % of potential CPS
  // so serving guests stays relevant after stations take over.
  { id: 'swiftPaws', kind: 'click', name: 'Swift Paws', nameKey: 'upgrade.swiftPaws.name', descKey: 'upgrade.swiftPaws.desc', cost: 150, multiplier: 2 },
  { id: 'latteArt', kind: 'click', name: 'Latte Art', nameKey: 'upgrade.latteArt.name', descKey: 'upgrade.latteArt.desc', cost: 2500, multiplier: 2 },
  { id: 'doubleShotService', kind: 'click', name: 'Double-Shot Service', nameKey: 'upgrade.doubleShotService.name', descKey: 'upgrade.doubleShotService.desc', cost: 30000, multiplier: 2, clickCpsPct: 0.005 },
  { id: 'goldenTray', kind: 'click', name: 'Golden Tray', nameKey: 'upgrade.goldenTray.name', descKey: 'upgrade.goldenTray.desc', cost: 400000, multiplier: 2, clickCpsPct: 0.01 },
  { id: 'celebrityBarista', kind: 'click', name: 'Celebrity Barista', nameKey: 'upgrade.celebrityBarista.name', descKey: 'upgrade.celebrityBarista.desc', cost: 5000000, multiplier: 2, clickCpsPct: 0.015 },
  { id: 'legendaryHost', kind: 'click', name: 'Legendary Host', nameKey: 'upgrade.legendaryHost.name', descKey: 'upgrade.legendaryHost.desc', cost: 60000000, multiplier: 3, clickCpsPct: 0.025 },
  // Event line: effects keyed by id in the helpers below.
  { id: 'rushHourPlus', kind: 'event', name: 'Rush Hour+', nameKey: 'upgrade.rushHourPlus.name', descKey: 'upgrade.rushHourPlus.desc', cost: 150000, multiplier: 4 / 3 },
  { id: 'vipMagnet', kind: 'event', name: 'VIP Magnet', nameKey: 'upgrade.vipMagnet.name', descKey: 'upgrade.vipMagnet.desc', cost: 2000000, multiplier: 2 },
  { id: 'goldenPawPlus', kind: 'event', name: 'Golden Paw+', nameKey: 'upgrade.goldenPawPlus.name', descKey: 'upgrade.goldenPawPlus.desc', cost: 40000000, multiplier: 1.5 },
];

export const UPGRADE_BY_ID: Record<string, UpgradeDef> = Object.fromEntries(
  UPGRADES.map((u) => [u.id, u]),
);

export const EVENTS: EventDef[] = [
  { id: 'rushHour', name: 'Rush Hour', nameKey: 'event.rushHour.name', descKey: 'event.rushHour.desc', durationSec: BALANCE.rushDurationSec },
  { id: 'vipCat', name: 'VIP Cat', nameKey: 'event.vipCat.name', descKey: 'event.vipCat.desc', durationSec: 0 },
  { id: 'goldenPaw', name: 'Golden Paw', nameKey: 'event.goldenPaw.name', descKey: 'event.goldenPaw.desc', durationSec: BALANCE.goldenPawDurationSec },
  { id: 'luckyNap', name: 'Lucky Nap', nameKey: 'event.luckyNap.name', descKey: 'event.luckyNap.desc', durationSec: 0 },
];

export const ACHIEVEMENTS: AchievementDef[] = [
  { id: 'firstCoins', name: 'First Coins', nameKey: 'achievement.firstCoins.name', descKey: 'achievement.firstCoins.desc', metric: 'allTimeLifetime', threshold: 100 },
  { id: 'busyMorning', name: 'Busy Morning', nameKey: 'achievement.busyMorning.name', descKey: 'achievement.busyMorning.desc', metric: 'allTimeLifetime', threshold: 10000 },
  { id: 'neighborhoodHit', name: 'Neighborhood Hit', nameKey: 'achievement.neighborhoodHit.name', descKey: 'achievement.neighborhoodHit.desc', metric: 'allTimeLifetime', threshold: 1000000 },
  { id: 'cityLegend', name: 'City Legend', nameKey: 'achievement.cityLegend.name', descKey: 'achievement.cityLegend.desc', metric: 'allTimeLifetime', threshold: 100000000 },
  { id: 'goldenEmpire', name: 'Golden Empire', nameKey: 'achievement.goldenEmpire.name', descKey: 'achievement.goldenEmpire.desc', metric: 'allTimeLifetime', threshold: 10000000000 },
  { id: 'tenStations', name: 'Ten Stations', nameKey: 'achievement.tenStations.name', descKey: 'achievement.tenStations.desc', metric: 'totalUnits', threshold: 10 },
  { id: 'fiftyStations', name: 'Fifty Stations', nameKey: 'achievement.fiftyStations.name', descKey: 'achievement.fiftyStations.desc', metric: 'totalUnits', threshold: 50 },
  { id: 'hundredStations', name: 'Hundred Stations', nameKey: 'achievement.hundredStations.name', descKey: 'achievement.hundredStations.desc', metric: 'totalUnits', threshold: 100 },
  { id: 'fullMenu', name: 'Full Menu', nameKey: 'achievement.fullMenu.name', descKey: 'achievement.fullMenu.desc', metric: 'stationsUnlocked', threshold: 8 },
  { id: 'firstManager', name: 'First Cat Manager', nameKey: 'achievement.firstManager.name', descKey: 'achievement.firstManager.desc', metric: 'managers', threshold: 1 },
  { id: 'fullStaff', name: 'Full Cat Staff', nameKey: 'achievement.fullStaff.name', descKey: 'achievement.fullStaff.desc', metric: 'managers', threshold: 8 },
  { id: 'hundredClicks', name: 'Warm Paws', nameKey: 'achievement.hundredClicks.name', descKey: 'achievement.hundredClicks.desc', metric: 'clicks', threshold: 100 },
  { id: 'thousandClicks', name: 'Service Machine', nameKey: 'achievement.thousandClicks.name', descKey: 'achievement.thousandClicks.desc', metric: 'clicks', threshold: 1000 },
  { id: 'eventWatcher', name: 'Event Watcher', nameKey: 'achievement.eventWatcher.name', descKey: 'achievement.eventWatcher.desc', metric: 'eventsSeen', threshold: 5 },
  { id: 'eventRegular', name: 'Event Regular', nameKey: 'achievement.eventRegular.name', descKey: 'achievement.eventRegular.desc', metric: 'eventsSeen', threshold: 25 },
  { id: 'firstStar', name: 'First Star', nameKey: 'achievement.firstStar.name', descKey: 'achievement.firstStar.desc', metric: 'stars', threshold: 1 },
  { id: 'tenStars', name: 'Ten Stars', nameKey: 'achievement.tenStars.name', descKey: 'achievement.tenStars.desc', metric: 'stars', threshold: 10 },
  { id: 'fiftyStars', name: 'Fifty Stars', nameKey: 'achievement.fiftyStars.name', descKey: 'achievement.fiftyStars.desc', metric: 'stars', threshold: 50 },
  { id: 'firstPrestige', name: 'Grand Reopening', nameKey: 'achievement.firstPrestige.name', descKey: 'achievement.firstPrestige.desc', metric: 'prestiges', threshold: 1 },
  { id: 'serialReopener', name: 'Serial Reopener', nameKey: 'achievement.serialReopener.name', descKey: 'achievement.serialReopener.desc', metric: 'prestiges', threshold: 3 },
];

export const STORY_CHAPTERS: StoryChapterDef[] = [
  {
    id: 'chapter1', unlockAtLifetime: 0, titleKey: 'story.chapter1.title',
    text: {
      en: 'Mochi the cat inherited a tiny café and one very demanding milk saucer.',
      zh: '猫咪麻薯继承了一间小咖啡馆，和一个要求很高的牛奶碟。',
    },
  },
  {
    id: 'chapter2', unlockAtLifetime: 10000, titleKey: 'story.chapter2.title',
    text: {
      en: 'Word spread: the espresso is good, and the staff nap on the counter.',
      zh: '消息传开了：这里的浓缩咖啡很好，店员还会趴在柜台上打盹。',
    },
  },
  {
    id: 'chapter3', unlockAtLifetime: 300000, titleKey: 'story.chapter3.title',
    text: {
      en: 'A food critic arrived in disguise. Mochi recognized the sunglasses immediately.',
      zh: '一位美食评论家乔装到访，麻薯一眼认出了那副墨镜。',
    },
  },
  {
    id: 'chapter4', unlockAtLifetime: 10000000, titleKey: 'story.chapter4.title',
    text: {
      en: 'The rooftop terrace opened, and every cat in the neighborhood claimed a sunbeam.',
      zh: '屋顶露台开业了，附近所有的猫都占了一块阳光。',
    },
  },
  {
    id: 'chapter5', unlockAtLifetime: 250000000, titleKey: 'story.chapter5.title',
    text: {
      en: 'They raised the Golden Cat Statue. Mochi pretended not to care, then napped on it.',
      zh: '金猫雕像立起来了。麻薯假装不在意，然后趴在上面睡了一觉。',
    },
  },
];

// ---------------------------------------------------------------- state ---

function emptyStations(): Record<StationId, StationState> {
  return Object.fromEntries(
    STATIONS.map((s) => [s.id, { owned: 0, manager: false, manualCooldownSec: 0 }]),
  ) as Record<StationId, StationState>;
}

export function createState(nowEpochMs: number = Date.now()): GameState {
  return {
    schemaVersion: 1,
    coins: 0,
    runLifetime: 0,
    allTimeLifetime: 0,
    stars: 0,
    prestigeCount: 0,
    stations: emptyStations(),
    upgrades: [],
    achievements: [],
    storyChapter: 0,
    totalClicks: 0,
    eventsSeen: 0,
    timeSec: 0,
    nextEventAtSec: BALANCE.firstEventAtSec,
    rushUntilSec: 0,
    goldenPawUntilSec: 0,
    adBoostUntilSec: 0,
    luckyNapUntilEpochMs: 0,
    lastSeenEpochMs: nowEpochMs,
    createdAtEpochMs: nowEpochMs,
  };
}

export function serialize(state: GameState): string {
  return JSON.stringify(state);
}

/** Migration placeholder: v1 is current; older/unknown saves are upgraded
 *  field-by-field onto a fresh state so missing fields get defaults. */
export function migrateSave(raw: unknown, nowEpochMs: number = Date.now()): GameState {
  if (typeof raw !== 'object' || raw === null) throw new Error('invalid save: not an object');
  const data = raw as Partial<GameState>;
  switch (data.schemaVersion) {
    case 1:
    case undefined: {
      const base = createState(nowEpochMs);
      const merged: GameState = { ...base, ...data, schemaVersion: 1 };
      merged.stations = { ...emptyStations(), ...(data.stations ?? {}) };
      merged.upgrades = Array.isArray(data.upgrades) ? data.upgrades : [];
      merged.achievements = Array.isArray(data.achievements) ? data.achievements : [];
      return merged;
    }
    default:
      throw new Error(`unsupported save schemaVersion: ${String(data.schemaVersion)}`);
  }
}

export function deserialize(json: string, nowEpochMs: number = Date.now()): GameState {
  return migrateSave(JSON.parse(json) as unknown, nowEpochMs);
}

// ------------------------------------------------------------- earnings ---

function earn(state: GameState, amount: number): number {
  if (!(amount > 0)) return 0;
  state.coins += amount;
  state.runLifetime += amount;
  state.allTimeLifetime += amount;
  return amount;
}

export function milestoneMultiplier(owned: number): number {
  let mult = 1;
  for (const level of BALANCE.milestoneLevels) {
    if (owned >= level) mult *= BALANCE.milestoneMultiplier;
  }
  return mult;
}

export function hasUpgrade(state: GameState, id: string): boolean {
  return state.upgrades.includes(id);
}

export function prestigeMultiplier(state: GameState): number {
  return 1 + BALANCE.prestigeBonusPerStar * state.stars;
}

export function globalMultiplier(state: GameState): number {
  let mult = 1;
  for (const id of state.upgrades) {
    const def = UPGRADE_BY_ID[id];
    if (def?.kind === 'global') mult *= def.multiplier;
  }
  return mult;
}

export function adMultiplier(state: GameState): number {
  return state.timeSec < state.adBoostUntilSec ? 2 : 1;
}

export function rushMultiplier(state: GameState): number {
  if (state.timeSec >= state.rushUntilSec) return 1;
  return hasUpgrade(state, 'rushHourPlus') ? 4 : BALANCE.rushMultiplier;
}

/** Prestige x global x ad. Rush is applied separately where it belongs. */
export function baseMultiplier(state: GameState): number {
  return prestigeMultiplier(state) * globalMultiplier(state) * adMultiplier(state);
}

/** Raw coins/sec of one station: units x base x milestones x its upgrades. */
export function stationRawOutput(state: GameState, id: StationId): number {
  const def = STATION_BY_ID[id];
  const st = state.stations[id];
  let mult = milestoneMultiplier(st.owned);
  for (const upId of state.upgrades) {
    const up = UPGRADE_BY_ID[upId];
    if (up?.kind === 'station' && up.stationId === id) mult *= up.multiplier;
  }
  return st.owned * def.baseOutput * mult;
}

/** Coins/sec if every owned station were automated (before multipliers). */
export function potentialCps(state: GameState): number {
  return STATIONS.reduce((sum, s) => sum + stationRawOutput(state, s.id), 0);
}

/** Effective automated coins/sec (managed stations only, excl. Rush Hour). */
export function autoCps(state: GameState, includeAd = true): number {
  const managed = STATIONS.reduce(
    (sum, s) => sum + (state.stations[s.id].manager ? stationRawOutput(state, s.id) : 0),
    0,
  );
  const mult = prestigeMultiplier(state) * globalMultiplier(state) * (includeAd ? adMultiplier(state) : 1);
  return managed * mult;
}

/** Effective value of one main "serve guest" click right now. */
export function clickValue(state: GameState): number {
  let flat = BALANCE.clickBase;
  let cpsPct = 0;
  for (const id of state.upgrades) {
    const def = UPGRADE_BY_ID[id];
    if (def?.kind === 'click') {
      flat *= def.multiplier;
      cpsPct += def.clickCpsPct ?? 0;
    }
  }
  const raw = flat + potentialCps(state) * cpsPct;
  const paw = state.timeSec < state.goldenPawUntilSec
    ? (hasUpgrade(state, 'goldenPawPlus') ? 15 : BALANCE.goldenPawMultiplier)
    : 1;
  return raw * baseMultiplier(state) * paw * rushMultiplier(state);
}

/** Effective payout for manually serving one station right now. */
export function manualPayout(state: GameState, id: StationId): number {
  return stationRawOutput(state, id) * BALANCE.manualPayoutSec
    * baseMultiplier(state) * rushMultiplier(state);
}

// ----------------------------------------------------------------- buys ---

export function stationCost(state: GameState, id: StationId, count = 1): number {
  const def = STATION_BY_ID[id];
  const owned = state.stations[id].owned;
  const g = BALANCE.costGrowth;
  return def.baseCost * Math.pow(g, owned) * ((Math.pow(g, count) - 1) / (g - 1));
}

export function buyStation(state: GameState, id: StationId, count = 1): BuyResult {
  const cost = stationCost(state, id, count);
  if (state.coins < cost) return { ok: false, cost, reason: 'insufficient' };
  state.coins -= cost;
  state.stations[id].owned += count;
  return { ok: true, cost };
}

export function buyManager(state: GameState, id: StationId): BuyResult {
  const def = STATION_BY_ID[id];
  const cost = def.managerCost;
  if (state.stations[id].manager) return { ok: false, cost, reason: 'alreadyOwned' };
  if (state.stations[id].owned === 0) return { ok: false, cost, reason: 'locked' };
  if (state.coins < cost) return { ok: false, cost, reason: 'insufficient' };
  state.coins -= cost;
  state.stations[id].manager = true;
  state.stations[id].manualCooldownSec = 0;
  return { ok: true, cost };
}

export function buyUpgrade(state: GameState, upgradeId: string): BuyResult {
  const def = UPGRADE_BY_ID[upgradeId];
  if (!def) return { ok: false, cost: 0, reason: 'unknown' };
  if (hasUpgrade(state, upgradeId)) return { ok: false, cost: def.cost, reason: 'alreadyOwned' };
  if (def.stationId && def.requiresOwned !== undefined
      && state.stations[def.stationId].owned < def.requiresOwned) {
    return { ok: false, cost: def.cost, reason: 'locked' };
  }
  if (state.coins < def.cost) return { ok: false, cost: def.cost, reason: 'insufficient' };
  state.coins -= def.cost;
  state.upgrades.push(upgradeId);
  return { ok: true, cost: def.cost };
}

/** Cheapest not-yet-owned purchasable (station unit / manager / upgrade).
 *  Used by UI hints and the balance bot's "never stuck" check. */
export function cheapestNextPurchase(state: GameState): number {
  let best = Infinity;
  for (const s of STATIONS) {
    best = Math.min(best, stationCost(state, s.id));
    if (state.stations[s.id].owned > 0 && !state.stations[s.id].manager) {
      best = Math.min(best, s.managerCost);
    }
  }
  for (const u of UPGRADES) {
    if (hasUpgrade(state, u.id)) continue;
    if (u.stationId && u.requiresOwned !== undefined
        && state.stations[u.stationId].owned < u.requiresOwned) continue;
    best = Math.min(best, u.cost);
  }
  return best;
}

// ---------------------------------------------------------------- click ---

/**
 * click(state) serves a guest (main click). click(state, stationId) manually
 * serves that station: pays 1s of its output, 4s cooldown, only while it has
 * no cat manager. Automated stations return blocked (they pay via tick).
 */
export function click(state: GameState, stationId?: StationId, rng: () => number = Math.random): ClickResult {
  if (stationId === undefined) {
    const crit = rng() < BALANCE.clickCritChance;
    const gained = earn(state, clickValue(state) * (crit ? BALANCE.clickCritMultiplier : 1));
    state.totalClicks += 1;
    return { gained, kind: 'serve', blocked: false, crit };
  }
  const st = state.stations[stationId];
  if (st.owned === 0 || st.manager || st.manualCooldownSec > 0) {
    return { gained: 0, kind: 'station', stationId, blocked: true };
  }
  const gained = earn(state, manualPayout(state, stationId));
  st.manualCooldownSec = BALANCE.manualCooldownSec;
  state.totalClicks += 1;
  return { gained, kind: 'station', stationId, blocked: false };
}

// ----------------------------------------------------------------- tick ---

function fireEvent(state: GameState, rng: () => number, nowEpochMs: number): { event: EventId; coins: number } {
  const event = EVENTS[Math.floor(rng() * EVENTS.length)]!.id;
  state.eventsSeen += 1;
  let coins = 0;
  switch (event) {
    case 'rushHour':
      state.rushUntilSec = state.timeSec
        + (hasUpgrade(state, 'rushHourPlus') ? 45 : BALANCE.rushDurationSec);
      break;
    case 'goldenPaw':
      state.goldenPawUntilSec = state.timeSec
        + (hasUpgrade(state, 'goldenPawPlus') ? 25 : BALANCE.goldenPawDurationSec);
      break;
    case 'vipCat': {
      const tip = Math.max(BALANCE.vipTipMin, potentialCps(state) * BALANCE.vipTipPotentialCpsSec)
        * prestigeMultiplier(state) * globalMultiplier(state) * adMultiplier(state)
        * (hasUpgrade(state, 'vipMagnet') ? 2 : 1);
      coins = earn(state, tip);
      break;
    }
    case 'luckyNap':
      // Return-hook: offline rate doubles for returns within the charge window.
      state.luckyNapUntilEpochMs = nowEpochMs + BALANCE.luckyNapChargeHours * 3600 * 1000;
      break;
  }
  const span = BALANCE.eventIntervalMaxSec - BALANCE.eventIntervalMinSec;
  const interval = (BALANCE.eventIntervalMinSec + rng() * span)
    * (hasUpgrade(state, 'vipMagnet') ? 0.8 : 1);
  state.nextEventAtSec = state.timeSec + interval;
  return { event, coins };
}

export function achievementMetricValue(state: GameState, metric: AchievementDef['metric']): number {
  switch (metric) {
    case 'allTimeLifetime': return state.allTimeLifetime;
    case 'runLifetime': return state.runLifetime;
    case 'totalUnits': return STATIONS.reduce((n, s) => n + state.stations[s.id].owned, 0);
    case 'managers': return STATIONS.filter((s) => state.stations[s.id].manager).length;
    case 'clicks': return state.totalClicks;
    case 'prestiges': return state.prestigeCount;
    case 'stars': return state.stars;
    case 'eventsSeen': return state.eventsSeen;
    case 'stationsUnlocked': return STATIONS.filter((s) => state.stations[s.id].owned > 0).length;
  }
}

/** Unlock any earned achievements; returns newly unlocked ids. */
export function checkAchievements(state: GameState): string[] {
  const fresh: string[] = [];
  for (const def of ACHIEVEMENTS) {
    if (state.achievements.includes(def.id)) continue;
    if (achievementMetricValue(state, def.metric) >= def.threshold) {
      state.achievements.push(def.id);
      fresh.push(def.id);
    }
  }
  return fresh;
}

/** Advance story chapter by all-time lifetime; returns new index or -1. */
export function checkStory(state: GameState): number {
  let chapter = state.storyChapter;
  for (let i = 0; i < STORY_CHAPTERS.length; i++) {
    if (state.allTimeLifetime >= STORY_CHAPTERS[i]!.unlockAtLifetime) chapter = i;
  }
  if (chapter > state.storyChapter) {
    state.storyChapter = chapter;
    return chapter;
  }
  return -1;
}

/**
 * Advance the sim by dtSec. Automated stations pay continuously; at most one
 * random event fires per tick (long absences go through offlineEarnings).
 * rng is injectable for deterministic balance bots.
 */
export function tick(
  state: GameState,
  dtSec: number,
  rng: () => number = Math.random,
  nowEpochMs: number = Date.now(),
): TickResult {
  state.timeSec += dtSec;
  state.lastSeenEpochMs = nowEpochMs;
  for (const s of STATIONS) {
    const st = state.stations[s.id];
    if (st.manualCooldownSec > 0) st.manualCooldownSec = Math.max(0, st.manualCooldownSec - dtSec);
  }
  const autoEarned = earn(state, autoCps(state) * rushMultiplier(state) * dtSec);
  let event: EventId | undefined;
  let eventCoins = 0;
  if (state.timeSec >= state.nextEventAtSec) {
    const fired = fireEvent(state, rng, nowEpochMs);
    event = fired.event;
    eventCoins = fired.coins;
  }
  return {
    autoEarned,
    event,
    eventCoins,
    newAchievements: checkAchievements(state),
    newStoryChapter: checkStory(state),
  };
}

// -------------------------------------------------------------- prestige ---

export function pendingStars(state: GameState): number {
  return Math.floor(Math.sqrt(state.runLifetime / BALANCE.prestigeDivisor));
}

/** Reset the run for pending stars. Keeps stars, achievements, story,
 *  all-time lifetime and lifetime counters. Requires >= 1 pending star. */
export function prestige(state: GameState, rng: () => number = Math.random): PrestigeResult {
  const gained = pendingStars(state);
  if (gained < 1) return { ok: false, starsGained: 0 };
  state.stars += gained;
  state.prestigeCount += 1;
  state.coins = 0;
  state.runLifetime = 0;
  state.stations = emptyStations();
  state.upgrades = [];
  state.rushUntilSec = 0;
  state.goldenPawUntilSec = 0;
  state.adBoostUntilSec = 0;
  const span = BALANCE.eventIntervalMaxSec - BALANCE.eventIntervalMinSec;
  state.nextEventAtSec = state.timeSec + BALANCE.eventIntervalMinSec + rng() * span;
  checkAchievements(state);
  return { ok: true, starsGained: gained };
}

// ------------------------------------------------------- offline & ads ---

/**
 * Credit offline earnings: managed stations only, 50% rate (100% while a
 * Lucky Nap charge is active), capped at 8 hours. Rush/ad multipliers are
 * excluded — they do not run while the player is away.
 */
export function offlineEarnings(
  state: GameState,
  elapsedSec: number,
  nowEpochMs: number = Date.now(),
): OfflineResult {
  const creditedSec = Math.min(Math.max(elapsedSec, 0), BALANCE.offlineCapSec);
  const rate = nowEpochMs < state.luckyNapUntilEpochMs
    ? BALANCE.luckyNapOfflineRate
    : BALANCE.offlineRate;
  const coins = earn(state, autoCps(state, false) * rate * creditedSec);
  state.lastSeenEpochMs = nowEpochMs;
  checkAchievements(state);
  checkStory(state);
  return { coins, creditedSec, rate };
}

/**
 * Rewarded-ad grant (adapter elsewhere): 'adDouble4h' doubles all earnings
 * for 4h of play; 'adInstant2h' instantly grants 2h of automated earnings.
 * Returns coins granted instantly (0 for the timed boost).
 */
export function grantBoost(state: GameState, kind: BoostKind): number {
  if (kind === 'adDouble4h') {
    state.adBoostUntilSec = Math.max(state.adBoostUntilSec, state.timeSec + BALANCE.adDoubleDurationSec);
    return 0;
  }
  return earn(state, autoCps(state, false) * BALANCE.adInstantSec);
}
