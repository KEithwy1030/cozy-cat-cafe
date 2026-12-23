// DOM HUD：顶部计数器、站点商店、升级/成就/声望/设置页签、事件横幅、
// 弹窗（离线/故事/声望确认）、飘字与金币飞向计数器。文案全走 t(key)。
import { ASSET_PATHS, STATION_VISUAL } from '../assets';
import type { GameView } from './simAdapter';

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
}

export function fmt(n: number): string {
  if (!Number.isFinite(n)) return '∞';
  const units = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx'];
  let u = 0;
  while (Math.abs(n) >= 1000 && u < units.length - 1) { n /= 1000; u++; }
  const s = u === 0 ? String(Math.floor(n)) : n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2);
  return s + units[u];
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

export class Hud {
  private stationEls = new Map<string, { root: HTMLElement; meta: HTMLElement; buy: HTMLButtonElement; hire: HTMLButtonElement; name: HTMLElement; desc: HTMLElement }>();
  private toastTimer = 0;
  private modalResolve: ((primary: boolean) => void) | null = null;

  constructor(private t: TFn, private cb: HudCallbacks) {
    this.buildTabs();
    $('boost-double').addEventListener('click', () => cb.onBoost('double'));
    $('boost-instant').addEventListener('click', () => cb.onBoost('instant'));
    $('modal-primary').addEventListener('click', () => this.closeModal(true));
    $('modal-secondary').addEventListener('click', () => this.closeModal(false));
    this.refreshStaticText();
  }

  refreshStaticText(): void {
    const t = this.t;
    $('title').textContent = `🐱 ${t('game.title')}`;
    $('tap-hint').textContent = t('hud.tapHint');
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
    $('rate').textContent = t('hud.perSecond', { n: fmt(v.perSecond) });
    $('stars').textContent = fmt(v.stars);
    const dbl = $('boost-double') as HTMLButtonElement;
    if (v.boostLeftSec > 0) { dbl.disabled = true; dbl.textContent = t('boost.active', { n: fmtTime(v.boostLeftSec) }); }
    else if (dbl.disabled) { dbl.disabled = false; dbl.textContent = t('boost.double'); }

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
        ? `${t('shop.level', { n: s.level })} · ${t('shop.output', { n: fmt(s.output) })}`
          + (s.specNameKey ? ` · ⭐ ${t(s.specNameKey)}` : s.specPending ? ` · ✨ ${t('spec.ready')}` : '')
        : t('shop.locked');
      els.buy.textContent = `🪙 ${fmt(s.cost)}`;
      els.buy.disabled = !s.unlocked || v.coins < s.cost;
      if (s.manager) {
        els.hire.textContent = t('shop.managed');
        els.hire.className = 'hire-btn done'; els.hire.disabled = true;
      } else {
        els.hire.textContent = `🐾 ${t('shop.hire')} · ${fmt(s.managerCost)}`;
        els.hire.className = 'hire-btn';
        els.hire.disabled = s.level === 0 || v.coins < s.managerCost;
      }
    }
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
    for (const u of v.upgrades) {
      const card = document.createElement('div');
      card.className = 'card';
      const nm = t(u.nameKey); const ds = t(u.descKey);
      card.innerHTML = `<h3>${nm === u.nameKey ? u.fallbackName : nm}</h3><p>${ds === u.descKey ? '' : ds}</p>`;
      const btn = document.createElement('button');
      btn.className = 'big-btn';
      btn.textContent = u.owned ? `✓ ${t('upgrade.owned')}` : `🪙 ${fmt(u.cost)}`;
      btn.disabled = u.owned || v.coins < u.cost;
      btn.addEventListener('click', () => this.cb.onUpgrade(u.id));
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

  // ---------- 反馈 ----------
  floater(x: number, y: number, text: string, big = false): void {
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
  setEventTimer(text: string): void { const el = document.getElementById('event-timer'); if (el) el.textContent = text; }
  hideBanner(): void { $('banner').classList.remove('on'); }

  modal(opts: { icon: string; title: string; body: string; primary: string; secondary?: string }): Promise<boolean> {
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
  showChoices(opts: { icon: string; title: string; body: string; options: ChoiceOption[] }): Promise<string> {
    $('choice-ico').textContent = opts.icon;
    $('choice-title').textContent = opts.title;
    $('choice-body').textContent = opts.body;
    const wrap = $('choice-cards');
    wrap.innerHTML = '';
    return new Promise((resolve) => {
      for (const o of opts.options) {
        const card = document.createElement('button');
        card.className = 'choice-card';
        card.dataset.choiceId = o.id;
        card.innerHTML = `<div class="c-ico">${o.icon}</div>`
          + (o.tag ? `<div class="c-tag">${o.tag}</div>` : '')
          + `<h3></h3><p></p>`;
        card.querySelector('h3')!.textContent = o.name;
        card.querySelector('p')!.textContent = o.desc;
        card.addEventListener('click', () => {
          $('choice-overlay').classList.remove('on');
          resolve(o.id);
        });
        wrap.append(card);
      }
      $('choice-overlay').classList.add('on');
    });
  }
  private closeModal(primary: boolean): void {
    $('modal-overlay').classList.remove('on');
    this.modalResolve?.(primary);
    this.modalResolve = null;
  }
}
