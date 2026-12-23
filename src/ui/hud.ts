// DOM HUD：顶部计数器、站点商店、升级/成就/声望/设置页签、事件横幅、
// 弹窗（离线/故事/声望确认）、飘字与金币飞向计数器。文案全走 t(key)。
import { ASSET_PATHS, STATION_VISUAL } from '../assets';
import type { GameView } from './simAdapter';
import { adsUnlocked } from './ads';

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
  const units = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx'];
  let u = 0;
  while (Math.abs(n) >= 1000 && u < units.length - 1) { n /= 1000; u++; }
  const s = u === 0 ? String(Math.floor(n)) : n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2);
  return s + units[u];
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

const $ = (id: string) => document.getElementById(id)!;
const TABS = ['shop', 'upgrades', 'achievements', 'prestige', 'settings'] as const;

export interface AchView { id: string; icon: string; name: string; desc: string; progress: number; done: boolean }
export interface ChoiceOption { id: string; icon: string; tag?: string; name: string; desc: string }
export interface SettingsView { lang: string; sound: boolean; music: boolean }

interface GoalState {
  index: number; id: string; title: string; reward: string;
  frac: number; progress: string; ready: boolean;
  tutorialKey?: string; tutorialVars?: Record<string, string | number>;
  target: HTMLElement | null;
  /** 推进当前目标的购买键（攒钱中也标 🎯 虚线框，发光只在 ready 时）。 */
  purchaseTarget?: HTMLElement | null;
  /** 同样推进目标的备选购买键（如 grow 的雇猫路线），攒钱中不降级。 */
  advanceTargets?: HTMLElement[];
}
const GOAL_IDS = ['tap', 'buyFirst', 'grow', 'staff', 'expand', 'prestige', 'done'];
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
  private stationEls = new Map<string, { root: HTMLElement; meta: HTMLElement; buy: HTMLButtonElement; hire: HTMLButtonElement; name: HTMLElement; desc: HTMLElement }>();
  private toastTimer = 0;
  private adsShown: boolean | null = null; // null=首帧未判（老存档直接显示不弹提示）
  private modalResolve: ((primary: boolean) => void) | null = null;
  // 目标梯子状态
  private lastView: GameView | null = null;
  private goalIndex = -1; // -1=尚未首渲染（不庆祝存档进度）
  private goalTitle = '';
  private goalReady = false;
  private glowEl: HTMLElement | null = null;
  private prestigeStarsBase: number | null = null;
  private tutorialDone = new Set<string>(loadTutorialDone());
  // 故事弹窗延迟：记玩家最后一次操作，停手/目标推进后才弹，不打断连点
  private lastInputAt = 0;
  private storyChain: Promise<unknown> = Promise.resolve();
  private modalIsStory = false;
  // 教学气泡淡出计时（同一阶段停留过久自动变淡，不常驻抢画面）
  private bubbleKey = '';
  private bubbleSince = 0;

  constructor(private t: TFn, private cb: HudCallbacks) {
    this.buildGoalBar();
    this.buildTabs();
    $('boost-double').addEventListener('click', () => cb.onBoost('double'));
    $('boost-instant').addEventListener('click', () => cb.onBoost('instant'));
    $('modal-primary').addEventListener('click', () => this.closeModal(true));
    $('modal-secondary').addEventListener('click', () => this.closeModal(false));
    const markInput = () => { this.lastInputAt = performance.now(); };
    window.addEventListener('pointerdown', markInput, true);
    window.addEventListener('keydown', markInput, true);
    // 故事弹窗可跳过：点遮罩空白 / Esc 直接关（确认类弹窗不走这条，防误关）
    $('modal-overlay').addEventListener('click', (e) => {
      if (this.modalIsStory && e.target === $('modal-overlay')) this.closeModal(false);
    });
    window.addEventListener('keydown', (e) => {
      if (this.modalIsStory && e.key === 'Escape') this.closeModal(false);
    });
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
    $('boost-double').textContent = t('boost.double');
    $('boost-instant').textContent = t('boost.instant');
    document.querySelectorAll<HTMLElement>('.tab').forEach((el) => {
      const key = el.dataset.tab!;
      el.childNodes[0].textContent = t(`tab.${key}`);
    });
    for (const [id, els] of this.stationEls) {
      els.name.textContent = t(`station.${id}.name`);
      els.desc.textContent = t(`station.${id}.desc`);
    }
    if (this.lastView) this.renderGoal(this.lastView); // 语言切换时目标条/气泡跟着换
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

  /** 每帧/每 tick 刷新数值（只改文本与 disabled，不重建 DOM）。 */
  render(v: GameView): void {
    const t = this.t;
    $('coins').textContent = fmt(v.coins);
    $('rate').textContent = t('hud.perSecond', { n: fmtRate(v.perSecond) });
    $('stars').textContent = fmt(v.stars);
    const starLabel = document.getElementById('star-label');
    if (starLabel) starLabel.style.display = v.stars > 0 ? 'none' : '';
    const dbl = $('boost-double') as HTMLButtonElement;
    if (v.boostLeftSec > 0) { dbl.disabled = true; dbl.textContent = t('boost.active', { n: fmtTime(v.boostLeftSec) }); }
    else if (dbl.disabled) { dbl.disabled = false; dbl.textContent = t('boost.double'); }
    // 广告/激励按钮首局隐藏：雇到第一个店员才出现并轻提示用途（延迟避开入职 toast）
    const unlocked = adsUnlocked(v.stations);
    if (unlocked !== this.adsShown) {
      const bar = $('boost-bar');
      bar.style.display = unlocked ? '' : 'none';
      if (unlocked && this.adsShown === false) {
        // 雇到第一只猫才从左上角滑入（小尺寸不挡画面中央），首次出现带一句说明
        bar.classList.remove('boost-in'); void bar.offsetWidth; bar.classList.add('boost-in');
        const note = document.getElementById('boost-note');
        if (note) {
          note.textContent = t('ads.unlock.toast');
          note.style.display = '';
          setTimeout(() => { note.style.display = 'none'; }, 8000);
        }
      }
      this.adsShown = unlocked;
    }

    const shop = $('page-shop');
    for (const s of v.stations) {
      let els = this.stationEls.get(s.id);
      if (!els) {
        const root = document.createElement('div');
        root.className = 'station';
        root.innerHTML = `
          <div class="s-ico" style="background:${STATION_VISUAL[s.id].css}">${STATION_VISUAL[s.id].emoji}
            <img src="${ASSET_PATHS.station(s.id)}" alt="" onerror="this.remove()"></div>
          <div class="s-mid"><div class="s-name"></div><div class="s-desc"></div><div class="s-meta"></div></div>
          <div class="s-btns"><button class="buy-btn"></button><button class="hire-btn"></button></div>`;
        shop.append(root);
        els = {
          root,
          meta: root.querySelector('.s-meta')!,
          buy: root.querySelector('.buy-btn')!,
          hire: root.querySelector('.hire-btn')!,
          name: root.querySelector('.s-name')!,
          desc: root.querySelector('.s-desc')!,
        };
        els.buy.addEventListener('click', () => this.cb.onBuy(s.id));
        root.querySelector('.s-ico')!.addEventListener('click', () => this.cb.onServe(s.id));
        els.hire.addEventListener('click', () => this.cb.onHire(s.id));
        this.stationEls.set(s.id, els);
        this.refreshStaticText();
      }
      els.root.classList.toggle('locked', !s.unlocked);
      els.meta.textContent = s.level > 0
        ? `${t('shop.level', { n: s.level })} · `
          + (s.output > 0 ? t('shop.output', { n: fmtRate(s.output) }) : t('shop.needsManager'))
          + (s.specNameKey ? ` · ⭐ ${t(s.specNameKey)}` : s.specPending ? ` · ✨ ${t('spec.ready')}` : '')
        : t(s.unlocked ? 'shop.notOwned' : 'shop.locked');
      // 三态一眼分清：可买=正常色+「可买」小字（非目标也一样，不装灰）；
      // 买不起但能攒=暖色+「攒钱中·还差X」；真正不可用（未解锁/没开站）才灰。
      const setBtn = (btn: HTMLButtonElement, main: string, sub: string, state: string) => {
        btn.innerHTML = `<span>${main}</span><small>${sub}</small>`;
        btn.classList.remove('can-buy', 'saving', 'unavailable');
        btn.classList.add(state);
      };
      if (!s.unlocked) { els.buy.disabled = true; setBtn(els.buy, `🪙 ${fmt(s.cost)}`, t('shop.lockedBtn'), 'unavailable'); }
      else if (v.coins < s.cost) { els.buy.disabled = true; setBtn(els.buy, `🪙 ${fmt(s.cost)}`, t('shop.saving', { n: fmt(s.cost - v.coins) }), 'saving'); }
      else { els.buy.disabled = false; setBtn(els.buy, `🪙 ${fmt(s.cost)}`, t('shop.canBuy'), 'can-buy'); }
      if (s.manager) {
        els.hire.textContent = t('shop.managed');
        els.hire.className = 'hire-btn done'; els.hire.disabled = true;
      } else {
        els.hire.className = 'hire-btn';
        if (s.level === 0) { els.hire.disabled = true; setBtn(els.hire, `🐾 ${t('shop.hire')} · ${fmt(s.managerCost)}`, t('shop.needStation'), 'unavailable'); }
        else if (v.coins < s.managerCost) { els.hire.disabled = true; setBtn(els.hire, `🐾 ${t('shop.hire')} · ${fmt(s.managerCost)}`, t('shop.saving', { n: fmt(s.managerCost - v.coins) }), 'saving'); }
        else { els.hire.disabled = false; setBtn(els.hire, `🐾 ${t('shop.hire')} · ${fmt(s.managerCost)}`, t('shop.canBuy'), 'can-buy'); }
      }
    }
    this.lastView = v;
    this.renderGoal(v);
  }

  popStation(id: string): void {
    const el = this.stationEls.get(id)?.root;
    if (!el) return;
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }

  renderUpgrades(v: GameView): void {
    const t = this.t;
    const page = $('page-upgrades');
    page.innerHTML = '';
    // 发光硬门：目标未达成（攒站/雇猫阶段）升级键一律降级，绝不先亮诱导花掉攒站钱。
    // 现算目标阶段，不吃 renderGoal 的旧值（renderPages 每秒才跑一次）。
    const savingGoal = this.computeGoal(v).index <= 4; // 攒站/雇猫/扩站期（目标 1-5/6）
    for (const u of v.upgrades) {
      // 改道项硬门：没做过前期二选一前不显示（没见过金爪/快手就冒出改道只会让人懵）；
      // 已选路线后也只显示改去另一条的那一项。
      if (u.id === 'switchGoldenClaw' && v.earlyPath !== 'quickPaws') continue;
      if (u.id === 'switchQuickPaws' && v.earlyPath !== 'goldenClaw') continue;
      const card = document.createElement('div');
      card.className = 'card';
      const nm = t(u.nameKey); const ds = t(u.descKey);
      card.innerHTML = `<h3>${nm === u.nameKey ? u.fallbackName : nm}</h3><p>${ds === u.descKey ? '' : ds}</p>`;
      const btn = document.createElement('button');
      btn.className = 'big-btn';
      btn.disabled = u.owned || v.coins < u.cost;
      if (u.owned) btn.textContent = `✓ ${t('upgrade.owned')}`;
      else if (v.coins < u.cost) {
        btn.classList.add('saving');
        btn.innerHTML = `<span>🪙 ${fmt(u.cost)}</span><small>${t('shop.saving', { n: fmt(u.cost - v.coins) })}</small>`;
      } else {
        btn.classList.add('can-buy');
        btn.innerHTML = `<span>🪙 ${fmt(u.cost)}</span><small>${t('shop.canBuy')}</small>`;
      }
      if (savingGoal && !u.owned) { btn.classList.add('muted'); card.classList.add('muted'); }
      btn.addEventListener('click', async () => {
        // 攒站期 muted 升级二次确认：150 敏捷猫爪与雇猫同价，误点花掉
        // 目标钱会把躺赚再推迟几分钟；默认项是「先攒目标」。
        if (savingGoal && !u.owned) {
          const zh = /目标/.test(t('goal.label', { n: 1, total: 6 }));
          const ok = await this.modal({
            icon: '🎯',
            title: zh ? '先攒目标钱？' : 'Save for your goal first?',
            body: zh
              ? `这 ${fmt(u.cost)} 金币正是攒雇猫/开新站的钱，花掉会推迟目标。确定要先买这个升级吗？`
              : `These ${fmt(u.cost)} coins are your goal savings for hiring a cat / opening a station. Buy this upgrade first anyway?`,
            primary: zh ? '还是买升级' : 'Buy upgrade anyway',
            secondary: zh ? '先攒目标' : 'Keep saving',
          });
          if (!ok) return;
        }
        this.cb.onUpgrade(u.id);
      });
      card.append(btn);
      page.append(card);
    }
  }

  renderAchievements(list: AchView[]): void {
    const page = $('page-achievements');
    page.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'card';
    for (const a of list) {
      const row = document.createElement('div');
      row.className = `ach${a.done ? '' : ' locked'}`;
      row.innerHTML = `<div class="a-ico">${a.done ? a.icon : '🔒'}</div>
        <div style="flex:1"><div class="a-name">${a.done ? a.name : this.t('ach.locked')}</div>
        <div class="a-desc">${a.desc}</div>
        <div class="bar"><i style="width:${Math.min(100, a.progress * 100)}%"></i></div></div>`;
      card.append(row);
    }
    page.append(card);
  }

  renderPrestige(v: GameView): void {
    const t = this.t;
    const page = $('page-prestige');
    page.innerHTML = `<div class="card" style="text-align:center">
      <div style="font-size:52px">⭐</div>
      <h3>${t('prestige.title')}</h3>
      <p>${t('prestige.desc')}</p>
      <p><b>${t('prestige.current', { n: fmt(v.stars) })}</b><br>
      ${v.prestigeGain > 0 ? t('prestige.gain', { n: fmt(v.prestigeGain) }) : t('prestige.locked')}</p></div>`;
    const btn = document.createElement('button');
    btn.className = 'big-btn';
    btn.textContent = `⭐ ${t('prestige.button')}${v.prestigeGain > 0 ? ` (+${fmt(v.prestigeGain)})` : ''}`;
    btn.disabled = v.prestigeGain <= 0;
    btn.addEventListener('click', () => this.cb.onPrestige());
    page.querySelector('.card')!.append(btn);
    if (v.talents.length) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `<h3>🌟 ${t('prestige.talents')}</h3>` + v.talents.map((tl) => {
        const nm = t(tl.nameKey); const ds = t(tl.descKey);
        return `<div class="ach"><div class="a-ico">${tl.route === 'click' ? '👆' : tl.route === 'auto' ? '🐾' : '✨'}</div>
          <div style="flex:1"><div class="a-name">${nm === tl.nameKey ? tl.fallbackName : nm}${tl.count > 1 ? ` ×${tl.count}` : ''}</div>
          <div class="a-desc">${ds === tl.descKey ? '' : ds}</div></div></div>`;
      }).join('');
      page.append(card);
    }
  }

  renderSettings(s: SettingsView): void {
    const t = this.t;
    const page = $('page-settings');
    page.innerHTML = `<div class="card">
      <div class="set-row"><span>🌐 ${t('settings.language')}</span>
        <select id="set-lang"><option value="en">English</option><option value="zh">中文</option></select></div>
      <div class="set-row"><span>🔊 ${t('settings.sound')}</span>
        <button class="toggle${s.sound ? ' on' : ''}" id="set-sound">${s.sound ? t('settings.on') : t('settings.off')}</button></div>
      <div class="set-row"><span>🎵 ${t('settings.music')}</span>
        <button class="toggle${s.music ? ' on' : ''}" id="set-music">${s.music ? t('settings.on') : t('settings.off')}</button></div>
      <div class="set-row"><span>🗑️ ${t('settings.reset')}</span>
        <button class="toggle" id="set-reset">${t('settings.reset')}</button></div></div>`;
    const sel = page.querySelector<HTMLSelectElement>('#set-lang')!;
    sel.value = s.lang;
    sel.addEventListener('change', () => this.cb.onLang(sel.value));
    page.querySelector('#set-sound')!.addEventListener('click', () => this.cb.onToggleSound());
    page.querySelector('#set-music')!.addEventListener('click', () => this.cb.onToggleMusic());
    page.querySelector('#set-reset')!.addEventListener('click', () => this.cb.onReset());
  }

  // ---------- 目标梯子 + 教学气泡 ----------
  // 梯子 6 级（建议制）：点柜台 → 买第一站 → 扩店或雇猫（任一）→ 雇猫或扩到
  // 4 种/20 级（任一）→ 扩到 4 种或雇第二只猫 → 声望。目标只给推荐下一步，
  // 替代路线（先买意式 100 而不是攒 300 雇猫）同样算推进，进度不倒退、
  // 不和价格表打架。全部数字实时读 GameView，完成自动庆祝并顶上下一级。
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
      <span id="goal-reward"></span></div></div>`;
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
      progress: t('goal.progressCoins', { cur: fmt(Math.min(v.coins, cost)), target: fmt(cost) }),
      ready: v.coins >= cost,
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
        tutorialVars: { cur: fmt(Math.min(v.coins, first.cost)), target: fmt(first.cost) },
        target: shopTarget(this.stationEls.get(first.id)?.buy, g.ready),
        purchaseTarget: this.stationEls.get(first.id)?.buy ?? null,
      };
    }
    // 3 扩店或雇猫，任一过关：推荐最便宜的一条（意式 100 < 雇猫 300 时先推意式）
    const managers = v.stations.filter((s) => s.manager).length;
    const totalUnits = v.stations.reduce((n, s) => n + s.level, 0);
    const hireCand = owned.filter((s) => !s.manager)
      .sort((a, b) => a.managerCost - b.managerCost)[0];
    if (managers < 1 && owned.length < 2 && nextNew && hireCand) {
      const cheapest = Math.min(nextNew.cost, hireCand.managerCost);
      const g = coinsGoal(cheapest);
      const glowBuy = nextNew.cost <= hireCand.managerCost;
      return {
        index: 2, id: 'grow',
        title: t('goal.grow.title', {
          station: t(`station.${nextNew.id}.name`), cost: fmt(nextNew.cost),
          hireCost: fmt(hireCand.managerCost),
        }),
        reward: g.ready ? t('goal.ready') : t('goal.grow.reward'),
        ...g, tutorialKey: g.ready ? (glowBuy ? 'tutorial.buy' : 'tutorial.hire') : 'tutorial.earn',
        tutorialVars: { cur: fmt(Math.min(v.coins, cheapest)), target: fmt(cheapest) },
        target: shopTarget(
          glowBuy ? this.stationEls.get(nextNew.id)?.buy : this.stationEls.get(hireCand.id)?.hire,
          g.ready),
        purchaseTarget: (glowBuy
          ? this.stationEls.get(nextNew.id)?.buy : this.stationEls.get(hireCand.id)?.hire) ?? null,
        // 两条路都推进目标：备选键攒钱中不降级（但只有最便宜那条 ready 时发光）
        advanceTargets: [this.stationEls.get(nextNew.id)?.buy,
          this.stationEls.get(hireCand.id)?.hire].filter((el): el is HTMLButtonElement => Boolean(el)),
      };
    }
    // 4 雇第一只猫（翻盘点）；扩到 4 种或堆到 20 级同样过关，进度取三者最高
    if (managers < 1 && owned.length < 4 && totalUnits < 20 && hireCand) {
      const g = coinsGoal(hireCand.managerCost);
      return {
        index: 3, id: 'staff',
        title: t('goal.hire.title', { cost: fmt(hireCand.managerCost) }),
        reward: g.ready ? t('goal.ready') : t('goal.staff.reward'),
        frac: Math.max(g.frac, owned.length / 4, totalUnits / 20),
        progress: g.progress, ready: g.ready,
        tutorialKey: g.ready ? 'tutorial.hire' : 'tutorial.earn',
        tutorialVars: { cur: fmt(Math.min(v.coins, hireCand.managerCost)), target: fmt(hireCand.managerCost) },
        target: shopTarget(this.stationEls.get(hireCand.id)?.hire, g.ready),
        purchaseTarget: this.stationEls.get(hireCand.id)?.hire ?? null,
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
        ready, tutorialKey: ready ? 'tutorial.buy' : 'tutorial.earn',
        tutorialVars: { cur: fmt(Math.min(v.coins, nextNew.cost)), target: fmt(nextNew.cost) },
        target: shopTarget(this.stationEls.get(nextNew.id)?.buy, ready),
        purchaseTarget: this.stationEls.get(nextNew.id)?.buy ?? null,
      };
    }
    // 6 声望：星星数比进入本级时增加才算完成（老玩家重开一轮同样成立）
    if (this.prestigeStarsBase === null) this.prestigeStarsBase = v.stars;
    if (v.stars <= this.prestigeStarsBase) {
      const ready = v.prestigeGain >= 1;
      return {
        index: 5, id: 'prestige', title: t('goal.prestige.title'),
        reward: ready
          ? t('goal.prestige.reward', { n: fmt(v.prestigeGain) })
          : t('goal.prestige.rewardLocked'),
        // 首轮 totalEarned==本轮累计，sqrt(total/1e6) 与 sim 的 pendingStars 公式一致
        frac: ready ? 1 : v.stars === 0 ? Math.min(1, Math.sqrt(v.totalEarned / 1e6)) : 0,
        progress: `+${fmt(v.prestigeGain)} ★`, ready,
        tutorialKey: ready ? 'tutorial.prestige' : undefined,
        target: ready
          ? document.querySelector<HTMLElement>('.tab[data-tab="prestige"]')
          : $('tap-zone'),
      };
    }
    return {
      index: 6, id: 'done', title: t('goal.done.title'), reward: t('goal.done.reward'),
      frac: 1, progress: `★ ${fmt(v.stars)}`, ready: false, target: null,
    };
  }

  private renderGoal(v: GameView): void {
    const bar = document.getElementById('goal-bar');
    if (!bar) return;
    const g = this.computeGoal(v);
    const total = 6;
    $('goal-label').textContent = this.t('goal.label', { n: Math.min(g.index + 1, total), total });
    $('goal-title').textContent = g.title;
    $('goal-progress').textContent = g.progress;
    $('goal-reward').textContent = g.reward;
    ($('goal-fill') as HTMLElement).style.width = `${Math.round(g.frac * 100)}%`;
    bar.classList.toggle('ready', g.ready);

    const advanced = this.goalIndex >= 0 && g.index > this.goalIndex;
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
        btn.classList.toggle('goal-target', btn === g.purchaseTarget && g.index <= 4);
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
    const show = Boolean(g.tutorialKey && g.target && !modalOpen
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
  floater(x: number, y: number, text: string, big = false): void {
    if (/\+0(?![\d.])/.test(text)) return; // +0 飘字消灭
    const stage = $('stage');
    const el = document.createElement('div');
    el.className = 'floater';
    el.textContent = text;
    if (big) el.style.fontSize = '34px';
    el.style.left = `${x + (Math.random() * 36 - 18)}px`;
    el.style.top = `${y - 10}px`;
    stage.append(el);
    setTimeout(() => el.remove(), 980);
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
  toast(text: string): void {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.remove('on'), 2600);
  }
  banner(title: string, desc: string, countText = ''): void {
    const b = $('banner');
    b.querySelector('.b-title')!.textContent = title;
    b.querySelector('.b-desc')!.textContent = desc;
    b.querySelector('.b-count')!.textContent = countText;
    b.classList.add('on');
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
  hideBanner(): void { $('banner').classList.remove('on'); }

  modal(opts: { icon: string; title: string; body: string; primary: string; secondary?: string }): Promise<boolean> {
    // 故事弹窗（📖）不打断连点：买首站后先排队，等玩家下一次停手
    // （2.5 秒无操作）或目标推进后短暂停顿（1.2 秒）再弹；二选一优先，
    // 故事不叠在选择卡上。多章排队逐个弹，不互相覆盖。
    if (opts.icon === '📖') {
      const run = this.storyChain.then(() => this.openStoryModal(opts));
      this.storyChain = run.catch(() => undefined);
      return run;
    }
    return this.openModal(opts, false);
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
      if (!overlayBusy && now - queuedAt >= 900
        && (idleMs >= 2500 || (goalAdvanced && idleMs >= 1200))) break;
    }
    const skip = this.t('story.skip');
    return this.openModal(
      { ...opts, secondary: opts.secondary ?? (skip === 'story.skip' ? 'Skip' : skip) }, true);
  }
  private openModal(
    opts: { icon: string; title: string; body: string; primary: string; secondary?: string },
    isStory: boolean,
  ): Promise<boolean> {
    this.modalIsStory = isStory;
    $('modal-ico').textContent = opts.icon;
    $('modal-title').textContent = opts.title;
    $('modal-body').textContent = opts.body;
    $('modal-primary').textContent = opts.primary;
    const sec = $('modal-secondary');
    sec.textContent = opts.secondary ?? '';
    sec.style.display = opts.secondary ? '' : 'none';
    $('modal-overlay').classList.add('on');
    return new Promise((resolve) => { this.modalResolve = resolve; });
  }
  /** 专精二选一 / 天赋三选一：点卡即选，无取消（选完才能继续）。 */
  async showChoices(opts: { icon: string; title: string; body: string; options: ChoiceOption[] }): Promise<string> {
    // 二选一优先：故事弹窗已改停手后才弹（见 openStoryModal），不会抢在选择卡前面；
    // 这里只等已打开的弹窗关掉，不叠弹窗
    await new Promise((r) => setTimeout(r, 750));
    while (document.querySelector('#modal-overlay.on'))
      await new Promise((r) => setTimeout(r, 400));
    $('choice-ico').textContent = opts.icon;
    $('choice-title').textContent = opts.title;
    $('choice-body').textContent = opts.body;
    const wrap = $('choice-cards');
    wrap.innerHTML = '';
    return new Promise((resolve) => {
      let picked = false;
      for (const o of opts.options) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'choice-card';
        card.dataset.choiceId = o.id;
        card.innerHTML = `<div class="c-ico">${o.icon}</div>`
          + (o.tag ? `<div class="c-tag">${o.tag}</div>` : '')
          + `<h3></h3><p></p><div class="c-tap"></div>`;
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
          setTimeout(() => { $('choice-overlay').classList.remove('on'); resolve(o.id); }, 380);
        };
        card.addEventListener('pointerdown', pick); // 按下即选，不等 click（防点两次没反应）
        card.addEventListener('click', pick); // 键盘 Enter 等无 pointerdown 的路径
        wrap.append(card);
      }
      $('choice-overlay').classList.add('on');
    });
  }
  private closeModal(primary: boolean): void {
    $('modal-overlay').classList.remove('on');
    this.modalIsStory = false;
    this.modalResolve?.(primary);
    this.modalResolve = null;
  }
}
