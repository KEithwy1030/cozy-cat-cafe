// Cozy Cat Café — economy simulation. Pure logic: zero DOM / engine deps.
// All state is a plain JSON-serializable object (schema v1). Functions mutate
// the passed state and return a small result object; the render loop owns
// timing and calls tick(dt) + click() / buy*() from input.

import type {
  AchievementDef,
  BoostKind,
  DilemmaDef,
  DilemmaMods,
  DilemmaOptionDef,
  DilemmaRoute,
  BuyResult,
  ClickResult,
  EventDef,
  EventId,
  GameState,
  OfflineResult,
  PrestigePreview,
  PrestigeResult,
  SpecializationDef,
  StationDef,
  StationId,
  StationState,
  StoryChapterDef,
  TalentDef,
  TickResult,
  UpgradeDef,
  WelcomeBackResult,
} from './types.ts';
// ---------- 点按目标规则（场景判定 + 经济结算共用） ----------
// 点中排队顾客 = 全额；点柜台/猫/空处 = 零收益（不再给 +1 假反馈）、不扣 combo，
// 场景用箭头指回顾客引导点对目标，口径一致不误导。
// 金色顾客：第 10 位首现，之后每 25 位一位，x10。Combo 连点攒链 +0.8%/链（封顶
// +32%），停手 tick 衰减；链跨 25 触发 8 秒 mini Rush（x3），首店员前有小高潮。
export const TAP_RULES = {
  missFactor: 0,
  goldenFactor: 10,
  goldenFirstAt: 10,
  goldenEvery: 25,
  comboPerChain: 0.008,
  comboCapChain: 40,
  comboDecayBase: 0.5,
  comboDecayRate: 0.08,
  comboRushAt: 25,
  comboRushSec: 8,
} as const;

/** 场景在 pointerdown 捕获阶段先判点中谁，click() 消费判定结算。
 *  无判定（平衡 bot / 非场景调用）默认点中普通顾客，bot 口径不变。 */
export interface TapVerdict { hit: boolean; golden: boolean; at: number }
let pendingVerdict: TapVerdict | null = null;
export function setTapVerdict(v: TapVerdict): void { pendingVerdict = v; }
// Served-guest counter for the golden/combo schedule. Kept as an extra field
// on the state object (schema stays v1; JSON save/load carries it, old saves
// default to 0) so manual station serves don't waste golden slots in bots.
function serveCount(state: GameState): number {
  return (state as unknown as { serveCount?: number }).serveCount ?? 0;
}
function bumpServeCount(state: GameState): number {
  const n = serveCount(state) + 1;
  (state as unknown as { serveCount?: number }).serveCount = n;
  return n;
}
function takeTapVerdict(now: number = Date.now()): TapVerdict | null {
  const v = pendingVerdict;
  pendingVerdict = null;
  return v && now - v.at < 600 ? v : null;
}


// Fix-J 路线再平衡：首猫提前+点按爬坡后 click 路线跑飞（5 种子中位 spread 2.36），
// 故 event/auto 专属杠杆（派对频率/附赠、专精、天赋、店员客流）上调、click 后期
// 专精/天赋下调，早期点按手感（base/combo/crit/金色）不动。目标 spread<1.6。
export const BALANCE = {
  costGrowth: 1.15,
  milestoneLevels: [10, 25, 50, 100],
  milestoneMultiplier: 2,
  managerCostMultiple: 20,
  clickBase: 1,
  /** Tap crit: small chance of a big payout — the moment-to-moment juice.
   *  x5 (was x7): golden guest + combo now carry part of the tap upside,
   *  so total tap income stays near the original curve (balance bot). */
  clickCritChance: 0.05,
  clickCritMultiplier: 5,
  /** Manual serve pays 1 second of station output, then cools down 4s,
   *  so a hand-served station runs at ~25% of its automated rate. Hiring
   *  the cat manager is therefore a real quadrupling, not just convenience. */
  manualPayoutSec: 1,
  manualCooldownSec: 4,
  prestigeDivisor: 1e6,
  /** Prestige multiplier is diminishing: 1 + K*log10(1+stars). The old
   *  linear per-star bonus compounded with sqrt star gains into 12 prestiges /
   *  4.2M stars inside one 60-min bot run (刷穿). K=2.4 keeps the first
   *  reset at 20 stars worth ~x4.2 while 200 stars is ~x6.5, not x21. */
  prestigeLogCoefficient: 2.4,
  /** Flat reopening grant on prestige (buy first station + first manager
   *  without re-grinding pure taps). Flat, never scaled by stars. */
  prestigeReopeningGrant: 150,
  /** UI/bot guidance: prompt prestige at pending >= max(this, 3x current
   *  stars). With a log multiplier, merely doubling the bank buys only
   *  ~+13% and recovery eats most of the next run (bot-measured); waiting
   *  to quadruple the bank keeps each reset a real jump. */
  prestigeRecommendedStars: 20,
  /** Talent stacks past this still count as drafted but stop adding effect,
   *  so no single talent line can compound without bound. */
  talentStackCap: 5,
  clickCritChanceCap: 0.35,
  // The countdown pill is a promise: when it ends the Cat Party starts
  // (15s, all income x3). First party at 60s lands right at the one-minute mark,
  // right after the first big order, so the hire-the-cat saving stretch
  // gets its x3 climax instead of grinding (Fix-J: first cat inside 90s).
  eventIntervalMinSec: 115,
  eventIntervalMaxSec: 145,
  firstEventAtSec: 60,
  rushMultiplier: 3,
  rushDurationSec: 15,
  goldenPawMultiplier: 10,
  goldenPawDurationSec: 15,
  vipTipPotentialCpsSec: 15,
  vipTipMin: 50,
  luckyNapOfflineRate: 1.0,
  luckyNapChargeHours: 12,
  offlineRate: 0.5,
  offlineCapSec: 8 * 3600,
  /** Hard ceiling on credited offline time however many Night Shift stacks
   *  (and however far the system clock was pushed forward). */
  offlineCapMaxSec: 24 * 3600,
  /** Dilemma cadence: first offer this long after the first manager, then
   *  one offer per interval after each pick/decline/expiry. */
  dilemmaIntervalSec: 180,
  dilemmaOfferWindowSec: 120,
  dilemmaDurationSec: 180,
  adDoubleDurationSec: 4 * 3600,
  adInstantSec: 2 * 3600,
  /** Station specialization unlock: pick 1 of 2 branches at this many units.
   *  Branch values are tuned so the steady branch (x1.62 + synergy) and the mechanism
   *  branch (expected ~x1.7-1.9 under its own playstyle, less otherwise)
   *  are a real trade-off; route bots verify no route wins by >2x. */
  specUnlockOwned: 25,
  specDoubleMultiplier: 1.62,
  specClickFeedSec: 0.55,
  specRushSurgeMultiplier: 5,
  specCritLinkSec: 9,
  specVipLinkSec: 520,
  specOfflineOnlineMultiplier: 1.35,
  specOfflineExtraMultiplier: 5,
  specPawSurgeMultiplier: 30,
  specManagerSynergyPerManager: 0.20,
  specManualMasterMultiplier: 4.5,
  specStarResonancePerStar: 0.02,
  specStarResonanceCap: 1,
  /** Manager guest service (the idle flip): once any cat manager is hired,
   *  managers auto-serve the guest queue — the same pool tapping serves.
   *  Guest pay = this share of managed stations' calm raw output, fading
   *  as managed output grows (share / (1 + managedRaw/fadeRaw)): at the
   *  first hire auto income lands at ~2-3x a normal tapping rate, while
   *  late game (station output already dwarfs tapping) the pool is a
   *  bounded bonus that cannot blow up route spread or prestige pacing. */
  managerGuestShare: 3.2,
  managerGuestFadeRaw: 25,
  /** Early path (picked right after the first station, re-picked free on
   *  prestige, switchable mid-run for coins): Golden Claw doubles tap crit
   *  damage; Quick Paws speeds manager guest service and lets unmanaged
   *  stations self-serve at this fraction. Mechanism, not percentages. */
  earlyGoldenCritMultiplier: 1.6,
  earlyQuickGuestMultiplier: 1.6,
  earlyQuickSelfServe: 0.2,
  /** Mid-run path switch cost: max(this, 25% of coins on hand) — it hurts. */
  earlySwitchMinCost: 400,
  earlySwitchCoinFraction: 0.25,
  /** Build choices (构筑深度): two early permanent-per-run decisions ride
   *  the dilemma channel (pill + first auto-pop + colored gain line) so
   *  the first 5 minutes hold real trade-offs, not just purchases.
   *  1) Cat trait, offered shortly after the first hire: Swift = tap build
   *     (click up, combo builds 2x, auto taxed); Lucky = idle build
   *     (auto up incl. guest service, unmanaged self-serve, tap taxed).
   *  2) Mini-specialization per station at 10 units (ahead of the 25-unit
   *     spec): Hand = taps feed off that station, its auto taxed;
   *     Crew = that station's auto surges, no tap feed.
   *  Both reset on prestige (re-pick every run), cost no coins, and queue
   *  ahead of regular timed dilemmas. */
  traitOfferDelaySec: 18,
  buildChoiceDelaySec: 25,
  buildChoiceReofferSec: 60,
  traitSwiftClickMult: 1.22,
  traitSwiftAutoMult: 0.9,
  traitLuckyClickMult: 0.85,
  traitLuckyAutoMult: 1.06,
  traitLuckySelfServe: 0.1,
  miniSpecUnlockOwned: 10,
  miniCrewAutoMult: 1.16,
  miniHandAutoMult: 0.85,
  miniHandFeedSec: 0.1,
  /** Build synergy （构筑共鸣）: every committed choice leaves a mark on one
   *  route (early path / cat trait / mini-spec / specialization / prestige
   *  talent stacks / timed-dilemma picks this run). Stacking marks on the
   *  SAME route raises that route's multiplier in visible tiers; spreading
   *  picks across routes forfeits the tiers. The leading route also biases
   *  the timed-dilemma pool toward cards that offer it. Funded by shaving
   *  the flat parts above (trait/mini/steady-spec/dilemma boosts) so first
   *  prestige pacing and route spread stay put (balance bot). */
  synergyTierMarks: [4, 5, 6, 7, 8],
  synergyTierMults: [1.06, 1.12, 1.18, 1.24, 1.3],
  /** Tier bonus scope per route: auto synergy touches nearly all income
   *  (stations + guest service + offline), click only tap-side income and
   *  event only party/VIP windows, so the same tier pays a scaled bonus
   *  per route or the auto build runs away (balance bot). */
  synergyBonusScale: { click: 1.6, auto: 0.25, event: 0.85 },
  /** Talent stacks / dilemma picks counted as marks, per route (caps keep
   *  either source from maxing synergy on its own). */
  synergyTalentMarkCap: 3,
  synergyDilemmaMarkCap: 3,
} as const;

export const STATIONS: StationDef[] = [
  // 首店员 120（非 20x 的 300）：盲测首猫 214 秒太晚。目标梯子已改为买首站后
  // 直指雇猫（不再先绕意式 100），120 + 首单赏金锚雇猫价，慢手陌生人
  // （0.6 点/秒、无弹窗打断）模拟中位约 65 秒雇到；一次性少 30 币不影响中后期。
  { id: 'milkSaucer', name: 'Milk Saucer', nameKey: 'station.milkSaucer.name', descKey: 'station.milkSaucer.desc', baseCost: 15, baseOutput: 1, managerCost: 120, managerNameKey: 'manager.milkSaucer.name' },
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
  { id: 'doubleShotService', kind: 'click', name: 'Double-Shot Service', nameKey: 'upgrade.doubleShotService.name', descKey: 'upgrade.doubleShotService.desc', cost: 30000, multiplier: 2, clickCpsPct: 0.004 },
  { id: 'goldenTray', kind: 'click', name: 'Golden Tray', nameKey: 'upgrade.goldenTray.name', descKey: 'upgrade.goldenTray.desc', cost: 400000, multiplier: 2, clickCpsPct: 0.008 },
  { id: 'celebrityBarista', kind: 'click', name: 'Celebrity Barista', nameKey: 'upgrade.celebrityBarista.name', descKey: 'upgrade.celebrityBarista.desc', cost: 5000000, multiplier: 2, clickCpsPct: 0.012 },
  { id: 'legendaryHost', kind: 'click', name: 'Legendary Host', nameKey: 'upgrade.legendaryHost.name', descKey: 'upgrade.legendaryHost.desc', cost: 60000000, multiplier: 3, clickCpsPct: 0.02 },
  // Event line: effects keyed by id in the helpers below.
  { id: 'rushHourPlus', kind: 'event', name: 'Rush Hour+', nameKey: 'upgrade.rushHourPlus.name', descKey: 'upgrade.rushHourPlus.desc', cost: 90000, multiplier: 4 / 3 },
  { id: 'vipMagnet', kind: 'event', name: 'VIP Magnet', nameKey: 'upgrade.vipMagnet.name', descKey: 'upgrade.vipMagnet.desc', cost: 1200000, multiplier: 2 },
  { id: 'goldenPawPlus', kind: 'event', name: 'Golden Paw+', nameKey: 'upgrade.goldenPawPlus.name', descKey: 'upgrade.goldenPawPlus.desc', cost: 24000000, multiplier: 1.5 },
  // Path switches: shown only for the path you did NOT pick; buyUpgrade
  // intercepts these ids and charges earlyPathSwitchCost instead of `cost`
  // (sentinel keeps greedy/random bots from flip-flopping paths).
  { id: 'switchGoldenClaw', kind: 'event', name: 'Switch to Golden Claw', nameKey: 'upgrade.switchGoldenClaw.name', descKey: 'upgrade.switchGoldenClaw.desc', cost: 1e18, multiplier: 1 },
  { id: 'switchQuickPaws', kind: 'event', name: 'Switch to Quick Paws', nameKey: 'upgrade.switchQuickPaws.name', descKey: 'upgrade.switchQuickPaws.desc', cost: 1e18, multiplier: 1 },
];

export const UPGRADE_BY_ID: Record<string, UpgradeDef> = Object.fromEntries(
  UPGRADES.map((u) => [u.id, u]),
);

// 16 specializations: one pair per station, picked at 25 units, reset on
// prestige so every run can branch differently. The steady branch is x1.62 (synergy tops it up for auto stackers);
// the mechanism branch only pays off if you play its way (tap / crit / event
// timing / offline / staffing / stars). Terrace and Statue have no steady
// branch at all — both sides change how the station earns.
const spec = (stationId: StationId, id: string, kind: SpecializationDef['kind'], name: string): SpecializationDef => ({
  id, stationId, kind, name,
  nameKey: `spec.${id}.name`, descKey: `spec.${id}.desc`,
});
export const SPECIALIZATIONS: SpecializationDef[] = [
  spec('milkSaucer', 'milkDoubleCream', 'double', 'Double Cream'),
  spec('milkSaucer', 'milkWarmRefill', 'clickFeed', 'Warm Refill'),
  spec('espresso', 'espressoDoubleShot', 'double', 'Double Shot'),
  spec('espresso', 'espressoRushRoast', 'rushSurge', 'Rush Roast'),
  spec('croissantOven', 'croissantButterLayers', 'double', 'Butter Layers'),
  spec('croissantOven', 'croissantGoldenCrust', 'critLink', 'Golden Crust'),
  spec('cakeStand', 'cakeDisplayDeluxe', 'double', 'Display Deluxe'),
  spec('cakeStand', 'cakeVipSlice', 'vipLink', 'VIP Slice'),
  spec('matchaBar', 'matchaDoubleWhisk', 'double', 'Double Whisk'),
  spec('matchaBar', 'matchaCalmShift', 'offlineCalm', 'Calm Shift'),
  spec('iceCreamCart', 'iceCreamDoubleScoop', 'double', 'Double Scoop'),
  spec('iceCreamCart', 'iceCreamPawSundae', 'pawSurge', 'Paw Sundae'),
  spec('rooftopTerrace', 'terraceSunnyCrew', 'managerSynergy', 'Sunny Crew'),
  spec('rooftopTerrace', 'terraceHandPoured', 'manualMaster', 'Hand-Poured'),
  spec('goldenCatStatue', 'statueRushBeacon', 'rushSurge', 'Rush Beacon'),
  spec('goldenCatStatue', 'statueStarResonance', 'starResonance', 'Star Resonance'),
];
export const SPEC_BY_ID: Record<string, SpecializationDef> = Object.fromEntries(
  SPECIALIZATIONS.map((s) => [s.id, s]),
);
export function specsForStation(id: StationId): SpecializationDef[] {
  return SPECIALIZATIONS.filter((s) => s.stationId === id);
}

// 9 prestige talents, 3 per build route. Every prestige drafts 3 at random
// and the player keeps 1 forever; re-picking stacks. Effects are mechanism
// changes (crits, combos, frenzy charge, self-service, event chaining),
// sized ~+20-30% route income per stack so routes stay within 2x.
const talent = (id: string, route: TalentDef['route'], name: string): TalentDef => ({
  id, route, name, nameKey: `talent.${id}.name`, descKey: `talent.${id}.desc`,
});
export const TALENTS: TalentDef[] = [
  talent('heavyPaws', 'click', 'Heavy Paws'),
  talent('comboClaws', 'click', 'Combo Claws'),
  talent('tapFrenzy', 'click', 'Tap Frenzy'),
  talent('catTraining', 'auto', 'Cat Training'),
  talent('selfService', 'auto', 'Self-Service Counter'),
  talent('nightShift', 'auto', 'Night Shift Cats'),
  talent('eventMagnet', 'event', 'Event Magnet'),
  talent('longEvents', 'event', 'Longer Parties'),
  talent('vipFeast', 'event', 'VIP Feast'),
];
export const TALENT_BY_ID: Record<string, TalentDef> = Object.fromEntries(
  TALENTS.map((t) => [t.id, t]),
);

// Mid/late-game dilemmas: every ~3 min after the first manager the player
// picks one of two route bets. Each option pays coins (fraction of coins on
// hand, frozen at offer) and trades one route's rate against another's for
// 180s — click builds and auto builds genuinely want opposite sides, and
// the coin sink keeps the choice from being free power. Effects expire
// before the next offer, so picks never stack.
const dilemmaOption = (
  id: string, route: DilemmaOptionDef['route'], name: string,
  clickMult: number, autoMult: number, eventMult: number, costCoinFraction: number,
): DilemmaOptionDef => ({
  id, route, name, nameKey: `dilemma.${id}.name`, descKey: `dilemma.${id}.desc`,
  clickMult, autoMult, eventMult, costCoinFraction,
  durationSec: BALANCE.dilemmaDurationSec,
});
const dilemma = (
  id: string, name: string,
  a: DilemmaOptionDef, b: DilemmaOptionDef,
): DilemmaDef => ({
  id, name, nameKey: `dilemma.${id}.name`, descKey: `dilemma.${id}.desc`,
  options: [a, b],
});
export const DILEMMAS: DilemmaDef[] = [
  dilemma('counterRushVsCrewShift', 'Counter Rush or Crew Shift',
    dilemmaOption('counterRush', 'click', 'Counter Rush', 1.95, 0.92, 1, 0.15),
    dilemmaOption('crewShift', 'auto', 'Crew Shift', 0.6, 1.3, 1, 0.15)),
  dilemma('partyFlyersVsQuietHours', 'Party Flyers or Quiet Hours',
    dilemmaOption('partyFlyers', 'event', 'Party Flyers', 0.9, 0.92, 1.45, 0.12),
    dilemmaOption('quietHours', 'auto', 'Quiet Hours', 0.7, 1.28, 0.8, 0.12)),
  dilemma('hostSpotlightVsBackRoom', 'Host Spotlight or Back Room',
    dilemmaOption('hostSpotlight', 'click', 'Host Spotlight', 1.9, 0.92, 1.15, 0.15),
    dilemmaOption('backRoomPrep', 'auto', 'Back Room Prep', 0.65, 1.32, 0.9, 0.15)),
  dilemma('goldenHourVsSteadyPaws', 'Golden Hour or Steady Paws',
    dilemmaOption('goldenHour', 'event', 'Golden Hour', 1.1, 0.92, 1.48, 0.15),
    dilemmaOption('steadyPaws', 'click', 'Steady Paws', 1.87, 0.93, 0.85, 0.15)),
  dilemma('napRotationVsTipJar', 'Nap Rotation or Tip Jar',
    dilemmaOption('napRotation', 'auto', 'Nap Rotation', 0.75, 1.34, 1, 0.18),
    dilemmaOption('tipJarTheatre', 'click', 'Tip Jar Theatre', 2.05, 0.9, 1.1, 0.18)),
  dilemma('streetParadeVsSlowRoast', 'Street Parade or Slow Roast',
    dilemmaOption('streetParade', 'event', 'Street Parade', 0.95, 0.92, 1.52, 0.18),
    dilemmaOption('slowRoast', 'auto', 'Slow Roast', 0.8, 1.36, 0.75, 0.18)),
];
export const DILEMMA_BY_ID: Record<string, DilemmaDef> = Object.fromEntries(
  DILEMMAS.map((d) => [d.id, d]),
);

// ---------- build choices: cat trait + 10-unit mini-specialization ----------
// Permanent-per-run decisions delivered through the dilemma channel (pill,
// first auto-pop, colored gain line) ahead of regular timed dilemmas.
// durationSec 0 + costCoinFraction 0: the card shows route multipliers and
// the desc carries the mechanism + "this run only" scope. Picks land in
// state.catTrait / state.miniSpecs instead of timed dilemmaMods.
export type CatTraitId = 'traitSwift' | 'traitLucky';
export type MiniSpecId = 'miniHand' | 'miniCrew';

const buildOption = (
  id: string, route: DilemmaOptionDef['route'], name: string,
  clickMult: number, autoMult: number,
): DilemmaOptionDef => ({
  id, route, name, nameKey: `dilemma.${id}.name`, descKey: `dilemma.${id}.desc`,
  clickMult, autoMult, eventMult: 1, costCoinFraction: 0, durationSec: 0,
});

export const TRAIT_DILEMMA: DilemmaDef = {
  id: 'catTrait', name: "Pick your cat's personality",
  nameKey: 'dilemma.catTrait.name', descKey: 'dilemma.catTrait.desc',
  options: [
    buildOption('traitSwift', 'click', 'Swift Paws',
      BALANCE.traitSwiftClickMult, BALANCE.traitSwiftAutoMult),
    buildOption('traitLucky', 'auto', 'Lucky Charm',
      BALANCE.traitLuckyClickMult, BALANCE.traitLuckyAutoMult),
  ],
};

export function miniSpecDilemma(stationId: StationId): DilemmaDef {
  const def = STATION_BY_ID[stationId];
  return {
    id: `miniSpec-${stationId}`, name: `${def.name} mini-specialization`,
    nameKey: `dilemma.miniSpec.${stationId}.name`,
    descKey: 'dilemma.miniSpec.desc',
    options: [
      buildOption('miniHand', 'click', 'Handmade Line', 1, BALANCE.miniHandAutoMult),
      buildOption('miniCrew', 'auto', 'Dedicated Crew', 1, BALANCE.miniCrewAutoMult),
    ],
  };
}

/** Resolve any pending-dilemma id, including dynamic build choices. */
export function dilemmaDefById(id: string): DilemmaDef | undefined {
  if (id === TRAIT_DILEMMA.id) return TRAIT_DILEMMA;
  if (id.startsWith('miniSpec-')) {
    const stationId = id.slice('miniSpec-'.length) as StationId;
    if (STATION_BY_ID[stationId]) return miniSpecDilemma(stationId);
    return undefined;
  }
  return DILEMMA_BY_ID[id];
}

export function isBuildChoiceId(id: string): boolean {
  return id === TRAIT_DILEMMA.id || id.startsWith('miniSpec-');
}

export function catTraitOf(state: GameState): CatTraitId | null {
  return state.catTrait === 'traitSwift' || state.catTrait === 'traitLucky'
    ? state.catTrait : null;
}

export function miniSpecOf(state: GameState, id: StationId): MiniSpecId | null {
  const v = state.miniSpecs?.[id];
  return v === 'miniHand' || v === 'miniCrew' ? v : null;
}

/** Next build decision waiting to be offered: trait first (needs a manager
 *  on staff), then the earliest station at 10+ units without a mini pick.
 *  Null when both layers are settled for now. */
export function pendingBuildChoice(state: GameState): DilemmaDef | null {
  if (!catTraitOf(state)) {
    return STATIONS.some((s) => state.stations[s.id].manager) ? TRAIT_DILEMMA : null;
  }
  // First three stations only: mini-specs are an early-game decision layer;
  // offering one per station per run floods the pill queue and stacks auto
  // multipliers on the big late stations (balance bot: spread 1.99).
  const station = STATIONS.slice(0, 3).find((s) => state.stations[s.id].owned >= BALANCE.miniSpecUnlockOwned
    && !miniSpecOf(state, s.id));
  return station ? miniSpecDilemma(station.id) : null;
}

/** Permanent trait multipliers (neutral until picked). */
export function traitMods(state: GameState): { clickMult: number; autoMult: number } {
  switch (catTraitOf(state)) {
    case 'traitSwift':
      return { clickMult: BALANCE.traitSwiftClickMult, autoMult: BALANCE.traitSwiftAutoMult };
    case 'traitLucky':
      return { clickMult: BALANCE.traitLuckyClickMult, autoMult: BALANCE.traitLuckyAutoMult };
    default:
      return { clickMult: 1, autoMult: 1 };
  }
}

// ---------- build synergy: route marks -> visible tier multiplier ----------
// Every committed choice marks one route. Same-route marks stack into tiers
// (BALANCE.synergyTierMarks/Mults) multiplying that route's income; a hybrid
// spread never reaches the tiers. Marks: early path, cat trait, mini-specs,
// specializations (by kind), prestige talent stacks (capped), timed-dilemma
// picks this run (capped). The UI shows the identity + tier permanently and
// previews the mark change on every choice card, so picks have a visible
// long-term consequence beyond their immediate effect.
export type BuildRoute = DilemmaRoute;
export const BUILD_ROUTES: BuildRoute[] = ['click', 'auto', 'event'];

export function specKindRoute(kind: SpecializationDef['kind']): BuildRoute {
  switch (kind) {
    case 'clickFeed': case 'critLink': case 'manualMaster': return 'click';
    case 'rushSurge': case 'vipLink': case 'pawSurge': return 'event';
    default: return 'auto'; // double / managerSynergy / offlineCalm / starResonance
  }
}

/** Route a choice option id marks, across every choice surface. */
export function buildRouteOfOption(optionId: string): BuildRoute | null {
  if (optionId === 'goldenClaw' || optionId === 'traitSwift' || optionId === 'miniHand') return 'click';
  if (optionId === 'quickPaws' || optionId === 'traitLucky' || optionId === 'miniCrew') return 'auto';
  const spec = SPEC_BY_ID[optionId];
  if (spec) return specKindRoute(spec.kind);
  const talentDef = TALENT_BY_ID[optionId];
  if (talentDef) return talentDef.route;
  for (const d of DILEMMAS) {
    const o = d.options.find((x) => x.id === optionId);
    if (o) return o.route;
  }
  return null;
}

export function routeMarks(state: GameState): Record<BuildRoute, number> {
  const marks: Record<BuildRoute, number> = { click: 0, auto: 0, event: 0 };
  const path = earlyPath(state);
  if (path) marks[path === 'goldenClaw' ? 'click' : 'auto'] += 1;
  const trait = catTraitOf(state);
  if (trait) marks[trait === 'traitSwift' ? 'click' : 'auto'] += 1;
  for (const st of STATIONS) {
    const mini = miniSpecOf(state, st.id);
    if (mini) marks[mini === 'miniHand' ? 'click' : 'auto'] += 1;
    const spec = specOf(state, st.id);
    if (spec) marks[specKindRoute(spec.kind)] += 1;
  }
  const talentMarks: Record<BuildRoute, number> = { click: 0, auto: 0, event: 0 };
  for (const [id, n] of Object.entries(state.talents ?? {})) {
    const def = TALENT_BY_ID[id];
    if (def && n > 0) talentMarks[def.route] += Math.floor(n);
  }
  for (const r of BUILD_ROUTES) {
    marks[r] += Math.min(BALANCE.synergyTalentMarkCap, talentMarks[r]);
    marks[r] += Math.min(BALANCE.synergyDilemmaMarkCap,
      Math.max(0, Math.floor(state.runDilemmaPicks?.[r] ?? 0)));
  }
  return marks;
}

/** Tier multiplier for a route with this many marks (1 below first tier),
 *  bonus scaled by how much of total income that route's multiplier touches. */
export function synergyMultForMarks(marks: number, route: BuildRoute = 'click'): number {
  let mult = 1;
  BALANCE.synergyTierMarks.forEach((need, i) => {
    if (marks >= need) mult = BALANCE.synergyTierMults[i]!;
  });
  return 1 + (mult - 1) * BALANCE.synergyBonusScale[route];
}

export function synergyMults(state: GameState): Record<BuildRoute, number> {
  const marks = routeMarks(state);
  return {
    click: synergyMultForMarks(marks.click, 'click'),
    auto: synergyMultForMarks(marks.auto, 'auto'),
    event: synergyMultForMarks(marks.event, 'event'),
  };
}

export interface BuildIdentity {
  /** Strictly-leading route, or null when tied / no marks yet. */
  route: BuildRoute | null;
  marks: Record<BuildRoute, number>;
  mults: Record<BuildRoute, number>;
  /** Leading route's current tier multiplier (1 if none / below tier). */
  mult: number;
  /** Marks the leading route needs for its next tier, null at max tier. */
  nextTierAt: number | null;
}

/** Current build identity for the HUD chip + dilemma-pool bias. */
export function buildIdentity(state: GameState): BuildIdentity {
  const marks = routeMarks(state);
  const mults = synergyMults(state);
  const sorted = [...BUILD_ROUTES].sort((a, b) => marks[b] - marks[a]);
  const route = marks[sorted[0]!] > 0 && marks[sorted[0]!] > marks[sorted[1]!]
    ? sorted[0]! : null;
  const leadMarks = route ? marks[route] : marks[sorted[0]!];
  const nextTierAt = BALANCE.synergyTierMarks.find((need) => leadMarks < need) ?? null;
  return { route, marks, mults, mult: route ? mults[route] : 1, nextTierAt };
}

/** What picking this option does to its route's marks/tier, for card preview.
 *  Talent/dilemma marks respect their caps, so a capped pick honestly shows
 *  no mark gain. Null for ids that mark no route. */
export function synergyPreview(state: GameState, optionId: string):
  { route: BuildRoute; marksBefore: number; marksAfter: number;
    multBefore: number; multAfter: number } | null {
  const route = buildRouteOfOption(optionId);
  if (!route) return null;
  const marksBefore = routeMarks(state)[route];
  let gain = 1;
  if (TALENT_BY_ID[optionId]) {
    const stacks = Object.entries(state.talents ?? {})
      .filter(([id]) => TALENT_BY_ID[id]?.route === route)
      .reduce((n, [, v]) => n + Math.max(0, Math.floor(v)), 0);
    if (stacks >= BALANCE.synergyTalentMarkCap) gain = 0;
  } else if (DILEMMAS.some((d) => d.options.some((o) => o.id === optionId))) {
    if ((state.runDilemmaPicks?.[route] ?? 0) >= BALANCE.synergyDilemmaMarkCap) gain = 0;
  }
  const marksAfter = marksBefore + gain;
  return {
    route, marksBefore, marksAfter,
    multBefore: synergyMultForMarks(marksBefore, route),
    multAfter: synergyMultForMarks(marksAfter, route),
  };
}

/** Active route modifiers: timed dilemma mods folded with the permanent
 *  cat trait and build-synergy tiers, so every existing click/auto/event
 *  site sees all three. */
export function dilemmaMods(state: GameState): DilemmaMods {
  const m = state.dilemmaMods;
  const timed = m && state.timeSec < m.untilSec
    ? m : { clickMult: 1, autoMult: 1, eventMult: 1, untilSec: 0, sourceId: '' };
  const trait = traitMods(state);
  const syn = synergyMults(state);
  if (trait.clickMult === 1 && trait.autoMult === 1
    && syn.click === 1 && syn.auto === 1 && syn.event === 1) return timed;
  return {
    clickMult: timed.clickMult * trait.clickMult * syn.click,
    autoMult: timed.autoMult * trait.autoMult * syn.auto,
    eventMult: timed.eventMult * syn.event,
    untilSec: timed.untilSec, sourceId: timed.sourceId,
  };
}

/** The dilemma on the table with frozen per-option costs, for the UI. */
export function getPendingDilemma(state: GameState):
  (DilemmaDef & { offeredAtSec: number; expiresAtSec: number;
    options: (DilemmaOptionDef & { costCoins: number })[] }) | null {
  const pending = state.pendingDilemma;
  if (!pending) return null;
  const def = dilemmaDefById(pending.id);
  if (!def) return null;
  return {
    ...def,
    offeredAtSec: pending.offeredAtSec,
    expiresAtSec: pending.expiresAtSec,
    options: def.options.map((o) => ({
      ...o, costCoins: pending.optionCosts[o.id] ?? 0,
    })) as [DilemmaOptionDef & { costCoins: number },
      DilemmaOptionDef & { costCoins: number }],
  };
}

/** Settle a dilemma pick: pay the frozen cost, apply timed route modifiers,
 *  arm the next offer. Build choices (trait / mini-spec) instead land as
 *  permanent-per-run picks and re-arm quickly while another build decision
 *  is already eligible, so early decisions arrive minutes apart, not one
 *  per dilemma interval. Insufficient coins keeps the offer on the table. */
export function chooseDilemma(state: GameState, optionId: string): BuyResult {
  const pending = state.pendingDilemma;
  if (!pending) return { ok: false, cost: 0, reason: 'locked' };
  const def = dilemmaDefById(pending.id);
  const option = def?.options.find((o) => o.id === optionId);
  if (!def || !option) return { ok: false, cost: 0, reason: 'unknown' };
  const cost = Math.max(0, pending.optionCosts[option.id] ?? 0);
  if (state.coins < cost) return { ok: false, cost, reason: 'insufficient' };
  state.coins -= cost;
  if (def.id === TRAIT_DILEMMA.id) {
    state.catTrait = option.id;
  } else if (def.id.startsWith('miniSpec-')) {
    const stationId = def.id.slice('miniSpec-'.length) as StationId;
    state.miniSpecs = { ...(state.miniSpecs ?? {}), [stationId]: option.id };
  } else {
    state.dilemmaMods = {
      clickMult: option.clickMult, autoMult: option.autoMult,
      eventMult: option.eventMult,
      untilSec: state.timeSec + option.durationSec, sourceId: option.id,
    };
    // Long-term consequence: the pick marks its route for the rest of the
    // run (synergy tiers + dilemma-pool bias), not just the timed window.
    const runPicks = { ...(state.runDilemmaPicks ?? {}) };
    runPicks[option.route] = (runPicks[option.route] ?? 0) + 1;
    state.runDilemmaPicks = runPicks;
  }
  state.pendingDilemma = null;
  state.nextDilemmaAtSec = state.timeSec + (pendingBuildChoice(state)
    ? BALANCE.buildChoiceDelaySec : BALANCE.dilemmaIntervalSec);
  state.dilemmasResolved = (state.dilemmasResolved ?? 0) + 1;
  const picks = { ...(state.dilemmaPicks ?? {}) };
  picks[option.route] = (picks[option.route] ?? 0) + 1;
  state.dilemmaPicks = picks;
  return { ok: true, cost };
}

/** Skip the dilemma on the table: no cost. Build choices return sooner —
 *  deferring a build decision must not bury it for a whole interval. */
export function declineDilemma(state: GameState): BuyResult {
  if (!state.pendingDilemma) return { ok: false, cost: 0, reason: 'locked' };
  const build = isBuildChoiceId(state.pendingDilemma.id);
  state.pendingDilemma = null;
  state.nextDilemmaAtSec = state.timeSec + (build
    ? BALANCE.buildChoiceReofferSec : BALANCE.dilemmaIntervalSec);
  return { ok: true, cost: 0 };
}

function offerDilemma(state: GameState): void {
  // Build decisions queue ahead of regular timed dilemmas.
  const seq = state.dilemmasResolved ?? 0;
  let timed = DILEMMAS[seq % DILEMMAS.length]!;
  // Synergy consequence: once a route leads at tier strength, the pool
  // bends toward cards that offer that route (never the same card twice in
  // a row), so committing to a build changes what the game offers next.
  const identity = buildIdentity(state);
  if (identity.route && identity.marks[identity.route] >= BALANCE.synergyTierMarks[0]) {
    for (let i = 0; i < DILEMMAS.length; i++) {
      const cand = DILEMMAS[(seq + i) % DILEMMAS.length]!;
      if (cand.id !== state.lastDilemmaId
        && cand.options.some((o) => o.route === identity.route)) { timed = cand; break; }
    }
  }
  const def = pendingBuildChoice(state) ?? timed;
  if (!isBuildChoiceId(def.id)) state.lastDilemmaId = def.id;
  const optionCosts: Record<string, number> = {};
  for (const o of def.options) {
    optionCosts[o.id] = Math.floor(state.coins * o.costCoinFraction);
  }
  state.pendingDilemma = {
    id: def.id, offeredAtSec: state.timeSec,
    expiresAtSec: state.timeSec + BALANCE.dilemmaOfferWindowSec, optionCosts,
  };
  state.nextDilemmaAtSec = null;
}

// Early path: the first real decision, offered the moment the first station
// is bought. Stored as an extra state field (schema stays v1, like
// serveCount); prestige clears it so each run re-picks free.
export type EarlyPathId = 'goldenClaw' | 'quickPaws';
export const EARLY_PATHS: { id: EarlyPathId; name: string; nameKey: string; descKey: string }[] = [
  { id: 'goldenClaw', name: 'Golden Claw', nameKey: 'path.goldenClaw.name', descKey: 'path.goldenClaw.desc' },
  { id: 'quickPaws', name: 'Quick Paws', nameKey: 'path.quickPaws.name', descKey: 'path.quickPaws.desc' },
];
export function earlyPath(state: GameState): EarlyPathId | null {
  const v = (state as unknown as { earlyPath?: string }).earlyPath;
  return v === 'goldenClaw' || v === 'quickPaws' ? v : null;
}
function setEarlyPath(state: GameState, id: EarlyPathId | null): void {
  (state as unknown as { earlyPath?: string | null }).earlyPath = id;
}
/** True once any station is owned and no path picked yet this run. */
export function pendingEarlyPath(state: GameState): boolean {
  return !earlyPath(state) && STATIONS.some((s) => state.stations[s.id].owned > 0);
}
export function chooseEarlyPath(state: GameState, id: string): BuyResult {
  if (!EARLY_PATHS.some((p) => p.id === id)) return { ok: false, cost: 0, reason: 'unknown' };
  if (earlyPath(state)) return { ok: false, cost: 0, reason: 'alreadyOwned' };
  if (!pendingEarlyPath(state)) return { ok: false, cost: 0, reason: 'locked' };
  setEarlyPath(state, id as EarlyPathId);
  return { ok: true, cost: 0 };
}
export function earlyPathSwitchCost(state: GameState): number {
  return Math.ceil(Math.max(BALANCE.earlySwitchMinCost,
    state.coins * BALANCE.earlySwitchCoinFraction));
}

// ---------- 张力事件：限时大单 + 猫咪派对 ----------
// 大单：大客户限时订单，30 秒内服务够数拿赏金。赏金锚定下一站价格：
// 有未开站点时 = 下一站价的 50%–60%（平静收入 20 秒量级在区间内取该值，
// 低于下限抬到 50%、高于上限压到 60%），完成即「差一口气就开新站」；
// 站点全开后无下一站，回落到 20 秒平静收入（后期口径不变）。
// 失败只损失赏金、不扣本金（场景演溜走动画）。首单在买下首站后 14 秒
// 出现，首局就有紧张时刻；之后每 55–75 秒一位（从上一单结束起算）。
// 点顾客/手动服务站点各 +1（金色顾客 +2），店员自动服务缓慢涨进度
// （封顶 0.5/s，挂机完不成早期大单，后期也得搭手）。派对：倒计时结束
// 必开 15 秒收益 x3，另有 25% 概率附赠一个旧随机事件（贵宾猫/黄金爪/
// 幸运午睡），事件升级与天赋不失效。状态存 extra 字段（schema 仍 v1，
// 同 serveCount 先例）。
// 弹窗停表：故事/二选一/任何模态弹窗打开时，场景经 setTensionPaused
// 告知 sim，tick 把大单/派对相关截止时刻整体顺延 dt——读弹窗不吃
// 限时（自动收入照常，挂机收益不罚）。平衡 bot 无场景、永不暂停。
export const TENSION = {
  bigOrderFirstDelaySec: 14,
  bigOrderIntervalMinSec: 55,
  bigOrderIntervalMaxSec: 75,
  bigOrderDurationSec: 30,
  bigOrderBountySec: 20,
  bigOrderBountyNextFrac: 0.5,
  bigOrderBountyNextCapFrac: 0.6,
  bigOrderBaseTarget: 15, // Fix-J: 20 在 30 秒内对陌生人太紧，大单赏金是开意式的跳板
  bigOrderTargetPerManager: 3,
  bigOrderTargetCap: 40,
  partyDurationSec: 15,
  partyBonusChance: 0.40,
} as const;

export interface BigOrder {
  seq: number; target: number; progress: number;
  bounty: number; endsAtSec: number;
}
interface TensionExtra {
  bigOrder?: BigOrder | null;
  nextBigOrderAtSec?: number | null;
  bigOrderSeq?: number;
  bigOrdersDone?: number;
  partyUntilSec?: number;
}
const tensionOf = (state: GameState): TensionExtra => state as unknown as TensionExtra;

export function bigOrderOf(state: GameState): BigOrder | null {
  return tensionOf(state).bigOrder ?? null;
}
export function partyLeftSec(state: GameState): number {
  return Math.max(0, (tensionOf(state).partyUntilSec ?? 0) - state.timeSec);
}
export function partyActive(state: GameState): boolean {
  return partyLeftSec(state) > 0;
}

/** 弹窗停表开关（场景轮询 .overlay.on 后写入，同 setTapVerdict 先例）。
 *  true 时 tick 顺延大单/派对截止时刻，关弹窗自动恢复。 */
let tensionPaused = false;
export function setTensionPaused(paused: boolean): void { tensionPaused = paused; }
export function isTensionPaused(): boolean { return tensionPaused; }

/** Calm income rate (auto + ~1.2 taps/s, no Rush/Party): the bounty ruler.
 *  Bounty anchors on the next station's price (see bigOrderBounty). */
export function calmIncomeRate(state: GameState): number {
  // Tap component is capped against auto income: an uncapped click ruler
  // let the tap build farm bounties worth minutes of auto income
  // (balance bot: click route ran 9x the auto route).
  const auto = autoCps(state);
  const tap = Math.min(clickValueBase(state, true, true, false) * 1.2, auto * 0.3 + 1.25);
  return auto + tap;
}

// 场景演出板：tick/click/buy 把最新张力状态与最近一次事件写进来，
// CafeScene 轮询读（场景拿不到 state 本体）。seq 变化 = 新事件发生。
export interface TensionBoard {
  partyInSec: number; partyLeftSec: number; partyMult: number;
  order: (BigOrder & { leftSec: number }) | null;
  paused: boolean;
  lastKind: 'party' | 'bigOrderSpawn' | 'bigOrderDone' | 'bigOrderFailed' | '';
  lastSeq: number; lastBounty: number; lastBonus: string; lastBonusCoins: number;
}
const board: TensionBoard = {
  partyInSec: 0, partyLeftSec: 0, partyMult: 3, order: null, paused: false,
  lastKind: '', lastSeq: 0, lastBounty: 0, lastBonus: '', lastBonusCoins: 0,
};
let boardSeq = 0;
function publishBoard(state: GameState, kind?: TensionBoard['lastKind'],
  bounty = 0, bonus = '', bonusCoins = 0): void {
  const order = bigOrderOf(state);
  board.partyInSec = Math.max(0, state.nextEventAtSec - state.timeSec);
  board.partyLeftSec = partyLeftSec(state);
  board.partyMult = hasUpgrade(state, 'rushHourPlus') ? 4 : BALANCE.rushMultiplier;
  board.order = order
    ? { ...order, leftSec: Math.max(0, order.endsAtSec - state.timeSec) } : null;
  board.paused = tensionPaused;
  if (kind) {
    board.lastKind = kind;
    board.lastSeq = ++boardSeq;
    board.lastBounty = bounty;
    board.lastBonus = bonus;
    board.lastBonusCoins = bonusCoins;
  }
}
export function getTensionBoard(): TensionBoard {
  return { ...board, order: board.order ? { ...board.order } : null };
}

function scheduleNextBigOrder(state: GameState, rng: () => number): void {
  const span = TENSION.bigOrderIntervalMaxSec - TENSION.bigOrderIntervalMinSec;
  tensionOf(state).nextBigOrderAtSec = state.timeSec
    + TENSION.bigOrderIntervalMinSec + rng() * span;
}

/** 下一站价格：第一个未开站点的开站价；全开返回 null。 */
export function nextStationPrice(state: GameState): number | null {
  const next = STATIONS.find((s) => state.stations[s.id].owned === 0);
  return next ? next.baseCost : null;
}

/** 大单赏金：锚当前目标价 50%–60%（完成差一口气达成），平静收入量级只在
 *  区间内微调；全开后回落 20 秒平静收入。还没雇到第一只猫时目标是雇猫价
 *  （目标梯子直指雇猫），赏金锚雇猫价而非下一站价，完成首单即接近翻盘。 */
export function bigOrderBounty(state: GameState): number {
  const calm = calmIncomeRate(state) * TENSION.bigOrderBountySec;
  const hirePrices = STATIONS
    .filter((s) => state.stations[s.id].owned > 0 && !state.stations[s.id].manager)
    .map((s) => s.managerCost);
  const next = managerCount(state) === 0 && hirePrices.length
    ? Math.min(...hirePrices) : nextStationPrice(state);
  if (next === null) return Math.max(1, Math.round(calm));
  const lo = next * TENSION.bigOrderBountyNextFrac;
  const hi = next * TENSION.bigOrderBountyNextCapFrac;
  return Math.max(1, Math.round(Math.min(hi, Math.max(lo, calm))));
}

function spawnBigOrder(state: GameState): void {
  const x = tensionOf(state);
  x.bigOrderSeq = (x.bigOrderSeq ?? 0) + 1;
  x.bigOrder = {
    seq: x.bigOrderSeq,
    // 首单 12 位：0.6 点/秒的慢手 30 秒内也完得成，首单赏金不落空；
    // 之后回到 15 + 每店员 3。
    target: x.bigOrderSeq === 1 ? 12 : Math.min(TENSION.bigOrderTargetCap,
      TENSION.bigOrderBaseTarget + managerCount(state) * TENSION.bigOrderTargetPerManager),
    progress: 0,
    bounty: bigOrderBounty(state),
    endsAtSec: state.timeSec + TENSION.bigOrderDurationSec,
  };
  x.nextBigOrderAtSec = null;
  publishBoard(state, 'bigOrderSpawn', x.bigOrder.bounty);
}

/** Add serve progress; completes (and pays) the moment the target is met. */
function addBigOrderProgress(state: GameState, n: number, rng: () => number): void {
  const x = tensionOf(state);
  const order = x.bigOrder;
  if (!order || n <= 0) return;
  order.progress += n;
  if (order.progress >= order.target) {
    const bounty = earn(state, order.bounty);
    x.bigOrdersDone = (x.bigOrdersDone ?? 0) + 1;
    x.bigOrder = null;
    scheduleNextBigOrder(state, rng);
    publishBoard(state, 'bigOrderDone', bounty);
  } else {
    publishBoard(state);
  }
}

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
    specializations: {},
    talents: {},
    pendingTalentOffer: [],
    tapCombo: 0,
    tapFrenzy: 0,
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
    runStartedAtSec: 0,
    pendingDilemma: null,
    nextDilemmaAtSec: null,
    dilemmaMods: null,
    dilemmasResolved: 0,
    dilemmaPicks: {},
    runDilemmaPicks: {},
    lastDilemmaId: null,
    catTrait: null,
    miniSpecs: {},
    visitStreakDays: 0,
    lastVisitDay: -1,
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
      const merged: GameState = { ...base, schemaVersion: 1 };
      // 损坏存档清洗：负数/NaN/Infinity/小数计数一律钳回合法域，
      // 未知 id 丢弃，坏字段用默认值，绝不让坏存档把 sim 带崩或刷钱。
      const cleanNum = (v: unknown, d = 0): number =>
        (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
      const cleanInt = (v: unknown, d = 0): number => Math.floor(cleanNum(v, d));
      merged.coins = cleanNum(data.coins);
      merged.runLifetime = cleanNum(data.runLifetime);
      merged.allTimeLifetime = Math.max(merged.runLifetime, cleanNum(data.allTimeLifetime));
      merged.stars = cleanInt(data.stars);
      merged.prestigeCount = cleanInt(data.prestigeCount);
      merged.storyChapter = Math.min(STORY_CHAPTERS.length - 1, cleanInt(data.storyChapter));
      merged.totalClicks = cleanInt(data.totalClicks);
      merged.eventsSeen = cleanInt(data.eventsSeen);
      merged.timeSec = cleanNum(data.timeSec);
      merged.nextEventAtSec = cleanNum(data.nextEventAtSec, base.nextEventAtSec);
      merged.rushUntilSec = cleanNum(data.rushUntilSec);
      merged.goldenPawUntilSec = cleanNum(data.goldenPawUntilSec);
      merged.adBoostUntilSec = cleanNum(data.adBoostUntilSec);
      merged.luckyNapUntilEpochMs = cleanNum(data.luckyNapUntilEpochMs);
      merged.lastSeenEpochMs = cleanNum(data.lastSeenEpochMs, nowEpochMs);
      merged.createdAtEpochMs = cleanNum(data.createdAtEpochMs, nowEpochMs);
      (merged as unknown as { serveCount?: number }).serveCount =
        cleanInt((data as { serveCount?: unknown }).serveCount);
      merged.stations = emptyStations();
      if (data.stations && typeof data.stations === 'object') {
        for (const def of STATIONS) {
          const raw = (data.stations as Record<string, unknown>)[def.id] as
            Partial<StationState> | undefined;
          if (!raw || typeof raw !== 'object') continue;
          const owned = cleanInt(raw.owned);
          merged.stations[def.id] = {
            owned,
            manager: owned > 0 && raw.manager === true, // 没开站不许有店长
            manualCooldownSec: Math.min(BALANCE.manualCooldownSec, cleanNum(raw.manualCooldownSec)),
          };
        }
      }
      merged.upgrades = Array.isArray(data.upgrades)
        ? [...new Set(data.upgrades.filter((id) => UPGRADE_BY_ID[id] && !id.startsWith('switch')))]
        : [];
      merged.achievements = Array.isArray(data.achievements)
        ? [...new Set(data.achievements.filter((id) => ACHIEVEMENTS.some((a) => a.id === id)))]
        : [];
      // Build-choice fields (added after v1 shipped): old saves get defaults,
      // unknown ids are dropped so a stale save can never wedge the sim.
      merged.specializations = {};
      if (data.specializations && typeof data.specializations === 'object') {
        for (const s of STATIONS) {
          const pick = data.specializations[s.id];
          if (pick && SPEC_BY_ID[pick]?.stationId === s.id) merged.specializations[s.id] = pick;
        }
      }
      merged.talents = {};
      if (data.talents && typeof data.talents === 'object') {
        for (const [id, n] of Object.entries(data.talents)) {
          if (TALENT_BY_ID[id] && typeof n === 'number' && n > 0) merged.talents[id] = Math.floor(n);
        }
      }
      merged.pendingTalentOffer = Array.isArray(data.pendingTalentOffer)
        ? data.pendingTalentOffer.filter((id) => TALENT_BY_ID[id]) : [];
      merged.tapCombo = Math.min(TAP_RULES.comboCapChain * 4, cleanNum(data.tapCombo));
      merged.tapFrenzy = Math.min(60, cleanNum(data.tapFrenzy));
      const ep = (data as { earlyPath?: unknown }).earlyPath;
      setEarlyPath(merged, ep === 'goldenClaw' || ep === 'quickPaws' ? ep : null);
      // Dilemma / streak / run-clock fields (added after v1 shipped): old
      // saves get defaults, unknown ids dropped, numbers clamped.
      merged.runStartedAtSec = Math.min(merged.timeSec, cleanNum(data.runStartedAtSec));
      const rawPending = data.pendingDilemma;
      const pendingDef = rawPending && typeof rawPending === 'object'
        ? dilemmaDefById(rawPending.id) : undefined;
      merged.pendingDilemma = pendingDef
        ? { id: rawPending!.id,
            offeredAtSec: cleanNum(rawPending!.offeredAtSec),
            expiresAtSec: cleanNum(rawPending!.expiresAtSec),
            optionCosts: Object.fromEntries(
              pendingDef.options.map((o) => [
                o.id, cleanNum(rawPending!.optionCosts?.[o.id]),
              ])) }
        : null;
      // Build choices (trait / mini-specs): unknown ids dropped, old saves
      // simply get offered the trait next time a manager is on staff.
      merged.catTrait = data.catTrait === 'traitSwift' || data.catTrait === 'traitLucky'
        ? data.catTrait : null;
      merged.miniSpecs = {};
      if (data.miniSpecs && typeof data.miniSpecs === 'object') {
        for (const s of STATIONS) {
          const pick = data.miniSpecs[s.id];
          if (pick === 'miniHand' || pick === 'miniCrew') merged.miniSpecs[s.id] = pick;
        }
      }
      merged.nextDilemmaAtSec = typeof data.nextDilemmaAtSec === 'number'
        && Number.isFinite(data.nextDilemmaAtSec) && data.nextDilemmaAtSec >= 0
        ? data.nextDilemmaAtSec : null;
      const rawMods = data.dilemmaMods;
      const cleanMult = (v: unknown): number =>
        (typeof v === 'number' && Number.isFinite(v) ? Math.min(3, Math.max(0.1, v)) : 1);
      merged.dilemmaMods = rawMods && typeof rawMods === 'object'
        ? { clickMult: cleanMult(rawMods.clickMult),
            autoMult: cleanMult(rawMods.autoMult),
            eventMult: cleanMult(rawMods.eventMult),
            untilSec: cleanNum(rawMods.untilSec),
            sourceId: typeof rawMods.sourceId === 'string' ? rawMods.sourceId : '' }
        : null;
      merged.dilemmasResolved = cleanInt(data.dilemmasResolved);
      merged.dilemmaPicks = {};
      if (data.dilemmaPicks && typeof data.dilemmaPicks === 'object') {
        for (const route of ['click', 'auto', 'event'] as const) {
          const n = cleanInt(data.dilemmaPicks[route]);
          if (n > 0) merged.dilemmaPicks[route] = n;
        }
      }
      merged.runDilemmaPicks = {};
      if (data.runDilemmaPicks && typeof data.runDilemmaPicks === 'object') {
        for (const route of ['click', 'auto', 'event'] as const) {
          const n = cleanInt(data.runDilemmaPicks[route]);
          if (n > 0) merged.runDilemmaPicks[route] = n;
        }
      }
      merged.lastDilemmaId = typeof data.lastDilemmaId === 'string'
        && DILEMMA_BY_ID[data.lastDilemmaId] ? data.lastDilemmaId : null;
      merged.visitStreakDays = Math.min(3650, cleanInt(data.visitStreakDays));
      merged.lastVisitDay = typeof data.lastVisitDay === 'number'
        && Number.isFinite(data.lastVisitDay) ? Math.floor(data.lastVisitDay) : -1;
      // Tension fields (big order / party): keep sane numbers, drop the rest
      // so a stale or hand-edited save can never wedge the event clocks.
      const tx = tensionOf(merged);
      const rawOrder = (data as TensionExtra).bigOrder;
      tx.bigOrder = rawOrder && typeof rawOrder === 'object'
        && [rawOrder.target, rawOrder.progress, rawOrder.bounty, rawOrder.endsAtSec]
          .every((v) => typeof v === 'number' && Number.isFinite(v))
        ? { seq: Math.max(0, Math.floor(rawOrder.seq ?? 0)),
            target: Math.max(1, Math.floor(rawOrder.target)),
            progress: Math.max(0, rawOrder.progress),
            bounty: Math.max(0, rawOrder.bounty),
            endsAtSec: Math.max(0, rawOrder.endsAtSec) }
        : null;
      const rawNext = (data as TensionExtra).nextBigOrderAtSec;
      tx.nextBigOrderAtSec = typeof rawNext === 'number' && Number.isFinite(rawNext) ? rawNext : null;
      tx.bigOrderSeq = typeof (data as TensionExtra).bigOrderSeq === 'number'
        ? (data as TensionExtra).bigOrderSeq : 0;
      tx.bigOrdersDone = typeof (data as TensionExtra).bigOrdersDone === 'number'
        ? (data as TensionExtra).bigOrdersDone : 0;
      tx.partyUntilSec = typeof (data as TensionExtra).partyUntilSec === 'number'
        ? (data as TensionExtra).partyUntilSec : 0;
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

/** Stack count of a permanent prestige talent (0 = not drafted yet). */
export function talentCount(state: GameState, id: string): number {
  return state.talents[id] ?? 0;
}

/** Stacks that actually add effect (drafted stacks past the cap are kept
 *  for display but stop compounding). All effect sites use this. */
export function effectiveTalentCount(state: GameState, id: string): number {
  return Math.min(BALANCE.talentStackCap, talentCount(state, id));
}

/** The specialization chosen for a station this run, if any. */
export function specOf(state: GameState, id: StationId): SpecializationDef | undefined {
  const pick = state.specializations[id];
  return pick ? SPEC_BY_ID[pick] : undefined;
}

export function hasSpecKind(state: GameState, id: StationId, kind: SpecializationDef['kind']): boolean {
  return specOf(state, id)?.kind === kind;
}

/** Stations at 25+ units still waiting for their specialization pick. */
export function pendingSpecializations(state: GameState): StationId[] {
  return STATIONS
    .filter((s) => state.stations[s.id].owned >= BALANCE.specUnlockOwned && !state.specializations[s.id])
    .map((s) => s.id);
}

/** Pick a station's specialization for this run. One pick per station per
 *  run; prestige clears picks so the next run can branch the other way. */
export function chooseSpecialization(state: GameState, stationId: StationId, specId: string): BuyResult {
  const def = SPEC_BY_ID[specId];
  if (!def || def.stationId !== stationId) return { ok: false, cost: 0, reason: 'unknown' };
  if (state.specializations[stationId]) return { ok: false, cost: 0, reason: 'alreadyOwned' };
  if (state.stations[stationId].owned < BALANCE.specUnlockOwned) return { ok: false, cost: 0, reason: 'locked' };
  state.specializations[stationId] = specId;
  return { ok: true, cost: 0 };
}

/** Keep 1 of the 3 talents drafted by the latest prestige. Stacks forever. */
export function chooseTalent(state: GameState, talentId: string): BuyResult {
  if (!TALENT_BY_ID[talentId]) return { ok: false, cost: 0, reason: 'unknown' };
  if (!state.pendingTalentOffer.includes(talentId)) return { ok: false, cost: 0, reason: 'locked' };
  state.talents[talentId] = talentCount(state, talentId) + 1;
  state.pendingTalentOffer = [];
  return { ok: true, cost: 0 };
}

/** Tap Frenzy talent: sustained tapping charges up to +30% all income per
 *  stack; the charge decays when you stop, so idle builds get nothing. */
export function frenzyMultiplier(state: GameState): number {
  const stacks = effectiveTalentCount(state, 'tapFrenzy');
  if (!stacks) return 1;
  return 1 + 0.0055 * stacks * Math.min(state.tapFrenzy, 60);
}

export function prestigeMultiplier(state: GameState, stars: number = state.stars): number {
  return 1 + BALANCE.prestigeLogCoefficient * Math.log10(1 + Math.max(0, stars));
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
  const base = hasUpgrade(state, 'rushHourPlus') ? 4 : BALANCE.rushMultiplier;
  return base * dilemmaMods(state).eventMult;
}

/** Prestige x global x ad x tap frenzy. Rush is applied separately. */
export function baseMultiplier(state: GameState): number {
  return prestigeMultiplier(state) * globalMultiplier(state) * adMultiplier(state)
    * frenzyMultiplier(state);
}

/** Raw coins/sec of one station: units x base x milestones x its upgrades
 *  x specialization branch x manager talents. Surge branches read the live
 *  event clocks, so raw output genuinely spikes during their event. */
export function stationRawOutput(state: GameState, id: StationId, calm = false): number {
  const def = STATION_BY_ID[id];
  const st = state.stations[id];
  let mult = milestoneMultiplier(st.owned);
  for (const upId of state.upgrades) {
    const up = UPGRADE_BY_ID[upId];
    if (up?.kind === 'station' && up.stationId === id) mult *= up.multiplier;
  }
  switch (specOf(state, id)?.kind) {
    case 'double': mult *= BALANCE.specDoubleMultiplier; break;
    case 'rushSurge':
      if (!calm && state.timeSec < state.rushUntilSec) mult *= BALANCE.specRushSurgeMultiplier;
      break;
    case 'pawSurge':
      if (!calm && state.timeSec < state.goldenPawUntilSec) mult *= BALANCE.specPawSurgeMultiplier;
      break;
    case 'offlineCalm': mult *= BALANCE.specOfflineOnlineMultiplier; break;
    case 'managerSynergy': {
      const managers = STATIONS.filter((s) => state.stations[s.id].manager).length;
      mult *= 1 + BALANCE.specManagerSynergyPerManager * managers;
      break;
    }
    case 'starResonance':
      mult *= 1 + Math.min(BALANCE.specStarResonanceCap,
        BALANCE.specStarResonancePerStar * state.stars);
      break;
    default: break; // clickFeed / critLink / vipLink / manualMaster pay via actions
  }
  if (st.manager) {
    mult *= 1 + 0.32 * effectiveTalentCount(state, 'catTraining');
    mult *= 1 + 0.12 * effectiveTalentCount(state, 'nightShift');
  }
  return st.owned * def.baseOutput * mult;
}

/** Coins/sec if every owned station were automated (before multipliers). */
export function potentialCps(state: GameState): number {
  return STATIONS.reduce((sum, s) => sum + stationRawOutput(state, s.id), 0);
}

/** Fraction of an unmanaged station that earns on its own: Self-Service
 *  talent stacks, Quick Paws early path, or Lucky trait, whichever larger. */
export function unmanagedFraction(state: GameState): number {
  const selfService = Math.min(0.65, 0.17 * effectiveTalentCount(state, 'selfService'));
  const quick = earlyPath(state) === 'quickPaws' ? BALANCE.earlyQuickSelfServe : 0;
  const lucky = catTraitOf(state) === 'traitLucky' ? BALANCE.traitLuckySelfServe : 0;
  return Math.max(selfService, quick, lucky);
}

/** Mini-spec auto factor for one station: Crew surges its auto output,
 *  Hand taxes it (the tap feed is the payoff). Raw/manual/potential are
 *  untouched, so the trade-off is exactly auto vs tapping. */
export function miniAutoFactor(state: GameState, id: StationId): number {
  switch (miniSpecOf(state, id)) {
    case 'miniCrew': return BALANCE.miniCrewAutoMult;
    case 'miniHand': return BALANCE.miniHandAutoMult;
    default: return 1;
  }
}

/** Raw automated output: managed stations in full, plus the unmanaged
 *  fraction of the rest. `offline` adds Calm Shift. */
function autoRawOutput(state: GameState, offline = false): number {
  const unmanaged = unmanagedFraction(state);
  return STATIONS.reduce((sum, s) => {
    const raw = stationRawOutput(state, s.id) * miniAutoFactor(state, s.id)
      * (offline && hasSpecKind(state, s.id, 'offlineCalm')
        ? BALANCE.specOfflineExtraMultiplier : 1);
    return sum + raw * (state.stations[s.id].manager ? 1 : unmanaged);
  }, 0);
}

export function managerCount(state: GameState): number {
  return STATIONS.filter((s) => state.stations[s.id].manager).length;
}

/** Tap value before Rush / Golden Paw event multipliers. Manager guest
 *  service pays this per auto-served guest (same pool as tapping). */
export function clickValueBase(
  state: GameState, includeAd = true, calm = false, includeFrenzy = true,
): number {
  let flat = BALANCE.clickBase;
  let cpsPct = 0;
  for (const id of state.upgrades) {
    const def = UPGRADE_BY_ID[id];
    if (def?.kind === 'click') {
      flat *= def.multiplier;
      cpsPct += def.clickCpsPct ?? 0;
    }
  }
  const potential = calm
    ? STATIONS.reduce((sum, s) => sum + stationRawOutput(state, s.id, true), 0)
    : potentialCps(state);
  // 点按随开站数爬坡：每多开一种站点 +1（开意式后点一下 +2 起、开牛角 +3…），
  // 攒雇猫钱段不再几十下 +1。加成不吃点按升级倍率，避免 click 路线跑飞
  // （三路线 spread 须 <1.6，平衡 bot 验证）。
  const stationTypes = STATIONS.filter((s) => state.stations[s.id].owned > 0).length;
  const stationBonus = Math.max(0, stationTypes - 1) * BALANCE.clickBase;
  const raw = flat + stationBonus + potential * cpsPct;
  return raw * dilemmaMods(state).clickMult
    * prestigeMultiplier(state) * globalMultiplier(state)
    * (includeAd ? adMultiplier(state) : 1)
    * (includeFrenzy ? frenzyMultiplier(state) : 1);
}

/** Coins/sec from managers auto-serving the guest queue (excl. Rush, which
 *  tick applies on top; 0 until the first manager is hired). */
export function guestServiceCps(state: GameState, includeAd = true): number {
  if (!managerCount(state)) return 0;
  // Calm raw: surge specs must not inflate guest pay during their own event.
  const managedRaw = STATIONS.reduce((sum, s) => sum
    + (state.stations[s.id].manager ? stationRawOutput(state, s.id, true) : 0), 0);
  const share = BALANCE.managerGuestShare
    / (1 + managedRaw / BALANCE.managerGuestFadeRaw);
  return managedRaw * share
    * prestigeMultiplier(state) * globalMultiplier(state)
    * (includeAd ? adMultiplier(state) : 1)
    // Trait auto multiplier covers guest service too (timed dilemma auto
    // does not): early auto income is mostly guest service, so the trait
    // card's auto number must be true from the first hire.
    * traitMods(state).autoMult
    * synergyMults(state).auto
    * (earlyPath(state) === 'quickPaws' ? BALANCE.earlyQuickGuestMultiplier : 1);
}

/** Automated coins/sec as actually paid right now: station output gets the
 *  Rush multiplier, guest service does not (managers serve at their pace;
 *  Rush is a tapping/station frenzy). Top counter + cards use this. */
export function effectiveAutoCps(state: GameState): number {
  const guest = guestServiceCps(state);
  // Cat Party is "all income x3" — guest service included. Combo mini-Rush
  // and other Rush windows keep the old rule (guest pace unchanged).
  const guestMult = partyActive(state) ? rushMultiplier(state) : 1;
  return (autoCps(state) - guest) * rushMultiplier(state) + guest * guestMult;
}

/** Effective automated coins/sec (excl. Rush Hour; incl. guest service). */
export function autoCps(state: GameState, includeAd = true): number {
  const mult = prestigeMultiplier(state) * globalMultiplier(state)
    * (includeAd ? adMultiplier(state) : 1) * frenzyMultiplier(state);
  return autoRawOutput(state) * mult * dilemmaMods(state).autoMult
    + guestServiceCps(state, includeAd);
}

/** One station's effective automated coins/sec as paid right now: its own
 *  output (full if managed, unmanaged fraction otherwise, Rush applied)
 *  plus its share of the guest-service pool (split across managed stations
 *  by calm raw output, no Rush). Sum over stations === effectiveAutoCps,
 *  so shop cards and the top rate always agree. Unmanaged stations with
 *  no self-serve fraction return exactly 0. */
export function stationAutoCps(state: GameState, id: StationId): number {
  const mult = prestigeMultiplier(state) * globalMultiplier(state)
    * adMultiplier(state) * frenzyMultiplier(state) * rushMultiplier(state);
  const st = state.stations[id];
  const own = stationRawOutput(state, id) * miniAutoFactor(state, id)
    * (st.manager ? 1 : unmanagedFraction(state))
    * mult * dilemmaMods(state).autoMult;
  if (!st.manager) return own;
  const managedRaw = STATIONS.reduce((sum, s) => sum
    + (state.stations[s.id].manager ? stationRawOutput(state, s.id, true) : 0), 0);
  const share = managedRaw > 0 ? stationRawOutput(state, id, true) / managedRaw : 0;
  const guestMult = partyActive(state) ? rushMultiplier(state) : 1;
  return own + guestServiceCps(state) * share * guestMult;
}

/** Effective value of one main "serve guest" click right now. */
export function clickValue(state: GameState): number {
  const paw = state.timeSec < state.goldenPawUntilSec
    ? (hasUpgrade(state, 'goldenPawPlus') ? 15 : BALANCE.goldenPawMultiplier)
    : 1;
  return clickValueBase(state) * paw * rushMultiplier(state);
}

/** Effective payout for manually serving one station right now.
 *  Hand-Poured specialization pays x4.5 and works even with a manager. */
export function manualPayout(state: GameState, id: StationId): number {
  const specMult = hasSpecKind(state, id, 'manualMaster')
    ? BALANCE.specManualMasterMultiplier : 1;
  return stationRawOutput(state, id) * BALANCE.manualPayoutSec * specMult
    * baseMultiplier(state) * rushMultiplier(state) * synergyMults(state).click;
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
  const firstStation = STATIONS.every((s) => state.stations[s.id].owned === 0);
  state.coins -= cost;
  state.stations[id].owned += count;
  // First big order lands 14s after the first station: tension in minute one.
  const x = tensionOf(state);
  if (firstStation && !x.bigOrder && x.nextBigOrderAtSec == null) {
    x.nextBigOrderAtSec = state.timeSec + TENSION.bigOrderFirstDelaySec;
  }
  publishBoard(state);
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
  // First manager of the run arms the cat-trait build choice: offered as a
  // non-blocking pill shortly after the hire celebration (first-minute
  // zero-popup rule intact), auto-popped once by the UI when free.
  if (managerCount(state) === 1 && state.nextDilemmaAtSec == null
      && !state.pendingDilemma) {
    state.nextDilemmaAtSec = state.timeSec + BALANCE.traitOfferDelaySec;
  }
  return { ok: true, cost };
}

export function buyUpgrade(state: GameState, upgradeId: string): BuyResult {
  // Early-path switch: pay the dynamic cost, flip the path, no upgrade kept.
  if (upgradeId === 'switchGoldenClaw' || upgradeId === 'switchQuickPaws') {
    const target: EarlyPathId = upgradeId === 'switchGoldenClaw' ? 'goldenClaw' : 'quickPaws';
    if (!earlyPath(state)) return { ok: false, cost: 0, reason: 'locked' };
    if (earlyPath(state) === target) return { ok: false, cost: 0, reason: 'alreadyOwned' };
    const cost = earlyPathSwitchCost(state);
    if (state.coins < cost) return { ok: false, cost, reason: 'insufficient' };
    state.coins -= cost;
    setEarlyPath(state, target);
    return { ok: true, cost };
  }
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
    if (u.id.startsWith('switch')) continue; // path switch is not progression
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
    // Target matters: the scene verdict says whether this tap hit a queued
    // guest (full pay, golden guest x10) or the counter/cat/empty floor.
    // A miss pays exactly 0 (no fake +1), breaks the chain by 2, and does
    // not consume a golden-guest slot or frenzy — the scene arrow points
    // back at the queue. No verdict (bots) = hit a normal guest, with
    // golden guests on the same schedule the scene spawns them.
    const verdict = takeTapVerdict();
    const hit = verdict ? verdict.hit : true;
    if (!hit) {
      // miss 不计 totalClicks：目标 1/6 以 clicks 判定，点空不推进目标、
      // 不弹目标完成（金币 0 时尤其）；成就 clicks 同样只数真服务。
      // 点非目标（VIP/店长/环境猫/空处）不扣 combo：判定与视觉一致，
      // 只有排队顾客带脉冲圈，点错只给引导反馈、不惩罚。
      publishBoard(state);
      return { gained: 0, kind: 'serve', blocked: false, crit: false, combo: false };
    }
    state.tapFrenzy = Math.min(60, state.tapFrenzy + 1);
    const serveNo = bumpServeCount(state);
    const golden = verdict ? verdict.golden
      : serveNo === TAP_RULES.goldenFirstAt
        || (serveNo > TAP_RULES.goldenFirstAt
          && (serveNo - TAP_RULES.goldenFirstAt) % TAP_RULES.goldenEvery === 0);
    // Combo chain (tapCombo): +1 per guest served, decays in tick, a miss
    // knocks 2 off. Pays +0.8%/chain capped +32%; crossing 25 fires an 8s
    // mini Rush so the first minutes have a climax before the first manager.
    const prevChain = state.tapCombo;
    // Swift trait: combo chain builds 1.5x as fast (cap + mini-Rush
    // crossings arrive at half the taps) — tapping rhythm is the build.
    state.tapCombo = state.tapCombo + (catTraitOf(state) === 'traitSwift' ? 1.5 : 1);
    const crossed = Math.floor(prevChain / TAP_RULES.comboRushAt)
      < Math.floor(state.tapCombo / TAP_RULES.comboRushAt);
    let combo = crossed || golden;
    if (crossed) {
      state.rushUntilSec = Math.max(state.rushUntilSec, state.timeSec + TAP_RULES.comboRushSec);
    }
    const comboMult = 1 + Math.min(state.tapCombo, TAP_RULES.comboCapChain) * TAP_RULES.comboPerChain;
    const critChance = Math.min(BALANCE.clickCritChanceCap,
      BALANCE.clickCritChance + 0.025 * effectiveTalentCount(state, 'heavyPaws'));
    const crit = rng() < critChance;
    const critMult = BALANCE.clickCritMultiplier
      * (earlyPath(state) === 'goldenClaw' ? BALANCE.earlyGoldenCritMultiplier : 1);
    const value = clickValue(state);
    let amount = value * comboMult * (crit ? critMult : 1);
    if (golden) {
      // Golden pays x10 of the un-rushed tap value: stacking x10 on Rush x3/x4
      // made the event route run away from click/auto (balance bot).
      const pawMult = state.timeSec < state.goldenPawUntilSec
        ? (hasUpgrade(state, 'goldenPawPlus') ? 15 : BALANCE.goldenPawMultiplier) : 1;
      amount += value * comboMult * (TAP_RULES.goldenFactor - 1) / (rushMultiplier(state) * pawMult);
    }
    // Combo Claws talent: every 25th served guest pays a bonus burst.
    const comboStacks = effectiveTalentCount(state, 'comboClaws');
    if (serveNo % TAP_RULES.comboRushAt === 0 && comboStacks > 0) {
      combo = true;
      amount += value * 5 * comboStacks
        + potentialCps(state) * 0.55 * comboStacks
          * baseMultiplier(state) * rushMultiplier(state);
    }
    // Mini-spec Hand line: taps feed off that station (its auto is taxed).
    // Specialization links: Warm Refill pays per tap, Golden Crust per crit.
    for (const s of STATIONS) {
      if (miniSpecOf(state, s.id) === 'miniHand') {
        amount += stationRawOutput(state, s.id) * BALANCE.miniHandFeedSec
          * baseMultiplier(state) * rushMultiplier(state) * synergyMults(state).click;
      }
      const kind = specOf(state, s.id)?.kind;
      if (kind === 'clickFeed') {
        amount += stationRawOutput(state, s.id) * BALANCE.specClickFeedSec
          * baseMultiplier(state) * rushMultiplier(state) * synergyMults(state).click;
      } else if (kind === 'critLink' && crit) {
        amount += stationRawOutput(state, s.id) * BALANCE.specCritLinkSec
          * baseMultiplier(state) * rushMultiplier(state) * synergyMults(state).click;
      }
    }
    const gained = earn(state, Math.max(1, amount)); // a served guest never pays +0
    state.totalClicks += 1;
    addBigOrderProgress(state, golden ? 2 : 1, rng);
    return { gained, kind: 'serve', blocked: false, crit, combo };
  }
  const st = state.stations[stationId];
  const handPoured = hasSpecKind(state, stationId, 'manualMaster');
  if (st.owned === 0 || (st.manager && !handPoured) || st.manualCooldownSec > 0) {
    return { gained: 0, kind: 'station', stationId, blocked: true };
  }
  const gained = earn(state, manualPayout(state, stationId));
  st.manualCooldownSec = BALANCE.manualCooldownSec;
  state.totalClicks += 1;
  addBigOrderProgress(state, 1, rng);
  return { gained, kind: 'station', stationId, blocked: false };
}

// ----------------------------------------------------------------- tick ---

function fireEvent(state: GameState, rng: () => number, nowEpochMs: number): { event: EventId; coins: number } {
  // The countdown pill promises a Cat Party, so the party is guaranteed:
  // 15s of x3 on everything (guest service included). 30% of parties also
  // roll one legacy bonus event so event upgrades/talents/specs stay live.
  // Returned id 'catParty' is deliberately outside EventId: main.ts ignores
  // unknown ids (no stale DOM banner), the scene stages the party itself
  // from the tension board.
  state.eventsSeen += 1;
  let coins = 0;
  let bonus = '';
  const longEvents = 1 + 0.6 * effectiveTalentCount(state, 'longEvents');
  // Longer Parties extends the party a little, capped: uncapped stacking
  // made the event route live in a permanent x4 (balance bot, 4.4x spread).
  const partyDur = (hasUpgrade(state, 'rushHourPlus') ? 20 : TENSION.partyDurationSec)
    + Math.min(12, 4 * effectiveTalentCount(state, 'longEvents'));
  tensionOf(state).partyUntilSec = state.timeSec + partyDur;
  state.rushUntilSec = Math.max(state.rushUntilSec, state.timeSec + partyDur);
  if (rng() < Math.min(0.65, TENSION.partyBonusChance + 0.12 * effectiveTalentCount(state, 'vipFeast'))) {
    bonus = (['vipCat', 'goldenPaw', 'luckyNap'] as const)[Math.floor(rng() * 3)]!;
    state.eventsSeen += 1;
    if (bonus === 'goldenPaw') {
      state.goldenPawUntilSec = state.timeSec
        + (hasUpgrade(state, 'goldenPawPlus') ? 25 : BALANCE.goldenPawDurationSec) * longEvents;
    } else if (bonus === 'vipCat') {
      let tip = Math.max(BALANCE.vipTipMin, potentialCps(state) * BALANCE.vipTipPotentialCpsSec)
        * baseMultiplier(state)
        * (hasUpgrade(state, 'vipMagnet') ? 2 : 1)
        * (1 + 1.4 * effectiveTalentCount(state, 'vipFeast'));
      // VIP Slice specialization: the VIP also buys 520s of that station.
      for (const st of STATIONS) {
        if (hasSpecKind(state, st.id, 'vipLink')) {
          tip += stationRawOutput(state, st.id) * BALANCE.specVipLinkSec * baseMultiplier(state);
        }
      }
      coins = earn(state, tip * synergyMults(state).event);
    } else {
      // Return-hook: offline rate doubles for returns within the charge window.
      state.luckyNapUntilEpochMs = nowEpochMs + BALANCE.luckyNapChargeHours * 3600 * 1000;
    }
  }
  const span = BALANCE.eventIntervalMaxSec - BALANCE.eventIntervalMinSec;
  const interval = Math.max(75, (BALANCE.eventIntervalMinSec + rng() * span)
    * (hasUpgrade(state, 'vipMagnet') ? 0.8 : 1)
    / (1 + 0.5 * effectiveTalentCount(state, 'eventMagnet')));
  state.nextEventAtSec = state.timeSec + interval;
  publishBoard(state, 'party', 0, bonus, coins);
  return { event: 'catParty' as unknown as EventId, coins };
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
  // 弹窗停表：模态弹窗打开期间，大单/派对相关截止时刻整体顺延 dt，
  // 剩余时间冻结（派对倒计时、派对剩余、Rush/黄金爪、大单截止与下一单
  // 预约都不走字）；自动收入与 combo 衰减照常，关弹窗即恢复。
  if (tensionPaused && dtSec > 0) {
    const x0 = tensionOf(state);
    state.nextEventAtSec += dtSec;
    if (state.rushUntilSec > state.timeSec - dtSec) state.rushUntilSec += dtSec;
    if (state.goldenPawUntilSec > state.timeSec - dtSec) state.goldenPawUntilSec += dtSec;
    if ((x0.partyUntilSec ?? 0) > state.timeSec - dtSec) x0.partyUntilSec = (x0.partyUntilSec ?? 0) + dtSec;
    if (x0.bigOrder) x0.bigOrder.endsAtSec += dtSec;
    if (x0.nextBigOrderAtSec != null) x0.nextBigOrderAtSec += dtSec;
    // Dilemma clocks freeze with the modal too: reading the choice must
    // not eat the offer window or the active modifiers' duration.
    if (state.pendingDilemma) {
      state.pendingDilemma.offeredAtSec += dtSec;
      state.pendingDilemma.expiresAtSec += dtSec;
    }
    if (state.nextDilemmaAtSec != null) state.nextDilemmaAtSec += dtSec;
    if (state.dilemmaMods && state.dilemmaMods.untilSec > state.timeSec - dtSec) {
      state.dilemmaMods.untilSec += dtSec;
    }
  }
  if (state.tapFrenzy > 0) state.tapFrenzy = Math.max(0, state.tapFrenzy - 0.5 * dtSec);
  // Combo chain decay: sustained ~1.5 taps/s settles near chain 12 (+10%),
  // fast tapping climbs toward the +32% cap, stopping breaks it in seconds.
  if (state.tapCombo > 0) {
    state.tapCombo = Math.max(0,
      state.tapCombo - dtSec * (TAP_RULES.comboDecayBase + state.tapCombo * TAP_RULES.comboDecayRate));
  }
  for (const s of STATIONS) {
    const st = state.stations[s.id];
    if (st.manualCooldownSec > 0) st.manualCooldownSec = Math.max(0, st.manualCooldownSec - dtSec);
  }
  const autoEarned = earn(state, effectiveAutoCps(state) * dtSec);
  let event: EventId | undefined;
  let eventCoins = 0;
  if (state.timeSec >= state.nextEventAtSec) {
    const fired = fireEvent(state, rng, nowEpochMs);
    event = fired.event;
    eventCoins = fired.coins;
  }
  // Big order clock: spawn when due (old saves with a station get one soon),
  // managers trickle progress, expiry only loses the bounty.
  const x = tensionOf(state);
  const hasStation = STATIONS.some((s) => state.stations[s.id].owned > 0);
  if (hasStation && !x.bigOrder && x.nextBigOrderAtSec == null
      && (x.bigOrderSeq ?? 0) === 0) {
    x.nextBigOrderAtSec = state.timeSec + 10; // pre-tension save: first order soon
  }
  if (hasStation && !x.bigOrder && x.nextBigOrderAtSec != null
      && state.timeSec >= x.nextBigOrderAtSec) {
    spawnBigOrder(state);
  }
  if (x.bigOrder) {
    // 弹窗停表期间自动进度也冻结：大单状态整体静止，关弹窗再走。
    const autoRate = tensionPaused ? 0 : Math.min(0.5, managerCount(state) * 0.12);
    if (autoRate > 0) addBigOrderProgress(state, autoRate * dtSec, rng);
    if (x.bigOrder && state.timeSec >= x.bigOrder.endsAtSec) {
      x.bigOrder = null;
      scheduleNextBigOrder(state, rng);
      publishBoard(state, 'bigOrderFailed');
    }
  }
  // Dilemma clock: build choices (trait / mini-spec) queue ahead of the
  // ~3-min timed dilemmas once a manager is on staff. An unpicked offer
  // expires without penalty; build choices re-arm sooner so an ignored
  // pill never buries a build decision for a whole interval.
  if (state.pendingDilemma && state.timeSec >= state.pendingDilemma.expiresAtSec) {
    const build = isBuildChoiceId(state.pendingDilemma.id);
    state.pendingDilemma = null;
    state.nextDilemmaAtSec = state.timeSec + (build
      ? BALANCE.buildChoiceReofferSec : BALANCE.dilemmaIntervalSec);
  }
  if (!state.pendingDilemma && managerCount(state) >= 1) {
    const buildWaiting = pendingBuildChoice(state) !== null;
    if (state.nextDilemmaAtSec == null) {
      // Pre-build-choice save with a manager already hired: trait soon.
      state.nextDilemmaAtSec = state.timeSec + (buildWaiting
        ? BALANCE.traitOfferDelaySec : BALANCE.dilemmaIntervalSec);
    } else if (buildWaiting
      && state.nextDilemmaAtSec > state.timeSec + BALANCE.buildChoiceDelaySec) {
      // A station just hit 10 units: pull the mini-spec offer in instead
      // of waiting out the regular dilemma interval.
      state.nextDilemmaAtSec = state.timeSec + BALANCE.buildChoiceDelaySec;
    } else if (state.timeSec >= state.nextDilemmaAtSec) {
      offerDilemma(state);
    }
  }
  publishBoard(state);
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

/** Recommended reset point: pending stars at least quadruple the bank. */
export function prestigeRecommended(state: GameState): boolean {
  return pendingStars(state)
    >= Math.max(BALANCE.prestigeRecommendedStars, state.stars * 3);
}

/** Preview for the prestige panel: stars gained, multiplier before/after,
 *  and how long reopening takes to earn at today's calm rate again.
 *  Recovery model: rebuilding the same café with an M-times earnings
 *  multiplier compresses the run roughly by 1/sqrt(M) (early rebuild is
 *  click/grant-bound, late rebuild is income-bound), calibrated against
 *  the balance bot's measured first-prestige recovery. */
export function prestigePreview(state: GameState): PrestigePreview {
  const starsGain = pendingStars(state);
  const multiplierBefore = prestigeMultiplier(state);
  const multiplierAfter = prestigeMultiplier(state, state.stars + starsGain);
  const runMinutes = Math.max(1,
    (state.timeSec - (state.runStartedAtSec ?? 0)) / 60);
  const ratio = multiplierAfter / Math.max(1, multiplierBefore);
  // 0.60 calibrated on the balance bot: synergy marks + pool bias make the
  // rebuild run recover faster than the pure multiplier model predicts.
  const estimatedRecoveryMinutes = starsGain < 1
    ? runMinutes
    : Math.max(0.5, runMinutes / Math.sqrt(ratio) * 0.6);
  return {
    starsGain,
    starsBefore: state.stars,
    starsAfter: state.stars + starsGain,
    multiplierBefore,
    multiplierAfter,
    multiplierGainPct: (ratio - 1) * 100,
    currentRatePerSec: calmIncomeRate(state),
    estimatedRecoveryMinutes,
    recommended: prestigeRecommended(state),
  };
}

/** Reset the run for pending stars and draft a talent. Keeps stars,
 *  achievements, story, all-time lifetime, lifetime counters and drafted
 *  talents (permanent, stacking). Clears stations, managers, upgrades and
 *  specialization picks — re-picking branches each run is the point.
 *  The draft offers 3 talents, one per build route; chooseTalent keeps 1. Prestiging
 *  again before choosing discards the unpicked offer. Requires >= 1 star. */
export function prestige(state: GameState, rng: () => number = Math.random): PrestigeResult {
  const gained = pendingStars(state);
  if (gained < 1) return { ok: false, starsGained: 0, talentOffer: [] };
  state.stars += gained;
  state.prestigeCount += 1;
  state.coins = BALANCE.prestigeReopeningGrant;
  state.runLifetime = 0;
  state.runStartedAtSec = state.timeSec;
  state.pendingDilemma = null;
  state.nextDilemmaAtSec = null;
  state.dilemmaMods = null;
  state.runDilemmaPicks = {}; // run marks reset; talent marks keep identity
  state.stations = emptyStations();
  state.upgrades = [];
  state.specializations = {};
  setEarlyPath(state, null); // re-pick the early path free each run
  state.catTrait = null; // trait + mini-specs re-picked each run too
  state.miniSpecs = {};
  state.tapCombo = 0;
  state.tapFrenzy = 0;
  state.rushUntilSec = 0;
  state.goldenPawUntilSec = 0;
  state.adBoostUntilSec = 0;
  // Tension resets with the run: party clock restarts, big order re-arms
  // on the next first-station buy.
  const tx = tensionOf(state);
  tx.bigOrder = null;
  tx.nextBigOrderAtSec = null;
  tx.partyUntilSec = 0;
  // Stratified draft: one talent per build route, so every prestige is a
  // real route decision and draft luck cannot decide the run.
  const offer = (['click', 'auto', 'event'] as const).map((route) => {
    const pool = TALENTS.filter((t) => t.route === route);
    return pool[Math.floor(rng() * pool.length)]!.id;
  });
  for (let i = offer.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [offer[i], offer[j]] = [offer[j]!, offer[i]!];
  }
  state.pendingTalentOffer = offer;
  // First party of the new run comes sooner (55-75s): minute two climax again.
  state.nextEventAtSec = state.timeSec + 55 + rng() * 20;
  publishBoard(state);
  checkAchievements(state);
  return { ok: true, starsGained: gained, talentOffer: offer };
}

// ------------------------------------------------------- offline & ads ---

/**
 * Credit offline earnings: managed stations only, 50% rate (100% while a
 * Lucky Nap charge is active), capped at 8 hours. Rush/ad multipliers are
 * excluded — they do not run while the player is away.
 */
/** 离线报价：只算不入账。UI 弹窗先报价，玩家点「收下」入账一份、
 *  点「翻倍」入账两份（总 2 倍），文案与到账严格一致。 */
export function offlineQuote(
  state: GameState,
  elapsedSec: number,
  nowEpochMs: number = Date.now(),
): OfflineResult {
  const nightShift = effectiveTalentCount(state, 'nightShift');
  const creditedSec = Math.min(Math.max(elapsedSec, 0),
    BALANCE.offlineCapMaxSec,
    BALANCE.offlineCapSec + nightShift * 4 * 3600);
  const baseRate = nowEpochMs < state.luckyNapUntilEpochMs
    ? BALANCE.luckyNapOfflineRate
    : BALANCE.offlineRate;
  const rate = Math.min(1.5, baseRate + 0.25 * nightShift);
  // Offline raw includes Calm Shift x5, Self-Service, mini-spec factor and
  // the trait auto multiplier; excludes ad/frenzy/rush/timed dilemma mods.
  const coins = (autoRawOutput(state, true) * prestigeMultiplier(state) * globalMultiplier(state)
    * traitMods(state).autoMult * synergyMults(state).auto
    + guestServiceCps(state, false)) * rate * creditedSec;
  return { coins, creditedSec, rate };
}

export function offlineEarnings(
  state: GameState,
  elapsedSec: number,
  nowEpochMs: number = Date.now(),
): OfflineResult {
  const quote = offlineQuote(state, elapsedSec, nowEpochMs);
  const coins = earn(state, quote.coins);
  state.lastSeenEpochMs = nowEpochMs;
  checkAchievements(state);
  checkStory(state);
  return { coins, creditedSec: quote.creditedSec, rate: quote.rate };
}

/** 直接入账一笔（离线领取/翻倍结算用），走 earn 统一记 lifetime。 */
export function grantCoins(state: GameState, amount: number): number {
  const gained = earn(state, Math.max(0, amount));
  if (gained > 0) { checkAchievements(state); checkStory(state); }
  return gained;
}

/**
 * Rewarded-ad grant (adapter elsewhere): 'adDouble4h' doubles all earnings
 * for 4h of play; 'adInstant2h' instantly grants 2h of automated earnings.
 * Returns coins granted instantly (0 for the timed boost).
 */
export function grantBoost(state: GameState, kind: BoostKind): number {
  if (kind === 'adDouble4h') {
    // 已在 2x 期间重复领取不叠加时长（UI 冷却之外的 sim 兜底）。
    if (state.timeSec < state.adBoostUntilSec) return 0;
    state.adBoostUntilSec = state.timeSec + BALANCE.adDoubleDurationSec;
    return 0;
  }
  return earn(state, autoCps(state, false) * BALANCE.adInstantSec);
}

// ------------------------------------------------------- welcome back ---

/** All-time-lifetime milestone ladder for the welcome-back panel. */
const LIFETIME_MILESTONES = [
  1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15,
];

/**
 * Offline return hook: how long the player was away, what the café earned,
 * the consecutive-day visit streak, and the next milestone gap.
 * Default grants the coins and stamps lastSeen/streak (a second call then
 * pays ~0, so double-claims cannot farm); opts.grant=false is a pure quote
 * that mutates nothing. Clock abuse is clamped both ways: a backwards jump
 * pays 0 and never moves lastSeen backwards, a forwards jump is credited
 * at most the offline cap (<=24h). Day boundaries use UTC plus
 * opts.tzOffsetMinutes (UI passes the player's local offset).
 */
export function welcomeBack(
  state: GameState,
  nowEpochMs: number = Date.now(),
  opts: { tzOffsetMinutes?: number; grant?: boolean } = {},
): WelcomeBackResult {
  const grant = opts.grant !== false;
  const now = Number.isFinite(nowEpochMs) ? nowEpochMs : state.lastSeenEpochMs;
  const lastSeen = state.lastSeenEpochMs > 0 ? state.lastSeenEpochMs : 0;
  const rawElapsedSec = lastSeen > 0 ? (now - lastSeen) / 1000 : 0;
  const offlineSec = Math.max(0, rawElapsedSec);
  const quote = offlineQuote(state, offlineSec, now);
  const clockClamped = rawElapsedSec < 0 || offlineSec > quote.creditedSec;

  const tzMs = (opts.tzOffsetMinutes ?? 0) * 60_000;
  const today = Math.floor((now + tzMs) / 86_400_000);
  const lastDay = state.lastVisitDay ?? -1;
  const prevStreak = Math.max(0, state.visitStreakDays ?? 0);
  let streakDays: number;
  let isNewDay = false;
  if (lastDay < 0) { streakDays = 1; isNewDay = true; }
  else if (today === lastDay) streakDays = Math.max(1, prevStreak);
  else if (today === lastDay + 1) { streakDays = prevStreak + 1; isNewDay = true; }
  else if (today > lastDay + 1) { streakDays = 1; isNewDay = true; }
  else streakDays = Math.max(1, prevStreak); // clock moved backwards: keep

  const coins = grant ? earn(state, quote.coins) : quote.coins;
  if (grant) {
    // Never move lastSeen backwards: a rewound clock must not re-arm the
    // offline window it just failed to exploit.
    state.lastSeenEpochMs = Math.max(lastSeen, now);
    if (today >= lastDay) {
      state.lastVisitDay = today;
      state.visitStreakDays = streakDays;
    }
    if (coins > 0) { checkAchievements(state); checkStory(state); }
  }

  const current = state.allTimeLifetime + (grant ? 0 : quote.coins);
  const target = LIFETIME_MILESTONES.find((m) => m > current) ?? null;
  const nextStarAt = Math.pow(pendingStars(state) + 1, 2) * BALANCE.prestigeDivisor;
  return {
    offlineSec,
    creditedSec: quote.creditedSec,
    coins,
    rate: quote.rate,
    streakDays,
    isNewDay,
    clockClamped,
    nextMilestone: target === null ? null : {
      target, current, remaining: target - current,
      labelKey: 'welcomeBack.nextMilestone',
    },
    nextStarRemainingCoins: Math.max(0, nextStarAt - state.runLifetime),
  };
}
