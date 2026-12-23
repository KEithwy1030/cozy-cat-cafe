// 咖啡馆场景层（Phaser）：顾客进店排队等餐（点顾客才全额出钱，金色顾客×10）、
// 猫店长/店员猫端盘走动、combo 计数与 mini Rush、站点运转、粒子（有预算）。
// 点按判定：pointerdown 捕获阶段先判点中谁，写 verdict 给经济结算（assets.ts），
// 主流程随后 click() 消费判定；场景再收到 tap 事件做演出。素材缺失走占位纹理。
import Phaser from 'phaser';
import {
  ASSET_PATHS, CAT_FALLBACK_COLORS, GUEST_BUBBLES, STATION_IDS, STATION_VISUAL,
} from '../assets';
import { TAP_RULES, setTapVerdict } from '../sim/economy';
import { fx, type FxEvent } from './bridge';

const W = 960, H = 720;
// 排队位（脚底坐标）：队首靠右柜台，队尾向左下斜排，门口在左侧。
const SLOTS = [
  { x: 740, y: 604 }, { x: 606, y: 616 }, { x: 472, y: 628 }, { x: 338, y: 640 }, { x: 204, y: 652 },
];
const GUEST_TINTS = [0xffffff, 0xf6d8c3, 0xd8e6f6, 0xe6d8f6, 0xd8f6e0, 0xf6e3b4];
const SCARVES = [0xb5524a, 0x5f9e6e, 0x4a7ab5, 0xe8a34c, 0x9b5fb5, 0xd97b9b];
const COIN_TARGET = { x: 300, y: 34 }; // 飞向顶部计数器方向

interface Guest {
  id: number; golden: boolean; state: 'enter' | 'wait' | 'leave';
  c: Phaser.GameObjects.Container; img: Phaser.GameObjects.Image;
  bubble: Phaser.GameObjects.Container; bubbleTxt: Phaser.GameObjects.Text;
  ring: Phaser.GameObjects.Graphics;
}
interface StaffCat {
  c: Phaser.GameObjects.Container; img: Phaser.GameObjects.Image;
  stationIdx: number; gen: number;
}

export class CafeScene extends Phaser.Scene {
  private staff: StaffCat[] = [];
  private stationSprites = new Map<string, Phaser.GameObjects.Container>();
  private owned = new Set<string>();
  private managers = new Set<string>();
  private rushOverlay!: Phaser.GameObjects.Rectangle;
  private miniRushOverlay!: Phaser.GameObjects.Rectangle;
  private owner!: Phaser.GameObjects.Container;
  private ownerImg!: Phaser.GameObjects.Image;
  private coinEmitter!: Phaser.GameObjects.Particles.ParticleEmitter;
  private sparkEmitter!: Phaser.GameObjects.Particles.ParticleEmitter;
  private offFx: (() => void) | null = null;

  private queue: Guest[] = [];
  private spawned = 0;
  private served = 0;
  private guestSeq = 0;
  private pendingTap: { guest: Guest | null; x: number; y: number; at: number } | null = null;
  private hint!: Phaser.GameObjects.Text;
  private comboTxt!: Phaser.GameObjects.Text;
  private comboBar!: Phaser.GameObjects.Graphics;
  private chain = 0;
  private chainShown = false;
  private miniRushUntil = 0;
  private coinPool: Phaser.GameObjects.Image[] = [];
  private floaterPool: Phaser.GameObjects.Text[] = [];
  private onPointerDown = (e: PointerEvent): void => this.judgeTap(e);

  constructor() { super('cafe'); }

  preload(): void {
    this.load.image('bg', ASSET_PATHS.bg);
    this.load.image('cat-owner', ASSET_PATHS.catOwner);
    for (let i = 1; i <= 4; i++) this.load.image(`cat-manager-${i}`, ASSET_PATHS.catManager(i - 1));
    for (const id of STATION_IDS) this.load.image(`station-${id}`, ASSET_PATHS.station(id));
    this.load.image('icon-coin', ASSET_PATHS.coin);
    this.load.image('icon-star', ASSET_PATHS.star);
    this.load.on('loaderror', () => { /* 缺图走占位生成 */ });
  }

  create(): void {
    this.makeFallbackTextures();
    if (this.textures.exists('bg') && this.textures.get('bg').key !== '__MISSING') {
      const bg = this.add.image(W / 2, H / 2, 'bg');
      bg.setScale(Math.max(W / bg.width, H / bg.height));
    } else {
      this.add.image(W / 2, H / 2, 'bg-fallback');
    }
    this.rushOverlay = this.add.rectangle(W / 2, H / 2, W, H, 0xffb347, 0).setDepth(40);
    this.miniRushOverlay = this.add.rectangle(W / 2, H / 2, W, H, 0xff8c42, 0).setDepth(41);

    // 环境浮尘（低频，粒子预算内）
    this.add.particles(0, 0, 'spark', {
      x: { min: 60, max: W - 60 }, y: { min: H * 0.5, max: H * 0.78 },
      lifespan: { min: 1800, max: 3200 }, speedY: { min: -26, max: -12 },
      speedX: { min: -8, max: 8 }, scale: { start: 0.45, end: 0 },
      alpha: { start: 0.5, end: 0 }, frequency: 420, blendMode: 'ADD',
    }).setDepth(30);
    const coinKey = this.textures.exists('icon-coin') && this.textures.get('icon-coin').key !== '__MISSING'
      ? 'icon-coin' : 'coin-fallback';
    this.coinEmitter = this.add.particles(0, 0, coinKey, {
      lifespan: { min: 420, max: 780 }, speed: { min: 90, max: 240 },
      gravityY: 420, scale: { start: 0.5, end: 0.18 }, emitting: false,
    }).setDepth(52);
    this.sparkEmitter = this.add.particles(0, 0, 'spark', {
      lifespan: { min: 500, max: 1000 }, speed: { min: 24, max: 80 },
      scale: { start: 0.7, end: 0 }, alpha: { start: 0.9, end: 0 },
      emitting: false, blendMode: 'ADD',
    }).setDepth(51);

    this.makeOwner();
    this.layoutStations();

    // combo 显示（左上，字号/颜色随链长膨胀）
    this.comboTxt = this.add.text(26, 20, '', {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '30px',
      color: '#fff3d6', stroke: '#8a5a3b', strokeThickness: 5,
    }).setDepth(62).setAlpha(0);
    this.comboBar = this.add.graphics().setDepth(61);
    this.hint = this.add.text(SLOTS[0].x, SLOTS[0].y - 245, '👇', { fontSize: '44px' })
      .setOrigin(0.5).setDepth(63);
    this.tweens.add({ targets: this.hint, y: this.hint.y + 16, duration: 420, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });

    // 顾客进店：先来 3 位，之后保持队列有位就补（Rush 时补得更快）
    for (let i = 0; i < 4; i++) this.time.delayedCall(i * 300, () => this.spawnGuest());
    this.time.addEvent({
      delay: 300, loop: true,
      callback: () => { if (this.queue.length < SLOTS.length) this.spawnGuest(); },
    });
    // 站点运转闪光（已购站点轮流冒蒸汽/闪光，一次 2 粒）
    this.time.addEvent({
      delay: 850, loop: true,
      callback: () => {
        const ids = [...this.owned];
        if (!ids.length) return;
        const c = this.stationSprites.get(ids[Math.floor(Math.random() * ids.length)]);
        if (c) this.sparkEmitter.explode(2, c.x, c.y - 46);
      },
    });

    document.addEventListener('pointerdown', this.onPointerDown, true);
    this.offFx = fx.on((e) => this.onFx(e));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.offFx?.();
      document.removeEventListener('pointerdown', this.onPointerDown, true);
    });
    fx.emit({ type: 'sync', owned: [], managers: [] });
  }

  update(_time: number, deltaMs: number): void {
    // combo 链衰减与经济同一公式，显示不撒谎
    if (this.chain > 0) {
      const dt = Math.min(0.1, deltaMs / 1000);
      const before = this.chain;
      this.chain = Math.max(0, this.chain - dt * (TAP_RULES.comboDecayBase + this.chain * TAP_RULES.comboDecayRate));
      if (before >= 5 && this.chain < 1) this.breakCombo();
      this.drawCombo();
    }
  }

  // ---------- 点按判定（捕获阶段，先于主流程 click 结算） ----------
  private judgeTap(e: PointerEvent): void {
    const target = e.target as HTMLElement | null;
    if (!target || target.id !== 'tap-zone') return;
    const rect = this.game.canvas.getBoundingClientRect();
    if (!rect.width) return;
    const x = (e.clientX - rect.left) / rect.width * W;
    const y = (e.clientY - rect.top) / rect.height * H;
    let best: Guest | null = null; let bestD = Infinity;
    for (const g of this.queue) {
      if (g.state === 'leave') continue;
      const d = Math.hypot(g.c.x - x, (g.c.y - 84) - y);
      if (d < (g.golden ? 124 : 108) && d < bestD) { best = g; bestD = d; }
    }
    setTapVerdict({ hit: best !== null, golden: best?.golden ?? false, at: Date.now() });
    this.pendingTap = { guest: best, x, y, at: Date.now() };
  }

  // ---------- 顾客 ----------
  private spawnGuest(): void {
    if (this.queue.length >= SLOTS.length) return;
    this.spawned += 1;
    const n = this.spawned;
    const golden = n === TAP_RULES.goldenFirstAt
      || (n > TAP_RULES.goldenFirstAt && (n - TAP_RULES.goldenFirstAt) % TAP_RULES.goldenEvery === 0);
    const slotIdx = this.queue.length;
    const slot = SLOTS[slotIdx];
    const c = this.add.container(-70, slot.y + 14).setDepth(20 + slotIdx);
    const shadow = this.add.ellipse(0, 2, 92, 20, 0x5a3a20, 0.28);
    const ring = this.add.graphics();
    const img = this.add.image(0, -84, this.catKey(`cat-manager-${(n % 4) + 1}`, n));
    this.fitHeight(img, golden ? 182 : 168);
    img.setTint(golden ? 0xffd75d : GUEST_TINTS[n % GUEST_TINTS.length]);
    const scarf = this.add.graphics();
    scarf.fillStyle(golden ? 0xf5c542 : SCARVES[n % SCARVES.length], 1);
    scarf.fillRoundedRect(-28, -106, 56, 14, 7);
    const bubble = this.add.container(52, -192);
    const bg = this.add.graphics();
    bg.fillStyle(0xffffff, 0.95); bg.fillRoundedRect(-27, -25, 54, 46, 15);
    bg.fillTriangle(-6, 20, 8, 20, 0, 34);
    const bubbleTxt = this.add.text(0, -3, golden ? '👑' : Phaser.Utils.Array.GetRandom(GUEST_BUBBLES),
      { fontSize: '27px' }).setOrigin(0.5);
    bubble.add([bg, bubbleTxt]);
    c.add([shadow, ring, img, scarf, bubble]);
    const guest: Guest = { id: ++this.guestSeq, golden, state: 'enter', c, img, bubble, bubbleTxt, ring };
    this.queue.push(guest);
    // 待机浮动 + 气泡呼吸（程序动画，不吃素材）
    this.tweens.add({ targets: img, y: -92, duration: 620 + (n % 5) * 70, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    this.tweens.add({ targets: bubble, scale: 1.12, duration: 560, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    if (golden) {
      this.floater(slot.x, slot.y - 230, '✨ GOLDEN ×10 ✨', 34, '#ffd75d');
      const sparkle = this.time.addEvent({
        delay: 380, loop: true,
        callback: () => {
          if (guest.state === 'leave') { sparkle.remove(); return; }
          this.sparkEmitter.explode(2, guest.c.x + Phaser.Math.Between(-34, 34), guest.c.y - 110);
        },
      });
    }
    this.walkGuestTo(guest, slot);
    this.refreshRings();
  }

  private walkGuestTo(g: Guest, slot: { x: number; y: number }): void {
    const dist = Math.abs(slot.x - g.c.x);
    g.img.setFlipX(slot.x < g.c.x);
    this.tweens.killTweensOf(g.c);
    // 走动颠簸：容器小跳 + 身体倾斜
    const bob = this.tweens.add({
      targets: g.c, y: slot.y - 9, duration: 150, yoyo: true, repeat: -1, ease: 'Sine.easeInOut',
    });
    this.tweens.add({
      targets: g.c, x: slot.x, duration: Math.max(260, dist * 1.55), ease: 'Sine.easeOut',
      onComplete: () => {
        bob.stop(); g.c.y = slot.y;
        if (g.state === 'enter') g.state = 'wait';
      },
    });
  }

  private assignSlots(): void {
    this.queue.forEach((g, i) => {
      g.c.setDepth(20 + i);
      if (g.state !== 'leave') this.walkGuestTo(g, SLOTS[i]);
    });
    this.refreshRings();
    if (this.served === 0 && this.queue[0]) this.hint.setX(this.queue[0].c.x);
  }

  private refreshRings(): void {
    // 队首脚下脉冲圈 = “点我”目标提示；金色顾客金圈
    this.queue.forEach((g, i) => {
      g.ring.clear();
      if (i === 0 || g.golden) {
        g.ring.lineStyle(5, g.golden ? 0xf5c542 : 0xffffff, 0.95);
        g.ring.strokeEllipse(0, 2, 104, 26);
        this.tweens.killTweensOf(g.ring);
        this.tweens.add({ targets: g.ring, alpha: 0.35, scale: 1.14, duration: 480, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
      } else {
        this.tweens.killTweensOf(g.ring);
        g.ring.setAlpha(1).setScale(1);
      }
    });
  }

  private serveGuest(g: Guest): void {
    const idx = this.queue.indexOf(g);
    if (idx < 0 || g.state === 'leave') return;
    this.queue.splice(idx, 1);
    g.state = 'leave';
    this.served += 1;
    if (this.served === 1) this.tweens.add({ targets: this.hint, alpha: 0, duration: 300 });
    const { x, y } = g.c;
    g.bubbleTxt.setText('💛');
    this.coinEmitter.explode(g.golden ? 16 : 6, x, y - 96);
    this.flyCoins(x, y - 96, g.golden ? 7 : 3);
    if (g.golden) this.floater(x, y - 205, '✨ ×10 ✨', 46, '#ffd75d');
    this.ownerWave();
    this.staffDash(x);
    // 满意离开：开心跳一下，走向右侧出口
    this.tweens.killTweensOf(g.c);
    this.tweens.add({ targets: g.c, y: y - 30, duration: 170, yoyo: true, ease: 'Quad.easeOut' });
    this.tweens.add({
      targets: g.c, x: W + 90, duration: 950, delay: 190, ease: 'Sine.easeIn',
      onComplete: () => g.c.destroy(),
    });
    this.assignSlots();
    // 补位：Rush 中更快
    const refill = this.time.now < this.miniRushUntil ? 60 : 130;
    this.time.delayedCall(refill, () => this.spawnGuest());
  }

  private missFeedback(x: number, y: number): void {
    // 点柜台/猫/空处：有反馈（猫爪、店长挤压），但收益低、断链——引导点顾客
    this.sparkEmitter.explode(3, x, y);
    this.floater(x, y - 26, '🐾', 26, '#e8dcc8');
    this.ownerWave();
    const front = this.queue[0];
    if (front) {
      this.tweens.add({ targets: front.c, scale: 1.1, duration: 130, yoyo: true, ease: 'Back.easeOut' });
      if (this.served > 0) { // 提醒箭头短暂回来指队首
        this.hint.setPosition(front.c.x, front.c.y - 245).setAlpha(1);
        this.time.delayedCall(1400, () => { if (this.served > 0) this.hint.setAlpha(0); });
      }
    }
  }

  // ---------- combo ----------
  private bumpCombo(hit: boolean): void {
    const prev = this.chain;
    this.chain = hit ? this.chain + 1 : Math.max(0, this.chain - 2);
    if (hit && Math.floor(prev / TAP_RULES.comboRushAt) < Math.floor(this.chain / TAP_RULES.comboRushAt)) {
      this.startMiniRush();
    } else if (hit && Math.floor(this.chain) > 0 && Math.floor(this.chain) % 10 === 0
      && Math.floor(prev) % 10 !== 0) {
      this.floater(W / 2, 150, `🔥 ${Math.floor(this.chain)} COMBO!`, 40, '#ffb347');
    }
    if (!hit && prev >= 5) {
      this.comboTxt.setColor('#ff9d8a');
      this.time.delayedCall(350, () => this.drawCombo(true));
    }
    this.drawCombo(true);
    if (hit) this.tweens.add({ targets: this.comboTxt, scale: 1.18, duration: 90, yoyo: true, ease: 'Quad.easeOut' });
  }

  private drawCombo(force = false): void {
    const n = Math.floor(this.chain);
    if (n < 2) {
      if (this.chainShown) { this.chainShown = false; this.comboTxt.setAlpha(0); this.comboBar.clear(); }
      return;
    }
    this.chainShown = true;
    const pct = Math.round(Math.min(this.chain, TAP_RULES.comboCapChain) * TAP_RULES.comboPerChain * 100);
    const size = Math.round(27 + Math.min(this.chain, TAP_RULES.comboCapChain) * 0.75);
    const color = this.chain >= 25 ? '#ffd75d' : this.chain >= 12 ? '#ffb347' : '#fff3d6';
    if (force || this.comboTxt.text !== `🔥 ${n} COMBO +${pct}%`) {
      this.comboTxt.setText(`🔥 ${n} COMBO +${pct}%`).setFontSize(size).setColor(color).setAlpha(1);
    }
    // 链条进度条：满 25 触发 Rush
    const w = 190 * Math.min(1, this.chain / TAP_RULES.comboRushAt);
    this.comboBar.clear();
    this.comboBar.fillStyle(0x5a3a20, 0.45); this.comboBar.fillRoundedRect(28, 20 + size + 12, 190, 10, 5);
    this.comboBar.fillStyle(this.chain >= 25 ? 0xffd75d : 0xff8c42, 0.95);
    this.comboBar.fillRoundedRect(28, 20 + size + 12, Math.max(10, w), 10, 5);
  }

  private breakCombo(): void {
    this.floater(120, 110, 'combo 💨', 24, '#d8c8b0');
    this.tweens.add({ targets: this.comboTxt, alpha: 0, y: 34, duration: 420,
      onComplete: () => { this.comboTxt.setY(20); this.chainShown = false; this.comboBar.clear(); } });
  }

  private startMiniRush(): void {
    this.miniRushUntil = this.time.now + TAP_RULES.comboRushSec * 1000;
    this.tweens.add({ targets: this.miniRushOverlay, alpha: 0.2, duration: 350 });
    this.time.delayedCall(TAP_RULES.comboRushSec * 1000,
      () => this.tweens.add({ targets: this.miniRushOverlay, alpha: 0, duration: 700 }));
    const banner = this.add.text(W / 2, H * 0.34, '🔥 RUSH ×3 🔥', {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '64px',
      color: '#ffd75d', stroke: '#8a3b1a', strokeThickness: 8,
    }).setOrigin(0.5).setDepth(66).setScale(0.3).setAlpha(0);
    this.tweens.add({ targets: banner, scale: 1, alpha: 1, duration: 320, ease: 'Back.easeOut' });
    this.tweens.add({ targets: banner, alpha: 0, y: H * 0.3, delay: 1500, duration: 500,
      onComplete: () => banner.destroy() });
    this.queue.forEach((g) => this.tweens.add(
      { targets: g.bubble, scale: 1.35, duration: 160, yoyo: true }));
  }

  // ---------- 猫（店长 + 店员）：端盘、走动、尾巴、眨眼、挤压拉伸 ----------
  private makeCatContainer(key: string, idx: number, height: number, trayEmoji: string):
    { c: Phaser.GameObjects.Container; img: Phaser.GameObjects.Image } {
    const c = this.add.container(0, 0);
    const shadow = this.add.ellipse(0, 2, height * 0.62, 18, 0x5a3a20, 0.25);
    // 尾巴：身后弧线，摆动
    const tail = this.add.graphics();
    tail.lineStyle(11, 0xd98a4a, 1);
    tail.beginPath(); tail.arc(height * 0.3, -height * 0.34, height * 0.24, 0.4, 2.2, false); tail.strokePath();
    tail.setPosition(-height * 0.3, height * 0.34);
    this.tweens.add({ targets: tail, rotation: 0.28, duration: 520, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    const img = this.add.image(0, -height / 2, this.catKey(key, idx));
    this.fitHeight(img, height);
    // 托盘 + 杯子，端在身前，反相小颠
    const tray = this.add.container(height * 0.3, -height * 0.42);
    const plate = this.add.ellipse(0, 8, 64, 14, 0xc9c9c9, 1).setStrokeStyle(2, 0x8a8a8a);
    const cup = this.add.text(0, -8, trayEmoji, { fontSize: '30px' }).setOrigin(0.5);
    tray.add([plate, cup]);
    this.tweens.add({ targets: tray, y: tray.y - 5, rotation: 0.06, duration: 380, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    c.add([shadow, tail, img, tray]);
    // 眨眼（快速挤压）+ 呼吸
    const baseY = img.scaleY;
    this.tweens.add({ targets: img, scaleY: baseY * 1.03, duration: 1350, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    const blink = () => {
      if (!img.active) return;
      this.tweens.add({ targets: img, scaleY: baseY * 0.9, duration: 70, yoyo: true });
      this.time.delayedCall(Phaser.Math.Between(2400, 4800), blink);
    };
    this.time.delayedCall(Phaser.Math.Between(900, 3000), blink);
    return { c, img };
  }

  private makeOwner(): void {
    const { c, img } = this.makeCatContainer('cat-owner', 0, 198, '☕');
    c.setPosition(W * 0.6, H * 0.76).setDepth(19);
    this.owner = c; this.ownerImg = img;
    const stroll = () => {
      if (!c.active) return;
      const nx = Phaser.Math.Between(W * 0.52, W * 0.68);
      img.setFlipX(nx < c.x);
      this.tweens.add({
        targets: c, x: nx, duration: Math.abs(nx - c.x) * 11 + 700, ease: 'Sine.easeInOut',
        onComplete: () => this.time.delayedCall(Phaser.Math.Between(1200, 3000), stroll),
      });
      this.tweens.add({ targets: c, y: c.y - 6, duration: 170, yoyo: true, repeat: 4, ease: 'Sine.easeInOut' });
    };
    this.time.delayedCall(1400, stroll);
  }

  private ownerWave(): void {
    const s = this.ownerImg.scaleX;
    this.tweens.add({ targets: this.ownerImg, scaleX: s * 1.1, rotation: 0.07, duration: 95, yoyo: true });
    this.tweens.add({ targets: this.owner, y: this.owner.y - 12, duration: 130, yoyo: true, ease: 'Quad.easeOut' });
  }

  private layoutCats(): void {
    const want = STATION_IDS.filter((id) => this.managers.has(id));
    while (this.staff.length < want.length) {
      const i = this.staff.length;
      const { c, img } = this.makeCatContainer(`cat-manager-${(i % 4) + 1}`, i + 1, 122, ['🥛', '☕', '🥐', '🍰'][i % 4]);
      c.setPosition(-70, 616).setDepth(18);
      const cat: StaffCat = { c, img, stationIdx: STATION_IDS.indexOf(want[i]), gen: 0 };
      this.staff.push(cat);
      this.staffWalk(cat, W * (0.16 + i * 0.1), 616, () => this.staffLoop(cat));
    }
    while (this.staff.length > want.length) {
      const cat = this.staff.pop()!;
      cat.gen += 1; cat.c.destroy();
    }
    this.staff.forEach((cat, i) => { cat.stationIdx = STATION_IDS.indexOf(want[i]); });
  }

  private staffWalk(cat: StaffCat, x: number, y: number, done?: () => void): void {
    const gen = ++cat.gen;
    cat.img.setFlipX(x < cat.c.x);
    this.tweens.killTweensOf(cat.c);
    const bob = this.tweens.add({ targets: cat.c, y: y - 8, duration: 145, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    this.tweens.add({
      targets: cat.c, x, duration: Math.max(380, Math.abs(x - cat.c.x) * 3.4), ease: 'Sine.easeInOut',
      onComplete: () => { bob.stop(); cat.c.y = y; if (cat.gen === gen) done?.(); },
    });
  }

  private staffLoop(cat: StaffCat): void {
    if (!cat.c.active) return;
    // 在自家站点 ↔ 队首顾客之间端盘往返，站点运转看得见
    const stationX = W * (0.1 + cat.stationIdx * 0.114);
    const stops = [stationX, SLOTS[0].x - 70, stationX, W * 0.5];
    const next = stops[Math.floor(Math.random() * stops.length)];
    this.staffWalk(cat, next, 616, () => {
      // 到站停顿：托盘上举（上菜）
      this.tweens.add({ targets: cat.c, scale: 1.07, duration: 200, yoyo: true });
      this.sparkEmitter.explode(2, cat.c.x, cat.c.y - 96);
      this.time.delayedCall(Phaser.Math.Between(650, 1700), () => this.staffLoop(cat));
    });
  }

  private staffDash(x: number): void {
    if (!this.staff.length) return;
    const cat = this.staff.reduce((a, b) => (Math.abs(b.c.x - x) < Math.abs(a.c.x - x) ? b : a));
    this.staffWalk(cat, Phaser.Math.Clamp(x - 64, 70, W - 70), 616,
      () => this.time.delayedCall(320, () => this.staffLoop(cat)));
  }

  // ---------- 演出小件（池化，限量） ----------
  private flyCoins(x: number, y: number, n: number): void {
    const key = this.textures.exists('icon-coin') && this.textures.get('icon-coin').key !== '__MISSING'
      ? 'icon-coin' : 'coin-fallback';
    for (let i = 0; i < n; i++) {
      let coin = this.coinPool.find((c) => !c.visible);
      if (!coin) {
        if (this.coinPool.length >= 24) return;
        coin = this.add.image(0, 0, key).setDepth(64);
        this.coinPool.push(coin);
      }
      const c = coin;
      c.setPosition(x + Phaser.Math.Between(-18, 18), y).setVisible(true).setAlpha(1).setScale(0.62);
      this.tweens.add({
        targets: c, x: COIN_TARGET.x, y: COIN_TARGET.y, scale: 0.3,
        duration: 560 + i * 70, delay: i * 45, ease: 'Cubic.easeIn',
        onComplete: () => c.setVisible(false),
      });
    }
  }

  private floater(x: number, y: number, text: string, size: number, color: string): void {
    let t = this.floaterPool.find((f) => !f.visible);
    if (!t) {
      if (this.floaterPool.length >= 12) return;
      t = this.add.text(0, 0, '', {
        fontFamily: 'Georgia, serif', fontStyle: 'bold',
        stroke: '#8a5a3b', strokeThickness: 5,
      }).setOrigin(0.5).setDepth(65);
      this.floaterPool.push(t);
    }
    const f = t;
    this.tweens.killTweensOf(f);
    f.setPosition(x, y).setText(text).setFontSize(size).setColor(color)
      .setVisible(true).setAlpha(1).setScale(0.5);
    this.tweens.add({ targets: f, scale: 1.12, duration: 160, ease: 'Back.easeOut' });
    this.tweens.add({
      targets: f, y: y - 74, alpha: 0, duration: 950, delay: 180, ease: 'Sine.easeOut',
      onComplete: () => f.setVisible(false),
    });
  }

  // ---------- 站点 ----------
  private layoutStations(): void {
    STATION_IDS.forEach((id, i) => {
      let c = this.stationSprites.get(id);
      const x = W * (0.1 + i * 0.114), y = H * 0.9;
      if (!c) {
        const key = this.textures.exists(`station-${id}`) && this.textures.get(`station-${id}`).key !== '__MISSING'
          ? `station-${id}` : `station-fallback-${id}`;
        const img = this.add.image(0, 0, key);
        this.fitHeight(img, 86);
        c = this.add.container(x, y, [img]).setDepth(15);
        this.stationSprites.set(id, c);
        this.tweens.add({ targets: img, y: -6, duration: 1200 + i * 130, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
      }
      const has = this.owned.has(id);
      c.setAlpha(has ? 1 : 0.28).setScale(has ? 1 : 0.72);
    });
    this.layoutCats();
  }

  private onFx(e: FxEvent): void {
    switch (e.type) {
      case 'tap': {
        const p = this.pendingTap && Date.now() - this.pendingTap.at < 600 ? this.pendingTap : null;
        this.pendingTap = null;
        const x = p ? p.x : e.x * W;
        const y = p ? p.y : e.y * H;
        if (p?.guest && this.queue.includes(p.guest)) {
          this.bumpCombo(true);
          this.serveGuest(p.guest);
        } else {
          this.bumpCombo(false);
          this.missFeedback(x, y);
        }
        break;
      }
      case 'buy': {
        const c = this.stationSprites.get(e.stationId);
        if (c) {
          this.tweens.add({ targets: c, scale: 1.45, duration: 160, yoyo: true, ease: 'Back.easeOut' });
          this.coinEmitter.explode(12, c.x, c.y - 30);
        }
        break;
      }
      case 'hire': this.coinEmitter.explode(16, W * 0.2, H * 0.7); break;
      case 'rush':
        this.tweens.add({ targets: this.rushOverlay, alpha: e.on ? 0.22 : 0, duration: 600 });
        if (e.on) {
          this.queue.forEach((g) => this.tweens.add(
            { targets: g.bubble, scale: 1.35, duration: 160, yoyo: true }));
          this.spawnGuest();
        }
        break;
      case 'prestige': {
        const key = this.textures.exists('icon-star') && this.textures.get('icon-star').key !== '__MISSING' ? 'icon-star' : 'star-fallback';
        this.add.particles(0, 0, key, {
          x: { min: 0, max: W }, y: -20, lifespan: 2600, speedY: { min: 140, max: 300 },
          speedX: { min: -40, max: 40 }, rotate: { min: 0, max: 360 },
          scale: { start: 0.9, end: 0.4 }, quantity: 3, frequency: 60, stopAfter: 90,
        }).setDepth(60);
        break;
      }
      case 'milestone': {
        const flash = this.add.rectangle(W / 2, H / 2, W, H, 0xfff3c4, 0.5).setDepth(55);
        this.tweens.add({ targets: flash, alpha: 0, duration: 700, onComplete: () => flash.destroy() });
        this.coinEmitter.explode(22, W / 2, H * 0.45);
        break;
      }
      case 'sync':
        if (e.owned.length || e.managers.length) {
          this.owned = new Set(e.owned); this.managers = new Set(e.managers);
          this.layoutStations();
        }
        break;
    }
  }

  // ---------- 占位纹理（缺图不崩） ----------
  private catKey(want: string, idx: number): string {
    return this.textures.exists(want) && this.textures.get(want).key !== '__MISSING'
      ? want : `cat-fallback-${idx % CAT_FALLBACK_COLORS.length}`;
  }
  private fitHeight(img: Phaser.GameObjects.Image, h: number): void {
    if (img.height > 0) img.setScale(h / img.height);
  }
  private makeFallbackTextures(): void {
    const mk = (key: string, w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) => {
      if (this.textures.exists(key)) return;
      const tex = this.textures.createCanvas(key, w, h);
      if (!tex) return;
      draw(tex.getContext());
      tex.refresh();
    };
    mk('spark', 24, 24, (g) => {
      const grad = g.createRadialGradient(12, 12, 0, 12, 12, 12);
      grad.addColorStop(0, 'rgba(255,240,200,1)'); grad.addColorStop(1, 'rgba(255,240,200,0)');
      g.fillStyle = grad; g.fillRect(0, 0, 24, 24);
    });
    mk('coin-fallback', 40, 40, (g) => {
      g.fillStyle = '#f5c542'; g.beginPath(); g.arc(20, 20, 17, 0, 7); g.fill();
      g.strokeStyle = '#c9931a'; g.lineWidth = 3; g.stroke();
      g.fillStyle = '#c9931a'; g.font = 'bold 20px sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('¢', 20, 21);
    });
    mk('star-fallback', 40, 40, (g) => {
      g.fillStyle = '#ffd75d'; g.font = '34px sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('★', 20, 22);
    });
    CAT_FALLBACK_COLORS.forEach((color, i) => {
      mk(`cat-fallback-${i}`, 200, 200, (g) => this.drawCat(g, `#${color.toString(16).padStart(6, '0')}`));
    });
    for (const id of STATION_IDS) {
      mk(`station-fallback-${id}`, 140, 140, (g) => {
        g.fillStyle = STATION_VISUAL[id].css;
        g.beginPath(); g.roundRect(6, 6, 128, 128, 28); g.fill();
        g.strokeStyle = 'rgba(90,55,25,.45)'; g.lineWidth = 5; g.stroke();
        g.font = '76px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(STATION_VISUAL[id].emoji, 70, 76);
      });
    }
    mk('bg-fallback', W, H, (g) => this.drawCafe(g));
  }
  private drawCat(g: CanvasRenderingContext2D, fur: string): void {
    g.fillStyle = fur;
    g.beginPath(); g.ellipse(100, 138, 58, 48, 0, 0, 7); g.fill();
    g.beginPath(); g.arc(100, 78, 46, 0, 7); g.fill();
    for (const dx of [-34, 34]) {
      g.beginPath(); g.moveTo(100 + dx - 16, 52); g.lineTo(100 + dx, 12); g.lineTo(100 + dx + 18, 50); g.closePath(); g.fill();
      g.fillStyle = '#f2a7bb';
      g.beginPath(); g.moveTo(100 + dx - 7, 48); g.lineTo(100 + dx, 26); g.lineTo(100 + dx + 9, 47); g.closePath(); g.fill();
      g.fillStyle = fur;
    }
    g.strokeStyle = fur; g.lineWidth = 13; g.lineCap = 'round';
    g.beginPath(); g.moveTo(152, 160); g.quadraticCurveTo(192, 140, 184, 96); g.stroke();
    g.fillStyle = '#fff8ee'; g.beginPath(); g.ellipse(100, 150, 30, 32, 0, 0, 7); g.fill();
    g.fillStyle = '#3a2a20';
    for (const dx of [-17, 17]) { g.beginPath(); g.arc(100 + dx, 76, 5.5, 0, 7); g.fill(); }
    g.fillStyle = '#e77a93'; g.beginPath(); g.ellipse(100, 88, 6, 4.5, 0, 0, 7); g.fill();
    g.strokeStyle = '#3a2a20'; g.lineWidth = 2.5;
    g.beginPath(); g.arc(94, 94, 6, 0.2, 2.4); g.stroke();
    g.beginPath(); g.arc(106, 94, 6, 0.7, 2.9); g.stroke();
    g.fillStyle = 'rgba(242,167,187,.65)';
    for (const dx of [-32, 32]) { g.beginPath(); g.ellipse(100 + dx, 92, 9, 6, 0, 0, 7); g.fill(); }
    g.fillStyle = '#b5524a'; g.fillRect(72, 116, 56, 9);
    g.fillStyle = '#f5c542'; g.beginPath(); g.arc(100, 128, 7, 0, 7); g.fill();
  }
  private drawCafe(g: CanvasRenderingContext2D): void {
    const wall = g.createLinearGradient(0, 0, 0, H);
    wall.addColorStop(0, '#f7e3c3'); wall.addColorStop(0.62, '#f3d3a7'); wall.addColorStop(1, '#e8bd85');
    g.fillStyle = wall; g.fillRect(0, 0, W, H);
    g.fillStyle = '#a9744f'; g.fillRect(0, H * 0.8, W, H * 0.2);
    g.strokeStyle = 'rgba(90,55,25,.35)'; g.lineWidth = 3;
    for (let x = 0; x < W; x += 96) { g.beginPath(); g.moveTo(x, H * 0.8); g.lineTo(x - 40, H); g.stroke(); }
    for (const cx of [W * 0.16, W * 0.84]) {
      g.fillStyle = '#fff3d6'; g.beginPath(); g.roundRect(cx - 105, 70, 210, 250, 90); g.fill();
      g.strokeStyle = '#8a5a3b'; g.lineWidth = 10; g.stroke();
      g.beginPath(); g.moveTo(cx, 70); g.lineTo(cx, 320); g.stroke();
      g.fillStyle = '#ffd75d'; g.beginPath(); g.arc(cx - 42, 140, 26, 0, 7); g.fill();
      g.fillStyle = '#7fae5a'; g.beginPath(); g.ellipse(cx + 40, 300, 70, 26, 0, 0, 7); g.fill();
    }
    g.fillStyle = '#8a5a3b'; g.beginPath(); g.roundRect(W / 2 - 190, 44, 380, 84, 24); g.fill();
    g.fillStyle = '#fff3d6'; g.font = 'bold 44px Georgia, serif'; g.textAlign = 'center';
    g.fillText('Cozy Cat Café', W / 2, 100);
    g.strokeStyle = 'rgba(90,55,25,.6)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, 30); g.quadraticCurveTo(W / 2, 110, W, 30); g.stroke();
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, x = t * W, y = 30 + Math.sin(t * Math.PI) * 52;
      g.fillStyle = i % 2 ? '#ffd75d' : '#f2a7bb';
      g.beginPath(); g.arc(x, y + 10, 8, 0, 7); g.fill();
    }
    g.fillStyle = '#b5524a'; g.beginPath(); g.roundRect(W * 0.22, H * 0.7, W * 0.56, 26, 12); g.fill();
    g.fillStyle = '#8a5a3b'; g.fillRect(W * 0.25, H * 0.7 + 24, W * 0.5, H * 0.13);
    g.fillStyle = 'rgba(255,243,214,.5)';
    for (let i = 0; i < 5; i++) g.fillRect(W * 0.28 + i * W * 0.095, H * 0.74, W * 0.06, H * 0.08);
    g.fillStyle = '#8a5a3b'; g.fillRect(W * 0.36, 196, W * 0.28, 12);
    g.font = '40px sans-serif';
    ['🫙', '🍯', '🧁', '🫖'].forEach((e, i) => g.fillText(e, W * 0.4 + i * W * 0.065, 192));
  }
}
