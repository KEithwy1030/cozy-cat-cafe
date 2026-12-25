// DOM HUD：顶部计数器、站点商店、升级/成就/声望/设置页签、事件横幅、
// 弹窗（离线/故事/声望确认）、飘字与金币飞向计数器。文案全走 t(key)。
import { ASSET_PATHS, STATION_VISUAL } from '../assets';
import type { GameView } from './simAdapter';
import { adsAvailable, adsUnlocked } from './ads';
import { fx } from '../scenes/bridge';

export type TFn = (key: string, vars?: Record<string, string | number>) => string;
export interface HudCallbacks {
  onBuy(id: string): void;
  onHire(id: string): void;
  onUpgrade(id: string): void;
  onServe(id: string): void;
  onPrestige(): void;
  onBoost(kind: 'double' | 'instant'): void;
  onLang(lang: string): void;
  onToggleSound(): void;
  onToggleMusic(): void;
  onReset(): void;
  /** 目标梯子某一级完成（音效/埋点钩子，可选）。 */
  onGoalComplete?(stageId: string): void;
}

export function fmt(n: number): string {
  if (!Number.isFinite(n)) return '∞';
  const units = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp', 'Oc'];
  let u = 0;
  let v = n;
  while (Math.abs(v) >= 1000 && u < units.length - 1) { v /= 1000; u++; }
  for (;;) {
    const str = u === 0 ? String(Math.floor(v))
      : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
    // 进位: 999.6K 四舍五入成 1000K 时升一档显示 1.00M
    if (Math.abs(parseFloat(str)) >= 1000 && u < units.length - 1) { v /= 1000; u++; continue; }
    return str + units[u];
  }
}
/** 目标价向上取整显示（进度条分母不许出现 15/15 还没攒够）。 */
export function fmtCeil(n: number): string {
  return fmt(Math.ceil(n));
}
/** 还差多少：差额>0 时至少显示 1，不出现「还差0」。 */
export function fmtShort(diff: number): string {
  return diff > 0 ? fmt(Math.max(1, Math.ceil(diff))) : fmt(0);
}
/** Rate formatting shared by the top counter and station cards (one
 * 口径）: sub-10 rates keep one decimal instead of flooring to 0. */
export function fmtRate(n: number): string {
  if (!Number.isFinite(n)) return '∞';
  if (n > 0 && n < 10) return String(Math.round(n * 10) / 10);
  return fmt(n);
}
export function fmtTime(sec: number): string {
  if (sec < 60) return `${Math.floor(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${Math.floor(sec % 60)}s`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

/** 爽感量级分档：按收益绝对量级 log 分 1–5 档（10→1、100→2、3K→3、100K→4、3M→5），
 *  中后期大额收入演出肉眼可见地比首局大；base 为该类大时刻的保底档。 */
export function tierForAmount(amount: number, base = 1): number {
  const score = Math.log10(Math.max(1, Math.abs(amount) || 1));
  return Math.min(5, Math.max(base, 1 + Math.floor(score / 1.5)));
}
/** 从飘字/横幅文案里解析金额（+1.23K / 45M 🪙），解析不到返回 0。 */
export function parseAmount(text: string): number {
  const m = text.replace(/,/g, '').match(/([\d.]+)\s*(Qa|Qi|Sx|Sp|Oc|[KMBT])?/);
  if (!m) return 0;
  const mult: Record<string, number> = {
    '': 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12, Qa: 1e15, Qi: 1e18, Sx: 1e21, Sp: 1e24, Oc: 1e27,
  };
  return parseFloat(m[1]) * (mult[m[2] ?? ''] ?? 1);
}

const $ = (id: string) => document.getElementById(id)!;
const TABS = ['shop', 'upgrades', 'achievements', 'prestige', 'settings'] as const;

export interface AchView {
  id: string; icon: string; name: string; desc: string;
  progress: number; done: boolean; cur: number; target: number;
}
export interface BoostState { instantCdSec: number; doubleCdSec: number }
export interface ChoiceOption {
  id: string; icon: string; tag?: string; name: string; desc: string;
  /** 抉择卡代价/收益数字行（已本地化短句），缺省不显示。 */
  cost?: string; gain?: string;
}
/** 声望预览（sim 并行加字段，形状未定死）：全部可选，缺了用现有数据算。 */
export interface PrestigePreviewView {
  starsGain?: number; gain?: number; pendingStars?: number;
  currentMult?: number; curMult?: number; nextMult?: number; multAfter?: number;
  multiplierBefore?: number; multiplierAfter?: number;
  recoverySec?: number; etaSec?: number; recoverSec?: number;
  estimatedRecoveryMinutes?: number; recommended?: boolean;
  nextStarAt?: number; coinsToNextStar?: number; toNextStar?: number;
  keep?: string[]; lose?: string[]; resets?: string[];
}
export interface SettingsView { lang: string; sound: boolean; music: boolean }

interface GoalState {
  index: number; id: string; title: string; reward: string;
  frac: number; progress: string; ready: boolean;
  tutorialKey?: string; tutorialVars?: Record<string, string | number>;
  target: HTMLElement | null;
  /** 当前目标要攒到的金币数（升级确认只在真影响目标时弹）。 */
  targetCost?: number;
  /** 推进当前目标的购买键（攒钱中也标 🎯 虚线框，发光只在 ready 时）。 */
  purchaseTarget?: HTMLElement | null;
  /** 同样推进目标的备选购买键（如 grow 的雇猫路线），攒钱中不降级。 */
  advanceTargets?: HTMLElement[];
}
const GOAL_IDS = ['tap', 'buyFirst', 'staff', 'second', 'expand',
  'spec', 'nextStation', 'growSpec', 'hireNext', 'prestige'];
const TUTORIAL_DONE_KEY = 'cozy-cat-cafe:tutorial-done';
function loadTutorialDone(): string[] {
  try {
    const raw = localStorage.getItem(TUTORIAL_DONE_KEY);
    const arr: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}
function saveTutorialDone(done: Set<string>): void {
  try { localStorage.setItem(TUTORIAL_DONE_KEY, JSON.stringify([...done])); } catch { /* 忽略 */ }
}

export class Hud {
  private stationEls = new Map<string, {
    root: HTMLElement; meta: HTMLElement; buy: HTMLButtonElement; hire: HTMLButtonElement;
    name: HTMLElement; desc: HTMLElement; ico: HTMLButtonElement; cd: HTMLElement;
    stars: HTMLElement; prog: HTMLElement; progFill: HTMLElement;
  }>();
  private toastTimer = 0;
  private toastQueue: string[] = [];
  private toastShowing = false;
  // 增量渲染: 页签卡片按 id 复用, 每秒只改文本/状态, 不重建 DOM 丢焦点
  private upgradeEls = new Map<string, { card: HTMLElement; btn: HTMLButtonElement; sig: string; prog: HTMLElement; progFill: HTMLElement }>();
  private achEls = new Map<string, { row: HTMLElement; sig: string }>();
  private prestigeEls: {
    title: HTMLElement; desc: HTMLElement; preview: HTMLElement;
    btn: HTMLButtonElement; talentsCard: HTMLElement; sig: string;
  } | null = null;
  private celebratingUntil = 0; // 雇猫演出期间 toast 排队合并，不叠三层
  private prevManagers = -1; // render 里先于目标/boost 提示侦测雇猫（演出由 main 在 render 后才调）
  private urgentToasts = new Set<string>();
  private bannerTimer = 0;
  private dilemmaPill: HTMLButtonElement | null = null;
  /** 最近一张决策卡实际打开的时刻(epoch ms, 手动点药丸也算)。
   *  main 的节流队列与 showChoices 的开卡守门都以它算 40 秒间隔——
   *  以实际打开为准, 不以调用为准(hud 内部还要等停手/弹窗互斥)。 */
  lastChoiceOpenedAt = 0;
  private settingsEls: {
    sel: HTMLSelectElement; sound: HTMLButtonElement; music: HTMLButtonElement;
    labels: HTMLElement[]; sig: string;
  } | null = null;
  private pagesStale = true; // 语言切换后整页重建一次
  private upgradesExpanded = false;
  private upgradesToggle: HTMLButtonElement | null = null;
  private prevOutput = new Map<string, number>();
  private outputToastAt = 0;
  private stageSize = '';
  demoMode = false;
  private adsShown: boolean | null = null; // null=首帧未判（老存档直接显示不弹提示）
  private modalResolve: ((primary: boolean) => void) | null = null;
  // 目标梯子状态
  private lastView: GameView | null = null;
  private goalIndex = -1; // -1=尚未首渲染（不庆祝存档进度）
  private goalTitle = '';
  private goalReady = false;
  private glowEl: HTMLElement | null = null;
  private prestigeStarsBase: number | null = null;
  private prevStars: number | null = null; // 星星增量检测：prestige 大时刻演出触发
  private lastPrestigeAt = 0; // prestige 大横幅播放中，天赋卡延后弹不许盖住它
  private tutorialDone = new Set<string>(loadTutorialDone());
  // 故事弹窗延迟：记玩家最后一次操作，停手/目标推进后才弹，不打断连点
  private lastInputAt = 0;
  private partyLeftSec = 0; // 派对高潮期故事弹窗延后（render 每帧更新）
  private storyChain: Promise<unknown> = Promise.resolve();
  private modalIsStory = false;
  private modalDismiss: 'primary' | 'secondary' = 'secondary';
  private modalOnSecondary: (() => void) | null = null;
  private cancelChoices: (() => void) | null = null;
  // 教学气泡淡出计时（同一阶段停留过久自动变淡，不常驻抢画面）
  private bubbleKey = '';
  private bubbleSince = 0;
  private prevPartyLeft = -1; // 派对开始/冲刺侦测（-1=首帧不演）
  private lastRainAt = 0; // 大额飘字金币雨限频，防连点刷爆 DOM
  private overlayGuardUntil = 0; // 弹窗开启瞬间点击穿透保护截止时刻

  constructor(private t: TFn, private cb: HudCallbacks) {
    this.buildGoalBar();
    this.buildTabs();
    // 禁用态按钮可点: 给 toast 解释原因, 不装死 (aria-disabled 而非 disabled)
    const boostClick = (kind: 'double' | 'instant') => () => {
      const btn = $(kind === 'double' ? 'boost-double' : 'boost-instant') as HTMLButtonElement;
      if (btn.getAttribute('aria-disabled') === 'true') {
        if (btn.dataset.reason) this.toast(btn.dataset.reason, true);
        return;
      }
      cb.onBoost(kind);
    };
    $('boost-double').addEventListener('click', boostClick('double'));
    $('boost-instant').addEventListener('click', boostClick('instant'));
    $('modal-primary').addEventListener('click', () => this.closeModal(true));
    $('modal-secondary').addEventListener('click', () => {
      this.modalOnSecondary?.();
      this.closeModal(false);
    });
    const markInput = () => { this.lastInputAt = performance.now(); };
    window.addEventListener('pointerdown', markInput, true);
    window.addEventListener('keydown', markInput, true);
    // 弹窗关闭方式一致: 点遮罩空白 / Esc = 取消（次按钮）；
    // 离线领取类 dismiss='primary'（关掉=收下基础奖励，不丢钱）；
    // 选择卡 Esc = 稍后再选。确认类绝不因误点遮罩而执行。
    $('modal-overlay').addEventListener('click', (e) => {
      if (e.target === $('modal-overlay') && this.modalResolve)
        this.closeModal(this.modalDismiss === 'primary');
    });
    // toast 永远压在演出横幅（z90）之上，不再被雇猫横幅半遮
    if (!document.getElementById('toast-layer-style')) {
      const st = document.createElement('style');
      st.id = 'toast-layer-style';
      st.textContent = '#toast{z-index:96!important}'
        + '#toast.below-celebrate{top:auto!important;bottom:84px}';
      document.head.append(st);
    }
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (Date.now() < this.overlayGuardUntil) return; // 开启瞬间不吃误触 Esc
      if ($('choice-overlay').classList.contains('on')) this.cancelChoices?.();
      else if (this.modalResolve) this.closeModal(this.modalDismiss === 'primary');
    });
    window.addEventListener('resize', () => this.layoutOverlays());
    $('boost-bar').style.display = 'none'; // 首帧 render 前先藏，防广告按钮闪现首屏
    const note = document.createElement('div');
    note.id = 'boost-note'; note.style.display = 'none';
    $('boost-bar').append(note);
    this.refreshStaticText();
  }

  refreshStaticText(): void {
    const t = this.t;
    $('title').textContent = `🐱 ${t('game.title')}`;
    // 底部提示与真实目标一致：点排队的顾客（不是点咖啡馆）
    const hint = t('ui.tapHint');
    $('tap-hint').textContent = hint === 'ui.tapHint' ? 'Tap the customers in line to earn coins!' : hint;
    $('rate-pill').title = t('hud.rateHelp');
    $('star-pill').title = t('hud.starHelp');
    let starLabel = document.getElementById('star-label');
    if (!starLabel) {
      starLabel = document.createElement('small');
      starLabel.id = 'star-label';
      $('star-pill').append(starLabel);
    }
    starLabel.textContent = t('hud.starLabel');
    // 无广告 SDK 时文案说分享, 有 SDK 才说看广告 (文案与行为一致)
    const ads = adsAvailable();
    const dbl = $('boost-double') as HTMLButtonElement;
    const inst = $('boost-instant') as HTMLButtonElement;
    if (dbl.getAttribute('aria-disabled') !== 'true')
      dbl.textContent = t(ads ? 'boost.double' : 'boost.doubleShare');
    if (inst.getAttribute('aria-disabled') !== 'true')
      inst.textContent = t(ads ? 'boost.instant' : 'boost.instantShare');
    this.pagesStale = true; // 语言/文案变了, 页签下次渲染整页重建一次
    document.querySelectorAll<HTMLElement>('.tab').forEach((el) => {
      const key = el.dataset.tab!;
      el.childNodes[0].textContent = t(`tab.${key}`);
    });
    for (const [id, els] of this.stationEls) {
      els.name.textContent = t(`station.${id}.name`);
      els.desc.textContent = t(`station.${id}.desc`);
    }
    this.buildChipSig = ''; // 语言切换时身份牌文案跟着换
    if (this.lastView) { this.renderBuildChip(this.lastView); this.renderGoal(this.lastView); }
  }

  private buildTabs(): void {
    const nav = $('tabs');
    for (const tab of TABS) {
      const b = document.createElement('button');
      b.className = 'tab'; b.dataset.tab = tab;
      b.append(document.createTextNode(tab));
      const dot = document.createElement('span'); dot.className = 'dot'; b.append(dot);
      b.addEventListener('click', () => this.showTab(tab));
      nav.append(b);
    }
    this.showTab('shop');
  }
  showTab(tab: string): void {
    document.querySelectorAll<HTMLElement>('.tab').forEach((el) =>
      el.classList.toggle('on', el.dataset.tab === tab));
    for (const p of TABS) $(`page-${p}`).classList.toggle('on', p === tab);
    const dot = document.querySelector<HTMLElement>(`.tab[data-tab="${tab}"] .dot`);
    if (dot) dot.classList.remove('on');
  }
  markTabDot(tab: string): void {
    document.querySelector(`.tab[data-tab="${tab}"] .dot`)?.classList.add('on');
  }

  /** 画布锚定: boost/派对药丸/横幅贴画布矩形, 不飘到画布外 (1920 大屏 letterbox)。 */
  layoutOverlays(): boolean {
    const stage = $('stage');
    const canvas = document.querySelector<HTMLCanvasElement>('#game canvas');
    if (!canvas) return false;
    const sr = stage.getBoundingClientRect();
    if (!sr.width || !sr.height) return false;
    // 画布 CSS 尺寸自己按 4:3 fit 舞台 (Phaser FIT 在目标条高度变化后
    // 不重算, 1920 下画布会高出舞台被裁): 尺寸/位置都锚定舞台矩形。
    const fitW = Math.min(sr.width, sr.height * 4 / 3);
    const fitH = fitW * 3 / 4;
    canvas.style.width = `${fitW}px`;
    canvas.style.height = `${fitH}px`;
    canvas.style.margin = '0';
    canvas.style.position = 'absolute';
    canvas.style.left = `${(sr.width - fitW) / 2}px`;
    canvas.style.top = `${(sr.height - fitH) / 2}px`;
    const cr = canvas.getBoundingClientRect();
    if (!cr.width) return false;
    const left = Math.max(0, cr.left - sr.left);
    const top = Math.max(0, cr.top - sr.top);
    const right = Math.max(0, sr.right - cr.right);
    const boost = $('boost-bar');
    boost.style.left = `${left + 8}px`;
    boost.style.top = `${top + 8}px`;
    const pill = document.getElementById('event-timer');
    if (pill) { pill.style.right = `${right + 8}px`; pill.style.top = `${top + 8}px`; }
    const note = document.getElementById('party-note');
    if (note) { note.style.right = `${right + 8}px`; note.style.top = `${top + 46}px`; }
    const banner = $('banner');
    banner.style.left = `${left + cr.width / 2}px`;
    banner.style.top = `${top + 14}px`;
    const hint = $('tap-hint');
    hint.style.left = `${left + cr.width / 2}px`;
    hint.style.bottom = `${Math.max(8, sr.bottom - cr.bottom + 10)}px`;
    return true;
  }

  /** 每帧/每 tick 刷新数值（只改文本与状态，不重建 DOM）。 */
  render(v: GameView, boost?: BoostState): void {
    const t = this.t;
    // 雇猫侦测必须在目标完成 toast / 新功能提示之前：main 先 render 后 hireCelebration，
    // 只靠演出时设 celebratingUntil 会漏掉同帧已弹出的两层（实测三层同屏）。
    const managers = v.stations.filter((st) => st.manager).length;
    if (this.prevManagers >= 0 && managers > this.prevManagers && !this.demoMode) {
      this.celebratingUntil = Date.now() + 3200; // 含淡出，退场后才出下一层
      const toastEl = $('toast');
      if (toastEl.classList.contains('on') && toastEl.textContent
        && !toastEl.textContent.startsWith('🎉')) {
        this.toastQueue.unshift(toastEl.textContent); // 已在屏的非目标提示退场排队，演出后重出
      }
      toastEl.classList.remove('on');
      if (this.toastShowing) { this.toastShowing = false; this.nextToast(); }
    }
    this.prevManagers = managers;
    this.partyLeftSec = v.partyLeftSec ?? 0;
    // 派对量级演出：按派对期预计多赚的钱分档下金币雨（首局小雨、中后期暴雨多波）；
    // 剩 5 秒冲刺再补一波。pointer-events 穿透，不挡派对期连点。
    if (!this.demoMode && this.prevPartyLeft >= 0) {
      const estGain = Math.max(0, v.perSecondCalm) * Math.max(1, this.partyLeftSec) * 2;
      if (this.prevPartyLeft <= 0 && this.partyLeftSec > 0) {
        const tier = tierForAmount(estGain, 2);
        this.celebratingUntil = Math.max(this.celebratingUntil, Date.now() + 1500 + tier * 250);
        this.grandFx(tier, ['🪙', '🎉', '⭐', '🐾']);
      } else if (this.prevPartyLeft > 5 && this.partyLeftSec <= 5 && this.partyLeftSec > 0) {
        this.grandFx(Math.max(2, tierForAmount(estGain, 2) - 1), ['🪙', '🔥', '⭐']);
      }
    }
    this.prevPartyLeft = this.partyLeftSec;
    this.renderBuildChip(v);
    $('coins').textContent = fmt(v.coins);
    $('rate').textContent = t('hud.perSecond', { n: fmtRate(v.perSecond) });
    $('stars').textContent = fmt(v.stars);
    // prestige 落账瞬间：把确切增量/总量发给场景做大数字滚动 + 星星药丸弹跳
    if (this.prevStars !== null && v.stars > this.prevStars && !this.demoMode) {
      const gain = v.stars - this.prevStars;
      // 量级分档：星数增量越大，星雨波次/大字/停留越夸张（5★ 起步 3 档，200★+ 满档）
      const tier = tierForAmount(gain * 400, 3);
      this.lastPrestigeAt = Date.now();
      this.celebratingUntil = Date.now() + 2400 + tier * 350; // toast 也排队，不叠大横幅
      fx.emit({ type: 'grand', kind: 'prestige', gain, total: v.stars });
      this.grandFx(tier, ['⭐', '🌟', '✨', '🪙'], `+${fmt(gain)} ★`);
      const pill = document.getElementById('star-pill');
      if (pill) {
        if (!document.getElementById('grand-pill-style')) {
          const st = document.createElement('style');
          st.id = 'grand-pill-style';
          st.textContent = '#star-pill.grand-bump{animation:grandBump .7s ease}'
            + '@keyframes grandBump{30%{transform:scale(1.45) rotate(-3deg)}60%{transform:scale(1.2) rotate(2deg)}}';
          document.head.append(st);
        }
        pill.classList.remove('grand-bump'); void pill.offsetWidth; pill.classList.add('grand-bump');
      }
    }
    this.prevStars = v.stars;
    const starLabel = document.getElementById('star-label');
    if (starLabel) starLabel.style.display = v.stars > 0 ? 'none' : '';
    // boost 两按钮: 生效中/冷却中禁用并显示倒计时, 点击给 toast 解释
    const ads = adsAvailable();
    const setBoost = (id: string, labelKey: string, cdSec: number, activeSec: number) => {
      const btn = $(id) as HTMLButtonElement;
      if (activeSec > 0) {
        btn.setAttribute('aria-disabled', 'true');
        btn.classList.add('is-disabled');
        btn.textContent = t('boost.active', { n: fmtTime(activeSec) });
        btn.dataset.reason = t('boost.activeToast', { n: fmtTime(activeSec) });
      } else if (cdSec > 0) {
        btn.setAttribute('aria-disabled', 'true');
        btn.classList.add('is-disabled');
        btn.textContent = `${t(labelKey)} · ${t('boost.cooldown', { n: fmtTime(cdSec) })}`;
        btn.dataset.reason = t('boost.cooldownToast', { n: fmtTime(cdSec) });
      } else {
        btn.removeAttribute('aria-disabled');
        btn.classList.remove('is-disabled');
        btn.textContent = t(labelKey);
        delete btn.dataset.reason;
      }
    };
    setBoost('boost-double', ads ? 'boost.double' : 'boost.doubleShare',
      boost?.doubleCdSec ?? 0, v.boostLeftSec);
    setBoost('boost-instant', ads ? 'boost.instant' : 'boost.instantShare',
      boost?.instantCdSec ?? 0, 0);
    // 广告/激励按钮首局隐藏：雇到第一个店员才出现并轻提示用途（延迟避开入职 toast）
    const unlocked = adsUnlocked(v.stations);
    if (unlocked !== this.adsShown) {
      const bar = $('boost-bar');
      bar.style.display = unlocked ? '' : 'none';
      if (unlocked && this.adsShown === false) {
        bar.classList.remove('boost-in'); void bar.offsetWidth; bar.classList.add('boost-in');
        const note = document.getElementById('boost-note');
        if (note) {
          note.textContent = t(ads ? 'ads.unlock.toast' : 'ads.unlock.toastShare');
          // 雇猫演出退场后再露新功能提示，不与横幅叠层
          const showNote = () => {
            const wait = this.celebrateWait();
            if (wait > 0) { setTimeout(showNote, wait + 60); return; }
            if (document.querySelector('#toast.on') || this.toastShowing || this.toastQueue.length) { setTimeout(showNote, 400); return; }
            note.style.display = '';
            setTimeout(() => { note.style.display = 'none'; }, 8000);
          };
          setTimeout(showNote, Math.max(0, this.celebratingUntil - Date.now()));
        }
      }
      this.adsShown = unlocked;
      this.layoutOverlays();
    }
    // 派对药丸首局解释: 第一次看到倒计时时在药丸下方挂一句说明
    if (v.nextEventInSec > 0 && !this.demoMode) this.maybePartyNote();
    // 画布尺寸/位置变了才重锚定 (resize/旋转/面板变化)。位置必须进 key:
    // 场景异步加载后 hud 的 resize 监听先于 Phaser 注册, dispatch resize 时
    // layoutOverlays 先跑、Phaser autoCenter 后跑把 margin-left 125 加回来,
    // 与 left 125 叠成双倍偏移 (1920 下画布 x=250、boost 锚在 134 画布外);
    // 只看尺寸发现不了这种漂移, 带上 offset 后下一 tick 自愈重锚。
    const stage = $('stage');
    const canvasEl = document.querySelector<HTMLCanvasElement>('#game canvas');
    const sizeKey = `${stage.clientWidth}x${stage.clientHeight}|${canvasEl?.clientWidth ?? 0}x${canvasEl?.clientHeight ?? 0}@${canvasEl?.offsetLeft ?? 0},${canvasEl?.offsetTop ?? 0}`;
    if (sizeKey !== this.stageSize && this.layoutOverlays()) this.stageSize = sizeKey;

    const shop = $('page-shop');
    v.stations.forEach((s, idx) => {
      let els = this.stationEls.get(s.id);
      if (!els) {
        const root = document.createElement('div');
        root.className = 'station';
        root.innerHTML = `
          <button type="button" class="s-ico" style="background:${STATION_VISUAL[s.id].css}">${STATION_VISUAL[s.id].emoji}
            <img src="${ASSET_PATHS.station(s.id)}" alt="" loading="lazy" decoding="async" fetchpriority="low" onerror="this.remove()">
            <span class="s-cd"></span></button>
          <div class="s-mid"><div class="s-name"></div><div class="s-desc"></div><div class="s-meta"></div>
            <div class="s-stars" aria-hidden="true"></div>
            <div class="s-prog" aria-hidden="true"><i></i></div></div>
          <div class="s-btns"><button class="buy-btn"></button><button class="hire-btn"></button></div>`;
        shop.append(root);
        els = {
          root,
          meta: root.querySelector('.s-meta')!,
          buy: root.querySelector('.buy-btn')!,
          hire: root.querySelector('.hire-btn')!,
          name: root.querySelector('.s-name')!,
          desc: root.querySelector('.s-desc')!,
          ico: root.querySelector('.s-ico')!,
          cd: root.querySelector('.s-cd')!,
          stars: root.querySelector('.s-stars')!,
          prog: root.querySelector('.s-prog')!,
          progFill: root.querySelector('.s-prog>i')!,
        };
        // 禁用态可点给解释; 可买才真买 (键盘 Enter 同样走 click)
        const guard = (btn: HTMLButtonElement, fn: () => void) => () => {
          if (btn.getAttribute('aria-disabled') === 'true') {
            if (btn.dataset.reason) this.toast(btn.dataset.reason, true);
            return;
          }
          fn();
        };
        els.buy.addEventListener('click', guard(els.buy, () => this.cb.onBuy(s.id)));
        els.ico.addEventListener('click', () => this.cb.onServe(s.id));
        els.hire.addEventListener('click', guard(els.hire, () => this.cb.onHire(s.id)));
        this.stationEls.set(s.id, els);
        this.refreshStaticText();
      }
      els.root.classList.toggle('locked', !s.unlocked);
      // 游戏化呈现: 等级星级(1/10/25/50/100 里程碑) + 进度条(未开=攒钱, 已开=到下一里程碑)
      const MILES = [1, 10, 25, 50, 100];
      const filled = MILES.filter((m) => s.level >= m).length;
      const starTxt = s.level > 0 ? '★'.repeat(filled) + '☆'.repeat(5 - filled) : '';
      if (els.stars.textContent !== starTxt) els.stars.textContent = starTxt;
      const nextMile = MILES.find((m) => s.level < m);
      const prevMile = [...MILES].reverse().find((m) => s.level >= m) ?? 0;
      const pct = !s.unlocked ? 0
        : s.level === 0 ? Math.min(100, (v.coins / Math.max(1, s.cost)) * 100)
        : nextMile ? ((s.level - prevMile) / (nextMile - prevMile)) * 100 : 100;
      const pctKey = String(Math.round(pct * 2) / 2);
      if (els.progFill.dataset.pct !== pctKey) {
        els.progFill.dataset.pct = pctKey;
        els.progFill.style.width = `${pctKey}%`;
        els.prog.classList.toggle('full', pct >= 100);
      }
      els.root.classList.toggle('afford', s.unlocked
        && (v.coins >= s.cost || (s.level > 0 && !s.manager && v.coins >= s.managerCost)));
      els.root.classList.toggle('managed', !!s.manager);
      const prevStation = idx > 0 ? v.stations[idx - 1] : null;
      els.meta.textContent = s.level > 0
        ? `${t('shop.level', { n: s.level })} · `
          + (s.output > 0 ? t('shop.output', { n: fmtRate(s.output) }) : t('shop.needsManager'))
          + (s.specNameKey ? ` · ⭐ ${t(s.specNameKey)}` : s.specPending ? ` · ✨ ${t('spec.ready')}` : '')
        : !s.unlocked && prevStation
          ? t('shop.lockedNeed', { station: t(`station.${prevStation.id}.name`) })
          : t('shop.notOwned');
      // 单站产出明显倒退 (派对/加速结束) 给一句解释, 不让人以为站坏了
      const prevOut = this.prevOutput.get(s.id) ?? 0;
      if (prevOut > 0 && s.output > 0 && s.output < prevOut * 0.62
        && Date.now() - this.outputToastAt > 45000 && !this.demoMode) {
        this.outputToastAt = Date.now();
        this.toast(t('shop.outputBack', { station: t(`station.${s.id}.name`) }));
      }
      this.prevOutput.set(s.id, s.output);
      // 手动服务提示 + 冷却反馈: 图标 title/aria + 冷却秒数徽标 + 可服务脉冲
      const handPoured = s.specNameKey?.includes('terraceHandPoured');
      const canServe = s.level > 0 && (!s.manager || handPoured) && s.cooldown <= 0;
      els.ico.classList.toggle('serve-ready', canServe);
      els.ico.title = s.level === 0 ? t('shop.serveNoStation')
        : s.cooldown > 0 ? t('shop.serveCooldown', { n: Math.ceil(s.cooldown) })
        : s.manager && !handPoured ? t('shop.serveManaged')
        : t('shop.serveHint', { n: fmt(s.serveGain) });
      els.ico.setAttribute('aria-label', `${t(`station.${s.id}.name`)} — ${els.ico.title}`);
      els.cd.textContent = s.cooldown > 0 ? `${Math.ceil(s.cooldown)}` : '';
      els.cd.style.display = s.cooldown > 0 ? '' : 'none';
      // 三态一眼分清：可买=正常色+「可买」；买不起=暖色+「还差X」；不可用才灰。
      // 一律 aria-disabled 不用 disabled: 可聚焦、可点出解释、不丢焦点。
      const setBtn = (btn: HTMLButtonElement, main: string, sub: string,
        state: string, reason?: string) => {
        const html = `<span>${main}</span><small>${sub}</small>`;
        if (btn.innerHTML !== html) btn.innerHTML = html;
        btn.classList.remove('can-buy', 'saving', 'unavailable', 'done', 'is-disabled');
        btn.classList.add(state);
        if (state === 'can-buy') {
          btn.removeAttribute('aria-disabled');
          delete btn.dataset.reason;
        } else {
          btn.setAttribute('aria-disabled', 'true');
          btn.classList.add('is-disabled');
          btn.dataset.reason = reason ?? sub;
        }
      };
      if (!s.unlocked) {
        setBtn(els.buy, `🪙 ${fmt(s.cost)}`, t('shop.lockedBtn'), 'unavailable',
          prevStation ? t('shop.lockedNeed', { station: t(`station.${prevStation.id}.name`) }) : undefined);
      } else if (v.coins < s.cost) {
        setBtn(els.buy, `🪙 ${fmt(s.cost)}`, t('shop.saving', { n: fmtShort(s.cost - v.coins) }),
          'saving', t('shop.saving', { n: fmtShort(s.cost - v.coins) }));
      } else {
        setBtn(els.buy, `🪙 ${fmt(s.cost)}`, t('shop.canBuy'), 'can-buy');
      }
      if (s.manager) {
        els.hire.className = 'hire-btn done is-disabled';
        els.hire.textContent = t('shop.managed');
        els.hire.setAttribute('aria-disabled', 'true');
        els.hire.dataset.reason = t('shop.serveManaged');
      } else if (s.level === 0) {
        els.hire.className = 'hire-btn';
        setBtn(els.hire, `🐾 ${t('shop.hire')} · ${fmt(s.managerCost)}`,
          t('shop.needStation'), 'unavailable', t('shop.needStation'));
      } else if (v.coins < s.managerCost) {
        els.hire.className = 'hire-btn';
        setBtn(els.hire, `🐾 ${t('shop.hire')} · ${fmt(s.managerCost)}`,
          t('shop.saving', { n: fmtShort(s.managerCost - v.coins) }), 'saving',
          t('shop.saving', { n: fmtShort(s.managerCost - v.coins) }));
      } else {
        els.hire.className = 'hire-btn';
        setBtn(els.hire, `🐾 ${t('shop.hire')} · ${fmt(s.managerCost)}`, t('shop.canBuy'), 'can-buy');
      }
    });
    this.lastView = v;
    this.renderGoal(v);
  }

  private partyNoteShown = false;
  private maybePartyNote(): void {
    if (this.partyNoteShown) return;
    this.partyNoteShown = true;
    try {
      if (localStorage.getItem('cozy-cat-cafe:party-note-seen')) return;
      localStorage.setItem('cozy-cat-cafe:party-note-seen', '1');
    } catch { /* 忽略 */ }
    let note = document.getElementById('party-note');
    if (!note) {
      note = document.createElement('div');
      note.id = 'party-note';
      $('stage').append(note);
    }
    note.textContent = this.t('event.party.note');
    note.style.display = '';
    this.layoutOverlays();
    setTimeout(() => { if (note) note.style.display = 'none'; }, 9000);
  }

  popStation(id: string): void {
    const el = this.stationEls.get(id)?.root;
    if (!el) return;
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }

  renderUpgrades(v: GameView): void {
    const t = this.t;
    const page = $('page-upgrades');
    if (this.pagesStale) { // 语言切换后整页重建一次, 平时增量更新不丢焦点
      page.innerHTML = '';
      this.upgradeEls.clear();
      this.upgradesToggle = null;
    }
    const laterThreshold = Math.max(5000, v.coins * 20);
    let laterCount = 0;
    const seen = new Set<string>();
    for (const u of v.upgrades) {
      seen.add(u.id);
      let els = this.upgradeEls.get(u.id);
      if (!els) {
        const card = document.createElement('div');
        card.className = 'card';
        card.dataset.upgradeId = u.id;
        const nm = t(u.nameKey); const ds = t(u.descKey);
        const h = document.createElement('h3');
        h.textContent = nm === u.nameKey ? u.fallbackName : nm;
        const desc = document.createElement('p');
        desc.textContent = ds === u.descKey ? '' : ds;
        const btn = document.createElement('button');
        btn.className = 'big-btn';
        btn.addEventListener('click', async () => {
          const cur = this.lastView?.upgrades.find((x) => x.id === u.id) ?? u;
          if (btn.getAttribute('aria-disabled') === 'true') {
            if (btn.dataset.reason) this.toast(btn.dataset.reason, true);
            return;
          }
          // 攒目标期确认: 只在买完仍攒不够目标时弹, 文案带真实数字
          const view = this.lastView;
          if (view && !cur.id.startsWith('switch')) {
            const g = this.computeGoal(view);
            const target = g.targetCost ?? 0;
            if (g.index <= 4 && target > 0 && view.coins - cur.cost < target) {
              const ok = await this.modal({
                icon: '🎯',
                title: t('upgrade.savingConfirmTitle'),
                body: t('upgrade.savingConfirm', {
                  target: fmtCeil(target), coins: fmt(view.coins),
                  cost: fmt(cur.cost), left: fmt(Math.max(0, view.coins - cur.cost)),
                  short: fmtShort(target - (view.coins - cur.cost)),
                }),
                primary: t('upgrade.buyAnyway'),
                secondary: t('upgrade.keepSaving'),
              });
              if (!ok) return;
            }
          }
          this.cb.onUpgrade(u.id);
        });
        const prog = document.createElement('div');
        prog.className = 'u-prog'; prog.setAttribute('aria-hidden', 'true');
        prog.innerHTML = '<i></i>';
        card.append(h, desc, prog, btn);
        page.append(card);
        els = { card, btn, sig: '', prog, progFill: prog.querySelector('i')! };
        this.upgradeEls.set(u.id, els);
      }
      const isLater = !u.owned && (u.locked || u.cost > laterThreshold);
      if (isLater) laterCount++;
      els.card.style.display = isLater && !this.upgradesExpanded ? 'none' : '';
      els.card.classList.toggle('later', isLater);
      els.card.classList.toggle('can-buy', !u.owned && !u.locked && v.coins >= u.cost);
      els.card.classList.toggle('owned', !!u.owned);
      const uPct = u.owned ? 100 : u.locked ? 0 : Math.min(100, (v.coins / Math.max(1, u.cost)) * 100);
      const uKey = String(Math.round(uPct * 2) / 2);
      if (els.progFill.dataset.pct !== uKey) {
        els.progFill.dataset.pct = uKey;
        els.progFill.style.width = `${uKey}%`;
        els.prog.classList.toggle('full', uPct >= 100);
      }
      // 可买按钮正常亮度; 只有真买不起/未解锁才降级
      const state = u.owned ? 'owned' : u.locked ? 'locked'
        : v.coins < u.cost ? 'saving' : 'can-buy';
      const sig = `${state}|${u.cost}|${state === 'saving' ? fmtShort(u.cost - v.coins) : ''}`;
      if (els.sig !== sig) {
        els.sig = sig;
        const btn = els.btn;
        btn.className = 'big-btn';
        if (u.owned) {
          btn.textContent = `✓ ${t('upgrade.owned')}`;
          btn.setAttribute('aria-disabled', 'true');
          btn.classList.add('is-disabled');
          btn.dataset.reason = t('toast.owned');
        } else if (u.locked) {
          const need = t('upgrade.lockedNeed', {
            station: u.stationId ? t(`station.${u.stationId}.name`) : '',
            n: u.requiresOwned ?? 0,
          });
          btn.innerHTML = `<span>🔒 🪙 ${fmt(u.cost)}</span><small>${need}</small>`;
          btn.setAttribute('aria-disabled', 'true');
          btn.classList.add('is-disabled', 'unavailable');
          btn.dataset.reason = need;
        } else if (v.coins < u.cost) {
          btn.innerHTML = `<span>🪙 ${fmt(u.cost)}</span><small>${t('shop.saving', { n: fmtShort(u.cost - v.coins) })}</small>`;
          btn.setAttribute('aria-disabled', 'true');
          btn.classList.add('is-disabled', 'saving');
          btn.dataset.reason = t('shop.saving', { n: fmtShort(u.cost - v.coins) });
        } else {
          btn.innerHTML = `<span>🪙 ${fmt(u.cost)}</span><small>${t('shop.canBuy')}</small>`;
          btn.removeAttribute('aria-disabled');
          btn.classList.add('can-buy');
          delete btn.dataset.reason;
        }
      }
    }
    for (const [id, els] of this.upgradeEls) {
      if (!seen.has(id)) { els.card.remove(); this.upgradeEls.delete(id); }
    }
    // 远期升级折叠开关 (新鲜局不被几十张远期卡淹没)
    if (!this.upgradesToggle) {
      this.upgradesToggle = document.createElement('button');
      this.upgradesToggle.className = 'ghost-btn later-toggle';
      this.upgradesToggle.addEventListener('click', () => {
        this.upgradesExpanded = !this.upgradesExpanded;
        if (this.lastView) this.renderUpgrades(this.lastView);
      });
      page.append(this.upgradesToggle);
    }
    this.upgradesToggle.style.display = laterCount > 0 ? '' : 'none';
    this.upgradesToggle.textContent = this.upgradesExpanded
      ? t('upgrade.laterHide') : `▸ ${t('upgrade.later', { n: laterCount })}`;
    if (page.lastElementChild !== this.upgradesToggle) page.append(this.upgradesToggle);
  }

  renderAchievements(list: AchView[]): void {
    const page = $('page-achievements');
    if (this.pagesStale) { page.innerHTML = ''; this.achEls.clear(); }
    let card = page.querySelector<HTMLElement>('.card');
    if (!card) {
      card = document.createElement('div');
      card.className = 'card';
      page.append(card);
    }
    for (const a of list) {
      let els = this.achEls.get(a.id);
      if (!els) {
        const row = document.createElement('div');
        row.innerHTML = `<div class="a-ico"></div>
          <div style="flex:1"><div class="a-name"></div>
          <div class="a-desc"></div>
          <div class="bar"><i></i></div>
          <div class="a-prog"></div></div>`;
        card.append(row);
        els = { row, sig: '' };
        this.achEls.set(a.id, els);
      }
      const sig = `${a.done}|${Math.floor(a.cur)}|${a.target}`;
      if (els.sig !== sig) {
        els.sig = sig;
        const row = els.row;
        row.className = `ach${a.done ? '' : ' locked'}`;
        row.querySelector('.a-ico')!.textContent = a.done ? a.icon : '🔒';
        // 未解锁隐藏名称与描述 (不剧透), 但给进度数字
        row.querySelector('.a-name')!.textContent = a.done ? a.name : this.t('ach.locked');
        row.querySelector('.a-desc')!.textContent = a.done ? a.desc : this.t('ach.hiddenDesc');
        (row.querySelector('.bar>i') as HTMLElement).style.width =
          `${Math.min(100, a.progress * 100)}%`;
        row.querySelector('.a-prog')!.textContent = this.t('ach.progressNum', {
          cur: fmt(Math.floor(a.cur)), target: fmt(a.target),
        });
      }
    }
  }

  /** 声望预览数据：优先 sim 的 prestigePreview（防御式多名读取），
   *  缺字段用现有 view 算（星倍率 1+2.4·log10(1+星)、下一星门槛 sqrt 公式、恢复时长估算）。 */
  prestigePreview(v: GameView): {
    gain: number; curMult: number; nextMult: number;
    recoverySec: number; toNextStar: number; keep: string[]; lose: string[];
  } {
    const t = this.t;
    const raw = ((v as unknown as Record<string, unknown>).prestigePreview
      ?? {}) as PrestigePreviewView;
    const num = (...xs: unknown[]): number | undefined => {
      for (const x of xs) if (typeof x === 'number' && Number.isFinite(x)) return x;
      return undefined;
    };
    const gain = Math.max(0, Math.floor(num(raw.starsGain, raw.gain, raw.pendingStars) ?? v.prestigeGain));
    const curMult = num(raw.currentMult, raw.curMult, raw.multiplierBefore)
      ?? 1 + 2.4 * Math.log10(1 + Math.max(0, v.stars));
    const nextMult = num(raw.nextMult, raw.multAfter, raw.multiplierAfter)
      ?? 1 + 2.4 * Math.log10(1 + Math.max(0, v.stars + gain));
    const runLifetime = num((v as unknown as Record<string, unknown>).runLifetime)
      ?? (v.stars === 0 ? v.totalEarned : gain * gain * 1e6);
    const toNextStar = num(raw.coinsToNextStar, raw.toNextStar)
      ?? Math.max(0, (gain + 1) * (gain + 1) * 1e6 - runLifetime);
    // 恢复估算：本轮用时（main 注入 runTimeSec）按乘数比缩短；无则按收入规模粗估
    const runTime = num((v as unknown as Record<string, unknown>).runTimeSec);
    const recoverySec = num(raw.recoverySec, raw.etaSec, raw.recoverSec,
        raw.estimatedRecoveryMinutes !== undefined ? raw.estimatedRecoveryMinutes * 60 : undefined)
      ?? (gain > 0
        ? Math.max(180, (runTime && runTime > 300 ? runTime : 1500) * (curMult / nextMult) * 0.85)
        : 0);
    const label = (items: string[] | undefined, fallbackKeys: string[]): string[] => {
      if (!Array.isArray(items) || !items.length) return fallbackKeys.map((k) => t(k));
      return items.map((x) => {
        const key = `prestige.keep.${x}`;
        const key2 = `prestige.lose.${x}`;
        if (t(key) !== key) return t(key);
        if (t(key2) !== key2) return t(key2);
        return t(x) !== x ? t(x) : x;
      });
    };
    return {
      gain, curMult, nextMult, recoverySec, toNextStar,
      keep: label(raw.keep, ['prestige.keep.stars', 'prestige.keep.talents',
        'prestige.keep.achievements', 'prestige.keep.story']),
      lose: label(raw.lose ?? raw.resets, ['prestige.lose.coins', 'prestige.lose.stations',
        'prestige.lose.managers', 'prestige.lose.upgrades', 'prestige.lose.path']),
    };
  }

  renderPrestige(v: GameView): void {
    const t = this.t;
    const page = $('page-prestige');
    if (this.pagesStale) { page.innerHTML = ''; this.prestigeEls = null; }
    if (!this.prestigeEls) {
      const card = document.createElement('div');
      card.className = 'card prestige-card';
      card.innerHTML = `<div class="p-star">⭐</div><h3></h3><p class="p-desc"></p>
        <div class="p-preview"></div>`;
      const btn = document.createElement('button');
      btn.className = 'big-btn';
      btn.addEventListener('click', () => {
        if (btn.getAttribute('aria-disabled') === 'true') {
          if (btn.dataset.reason) this.toast(btn.dataset.reason, true);
          return;
        }
        this.cb.onPrestige();
      });
      card.append(btn);
      const talentsCard = document.createElement('div');
      talentsCard.className = 'card';
      page.append(card, talentsCard);
      this.prestigeEls = {
        title: card.querySelector('h3')!, desc: card.querySelector('.p-desc')!,
        preview: card.querySelector('.p-preview')!,
        btn, talentsCard, sig: '',
      };
    }
    const els = this.prestigeEls;
    const pv = this.prestigePreview(v);
    const talentSig = v.talents.map((tl) => `${tl.id}x${tl.count}`).join(',');
    const sig = [v.stars, pv.gain, Math.round(pv.toNextStar), talentSig].join('|');
    if (els.sig !== sig) {
      els.sig = sig;
      els.title.textContent = t('prestige.title');
      els.desc.textContent = t('prestige.desc');
      const rows: string[] = [];
      rows.push(pv.gain > 0
        ? `<div class="p-gain-big">${t('prestige.preview.gain', { n: fmt(pv.gain) })}</div>`
        : `<div class="p-gain-big locked">${t('prestige.locked')}</div>`);
      rows.push(`<div class="p-row">📈 ${t('prestige.preview.mult', {
        cur: pv.curMult.toFixed(1), next: pv.nextMult.toFixed(1) })}</div>`);
      if (pv.gain > 0)
        rows.push(`<div class="p-row">⏱️ ${t('prestige.preview.recovery', {
          time: fmtTime(pv.recoverySec) })}</div>`);
      rows.push(`<div class="p-row">⭐ ${t('prestige.preview.nextStar', {
        n: fmtCeil(pv.toNextStar) })}</div>`);
      rows.push(`<div class="p-cols"><div class="p-col keep"><h4>${t('prestige.preview.keepTitle')}</h4>`
        + pv.keep.map((x) => `<div>${x}</div>`).join('')
        + `</div><div class="p-col lose"><h4>${t('prestige.preview.loseTitle')}</h4>`
        + pv.lose.map((x) => `<div>${x}</div>`).join('') + '</div></div>');
      els.preview.innerHTML = rows.join('');
      els.btn.textContent = pv.gain > 0
        ? t('prestige.buttonGain', { n: fmt(pv.gain) })
        : t('prestige.buttonLocked', { n: fmtCeil(pv.toNextStar) });
      if (pv.gain > 0) {
        els.btn.removeAttribute('aria-disabled');
        els.btn.classList.remove('is-disabled');
        delete els.btn.dataset.reason;
      } else {
        els.btn.setAttribute('aria-disabled', 'true');
        els.btn.classList.add('is-disabled');
        els.btn.dataset.reason = t('prestige.lockedToast');
      }
      els.talentsCard.style.display = v.talents.length ? '' : 'none';
      if (v.talents.length) {
        els.talentsCard.innerHTML = `<h3>🌟 ${t('prestige.talents')}</h3>` + v.talents.map((tl) => {
          const nm = t(tl.nameKey); const ds = t(tl.descKey);
          return `<div class="ach"><div class="a-ico">${tl.route === 'click' ? '👆' : tl.route === 'auto' ? '🐾' : '✨'}</div>
            <div style="flex:1"><div class="a-name">${nm === tl.nameKey ? tl.fallbackName : nm}${tl.count > 1 ? ` ×${tl.count}` : ''}</div>
            <div class="a-desc">${ds === tl.descKey ? '' : ds}</div></div></div>`;
        }).join('');
      }
    }
  }

  renderSettings(s: SettingsView): void {
    const t = this.t;
    const page = $('page-settings');
    if (this.pagesStale) { page.innerHTML = ''; this.settingsEls = null; }
    if (!this.settingsEls) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div class="set-row"><span class="set-label">🌐 ${t('settings.language')}</span>
          <select id="set-lang"><option value="en">English</option><option value="zh">中文</option></select></div>
        <div class="set-row"><span class="set-label">🔊 ${t('settings.sound')}</span>
          <button class="toggle" id="set-sound"></button></div>
        <div class="set-row"><span class="set-label">🎵 ${t('settings.music')}</span>
          <button class="toggle" id="set-music"></button></div>
        <div class="set-row"><span class="set-label">🗑️ ${t('settings.reset')}</span>
          <button class="toggle" id="set-reset">${t('settings.reset')}</button></div>`;
      page.append(card);
      const sel = card.querySelector<HTMLSelectElement>('#set-lang')!;
      sel.addEventListener('change', () => this.cb.onLang(sel.value));
      const sound = card.querySelector<HTMLButtonElement>('#set-sound')!;
      const music = card.querySelector<HTMLButtonElement>('#set-music')!;
      sound.addEventListener('click', () => this.cb.onToggleSound());
      music.addEventListener('click', () => this.cb.onToggleMusic());
      card.querySelector('#set-reset')!.addEventListener('click', () => this.cb.onReset());
      this.settingsEls = {
        sel, sound, music,
        labels: Array.from(card.querySelectorAll<HTMLElement>('.set-label')),
        sig: '',
      };
    }
    // 立即刷新开关状态 (不重建 DOM, 焦点不丢, 点击当场变样)
    const els = this.settingsEls;
    const sig = `${s.lang}|${s.sound}|${s.music}`;
    if (els.sig !== sig) {
      els.sig = sig;
      if (document.activeElement !== els.sel) els.sel.value = s.lang;
      els.sound.textContent = s.sound ? t('settings.on') : t('settings.off');
      els.sound.className = `toggle${s.sound ? ' on' : ''}`;
      els.sound.setAttribute('aria-pressed', String(s.sound));
      els.music.textContent = s.music ? t('settings.on') : t('settings.off');
      els.music.className = `toggle${s.music ? ' on' : ''}`;
      els.music.setAttribute('aria-pressed', String(s.music));
    }
    this.pagesStale = false; // 本轮四页都已按新文案重建/更新
  }

  // ---------- 目标梯子 + 教学气泡 ----------
  // 梯子 6 级：点顾客 → 买第一站 → 雇第一只猫（首翻盘，单一目标不给二选一
  // 犹豫）→ 开第二个站点 → 扩到 4 种或雇第二只猫 → 声望。旧梯子第 3 级
  // 「开意式或雇猫」让陌生人先绕 100 币意式、首猫拖到 214 秒；直指雇猫后
  // 慢手模拟约 65 秒翻盘。全部数字实时读 GameView，完成庆祝并顶上下一级。
  private buildGoalBar(): void {
    if (document.getElementById('goal-bar')) return;
    const style = document.createElement('style');
    style.textContent = `
      #goal-bar{display:flex;align-items:center;gap:10px;padding:6px 14px;flex:none;
        background:var(--paper);border-bottom:3px solid var(--line);z-index:29}
      #goal-bar.pop{animation:goalPop .45s ease}
      @keyframes goalPop{35%{transform:scale(1.025);background:#ffe9a8}}
      .goal-main{flex:1;min-width:0}
      .goal-line{display:flex;gap:8px;align-items:flex-start}
      #goal-label{font-weight:900;color:var(--red);font-size:13px;flex:none;padding-top:2px}
      #goal-title{font-weight:900;font-size:15.5px;flex:1;min-width:0;line-height:1.25;
        overflow-wrap:break-word}
      #goal-bar.ready #goal-title{color:var(--green)}
      #goal-progress{margin-left:auto;font-weight:900;color:var(--brown);flex:none;padding-top:2px;
        font-size:13.5px;font-variant-numeric:tabular-nums}
      .goal-sub{display:flex;gap:10px;align-items:center;margin-top:3px}
      .goal-track{flex:1;min-width:56px;height:10px;background:#f0e2c4;border-radius:99px;overflow:hidden}
      #goal-fill{height:100%;width:0;border-radius:99px;transition:width .35s;
        background:linear-gradient(90deg,var(--gold),var(--green))}
      #goal-reward{font-size:12.5px;font-weight:800;color:var(--ink-dim);flex:1;min-width:0;
        text-align:right;line-height:1.3;overflow-wrap:break-word}
      /* 构筑身份牌: 当前路线+印记+共鸣倍率常驻可见, 有印记才出现 */
      #build-chip{flex:none;align-self:center;background:linear-gradient(180deg,#fff3d6,#ffe3a8);
        border:2.5px solid var(--gold);border-radius:999px;padding:4px 11px;font-weight:900;
        font-size:12.5px;color:var(--brown);white-space:nowrap;box-shadow:0 2px 0 #c9931a}
      #build-chip.tier{background:linear-gradient(180deg,#ffe9a8,var(--gold));color:#6e452a}
      @media (max-width:760px){#build-chip{font-size:11.5px;padding:3px 8px}}
      #star-label{font-size:11px;font-weight:900;opacity:.85}
      /* 非目标购买键视觉降级：半透明+去饱和，和目标键拉开差距，不诱导花攒站钱 */
      .buy-btn.muted,.hire-btn.muted{background:#e9dfc9;color:#b09a72;opacity:.5;
        filter:saturate(.2);box-shadow:0 2px 0 #d3c29c}
      .big-btn.muted{background:#e9dfc9;color:#b09a72;opacity:.55;filter:saturate(.2);
        box-shadow:0 3px 0 #d3c29c}
      .card.muted{opacity:.72}
      /* 攒钱目标键：虚线金框+🎯 标明钱要攒去哪（买不起也看得见），ready 才实线发光 */
      .goal-target{outline:3px dashed var(--gold)!important;outline-offset:2px;
        opacity:1!important;filter:none!important}
      .goal-target::before{content:'🎯 '}
      #tutorial-bubble{position:fixed;z-index:70;display:none;max-width:min(230px,62vw);
        background:rgba(74,50,32,.92);color:var(--cream);font-weight:800;font-size:12.5px;line-height:1.3;
        border-radius:999px;padding:6px 12px;pointer-events:none;
        box-shadow:0 8px 22px rgba(74,50,32,.4);transition:opacity .6s}
      #tutorial-bubble.on{display:block;animation:bubbleBob 1.15s ease-in-out infinite}
      /* 首目标完成后：缩小、停跳、移边、久留淡出，不常驻遮画面中央顾客 */
      #tutorial-bubble.compact{font-size:12.5px;padding:6px 12px;border-radius:999px;
        max-width:min(230px,62vw);opacity:.96;animation:none}
      #tutorial-bubble.compact.faded{opacity:.58}
      #tutorial-bubble.edge::after{display:none}
      #tutorial-bubble::after{content:'';position:absolute;left:var(--arrow-x,50%);bottom:-7px;
        transform:translateX(-50%);border:8px solid transparent;border-bottom:none;
        border-top-color:var(--ink)}
      #tutorial-bubble.below::after{bottom:auto;top:-7px;border-top:none;
        border-bottom:8px solid var(--ink)}
      @keyframes bubbleBob{50%{margin-top:-6px}}
      .goal-glow{outline:3px solid var(--gold)!important;outline-offset:2px;
        animation:goalGlow .85s ease-in-out infinite}
      @keyframes goalGlow{50%{outline-color:var(--red);
        box-shadow:0 0 0 5px rgba(245,197,66,.55)}}
      .goal-confetti{position:fixed;z-index:95;pointer-events:none;font-size:20px;
        animation:confettiFall 1.15s ease-in forwards}
      @keyframes confettiFall{to{transform:translate(var(--dx),96px) rotate(170deg);opacity:0}}
      @media (max-width:760px){
        #goal-bar{padding:5px 10px;gap:7px}
        #goal-label{font-size:11.5px}#goal-title{font-size:13.5px}
        #goal-progress{font-size:12px}#goal-reward{font-size:11.5px;max-width:58%}
      }`;
    document.head.append(style);
    const bar = document.createElement('div');
    bar.id = 'goal-bar';
    bar.innerHTML = `<div class="goal-main">
      <div class="goal-line"><span id="goal-label"></span><span id="goal-title"></span>
      <span id="goal-progress"></span></div>
      <div class="goal-sub"><div class="goal-track"><div id="goal-fill"></div></div>
      <span id="goal-reward"></span></div></div>
      <div id="build-chip" style="display:none"></div>`;
    $('topbar').after(bar); // 顶部常驻、占布局高度，不遮挡点按区
    const bubble = document.createElement('div');
    bubble.id = 'tutorial-bubble';
    document.body.append(bubble);
    window.addEventListener('resize', () => { if (this.lastView) this.renderGoal(this.lastView); });
  }

  private computeGoal(v: GameView): GoalState {
    const t = this.t;
    const owned = v.stations.filter((s) => s.level > 0);
    const nextNew = v.stations.find((s) => s.level === 0);
    const coinsGoal = (cost: number) => ({
      frac: cost > 0 ? Math.min(1, v.coins / cost) : 1,
      progress: t('goal.progressCoins', {
        cur: fmt(Math.min(v.coins, cost)), target: fmtCeil(cost),
      }),
      ready: v.coins >= cost,
      targetCost: cost,
    });
    const shopTarget = (el: HTMLElement | undefined, ready: boolean): HTMLElement | null => {
      if (!ready) return $('tap-zone'); // 还没攒够：箭头指回柜台赚钱
      if (!$('page-shop').classList.contains('on'))
        return document.querySelector<HTMLElement>('.tab[data-tab="shop"]');
      return el ?? null;
    };
    // 1 点柜台赚第一笔：miss 不推进（sim 已不计 clicks；这里再加金币硬门，
    // 老存档 clicks>0 但一分没赚到也停在 1/6，不弹目标完成）
    if (v.clicks < 1 || (v.coins <= 0 && v.totalEarned <= 0)) return {
      index: 0, id: 'tap', title: t('goal.tap.title'), reward: t('goal.tap.reward'),
      frac: 0, progress: t('goal.progressCount', { cur: 0, target: 1 }), ready: false,
      tutorialKey: 'tutorial.tap', target: $('tap-zone'),
    };
    // 2 攒够买第一个站点（暖牛奶）
    const first = v.stations[0];
    if (first && first.level === 0) {
      const g = coinsGoal(first.cost);
      return {
        index: 1, id: 'buyFirst',
        title: t('goal.buyFirst.title', { cost: fmt(first.cost), station: t(`station.${first.id}.name`) }),
        reward: g.ready ? t('goal.ready') : t('goal.buyFirst.reward'),
        ...g, tutorialKey: g.ready ? 'tutorial.buy' : 'tutorial.earn',
        tutorialVars: { cur: fmt(Math.min(v.coins, first.cost)), target: fmtCeil(first.cost) },
        target: shopTarget(this.stationEls.get(first.id)?.buy, g.ready),
        purchaseTarget: this.stationEls.get(first.id)?.buy ?? null,
      };
    }
    // 3 雇第一只猫（首翻盘）：单一目标，攒钱进度直指雇猫价。
    // 玩家若先自作主张开了第二站也不罚：目标仍是雇猫，进度照常涨。
    const managers = v.stations.filter((s) => s.manager).length;
    const hireCand = owned.filter((s) => !s.manager)
      .sort((a, b) => a.managerCost - b.managerCost)[0];
    if (managers < 1 && hireCand) {
      const g = coinsGoal(hireCand.managerCost);
      return {
        index: 2, id: 'staff',
        title: t('goal.hire.title', { cost: fmt(hireCand.managerCost) }),
        reward: g.ready ? t('goal.ready') : t('goal.hire.reward'),
        ...g,
        tutorialKey: g.ready ? 'tutorial.hire' : 'tutorial.earn',
        tutorialVars: { cur: fmt(Math.min(v.coins, hireCand.managerCost)), target: fmtCeil(hireCand.managerCost) },
        target: shopTarget(this.stationEls.get(hireCand.id)?.hire, g.ready),
        purchaseTarget: this.stationEls.get(hireCand.id)?.hire ?? null,
      };
    }
    // 4 开第二个站点（雇猫后的下一步：猫在赚钱，你去开新站）
    if (owned.length < 2 && nextNew) {
      const g = coinsGoal(nextNew.cost);
      return {
        index: 3, id: 'second',
        title: t('goal.second.title', {
          station: t(`station.${nextNew.id}.name`), cost: fmt(nextNew.cost),
        }),
        reward: g.ready ? t('goal.ready') : t('goal.second.reward'),
        ...g,
        tutorialKey: g.ready ? 'tutorial.buy' : 'tutorial.earn',
        tutorialVars: { cur: fmt(Math.min(v.coins, nextNew.cost)), target: fmtCeil(nextNew.cost) },
        target: shopTarget(this.stationEls.get(nextNew.id)?.buy, g.ready),
        purchaseTarget: this.stationEls.get(nextNew.id)?.buy ?? null,
      };
    }
    // 5 扩到 4 种站点；雇到第二只猫同样过关
    if (owned.length < 4 && managers < 2 && nextNew) {
      const ready = v.coins >= nextNew.cost;
      return {
        index: 4, id: 'expand', title: t('goal.expand.title', { n: 4 }),
        reward: ready ? t('goal.ready') : t('goal.expand.reward'),
        frac: Math.max(owned.length / 4, managers / 2),
        progress: t('goal.progressCount', { cur: owned.length, target: 4 }),
        ready, targetCost: nextNew.cost,
        tutorialKey: ready ? 'tutorial.buy' : 'tutorial.earn',
        tutorialVars: { cur: fmt(Math.min(v.coins, nextNew.cost)), target: fmtCeil(nextNew.cost) },
        target: shopTarget(this.stationEls.get(nextNew.id)?.buy, ready),
        purchaseTarget: this.stationEls.get(nextNew.id)?.buy ?? null,
      };
    }
    // 6+ 中后期梯子（永不断）：待选专精 → 声望已攒够大额 → 开下一站 →
    // 升站到 25 选专精 → 给已开站雇猫 → 声望。重开后从第 1 级快速再爬一遍，
    // 到这里继续指向下一站/专精/声望，不出现「全部完成」死胡同。
    const specPending = v.stations.find((s) => s.specPending);
    if (specPending) return {
      index: 5, id: 'spec',
      title: t('goal.spec.title', { station: t(`station.${specPending.id}.name`) }),
      reward: t('goal.spec.reward'), frac: 1, progress: '✨', ready: true,
      target: shopTarget(this.stationEls.get(specPending.id)?.buy, true),
    };
    const pv = this.prestigePreview(v);
    const prestigeWorthIt = pv.gain >= Math.max(5, v.stars);
    if (!prestigeWorthIt && nextNew) {
      const g = coinsGoal(nextNew.cost);
      return {
        index: 6, id: 'nextStation',
        title: t('goal.nextStation.title', {
          station: t(`station.${nextNew.id}.name`), cost: fmt(nextNew.cost),
        }),
        reward: g.ready ? t('goal.ready') : t('goal.nextStation.reward'),
        ...g,
        target: shopTarget(this.stationEls.get(nextNew.id)?.buy, g.ready),
        purchaseTarget: this.stationEls.get(nextNew.id)?.buy ?? null,
      };
    }
    const growCand = owned.filter((s) => s.level < 25 && !s.specNameKey)
      .sort((a, b) => b.level - a.level)[0];
    if (!prestigeWorthIt && growCand && growCand.level >= 10) {
      const g = coinsGoal(growCand.cost);
      return {
        index: 7, id: 'growSpec',
        title: t('goal.growSpec.title', { station: t(`station.${growCand.id}.name`) }),
        reward: t('goal.growSpec.reward'),
        frac: growCand.level / 25,
        progress: t('goal.progressCount', { cur: growCand.level, target: 25 }),
        ready: g.ready, targetCost: growCand.cost,
        target: shopTarget(this.stationEls.get(growCand.id)?.buy, g.ready),
        purchaseTarget: this.stationEls.get(growCand.id)?.buy ?? null,
      };
    }
    if (!prestigeWorthIt && hireCand) {
      const g = coinsGoal(hireCand.managerCost);
      return {
        index: 8, id: 'hireNext',
        title: t('goal.hireNext.title', {
          station: t(`station.${hireCand.id}.name`), cost: fmt(hireCand.managerCost),
        }),
        reward: g.ready ? t('goal.ready') : t('goal.hireNext.reward'),
        ...g,
        target: shopTarget(this.stationEls.get(hireCand.id)?.hire, g.ready),
        purchaseTarget: this.stationEls.get(hireCand.id)?.hire ?? null,
      };
    }
    // 声望（首轮/再次都走这里）：进度 = 到下一颗星的本轮累计占比
    const ready = pv.gain >= 1;
    const runLifetime = typeof (v as unknown as Record<string, unknown>).runLifetime === 'number'
      ? (v as unknown as Record<string, number>).runLifetime
      : v.stars === 0 ? v.totalEarned : pv.gain * pv.gain * 1e6;
    return {
      index: 9, id: 'prestige',
      title: ready && v.stars > 0
        ? t('goal.prestigeAgain.title', { n: fmt(pv.gain) }) : t('goal.prestige.title'),
      reward: ready
        ? t('goal.prestige.reward', { n: fmt(pv.gain) })
        : v.stars > 0 ? t('goal.prestigeAgain.rewardLocked') : t('goal.prestige.rewardLocked'),
      frac: Math.min(1, Math.sqrt(Math.max(0, runLifetime) / 1e6) / (pv.gain + 1)),
      progress: `+${fmt(pv.gain)} ★`, ready,
      tutorialKey: ready && v.stars === 0 ? 'tutorial.prestige' : undefined,
      target: ready
        ? document.querySelector<HTMLElement>('.tab[data-tab="prestige"]')
        : $('tap-zone'),
    };
  }

  private buildChipSig = '';
  /** 构筑身份牌：领先路线+印记数+共鸣倍率；均衡时显示三路线印记。
   *  无印记（首局未选路线）不出现，不抢首分钟注意力。 */
  private renderBuildChip(v: GameView): void {
    const chip = document.getElementById('build-chip');
    if (!chip) return;
    const b = v.build;
    const total = b ? b.marks.click + b.marks.auto + b.marks.event : 0;
    if (!b || total === 0) { chip.style.display = 'none'; this.buildChipSig = ''; return; }
    const sig = `${b.route}|${b.marks.click},${b.marks.auto},${b.marks.event}|${b.mult}`;
    if (sig === this.buildChipSig) return;
    this.buildChipSig = sig;
    const t = this.t;
    chip.style.display = '';
    chip.classList.toggle('tier', b.mult > 1);
    if (b.route) {
      const route = t(`talent.route.${b.route}`);
      const marks = b.marks[b.route as 'click' | 'auto' | 'event'];
      chip.textContent = b.mult > 1
        ? t('build.chipTier', { route, marks, mult: b.mult.toFixed(2) })
        : t('build.chip', { route, marks });
    } else {
      chip.textContent = t('build.chipHybrid', {
        click: b.marks.click, auto: b.marks.auto, event: b.marks.event,
      });
    }
    chip.title = t('build.chipTitle', {
      click: b.marks.click, auto: b.marks.auto, event: b.marks.event,
    });
  }

  private renderGoal(v: GameView): void {
    const bar = document.getElementById('goal-bar');
    if (!bar) return;
    const g = this.computeGoal(v);
    const total = 6;
    $('goal-label').textContent = g.index < total
      ? this.t('goal.label', { n: g.index + 1, total }) : this.t('goal.labelNext');
    $('goal-title').textContent = g.title;
    $('goal-progress').textContent = g.progress;
    $('goal-reward').textContent = g.reward;
    ($('goal-fill') as HTMLElement).style.width = `${Math.round(g.frac * 100)}%`;
    bar.classList.toggle('ready', g.ready);

    const advanced = this.goalIndex >= 0 && this.goalIndex <= 4 && g.index > this.goalIndex;
    const stageChanged = g.index !== this.goalIndex;
    if (advanced) this.celebrateGoal(this.goalTitle);
    if (stageChanged && this.goalIndex >= 0) {
      const doneId = GOAL_IDS[this.goalIndex];
      if (doneId) { this.tutorialDone.add(doneId); saveTutorialDone(this.tutorialDone); }
    }
    if (stageChanged || (g.ready && !this.goalReady))
      g.target?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    this.goalIndex = g.index;
    this.goalTitle = g.title;
    this.goalReady = g.ready;

    // 发光硬门：当前目标未达成前，只有推进目标的购买键可发光（且须 ready 买得起）；
    // 站点升级/雇猫等非目标键一律不发光并视觉降级，攒站钱不被先亮的键诱导花掉。
    // 攒钱中的目标键只给 🎯 虚线框标明去向，不发光。声望阶段靠赚钱推进，不降级。
    const glow = g.ready && g.target && g.target.id !== 'tap-zone' ? g.target : null;
    if (this.glowEl && this.glowEl !== glow) this.glowEl.classList.remove('goal-glow');
    glow?.classList.add('goal-glow');
    this.glowEl = glow;
    for (const els of this.stationEls.values())
      for (const btn of [els.buy, els.hire])
        btn.classList.toggle('goal-target', btn === g.purchaseTarget && g.index <= 8);
    // 底部提示与教学气泡只留一处：首目标（点顾客）完成后底部提示永久退场，
    // 指路由目标条+小气泡承担，不再上下重复同一句话。
    const tapHint = document.getElementById('tap-hint');
    if (tapHint) tapHint.style.display = g.index >= 1 ? 'none' : '';

    this.renderTutorialBubble(v, g);
  }

  private celebrateGoal(doneTitle: string): void {
    const bar = $('goal-bar');
    bar.classList.remove('pop'); void bar.offsetWidth; bar.classList.add('pop');
    this.toast(this.t('goal.complete', { title: doneTitle }));
    const rect = bar.getBoundingClientRect();
    for (let i = 0; i < 14; i++) {
      const el = document.createElement('div');
      el.className = 'goal-confetti';
      el.textContent = ['🎉', '⭐', '🪙', '🐾'][i % 4];
      el.style.left = `${rect.left + rect.width * (0.15 + 0.7 * Math.random())}px`;
      el.style.top = `${rect.bottom - 4}px`;
      el.style.setProperty('--dx', `${Math.round(Math.random() * 90 - 45)}px`);
      document.body.append(el);
      setTimeout(() => el.remove(), 1250);
    }
    try { this.cb.onGoalComplete?.(GOAL_IDS[this.goalIndex] ?? ''); } catch { /* 钩子失败不影响玩法 */ }
  }

  private renderTutorialBubble(v: GameView, g: GoalState): void {
    const bubble = document.getElementById('tutorial-bubble');
    if (!bubble) return;
    const modalOpen = document.querySelector('.overlay.on') !== null;
    // 已完成阶段不再弹；声望过的老玩家不再弹教学（目标条仍常驻指路）
    const show = Boolean(g.tutorialKey && g.target && !modalOpen && !this.demoMode
      && !this.tutorialDone.has(g.id) && v.stars === 0);
    // 与底部提示不重复：气泡在场时底部提示退场，只留一处（首屏也一样）
    const tapHint = document.getElementById('tap-hint');
    if (tapHint) tapHint.style.display = show || g.index >= 1 ? 'none' : '';
    if (!show || !g.target || !g.tutorialKey) { bubble.classList.remove('on'); return; }
    // 首目标（点顾客）完成后自动缩小+移边+淡出：攒钱气泡贴舞台左下角，
    // 不再常驻画面中央遮顾客；同一阶段停留 8 秒后进一步变淡，ready 时恢复醒目。
    const compact = true; // 第一眼先看到猫：气泡从首屏起就是小药丸，不放大挡人
    const edge = g.target.id === 'tap-zone';
    const key = `${g.id}:${g.tutorialKey}:${g.ready}`;
    if (key !== this.bubbleKey) { this.bubbleKey = key; this.bubbleSince = performance.now(); }
    bubble.classList.toggle('compact', compact);
    bubble.classList.toggle('edge', edge);
    bubble.classList.toggle('faded',
      compact && !g.ready && performance.now() - this.bubbleSince > 8000);
    bubble.textContent = `${edge ? '🎯' : '👇'} ${this.t(g.tutorialKey, g.tutorialVars)}`;
    bubble.classList.add('on');
    const r = g.target.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) { bubble.classList.remove('on'); return; }
    if (edge) {
      // 舞台左上角边缘（顾客在画面中下部）；广告小按钮在场时让到它下方，仍贴左边缘
      const stage = $('stage').getBoundingClientRect();
      const boost = $('boost-bar');
      const boostH = boost.style.display !== 'none' ? boost.offsetHeight + 14 : 0;
      bubble.classList.remove('below');
      bubble.style.left = `${stage.left + 8}px`;
      bubble.style.top = `${stage.top + 8 + boostH}px`;
      return;
    }
    // 点按区很大：锚点取柜台中部；按钮锚点取其顶边中心
    const anchorX = r.left + r.width / 2;
    const anchorY = g.target.id === 'tap-zone' ? r.top + r.height * 0.58 : r.top;
    const bw = bubble.offsetWidth, bh = bubble.offsetHeight;
    const x = Math.max(bw / 2 + 6, Math.min(window.innerWidth - bw / 2 - 6, anchorX));
    const tabs = document.getElementById('tabs')?.getBoundingClientRect();
    let top = anchorY - bh - 12;
    let below = anchorY - bh - 14 < 8;
    if (!below && tabs && g.target.id !== 'tap-zone'
      && top < tabs.bottom + 4 && r.bottom > tabs.top) below = true; // 不遮页签
    if (below) top = (g.target.id === 'tap-zone' ? anchorY : r.bottom) + 12;
    else if (tabs && tabs.top > r.top) top = Math.min(top, tabs.top - bh - 10); // 手机：气泡不压页签
    bubble.classList.toggle('below', below);
    bubble.textContent = `${below ? '👆' : '👇'} ${this.t(g.tutorialKey, g.tutorialVars)}`;
    bubble.style.left = `${x - bw / 2}px`;
    bubble.style.top = `${Math.max(4, top)}px`;
    // 箭头对准目标中心（气泡被视口钳制时箭头仍指对按钮）
    bubble.style.setProperty('--arrow-x', `${Math.max(16, Math.min(bw - 16, anchorX - (x - bw / 2)))}px`);
  }

  // ---------- 反馈 ----------
  /** 大时刻 DOM 爆发层（场景横幅之外的量级放大）：档位越高，金币/星星雨越密、
   *  波次越多、大字越大、闪光越强、停留越久。全层 pointer-events:none 穿透，
   *  350ms 后任意点按可跳过且点按照常结算；减动效时只留大字。 */
  grandFx(tier: number, glyphs: string[], label = ''): void {
    const t = Math.min(5, Math.max(1, Math.round(tier)));
    if (!document.getElementById('grand-fx-style')) {
      const style = document.createElement('style');
      style.id = 'grand-fx-style';
      style.textContent = `
        #grand-fx{position:fixed;inset:0;z-index:88;pointer-events:none;overflow:hidden}
        #grand-fx.out{opacity:0;transition:opacity .25s}
        #grand-fx .gf-flash{position:absolute;inset:0;
          background:radial-gradient(ellipse at 50% 38%,rgba(255,226,160,var(--gf-a,.35)),rgba(255,226,160,0) 70%);
          animation:gfFlash .9s ease-out forwards}
        @keyframes gfFlash{from{opacity:1}to{opacity:0}}
        #grand-fx .gf-rain{position:absolute;top:-8vh;animation:gfFall linear forwards;
          text-shadow:0 3px 10px rgba(160,110,10,.55)}
        @keyframes gfFall{to{transform:translate(var(--gf-dx,0),118vh) rotate(var(--gf-rot,540deg))}}
        #grand-fx .gf-label{position:absolute;left:50%;transform:translateX(-50%);
          font-weight:900;color:#c9931a;white-space:nowrap;font-variant-numeric:tabular-nums;
          text-shadow:0 3px 0 #fff3d6,0 8px 28px rgba(201,147,26,.65);
          animation:gfLabel 2.2s ease both}
        @keyframes gfLabel{0%{opacity:0;transform:translateX(-50%) scale(.4)}
          18%{opacity:1;transform:translateX(-50%) scale(1.18)}
          30%{transform:translateX(-50%) scale(1)}82%{opacity:1}
          100%{opacity:0;transform:translateX(-50%) translateY(-26px) scale(1)}}
        @media (prefers-reduced-motion:reduce){#grand-fx .gf-rain{display:none}}`;
      document.head.append(style);
    }
    document.getElementById('grand-fx')?.remove();
    const el = document.createElement('div');
    el.id = 'grand-fx';
    el.dataset.tier = String(t);
    const flash = document.createElement('div');
    flash.className = 'gf-flash';
    flash.style.setProperty('--gf-a', String(0.18 + t * 0.09));
    el.append(flash);
    // 连锁雨：波次随档位增加（1 档一波小雨，5 档三波暴雨），单波密度与字号同步放大
    const waves = t >= 5 ? 3 : t >= 3 ? 2 : 1;
    for (let w = 0; w < waves; w++) {
      const count = 14 + t * 10;
      for (let i = 0; i < count; i++) {
        const p = document.createElement('span');
        p.className = 'gf-rain';
        p.textContent = glyphs[(i + w) % glyphs.length];
        p.style.left = `${Math.random() * 100}vw`;
        p.style.fontSize = `${16 + t * 4 + Math.random() * (10 + t * 4)}px`;
        p.style.setProperty('--gf-dx', `${Math.round(Math.random() * 120 - 60)}px`);
        p.style.setProperty('--gf-rot', `${Math.round(360 + Math.random() * 540)}deg`);
        p.style.animationDuration = `${1.5 + Math.random() * 1.3 - t * 0.08}s`;
        p.style.animationDelay = `${w * 0.4 + Math.random() * 0.3}s`;
        el.append(p);
      }
    }
    if (label) {
      const lab = document.createElement('div');
      lab.className = 'gf-label';
      lab.textContent = label;
      lab.style.fontSize = `min(${34 + t * 11}px,${9 + t * 2.2}vw)`;
      // 大字落在舞台下沿，不盖场景大横幅（舞台中部）
      const stage = document.getElementById('stage')?.getBoundingClientRect();
      lab.style.top = stage ? `${Math.max(120, stage.bottom - 64)}px` : '52vh';
      el.append(lab);
    }
    document.body.append(el);
    let dismissed = false;
    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      document.removeEventListener('pointerdown', dismiss, true);
      el.classList.add('out'); setTimeout(() => el.remove(), 280);
    };
    setTimeout(() => { if (el.isConnected) document.addEventListener('pointerdown', dismiss, true); }, 350);
    setTimeout(dismiss, 1900 + t * 420);
  }

  /** 弹窗开启瞬间点击保护：400ms 内遮罩 pointer-events 穿透——玩家为底层按钮
   *  发起的点按落回底层照常结算，不被刚弹出的弹窗抢走/误关；400ms 后恢复拦截。
   *  Playwright 真点会等命中恢复后才落点，不受影响。 */
  private guardOverlay(el: HTMLElement): void {
    this.overlayGuardUntil = Date.now() + 400;
    el.style.pointerEvents = 'none';
    setTimeout(() => { el.style.pointerEvents = ''; }, 400);
  }

  /** 雇猫翻盘演出：全屏非阻塞横幅 + 自动收入从旧值跳到新值（数字滚动），
   *  速率药丸同步 bump。首雇文案更重；2.6 秒自动退场，不挡点按。 */
  hireCelebration(beforeRate: number, afterRate: number, first: boolean): void {
    // 量级分档：雇后自动速率越高（中后期经理），猫/横幅越大、彩带+金币雨越密、停留越久
    const tier = Math.min(5, tierForAmount(afterRate * 60, first ? 2 : 1) + (first ? 0 : 0));
    const holdMs = 2300 + tier * 380;
    this.celebratingUntil = Date.now() + holdMs + 520; // 演出+淡出期间 toast 排队，不叠层
    document.getElementById('hire-celebrate')?.remove();
    if (!document.getElementById('hire-celebrate-style')) {
      const style = document.createElement('style');
      style.id = 'hire-celebrate-style';
      style.textContent = `
        #hire-celebrate{position:fixed;inset:0;z-index:90;display:flex;flex-direction:column;
          align-items:center;justify-content:flex-start;padding-top:16vh;gap:6px;pointer-events:none;text-align:center;
          background:radial-gradient(ellipse at center,rgba(255,233,168,.88),rgba(255,233,168,0) 68%);
          animation:hireIn .35s ease}
        #hire-celebrate.out{opacity:0;transition:opacity .45s}
        @keyframes hireIn{from{transform:scale(.92);opacity:0}}
        #hire-celebrate .hc-cat{font-size:84px;animation:hireBounce .6s ease infinite alternate}
        @keyframes hireBounce{to{transform:translateY(-14px) rotate(-4deg)}}
        #hire-celebrate .hc-title{font-size:min(34px,7.2vw);line-height:1.25;font-weight:900;color:#5a3a20;background:rgba(255,248,238,.95);border:4px solid #f5c542;border-radius:999px;padding:10px 26px;box-shadow:0 14px 36px rgba(74,50,32,.4);max-width:92vw}
        #hire-celebrate .hc-rate{font-size:min(32px,6.8vw);line-height:1.25;font-weight:900;color:#2e7d32;background:rgba(255,248,238,.94);border:3px solid #8aa873;border-radius:999px;padding:6px 22px;max-width:92vw;
          font-variant-numeric:tabular-nums}
        #hire-celebrate .hc-rate.pop{animation:hireRatePop .45s ease}
        @keyframes hireRatePop{40%{transform:scale(1.22)}}
        #hire-celebrate .hc-sub{font-size:16px;font-weight:800;color:#5a3a20;background:rgba(255,248,238,.85);border-radius:999px;padding:3px 14px}
        #hire-celebrate .hc-confetti{position:absolute;top:-4vh;width:10px;height:16px;border-radius:3px;opacity:.95;animation:hireConfetti linear forwards}
        @keyframes hireConfetti{to{transform:translateY(112vh) rotate(720deg)}}
        @media (prefers-reduced-motion:reduce){#hire-celebrate .hc-confetti{display:none}}`;
      document.head.append(style);
    }
    const el = document.createElement('div');
    el.id = 'hire-celebrate';
    el.innerHTML = `<div class="hc-cat">🐱</div>
      <div class="hc-title"></div><div class="hc-rate"></div><div class="hc-sub"></div>`;
    el.querySelector('.hc-title')!.textContent =
      this.t(first ? 'hire.celebrate.first' : 'hire.celebrate.title');
    el.querySelector('.hc-sub')!.textContent = this.t('hire.celebrate.sub');
    el.dataset.tier = String(tier);
    (el.querySelector('.hc-cat') as HTMLElement).style.fontSize = `${68 + tier * 13}px`;
    (el.querySelector('.hc-title') as HTMLElement).style.fontSize =
      `min(${28 + tier * 4}px,${6.4 + tier * 0.7}vw)`;
    (el.querySelector('.hc-rate') as HTMLElement).style.fontSize =
      `min(${26 + tier * 4}px,${6 + tier * 0.7}vw)`;
    document.body.append(el);
    // DOM 彩带雨铺满全屏（场景层另有粒子+震屏，两层一起才够量级）；密度随档位涨
    const confettiColors = ['#d98a94', '#f5c542', '#8aa873', '#c96f4a', '#dfa94e', '#fff3d6'];
    for (let i = 0; i < 26 + tier * 16; i++) {
      const p = document.createElement('span');
      p.className = 'hc-confetti';
      p.style.left = `${Math.random() * 100}vw`;
      p.style.background = confettiColors[i % confettiColors.length];
      p.style.animationDuration = `${1.6 + Math.random() * 1.4}s`;
      p.style.animationDelay = `${Math.random() * 0.5}s`;
      el.append(p);
    }
    const rateEl = el.querySelector('.hc-rate')!;
    const t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / 1100);
      const cur = beforeRate + (afterRate - beforeRate) * (1 - Math.pow(1 - k, 3));
      rateEl.textContent = this.t('hire.celebrate.rate', { n: fmtRate(cur) });
      if (k < 1 && el.isConnected) requestAnimationFrame(step);
      else if (el.isConnected) rateEl.classList.add('pop'); // 数字落定再弹一下
    };
    step();
    const pill = document.getElementById('rate-pill');
    if (pill) { pill.classList.remove('bump'); void pill.offsetWidth; pill.classList.add('bump'); }
    // 可跳过：350ms 后任意点按收起（pointer-events:none，点按照常结算）
    let dismissed = false;
    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      document.removeEventListener('pointerdown', dismiss, true);
      el.classList.add('out'); setTimeout(() => el.remove(), 480);
    };
    setTimeout(() => { if (el.isConnected) document.addEventListener('pointerdown', dismiss, true); }, 350);
    setTimeout(dismiss, holdMs);
    // 3 档起追加连锁金币雨（横幅之外的量级层），与横幅同可跳过、穿透不挡操作
    if (tier >= 3) this.grandFx(tier - 1, ['🪙', '🐾', '⭐']);
  }
  floater(x: number, y: number, text: string, big = false): void {
    if (/\+0(?![\d.])/.test(text)) return; // +0 飘字消灭
    const stage = $('stage');
    const el = document.createElement('div');
    el.className = 'floater';
    el.textContent = text;
    // 飘字规模随金额量级涨：中后期大额一击字号/光晕明显大于首局小钱
    const tier = tierForAmount(parseAmount(text), big ? 2 : 1);
    el.dataset.tier = String(tier);
    el.style.fontSize = `${Math.min(56, (big ? 28 : 21) + tier * 5)}px`;
    if (tier >= 3) el.style.textShadow = '0 2px 0 #fff3d6,0 0 18px rgba(245,197,66,.95),0 6px 22px rgba(160,110,10,.6)';
    el.style.left = `${x + (Math.random() * 36 - 18)}px`;
    el.style.top = `${y - 10}px`;
    stage.append(el);
    setTimeout(() => el.remove(), 980 + tier * 90);
    // 大额暴击/连击追加金币雨（限频 900ms，防连点刷爆）
    if (big && tier >= 3 && Date.now() - this.lastRainAt > 900) {
      this.lastRainAt = Date.now();
      this.grandFx(Math.min(4, tier - 1), ['🪙', '✨', '⭐']);
    }
  }
  flyCoin(fromX: number, fromY: number): void {
    const target = $('coin-pill').getBoundingClientRect();
    const el = document.createElement('div');
    el.className = 'fly-coin';
    el.textContent = '🪙';
    el.style.left = `${fromX}px`; el.style.top = `${fromY}px`;
    document.body.append(el);
    requestAnimationFrame(() => {
      el.style.left = `${target.left + 18}px`;
      el.style.top = `${target.top + target.height / 2}px`;
      el.style.transform = 'translate(-50%,-50%) scale(.55)';
      el.style.opacity = '0.25';
    });
    setTimeout(() => {
      el.remove();
      const pill = $('coin-pill');
      pill.classList.remove('bump'); void pill.offsetWidth; pill.classList.add('bump');
    }, 680);
  }
  /** 演出退场等待：墙钟到期但淡出 DOM 还在（卡顿下定时器滞后）也继续排队。 */
  private celebrateWait(): number {
    // 横幅 DOM 还在（含淡出）就继续等它真退场，不在半遮状态下放 toast 出来
    const domWait = document.getElementById('hire-celebrate') ? 420 : 0;
    return Math.max(this.celebratingUntil - Date.now(), domWait);
  }
  toast(text: string, urgent = false): void {
    if (!text) return;
    if (this.toastQueue.includes(text)) return;
    if (this.toastShowing && $('toast').textContent === text) return;
    // 雇猫演出本身就是「目标完成」的庆祝，同帧目标 toast 合并掉不重复弹
    if (!urgent && text.startsWith('🎉') && Date.now() < this.celebratingUntil) return;
    if (urgent) this.urgentToasts.add(text);
    // 合并同类排队提示（目标完成/成就/里程碑只留最新一条），防雇猫瞬间刷屏
    const cat = text.startsWith('🎉') ? 'goal' : text.startsWith('🏆') ? 'ach' : '';
    if (cat) this.toastQueue = this.toastQueue.filter((x) =>
      !(cat === 'goal' ? x.startsWith('🎉') : x.startsWith('🏆')));
    if (this.toastQueue.length >= 5) this.toastQueue.pop();
    // 用户刚点的反馈 (禁用解释/冷却) 插队到队首, 不被成就/里程碑刷掉
    if (urgent) this.toastQueue.unshift(text);
    else this.toastQueue.push(text);
    if (!this.toastShowing) this.nextToast();
  }
  private nextToast(): void {
    // 雇猫演出在场时非紧急 toast 等演出退场再逐条出，不与横幅/新功能提示叠三层
    const wait = this.celebrateWait();
    // 紧急反馈（玩家刚点的禁用解释）不排队；其余等演出退场逐条出
    if (wait > 0 && this.toastQueue.length && !this.urgentToasts.has(this.toastQueue[0])) {
      this.toastShowing = true;
      clearTimeout(this.toastTimer);
      this.toastTimer = window.setTimeout(() => { this.toastShowing = false; this.nextToast(); }, wait + 60);
      return;
    }
    const text = this.toastQueue.shift();
    if (text) this.urgentToasts.delete(text);
    const el = $('toast');
    if (!text) {
      this.toastShowing = false;
      el.classList.remove('on', 'below-celebrate');
      return;
    }
    this.toastShowing = true;
    el.textContent = text;
    // 紧急 toast 撞上演出横幅：移到底部完全避开横幅区（z 已升至横幅之上），不半遮
    el.classList.toggle('below-celebrate',
      Boolean(document.getElementById('hire-celebrate')) || Date.now() < this.celebratingUntil);
    el.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      el.classList.remove('on', 'below-celebrate');
      window.setTimeout(() => this.nextToast(), 180);
    }, 2400);
  }
  banner(title: string, desc: string, countText = ''): void {
    // 事件横幅撞上雇猫演出：排队到演出退场再出，不叠层（倒计时由 bannerCount 续更）
    const wait = this.celebrateWait();
    if (wait > 0) {
      clearTimeout(this.bannerTimer);
      this.bannerTimer = window.setTimeout(() => this.banner(title, desc, countText), wait + 60);
      return;
    }
    const b = $('banner');
    b.querySelector('.b-title')!.textContent = title;
    b.querySelector('.b-desc')!.textContent = desc;
    b.querySelector('.b-count')!.textContent = countText;
    b.classList.add('on');
    // 事件收益量级分档：大额 VIP/大单追加金币雨，小额只出横幅不吵
    const amt = parseAmount(desc);
    const tier = tierForAmount(amt, 1);
    if (amt > 0 && tier >= 3) this.grandFx(tier - 1, ['🪙', '⭐', '✨'], `+${fmt(amt)} 🪙`);
  }
  bannerCount(text: string): void { $('banner').querySelector('.b-count')!.textContent = text; }
  setEventTimer(text: string): void {
    const el = document.getElementById('event-timer');
    if (!el) return;
    if (!text) { el.textContent = ''; el.style.display = 'none'; return; }
    el.style.display = '';
    // 倒计时给名字：陌生人一看就知道在等什么（🐱 猫咪派对）
    const time = text.match(/[\d:]+\s*[hms]?(?:\s*\d+\s*[ms])?\s*$/)?.[0]?.trim() ?? text;
    el.textContent = /[\u4e00-\u9fff]/.test(text) ? `🐱 猫咪派对倒计时 ${time}` : `🐱 Cat Party in ${time}`;
  }
  hideBanner(): void { clearTimeout(this.bannerTimer); $('banner').classList.remove('on'); }

  modal(opts: {
    icon: string; title: string; body: string; primary: string; secondary?: string;
    /** 点遮罩/Esc 的结果: 默认 secondary(取消); 离线领取用 primary(收下不丢钱)。 */
    dismiss?: 'primary' | 'secondary';
    /** 可选预览图 data URL（分享卡预览用）；不传则隐藏。 */
    image?: string;
    /** 只在玩家真点了次按钮时回调（点遮罩/Esc 取消不触发；分享卡下载用）。 */
    onSecondary?: () => void;
    /** 大数字行（离线收益/声望星星），缺省不显示。 */
    hero?: string;
    /** 图标+短句信息行（连访天数/下一目标等），缺省不显示。 */
    lines?: string[];
  }): Promise<boolean> {
    // 故事弹窗（📖）不打断连点：买首站后先排队，等玩家下一次停手
    // （2.5 秒无操作）或目标推进后短暂停顿（1.2 秒）再弹；二选一优先，
    // 故事不叠在选择卡上。多章排队逐个弹，不互相覆盖。
    if (opts.icon === '📖') {
      const run = this.storyChain.then(() => this.openStoryModal(opts));
      this.storyChain = run.catch(() => undefined);
      return run;
    }
    // 互斥排队：选择卡/每日面板开着时不叠弹窗（400ms 穿透保护期间点进来的
    // 按钮也会走到这里），等对方关掉再开，玩家先处理眼前那张卡。
    return (async () => {
      while (document.querySelector('#choice-overlay.on, #daily-overlay.on'))
        await new Promise((r) => setTimeout(r, 300));
      return this.openModal(opts, false);
    })();
  }
  private async openStoryModal(
    opts: { icon: string; title: string; body: string; primary: string; secondary?: string },
  ): Promise<boolean> {
    const queuedAt = performance.now();
    const startGoal = this.goalIndex;
    for (;;) {
      await new Promise((r) => setTimeout(r, 250));
      const now = performance.now();
      const idleMs = now - Math.max(this.lastInputAt, queuedAt);
      const goalAdvanced = this.goalIndex > startGoal;
      const overlayBusy = document.querySelector('.overlay.on') !== null;
      // 派对高潮期（收益大涨、玩家连点）不弹故事，派对结束再讲
      if (!overlayBusy && this.partyLeftSec <= 0 && now - queuedAt >= 900
        && (idleMs >= 2500 || (goalAdvanced && idleMs >= 1200))) break;
    }
    const skip = this.t('story.skip');
    return this.openModal(
      { ...opts, secondary: opts.secondary ?? (skip === 'story.skip' ? 'Skip' : skip) }, true);
  }
  private openModal(
    opts: {
      icon: string; title: string; body: string; primary: string; secondary?: string;
      dismiss?: 'primary' | 'secondary'; image?: string; onSecondary?: () => void;
      hero?: string; lines?: string[];
    },
    isStory: boolean,
  ): Promise<boolean> {
    this.modalIsStory = isStory;
    this.modalDismiss = opts.dismiss ?? 'secondary';
    this.modalOnSecondary = opts.onSecondary ?? null;
    $('modal-ico').textContent = opts.icon;
    $('modal-ico').style.display = opts.image ? 'none' : '';
    const img = document.getElementById('modal-img') as HTMLImageElement | null;
    if (img) {
      if (opts.image) { img.src = opts.image; img.style.display = ''; }
      else { img.removeAttribute('src'); img.style.display = 'none'; }
    }
    $('modal-title').textContent = opts.title;
    $('modal-body').textContent = opts.body;
    let hero = document.getElementById('modal-hero');
    if (!hero) {
      hero = document.createElement('div'); hero.id = 'modal-hero';
      $('modal-body').before(hero);
    }
    hero.textContent = opts.hero ?? '';
    hero.style.display = opts.hero ? '' : 'none';
    let lines = document.getElementById('modal-lines');
    if (!lines) {
      lines = document.createElement('div'); lines.id = 'modal-lines';
      $('modal-body').after(lines);
    }
    lines.innerHTML = '';
    for (const line of opts.lines ?? []) {
      const d = document.createElement('div'); d.className = 'm-line'; d.textContent = line;
      lines.append(d);
    }
    lines.style.display = opts.lines?.length ? '' : 'none';
    $('modal-primary').textContent = opts.primary;
    const sec = $('modal-secondary');
    sec.textContent = opts.secondary ?? '';
    sec.style.display = opts.secondary ? '' : 'none';
    $('modal-overlay').classList.add('on');
    this.guardOverlay($('modal-overlay')); // 开启瞬间不抢玩家为底层发起的点按
    return new Promise((resolve) => { this.modalResolve = resolve; });
  }
  /** 专精二选一 / 天赋三选一：点卡即选；也可稍后再选（不丢失，稍后重弹）。
   *  auto=true 是系统自动弹卡：开卡瞬间再守一次节流(距上张卡打开 ≥40 秒、
   *  派对进行中不弹)，防 main 排队期间派对刚开始/上一张卡刚打开就叠上来；
   *  玩家自己点药丸打开(auto 缺省)不守门，点了就开。 */
  async showChoices(opts: { icon: string; title: string; body: string; options: ChoiceOption[]; dilemma?: boolean; auto?: boolean }): Promise<string> {
    // 二选一优先：故事弹窗已改停手后才弹（见 openStoryModal），不会抢在选择卡前面；
    // 这里只等已打开的弹窗关掉，不叠弹窗
    await new Promise((r) => setTimeout(r, 750));
    // prestige 大横幅（星星大数字滚动）播完再弹天赋卡，不盖住大时刻；
    // 等待期间玩家照常点按/买站，操作不被挡。
    while (Date.now() - this.lastPrestigeAt < 2400)
      await new Promise((r) => setTimeout(r, 300));
    // 雇猫演出横幅退场后再弹选择卡，不让横幅压在卡片上（上限 4s 防饿死）
    const celebDeadline = Date.now() + 4000;
    while (document.getElementById('hire-celebrate') && Date.now() < celebDeadline)
      await new Promise((r) => setTimeout(r, 300));
    // 等弹窗/每日面板关掉 + 玩家停手再开；停手等待期间新弹窗可能进来，
    // 开卡前复查互斥，循环到两者同时满足，绝不叠在弹窗上。
    for (;;) {
      while (document.querySelector('#modal-overlay.on, #daily-overlay.on'))
        await new Promise((r) => setTimeout(r, 400));
      const idleDeadline = Date.now() + 2500;
      while (performance.now() - this.lastInputAt < 600 && Date.now() < idleDeadline)
        await new Promise((r) => setTimeout(r, 120));
      if (document.querySelector('#modal-overlay.on, #daily-overlay.on')) continue;
      // 自动弹卡节流守门：派对高潮期不打断连点，距上张决策卡打开不足
      // 40 秒继续排队等(不丢弃)；手动点药丸不受此限。
      if (opts.auto && (this.partyLeftSec > 0
        || (this.lastChoiceOpenedAt > 0 && Date.now() - this.lastChoiceOpenedAt < 40000))) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      break;
    }
    $('choice-ico').textContent = opts.icon;
    $('choice-title').textContent = opts.title;
    $('choice-body').textContent = opts.body;
    const wrap = $('choice-cards');
    wrap.innerHTML = '';
    return new Promise((resolve) => {
      let picked = false;
      const later = () => {
        if (picked) return;
        picked = true;
        this.cancelChoices = null;
        $('choice-overlay').classList.remove('on');
        resolve('__later__');
      };
      this.cancelChoices = later;
      let laterBtn = document.getElementById('choice-later') as HTMLButtonElement | null;
      if (!laterBtn) {
        laterBtn = document.createElement('button');
        laterBtn.id = 'choice-later';
        laterBtn.className = 'ghost-btn';
        wrap.after(laterBtn);
      }
      laterBtn.textContent = this.t(opts.dilemma ? 'dilemma.later' : 'choice.later');
      laterBtn.onclick = later;
      for (const o of opts.options) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'choice-card';
        card.dataset.choiceId = o.id;
        // 构筑决策卡（猫特质/10级小专精）带本局标签，与限时抉择区分：
        // 玩家一眼知道这是本局打法选择，不是几分钟的临时倍率。
        const buildTagKey = o.id === 'traitSwift' || o.id === 'traitLucky'
          ? 'build.tag.trait'
          : o.id === 'miniHand' || o.id === 'miniCrew' ? 'build.tag.mini' : '';
        const buildTag = buildTagKey && this.t(buildTagKey) !== buildTagKey
          ? this.t(buildTagKey) : '';
        const tag = o.tag ?? buildTag;
        card.innerHTML = `<div class="c-ico">${o.icon}</div>`
          + (tag ? `<div class="c-tag">${tag}</div>` : '')
          + `<h3></h3><p></p>`
          + (o.cost ? `<div class="c-cost"></div>` : '')
          + (o.gain ? `<div class="c-gain"></div>` : '')
          + `<div class="c-tap"></div>`;
        if (o.cost) card.querySelector('.c-cost')!.textContent = o.cost;
        if (o.gain) {
          const gainEl = card.querySelector('.c-gain')!;
          if (opts.dilemma) {
            // 收益行里混着负项倍率（×0.6）：逐段上色，<1 红色↓、>1 绿色↑，
            // 陌生人一眼分清哪项涨哪项跌，不把代价误读成收益。
            gainEl.textContent = '';
            // 手作线收益是点顾客加成（非倍率），补一段绿色说明，
            // 否则收益行只剩红色自动↓，会被误读成纯负选项。
            const segs = o.id === 'miniHand'
              && this.t('build.miniHand.gain') !== 'build.miniHand.gain'
              ? [this.t('build.miniHand.gain'), ...o.gain.split(' · ')]
              : o.gain.split(' · ');
            segs.forEach((seg, i) => {
              if (i) gainEl.append(' · ');
              const m = seg.match(/×([\d.]+)/);
              const span = document.createElement('span');
              if (m && Number(m[1]) < 1) { span.style.color = 'var(--red,#c0392b)'; span.textContent = `${seg}↓`; }
              else if (m && Number(m[1]) > 1) span.textContent = `${seg}↑`;
              else span.textContent = seg;
              gainEl.append(span);
            });
          } else gainEl.textContent = o.gain;
        }
        card.querySelector('h3')!.textContent = o.name;
        card.querySelector('p')!.textContent = o.desc;
        const tapHint = this.t('choice.tapCard');
        card.querySelector('.c-tap')!.textContent = tapHint === 'choice.tapCard' ? '👆 Tap the whole card' : tapHint;
        const pick = () => {
          if (picked) return;
          picked = true;
          // 即时反馈：整卡变金框放大+✓，停 380ms 让玩家看见选上了，再关弹窗
          card.classList.add('picked');
          const pickedText = this.t('choice.picked');
          card.querySelector('.c-tap')!.textContent = pickedText === 'choice.picked' ? '✓ Picked!' : pickedText;
          wrap.querySelectorAll<HTMLButtonElement>('.choice-card').forEach((c) => {
            if (c !== card) c.classList.add('dimmed');
            c.disabled = true;
          });
          setTimeout(() => {
            this.cancelChoices = null;
            $('choice-overlay').classList.remove('on');
            // 专精选定/天赋选定/抉择生效：关卡瞬间全屏大时刻（场景层演出）
            fx.emit({
              type: 'grand', kind: opts.dilemma ? 'dilemma' : 'choice',
              icon: o.icon, name: o.name,
            });
            // 量级分档：按收益文案金额 / 当前速率一分钟产出取大者，中后期抉择暴雨级
            const amt = Math.max(parseAmount(o.gain ?? ''), parseAmount(o.cost ?? ''),
              (this.lastView?.perSecondCalm ?? 0) * 60);
            const tier = tierForAmount(amt, 2);
            this.celebratingUntil = Math.max(this.celebratingUntil, Date.now() + 1600 + tier * 300);
            this.grandFx(tier, [o.icon, '🪙', '⭐', '✨']);
            resolve(o.id);
          }, 380);
        };
        card.addEventListener('pointerdown', pick); // 按下即选，不等 click（防点两次没反应）
        card.addEventListener('click', pick); // 键盘 Enter 等无 pointerdown 的路径
        wrap.append(card);
      }
      $('choice-overlay').classList.toggle('dilemma', Boolean(opts.dilemma));
      this.lastChoiceOpenedAt = Date.now();
      $('choice-overlay').dataset.auto = opts.auto ? '1' : '0';
      $('choice-overlay').dataset.openedAt = String(this.lastChoiceOpenedAt);
      $('choice-overlay').dataset.cardTitle = opts.title;
      $('choice-overlay').classList.add('on');
      this.guardOverlay($('choice-overlay')); // 开启瞬间不抢点击，卡片 400ms 后可点
    });
  }
  /** 抉择事件非强制入口：小药丸挂舞台右下(红点+脉冲在 index.html 样式里)，
   *  点开才弹二选一；暂缓后由 main 定时再挂。label 可写明是哪张卡
   *  (如第 2/3 站小专精只挂药丸，玩家一眼知道点开是什么)。 */
  showDilemmaPill(onOpen: () => void, label?: string): void {
    if (!this.dilemmaPill) {
      const b = document.createElement('button');
      b.id = 'dilemma-pill';
      $('stage').append(b);
      this.dilemmaPill = b;
    }
    this.dilemmaPill.textContent = label ?? this.t('dilemma.pill');
    this.dilemmaPill.style.display = '';
    this.dilemmaPill.onclick = () => { this.hideDilemmaPill(); onOpen(); };
  }
  hideDilemmaPill(): void { if (this.dilemmaPill) this.dilemmaPill.style.display = 'none'; }

  private closeModal(primary: boolean): void {
    $('modal-overlay').classList.remove('on');
    this.modalIsStory = false;
    this.modalOnSecondary = null;
    this.modalResolve?.(primary);
    this.modalResolve = null;
  }
}
