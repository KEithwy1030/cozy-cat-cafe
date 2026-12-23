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
  /** Prestige stars banked from previous runs. Each = +10% all earnings. */
  stars: number;
  prestigeCount: number;
  stations: Record<StationId, StationState>;
  /** Owned upgrade ids (reset on prestige). */
  upgrades: string[];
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
}

export interface ClickResult {
  gained: number;
  /** 'serve' = main guest click; 'station' = manual station serve. */
  kind: 'serve' | 'station';
  stationId?: StationId;
  /** True when the station was on cooldown / already automated: gained 0. */
  blocked: boolean;
  crit?: boolean;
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
}

export interface OfflineResult {
  coins: number;
  /** Seconds actually credited after the 8h cap. */
  creditedSec: number;
  rate: number;
}
