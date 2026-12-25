/// <reference types="vite/client" />
// 入口组装：Phaser 场景层 + DOM HUD + sim 适配 + 存档/离线/事件/故事/成就。
// i18n/telemetry/audio（另一路已落地）经 import.meta.glob 接入，缺失走兜底不崩。
// t() 顺序：真 i18n → 别名键 → 英文兜底字典 → 键名（i18n 补齐前英文完整可玩）。
// 首载(C路): Phaser+场景不进主包, 目标条/HUD 先出, 场景 chunk 并行预下载、
// 首帧后动态 import 执行(见 startScene)。i18n/economy 静态进主包保证中文
// 目标条与 sim 首帧可用; sharecard/audio/telemetry 非首屏, 用时/空闲再载。
import { fx } from './scenes/bridge';
import * as economyMod from './sim/economy';
import {
  adsAvailable, showRewarded, GAME_URL, type BoostKind, type RewardOutcome, type ShareHooks,
} from './ui/ads';
import type { CafeShareData } from './ui/sharecard';
import { Hud, fmt, fmtTime, type AchView } from './ui/hud';
import * as realI18n from './ui/i18n';
import * as i18nFallback from './ui/i18nFallback';
import { Game, initSim, usingRealSim } from './ui/simAdapter';
import { STATION_VISUAL, type StationId } from './assets';
import { mountDaily } from './ui/daily';

type Mod = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const i18n: Mod = realI18n as unknown as Mod;
const KEY_ALIAS: Record<string, string> = {
  'common.confirm': 'ui.confirm', 'common.cancel': 'ui.cancel', 'common.close': 'ui.close',
  'shop.hire': 'staff.hire', 'ach.unlocked': 'achievement.unlocked',
  'prestige.button': 'prestige.action', 'settings.resetConfirm': 'settings.resetConfirm',
  'event.rush.title': 'event.rushHour.name', 'event.rush.desc': 'event.rushHour.desc',
};
const t = (key: string, vars?: Record<string, string | number>): string => {
  try {
    const v = i18n.t(key, vars) as string;
    if (v && v !== key) return v;
    const alias = KEY_ALIAS[key];
    if (alias) { const a = i18n.t(alias, vars) as string; if (a && a !== alias) return a; }
  } catch { /* 落兜底 */ }
  return i18nFallback.t(key, vars);
};

const optional: { audio?: Mod; telemetry?: Mod; sim?: Mod } = {
  sim: economyMod as unknown as Mod,
};
/** 音频/埋点非首屏必需: 首帧后空闲再载, 不挡目标条与顾客。 */
async function loadDeferredOptional(): Promise<void> {
  const grab = async (glob: Record<string, () => Promise<unknown>>) => {
    const loader = Object.values(glob)[0];
    if (!loader) return undefined;
    try { return (await loader()) as Mod; } catch { return undefined; }
  };
  const [audio, telemetry] = await Promise.all([
    grab(import.meta.glob('./ui/audio.ts')),
    grab(import.meta.glob('./ui/telemetry.ts')),
  ]);
  optional.audio = audio; optional.telemetry = telemetry;
  for (const [event, data] of pendingTracks.splice(0)) track(event, data);
}
function sfx(name: string): void {
  try { optional.audio?.playSfx?.(name); } catch { /* 音效失败不影响玩法 */ }
}
const pendingTracks: [string, Record<string, unknown>][] = [];
function track(event: string, data?: Record<string, unknown>): void {
  if (!optional.telemetry) { // 埋点未载完先排队, 载完补发不丢 session_start
    if (pendingTracks.length < 50) pendingTracks.push([event, data ?? {}]);
    return;
  }
  try { optional.telemetry.track?.(event, data ?? {}); } catch { /* 埋点失败静默 */ }
}
/** 分享卡只在点 boost/离线翻倍时需要, 首载不下载不解析。 */
let sharecardPromise: Promise<typeof import('./ui/sharecard')> | null = null;
const loadSharecard = () => (sharecardPromise ??= import('./ui/sharecard'));
const whenIdle = (fn: () => void): void => {
  if ('requestIdleCallback' in window) requestIdleCallback(fn, { timeout: 1500 });
  else setTimeout(fn, 300);
};

// ---------- 存档 ----------
const SAVE_KEY = 'cozy-cat-cafe-save-v1';
interface Meta {
  lang: string; sound: boolean; music: boolean;
  storyShown: number; milestonesSeen: number[]; prestiges: number; firstTap: boolean;
  /** boost 冷却到期时刻 (epoch ms): instant 4h 一次, double 8h 一次。 */
  boostReadyAt: { instant: number; double: number };
  /** 连续回访：上次访问的本地日期(YYYY-MM-DD)与连访天数。 */
  lastVisitDay: string; streakDays: number;
  /** 本轮开始时刻(epoch ms)，声望恢复时长估算用。 */
  runStartedAt: number;
  /** 首个抉择已自动弹过一次（之后只挂药丸，不打断）。 */
  dilemmaAutoShown?: boolean;
}
const BOOST_COOLDOWN_MS = { instant: 4 * 3600 * 1000, double: 8 * 3600 * 1000 } as const;
interface Save { state: unknown; savedAt: number; meta: Meta }
const defaultMeta = (): Meta => ({
  lang: 'en', sound: true, music: true, storyShown: -1, milestonesSeen: [], prestiges: 0,
  firstTap: false, boostReadyAt: { instant: 0, double: 0 },
  lastVisitDay: '', streakDays: 0, runStartedAt: 0, dilemmaAutoShown: false,
});
function loadSave(): { save: Save | null; corrupted: boolean } {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return { save: null, corrupted: false };
    const parsed = JSON.parse(raw) as Save;
    if (!parsed || typeof parsed !== 'object' || !('state' in parsed))
      return { save: null, corrupted: true };
    return { save: parsed, corrupted: false };
  } catch { return { save: null, corrupted: true }; }
}

async function boot(): Promise<void> {
  await initSim(); // economy 已在主包, 这里只是接线; 音频/埋点首帧后空闲载
  const params = new URLSearchParams(location.search);
  const isDemo = params.has('demo');
  const loaded = isDemo ? { save: null, corrupted: false } : loadSave();
  const save = loaded.save;
  const meta: Meta = { ...defaultMeta(), ...(save?.meta ?? {}) };
  meta.boostReadyAt = {
    instant: Number(save?.meta?.boostReadyAt?.instant) || 0,
    double: Number(save?.meta?.boostReadyAt?.double) || 0,
  };
  meta.milestonesSeen = Array.isArray(meta.milestonesSeen) ? meta.milestonesSeen : [];
  meta.streakDays = Number(meta.streakDays) || 0;
  meta.runStartedAt = Number(meta.runStartedAt) || 0;
  if (!isDemo) { // 连续回访天数：昨天来过 +1，今天重复打开不变，断了重计
    const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    const today = dayKey(new Date());
    if (meta.lastVisitDay !== today) {
      const y = new Date(); y.setDate(y.getDate() - 1);
      meta.streakDays = meta.lastVisitDay === dayKey(y) ? meta.streakDays + 1 : 1;
      meta.lastVisitDay = today;
    } else if (meta.streakDays < 1) meta.streakDays = 1;
  }
  // 语言优先级：URL ?lang=zh/en > 存档选择 > 浏览器语言（zh* 出中文，其余英文）
  const urlLang = params.get('lang');
  if (urlLang === 'zh' || urlLang === 'en') meta.lang = urlLang;
  else if (!save?.meta?.lang) meta.lang = (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  try { i18n.setLang(meta.lang); } catch { /* noop */ }
  const game = new Game(save?.state);
  // 防御式读取 sim 并行新字段（prestigePreview/待抉择事件/welcomeBack）：
  // 字段在 view/state/方法任一处出现都接住，缺失时 HUD 用现有数据算或隐藏，不崩。
  const enrich = (v: ReturnType<Game['view']>) => {
    const anyGame = game as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const st = (anyGame.state ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const o = v as unknown as Record<string, unknown>;
    const pick = (key: string): unknown => {
      if (o[key] !== undefined) return o[key];
      try { if (typeof anyGame[key] === 'function') return anyGame[key](); } catch { /* 忽略 */ }
      return st[key];
    };
    const sim = optional.sim;
    try { o.prestigePreview = sim?.prestigePreview?.(st) ?? pick('prestigePreview'); }
    catch { o.prestigePreview = pick('prestigePreview'); }
    o.welcomeBack = pick('welcomeBack');
    try {
      o.pendingDilemma = sim?.getPendingDilemma?.(st) ?? pick('pendingDilemma')
        ?? pick('pendingChoiceEvent') ?? pick('dilemma') ?? pick('choiceEvent');
    } catch { o.pendingDilemma = null; }
    o.runLifetime = typeof st.runLifetime === 'number' ? st.runLifetime : undefined;
    o.runTimeSec = (Number(st.prestigeCount) || 0) === 0
      ? (typeof st.timeSec === 'number' ? st.timeSec : undefined)
      : meta.runStartedAt ? Math.min(4 * 3600, (Date.now() - meta.runStartedAt) / 1000) : undefined;
    return v;
  };
  const gv = () => enrich(game.view());
  track('session_start', { realSim: usingRealSim, returning: Boolean(save) });
  // 音效/音乐独立开关: 各自总线, 互不影响(音频模块空闲载完后按存档开关初始化)
  setTimeout(() => whenIdle(() => void loadDeferredOptional().then(() => {
    try {
      optional.audio?.initAudio?.();
      optional.audio?.setSfxMuted?.(!meta.sound);
      optional.audio?.setMusicMuted?.(!meta.music);
    } catch { /* noop */ }
  })), 3500);

  if (params.has('demo')) { // 仅截图/演示：铺一个热闹的咖啡馆
    game.debugSeed(300000);
    for (let i = 0; i < 12; i++) game.buyStation('milk');
    game.buyManager('milk');
    for (let i = 0; i < 8; i++) game.buyStation('espresso');
    game.buyManager('espresso');
    for (let i = 0; i < 5; i++) game.buyStation('croissant');
    game.buyManager('croissant');
    for (let i = 0; i < 3; i++) game.buyStation('cake');
    for (let i = 0; i < 20; i++) game.click();
    meta.storyShown = 99; // demo 不弹故事/选择挡演示
  }

  let resetting = false; // 重置后 beforeunload 不许把旧状态写回
  let hadSave = Boolean(save);
  const persist = () => {
    if (isDemo || resetting) return;
    try {
      // 另一页签已重置 (存档被删): 本页签不许把旧进度写回复活, 跟着刷新
      if (hadSave && !localStorage.getItem(SAVE_KEY)) { location.reload(); return; }
      localStorage.setItem(SAVE_KEY, JSON.stringify(
        { state: game.serialize(), savedAt: Date.now(), meta } satisfies Save));
      hadSave = true;
    } catch { /* 存储满/禁用时静默 */ }
  };
  const syncScene = () => {
    const v = gv();
    fx.emit({
      type: 'sync',
      owned: v.stations.filter((s) => s.level > 0).map((s) => s.id),
      managers: v.stations.filter((s) => s.manager).map((s) => s.id),
    });
  };

  let hud: Hud;
  const achievements = (): AchView[] => gv().achievements.map((a) => {
    const nm = t(a.nameKey), ds = t(a.descKey);
    return {
      id: a.id, icon: '🏆',
      name: nm === a.nameKey ? a.fallbackName : nm,
      desc: ds === a.descKey ? '' : ds,
      progress: a.progress, done: a.done, cur: a.cur, target: a.target,
    };
  });
  const renderPages = () => {
    const v = gv();
    hud.renderUpgrades(v);
    hud.renderAchievements(achievements());
    hud.renderPrestige(v);
    // 设置页增量更新不重建 DOM: 焦点在页内也立即刷新开关状态
    hud.renderSettings({ lang: meta.lang, sound: meta.sound, music: meta.music });
  };
  const boostState = () => ({
    instantCdSec: Math.max(0, (meta.boostReadyAt.instant - Date.now()) / 1000),
    doubleCdSec: Math.max(0, (meta.boostReadyAt.double - Date.now()) / 1000),
  });

  // ---------- 分享真闭环（ads.ts 判定，sharecard.ts 出卡，这里只接弹窗） ----------
  const shareSnapshot = (): CafeShareData => {
    const v = gv();
    return {
      lang: meta.lang,
      perSecond: v.perSecond,
      perSecondText: fmt(v.perSecond),
      totalEarnedText: fmt(v.totalEarned),
      stations: v.stations.reduce((n, s) => n + s.level, 0),
      managers: v.stations.filter((s) => s.manager).length,
      stars: v.stars,
    };
  };
  const shareHooks: ShareHooks = {
    // 剪贴板兜底前明确告知：复制后粘贴分享才算、每日上限/冷却/今日剩余。
    confirmClipboard: (info) => hud.modal({
      icon: '📋', title: t('share.clipboardTitle'),
      body: t('share.clipboardDesc', {
        cap: info.dailyCap, min: info.cooldownMin, remaining: info.remainingToday,
      }),
      primary: t('share.clipboardConfirm'), secondary: t('common.cancel'),
    }),
    manualCopy: (text) => hud.modal({
      icon: '✍️', title: t('share.manualTitle'),
      body: t('share.manualDesc', { text }),
      primary: t('share.manualDone'), secondary: t('common.cancel'),
    }),
  };
  /** 无广告环境：预渲染分享卡 → (boost 时先预览，次按钮独立下载不发奖) →
   *  真分享/确认复制才发奖。返回 'downloaded' 表示只下了卡、未进发奖流程。 */
  const rewardedShare = async (
    kind: BoostKind, withPreview: boolean,
  ): Promise<RewardOutcome | 'downloaded'> => {
    const text = t('share.text', { n: fmt(gv().perSecond) });
    if (adsAvailable()) return showRewarded(kind, text);
    const data = shareSnapshot();
    let cardFile: File | null = null;
    let previewUrl = '';
    const { renderShareCard, downloadShareCard } = await loadSharecard();
    try {
      const canvas = await renderShareCard(data, GAME_URL);
      // 预览图降采样（原图只进分享文件），免得弹窗塞 2MB data URL
      const thumb = document.createElement('canvas');
      thumb.width = 540; thumb.height = 675;
      thumb.getContext('2d')!.drawImage(canvas, 0, 0, thumb.width, thumb.height);
      previewUrl = thumb.toDataURL('image/jpeg', 0.85);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
      if (blob) cardFile = new File([blob], 'cozy-cat-cafe-card.png', { type: 'image/png' });
    } catch { /* 出卡失败退纯文字分享，不挡发奖判定 */ }
    if (withPreview && previewUrl) {
      let downloadOnly = false;
      const go = await hud.modal({
        icon: '🐱', title: t('share.previewTitle'), body: t('share.previewDesc'),
        primary: t('share.previewAction'), secondary: t('share.downloadCard'),
        image: previewUrl, onSecondary: () => { downloadOnly = true; },
      });
      if (!go) {
        if (downloadOnly) {
          track('share_card_download', { kind });
          if (await downloadShareCard(data, GAME_URL)) hud.toast(t('share.cardDownloaded'));
          return 'downloaded';
        }
        return 'cancelled';
      }
    }
    const outcome = await showRewarded(kind, text, { cardFile, hooks: shareHooks });
    track('share_outcome', { kind, outcome });
    return outcome;
  };
  const shareFailToast = (outcome: RewardOutcome): void => {
    hud.toast(outcome === 'capped' ? t('share.capped')
      : outcome === 'failed' ? t('share.failed') : t('boost.cancelled'), true);
  };
  const storyQueuedFor = new Set<number>();
  const showStory = (index: number) => {
    const ch = game.storyChapters()[index];
    if (!ch || index <= meta.storyShown) return;
    // 首局前 75 秒零弹窗(与首张决策卡同门)：故事也排队延后，不抢首分钟
    // 点顾客攒雇猫钱；到点后 hud 还会等停手/避派对，不与决策卡叠。
    const st = (game as unknown as Record<string, any>).state ?? {}; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!isDemo && (Number(st.prestigeCount) || 0) === 0
      && typeof st.timeSec === 'number' && st.timeSec < 75) {
      if (!storyQueuedFor.has(index)) {
        storyQueuedFor.add(index);
        setTimeout(() => { storyQueuedFor.delete(index); showStory(index); },
          (75 - st.timeSec) * 1000 + 200);
      }
      return;
    }
    meta.storyShown = index;
    const title = t(ch.titleKey);
    setTimeout(() => void hud.modal({
      icon: '📖',
      title: title === ch.titleKey ? t('story.title', { n: index + 1 }) : title,
      body: ch.text[meta.lang] ?? ch.text.en ?? t(`story.${index + 1}.body`),
      primary: t('story.continue'),
    }), 600);
    track('story_chapter', { index });
    persist();
  };

  // ---------- 专精二选一 / 天赋三选一（排队弹窗，不与故事/离线弹窗叠） ----------
  let choosing = false;
  let choicesSnoozedUntil = 0; // 稍后再选: 2 分钟后重弹, 不丢失
  // ---------- 决策卡全局节流队列（治 5 分钟 7 张自动弹打断经营） ----------
  // 任意两张自动弹卡间隔 ≥40 秒(以实际打开时刻算, hud 打点)，后到排队
  // 延后不丢弃；派对进行中不弹，延后到派对结束；首局首张不早于开局
  // 75 秒(首分钟零弹窗，首个派对 60–75 秒也不被卡打断)。玩家自己点
  // 药丸打开不受节流，但同样刷新间隔计时。排队期间构筑/抉择卡先挂
  // 药丸+红点，玩家想提前选随时能点。
  const CARD_GAP_MS = 40000;
  const FIRST_CARD_RUN_SEC = 75;
  function autoCardWaitMs(): number {
    let wait = 0;
    const st = (game as unknown as Record<string, any>).state ?? {}; // eslint-disable-line @typescript-eslint/no-explicit-any
    if ((Number(st.prestigeCount) || 0) === 0 && typeof st.timeSec === 'number')
      wait = Math.max(wait, (FIRST_CARD_RUN_SEC - st.timeSec) * 1000);
    if (hud.lastChoiceOpenedAt > 0)
      wait = Math.max(wait, hud.lastChoiceOpenedAt + CARD_GAP_MS - Date.now());
    const party = gv().partyLeftSec ?? 0;
    if (party > 0) wait = Math.max(wait, party * 1000 + 250);
    return Math.max(0, wait);
  }
  let cardRetryTimer = 0;
  let cardRetryAt = 0;
  /** 节流/暂缓到期主动重试，不靠 15 秒轮询把排队卡再拖一截。 */
  function scheduleCardRetry(waitMs: number): void {
    if (isDemo) return;
    const at = Date.now() + Math.max(250, waitMs + 150);
    if (cardRetryAt && cardRetryAt <= at) return; // 已有更早的重试排着
    if (cardRetryTimer) clearTimeout(cardRetryTimer);
    cardRetryAt = at;
    cardRetryTimer = window.setTimeout(() => {
      cardRetryTimer = 0; cardRetryAt = 0;
      void processChoices();
    }, at - Date.now());
  }
  const SPEC_ICONS: Record<string, string> = {
    goldenClaw: '👆', quickPaws: '🐾',
    milkDoubleCream: '🥛', milkWarmRefill: '👆',
    espressoDoubleShot: '☕', espressoRushRoast: '☀️',
    croissantButterLayers: '🥐', croissantGoldenCrust: '💥',
    cakeDisplayDeluxe: '🍰', cakeVipSlice: '👑',
    matchaDoubleWhisk: '🍵', matchaCalmShift: '🌙',
    iceCreamDoubleScoop: '🍦', iceCreamPawSundae: '🐾',
    terraceSunnyCrew: '🌞', terraceHandPoured: '🫗',
    statueRushBeacon: '🔆', statueStarResonance: '⭐',
  };
  const TALENT_ICONS: Record<string, string> = {
    heavyPaws: '👊', comboClaws: '🔥', tapFrenzy: '⚡',
    catTraining: '🎓', selfService: '🛎️', nightShift: '🌙',
    eventMagnet: '🧲', longEvents: '⏳', vipFeast: '👑',
  };
  // ---------- 中后期抉择事件（二选一，可暂缓：先挂药丸不打断） ----------
  let dilemmaSnoozedUntil = 0;
  let dilemmaPillFor = '';
  let buildAutoShownFor = '';
  type DilemmaOpt = { id: string; icon: string; name: string; desc: string; cost?: string; gain?: string };
  // 构筑共鸣预览行：选这张卡后其路线印记/倍率怎么变（所有选择卡共用）。
  // 让每次取舍的长期后果在点下去之前就看得见。
  const ROUTE_ICON: Record<string, string> = { click: '👆', auto: '🐾', event: '✨' };
  function synergyLine(optionId: string): string | undefined {
    const pv = game.synergyPreview(optionId);
    if (!pv) return undefined;
    const icon = ROUTE_ICON[pv.route] ?? '✨';
    if (pv.multAfter > 1) return t('build.synergy.tier', {
      icon, before: pv.marksBefore, after: pv.marksAfter, mult: pv.multAfter.toFixed(2),
    });
    if (pv.marksAfter < 4) return t('build.synergy.next', {
      icon, before: pv.marksBefore, after: pv.marksAfter, next: 4,
    });
    return t('build.synergy.plain', { icon, before: pv.marksBefore, after: pv.marksAfter });
  }
  function readDilemma(): { id: string; icon: string; title: string; body: string;
    options: DilemmaOpt[]; resolve: (id: string) => boolean } | null {
    const anyGame = game as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    let raw: any = (gv() as unknown as Record<string, unknown>).pendingDilemma; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (params.has('dilemma')) raw = { // 仅截图演示：样例抉择
      id: 'demo-rain', icon: '🌧️', titleKey: 'dilemma.demo.title', bodyKey: 'dilemma.demo.body',
      options: [
        { id: 'a', icon: '🥛', nameKey: 'dilemma.demo.a.name', descKey: 'dilemma.demo.a.desc', costCoins: 5000, gainCoins: 30000 },
        { id: 'b', icon: '☕', nameKey: 'dilemma.demo.b.name', descKey: 'dilemma.demo.b.desc', costCoins: 0, gainCoins: 12000 },
      ],
    };
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.options) || raw.options.length < 2) return null;
    const resolverName = ['chooseDilemma', 'resolveDilemma', 'chooseChoiceEvent',
      'resolveChoiceEvent', 'applyDilemma', 'chooseEventChoice']
      .find((fn) => typeof anyGame[fn] === 'function');
    const simResolve = typeof optional.sim?.chooseDilemma === 'function'
      ? (id: string) => optional.sim!.chooseDilemma(anyGame.state, id) : null;
    if (!resolverName && !simResolve && !params.has('dilemma')) return null; // 无结算入口就不展示，防点了没反应
    const txt = (key: unknown, fallback: unknown): string => {
      if (typeof key === 'string' && t(key) !== key) return t(key);
      return typeof fallback === 'string' ? fallback : typeof key === 'string' ? key : '';
    };
    const amount = (kind: 'cost' | 'gain', o: Record<string, any>): string | undefined => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const direct = o[`${kind}Text`];
      if (typeof direct === 'string' && direct) return direct;
      const n = o[`${kind}Coins`] ?? (kind === 'gain' ? o.rewardCoins : undefined) ?? o[kind];
      if (typeof n === 'number' && n > 0) return t(`dilemma.${kind}`, { n: fmt(n) });
      if (typeof n === 'string' && n) return n;
      return undefined;
    };
    return {
      id: String(raw.id ?? 'dilemma'),
      icon: typeof raw.icon === 'string' ? raw.icon : '✨',
      title: txt(raw.titleKey ?? raw.nameKey, raw.title ?? raw.name) || t('dilemma.title'),
      body: (() => {
        const base = txt(raw.bodyKey ?? raw.descKey, raw.body ?? raw.desc);
        // 领先路线已达共鸣档：明说卡池已被构筑偏置（后果可见）
        const b = gv().build;
        const isTimed = raw.id !== 'catTrait' && !String(raw.id ?? '').startsWith('miniSpec-');
        if (isTimed && b?.route && b.mult > 1) {
          const route = t(`talent.route.${b.route}`);
          return `${base} ${t('build.poolNote', { route })}`;
        }
        return base;
      })(),
      options: raw.options.slice(0, 2).map((o: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        // sim 抉择收益 = 路线倍率×时长，现场拼数字行（代价 costCoins 已冻结）
        const mults = (['click', 'auto', 'event'] as const)
          .filter((r) => typeof o[`${r}Mult`] === 'number' && o[`${r}Mult`] !== 1)
          .map((r) => `${t(`dilemma.route.${r}`)} ×${o[`${r}Mult`]}`);
        const baseGain = mults.length
          ? mults.join(' · ') + (o.durationSec
            ? ` · ${t('dilemma.duration', { n: Math.round(o.durationSec / 60) })}` : '')
          : amount('gain', o);
        const syn = synergyLine(String(o.id ?? ''));
        const gain = [baseGain, syn].filter(Boolean).join(' · ') || undefined;
        return {
          id: String(o.id ?? ''),
          icon: typeof o.icon === 'string' ? o.icon
            : o.route === 'click' ? '👆' : o.route === 'event' ? '✨' : '🐾',
          name: txt(o.nameKey ?? o.titleKey, o.name ?? o.title ?? o.fallbackName),
          desc: txt(o.descKey, o.desc),
          cost: amount('cost', o), gain,
        };
      }),
      resolve: (id: string) => {
        try {
          if (simResolve) { const r = simResolve(id); return r?.ok !== false; }
          if (!resolverName) return true;
          return anyGame[resolverName](id) !== false;
        } catch { return false; }
      },
    };
  }
  /** 构筑卡自动弹名额按轮次记：prestige 后特质/第1站小专精重新示范一次。 */
  function buildKey(id: string): string {
    const pc = Number((game as unknown as Record<string, any>) // eslint-disable-line @typescript-eslint/no-explicit-any
      .state?.prestigeCount) || 0;
    return `${pc}:${id}`;
  }
  function maybeDilemmaPill(): void {
    if (Date.now() < dilemmaSnoozedUntil) {
      scheduleCardRetry(dilemmaSnoozedUntil - Date.now());
      return;
    }
    const d = readDilemma();
    if (!d) { hud.hideDilemmaPill(); dilemmaPillFor = ''; return; }
    // 自动弹名额(治密度)：猫特质、第 1 站 10 级小专精(示范，玩家学会
    // 点药丸)、首个限时抉择各自动弹一次；第 2/3 站小专精与之后的限时
    // 抉择只挂药丸+红点。全部自动弹受全局节流队列管(≥40 秒/避派对/
    // 首局 ≥75 秒)，排队期间先挂药丸，玩家可提前点开，不丢弃。
    // 弹窗/选择卡/待选专精天赋在前时也先挂药丸，轮到再自动弹。
    const resolved = Number((game as unknown as Record<string, any>) // eslint-disable-line @typescript-eslint/no-explicit-any
      .state?.dilemmasResolved) || 0;
    const v = gv();
    const busy = choosing || v.talentOffer.length > 0 || v.pendingSpecs.length > 0
      || (v.partyLeftSec ?? 0) > 0 || document.querySelector('.overlay.on, #daily-overlay.on') !== null;
    const isBuild = d.id === 'catTrait' || d.id.startsWith('miniSpec-');
    const autoEligible = !isDemo && !params.has('dilemma')
      && ((d.id === 'catTrait' || d.id === 'miniSpec-milkSaucer')
        ? buildAutoShownFor !== buildKey(d.id)
        : !isBuild && !meta.dilemmaAutoShown && resolved === 0);
    if (autoEligible && !busy) {
      const wait = autoCardWaitMs();
      if (wait <= 0) {
        meta.dilemmaAutoShown = true;
        dilemmaPillFor = d.id;
        hud.hideDilemmaPill();
        persist();
        void openDilemma(d.id, true);
        return;
      }
      scheduleCardRetry(wait); // 排队延后，到点自动弹
    } else if (autoEligible && busy) {
      // 前面有卡/派对：节流到期或 3 秒后重试，不靠 15 秒轮询
      scheduleCardRetry(Math.max(autoCardWaitMs(), 3000));
    }
    if (dilemmaPillFor === d.id) return;
    dilemmaPillFor = d.id;
    // 构筑卡药丸写明是哪张(如「意式咖啡台 · 10级小专精」)，红点+脉冲引点
    const label = isBuild
      ? `✨ ${d.title}${meta.lang === 'zh' ? ' · 点开看看' : ' · tap to decide'}`
      : undefined;
    hud.showDilemmaPill(() => { void openDilemma(d.id); }, label);
  }
  async function openDilemma(id: string, auto = false): Promise<void> {
    const d = readDilemma();
    if (!d || d.id !== id) { dilemmaPillFor = ''; return; }
    if (d.id === 'catTrait' || d.id.startsWith('miniSpec-')) buildAutoShownFor = buildKey(d.id);
    const pick = await hud.showChoices({
      icon: d.icon, title: d.title, body: d.body, options: d.options, dilemma: true, auto,
    });
    dilemmaPillFor = '';
    if (pick === '__later__') { dilemmaSnoozedUntil = Date.now() + 120000; return; }
    if (d.resolve(pick)) {
      sfx('upgrade'); track('dilemma_pick', { id: d.id, pick });
      hud.toast(t('dilemma.chosen', { name: d.options.find((o) => o.id === pick)?.name ?? pick }));
      hud.render(gv(), boostState()); renderPages(); persist();
    } else { // 金币不够付代价：抉择还在桌上，稍后药丸回来
      sfx('error'); hud.toast(t('toast.cantAfford'), true);
      dilemmaSnoozedUntil = Date.now() + 30000;
    }
    void processChoices(); // 队列下一张排到没有(节流门把关，不会连弹)
  }

  async function processChoices(): Promise<void> {
    maybeDilemmaPill();
    if (choosing || isDemo) return;
    if (Date.now() < choicesSnoozedUntil) {
      scheduleCardRetry(choicesSnoozedUntil - Date.now());
      return;
    }
    choosing = true;
    try {
      for (;;) {
        if (document.getElementById('modal-overlay')?.classList.contains('on')) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        const v = gv();
        const pending = v.pendingSpecs[0];
        // 首局时序：早期路线二选一等雇到第一只猫再弹——首分钟只做一件事
        // （点顾客攒雇猫钱），不被弹窗打断连点/大单倒计时。
        const pathWaitingManager = pending?.kind === 'path'
          && !v.stations.some((s) => s.manager);
        if (!v.talentOffer.length && (!pending || pathWaitingManager)) break;
        // 全局节流队列：路线/大专精/天赋都排队延后不丢弃(≥40 秒间隔、
        // 派对中不弹、首局 ≥75 秒)，到期主动重试。
        const wait = autoCardWaitMs();
        if (wait > 0) { scheduleCardRetry(wait); break; }
        if (v.talentOffer.length) {
          const pick = await hud.showChoices({
            icon: '🌟', title: t('talent.title'), body: t('talent.body'), auto: true,
            options: v.talentOffer.map((o) => ({
              id: o.id,
              icon: TALENT_ICONS[o.id] ?? '🌟',
              tag: t(`talent.route.${o.route}`),
              name: t(o.nameKey) === o.nameKey ? o.fallbackName : t(o.nameKey),
              desc: t(o.descKey) === o.descKey ? '' : t(o.descKey),
              gain: synergyLine(o.id),
            })),
          });
          if (pick === '__later__') { choicesSnoozedUntil = Date.now() + 120000; break; }
          if (game.chooseTalent(pick)) {
            const o = v.talentOffer.find((x) => x.id === pick);
            sfx('prestige'); track('talent_pick', { id: pick });
            hud.toast(t('talent.chosen', { name: o ? (t(o.nameKey) === o.nameKey ? o.fallbackName : t(o.nameKey)) : pick }));
            renderPages(); persist();
          }
          continue;
        }
        if (pending && !pathWaitingManager) {
          const stationName = t(`station.${pending.stationId}.name`);
          const pick = await hud.showChoices({
            auto: true,
            icon: pending.kind === 'path' ? '✨' : STATION_VISUAL[pending.stationId].emoji,
            title: pending.kind === 'path'
              ? t('path.title') : t('spec.titleFor', { station: stationName }),
            body: pending.kind === 'path'
              ? t('path.body') : t('spec.bodyFor', { station: stationName }),
            options: pending.options.map((o) => ({
              id: o.id, icon: SPEC_ICONS[o.id] ?? '⭐',
              name: t(o.nameKey) === o.nameKey ? o.fallbackName : t(o.nameKey),
              desc: t(o.descKey) === o.descKey ? '' : t(o.descKey),
              gain: synergyLine(o.id),
            })),
          });
          if (pick === '__later__') { choicesSnoozedUntil = Date.now() + 120000; break; }
          if (game.chooseSpec(pending.stationId, pick)) {
            const o = pending.options.find((x) => x.id === pick);
            sfx('upgrade'); track('spec_pick', { station: pending.stationId, id: pick });
            hud.toast(t('spec.chosen', { name: o ? (t(o.nameKey) === o.nameKey ? o.fallbackName : t(o.nameKey)) : pick }));
            hud.render(gv()); renderPages(); persist();
          }
          continue;
        }
        break;
      }
    } finally {
      choosing = false;
      // 本轮卡处理完立刻看构筑/抉择卡排到没有(节流门会拦住太密的)
      maybeDilemmaPill();
    }
  }

  hud = new Hud(t, {
    onBuy: (id) => {
      if (game.buyStation(id as StationId)) {
        sfx('buy'); track('station_buy', { id });
        hud.popStation(id);
        fx.emit({ type: 'buy', stationId: id });
        // 故事延到雇第一只猫后讲：首分钟不弹任何弹窗，只点顾客攒雇猫钱
        syncScene(); renderPages();
        void processChoices();
      } else { sfx('error'); hud.toast(t('toast.cantAfford')); }
    },
    onHire: (id) => {
      const before = gv();
      const beforeRate = before.perSecondCalm; // 演出报常态速率, 不含派对×3(否则派对一结束数字对不上顶栏)
      const first = !before.stations.some((s) => s.manager);
      if (game.buyManager(id as StationId)) {
        sfx('hire'); track('hire', { id, first });
        hud.render(gv(), boostState());
        // 翻盘演出：全屏提示 + 自动收入数字从旧值跳到新值
        hud.hireCelebration(beforeRate, gv().perSecondCalm, first);
        fx.emit({ type: 'hire', stationId: id });
        syncScene(); renderPages(); persist();
        if (first) {
          // 演出退场后再讲故事、再弹路线二选一，逐个来不叠弹窗
          setTimeout(() => {
            if (meta.storyShown < 0) showStory(0);
            void processChoices();
          }, 2800);
        }
      } else { sfx('error'); hud.toast(t('toast.cantAfford')); }
    },
    onServe: (id) => {
      const r = game.serve(id as StationId);
      if (r.gain > 0) {
        sfx('coin');
        hud.toast(t('toast.served', { n: fmt(r.gain) }));
        hud.render(gv(), boostState());
      } else {
        sfx('error');
        hud.toast(r.reason === 'cooldown'
          ? t('shop.serveCooldown', { n: Math.ceil(r.cooldownSec) })
          : r.reason === 'managed' ? t('shop.serveManaged')
          : t('shop.serveNoStation'), true);
      }
    },
    onUpgrade: async (id) => {
      if (id.startsWith('switch')) {
        const v = gv();
        const u = v.upgrades.find((x) => x.id === id);
        const from = v.earlyPath === 'goldenClaw' ? t('path.goldenClaw.name') : t('path.quickPaws.name');
        const to = id === 'switchGoldenClaw' ? t('path.goldenClaw.name') : t('path.quickPaws.name');
        const ok = await hud.modal({
          icon: '🔀', title: t('upgrade.switchTitle'),
          body: t('upgrade.switchConfirm', { cost: fmt(u?.cost ?? 0), from, to }),
          primary: t('common.confirm'), secondary: t('common.cancel'),
        });
        if (!ok) return;
      }
      if (game.buyUpgrade(id)) {
        sfx('upgrade'); track('upgrade_buy', { id });
        hud.render(gv(), boostState()); renderPages();
      } else { sfx('error'); hud.toast(t('toast.cantAfford')); }
    },
    onPrestige: async () => {
      const v = gv();
      const pv = hud.prestigePreview(v);
      const ok = await hud.modal({
        icon: '⭐', title: t('prestige.title'),
        hero: `+${fmt(pv.gain)} ★`,
        body: `${t('prestige.preview.keepTitle')}：${pv.keep.join('、')}\n`
          + `${t('prestige.preview.loseTitle')}：${pv.lose.join('、')}`,
        lines: [
          `📈 ${t('prestige.preview.mult', { cur: pv.curMult.toFixed(1), next: pv.nextMult.toFixed(1) })}`,
          `⏱️ ${t('prestige.preview.recovery', { time: fmtTime(pv.recoverySec) })}`,
          `⭐ ${t('prestige.preview.nextStar', { n: fmt(Math.ceil(pv.toNextStar)) })}`,
        ],
        primary: t('prestige.confirmAction', { n: fmt(pv.gain) }),
        secondary: t('prestige.cancelAction'),
      });
      if (!ok) return;
      const gain = game.prestige();
      if (gain > 0) {
        meta.prestiges++;
        meta.runStartedAt = Date.now();
        sfx('prestige'); track('prestige', { gain });
        fx.emit({ type: 'prestige' });
        hud.toast(t('prestige.done'));
        syncScene(); renderPages(); persist();
        void processChoices(); // 声望天赋三选一
      }
    },
    onBoost: async (kind) => {
      const now = Date.now();
      if (meta.boostReadyAt[kind] > now) {
        hud.toast(t('boost.cooldownToast', {
          n: fmtTime((meta.boostReadyAt[kind] - now) / 1000),
        }), true);
        return;
      }
      if (kind === 'double' && gv().boostLeftSec > 0) {
        hud.toast(t('boost.activeToast', { n: fmtTime(gv().boostLeftSec) }), true);
        return;
      }
      track('ad_offer', { kind });
      const outcome = await rewardedShare(kind, true);
      if (outcome === 'downloaded') return; // 只下卡不发奖，也不进冷却
      if (outcome === 'cancelled' || outcome === 'failed' || outcome === 'capped') {
        shareFailToast(outcome);
        return;
      }
      // 真分享/确认复制/广告完成才进冷却; 冷却写进存档, 刷新/双开都不能连点刷
      meta.boostReadyAt[kind] = Date.now() + BOOST_COOLDOWN_MS[kind];
      const gain = game.boost(kind);
      sfx('coin'); track('boost', { kind, outcome });
      if (outcome === 'copied' || outcome === 'manual') hud.toast(t('boost.copied'));
      hud.toast(gain > 0 ? `+${fmt(gain)} 🪙`
        : outcome === 'ad' ? t('boost.active', { n: fmtTime(4 * 3600) })
        : outcome === 'copied' || outcome === 'manual' ? t('boost.active', { n: fmtTime(4 * 3600) })
        : t('boost.shared'));
      hud.render(gv(), boostState());
      persist();
    },
    onLang: (lang) => {
      meta.lang = lang;
      try { i18n.setLang(lang); } catch { /* noop */ }
      // 手动切换后更新 URL: ?lang=zh 时切英文刷新不再被 URL 覆盖
      try {
        const url = new URL(location.href);
        url.searchParams.set('lang', lang);
        history.replaceState(null, '', url);
      } catch { /* noop */ }
      track('lang_switch', { lang });
      hud.refreshStaticText(); renderPages();
      hud.render(gv(), boostState());
      fx.emit({ type: 'lang' }); // 招牌/连击等画布文案切语言重绘
      persist();
    },
    onToggleSound: () => {
      meta.sound = !meta.sound;
      try { optional.audio?.setSfxMuted?.(!meta.sound); } catch { /* noop */ }
      renderPages(); persist();
    },
    onToggleMusic: () => {
      meta.music = !meta.music;
      try { optional.audio?.setMusicMuted?.(!meta.music); } catch { /* noop */ }
      renderPages(); persist();
    },
    onReset: async () => {
      const ok = await hud.modal({
        icon: '🗑️', title: t('settings.reset'), body: t('settings.resetConfirm'),
        primary: t('common.confirm'), secondary: t('common.cancel'),
      });
      if (ok) {
        track('save_reset');
        resetting = true; // beforeunload persist 跳过, 旧状态不写回
        localStorage.removeItem(SAVE_KEY);
        localStorage.removeItem('cozy-cat-cafe:tutorial-done');
        localStorage.removeItem('cozy-cat-cafe:party-note-seen');
        location.reload();
      }
    },
    onGoalComplete: (stageId) => { sfx('milestone'); track('goal_complete', { stage: stageId }); },
  });

  // 每日回访钩子（daily.ts 自建 DOM；奖励走 grantCoins 公开 API，首局零弹窗）
  mountDaily({
    view: gv, grantCoins: (n) => game.grantCoins(n), toast: (m) => hud.toast(m),
    persist, refresh: () => { hud.render(gv(), boostState()); renderPages(); },
    streakDays: meta.streakDays, enabled: !isDemo,
  });

  // ---------- 里程碑 ----------
  const MILESTONES = [1000, 10000, 100000, 1000000, 10000000, 100000000];
  function checkMilestones(): void {
    const v = gv();
    for (const m of MILESTONES) {
      if (v.totalEarned >= m && !meta.milestonesSeen.includes(m)) {
        meta.milestonesSeen.push(m);
        fx.emit({ type: 'milestone' });
        hud.toast(t('milestone', { n: fmt(m) }));
        sfx('milestone'); track('milestone', { m }); persist();
      }
    }
  }

  // ---------- 随机事件（sim tick 触发，UI 只演出） ----------
  let bannerUntil = 0;
  function onSimEvent(event: string, coins: number): void {
    sfx('event'); track('event_shown', { event });
    if (event === 'rushHour') {
      fx.emit({ type: 'rush', on: true });
      hud.banner(t('event.rush.title'), t('event.rush.desc', { mult: 3, seconds: 15 }), '');
      bannerUntil = Infinity; // 倒计时由 rushLeftSec 驱动
    } else if (event === 'goldenPaw') {
      hud.banner(t('event.goldenPaw.title'), t('event.goldenPaw.desc'), '');
      bannerUntil = Infinity;
    } else if (event === 'vipCat') {
      hud.banner(t('event.vipCat.title'), t('event.vipCat.desc', { n: fmt(coins) }), '');
      bannerUntil = Date.now() + 4500;
      fx.emit({ type: 'milestone' });
    } else if (event === 'luckyNap') {
      hud.banner(t('event.luckyNap.title'), t('event.luckyNap.desc'), '');
      bannerUntil = Date.now() + 4500;
    }
  }

  // ---------- 点按 ----------
  // 场景 create 前顾客还没进店: 点舞台不结算(sim 无判定默认点中, 会白发币)。
  // 场景 create 时发 sync 请求, 那一刻起才算顾客可见可点。
  let sceneReady = false;
  // 商店站点图标非首屏必需: 场景就绪前先扣下 src, 不与 scene chunk 抢带宽;
  // 场景就绪(或 10 秒兜底)后恢复, 图标位置先显示 emoji 占位。
  const heldIcons: HTMLImageElement[] = [];
  const releaseIcons = (): void => {
    for (const img of heldIcons.splice(0)) {
      if (img.dataset.heldSrc) { img.src = img.dataset.heldSrc; delete img.dataset.heldSrc; }
    }
  };
  const iconObserver = new MutationObserver((records) => {
    if (sceneReady) return;
    for (const r of records) for (const node of Array.from(r.addedNodes)) {
      if (!(node instanceof HTMLElement)) continue;
      node.querySelectorAll<HTMLImageElement>('.station .s-ico img').forEach((img) => {
        const src = img.getAttribute('src');
        if (src) { img.dataset.heldSrc = src; img.removeAttribute('src'); heldIcons.push(img); }
      });
    }
  });
  iconObserver.observe(document.getElementById('page-shop')!, { childList: true, subtree: true });
  setTimeout(() => { iconObserver.disconnect(); releaseIcons(); }, 10000);
  fx.on((e) => {
    if (e.type === 'sync' && !e.owned.length) {
      sceneReady = true;
      iconObserver.disconnect();
      whenIdle(releaseIcons);
    }
  });
  const stage = document.getElementById('stage')!;
  document.getElementById('tap-zone')!.addEventListener('pointerdown', (e) => {
    if (!sceneReady) return;
    const rect = stage.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const gain = game.click();
    if (!meta.firstTap) { meta.firstTap = true; track('first_tap'); }
    // 点错（没点中排队顾客）零收益也零假反馈：不飞币、不响金币声，
    // 只留场景的爪印+箭头指回顾客。点对才有分级强反馈。
    if (gain > 0) {
      sfx('tap');
      if (game.lastClickCombo) { sfx('milestone'); hud.floater(x, y, `🔥 +${fmt(gain)}`, true); }
      else if (game.lastClickCrit) { sfx('milestone'); hud.floater(x, y, `💥 +${fmt(gain)}`, true); }
      else if (gain >= 5) hud.floater(x, y, `💛 +${fmt(gain)}`, true);
      else hud.floater(x, y, `+${fmt(gain)}`);
      hud.flyCoin(e.clientX, e.clientY);
    }
    fx.emit({ type: 'tap', x: x / rect.width, y: y / rect.height });
    hud.render(gv(), boostState());
  });

  // ---------- Phaser(懒执行) ----------
  // scene chunk 已由 index.html modulepreload 并行下载; 这里等目标条首帧
  // 画完再 import 执行 Phaser 解析, 首屏文字不被 1MB 引擎堵住。
  fx.on((e) => { if (e.type === 'sync' && !e.owned.length) syncScene(); });
  const startScene = async (): Promise<void> => {
    const [{ default: Phaser }, { CafeScene }] = await Promise.all([
      import('phaser'), import('./scenes/CafeScene'),
    ]);
    new Phaser.Game({
      type: Phaser.CANVAS, parent: 'game', width: 960, height: 720, // 2D 场景，Canvas 渲染更稳
      backgroundColor: '#f7e3c3',
      // autoCenter 必须关：hud.layoutOverlays 自己锚定画布 left/top，
      // Phaser 再加 margin-left 会双倍偏移（1920 实测画布 x 126↔251 闪跳）。
      scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.NO_CENTER },
      scene: [CafeScene], fps: { target: 60 }, render: { antialias: true },
    });
  };

  // ---------- 主循环 ----------
  hud.demoMode = isDemo;
  hud.render(gv(), boostState()); // 目标条+商店先出, 非首屏页签空闲再建
  whenIdle(renderPages);
  requestAnimationFrame(() => requestAnimationFrame(() => void startScene()));
  if (loaded.corrupted || game.loadError) hud.toast(t('save.corrupted'));
  hud.layoutOverlays();
  // 目标条填字后高度变化会让舞台变矮: 触发 Phaser 重新 FIT, 画布不裁切
  setTimeout(() => { window.dispatchEvent(new Event('resize')); hud.layoutOverlays(); }, 350);
  setTimeout(() => { window.dispatchEvent(new Event('resize')); hud.layoutOverlays(); }, 1500);
  // 新玩家不弹故事挡首屏点按；老存档（已有站点）照常补弹
  if (gv().stations.some((s) => s.level > 0)) showStory(game.storyUnlockedIndex());
  let last = performance.now();
  let pageTimer = 0;
  setInterval(() => {
    const now = performance.now();
    const dt = Math.min(1, (now - last) / 1000);
    last = now;
    const out = game.tick(dt);
    if (out.event) onSimEvent(out.event, out.eventCoins);
    if (out.newStoryChapter >= 0) showStory(out.newStoryChapter);
    for (const id of out.newAchievements) {
      const a = achievements().find((x) => x.id === id);
      hud.toast(`🏆 ${t('ach.unlocked')}${a ? ` ${a.name}` : ''}`);
      hud.markTabDot('achievements');
      sfx('achievement'); track('achievement', { id });
    }
    const v = gv();
    hud.render(v, boostState());
    // 事件倒计时 / 下一事件预告
    if (v.rushLeftSec > 0) hud.bannerCount(t('event.rush.countdown', { n: Math.ceil(v.rushLeftSec) }));
    else if (v.pawLeftSec > 0) hud.bannerCount(t('event.rush.countdown', { n: Math.ceil(v.pawLeftSec) }));
    else if (bannerUntil !== Infinity && Date.now() > bannerUntil) hud.hideBanner();
    else if (bannerUntil === Infinity) { bannerUntil = 0; fx.emit({ type: 'rush', on: false }); hud.hideBanner(); }
    hud.setEventTimer(v.nextEventInSec > 0 ? t('event.nextIn', { n: fmtTime(v.nextEventInSec) }) : '');
    try {
      optional.audio?.setMusicIntensity?.(Math.min(1, Math.log10(v.perSecond + 1) / 6));
    } catch { /* noop */ }
    pageTimer += dt;
    if (pageTimer > 1) { pageTimer = 0; renderPages(); checkMilestones(); }
  }, 100);
  setInterval(persist, 5000);
  setInterval(() => { void processChoices(); }, 15000); // 稍后再选到期重弹

  // ---------- 离线收益 (先报价, 领取/翻倍时入账, 总倍数与文案一致) ----------
  let offlineShowing = false;
  async function offerOffline(awaySec: number): Promise<void> {
    if (offlineShowing || isDemo) return;
    if (document.getElementById('choice-overlay')?.classList.contains('on')) {
      setTimeout(() => void offerOffline(awaySec), 3000); // 选择卡优先, 不叠弹窗
      return;
    }
    const quote = game.offlineQuote(awaySec);
    // welcomeBack 数据（sim 并行字段，防御式）：有则优先用其金额/连访，缺了本地算
    let wb = ((gv() as unknown as Record<string, unknown>).welcomeBack ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      const simWb = optional.sim?.welcomeBack?.(
        (game as unknown as Record<string, any>).state, Date.now(), // eslint-disable-line @typescript-eslint/no-explicit-any
        { grant: false, tzOffsetMinutes: -new Date().getTimezoneOffset() });
      if (simWb && typeof simWb === 'object') wb = { ...wb, ...simWb };
    } catch { /* 用本地计算 */ }
    const wbCoins = typeof wb.coins === 'number' ? wb.coins
      : typeof wb.offlineCoins === 'number' ? wb.offlineCoins : undefined;
    if (wbCoins !== undefined && wbCoins > quote.coins) quote.coins = wbCoins;
    if (quote.coins < 1) { if (quote.coins > 0) game.grantCoins(quote.coins); return; }
    offlineShowing = true;
    try {
      sfx('offline');
      track('offline_claim', { awaySec: Math.floor(awaySec), gain: Math.floor(quote.coins) });
      const capped = quote.creditedSec < awaySec - 60;
      const streak = Math.max(meta.streakDays,
        typeof wb.streakDays === 'number' ? wb.streakDays
          : typeof wb.streak === 'number' ? wb.streak : 0);
      // 下一目标差多少：下一站/雇猫/升级里最便宜的一个，按领取后余额算
      const v = gv();
      const cands: { label: string; cost: number }[] = [];
      const nextNew = v.stations.find((x) => x.level === 0);
      if (nextNew) cands.push({ label: t(`station.${nextNew.id}.name`), cost: nextNew.cost });
      const hire = v.stations.filter((x) => x.level > 0 && !x.manager)
        .sort((a, b) => a.managerCost - b.managerCost)[0];
      if (hire) cands.push({ label: `${t('shop.hire')} · ${t(`station.${hire.id}.name`)}`, cost: hire.managerCost });
      const up = v.upgrades.filter((x) => !x.owned && !x.locked).sort((a, b) => a.cost - b.cost)[0];
      if (up) cands.push({ label: t(up.nameKey) === up.nameKey ? up.fallbackName : t(up.nameKey), cost: up.cost });
      const goal = cands.sort((a, b) => a.cost - b.cost)[0];
      const short = goal ? goal.cost - (v.coins + quote.coins) : 0;
      const claim = await hud.modal({
        icon: '🐱', title: t('welcome.title'),
        hero: `+${fmt(quote.coins)} 🪙`,
        body: t('welcome.away', { time: fmtTime(awaySec) })
          + (capped ? ` ${t('offline.cappedNote', { h: Math.round(quote.creditedSec / 3600) })}` : ''),
        lines: [
          streak > 1 ? t('welcome.streak', { n: streak }) : t('welcome.streakFirst'),
          ...(goal ? [short > 0
            ? t('welcome.nextGoal', { goal: goal.label, n: fmt(Math.ceil(short)) })
            : t('welcome.nextGoalReady', { goal: goal.label })]
            : wb.nextMilestone ? [t('welcomeBack.nextMilestone', {
              target: fmt(wb.nextMilestone.target), n: fmt(Math.ceil(wb.nextMilestone.remaining)) })] : []),
        ],
        primary: t('welcome.claim', { n: fmt(quote.coins) }),
        secondary: t(adsAvailable() ? 'offline.double' : 'offline.doubleShare'),
        dismiss: 'primary', // 点遮罩/Esc = 收下基础奖励, 不丢钱
      });
      if (claim) {
        const gained = game.grantCoins(quote.coins);
        hud.toast(`+${fmt(gained)} 🪙`);
      } else {
        const outcome = await rewardedShare('instant', false);
        if (outcome !== 'cancelled' && outcome !== 'failed' && outcome !== 'capped'
          && outcome !== 'downloaded') {
          // 翻倍 = 再给等额一份, 总 2 倍 (不是基础+2小时全额的约3倍)
          const gained = game.grantCoins(quote.coins * 2);
          if (outcome === 'copied' || outcome === 'manual') hud.toast(t('boost.copied'));
          hud.toast(t('offline.doubleDone', { n: fmt(gained) }));
        } else {
          // 分享没成只发基础离线收益，并明确说清为什么没翻倍
          if (outcome !== 'downloaded') shareFailToast(outcome);
          const gained = game.grantCoins(quote.coins);
          hud.toast(`+${fmt(gained)} 🪙`);
        }
      }
      hud.render(gv(), boostState());
      renderPages();
      persist();
    } finally { offlineShowing = false; }
  }

  // 切后台回来补自动收益 (按离线规则), 不再白挂
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); persist(); return; }
    last = performance.now();
    if (hiddenAt) {
      const awaySec = (Date.now() - hiddenAt) / 1000;
      hiddenAt = 0;
      if (awaySec > 120) void offerOffline(awaySec);
    }
  });
  window.addEventListener('beforeunload', persist);

  // 双开页签同步: 另一页签写了较新进度就采用, 绝不回滚覆盖
  window.addEventListener('storage', (e) => {
    if (e.key !== SAVE_KEY || isDemo || resetting) return;
    if (!e.newValue) { location.reload(); return; } // 另一页签重置了
    try {
      const incoming = JSON.parse(e.newValue) as Save;
      const inMeta = incoming.meta;
      // boost 冷却取较晚者, 双开也不能绕冷却刷
      if (inMeta?.boostReadyAt) {
        meta.boostReadyAt.instant = Math.max(meta.boostReadyAt.instant,
          Number(inMeta.boostReadyAt.instant) || 0);
        meta.boostReadyAt.double = Math.max(meta.boostReadyAt.double,
          Number(inMeta.boostReadyAt.double) || 0);
      }
      const probe = new Game(incoming.state);
      const a = probe.progressTuple(); const b = game.progressTuple();
      const newer = a.some((v, i) => v !== b[i] && a.slice(0, i).every((w, j) => w === b[j]) && v > b[i]);
      if (newer) {
        if (game.applyExternalState(incoming.state)) {
          if (inMeta) {
            meta.storyShown = Math.max(meta.storyShown, inMeta.storyShown ?? -1);
            meta.milestonesSeen = [...new Set([
              ...meta.milestonesSeen, ...(inMeta.milestonesSeen ?? [])])];
            meta.prestiges = Math.max(meta.prestiges, inMeta.prestiges ?? 0);
            meta.firstTap = meta.firstTap || Boolean(inMeta.firstTap);
            meta.dilemmaAutoShown = meta.dilemmaAutoShown || Boolean(inMeta.dilemmaAutoShown);
          }
          syncScene(); renderPages();
          hud.render(gv(), boostState());
          hud.toast(t('save.synced'));
          void processChoices();
        }
      }
    } catch { /* 坏数据忽略, 不崩 */ }
  });

  if (save && !isDemo) {
    const awaySec = (Date.now() - save.savedAt) / 1000;
    if (awaySec > 120) setTimeout(() => void offerOffline(awaySec), 700);
  }
  persist();
  setTimeout(() => void processChoices(), 1200);
}

void boot();
