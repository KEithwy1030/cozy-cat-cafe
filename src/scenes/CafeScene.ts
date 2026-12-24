// 咖啡馆场景层（Phaser）：顾客进店排队等餐（点顾客才全额出钱，金色顾客×10）、
// 猫店长/店员猫端盘走动、combo 计数与 mini Rush、站点运转、粒子（有预算）。
// 点按判定：pointerdown 捕获阶段先判点中谁，写 verdict 给经济结算（assets.ts），
// 主流程随后 click() 消费判定；场景再收到 tap 事件做演出。素材缺失走占位纹理。
import Phaser from 'phaser';
import {
  ASSET_PATHS, CAT_FALLBACK_COLORS, GUEST_BUBBLES, GUEST_HATS, GUEST_OUTFITS, OUTLINE,
  STATION_IDS, STATION_VISUAL, type StationId,
} from '../assets';
import { TAP_RULES, getTensionBoard, setTapVerdict, setTensionPaused } from '../sim/economy';
import { t } from '../ui/i18n';
import { fx, type FxEvent } from './bridge';

const W = 960, H = 720;
// 排队位（脚底坐标）：队首靠右柜台，队尾向左下斜排，门口在左侧。
const SLOTS = [
  { x: 740, y: 604 }, { x: 606, y: 616 }, { x: 472, y: 628 }, { x: 338, y: 640 }, { x: 204, y: 652 },
];
const GUEST_TINTS = [0xffffff, 0xf8e7cf, 0xf6dcc4, 0xf3e6d4, 0xfaecd8, 0xf6e3b4]; // 只暖染, 不冷染
const COIN_TARGET = { x: 300, y: 34 }; // 飞向顶部计数器方向
// combo 放画面中央偏上：左上是 DOM 广告按钮（z-index 永远压 canvas），放那必被遮一半
const COMBO_Y = 166;
// 站点摊位排在柜台前一排（顾客队列前面一层），等级越高摊位越大
const STATION_Y = 496; // 摊位柜台基线：场景中段一整排，顾客在前景排队、摊位在身后经营
const stationXOf = (i: number) => 68 + i * 117.7; // 8 摊位铺满 960 宽，间距≈摊宽不重叠
const tierOf = (level: number) => Math.min(4, Math.floor(level / 5)); // 每 5 级外观升一档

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
interface StationParts {
  c: Phaser.GameObjects.Container; img: Phaser.GameObjects.Image;
  decor: Phaser.GameObjects.Graphics; front: Phaser.GameObjects.Graphics;
  sign: Phaser.GameObjects.Text; cat: Phaser.GameObjects.Container;
  catImg: Phaser.GameObjects.Image;
  level: number; tier: number; owned: boolean; manager: boolean; next: boolean;
}

export class CafeScene extends Phaser.Scene {
  private staff: StaffCat[] = [];
  private stationSprites = new Map<string, Phaser.GameObjects.Container>();
  private stationParts = new Map<string, StationParts>();
  private levels = new Map<string, number>();
  private owned = new Set<string>();
  private managers = new Set<string>();
  private decorLayer!: Phaser.GameObjects.Container;
  private decorStage = -1;
  private ambient: Phaser.GameObjects.Container[] = [];
  private ambientShown = 0;
  private walkers = 0;
  private crowdScore = 0;
  private baselineDone = false;
  private prevOwned = 0;
  private prevManagers = 0;
  private lastCelebrateAt = 0;
  private celebrateBox: Phaser.GameObjects.Container | null = null;
  private grandBox: Phaser.GameObjects.Container | null = null;
  private lastGrandAt = 0;
  private grandSkip: (() => void) | null = null;
  private partyClimaxTimer: Phaser.Time.TimerEvent | null = null;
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
  // 张力演出：大客户 VIP + 派对（状态来自 economy 演出板轮询，唯一状态源）
  // 派对药丸只留 DOM #event-timer 一个：画布药丸已删，DOM 由本场景按
  // 演出板渲染（派对中显示「派对中 ×3 · 剩Ns」，不再与倒计时打架）。
  private partyPillEl: HTMLElement | null = null;
  private pillObserver: MutationObserver | null = null;
  private flyObserver: MutationObserver | null = null;
  private lastMissAt = 0;
  private partyOn = false;
  private confettiEmitter!: Phaser.GameObjects.Particles.ParticleEmitter;
  private coinRainEmitter!: Phaser.GameObjects.Particles.ParticleEmitter;
  private starRainEmitter!: Phaser.GameObjects.Particles.ParticleEmitter;
  private danceTweens: Phaser.Tweens.Tween[] = [];
  private partyDecor: Phaser.GameObjects.Container | null = null; // 派对彩旗+边框光(替代全屏罩)
  private floaterObserver: MutationObserver | null = null;
  private vip: {
    seq: number; c: Phaser.GameObjects.Container; img: Phaser.GameObjects.Image;
    label: Phaser.GameObjects.Text; timer: Phaser.GameObjects.Text;
    bountyTxt: Phaser.GameObjects.Text; bar: Phaser.GameObjects.Graphics;
    shownProgress: number; leaving: boolean;
  } | null = null;
  private coinPool: Phaser.GameObjects.Image[] = [];
  private floaterPool: Phaser.GameObjects.Text[] = [];
  private outputs = new Map<string, string>(); // 站点产出文案（DOM s-meta），产出飘字用
  private prodCursor = 0;
  private onPointerDown = (e: PointerEvent): void => this.judgeTap(e);

  constructor() { super('cafe'); }

  preload(): void {
    // 首载减负(C路): 只等首屏必需图(背景/店长/图标/首站), 其余站点与店员图
    // 在 create 后后台补载(见 loadDeferredTextures), 不挡顾客进店与首点。
    this.load.image('bg', ASSET_PATHS.bg);
    this.load.image('cat-owner', ASSET_PATHS.catOwner);
    this.load.image('station-milk', ASSET_PATHS.station('milk'));
    this.load.image('icon-coin', ASSET_PATHS.coin);
    this.load.image('icon-star', ASSET_PATHS.star);
    this.load.on('loaderror', () => { /* 缺图走占位生成 */ });
  }

  /** 后台补载非首屏纹理; 到货后把占位图换成真图并重排站点。 */
  private loadDeferredTextures(): void {
    for (let i = 1; i <= 4; i++) this.load.image(`cat-manager-${i}`, ASSET_PATHS.catManager(i - 1));
    for (const id of STATION_IDS) {
      if (id !== 'milk') this.load.image(`station-${id}`, ASSET_PATHS.station(id));
    }
    this.load.once(Phaser.Loader.Events.COMPLETE, () => {
      for (const [id, parts] of this.stationParts) {
        const key = `station-${id}`;
        if (parts.img.texture.key !== key && this.textures.exists(key)
          && this.textures.get(key).key !== '__MISSING') {
          parts.img.setTexture(key);
          parts.level = -1; // 强制 drawStation 按真图尺寸重排
        }
      }
      for (const [i, id] of STATION_IDS.entries()) {
        const parts = this.stationParts.get(id);
        const key = `cat-manager-${(i % 4) + 1}`;
        if (parts && this.textures.exists(key) && this.textures.get(key).key !== '__MISSING') {
          parts.catImg.setTexture(key);
          this.fitHeight(parts.catImg, 78);
        }
      }
      this.layoutStations();
    });
    this.load.start();
  }

  create(): void {
    this.makeFallbackTextures();
    if (this.textures.exists('bg') && this.textures.get('bg').key !== '__MISSING') {
      const bg = this.add.image(W / 2, H / 2, 'bg');
      bg.setScale(Math.max(W / bg.width, H / bg.height));
    } else {
      this.add.image(W / 2, H / 2, 'bg-fallback');
    }
    this.rushOverlay = this.add.rectangle(W / 2, H / 2, W, H, 0xd97b3f, 0).setDepth(40);
    this.miniRushOverlay = this.add.rectangle(W / 2, H / 2, W, H, 0xd97b3f, 0).setDepth(41);
    // 统一调色层: 暖暗角把背景/猫/顾客/摊位压进同一光线(治拼贴), 中心透明不糊画面
    this.add.image(W / 2, H / 2, 'vignette').setDepth(36);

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
      gravityY: 420, scale: { start: 0.34, end: 0.14 }, emitting: false,
    }).setDepth(52);
    this.sparkEmitter = this.add.particles(0, 0, 'spark', {
      lifespan: { min: 500, max: 1000 }, speed: { min: 24, max: 80 },
      scale: { start: 0.7, end: 0 }, alpha: { start: 0.9, end: 0 },
      emitting: false, blendMode: 'ADD',
    }).setDepth(51);

    this.decorLayer = this.add.container(0, 0).setDepth(11);
    this.makeAmbient();
    this.makeOwner();
    this.layoutStations();
    this.loadDeferredTextures();

    // combo 显示（画面中央偏上，避开左上广告按钮与右上事件倒计时）
    this.comboTxt = this.add.text(W / 2, COMBO_Y, '', {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '30px',
      color: '#fff3d6', stroke: '#8a5a3b', strokeThickness: 5,
      backgroundColor: 'rgba(74,50,32,.72)', padding: { x: 18, y: 6 },
    }).setOrigin(0.5, 0).setDepth(62).setAlpha(0);
    this.comboBar = this.add.graphics().setDepth(61);
    this.hint = this.add.text(SLOTS[0].x, SLOTS[0].y - 245, '👇', { fontSize: '44px' })
      .setOrigin(0.5).setDepth(63);
    this.tweens.add({ targets: this.hint, y: this.hint.y + 16, duration: 420, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });

    // 派对药丸单源：接管 DOM #event-timer 渲染（见 installPartyPill）
    this.installPartyPill();
    this.installFloaterTiers();
    // 彩带雨 + 金币雨（派对/大单完成时开，截图密度拉满）
    const confettiColors = [0xd98a94, 0xf5c542, 0x8aa873, 0xc96f4a, 0xdfa94e, 0xfff3d6]; // 暖色板
    this.confettiEmitter = this.add.particles(0, 0, 'confetti', {
      x: { min: 0, max: W }, y: -16, lifespan: { min: 2400, max: 3800 },
      speedY: { min: 120, max: 250 }, speedX: { min: -70, max: 70 },
      rotate: { min: 0, max: 360 }, scale: { min: 0.55, max: 0.95 },
      frequency: 52, quantity: 2, emitting: false,
      tint: { onEmit: () => Phaser.Utils.Array.GetRandom(confettiColors) },
    }).setDepth(58);
    this.coinRainEmitter = this.add.particles(0, 0, coinKey, {
      x: { min: 0, max: W }, y: -24, lifespan: { min: 1400, max: 2100 },
      speedY: { min: 250, max: 430 }, speedX: { min: -30, max: 30 },
      rotate: { min: 0, max: 360 }, scale: { start: 0.26, end: 0.19 },
      frequency: 115, quantity: 1, emitting: false,
    }).setDepth(57);
    // 声望星星雨常驻复用（同金币雨）：每次 prestige 新建+销毁发射器会在
    // 销毁帧抛 null drawImage（longrun 两次 prestige 各一条实测），不销毁。
    const starKey = this.textures.exists('icon-star') && this.textures.get('icon-star').key !== '__MISSING'
      ? 'icon-star' : 'star-fallback';
    this.starRainEmitter = this.add.particles(0, 0, starKey, {
      x: { min: 0, max: W }, y: -20, lifespan: 3000, speedY: { min: 140, max: 320 },
      speedX: { min: -50, max: 50 }, rotate: { min: 0, max: 360 },
      scale: { start: 1.05, end: 0.45 }, quantity: 5, frequency: 50, emitting: false,
    }).setDepth(60);
    this.time.addEvent({ delay: 120, loop: true, callback: () => this.pollTension() });
    this.pollTension();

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
        if (c) this.sparkEmitter.explode(2, c.x, c.y - 86);
      },
    });
    // 产出飘字：有经理的摊位轮流冒 +产出/秒（1.5s 一次、池内可见<4 才冒，不刷屏）
    this.time.addEvent({
      delay: 1500, loop: true,
      callback: () => {
        const ids = STATION_IDS.filter((id) => this.managers.has(id) && this.owned.has(id));
        if (!ids.length) return;
        if (this.floaterPool.filter((f) => f.visible).length >= 4) return;
        const id = ids[this.prodCursor++ % ids.length];
        const c = this.stationSprites.get(id);
        if (!c) return;
        const out = this.outputs.get(id);
        this.floater(c.x, STATION_Y - 168, out ? `+${out} 🪙` : '🪙', 22, '#ffd75d');
        this.sparkEmitter.explode(1, c.x, STATION_Y - 120);
      },
    });
    // 等级/收入从商店 DOM 读（sync 事件只带 owned/managers）：摊位外观与客流据此长
    this.time.addEvent({ delay: 600, loop: true, callback: () => this.readDomState() });
    this.time.delayedCall(400, () => this.readDomState());
    // 客流：店越热闹，背景里路过/进店的顾客越多
    this.time.addEvent({
      delay: 1100, loop: true,
      callback: () => {
        if (this.crowdScore >= 2 && this.walkers < 3 && Math.random() < this.crowdScore / 9) {
          this.spawnWalker();
        }
      },
    });

    document.addEventListener('pointerdown', this.onPointerDown, true);
    this.offFx = fx.on((e) => this.onFx(e));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.offFx?.();
      if (this.grandSkip) document.removeEventListener('pointerdown', this.grandSkip, true);
      document.removeEventListener('pointerdown', this.onPointerDown, true);
      this.pillObserver?.disconnect();
      this.flyObserver?.disconnect();
      this.floaterObserver?.disconnect();
      setTensionPaused(false); // 场景退场不许把停表开关留在 true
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
    if (!best) this.lastMissAt = Date.now(); // miss 无收益：拦截随后的飞币假反馈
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
    img.setTint(golden ? 0xffe2a0 : GUEST_TINTS[n % GUEST_TINTS.length]); // 金染留明暗, 不糊成金块
    // 顾客装扮盖住素材自带的围裙：彩色毛衣 + 帽子 + 挎包，和店员一眼分开
    const gear = this.customerGear(n, golden);
    const bubble = this.add.container(72, -210);
    const bg = this.add.graphics();
    bg.fillStyle(0xfff8ee, 0.97); bg.fillRoundedRect(-27, -25, 54, 46, 15);
    bg.lineStyle(3, OUTLINE, 0.45); bg.strokeRoundedRect(-27, -25, 54, 46, 15);
    bg.fillStyle(0xfff8ee, 0.97); bg.fillTriangle(-6, 20, 8, 20, 0, 34);
    const bubbleTxt = this.add.text(0, -3, golden ? '👑' : Phaser.Utils.Array.GetRandom(GUEST_BUBBLES),
      { fontSize: '27px' }).setOrigin(0.5);
    bubble.add([bg, bubbleTxt]);
    c.add([shadow, ring, img, gear, bubble]);
    const guest: Guest = { id: ++this.guestSeq, golden, state: 'enter', c, img, bubble, bubbleTxt, ring };
    this.queue.push(guest);
    // 待机浮动 + 气泡呼吸（程序动画，不吃素材）
    this.tweens.add({ targets: img, y: -92, duration: 620 + (n % 5) * 70, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    this.tweens.add({ targets: bubble, scale: 1.12, duration: 560, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    if (golden) {
      this.floater(slot.x, slot.y - 230, this.zh() ? '✨ 金色顾客 ×10 ✨' : '✨ GOLDEN ×10 ✨', 34, '#ffd75d');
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
        g.ring.lineStyle(5, g.golden ? 0xf5c542 : 0xffe9a8, 0.95);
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
    // 点按反馈三级：普通(小爱心+少量币) / combo≥12(橙字+冲击圈) / 金色·fever≥25(大字+金圈+币雨)
    const tier = g.golden || this.chain >= 25 ? 2 : this.chain >= 12 ? 1 : 0;
    this.coinEmitter.explode([5, 9, 15][tier], x, y - 96);
    this.sparkEmitter.explode([3, 7, 13][tier], x, y - 110);
    this.flyCoins(x, y - 96, [3, 5, 8][tier]);
    if (tier === 0) {
      this.floater(x + 34, y - 168, '💛', 23, '#d98a94');
      this.shockwave(x, y - 84, 0xffe9a8, 46, 2.5);
    } else if (tier === 1) {
      this.floater(x, y - 196, `🔥 ${Math.floor(this.chain)}`, 33, '#ff9d4d');
      this.shockwave(x, y - 84, 0xff9d4d, 74, 4);
    } else {
      this.floater(x, y - 208, g.golden ? '✨ ×10 ✨' : `🔥 ${Math.floor(this.chain)} 🔥`, 47, '#ffd75d');
      this.shockwave(x, y - 84, 0xf5c542, 108, 6);
      this.time.delayedCall(110, () => this.shockwave(x, y - 84, 0xffe9a8, 82, 4));
    }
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
    const refill = this.partyOn ? 40 : this.time.now < this.miniRushUntil ? 60 : 130;
    this.time.delayedCall(refill, () => this.spawnGuest());
  }

  /** 点按冲击圈：椭圆描边扩散淡出，分级大小/颜色在 serveGuest 定。 */
  private shockwave(x: number, y: number, color: number, r: number, width: number): void {
    const ring = this.add.graphics().setDepth(54).setPosition(x, y);
    ring.lineStyle(width, color, 0.95);
    ring.strokeEllipse(0, 0, r * 2, r * 1.15);
    ring.setScale(0.35);
    this.tweens.add({
      targets: ring, scale: 1.25, alpha: 0, duration: 380, ease: 'Quad.easeOut',
      onComplete: () => ring.destroy(),
    });
  }

  /** DOM 飘字分级（只改视觉不碰结算）：按文案认普通/暴击/combo，
   *  注入分级样式 + 观察新飘字套 class。普通小奶油字、暴击大红橙弹跳、combo 橙字。 */
  private installFloaterTiers(): void {
    if (!document.getElementById('floater-tiers-css')) {
      const style = document.createElement('style');
      style.id = 'floater-tiers-css';
      style.textContent = `
        .floater.ft-normal{font-size:22px!important;color:#b97d10}
        .floater.ft-combo{font-size:36px!important;color:#e06a1a;
          text-shadow:0 2px 0 #fff3d6,0 0 16px rgba(255,140,50,.85)}
        .floater.ft-crit{font-size:46px!important;color:#d93b2b;
          text-shadow:0 3px 0 #fff3d6,0 0 22px rgba(245,197,66,.95);
          animation:ftCrit .95s ease-out forwards}
        @keyframes ftCrit{0%{transform:translate(-50%,-50%) scale(.4) rotate(-6deg)}
          25%{transform:translate(-50%,-85%) scale(1.25) rotate(3deg)}
          100%{transform:translate(-50%,-210%) scale(1.1);opacity:0}}`;
      document.head.append(style);
    }
    this.floaterObserver = new MutationObserver((muts) => {
      for (const m of muts) m.addedNodes.forEach((node) => {
        if (!(node instanceof HTMLElement) || !node.classList.contains('floater')) return;
        const text = node.textContent ?? '';
        node.classList.add(text.includes('💥') ? 'ft-crit'
          : text.includes('🔥') ? 'ft-combo' : 'ft-normal');
      });
    });
    this.floaterObserver.observe(document.body, { childList: true, subtree: true });
  }

  private missFeedback(x: number, y: number): void {
    // 点柜台/猫/空处：零收益、无金币反馈，只给猫爪 + 箭头指回顾客——
    // 明确告诉玩家钱从点顾客来，不再用 +1 假反馈误导。
    this.sparkEmitter.explode(3, x, y);
    this.floater(x, y - 26, '🐾', 26, '#e8dcc8');
    this.ownerWave();
    const front = this.queue[0];
    if (front) {
      this.tweens.add({ targets: front.c, scale: 1.1, duration: 130, yoyo: true, ease: 'Back.easeOut' });
      this.floater(front.c.x, front.c.y - 292,
        this.zh() ? '👇 点顾客赚钱' : '👇 Tap a guest', 27, '#ffe9a8');
      // 箭头指队首（含首局）：短暂回来，服务过后自动收起
      this.hint.setPosition(front.c.x, front.c.y - 245).setAlpha(1);
      this.time.delayedCall(1600, () => { if (this.served > 0) this.hint.setAlpha(0); });
    }
  }

  /** 顾客装扮（168 高坐标系，脚底原点）：贴体毛衣盖围裙 + 小帽 + 挎包。
   *  视觉统一：暖色板 + 深棕描边 + 侧面阴影，与手绘素材同一画法，不再是扁平色块拼贴。 */
  private customerGear(n: number, golden = false): Phaser.GameObjects.Container {
    const g = this.add.graphics();
    const outfit = golden ? 0xf0b93e : GUEST_OUTFITS[n % GUEST_OUTFITS.length];
    const hat = GUEST_HATS[n % GUEST_HATS.length];
    const shade = Phaser.Display.Color.IntegerToColor(outfit).darken(22).color;
    const lite = Phaser.Display.Color.IntegerToColor(outfit).lighten(14).color;
    // 毛衣：肩窄下摆微宽的贴体形（不再大梯形裙），描边+右下阴影+左上高光
    const body = [
      { x: -27, y: -92 }, { x: 27, y: -92 }, { x: 36, y: -58 },
      { x: 39, y: -20 }, { x: 30, y: -13 }, { x: -30, y: -13 },
      { x: -39, y: -20 }, { x: -36, y: -58 },
    ];
    g.fillStyle(outfit, 1); g.fillPoints(body, true);
    g.fillStyle(shade, 0.55); // 右侧阴影面
    g.fillPoints([{ x: 12, y: -92 }, { x: 27, y: -92 }, { x: 36, y: -58 },
      { x: 39, y: -20 }, { x: 30, y: -13 }, { x: 12, y: -13 }], true);
    g.fillStyle(lite, 0.5); // 左肩高光
    g.fillEllipse(-19, -78, 22, 30);
    g.lineStyle(4, OUTLINE, 0.55); g.strokePoints(body, true);
    // 奶油横纹（细、带描边感）+ 罗纹下摆
    g.fillStyle(0xfff3d6, 0.85);
    g.fillRoundedRect(-34, -56, 68, 7, 3);
    g.fillRoundedRect(-36, -38, 72, 7, 3);
    g.lineStyle(2.5, OUTLINE, 0.28);
    for (let x = -28; x <= 28; x += 8) g.lineBetween(x, -21, x, -14);
    // V 领奶油内搭 + 纽扣
    g.fillStyle(0xfff8ee, 1);
    g.fillTriangle(-13, -93, 13, -93, 0, -74);
    g.lineStyle(3, OUTLINE, 0.4);
    g.lineBetween(-13, -93, 0, -74); g.lineBetween(13, -93, 0, -74);
    g.fillStyle(0xfff8ee, 0.95);
    g.fillCircle(0, -66, 3.5); g.fillCircle(0, -48, 3.5);
    g.lineStyle(1.8, OUTLINE, 0.4);
    g.strokeCircle(0, -66, 3.5); g.strokeCircle(0, -48, 3.5);
    // 挎包：斜挎带（描边）+ 小包身（翻盖阴影+金扣），不抢主体
    g.lineStyle(9, OUTLINE, 0.45); g.lineBetween(-24, -88, 34, -46);
    g.lineStyle(6, 0x6b4a2f, 1); g.lineBetween(-24, -88, 34, -46);
    g.fillStyle(hat, 1); g.fillRoundedRect(20, -56, 38, 33, 9);
    g.fillStyle(Phaser.Display.Color.IntegerToColor(hat).darken(18).color, 0.8);
    g.fillRoundedRect(20, -56, 38, 13, 9); // 翻盖
    g.lineStyle(3.5, OUTLINE, 0.55); g.strokeRoundedRect(20, -56, 38, 33, 9);
    g.fillStyle(0xf5c542, 1); g.fillCircle(39, -43, 4.5);
    g.lineStyle(2, OUTLINE, 0.5); g.strokeCircle(39, -43, 4.5);
    // 帽子四款：小一号、坐两耳之间不盖脸，统一描边+阴影面（金色顾客戴皇冠）
    const hatShade = Phaser.Display.Color.IntegerToColor(hat).darken(20).color;
    if (golden) {
      const crown = [
        { x: -27, y: -140 }, { x: -27, y: -166 }, { x: -13, y: -149 },
        { x: 0, y: -174 }, { x: 13, y: -149 }, { x: 27, y: -166 }, { x: 27, y: -140 },
      ];
      g.fillStyle(0xf5c542, 1); g.fillPoints(crown, true);
      g.lineStyle(3.5, OUTLINE, 0.5); g.strokePoints(crown, true);
      g.fillStyle(0xb5524a, 1); g.fillCircle(0, -147, 5.5);
      g.fillStyle(0x8aa873, 1); g.fillCircle(-16, -147, 4.5); g.fillCircle(16, -147, 4.5);
    } else if (n % 4 === 0) { // 鸭舌帽
      g.fillStyle(hat, 1); g.fillEllipse(0, -146, 64, 38);
      g.fillStyle(hatShade, 0.7); g.fillEllipse(14, -142, 40, 28);
      g.lineStyle(3.5, OUTLINE, 0.5); g.strokeEllipse(0, -146, 64, 38);
      g.fillStyle(hat, 1); g.fillEllipse(32, -136, 42, 12);
      g.strokeEllipse(32, -136, 42, 12);
      g.fillStyle(0xfff3d6, 1); g.fillCircle(0, -162, 5);
    } else if (n % 4 === 1) { // 毛线帽
      g.fillStyle(hat, 1); g.fillRoundedRect(-32, -168, 64, 30, 15);
      g.fillStyle(hatShade, 0.65); g.fillRoundedRect(6, -168, 26, 30, 13);
      g.lineStyle(3.5, OUTLINE, 0.5); g.strokeRoundedRect(-32, -168, 64, 30, 15);
      g.fillStyle(0xfff3d6, 1); g.fillRoundedRect(-32, -146, 64, 10, 5);
      g.lineStyle(2.5, OUTLINE, 0.35); g.strokeRoundedRect(-32, -146, 64, 10, 5);
      g.fillStyle(0xfff8ee, 1); g.fillCircle(0, -172, 10);
      g.strokeCircle(0, -172, 10);
    } else if (n % 4 === 2) { // 蝴蝶结
      g.fillStyle(hat, 1);
      g.fillEllipse(-19, -158, 36, 22); g.fillEllipse(19, -158, 36, 22);
      g.lineStyle(3.5, OUTLINE, 0.5);
      g.strokeEllipse(-19, -158, 36, 22); g.strokeEllipse(19, -158, 36, 22);
      g.fillStyle(0xfff3d6, 1); g.fillCircle(0, -158, 7.5);
      g.strokeCircle(0, -158, 7.5);
    } else { // 草帽
      g.fillStyle(0xf2d492, 1); g.fillEllipse(0, -140, 86, 17);
      g.lineStyle(3.5, OUTLINE, 0.5); g.strokeEllipse(0, -140, 86, 17);
      g.fillStyle(0xe8c47e, 1); g.fillEllipse(0, -149, 46, 28);
      g.strokeEllipse(0, -149, 46, 28);
      g.fillStyle(hat, 1); g.fillRoundedRect(-23, -147, 46, 8, 4);
    }
    return this.add.container(0, 0, [g]);
  }

  /** 环境顾客（坐在桌边喝咖啡）：店越热闹出现越多，开局为 0。 */
  private makeAmbient(): void {
    const spots = [
      { x: 88, y: 574, s: 0.58 }, { x: 874, y: 574, s: 0.58 },
      { x: 140, y: 566, s: 0.5 }, { x: 824, y: 566, s: 0.5 },
      { x: 262, y: 566, s: 0.54 }, { x: 700, y: 566, s: 0.54 },
      { x: 482, y: 540, s: 0.44 },
    ];
    spots.forEach((p, i) => {
      const c = this.add.container(p.x, p.y).setDepth(14).setVisible(false);
      const shadow = this.add.ellipse(0, 2, 70, 15, 0x5a3a20, 0.22);
      const img = this.add.image(0, -48, this.catKey(`cat-manager-${(i % 4) + 1}`, i + 2));
      this.fitHeight(img, 96);
      img.setTint(GUEST_TINTS[(i + 2) % GUEST_TINTS.length]);
      if (p.x > W / 2) img.setFlipX(true);
      const gear = this.customerGear(i + 3).setScale(96 / 168);
      const cup = this.add.text(p.x > W / 2 ? -38 : 38, -52, '☕', { fontSize: '22px' }).setOrigin(0.5);
      c.add([shadow, img, gear, cup]);
      c.setScale(p.s / 0.58);
      this.tweens.add({ targets: img, y: -52, duration: 900 + i * 140, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
      this.ambient.push(c);
    });
  }

  private spawnWalker(): void {
    this.walkers += 1;
    const n = 20 + Math.floor(Math.random() * 40);
    const fromLeft = Math.random() < 0.5;
    const y = Phaser.Math.Between(536, 584);
    const c = this.add.container(fromLeft ? -60 : W + 60, y).setDepth(17);
    const img = this.add.image(0, -50, this.catKey(`cat-manager-${(n % 4) + 1}`, n));
    this.fitHeight(img, 100);
    img.setTint(GUEST_TINTS[n % GUEST_TINTS.length]).setFlipX(!fromLeft);
    const gear = this.customerGear(n).setScale(100 / 168);
    if (!fromLeft) gear.setScale(-100 / 168, 100 / 168);
    c.add([this.add.ellipse(0, 2, 72, 15, 0x5a3a20, 0.22), img, gear]);
    const bob = this.tweens.add({ targets: c, y: y - 7, duration: 160, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    this.tweens.add({
      targets: c, x: fromLeft ? W + 60 : -60, duration: Phaser.Math.Between(6500, 9500),
      ease: 'Linear',
      onComplete: () => { bob.stop(); c.destroy(); this.walkers -= 1; },
    });
  }

  /** 店面成长装饰：地毯变大、灯串、桌椅、OPEN 招牌，随站点/店员/总等级出现。 */
  private refreshDecor(): void {
    const totalLevels = [...this.levels.values()].reduce((a, b) => a + b, 0);
    const stage = this.owned.size * 10 + this.managers.size * 3 + Math.min(9, Math.floor(totalLevels / 10));
    if (stage === this.decorStage) return;
    this.decorStage = stage;
    this.decorLayer.removeAll(true);
    const g = this.add.graphics();
    // 地毯随总等级变大（截图一眼看出店长大了）
    const rugW = 380 + Math.min(380, totalLevels * 9 + this.owned.size * 26);
    g.fillStyle(0xd98a6a, 0.5); g.fillEllipse(W / 2, 648, rugW, 92);
    g.lineStyle(4, 0xb5524a, 0.55); g.strokeEllipse(W / 2, 648, rugW - 26, 74);
    // 灯串：2 站点起一排，5 站点起两排
    const rows = this.owned.size >= 5 ? 2 : this.owned.size >= 2 ? 1 : 0;
    for (let r = 0; r < rows; r++) {
      const y0 = 58 + r * 44;
      g.lineStyle(3, 0x8a5a3b, 0.7);
      g.beginPath(); g.moveTo(10, y0); g.lineTo(W / 2, y0 + 46); g.lineTo(W - 10, y0); g.strokePath();
      for (let i = 0; i <= 18; i++) {
        const t = i / 18;
        const x = 10 + t * (W - 20);
        const y = y0 + Math.sin(t * Math.PI) * 46;
        g.fillStyle(i % 3 === 0 ? 0xf2a7bb : 0xffd75d, 0.95);
        g.fillCircle(x, y + 9, 7);
        g.fillStyle(0xfff3d6, 0.5); g.fillCircle(x, y + 9, 13);
      }
    }
    // 桌椅：站点越多桌椅越多
    const tables: { x: number; y: number }[] = [];
    if (this.owned.size >= 2) tables.push({ x: 88, y: 574 });
    if (this.owned.size >= 4) tables.push({ x: 874, y: 574 });
    if (this.owned.size >= 6) tables.push({ x: 140, y: 566 }, { x: 824, y: 566 });
    if (this.owned.size >= 8) tables.push({ x: 482, y: 540 });
    for (const t of tables) {
      g.fillStyle(0x8a5a3b, 1);
      g.fillRoundedRect(t.x - 52, t.y - 34, 18, 40, 6);
      g.fillRoundedRect(t.x + 34, t.y - 34, 18, 40, 6);
      g.fillStyle(0xa9744f, 1); g.fillRect(t.x - 5, t.y - 26, 10, 30);
      g.fillStyle(0xfff3d6, 1); g.fillEllipse(t.x, t.y - 28, 104, 26);
      g.lineStyle(3, 0x8a5a3b, 0.8); g.strokeEllipse(t.x, t.y - 28, 104, 26);
    }
    this.decorLayer.add(g);
    if (this.managers.size >= 1) {
      const sign = this.add.text(848, 148, this.zh() ? '🐾 营业中' : '🐾 OPEN', {
        fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '24px', color: '#fff3d6',
        backgroundColor: '#b5524a', padding: { x: 14, y: 7 },
      }).setOrigin(0.5).setScale(0.85 + this.owned.size * 0.06);
      this.tweens.add({ targets: sign, rotation: 0.045, duration: 1100, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
      this.decorLayer.add(sign);
    }
    if (this.owned.size >= 4) {
      // 手绘盆栽（陶土盆+鼠尾草叶+描边），不用 emoji 拼贴
      const pg = this.add.graphics();
      for (const px of [52, W - 52]) {
        pg.fillStyle(0xc96f4a, 1);
        pg.fillPoints([
          { x: px - 24, y: 452 }, { x: px + 24, y: 452 },
          { x: px + 17, y: 492 }, { x: px - 17, y: 492 },
        ], true);
        pg.lineStyle(3.5, OUTLINE, 0.5);
        pg.strokePoints([
          { x: px - 24, y: 452 }, { x: px + 24, y: 452 },
          { x: px + 17, y: 492 }, { x: px - 17, y: 492 },
        ], true);
        pg.fillStyle(0xb5524a, 1); pg.fillRoundedRect(px - 27, 440, 54, 14, 6);
        pg.strokeRoundedRect(px - 27, 440, 54, 14, 6);
        pg.fillStyle(0x8aa873, 1);
        for (const [dx, dy, w2, h2] of [[-18, 420, 30, 44], [0, 408, 34, 54], [18, 420, 30, 44]] as const) {
          pg.fillEllipse(px + dx, dy, w2, h2);
          pg.lineStyle(3, OUTLINE, 0.4); pg.strokeEllipse(px + dx, dy, w2, h2);
        }
        pg.fillStyle(0xa8c48e, 0.8); pg.fillEllipse(px - 6, 414, 16, 30);
      }
      this.decorLayer.add(pg);
    }
  }

  private zh(): boolean {
    if (document.documentElement.lang.startsWith('zh')) return true;
    const hint = document.getElementById('tap-hint')?.textContent ?? '';
    return /[\u4e00-\u9fff]/.test(hint);
  }

  /** 里程碑全屏小演出：暖光 + 大横幅 + 金币雨 + 全场跳。 */
  private celebrate(title: string, sub: string): void {
    this.lastCelebrateAt = Date.now();
    const flash = this.add.rectangle(W / 2, H / 2, W, H, 0xffe2a0, 0.13).setDepth(68);
    this.tweens.add({ targets: flash, alpha: 0, duration: 500, onComplete: () => flash.destroy() });
    if (this.celebrateBox) { this.tweens.killTweensOf(this.celebrateBox); this.celebrateBox.destroy(); this.celebrateBox = null; }
    const g = this.add.graphics();
    g.fillStyle(0xfff8ee, 0.97); g.fillRoundedRect(-320, -78, 640, 156, 30);
    g.lineStyle(6, 0xf5c542, 1); g.strokeRoundedRect(-320, -78, 640, 156, 30);
    const t1 = this.add.text(0, -34, title, {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '46px', color: '#b5524a',
    }).setOrigin(0.5);
    const t2 = this.add.text(0, 28, sub, {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '26px', color: '#8a5a3b',
    }).setOrigin(0.5);
    const box = this.add.container(W / 2, H * 0.36, [g, t1, t2]).setDepth(70).setScale(0.3).setAlpha(0);
    this.celebrateBox = box;
    this.tweens.add({ targets: box, scale: 1, alpha: 1, duration: 340, ease: 'Back.easeOut' });
    this.tweens.add({
      targets: box, alpha: 0, y: H * 0.32, delay: 1900, duration: 450,
      onComplete: () => { box.destroy(); if (this.celebrateBox === box) this.celebrateBox = null; },
    });
    for (let i = 0; i < 3; i++) {
      this.time.delayedCall(i * 220, () => {
        this.coinEmitter.explode(18, W * (0.3 + i * 0.2), H * 0.42);
        this.sparkEmitter.explode(10, W * (0.3 + i * 0.2), H * 0.36);
      });
    }
    this.queue.forEach((guest) => this.tweens.add(
      { targets: guest.c, y: guest.c.y - 26, duration: 200, yoyo: true, ease: 'Quad.easeOut' }));
    this.ownerWave();
  }

  // ---------- 中后期大时刻：全屏级演出（不挡操作、可跳过） ----------
  // tier2=雇经理/专精/抉择/派对，tier3=prestige 重开。全部是非交互
  // 对象：点按判定照常穿过；演出出现 350ms 后任意一次点按即跳过横幅
  // （那次点按本身仍正常结算，不吃操作）。震屏尊重减动效设置。
  private reducedMotion(): boolean {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch { return false; }
  }

  /** 全屏粒子+闪光+震屏+冲击波环（无横幅版，雇经理时与 HUD 横幅叠加用）。 */
  private grandBurst(tier: 2 | 3, cx = W / 2, cy = H * 0.42): void {
    const flash = this.add.rectangle(W / 2, H / 2, W, H, 0xffe2a0, tier === 3 ? 0.3 : 0.18)
      .setDepth(68);
    this.tweens.add({ targets: flash, alpha: 0, duration: 650, onComplete: () => flash.destroy() });
    if (!this.reducedMotion()) {
      this.cameras.main.shake(tier === 3 ? 420 : 260, tier === 3 ? 0.009 : 0.005);
    }
    for (let i = 0; i < 2; i++) {
      const ring = this.add.graphics().setDepth(67).setPosition(cx, cy);
      ring.lineStyle(7 - i * 2, i ? 0xfff3d6 : 0xf5c542, 0.85);
      ring.strokeCircle(0, 0, 70);
      ring.setScale(0.25).setAlpha(0.9);
      this.tweens.add({
        targets: ring, scale: tier === 3 ? 10 : 7.5, alpha: 0,
        duration: 780 + i * 220, delay: i * 130, ease: 'Quad.easeOut',
        onComplete: () => ring.destroy(),
      });
    }
    // 五点齐爆：粒子铺满全屏宽度，不只在横幅底下热闹
    for (let i = 0; i < 5; i++) {
      this.time.delayedCall(i * 130, () => {
        const x = W * (0.12 + i * 0.19);
        this.coinEmitter.explode(tier === 3 ? 26 : 17, x, H * (0.34 + (i % 2) * 0.16));
        this.sparkEmitter.explode(tier === 3 ? 16 : 10, x, H * 0.3);
      });
    }
    this.confettiEmitter.start();
    this.coinRainEmitter.start();
    this.time.delayedCall(tier === 3 ? 2600 : 1700, () => {
      if (!this.partyOn) { this.confettiEmitter.stop(); this.coinRainEmitter.stop(); }
    });
    this.queue.forEach((guest, i) => this.tweens.add({
      targets: guest.c, y: guest.c.y - 34, duration: 210, delay: i * 40,
      yoyo: true, ease: 'Quad.easeOut',
    }));
    this.ownerWave();
  }

  private dismissGrand(): void {
    if (this.grandSkip) {
      document.removeEventListener('pointerdown', this.grandSkip, true);
      this.grandSkip = null;
    }
    const box = this.grandBox;
    if (!box) return;
    this.grandBox = null;
    this.tweens.killTweensOf(box);
    this.tweens.add({
      targets: box, alpha: 0, scale: box.scale * 0.92, duration: 160,
      onComplete: () => box.destroy(),
    });
    if (!this.partyOn) { this.confettiEmitter.stop(); this.coinRainEmitter.stop(); }
  }

  /** 大横幅 + 大数字滚动：prestige 星星总量、派对倍率都走这里。 */
  private grandMoment(tier: 2 | 3, title: string, sub: string,
    big?: { from: number; to: number; prefix?: string; suffix?: string }): void {
    this.lastCelebrateAt = Date.now();
    this.lastGrandAt = Date.now();
    if (this.celebrateBox) { this.tweens.killTweensOf(this.celebrateBox); this.celebrateBox.destroy(); this.celebrateBox = null; }
    this.dismissGrand();
    this.grandBurst(tier);
    const bh = big ? 252 : 196;
    const g = this.add.graphics();
    g.fillStyle(0xfff8ee, 0.98); g.fillRoundedRect(-390, -bh / 2, 780, bh, 36);
    g.lineStyle(8, 0xf5c542, 1); g.strokeRoundedRect(-390, -bh / 2, 780, bh, 36);
    g.lineStyle(3, 0xffe9a8, 0.9); g.strokeRoundedRect(-372, -bh / 2 + 18, 744, bh - 36, 28);
    const t1 = this.add.text(0, big ? -bh / 2 + 52 : -42, title, {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '58px', color: '#b5524a',
      align: 'center', wordWrap: { width: 720 },
    }).setOrigin(0.5);
    const parts: Phaser.GameObjects.GameObject[] = [g, t1];
    if (big) {
      const bigTxt = this.add.text(0, 14, '', {
        fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '96px', color: '#c9931a',
        stroke: '#fff3d6', strokeThickness: 8,
      }).setOrigin(0.5);
      parts.push(bigTxt);
      const counter = { v: big.from };
      const renderBig = () => {
        if (!bigTxt.active) return; // 横幅已被跳过/顶掉：别对已销毁 Text setText（Canvas 渲染 null drawImage）
        const n = counter.v;
        bigTxt.setText(`${big.prefix ?? ''}${n >= 1000 ? this.fmtCoins(n) : Math.round(n)}${big.suffix ?? ''}`);
      };
      renderBig();
      this.tweens.add({
        targets: counter, v: big.to, duration: tier === 3 ? 1400 : 900,
        ease: 'Cubic.easeOut', onUpdate: renderBig,
        onComplete: () => {
          if (!bigTxt.active) return;
          renderBig();
          this.tweens.add({ targets: bigTxt, scale: 1.14, duration: 150, yoyo: true, ease: 'Back.easeOut' });
          this.sparkEmitter.explode(22, W / 2, H * 0.36);
        },
      });
    }
    const t2 = this.add.text(0, bh / 2 - 40, sub, {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '28px', color: '#8a5a3b',
      align: 'center', wordWrap: { width: 720 },
    }).setOrigin(0.5);
    parts.push(t2);
    const box = this.add.container(W / 2, H * 0.38, parts).setDepth(72).setScale(0.35).setAlpha(0);
    this.grandBox = box;
    this.tweens.add({ targets: box, scale: 1, alpha: 1, duration: 380, ease: 'Back.easeOut' });
    this.tweens.add({
      targets: box, alpha: 0, y: H * 0.33, delay: tier === 3 ? 3000 : 2300, duration: 450,
      onComplete: () => { box.destroy(); if (this.grandBox === box) this.grandBox = null; },
    });
    // 可跳过：350ms 后任意点按收起横幅（点按本身照常结算，不拦截）
    this.time.delayedCall(350, () => {
      if (this.grandBox !== box) return;
      this.grandSkip = () => this.dismissGrand();
      document.addEventListener('pointerdown', this.grandSkip, true);
    });
  }

  /** 从商店 DOM 读等级与收入（sync 不带等级）：驱动摊位外观、客流、里程碑。 */
  private readDomState(): void {
    const metas = document.querySelectorAll('.station .s-meta');
    if (metas.length < STATION_IDS.length) return;
    let changed = false;
    STATION_IDS.forEach((id, i) => {
      const text = metas[i]?.textContent ?? '';
      const om = text.match(/·\s*([\d.]+[KMBTQ]?)\/(?:sec|秒)/);
      if (om) this.outputs.set(id, `${om[1]}/${this.zh() ? '秒' : 's'}`);
      const m = text.match(/Lv\.(\d+)|(\d+)\s*级/);
      const level = m ? Number(m[1] ?? m[2]) : 0;
      const prev = this.levels.get(id) ?? 0;
      if (level !== prev) {
        this.levels.set(id, level);
        changed = true;
        if (this.baselineDone && tierOf(level) > tierOf(prev) && level >= 5) {
          this.celebrate(
            `${STATION_VISUAL[id].emoji} ${t('shop.level', { n: level })}`,
            this.zh() ? '摊位升级了！店面又大了一圈 🎉' : 'Stall upgraded — the café grew! 🎉',
          );
        }
      }
    });
    // owned/managers 也以 DOM 为准兜底（初始 sync 可能丢失，成长不能隐形）
    const hireBtns = document.querySelectorAll('.station .hire-btn');
    const domOwned = new Set(STATION_IDS.filter((id) => (this.levels.get(id) ?? 0) > 0));
    const domManagers = new Set(STATION_IDS.filter((_, i) => hireBtns[i]?.classList.contains('done')));
    if (domOwned.size !== this.owned.size || domManagers.size !== this.managers.size
      || [...domOwned].some((id) => !this.owned.has(id))) {
      this.owned = domOwned; this.managers = domManagers; changed = true;
      if (this.baselineDone) {
        if (this.prevManagers === 0 && this.managers.size >= 1) {
          this.celebrate(
            this.zh() ? '🐾 首位店员入职！' : '🐾 First staff hired!',
            this.zh() ? '咖啡馆热闹起来了，顾客变多了 🎉' : 'The café is buzzing — more guests! 🎉',
          );
        } else if (this.prevOwned < 4 && this.owned.size >= 4) {
          this.celebrate(
            this.zh() ? '🏪 4 个站点！' : '🏪 4 stations!',
            this.zh() ? '店面扩大了，桌椅灯串都加上了 🎉' : 'The café expanded — tables & lights! 🎉',
          );
        }
      }
      this.prevOwned = this.owned.size;
      this.prevManagers = this.managers.size;
    }
    const rateText = document.getElementById('rate')?.textContent ?? '';
    const rm = rateText.match(/([\d.]+)\s*([KMBTQ]?)/);
    const rate = rm ? Number(rm[1]) * ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12, Q: 1e15 }[rm[2]] ?? 1) : 0;
    this.crowdScore = this.managers.size * 1.5 + this.owned.size * 0.7 + Math.log10(rate + 1);
    const wantAmbient = Math.max(0, Math.min(this.ambient.length,
      Math.floor(this.crowdScore) - (this.managers.size === 0 ? 2 : 0)));
    if (wantAmbient !== this.ambientShown) {
      this.ambientShown = wantAmbient;
      this.ambient.forEach((c, i) => {
        const show = i < wantAmbient;
        if (show && !c.visible) {
          c.setVisible(true).setAlpha(0);
          this.tweens.add({ targets: c, alpha: 1, duration: 500 });
        } else if (!show) c.setVisible(false);
      });
    }
    if (changed) { this.layoutStations(); this.refreshDecor(); }
    if (!this.baselineDone) {
      this.baselineDone = true;
      this.prevOwned = this.owned.size;
      this.prevManagers = this.managers.size;
    }
  }

  // ---------- 张力演出：限时大单 + 猫咪派对 ----------
  private fmtCoins(n: number): string {
    const units: [number, string][] = [[1e15, 'Qa'], [1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    for (const [v, u] of units) if (n >= v) return `${(n / v).toFixed(n / v >= 100 ? 0 : 1)}${u}`;
    return `${Math.round(n)}`;
  }

  /** 派对药丸单源渲染：唯一药丸 = DOM #event-timer，文案只认演出板。
   *  主循环每 100ms 会按旧口径覆写该元素，MutationObserver 在绘制前
   *  把它改回演出板口径（微任务先于 paint，无闪烁打架）。同时钳制
   *  右缘：right 8px + max-width + 省略号，手机上不再被裁。 */
  private installPartyPill(): void {
    const el = document.getElementById('event-timer');
    if (!el) return;
    this.partyPillEl = el;
    // right/top 由 HUD layoutOverlays 锚定画布矩形, 这里不写死 stage 角落
    Object.assign(el.style, {
      maxWidth: 'calc(100% - 16px)',
      boxSizing: 'border-box', whiteSpace: 'nowrap', overflow: 'hidden',
      textOverflow: 'ellipsis', fontSize: 'clamp(11px, 3.4vw, 13px)',
    });
    this.pillObserver = new MutationObserver(() => this.renderPartyPill());
    this.pillObserver.observe(el, {
      childList: true, characterData: true, subtree: true,
      attributes: true, attributeFilter: ['style'],
    });
    // miss 零收益：主流程仍会飞一枚金币，拦下它（+0 飘字 HUD 已自拦）
    this.flyObserver = new MutationObserver((muts) => {
      if (Date.now() - this.lastMissAt > 400) return;
      for (const m of muts) {
        m.addedNodes.forEach((n) => {
          if (n instanceof HTMLElement && n.classList.contains('fly-coin')) n.remove();
        });
      }
    });
    this.flyObserver.observe(document.body, { childList: true });
    this.renderPartyPill();
  }

  private renderPartyPill(): void {
    const el = this.partyPillEl;
    if (!el) return;
    const b = getTensionBoard();
    const zh = this.zh();
    let text = '';
    if (b.partyLeftSec > 0) {
      const n = Math.ceil(b.partyLeftSec);
      text = zh ? `🎉 派对中 ×${b.partyMult} · 剩${n}s`
        : `🎉 Party ×${b.partyMult} · ${n}s left`;
      el.style.background = '#b5524a';
      el.style.color = '#ffffff';
    } else if (b.partyInSec > 0) {
      const n = Math.ceil(b.partyInSec);
      const mm = `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
      text = zh ? `🐱 派对 ×${b.partyMult} · ${mm}后`
        : `🐱 Party ×${b.partyMult} in ${mm}`;
      el.style.background = 'rgba(74,50,32,.72)';
      el.style.color = '#ffe9a8';
    }
    if (b.paused && text) text += ' ⏸';
    const display = text ? 'block' : 'none';
    if (el.textContent !== text) el.textContent = text;
    if (el.style.display !== display) el.style.display = display;
  }

  private pollTension(): void {
    // 弹窗停表：故事/二选一/任何模态弹窗（.overlay.on）打开即暂停
    // 大单与派对计时，关弹窗恢复（economy tick 顺延截止时刻）。
    setTensionPaused(document.querySelector('.overlay.on') !== null);
    const b = getTensionBoard();
    this.renderPartyPill();
    // 派对开关（状态边沿触发，刷新页面正赶上派对也照常演出）
    if (b.partyLeftSec > 0 && !this.partyOn) this.startParty(b.partyMult, b.partyLeftSec, b);
    else if (b.partyLeftSec <= 0 && this.partyOn) this.endParty();
    // 大单：出现/进度/结算
    if (b.order) {
      if (!this.vip || this.vip.seq !== b.order.seq) this.spawnVip(b.order);
      else this.updateVip(b.order);
    } else if (this.vip && !this.vip.leaving) {
      if (b.lastKind === 'bigOrderDone') this.resolveVip(true, b.lastBounty);
      else if (b.lastKind === 'bigOrderFailed') this.resolveVip(false, 0);
      else { this.vip.c.destroy(); this.vip = null; } // 声望重置等：静默撤场
    }
  }

  private spawnVip(order: { seq: number; target: number; progress: number; bounty: number; leftSec: number }): void {
    this.vip?.c.destroy();
    const c = this.add.container(W + 100, 618).setDepth(27);
    const shadow = this.add.ellipse(0, 2, 118, 24, 0x5a3a20, 0.3);
    const ring = this.add.graphics();
    ring.lineStyle(6, 0xf5c542, 0.95); ring.strokeEllipse(0, 2, 132, 32);
    this.tweens.add({ targets: ring, alpha: 0.35, scale: 1.16, duration: 420, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    const img = this.add.image(0, -98, this.catKey('cat-manager-2', 7));
    this.fitHeight(img, 196);
    img.setTint(0xffe2a8);
    const gear = this.customerGear(8, true).setScale(196 / 168);
    const briefcase = this.add.text(74, -58, '🧳', { fontSize: '46px' }).setOrigin(0.5);
    this.tweens.add({ targets: img, y: -106, duration: 540, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    // 头顶气泡：进度 + 倒计时 + 赏金，一眼看清紧张在哪
    const bubble = this.add.container(-8, -284);
    const bg = this.add.graphics();
    bg.fillStyle(0xfff8ee, 0.98); bg.fillRoundedRect(-112, -62, 224, 124, 22);
    bg.lineStyle(5, 0xf5c542, 1); bg.strokeRoundedRect(-112, -62, 224, 124, 22);
    bg.fillTriangle(-12, 60, 16, 60, 2, 82);
    const label = this.add.text(0, -38, '', {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '27px', color: '#8a5a3b',
    }).setOrigin(0.5);
    const timer = this.add.text(0, -2, '', {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '34px', color: '#b5524a',
    }).setOrigin(0.5);
    const bountyTxt = this.add.text(0, 34, '', {
      fontFamily: 'Georgia, serif', fontStyle: 'bold', fontSize: '23px', color: '#c9931a',
    }).setOrigin(0.5);
    bubble.add([bg, label, timer, bountyTxt]);
    this.tweens.add({ targets: bubble, scale: 1.05, duration: 480, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    const bar = this.add.graphics().setPosition(-8, -188);
    c.add([shadow, ring, img, gear, briefcase, bar, bubble]);
    this.vip = { seq: order.seq, c, img, label, timer, bountyTxt, bar, shownProgress: -1, leaving: false };
    this.tweens.add({ targets: c, x: 856, duration: 620, ease: 'Sine.easeOut' });
    this.celebrate(t('event.bigOrder.name'), t('event.bigOrder.arrive', {
      target: order.target, seconds: Math.ceil(order.leftSec), bounty: this.fmtCoins(order.bounty),
    }));
    this.updateVip(order);
  }

  private updateVip(order: { target: number; progress: number; bounty: number; leftSec: number }): void {
    const v = this.vip;
    if (!v || v.leaving) return;
    const done = Math.min(order.target, Math.floor(order.progress));
    v.label.setText(t('event.bigOrder.progress', { progress: done, target: order.target }));
    const left = Math.ceil(order.leftSec);
    const paused = getTensionBoard().paused;
    v.timer.setText(paused ? `⏸ ${left}s` : `⏰ ${left}s`)
      .setColor(left <= 10 && !paused ? '#d92b2b' : '#b5524a');
    v.bountyTxt.setText(t('event.bigOrder.bounty', { bounty: this.fmtCoins(order.bounty) }));
    const ratio = Math.min(1, order.progress / order.target);
    v.bar.clear();
    v.bar.fillStyle(0x5a3a20, 0.55); v.bar.fillRoundedRect(-100, -8, 200, 16, 8);
    v.bar.fillStyle(ratio > 0.75 ? 0xf5c542 : 0x7fb069, 0.98);
    v.bar.fillRoundedRect(-100, -8, Math.max(16, 200 * ratio), 16, 8);
    if (done !== v.shownProgress) {
      v.shownProgress = done;
      if (done > 0) this.tweens.add({ targets: v.c, scale: 1.07, duration: 110, yoyo: true, ease: 'Quad.easeOut' });
    }
    if (left <= 10) v.c.setX(856 + Math.sin(this.time.now / 55) * 3); // 末段抖动催人
  }

  private resolveVip(done: boolean, bounty: number): void {
    const v = this.vip;
    if (!v) return;
    v.leaving = true;
    const { x, y } = v.c;
    if (done) {
      // 截图时刻：金币雨 + 彩带 + 横幅 + 全场跳
      this.coinRainEmitter.start();
      this.confettiEmitter.start();
      this.time.delayedCall(1500, () => { if (!this.partyOn) { this.coinRainEmitter.stop(); this.confettiEmitter.stop(); } });
      this.celebrate(t('event.bigOrder.done'),
        t('event.bigOrder.doneSub', { bounty: this.fmtCoins(bounty) }));
      this.flyCoins(x, y - 120, 10);
      this.coinEmitter.explode(26, x, y - 110);
      v.label.setText('💛💛💛'); v.timer.setText(`+${this.fmtCoins(bounty)} 🪙`);
      this.tweens.add({ targets: v.c, y: y - 44, duration: 220, yoyo: true, repeat: 2, ease: 'Quad.easeOut' });
      this.tweens.add({
        targets: v.c, x: W + 120, duration: 1100, delay: 650, ease: 'Sine.easeIn',
        onComplete: () => { v.c.destroy(); if (this.vip === v) this.vip = null; },
      });
    } else {
      // 溜走动画：灰脸 + 掉头 + 一溜烟尘窜出左门，不扣本金只丢赏金
      v.img.setTint(0xbfb3a4).setFlipX(true);
      v.label.setText('💨'); v.timer.setText(''); v.bountyTxt.setText('');
      this.floater(W / 2, 300, t('event.bigOrder.failed'), 27, '#d8c8b0');
      for (let i = 0; i < 4; i++) {
        this.time.delayedCall(280 + i * 190, () => {
          if (v.c.active) this.floater(v.c.x + 56, v.c.y - 60, '💨', 34, '#d8c8b0');
        });
      }
      this.tweens.add({ targets: v.c, scaleX: 0.92, scaleY: 1.06, duration: 180, yoyo: true });
      this.tweens.add({
        targets: v.c, x: -140, duration: 1050, delay: 280, ease: 'Quad.easeIn',
        onComplete: () => { v.c.destroy(); if (this.vip === v) this.vip = null; },
      });
    }
  }

  private startParty(mult: number, leftSec: number,
    b: { lastBonus: string; lastBonusCoins: number }): void {
    this.partyOn = true;
    this.showPartyDecor();
    this.tweens.add({ targets: this.rushOverlay, alpha: 0.06, duration: 500 }); // 薄暖罩, 不发白
    this.confettiEmitter.start();
    this.coinRainEmitter.start();
    this.grandMoment(2, t('event.party.name'),
      t('event.party.desc', { mult, seconds: Math.ceil(leftSec) }),
      { from: 1, to: mult, prefix: '×' });
    // 派对高潮第二波：剩 5 秒再爆一次，把「快结束快点」顶到台面上
    this.partyClimaxTimer?.remove(false);
    if (leftSec > 10) {
      this.partyClimaxTimer = this.time.delayedCall((leftSec - 5) * 1000, () => {
        if (!this.partyOn) return;
        this.grandBurst(2);
        this.floater(W / 2, 300, this.zh() ? `🎉 最后冲刺 ×${mult}！` : `🎉 Final rush ×${mult}!`, 44, '#ffd75d');
      });
    }
    if (b.lastBonus === 'vipCat') {
      this.floater(W / 2, 330, `${t('event.vipCat.title')} +${this.fmtCoins(b.lastBonusCoins)} 🪙`, 32, '#ffd75d');
    } else if (b.lastBonus === 'goldenPaw') {
      this.floater(W / 2, 330, t('event.goldenPaw.title'), 32, '#ffd75d');
    } else if (b.lastBonus === 'luckyNap') {
      this.floater(W / 2, 330, t('event.luckyNap.title'), 32, '#d8e6f6');
    }
    // 顾客涌入：队列立刻补满 + 背景客全显 + 路人连串进店
    while (this.queue.length < SLOTS.length) this.spawnGuest();
    this.ambient.forEach((c) => c.setVisible(true).setAlpha(1));
    for (let i = 0; i < 3; i++) this.time.delayedCall(i * 450, () => { if (this.partyOn) this.spawnWalker(); });
    // 全场猫跳舞：队列/店员/店长/背景客一起左右摇摆
    const dancers: Phaser.GameObjects.Container[] = [
      ...this.queue.map((g) => g.c), ...this.staff.map((c) => c.c),
      this.owner, ...this.ambient,
    ];
    dancers.forEach((c, i) => {
      this.danceTweens.push(this.tweens.add({
        targets: c, rotation: i % 2 ? 0.07 : -0.07,
        duration: 240 + (i % 4) * 35, yoyo: true, repeat: -1,
        delay: i * 45, ease: 'Sine.easeInOut',
      }));
    });
  }

  /** 派对热闹感靠彩旗+金边框+跳舞+彩带，不靠全屏白罩。 */
  private showPartyDecor(): void {
    this.partyDecor?.destroy();
    const c = this.add.container(0, -70).setDepth(45).setAlpha(0);
    const g = this.add.graphics();
    const flagColors = [0xc96f4a, 0xf5c542, 0x8aa873, 0xd98a94, 0xdfa94e, 0xb5524a];
    for (let row = 0; row < 2; row++) {
      const y0 = 26 + row * 52;
      g.lineStyle(3, OUTLINE, 0.55);
      g.beginPath(); g.moveTo(-10, y0);
      g.lineTo(W / 2, y0 + 54); g.lineTo(W + 10, y0); g.strokePath();
      for (let i = 0; i < 22; i++) {
        const t = (i + 0.5) / 22;
        const x = t * W;
        const y = y0 + Math.sin(t * Math.PI) * 54;
        g.fillStyle(flagColors[(i + row * 3) % flagColors.length], 0.96);
        g.fillTriangle(x - 15, y, x + 15, y, x, y + 34);
        g.lineStyle(2, OUTLINE, 0.4);
        g.strokeTriangle(x - 15, y, x + 15, y, x, y + 34);
      }
    }
    // 金色边框光（呼吸），框住画面不糊中心
    const frame = this.add.graphics();
    frame.lineStyle(10, 0xf5c542, 0.5);
    frame.strokeRoundedRect(7, 7, W - 14, H - 14, 26);
    frame.lineStyle(3, 0xffe9a8, 0.8);
    frame.strokeRoundedRect(14, 14, W - 28, H - 28, 22);
    c.add([g, frame]);
    this.partyDecor = c;
    this.tweens.add({ targets: c, y: 0, alpha: 1, duration: 450, ease: 'Back.easeOut' });
    this.tweens.add({ targets: frame, alpha: 0.45, duration: 620, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    this.tweens.add({ targets: g, y: 5, duration: 780, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
  }

  private endParty(): void {
    this.partyOn = false;
    this.partyClimaxTimer?.remove(false);
    this.partyClimaxTimer = null;
    if (this.partyDecor) {
      const decor = this.partyDecor;
      this.partyDecor = null;
      this.tweens.add({
        targets: decor, y: -70, alpha: 0, duration: 420, ease: 'Sine.easeIn',
        onComplete: () => decor.destroy(),
      });
    }
    this.tweens.add({ targets: this.rushOverlay, alpha: 0, duration: 700 });
    this.confettiEmitter.stop();
    this.coinRainEmitter.stop();
    this.danceTweens.forEach((tw) => tw.stop());
    this.danceTweens = [];
    [...this.queue.map((g) => g.c), ...this.staff.map((c) => c.c), this.owner, ...this.ambient]
      .forEach((c) => c.setRotation(0));
    this.ambient.forEach((c, i) => c.setVisible(i < this.ambientShown));
  }

  // ---------- combo ----------
  private bumpCombo(hit: boolean): void {
    const prev = this.chain;
    // 点非目标不扣 combo (与 sim 一致): 只有排队顾客带脉冲圈是可点目标
    this.chain = hit ? this.chain + 1 : this.chain;
    if (hit && Math.floor(prev / TAP_RULES.comboRushAt) < Math.floor(this.chain / TAP_RULES.comboRushAt)) {
      this.startMiniRush();
    } else if (hit && Math.floor(this.chain) > 0 && Math.floor(this.chain) % 10 === 0
      && Math.floor(prev) % 10 !== 0) {
      this.floater(W / 2, 262, this.zh() ? `🔥 ${Math.floor(this.chain)} 连击!` : `🔥 ${Math.floor(this.chain)} COMBO!`, 40, '#ffb347');
    }
    if (!hit) return; // miss 只走 missFeedback 引导, combo 显示不动
    this.drawCombo(true);
    if (hit) {
      this.tweens.killTweensOf(this.comboTxt);
      this.comboTxt.setScale(1).setAlpha(1).setY(COMBO_Y);
      this.tweens.add({ targets: this.comboTxt, scale: 1.18, duration: 90, yoyo: true, ease: 'Quad.easeOut' });
    }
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
    const comboText = this.zh() ? `🔥 ${n} 连击 +${pct}%` : `🔥 ${n} COMBO +${pct}%`;
    if (force || this.comboTxt.text !== comboText) {
      this.comboTxt.setText(comboText).setFontSize(size).setColor(color).setAlpha(1);
    }
    // 链条进度条（居中于 combo 大字下方）：满 25 触发 Rush
    const w = 230 * Math.min(1, this.chain / TAP_RULES.comboRushAt);
    const barY = COMBO_Y + size + 22;
    this.comboBar.clear();
    this.comboBar.fillStyle(0x5a3a20, 0.55); this.comboBar.fillRoundedRect(W / 2 - 115, barY, 230, 11, 5);
    this.comboBar.fillStyle(this.chain >= 25 ? 0xffd75d : 0xff8c42, 0.95);
    this.comboBar.fillRoundedRect(W / 2 - 115, barY, Math.max(11, w), 11, 5);
  }

  private breakCombo(): void {
    this.floater(W / 2, COMBO_Y - 18, this.zh() ? '连击断了 💨' : 'combo lost 💨', 24, '#d8c8b0');
    this.tweens.add({ targets: this.comboTxt, alpha: 0, y: COMBO_Y + 16, duration: 420,
      onComplete: () => { this.comboTxt.setY(COMBO_Y); this.chainShown = false; this.comboBar.clear(); } });
  }

  private startMiniRush(): void {
    this.miniRushUntil = this.time.now + TAP_RULES.comboRushSec * 1000;
    this.tweens.add({ targets: this.miniRushOverlay, alpha: 0.07, duration: 350 });
    this.time.delayedCall(TAP_RULES.comboRushSec * 1000,
      () => this.tweens.add({ targets: this.miniRushOverlay, alpha: 0, duration: 700 }));
    const banner = this.add.text(W / 2, H * 0.34, this.zh() ? '🔥 高峰 ×3 🔥' : '🔥 RUSH ×3 🔥', {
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
  private makeCatContainer(key: string, idx: number, height: number, trayEmoji: string, staff = false):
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
    const plate = this.add.ellipse(0, 8, 64, 14, 0xfff3d6, 1).setStrokeStyle(2.5, OUTLINE, 0.5);
    const cup = this.add.text(0, -8, trayEmoji, { fontSize: '30px' }).setOrigin(0.5);
    tray.add([plate, cup]);
    this.tweens.add({ targets: tray, y: tray.y - 5, rotation: 0.06, duration: 380, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    const parts: Phaser.GameObjects.GameObject[] = [shadow, tail, img, tray];
    if (staff) {
      // 店员标志：白厨师帽 + 红领巾（顾客是彩帽毛衣挎包，一眼分开）
      const u = height / 122;
      const toque = this.add.graphics();
      toque.fillStyle(0xffffff, 1);
      toque.fillCircle(-19 * u, -116 * u, 17 * u);
      toque.fillCircle(0, -126 * u, 20 * u);
      toque.fillCircle(19 * u, -116 * u, 17 * u);
      toque.fillRoundedRect(-27 * u, -114 * u, 54 * u, 17 * u, 6 * u);
      toque.fillStyle(0xf3e2c2, 0.8); // 帽侧阴影, 不再纯白 blob
      toque.fillCircle(19 * u, -114 * u, 15 * u);
      toque.lineStyle(3, OUTLINE, 0.4);
      toque.strokeRoundedRect(-27 * u, -114 * u, 54 * u, 17 * u, 6 * u);
      toque.strokeCircle(0, -126 * u, 20 * u);
      toque.fillStyle(0xb5524a, 1);
      toque.fillTriangle(-13 * u, -72 * u, 13 * u, -72 * u, 0, -52 * u);
      parts.push(toque);
    }
    c.add(parts);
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
    const { c, img } = this.makeCatContainer('cat-owner', 0, 164, '☕');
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
      this.tweens.add({ targets: c, y: H * 0.76 - 6, duration: 170, yoyo: true, repeat: 4, ease: 'Sine.easeInOut',
        onComplete: () => c.setY(H * 0.76) });
    };
    this.time.delayedCall(1400, stroll);
  }

  private ownerWaving = false;
  private ownerWave(): void {
    if (this.ownerWaving) return; // 连点时防挤压 tween 叠加把店长拉变形
    this.ownerWaving = true;
    const s = this.ownerImg.scaleX;
    const homeY = H * 0.76; // 固定回家坐标，连点不许把店长一步步顶上天花板
    this.tweens.add({
      targets: this.ownerImg, scaleX: s * 1.1, rotation: 0.07, duration: 95, yoyo: true,
      onComplete: () => { this.ownerImg.setScale(s, this.ownerImg.scaleY).setRotation(0); this.ownerWaving = false; },
    });
    this.tweens.add({
      targets: this.owner, y: homeY - 12, duration: 130, yoyo: true, ease: 'Quad.easeOut',
      onComplete: () => this.owner.setY(homeY),
    });
  }

  private layoutCats(): void {
    const want = STATION_IDS.filter((id) => this.managers.has(id));
    while (this.staff.length < want.length) {
      const i = this.staff.length;
      const { c, img } = this.makeCatContainer(`cat-manager-${(i % 4) + 1}`, i + 1, 122, ['🥛', '☕', '🥐', '🍰'][i % 4], true);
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
    const stationX = stationXOf(cat.stationIdx);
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
        fontFamily: '"PingFang SC", "Microsoft YaHei", sans-serif', fontStyle: 'bold',
        stroke: '#5a3a20', strokeThickness: 5,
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

  // ---------- 站点摊位（经营做进场景：开站长摊位、雇经理猫上岗、产出飘字） ----------
  private layoutStations(): void {
    const nextId = STATION_IDS.find((id) => !this.owned.has(id));
    STATION_IDS.forEach((id, i) => {
      let parts = this.stationParts.get(id);
      if (!parts) {
        const key = this.textures.exists(`station-${id}`) && this.textures.get(`station-${id}`).key !== '__MISSING'
          ? `station-${id}` : `station-fallback-${id}`;
        const decor = this.add.graphics();
        const img = this.add.image(0, 0, key);
        // 摊位猫店员：雇经理后站在柜台后忙碌（ bobbing + 倾斜），未雇不出现
        const catImg = this.add.image(0, -39, this.catKey(`cat-manager-${(i % 4) + 1}`, i + 1));
        this.fitHeight(catImg, 78);
        const toque = this.add.graphics();
        toque.fillStyle(0xffffff, 1);
        toque.fillCircle(-13, -80, 12); toque.fillCircle(0, -87, 14); toque.fillCircle(13, -80, 12);
        toque.fillRoundedRect(-19, -79, 38, 12, 5);
        toque.lineStyle(2.5, OUTLINE, 0.4); toque.strokeRoundedRect(-19, -79, 38, 12, 5);
        const cat = this.add.container(34, 14, [catImg, toque]).setVisible(false).setScale(0.85);
        const front = this.add.graphics();
        const sign = this.add.text(0, 0, '', {
          fontFamily: '"PingFang SC", "Microsoft YaHei", Georgia, serif', fontStyle: 'bold',
          fontSize: '19px', color: '#fff3d6',
          backgroundColor: '#8a5a3b', padding: { x: 8, y: 3 },
        }).setOrigin(0.5);
        const c = this.add.container(stationXOf(i), STATION_Y,
          [decor, img, cat, front, sign]).setDepth(13);
        parts = {
          c, img, decor, front, sign, cat, catImg,
          level: -1, tier: -1, owned: false, manager: false, next: false,
        };
        this.stationParts.set(id, parts);
        this.stationSprites.set(id, c);
      }
      const has = this.owned.has(id);
      const level = has ? Math.max(1, this.levels.get(id) ?? 1) : 0;
      const manager = has && this.managers.has(id);
      const next = id === nextId;
      if (parts.level === level && parts.owned === has
        && parts.manager === manager && parts.next === next) return;
      parts.level = level; parts.owned = has; parts.tier = tierOf(level);
      parts.manager = manager; parts.next = next;
      this.drawStation(id, parts);
    });
    this.layoutCats();
    this.refreshDecor();
  }

  private drawStation(id: StationId, p: StationParts): void {
    const { decor: g, front: fg, img, sign, c, cat } = p;
    const tier = p.tier;
    g.clear(); fg.clear();
    this.tweens.killTweensOf(sign);
    sign.setScale(1);
    // 地面影子：摊位落在地板上，不飘
    g.fillStyle(0x5a3a20, 0.22); g.fillEllipse(0, 48, 116, 20);
    if (!p.owned) {
      // 未开：空位虚线框 + 剪影；下一个要开的金框脉冲招牌写明名字
      const hot = p.next;
      this.fitHeight(img, 104);
      img.setPosition(0, -52).setAlpha(hot ? 0.68 : 0.46)
        .setTint(hot ? 0xd8c8a8 : 0x9a8a76);
      cat.setVisible(false);
      g.fillStyle(0xfff8ee, hot ? 0.34 : 0.2);
      g.fillRoundedRect(-54, -112, 108, 156, 14);
      g.lineStyle(5, hot ? 0xf5c542 : 0xa9744f, hot ? 1 : 0.7);
      for (let x = -52; x < 52; x += 16) { // 虚线框（上下边）
        g.lineBetween(x, -112, x + 9, -112);
        g.lineBetween(x, 44, x + 9, 44);
      }
      for (let y = -112; y < 44; y += 16) { // 虚线框（左右边）
        g.lineBetween(-54, y, -54, y + 9);
        g.lineBetween(54, y, 54, y + 9);
      }
      sign.setVisible(true)
        .setText(hot
          ? `${STATION_VISUAL[id].emoji} ${t(`station.${id}.name`)}`
          : STATION_VISUAL[id].emoji)
        .setFontSize(hot ? 19 : 20)
        .setBackgroundColor(hot ? '#b5524a' : '#8a5a3b')
        .setPosition(0, 26);
      if (hot) {
        this.tweens.add({
          targets: sign, scale: 1.14, duration: 520, yoyo: true, repeat: -1,
          ease: 'Sine.easeInOut',
        });
      }
      c.setDepth(hot ? 13.5 : 12);
      return;
    }
    const imgH = 118 + tier * 14; // Lv1≈118 → Lv20+≈174，手机上也看得清成长
    const stallW = 102 + tier * 2;
    const topY = 8 - imgH;
    img.clearTint().setAlpha(1);
    this.fitHeight(img, imgH);
    img.setPosition(-8, 8 - imgH / 2);
    c.setDepth(13 + tier * 0.2);
    // 支柱（1 档起）+ 遮阳棚（条纹 + 波浪边）
    if (tier >= 1) {
      g.fillStyle(0x6b4a2f, 1);
      g.fillRect(-stallW / 2 + 1, topY - 4, 7, imgH);
      g.fillRect(stallW / 2 - 8, topY - 4, 7, imgH);
    }
    const awnY = topY - 18;
    const awnW = stallW + 14;
    const stripes = 6 + tier;
    for (let k = 0; k < stripes; k++) {
      g.fillStyle(k % 2 ? 0xfff3d6 : STATION_VISUAL[id].color, 1);
      const sx = -awnW / 2 + (awnW / stripes) * k;
      g.fillRect(sx, awnY, awnW / stripes + 1, 20);
      g.fillCircle(sx + awnW / stripes / 2, awnY + 20, awnW / stripes / 2);
    }
    g.lineStyle(3, 0x8a5a3b, 0.65);
    g.lineBetween(-awnW / 2, awnY, awnW / 2, awnY);
    // 灯串（2 档起）
    if (tier >= 2) {
      const bulbs = 4 + tier * 2;
      g.lineStyle(2.5, 0x8a5a3b, 0.8);
      g.beginPath();
      g.moveTo(-awnW / 2, awnY + 26);
      g.lineTo(0, awnY + 42);
      g.lineTo(awnW / 2, awnY + 26);
      g.strokePath();
      for (let k = 0; k <= bulbs; k++) {
        const tt = k / bulbs;
        const x = -awnW / 2 + tt * awnW;
        const y = awnY + 26 + Math.sin(tt * Math.PI) * 16;
        g.fillStyle(0xffd75d, 0.45); g.fillCircle(x, y + 6, 11);
        g.fillStyle(k % 2 ? 0xf2a7bb : 0xffd75d, 1); g.fillCircle(x, y + 6, 6);
      }
    }
    // 星星点缀（3 档起）+ 金边（4 档）
    if (tier >= 3) {
      g.fillStyle(0xffd75d, 1);
      for (const sx of [-stallW / 2 - 4, stallW / 2 + 4]) {
        const pts: { x: number; y: number }[] = [];
        for (let k = 0; k < 10; k++) {
          const r = k % 2 ? 6 : 14;
          const a = -Math.PI / 2 + (k * Math.PI) / 5;
          pts.push({ x: sx + Math.cos(a) * r, y: topY + 30 + Math.sin(a) * r });
        }
        g.fillPoints(pts, true);
      }
    }
    if (tier >= 4) {
      g.lineStyle(5, 0xf5c542, 1);
      g.strokeRoundedRect(-stallW / 2 - 7, awnY - 30, stallW + 14, imgH + 78, 18);
    }
    // 猫店员上岗：柜台后右侧忙碌 bobbing；没经理柜台后是空的，一眼看出差在哪
    cat.setVisible(p.manager);
    this.tweens.killTweensOf(cat);
    if (p.manager) {
      cat.setPosition(34, 14).setRotation(0);
      this.tweens.add({
        targets: cat, y: 6, rotation: 0.06, duration: 460, yoyo: true, repeat: -1,
        ease: 'Sine.easeInOut',
      });
    }
    // 柜台前板（盖住猫下半身 = 站在柜台后）+ 招牌挂前板
    fg.fillStyle(0x8a5a3b, 1);
    fg.fillRoundedRect(-stallW / 2, 10, stallW, 38, 8);
    fg.fillStyle(0xa9744f, 1);
    fg.fillRoundedRect(-stallW / 2 - 4, 4, stallW + 8, 14, 7);
    fg.fillStyle(0xfff3d6, 0.3);
    for (let k = 0; k < 3 + tier; k++) {
      fg.fillRect(-stallW / 2 + 8 + k * ((stallW - 16) / (2 + tier)), 34, 11, 9);
    }
    // 招牌挂遮阳棚上方：顾客排队挡不住等级，一眼看清每摊经营到哪
    sign.setVisible(true)
      .setText(`${STATION_VISUAL[id].emoji} ${t('shop.level', { n: p.level })}${p.manager ? ' 🐾' : ''}`)
      .setFontSize(18 + tier)
      .setBackgroundColor('#8a5a3b')
      .setPosition(0, awnY - 17);
  }

  private onFx(e: FxEvent): void {
    switch (e.type) {
      case 'lang': {
        this.decorStage = -1;
        this.refreshDecor();
        for (const [id, parts] of this.stationParts) {
          this.drawStation(id as StationId, parts);
        }
        this.drawCombo(true);
        this.renderPartyPill();
        break;
      }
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
        // 立刻长一级（DOM 轮询随后对账）：升档当场演出
        const prev = this.levels.get(e.stationId) ?? 0;
        this.levels.set(e.stationId, prev + 1);
        this.owned.add(e.stationId);
        this.layoutStations();
        const c = this.stationSprites.get(e.stationId);
        if (c) {
          this.tweens.add({ targets: c, scale: 1.28, duration: 170, yoyo: true, ease: 'Back.easeOut' });
          this.coinEmitter.explode(12, c.x, c.y - 70);
        }
        if (prev + 1 >= 5 && tierOf(prev + 1) > tierOf(prev)) {
          const id = e.stationId as StationId;
          this.celebrate(
            `${STATION_VISUAL[id]?.emoji ?? '🏪'} ${t('shop.level', { n: prev + 1 })}`,
            this.zh() ? '摊位升级了！店面又大了一圈 🎉' : 'Stall upgraded — the café grew! 🎉',
          );
        }
        break;
      }
      case 'hire': {
        // 全屏爆发（横幅与收入大数字在 HUD hireCelebration，不叠双横幅）
        const c = this.stationSprites.get(e.stationId);
        this.grandBurst(2, c?.x ?? W / 2, STATION_Y - 40);
        if (c) this.tweens.add({ targets: c, scale: 1.3, duration: 200, yoyo: true, ease: 'Back.easeOut' });
        break;
      }
      case 'grand': {
        if (e.kind === 'prestige') {
          this.grandMoment(3,
            this.zh() ? '⭐ 声望升级！' : '⭐ Prestige!',
            this.zh() ? `本轮 +${e.gain} ★ · 永久倍率提升，重新开张 ✨`
              : `+${e.gain} ★ this run · permanent multiplier up, reopened ✨`,
            { from: Math.max(0, e.total - e.gain), to: e.total, suffix: ' ★' });
        } else {
          this.grandMoment(2, `${e.icon} ${e.name}`,
            e.kind === 'dilemma'
              ? (this.zh() ? '抉择生效！路线倍率已更新 🔀' : 'Choice in effect — route multipliers updated 🔀')
              : (this.zh() ? '已选定生效！接下来每一杯都按新打法赚钱 ✨' : 'Locked in — every cup now earns the new way ✨'));
        }
        break;
      }
      case 'rush':
        this.tweens.add({ targets: this.rushOverlay, alpha: e.on ? 0.06 : 0, duration: 600 });
        if (e.on) {
          this.queue.forEach((g) => this.tweens.add(
            { targets: g.bubble, scale: 1.35, duration: 160, yoyo: true }));
          this.spawnGuest();
        }
        break;
      case 'prestige': {
        // 常驻发射器开 1.7 秒（≈170 粒，同旧 stopAfter 量级）后停发，
        // 已发粒子自然落完；不新建不销毁（销毁帧 null drawImage 实测）。
        this.starRainEmitter.start();
        this.time.delayedCall(1700, () => this.starRainEmitter.stop());
        // 大横幅+星星大数字由 HUD 在 render 拿到确切增量后发 grand 事件；
        // 900ms 没等到（渲染暂停等）就兜底出通用横幅，不许大时刻静默。
        const at = Date.now();
        this.time.delayedCall(900, () => {
          if (this.lastGrandAt < at) {
            this.grandMoment(3,
              this.zh() ? '⭐ 声望升级！' : '⭐ Prestige!',
              this.zh() ? '重新开张，星星让每一杯都更值钱 ✨' : 'Reopened — stars boost every cup ✨');
          }
        });
        this.prevOwned = 0; this.prevManagers = 0;
        break;
      }
      case 'milestone': {
        // 通用里程碑只做小演出；大横幅留给首店员/4 站点/声望/摊位升档
        if (Date.now() - this.lastCelebrateAt > 2600) {
          const flash = this.add.rectangle(W / 2, H / 2, W, H, 0xffe2a0, 0.11).setDepth(55);
          this.tweens.add({ targets: flash, alpha: 0, duration: 500, onComplete: () => flash.destroy() });
          this.coinEmitter.explode(22, W / 2, H * 0.45);
          this.floater(W / 2, 300, '🎉', 52, '#ffd75d');
        }
        break;
      }
      case 'sync': {
        // 场景 create 发的空 sync 会在 main 回应真实 sync 后才轮到自己处理，
        // 基线未建立前忽略空 sync，免得把刚同步的已购状态清掉（demo/老存档）
        if (!this.baselineDone && e.owned.length === 0 && e.managers.length === 0) break;
        const wasBaseline = this.baselineDone;
        this.owned = new Set(e.owned); this.managers = new Set(e.managers);
        this.layoutStations();
        if (wasBaseline) {
          if (this.prevManagers === 0 && this.managers.size >= 1) {
            this.celebrate(
              this.zh() ? '🐾 首位店员入职！' : '🐾 First staff hired!',
              this.zh() ? '咖啡馆热闹起来了，顾客变多了 🎉' : 'The café is buzzing — more guests! 🎉',
            );
          } else if (this.prevOwned < 4 && this.owned.size >= 4) {
            this.celebrate(
              this.zh() ? '🏪 4 个站点！' : '🏪 4 stations!',
              this.zh() ? '店面扩大了，桌椅灯串都加上了 🎉' : 'The café expanded — tables & lights! 🎉',
            );
          }
        }
        this.prevOwned = this.owned.size;
        this.prevManagers = this.managers.size;
        break;
      }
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
    mk('confetti', 16, 10, (g) => { // 单片圆角白纸片, 颜色全靠 tint(旧三色条纹显脏)
      g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(1, 1, 14, 8, 3); g.fill();
      g.fillStyle = 'rgba(90,58,32,.18)'; g.beginPath(); g.roundRect(1, 6, 14, 3, 2); g.fill();
    });
    mk('vignette', W, H, (g) => { // 暖暗角+顶部暖光: 全场同一光线
      const rg = g.createRadialGradient(W / 2, H * 0.46, H * 0.34, W / 2, H * 0.52, H * 0.92);
      rg.addColorStop(0, 'rgba(90,50,20,0)');
      rg.addColorStop(0.72, 'rgba(90,50,20,0.05)');
      rg.addColorStop(1, 'rgba(74,42,18,0.24)');
      g.fillStyle = rg; g.fillRect(0, 0, W, H);
      const lg = g.createLinearGradient(0, 0, 0, H * 0.4);
      lg.addColorStop(0, 'rgba(255,214,140,0.10)');
      lg.addColorStop(1, 'rgba(255,214,140,0)');
      g.fillStyle = lg; g.fillRect(0, 0, W, H * 0.4);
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
