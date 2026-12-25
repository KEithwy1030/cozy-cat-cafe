// sim 适配隔离层：UI 只认这里的 ViewModel，sim 字段/id 只在这里出现。
// 真 sim（src/sim/economy.ts）已落地：站点 id 为 milkSaucer/espresso/croissantOven/
// cakeStand/matchaBar/iceCreamCart/rooftopTerrace/goldenCatStatue，UI/素材侧用
// milk/espresso/croissant/cake/matcha/icecream/terrace/statue（station-<id>.png）。
// 经 import.meta.glob 加载真 sim；万一缺失退回 simStub，游戏不崩。
import { STATION_IDS, type StationId } from '../assets';
import * as stub from './simStub';

export const SIM_ID: Record<StationId, string> = {
  milk: 'milkSaucer', espresso: 'espresso', croissant: 'croissantOven', cake: 'cakeStand',
  matcha: 'matchaBar', icecream: 'iceCreamCart', terrace: 'rooftopTerrace', statue: 'goldenCatStatue',
};

type AnyState = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface SimApi { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any

export interface StationView {
  id: StationId; level: number; manager: boolean;
  cost: number; managerCost: number; output: number; unlocked: boolean; cooldown: number;
  specNameKey?: string; specPending: boolean;
  /** 手动服务一次的收益（图标提示/冷却反馈用）。 */
  serveGain: number;
}
export interface ChoiceView { id: string; nameKey: string; descKey: string; fallbackName: string }
export interface SpecChoiceView { stationId: StationId; kind: 'path' | 'spec'; options: ChoiceView[] }
export interface TalentView extends ChoiceView { route: string; count: number }
export interface UpgradeView {
  id: string; cost: number; owned: boolean; nameKey: string; descKey: string; fallbackName: string;
  kind: string; locked: boolean; requiresOwned?: number; stationId?: StationId;
}
export interface AchDefView {
  id: string; nameKey: string; descKey: string; fallbackName: string;
  progress: number; done: boolean; cur: number; target: number;
}
export interface StoryView { index: number; titleKey: string; text: Record<string, string> }
export interface BuildView {
  route: string | null;
  marks: { click: number; auto: number; event: number };
  mult: number; nextTierAt: number | null;
}
export interface SynergyPreviewView {
  route: string; marksBefore: number; marksAfter: number;
  multBefore: number; multAfter: number;
}
export interface GameView {
  coins: number; stars: number; perSecond: number; perSecondCalm: number; totalEarned: number; clicks: number;
  boostLeftSec: number; rushLeftSec: number; pawLeftSec: number; nextEventInSec: number;
  /** 猫咪派对剩余秒（>0 = 高潮期，故事/抉择首弹避开）。 */
  partyLeftSec: number;
  prestigeGain: number; stations: StationView[]; upgrades: UpgradeView[]; achievements: AchDefView[];
  pendingSpecs: SpecChoiceView[]; talentOffer: TalentView[]; talents: TalentView[];
  earlyPath: string | null; specsChosen: number;
  /** 构筑身份：领先路线 + 三路线印记 + 当前共鸣倍率（身份牌用）。 */
  build: BuildView;
}
export interface TickOut {
  event?: string; eventCoins: number; newAchievements: string[]; newStoryChapter: number;
}

let api: SimApi | null = null;
export let usingRealSim = false;
export async function initSim(): Promise<boolean> {
  const loader = Object.values(import.meta.glob('../sim/economy.ts'))[0] as (() => Promise<unknown>) | undefined;
  if (loader) {
    try {
      const mod = (await loader()) as SimApi;
      if (typeof mod.createState === 'function') { api = mod; usingRealSim = true; }
    } catch { /* 退回 stub */ }
  }
  return usingRealSim;
}

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function talentView(id: string, count: number): TalentView | null {
  const def = api?.TALENT_BY_ID?.[id];
  if (!def) return null;
  return { id, route: def.route, nameKey: def.nameKey, descKey: def.descKey, fallbackName: def.name, count };
}

export class Game {
  state: AnyState;
  /** 存档存在但读不出来（坏 JSON/版本不支持）：UI 给玩家一句提示。 */
  loadError = false;
  constructor(saved?: unknown) {
    if (api) {
      try {
        if (typeof saved === 'string' && saved) this.state = api.deserialize(saved);
        else if (saved && typeof saved === 'object') this.state = api.migrateSave(saved);
        else this.state = api.createState();
      } catch { this.state = api.createState(); this.loadError = Boolean(saved); }
    } else {
      this.state = stub.createState() as unknown as AnyState;
      if (saved && typeof saved === 'object') Object.assign(this.state, saved);
    }
  }

  view(): GameView {
    const s = this.state;
    if (!api) {
      const st = s as unknown as stub.StubState;
      const stations = STATION_IDS.map((id, i) => ({
        id, level: st.stations[id].level, manager: st.stations[id].manager,
        cost: stub.stationCost(st, id), managerCost: stub.managerCost(id),
        output: stub.stationOutput(st, id),
        unlocked: i === 0 || st.stations[id].level > 0 || st.stations[STATION_IDS[i - 1]].level > 0,
        cooldown: 0, specPending: false, serveGain: 0,
      }));
      return {
        coins: st.coins, stars: st.stars, perSecond: stub.perSecond(st), perSecondCalm: stub.perSecond(st),
        totalEarned: st.totalEarned, clicks: st.clicks,
        boostLeftSec: Math.max(0, (st.boostUntil - Date.now()) / 1000),
        rushLeftSec: Math.max(0, (st.rushUntil - Date.now()) / 1000),
        pawLeftSec: 0, nextEventInSec: 0, partyLeftSec: 0, prestigeGain: stub.prestigeGain(st),
        stations,
        upgrades: stub.STUB_UPGRADES.map((u) => ({
          id: u.id, cost: u.cost, owned: Boolean(st.upgrades[u.id]),
          nameKey: `upgrade.${u.id}.name`, descKey: `upgrade.${u.id}.desc`, fallbackName: u.id,
          kind: 'global', locked: false,
        })),
        achievements: [], pendingSpecs: [], talentOffer: [], talents: [], earlyPath: null,
        specsChosen: 0,
        build: { route: null, marks: { click: 0, auto: 0, event: 0 }, mult: 1, nextTierAt: null },
      };
    }
    const stations: StationView[] = STATION_IDS.map((id, i) => {
      const simId = SIM_ID[id];
      const raw = s.stations?.[simId] ?? { owned: 0, manager: false, manualCooldownSec: 0 };
      const def = api!.STATION_BY_ID?.[simId];
      const prev = i === 0 ? 1 : num(s.stations?.[SIM_ID[STATION_IDS[i - 1]]]?.owned);
      return {
        id, level: num(raw.owned), manager: Boolean(raw.manager),
        cost: num(api!.stationCost?.(s, simId), num(def?.baseCost)),
        managerCost: num(def?.managerCost),
        output: num(api!.stationAutoCps?.(s, simId)),
        unlocked: i === 0 || num(raw.owned) > 0 || prev > 0,
        cooldown: num(raw.manualCooldownSec),
        serveGain: num(api!.manualPayout?.(s, simId)),
        specNameKey: api!.specOf?.(s, simId)?.nameKey,
        specPending: num(raw.owned) >= 25 && !s.specializations?.[simId],
      };
    });
    const ownedUp: string[] = Array.isArray(s.upgrades) ? s.upgrades : [];
    const path: string | null = api!.earlyPath?.(s) ?? null;
    const upgrades: UpgradeView[] = (api.UPGRADES ?? [])
      .filter((u: AnyState) => {
        if (u.id === 'switchGoldenClaw') return path === 'quickPaws';
        if (u.id === 'switchQuickPaws') return path === 'goldenClaw';
        return true; // 未达标的站点升级也显示（折叠区标注解锁条件）
      })
      .map((u: AnyState) => ({
        id: u.id,
        cost: u.id.startsWith('switch') ? num(api!.earlyPathSwitchCost?.(s)) : num(u.cost),
        owned: ownedUp.includes(u.id),
        nameKey: u.nameKey, descKey: u.descKey, fallbackName: u.name,
        kind: String(u.kind ?? ''),
        locked: Boolean(u.stationId && u.requiresOwned !== undefined
          && num(s.stations?.[u.stationId]?.owned) < num(u.requiresOwned)),
        requiresOwned: u.requiresOwned !== undefined ? num(u.requiresOwned) : undefined,
        stationId: u.stationId
          ? STATION_IDS.find((id) => SIM_ID[id] === u.stationId) : undefined,
      }))
      .sort((a: UpgradeView, b: UpgradeView) => Number(a.owned) - Number(b.owned) || a.cost - b.cost);
    const unlockedAch: string[] = Array.isArray(s.achievements) ? s.achievements : [];
    const achievements: AchDefView[] = (api.ACHIEVEMENTS ?? []).map((a: AnyState) => {
      const cur = num(api!.achievementMetricValue?.(s, a.metric));
      return {
        id: a.id, nameKey: a.nameKey, descKey: a.descKey, fallbackName: a.name,
        progress: Math.min(1, cur / Math.max(1, num(a.threshold, 1))),
        done: unlockedAch.includes(a.id) || cur >= num(a.threshold),
        cur: Math.min(cur, num(a.threshold)), target: num(a.threshold),
      };
    });
    return {
      coins: num(s.coins), stars: num(s.stars),
      perSecond: num(api.effectiveAutoCps?.(s)),
      perSecondCalm: num(api.autoCps?.(s), num(api.effectiveAutoCps?.(s))),
      totalEarned: num(s.allTimeLifetime), clicks: num(s.totalClicks),
      boostLeftSec: Math.max(0, num(s.adBoostUntilSec) - num(s.timeSec)),
      rushLeftSec: Math.max(0, num(s.rushUntilSec) - num(s.timeSec)),
      pawLeftSec: Math.max(0, num(s.goldenPawUntilSec) - num(s.timeSec)),
      nextEventInSec: Math.max(0, num(s.nextEventAtSec) - num(s.timeSec)),
      partyLeftSec: Math.max(0, num(api.partyLeftSec?.(s))),
      prestigeGain: num(api.pendingStars?.(s)),
      stations, upgrades, achievements,
      earlyPath: path,
      specsChosen: Object.keys(s.specializations ?? {}).length,
      pendingSpecs: [
        ...(api!.pendingEarlyPath?.(s) ? [{
          stationId: 'milk' as StationId, kind: 'path' as const,
          options: (api!.EARLY_PATHS ?? []).map((o: AnyState) => ({
            id: o.id, nameKey: o.nameKey, descKey: o.descKey, fallbackName: o.name,
          })),
        }] : []),
        ...(api!.pendingSpecializations?.(s) ?? []).map((simId: string) => ({
        stationId: STATION_IDS.find((id) => SIM_ID[id] === simId) ?? 'milk', kind: 'spec' as const,
          options: (api!.specsForStation?.(simId) ?? []).map((o: AnyState) => ({
            id: o.id, nameKey: o.nameKey, descKey: o.descKey, fallbackName: o.name,
          })),
        })),
      ],
      talentOffer: (Array.isArray(s.pendingTalentOffer) ? s.pendingTalentOffer : [])
        .map((id: string) => talentView(id, 0)).filter(Boolean) as TalentView[],
      talents: Object.entries(s.talents ?? {})
        .map(([id, n]) => talentView(id, num(n))).filter(Boolean) as TalentView[],
      build: (() => {
        const b = api!.buildIdentity?.(s) ?? {};
        return {
          route: typeof b.route === 'string' ? b.route : null,
          marks: {
            click: num(b.marks?.click), auto: num(b.marks?.auto), event: num(b.marks?.event),
          },
          mult: num(b.mult, 1),
          nextTierAt: typeof b.nextTierAt === 'number' ? b.nextTierAt : null,
        };
      })(),
    };
  }

  storyChapters(): StoryView[] {
    if (!api) return [];
    return (api.STORY_CHAPTERS ?? []).map((c: AnyState, i: number) => ({
      index: i, titleKey: c.titleKey, text: c.text ?? {},
    }));
  }
  storyUnlockedIndex(): number { return api ? num(this.state.storyChapter, -1) : -1; }

  lastClickCrit = false;
  lastClickCombo = false;
  click(): number {
    if (!api) { this.lastClickCrit = false; return stub.click(this.state as unknown as stub.StubState); }
    try {
      const r = api.click(this.state);
      this.lastClickCrit = Boolean(r?.crit);
      this.lastClickCombo = Boolean(r?.combo);
      const g = num(r?.gained);
      return g > 0 ? Math.max(1, g) : 0;
    } catch { this.lastClickCrit = false; this.lastClickCombo = false; return 0; }
  }
  chooseSpec(id: StationId, specId: string): boolean {
    if (!api) return false;
    try {
      if (specId === 'goldenClaw' || specId === 'quickPaws')
        return Boolean(api.chooseEarlyPath(this.state, specId)?.ok);
      return Boolean(api.chooseSpecialization(this.state, SIM_ID[id], specId)?.ok);
    } catch { return false; }
  }
  /** 选卡预览：选这个选项后其路线印记/共鸣倍率怎么变（卡面展示用）。 */
  synergyPreview(optionId: string): SynergyPreviewView | null {
    if (!api) return null;
    try {
      const r = api.synergyPreview?.(this.state, optionId);
      if (!r) return null;
      return {
        route: String(r.route), marksBefore: num(r.marksBefore),
        marksAfter: num(r.marksAfter), multBefore: num(r.multBefore, 1),
        multAfter: num(r.multAfter, 1),
      };
    } catch { return null; }
  }
  chooseTalent(talentId: string): boolean {
    if (!api) return false;
    try { return Boolean(api.chooseTalent(this.state, talentId)?.ok); }
    catch { return false; }
  }
  /** 手动服务某站点（未雇店员时点图标）：收益 + 被挡原因（toast 解释用）。 */
  serve(id: StationId): { gain: number; reason?: 'noStation' | 'managed' | 'cooldown'; cooldownSec: number } {
    if (!api) return { gain: 0, cooldownSec: 0 };
    try {
      const st = this.state.stations?.[SIM_ID[id]] ?? {};
      const r = api.click(this.state, SIM_ID[id]);
      if (r?.blocked) {
        const reason = num(st.owned) === 0 ? 'noStation'
          : num(st.manualCooldownSec) > 0 ? 'cooldown' : 'managed';
        return { gain: 0, reason, cooldownSec: num(st.manualCooldownSec) };
      }
      const g = num(r?.gained);
      return { gain: g > 0 ? Math.max(1, g) : 0, cooldownSec: num(st.manualCooldownSec) };
    } catch { return { gain: 0, cooldownSec: 0 }; }
  }
  tick(dt: number): TickOut {
    if (!api) { stub.tick(this.state as unknown as stub.StubState, dt); return { eventCoins: 0, newAchievements: [], newStoryChapter: -1 }; }
    try {
      const r = api.tick(this.state, dt);
      return {
        event: r?.event, eventCoins: num(r?.eventCoins),
        newAchievements: Array.isArray(r?.newAchievements) ? r.newAchievements : [],
        newStoryChapter: num(r?.newStoryChapter, -1),
      };
    } catch { return { eventCoins: 0, newAchievements: [], newStoryChapter: -1 }; }
  }
  buyStation(id: StationId): boolean {
    if (!api) return stub.buyStation(this.state as unknown as stub.StubState, id);
    try { return Boolean(api.buyStation(this.state, SIM_ID[id])?.ok); } catch { return false; }
  }
  buyManager(id: StationId): boolean {
    if (!api) return stub.buyManager(this.state as unknown as stub.StubState, id);
    try { return Boolean(api.buyManager(this.state, SIM_ID[id])?.ok); } catch { return false; }
  }
  buyUpgrade(id: string): boolean {
    if (!api) return stub.buyUpgrade(this.state as unknown as stub.StubState, id);
    try { return Boolean(api.buyUpgrade(this.state, id)?.ok); } catch { return false; }
  }
  prestige(): number {
    if (!api) return stub.prestige(this.state as unknown as stub.StubState);
    try { const r = api.prestige(this.state); return r?.ok ? num(r.starsGained) : 0; } catch { return 0; }
  }
  offline(seconds: number): number {
    if (!api) return stub.offlineEarnings(this.state as unknown as stub.StubState, seconds);
    try { return num(api.offlineEarnings(this.state, seconds)?.coins); } catch { return 0; }
  }
  /** 离线报价（不入账）：弹窗文案与到账对账用。 */
  offlineQuote(seconds: number): { coins: number; creditedSec: number; rate: number } {
    if (!api) return { coins: 0, creditedSec: 0, rate: 0 };
    try {
      const q = api.offlineQuote(this.state, seconds);
      return { coins: num(q?.coins), creditedSec: num(q?.creditedSec), rate: num(q?.rate) };
    } catch { return { coins: 0, creditedSec: 0, rate: 0 }; }
  }
  grantCoins(amount: number): number {
    if (!api) return 0;
    try { return num(api.grantCoins(this.state, amount)); } catch { return 0; }
  }
  /** 双开页签同步：采用另一页签写出的存档状态（已判定为较新进度）。 */
  applyExternalState(saved: unknown): boolean {
    if (!api) return false;
    try {
      this.state = typeof saved === 'string'
        ? api.deserialize(saved) : api.migrateSave(saved);
      return true;
    } catch { return false; }
  }
  /** 进度元组（双开合并取较新，字典序比较）：声望/星星/累计收入优先，
   *  其次拥有量（买东西金币变少但拥有量变多，不算回滚），最后金币/点按。 */
  progressTuple(): number[] {
    const s = this.state;
    const stations = Object.values(s.stations ?? {}) as AnyState[];
    const units = stations.reduce((n, st) => n + num(st?.owned), 0);
    const managers = stations.filter((st) => st?.manager).length;
    const talents = Object.values(s.talents ?? {}).reduce((n: number, v) => n + num(v), 0);
    const ownedScore = units * 100 + (Array.isArray(s.upgrades) ? s.upgrades.length : 0) * 50
      + managers * 25 + Object.keys(s.specializations ?? {}).length * 10 + talents * 10
      + (s.earlyPath ? 5 : 0);
    return [num(s.prestigeCount), num(s.stars), num(s.allTimeLifetime),
      ownedScore, num(s.coins), num(s.totalClicks)];
  }
  /** double=adDouble4h（2×/4h），instant=adInstant2h（2h 自动收益），rush 仅 stub。 */
  boost(kind: 'double' | 'instant' | 'rush'): number {
    if (!api) return stub.grantBoost(this.state as unknown as stub.StubState, kind);
    if (kind === 'rush') return 0; // 真 sim 事件由 tick 触发，UI 不伪造
    try { return num(api.grantBoost(this.state, kind === 'double' ? 'adDouble4h' : 'adInstant2h')); }
    catch { return 0; }
  }
  serialize(): unknown {
    try { return api ? api.serialize(this.state) : JSON.parse(JSON.stringify(this.state)); }
    catch { return null; }
  }
  /** 仅 ?demo 截图用：塞一笔钱铺场。 */
  debugSeed(coins: number): void { this.state.coins = num(this.state.coins) + coins; }
}
