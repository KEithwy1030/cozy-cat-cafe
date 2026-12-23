/// <reference types="vite/client" />
// 入口组装：Phaser 场景层 + DOM HUD + sim 适配 + 存档/离线/事件/故事/成就。
// i18n/telemetry/audio（另一路已落地）经 import.meta.glob 接入，缺失走兜底不崩。
// t() 顺序：真 i18n → 别名键 → 英文兜底字典 → 键名（i18n 补齐前英文完整可玩）。
import Phaser from 'phaser';
import { CafeScene } from './scenes/CafeScene';
import { fx } from './scenes/bridge';
import { showRewarded } from './ui/ads';
import { Hud, fmt, fmtTime, type AchView } from './ui/hud';
import * as i18nFallback from './ui/i18nFallback';
import { Game, initSim, usingRealSim } from './ui/simAdapter';
import type { StationId } from './assets';

type Mod = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let i18n: Mod = i18nFallback as unknown as Mod;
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

const optional: { audio?: Mod; telemetry?: Mod } = {};
async function loadOptional(): Promise<void> {
  const grab = async (glob: Record<string, () => Promise<unknown>>) => {
    const loader = Object.values(glob)[0];
    if (!loader) return undefined;
    try { return (await loader()) as Mod; } catch { return undefined; }
  };
  const [realI18n, audio, telemetry] = await Promise.all([
    grab(import.meta.glob('./ui/i18n.ts')),
    grab(import.meta.glob('./ui/audio.ts')),
    grab(import.meta.glob('./ui/telemetry.ts')),
  ]);
  if (realI18n && typeof realI18n.t === 'function') i18n = realI18n;
  optional.audio = audio; optional.telemetry = telemetry;
}
function sfx(name: string): void {
  try { optional.audio?.playSfx?.(name); } catch { /* 音效失败不影响玩法 */ }
}
function track(event: string, data?: Record<string, unknown>): void {
  try { optional.telemetry?.track?.(event, data ?? {}); } catch { /* 埋点失败静默 */ }
}

// ---------- 存档 ----------
const SAVE_KEY = 'cozy-cat-cafe-save-v1';
interface Meta {
  lang: string; sound: boolean; music: boolean;
  storyShown: number; milestonesSeen: number[]; prestiges: number; firstTap: boolean;
}
interface Save { state: unknown; savedAt: number; meta: Meta }
const defaultMeta = (): Meta => ({
  lang: 'en', sound: true, music: true, storyShown: -1, milestonesSeen: [], prestiges: 0, firstTap: false,
});
function loadSave(): Save | null {
  try { const raw = localStorage.getItem(SAVE_KEY); return raw ? (JSON.parse(raw) as Save) : null; }
  catch { return null; }
}

async function boot(): Promise<void> {
  await Promise.all([initSim(), loadOptional()]);
  const params = new URLSearchParams(location.search);
  const save = params.has('demo') ? null : loadSave();
  const meta: Meta = { ...defaultMeta(), ...(save?.meta ?? {}) };
  // 语言优先级：URL ?lang=zh/en > 存档选择 > 浏览器语言（zh* 出中文，其余英文）
  const urlLang = params.get('lang');
  if (urlLang === 'zh' || urlLang === 'en') meta.lang = urlLang;
  else if (!save?.meta?.lang) meta.lang = (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  try { i18n.setLang(meta.lang); } catch { /* noop */ }
  const game = new Game(save?.state);
  track('session_start', { realSim: usingRealSim, returning: Boolean(save) });
  try { optional.audio?.initAudio?.(); optional.audio?.setMuted?.(!meta.sound); } catch { /* noop */ }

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
    meta.storyShown = 0;
  }

  const persist = () => {
    if (params.has('demo')) return;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ state: game.serialize(), savedAt: Date.now(), meta } satisfies Save));
    } catch { /* 存储满/禁用时静默 */ }
  };
  const syncScene = () => {
    const v = game.view();
    fx.emit({
      type: 'sync',
      owned: v.stations.filter((s) => s.level > 0).map((s) => s.id),
      managers: v.stations.filter((s) => s.manager).map((s) => s.id),
    });
  };

  let hud: Hud;
  const achievements = (): AchView[] => game.view().achievements.map((a) => {
    const nm = t(a.nameKey), ds = t(a.descKey);
    return {
      id: a.id, icon: '🏆',
      name: nm === a.nameKey ? a.fallbackName : nm,
      desc: ds === a.descKey ? '' : ds,
      progress: a.progress, done: a.done,
    };
  });
  const renderPages = () => {
    const v = game.view();
    hud.renderUpgrades(v);
    hud.renderAchievements(achievements());
    hud.renderPrestige(v);
    // 设置页每秒重建会关掉正在打开的语言下拉框：焦点在设置页内时跳过
    if (!document.getElementById('page-settings')?.contains(document.activeElement))
      hud.renderSettings({ lang: meta.lang, sound: meta.sound, music: meta.music });
  };
  const showStory = (index: number) => {
    const ch = game.storyChapters()[index];
    if (!ch || index <= meta.storyShown) return;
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
  const SPEC_ICONS: Record<string, string> = {
    milkWarmRefill: '👆', espressoRushRoast: '☀️', croissantGoldenCrust: '💥',
    cakeVipSlice: '🐱', matchaCalmShift: '😴', iceCreamPawSundae: '🐾',
    terraceSunnyCrew: '🐾', terraceHandPoured: '👆', statueRushBeacon: '☀️',
    statueStarResonance: '⭐',
  };
  async function processChoices(): Promise<void> {
    if (choosing) return;
    choosing = true;
    try {
      for (;;) {
        if (document.getElementById('modal-overlay')?.classList.contains('on')) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        const v = game.view();
        if (v.talentOffer.length) {
          const pick = await hud.showChoices({
            icon: '🌟', title: t('talent.title'), body: t('talent.body'),
            options: v.talentOffer.map((o) => ({
              id: o.id,
              icon: o.route === 'click' ? '👆' : o.route === 'auto' ? '🐾' : '✨',
              tag: t(`talent.route.${o.route}`),
              name: t(o.nameKey) === o.nameKey ? o.fallbackName : t(o.nameKey),
              desc: t(o.descKey) === o.descKey ? '' : t(o.descKey),
            })),
          });
          if (game.chooseTalent(pick)) {
            const o = v.talentOffer.find((x) => x.id === pick);
            sfx('prestige'); track('talent_pick', { id: pick });
            hud.toast(t('talent.chosen', { name: o ? (t(o.nameKey) === o.nameKey ? o.fallbackName : t(o.nameKey)) : pick }));
            renderPages(); persist();
          }
          continue;
        }
        const pending = v.pendingSpecs[0];
        if (pending) {
          const pick = await hud.showChoices({
            icon: '✨', title: t('spec.title'),
            body: t('spec.body', { station: t(`station.${pending.stationId}.name`) }),
            options: pending.options.map((o) => ({
              id: o.id, icon: SPEC_ICONS[o.id] ?? '⭐',
              name: t(o.nameKey) === o.nameKey ? o.fallbackName : t(o.nameKey),
              desc: t(o.descKey) === o.descKey ? '' : t(o.descKey),
            })),
          });
          if (game.chooseSpec(pending.stationId, pick)) {
            const o = pending.options.find((x) => x.id === pick);
            sfx('upgrade'); track('spec_pick', { station: pending.stationId, id: pick });
            hud.toast(t('spec.chosen', { name: o ? (t(o.nameKey) === o.nameKey ? o.fallbackName : t(o.nameKey)) : pick }));
            hud.render(game.view()); renderPages(); persist();
          }
          continue;
        }
        break;
      }
    } finally { choosing = false; }
  }

  hud = new Hud(t, {
    onBuy: (id) => {
      if (game.buyStation(id as StationId)) {
        sfx('buy'); track('station_buy', { id });
        hud.popStation(id);
        fx.emit({ type: 'buy', stationId: id });
        if (meta.storyShown < 0) showStory(0); // 首局先让玩家点按赚钱，买下第一站再讲故事
        syncScene(); renderPages();
        void processChoices();
      } else { sfx('error'); hud.toast(t('toast.cantAfford')); }
    },
    onHire: (id) => {
      if (game.buyManager(id as StationId)) {
        sfx('hire'); track('hire', { id });
        hud.toast(t('toast.hired'));
        fx.emit({ type: 'hire', stationId: id });
        syncScene(); renderPages();
      } else { sfx('error'); hud.toast(t('toast.cantAfford')); }
    },
    onServe: (id) => {
      const gain = game.serve(id as StationId);
      if (gain > 0) { sfx('coin'); hud.toast(t('toast.served', { n: fmt(gain) })); hud.render(game.view()); }
    },
    onUpgrade: (id) => {
      if (game.buyUpgrade(id)) { sfx('upgrade'); track('upgrade_buy', { id }); renderPages(); }
      else { sfx('error'); hud.toast(t('toast.cantAfford')); }
    },
    onPrestige: async () => {
      const ok = await hud.modal({
        icon: '⭐', title: t('prestige.title'), body: t('prestige.confirm'),
        primary: t('common.confirm'), secondary: t('common.cancel'),
      });
      if (!ok) return;
      const gain = game.prestige();
      if (gain > 0) {
        meta.prestiges++;
        sfx('prestige'); track('prestige', { gain });
        fx.emit({ type: 'prestige' });
        hud.toast(t('prestige.done'));
        syncScene(); renderPages(); persist();
        void processChoices(); // 声望天赋三选一
      }
    },
    onBoost: async (kind) => {
      track('ad_offer', { kind });
      const outcome = await showRewarded(kind, t('share.text', { n: fmt(game.view().perSecond) }));
      if (outcome === 'cancelled' || outcome === 'failed') { hud.toast(t('boost.cancelled')); return; }
      const gain = game.boost(kind);
      sfx('coin'); track('boost', { kind, outcome });
      hud.toast(gain > 0 ? `+${fmt(gain)} 🪙` : (outcome === 'copied' ? t('boost.copied') : t('boost.shared')));
      persist();
    },
    onLang: (lang) => {
      meta.lang = lang;
      try { i18n.setLang(lang); } catch { /* noop */ }
      track('lang_switch', { lang });
      hud.refreshStaticText(); renderPages(); persist();
    },
    onToggleSound: () => {
      meta.sound = !meta.sound;
      try { optional.audio?.setMuted?.(!meta.sound); } catch { /* noop */ }
      renderPages(); persist();
    },
    onToggleMusic: () => { meta.music = !meta.music; renderPages(); persist(); },
    onReset: async () => {
      const ok = await hud.modal({
        icon: '🗑️', title: t('settings.reset'), body: t('settings.resetConfirm'),
        primary: t('common.confirm'), secondary: t('common.cancel'),
      });
      if (ok) { track('save_reset'); localStorage.removeItem(SAVE_KEY); localStorage.removeItem('cozy-cat-cafe:tutorial-done'); location.reload(); }
    },
    onGoalComplete: (stageId) => { sfx('milestone'); track('goal_complete', { stage: stageId }); },
  });

  // ---------- 里程碑 ----------
  const MILESTONES = [1000, 10000, 100000, 1000000, 10000000, 100000000];
  function checkMilestones(): void {
    const v = game.view();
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
      hud.banner(t('event.rush.title'), t('event.rush.desc', { mult: 3, seconds: 30 }), '');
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
  const stage = document.getElementById('stage')!;
  document.getElementById('tap-zone')!.addEventListener('pointerdown', (e) => {
    const rect = stage.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const gain = game.click();
    sfx('tap');
    if (!meta.firstTap) { meta.firstTap = true; track('first_tap'); }
    if (game.lastClickCombo) { sfx('milestone'); hud.floater(x, y, `🔥 +${fmt(gain)}`, true); }
    else if (game.lastClickCrit) { sfx('milestone'); hud.floater(x, y, `💥 +${fmt(gain)}`, true); }
    else hud.floater(x, y, `+${fmt(gain)}`, gain >= 100);
    hud.flyCoin(e.clientX, e.clientY);
    fx.emit({ type: 'tap', x: x / rect.width, y: y / rect.height });
    hud.render(game.view());
  });

  // ---------- Phaser ----------
  new Phaser.Game({
    type: Phaser.CANVAS, parent: 'game', width: 960, height: 720, // 2D 场景，Canvas 渲染更稳
    backgroundColor: '#f7e3c3',
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    scene: [CafeScene], fps: { target: 60 }, render: { antialias: true },
  });
  fx.on((e) => { if (e.type === 'sync' && !e.owned.length) syncScene(); });

  // ---------- 主循环 ----------
  hud.render(game.view());
  renderPages();
  // 新玩家不弹故事挡首屏点按；老存档（已有站点）照常补弹
  if (game.view().stations.some((s) => s.level > 0)) showStory(game.storyUnlockedIndex());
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
    const v = game.view();
    hud.render(v);
    // 事件倒计时 / 下一事件预告
    if (v.rushLeftSec > 0) hud.bannerCount(t('event.rush.countdown', { n: Math.ceil(v.rushLeftSec) }));
    else if (v.pawLeftSec > 0) hud.bannerCount(t('event.rush.countdown', { n: Math.ceil(v.pawLeftSec) }));
    else if (bannerUntil !== Infinity && Date.now() > bannerUntil) hud.hideBanner();
    else if (bannerUntil === Infinity) { bannerUntil = 0; fx.emit({ type: 'rush', on: false }); hud.hideBanner(); }
    hud.setEventTimer(v.nextEventInSec > 0 ? t('event.nextIn', { n: fmtTime(v.nextEventInSec) }) : '');
    try {
      optional.audio?.setMusicIntensity?.(meta.music ? Math.min(1, Math.log10(v.perSecond + 1) / 6) : 0);
    } catch { /* noop */ }
    pageTimer += dt;
    if (pageTimer > 1) { pageTimer = 0; renderPages(); checkMilestones(); }
  }, 100);
  setInterval(persist, 5000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) persist(); });
  window.addEventListener('beforeunload', persist);

  // ---------- 离线收益 ----------
  if (save) {
    const awaySec = (Date.now() - save.savedAt) / 1000;
    if (awaySec > 120) {
      const gain = game.offline(awaySec);
      if (gain > 0) {
        sfx('offline'); track('offline_claim', { awaySec: Math.floor(awaySec), gain: Math.floor(gain) });
        setTimeout(async () => {
          const claim = await hud.modal({
            icon: '🐱', title: t('offline.title'),
            body: t('offline.desc', { time: fmtTime(awaySec) }),
            primary: t('offline.claim', { n: fmt(gain) }),
            secondary: t('offline.double'),
          });
          if (!claim) {
            const outcome = await showRewarded('instant', t('share.text', { n: fmt(game.view().perSecond) }));
            if (outcome !== 'cancelled' && outcome !== 'failed') {
              const extra = game.boost('instant');
              hud.toast(extra > 0 ? `+${fmt(extra)} 🪙` : t('boost.shared'));
            } else hud.toast(t('boost.cancelled'));
          }
          persist();
        }, 700);
      }
    }
  }
  persist();
  setTimeout(() => void processChoices(), 1200);
}

void boot();
