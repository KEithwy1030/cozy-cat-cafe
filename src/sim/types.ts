// Cozy Cat Café — simulation types.
// Pure data shapes only: no DOM, no engine, no runtime logic in this file.
// Everything in GameState is JSON-serializable (schema v1, see economy.ts).

/** Supported UI locales. English is the default; i18n tables live elsewhere. */
export type Locale = 'en' | 'zh';

/**
 * i18n copy key reserved for the i18n layer, e.g. 'station.milkSaucer.name'.
 * Sim data carries keys (plus an English fallback name); translation tables
 * are owned by the UI/i18n workstream, not by the sim.
 */
export type I18nKey = string;

export type StationId =
  | 'milkSaucer'
  | 'espresso'
  | 'croissantOven'
  | 'cakeStand'
  | 'matchaBar'
  | 'iceCreamCart'
  | 'rooftopTerrace'
  | 'goldenCatStatue';

export interface StationDef {
  id: StationId;
  /** English display name (default locale fallback). */
  name: string;
  nameKey: I18nKey;
  descKey: I18nKey;
  /** Cost of the first unit. Each further unit costs x1.15. */
  baseCost: number;
  /** Coins/sec produced by one unit before milestones/upgrades/multipliers. */
  baseOutput: number;
  /** Cat manager (automation + offline) one-time cost = baseCost x 20. */
  managerCost: number;
  managerNameKey: I18nKey;
}

export type UpgradeKind = 'station' | 'global' | 'click' | 'event';

export interface UpgradeDef {
  id: string;
  kind: UpgradeKind;
  name: string;
  nameKey: I18nKey;
  descKey: I18nKey;
  cost: number;
  /** Station upgrades only: which station this doubles. */
  stationId?: StationId;
  /** Station upgrades only: units of that station required before it appears. */
  requiresOwned?: number;
  /** Multiplicative effect, interpreted per kind (see economy.ts). */
  multiplier: number;
  /** Click upgrades only: fraction of potential CPS added to each click. */
  clickCpsPct?: number;
}

export type EventId = 'rushHour' | 'vipCat' | 'goldenPaw' | 'luckyNap';

export interface EventDef {
  id: EventId;
  name: string;
  nameKey: I18nKey;
  descKey: I18nKey;
  /** Active duration in seconds; 0 = instant (VIP tip) or charge (Lucky Nap). */
  durationSec: number;
}

export type AchievementMetric =
  | 'allTimeLifetime'
  | 'runLifetime'
  | 'totalUnits'
  | 'managers'
  | 'clicks'
  | 'prestiges'
  | 'stars'
  | 'eventsSeen'
  | 'stationsUnlocked';

export interface AchievementDef {
  id: string;
  name: string;
  nameKey: I18nKey;
  descKey: I18nKey;
  metric: AchievementMetric;
  threshold: number;
}

export interface StoryChapterDef {
  id: string;
  /** Unlocks when all-time lifetime earnings reach this. */
  unlockAtLifetime: number;
  titleKey: I18nKey;
  /** One light line per locale, shipped with the sim per spec. */
  text: Record<Locale, string>;
}

/** Rewarded-ad boosts. The ad adapter lives elsewhere; sim only grants. */
export type BoostKind = 'adDouble4h' | 'adInstant2h';

/**
 * Station specialization: at 25 units owned the player picks ONE of two
 * branches for that station. The pick lasts the run; prestige clears it so
 * the next run can build differently. Most branches are mechanism effects
 * (tap / crit / event / offline / manager links), not flat percentages.
 */
export type SpecKind =
  | 'double'        // steady x1.7 station output
  | 'clickFeed'     // every main tap also pays 0.6s of this station
  | 'rushSurge'     // x5 station output during Rush Hour (stacks with Rush)
  | 'critLink'      // tap crits also pay 12s of this station
  | 'vipLink'       // VIP Cat tip also pays 550s of this station
  | 'offlineCalm'   // x1.25 online, counts x4 extra while offline
  | 'pawSurge'      // x34 station output during Golden Paw
  | 'managerSynergy'// +15% per cat manager on staff
  | 'manualMaster'  // hand-serve pays x5, even with a manager on duty
  | 'starResonance';// +2% per banked star, capped at +100%

export interface SpecializationDef {
  id: string;
  stationId: StationId;
  kind: SpecKind;
  name: string;
  nameKey: I18nKey;
  descKey: I18nKey;
}

/** Prestige talent routes: the three build directions a draft can feed. */
export type TalentRoute = 'click' | 'auto' | 'event';

/**
 * Permanent talent drafted 1-of-3 on every prestige. Talents stack: picking
 * the same talent on a later prestige raises its stack count.
 */
export interface TalentDef {
  id: string;
  route: TalentRoute;
  name: string;
  nameKey: I18nKey;
  descKey: I18nKey;
}

/** Mid/late-game binary choice ("dilemma"): offered ~every 3 min after the
 *  first manager. Each option boosts one build route and taxes another for
 *  durationSec, at a coin cost frozen when the choice is offered. */
export type DilemmaRoute = 'click' | 'auto' | 'event';

export interface DilemmaOptionDef {
  id: string;
  route: DilemmaRoute;
  name: string;
  nameKey: I18nKey;
  descKey: I18nKey;
  /** Timed multipliers while this option is active (1 = neutral). */
  clickMult: number;
  autoMult: number;
  eventMult: number;
  /** Coin cost as a fraction of coins on hand when offered (frozen then). */
  costCoinFraction: number;
  durationSec: number;
}

export interface DilemmaDef {
  id: string;
  name: string;
  nameKey: I18nKey;
  descKey: I18nKey;
  options: [DilemmaOptionDef, DilemmaOptionDef];
}

/** A dilemma currently on the table, with per-option costs frozen at offer. */
export interface PendingDilemmaState {
  id: string;
  offeredAtSec: number;
  expiresAtSec: number;
  optionCosts: Record<string, number>;
}

/** Active timed modifiers from the last chosen dilemma option. */
export interface DilemmaMods {
  clickMult: number;
  autoMult: number;
  eventMult: number;
  untilSec: number;
  sourceId: string;
}

/** What the UI shows before the player commits to a prestige. */
export interface PrestigePreview {
  starsGain: number;
  starsBefore: number;
  starsAfter: number;
  multiplierBefore: number;
  multiplierAfter: number;
  /** (multiplierAfter/multiplierBefore - 1) * 100. */
  multiplierGainPct: number;
  /** Calm income rate right now, coins/sec (the recovery target). */
  currentRatePerSec: number;
  /** Estimated minutes after reopening to earn at currentRatePerSec again. */
  estimatedRecoveryMinutes: number;
  /** True once starsGain reaches the recommended reset threshold. */
  recommended: boolean;
}

/** Offline return summary for the welcome-back panel. */
export interface WelcomeBackResult {
  /** Real elapsed offline seconds after clamping (>= 0). */
  offlineSec: number;
  /** Seconds actually credited after the offline cap. */
  creditedSec: number;
  coins: number;
  rate: number;
  /** Consecutive-day visit streak (today included). */
  streakDays: number;
  isNewDay: boolean;
  /** True when the clock was clamped (backwards jump or over-cap gap). */
  clockClamped: boolean;
  /** Next all-time-lifetime milestone and how far away it is. */
  nextMilestone: { target: number; current: number; remaining: number; labelKey: I18nKey } | null;
  /** runLifetime still needed for the next pending prestige star. */
  nextStarRemainingCoins: number;
}

export interface StationState {
  owned: number;
  manager: boolean;
  /** Seconds until this station can be manually served again. */
  manualCooldownSec: number;
}

export interface GameState {
  schemaVersion: 1;
  /** Spendable coins. */
  coins: number;
  /** Earnings this prestige run (drives pending prestige stars). */
  runLifetime: number;
  /** Earnings across all runs (drives story chapters / achievements). */
  allTimeLifetime: number;
  /** Prestige stars banked from previous runs. Earnings multiplier is
   *  diminishing in stars: 1 + K*log10(1+stars) (see economy.ts BALANCE). */
  stars: number;
  prestigeCount: number;
  stations: Record<StationId, StationState>;
  /** Owned upgrade ids (reset on prestige). */
  upgrades: string[];
  /** Chosen specialization id per station (reset on prestige: re-pick each run). */
  specializations: Partial<Record<StationId, string>>;
  /** Permanent prestige talents: talent id -> stack count (kept forever). */
  talents: Record<string, number>;
  /** Talent ids offered by the latest prestige, awaiting a 1-of-3 pick. */
  pendingTalentOffer: string[];
  /** Main taps since the last Combo Claws bonus. */
  tapCombo: number;
  /** Tap Frenzy charge 0..60, decays while not tapping. */
  tapFrenzy: number;
  /** Unlocked achievement ids (kept across prestige). */
  achievements: string[];
  /** Highest story chapter index unlocked, -1 = none (kept across prestige). */
  storyChapter: number;
  totalClicks: number;
  eventsSeen: number;
  /** In-run clock in seconds; effect deadlines are measured against it. */
  timeSec: number;
  /** Next random event fires at this timeSec. */
  nextEventAtSec: number;
  rushUntilSec: number;
  goldenPawUntilSec: number;
  /** Ad double-earnings boost deadline (timeSec). */
  adBoostUntilSec: number;
  /** Lucky Nap charge expiry, epoch ms (real time; boosts offline rate). */
  luckyNapUntilEpochMs: number;
  /** Epoch ms of last save/tick, for offline earnings. 0 = never. */
  lastSeenEpochMs: number;
  createdAtEpochMs: number;
  /** timeSec when the current prestige run started (recovery estimates).
   *  Optional: saves from before this field default in migrateSave. */
  runStartedAtSec?: number;
  /** Dilemma on the table awaiting a pick, if any. */
  pendingDilemma?: PendingDilemmaState | null;
  /** timeSec the next dilemma is offered; null = not armed this run. */
  nextDilemmaAtSec?: number | null;
  /** Timed modifiers from the last dilemma pick. */
  dilemmaMods?: DilemmaMods | null;
  /** Lifetime dilemma picks made (kept across prestige). */
  dilemmasResolved?: number;
  /** Lifetime picks per route (kept across prestige). */
  dilemmaPicks?: Partial<Record<DilemmaRoute, number>>;
  /** Timed-dilemma picks per route THIS run: each leaves a route mark that
   *  feeds build synergy and biases the next dilemma pool. Reset on prestige. */
  runDilemmaPicks?: Partial<Record<DilemmaRoute, number>>;
  /** Last timed dilemma offered, so the synergy-biased pool never repeats it. */
  lastDilemmaId?: string | null;
  /** Cat trait picked after the first hire ('traitSwift' | 'traitLucky'),
   *  permanent for the run, cleared on prestige. Null/absent = unpicked. */
  catTrait?: string | null;
  /** Mini-specialization per station at 10 units ('miniHand' | 'miniCrew'),
   *  permanent for the run, cleared on prestige. */
  miniSpecs?: Partial<Record<StationId, string>>;
  /** Consecutive-day visit streak for the welcome-back hook. */
  visitStreakDays?: number;
  /** Day index of the last welcome-back claim (see welcomeBack). */
  lastVisitDay?: number;
}

export interface ClickResult {
  gained: number;
  /** 'serve' = main guest click; 'station' = manual station serve. */
  kind: 'serve' | 'station';
  stationId?: StationId;
  /** True when the station was on cooldown / already automated: gained 0. */
  blocked: boolean;
  crit?: boolean;
  /** True when this tap triggered the Combo Claws bonus payout. */
  combo?: boolean;
}

export interface BuyResult {
  ok: boolean;
  cost: number;
  reason?: 'insufficient' | 'alreadyOwned' | 'locked' | 'unknown';
}

export interface TickResult {
  /** Coins earned from automated stations during this tick. */
  autoEarned: number;
  /** Random event that fired during this tick, if any. */
  event?: EventId;
  /** Instant coins granted by the event (VIP Cat tip), if any. */
  eventCoins: number;
  /** Achievement ids newly unlocked during this tick. */
  newAchievements: string[];
  /** Story chapter index newly unlocked during this tick, -1 = none. */
  newStoryChapter: number;
}

export interface PrestigeResult {
  ok: boolean;
  starsGained: number;
  /** The 3 talent ids drafted for this prestige (pick 1 via chooseTalent). */
  talentOffer: string[];
}

export interface OfflineResult {
  coins: number;
  /** Seconds actually credited after the 8h cap. */
  creditedSec: number;
  rate: number;
}
