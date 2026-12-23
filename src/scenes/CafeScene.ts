// 咖啡馆场景层（Phaser）：背景、已购站点陈列、猫店长+店员猫走动/呼吸、
// 客人气泡、蒸汽/闪光粒子、点按金币爆发、Rush 暖光、声望星星雨。
// 素材缺失时用 canvas 生成占位纹理（画猫/画咖啡馆），绝不崩、不黑屏。
import Phaser from 'phaser';
import { ASSET_PATHS, CAT_FALLBACK_COLORS, GUEST_BUBBLES, STATION_IDS, STATION_VISUAL, type StationId } from '../assets';
import { fx, type FxEvent } from './bridge';

const W = 960, H = 720;

export class CafeScene extends Phaser.Scene {
  private cats: Phaser.GameObjects.Image[] = [];
  private stationSprites = new Map<string, Phaser.GameObjects.Container>();
  private owned = new Set<string>();
  private managers = new Set<string>();
  private rushOverlay!: Phaser.GameObjects.Rectangle;
  private ownerCat!: Phaser.GameObjects.Image;
  private coinEmitter!: Phaser.GameObjects.Particles.ParticleEmitter;
  private offFx: (() => void) | null = null;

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
    // 背景
    if (this.textures.exists('bg') && this.textures.get('bg').key !== '__MISSING') {
      const bg = this.add.image(W / 2, H / 2, 'bg');
      const scale = Math.max(W / bg.width, H / bg.height);
      bg.setScale(scale);
    } else {
      this.add.image(W / 2, H / 2, 'bg-fallback');
    }
    this.rushOverlay = this.add.rectangle(W / 2, H / 2, W, H, 0xffb347, 0).setDepth(40);

    // 环境粒子：蒸汽/浮尘闪光
    this.add.particles(0, 0, 'spark', {
      x: { min: 60, max: W - 60 }, y: { min: H * 0.55, max: H * 0.8 },
      lifespan: { min: 1800, max: 3400 }, speedY: { min: -28, max: -12 },
      speedX: { min: -8, max: 8 }, scale: { start: 0.5, end: 0 },
      alpha: { start: 0.55, end: 0 }, frequency: 260, blendMode: 'ADD',
    }).setDepth(30);

    // 点按金币爆发（手动 explode）
    this.coinEmitter = this.add.particles(0, 0, this.textures.exists('icon-coin') && this.textures.get('icon-coin').key !== '__MISSING' ? 'icon-coin' : 'coin-fallback', {
      lifespan: { min: 450, max: 850 }, speed: { min: 90, max: 260 },
      gravityY: 420, scale: { start: 0.55, end: 0.2 }, emitting: false,
    }).setDepth(50);

    // 猫店长（中央柜台后）
    this.ownerCat = this.add.image(W / 2, H * 0.62, this.catKey('cat-owner', 0)).setDepth(20);
    this.fitHeight(this.ownerCat, 210);
    this.breathe(this.ownerCat);
    this.wander(this.ownerCat, W * 0.34, W * 0.66, H * 0.62);

    this.layoutStations();
    this.time.addEvent({ delay: 2600, loop: true, callback: () => this.guestBubble() });
    this.guestBubble();

    this.offFx = fx.on((e) => this.onFx(e));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.offFx?.());
    // 通知 UI 场景就绪，请同步一次拥有状态
    fx.emit({ type: 'sync', owned: [], managers: [] });
  }

  // ---------- 占位纹理 ----------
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
    g.beginPath(); g.ellipse(100, 138, 58, 48, 0, 0, 7); g.fill();          // 身体
    g.beginPath(); g.arc(100, 78, 46, 0, 7); g.fill();                     // 头
    for (const dx of [-34, 34]) {                                          // 耳朵
      g.beginPath(); g.moveTo(100 + dx - 16, 52); g.lineTo(100 + dx, 12); g.lineTo(100 + dx + 18, 50); g.closePath(); g.fill();
      g.fillStyle = '#f2a7bb';
      g.beginPath(); g.moveTo(100 + dx - 7, 48); g.lineTo(100 + dx, 26); g.lineTo(100 + dx + 9, 47); g.closePath(); g.fill();
      g.fillStyle = fur;
    }
    g.strokeStyle = fur; g.lineWidth = 13; g.lineCap = 'round';            // 尾巴
    g.beginPath(); g.moveTo(152, 160); g.quadraticCurveTo(192, 140, 184, 96); g.stroke();
    g.fillStyle = '#fff8ee'; g.beginPath(); g.ellipse(100, 150, 30, 32, 0, 0, 7); g.fill(); // 肚皮
    g.fillStyle = '#3a2a20';
    for (const dx of [-17, 17]) { g.beginPath(); g.arc(100 + dx, 76, 5.5, 0, 7); g.fill(); } // 眼
    g.fillStyle = '#e77a93'; g.beginPath(); g.ellipse(100, 88, 6, 4.5, 0, 0, 7); g.fill();   // 鼻
    g.strokeStyle = '#3a2a20'; g.lineWidth = 2.5;
    g.beginPath(); g.arc(94, 94, 6, 0.2, 2.4); g.stroke();
    g.beginPath(); g.arc(106, 94, 6, 0.7, 2.9); g.stroke();
    g.fillStyle = 'rgba(242,167,187,.65)';
    for (const dx of [-32, 32]) { g.beginPath(); g.ellipse(100 + dx, 92, 9, 6, 0, 0, 7); g.fill(); } // 腮红
    g.fillStyle = '#b5524a'; g.fillRect(72, 116, 56, 9);                   // 领结带
    g.fillStyle = '#f5c542'; g.beginPath(); g.arc(100, 128, 7, 0, 7); g.fill(); // 铃铛
  }
  private drawCafe(g: CanvasRenderingContext2D): void {
    const wall = g.createLinearGradient(0, 0, 0, H);
    wall.addColorStop(0, '#f7e3c3'); wall.addColorStop(0.62, '#f3d3a7'); wall.addColorStop(1, '#e8bd85');
    g.fillStyle = wall; g.fillRect(0, 0, W, H);
    g.fillStyle = '#a9744f'; g.fillRect(0, H * 0.8, W, H * 0.2);           // 地板
    g.strokeStyle = 'rgba(90,55,25,.35)'; g.lineWidth = 3;
    for (let x = 0; x < W; x += 96) { g.beginPath(); g.moveTo(x, H * 0.8); g.lineTo(x - 40, H); g.stroke(); }
    // 窗户
    for (const cx of [W * 0.16, W * 0.84]) {
      g.fillStyle = '#fff3d6'; g.beginPath(); g.roundRect(cx - 105, 70, 210, 250, 90); g.fill();
      g.strokeStyle = '#8a5a3b'; g.lineWidth = 10; g.stroke();
      g.beginPath(); g.moveTo(cx, 70); g.lineTo(cx, 320); g.stroke();
      g.fillStyle = '#ffd75d'; g.beginPath(); g.arc(cx - 42, 140, 26, 0, 7); g.fill();
      g.fillStyle = '#7fae5a'; g.beginPath(); g.ellipse(cx + 40, 300, 70, 26, 0, 0, 7); g.fill();
    }
    // 招牌
    g.fillStyle = '#8a5a3b'; g.beginPath(); g.roundRect(W / 2 - 190, 44, 380, 84, 24); g.fill();
    g.fillStyle = '#fff3d6'; g.font = 'bold 44px Georgia, serif'; g.textAlign = 'center';
    g.fillText('Cozy Cat Café', W / 2, 100);
    // 串灯
    g.strokeStyle = 'rgba(90,55,25,.6)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, 30); g.quadraticCurveTo(W / 2, 110, W, 30); g.stroke();
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, x = t * W, y = 30 + Math.sin(t * Math.PI) * 52;
      g.fillStyle = i % 2 ? '#ffd75d' : '#f2a7bb';
      g.beginPath(); g.arc(x, y + 10, 8, 0, 7); g.fill();
    }
    // 柜台
    g.fillStyle = '#b5524a'; g.beginPath(); g.roundRect(W * 0.22, H * 0.7, W * 0.56, 26, 12); g.fill();
    g.fillStyle = '#8a5a3b'; g.fillRect(W * 0.25, H * 0.7 + 24, W * 0.5, H * 0.13);
    g.fillStyle = 'rgba(255,243,214,.5)';
    for (let i = 0; i < 5; i++) g.fillRect(W * 0.28 + i * W * 0.095, H * 0.74, W * 0.06, H * 0.08);
    // 货架
    g.fillStyle = '#8a5a3b'; g.fillRect(W * 0.36, 196, W * 0.28, 12);
    g.font = '40px sans-serif';
    ['🫙', '🍯', '🧁', '🫖'].forEach((e, i) => g.fillText(e, W * 0.4 + i * W * 0.065, 192));
  }

  // ---------- 动画 ----------
  private breathe(img: Phaser.GameObjects.Image): void {
    const base = img.scaleY;
    this.tweens.add({ targets: img, scaleY: base * 1.035, duration: 1400, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
  }
  private wander(img: Phaser.GameObjects.Image, x0: number, x1: number, y: number): void {
    const step = () => {
      const nx = Phaser.Math.Between(x0, x1);
      img.setFlipX(nx < img.x);
      this.tweens.add({
        targets: img, x: nx, duration: Math.abs(nx - img.x) * 9 + 600, ease: 'Sine.easeInOut',
        onComplete: () => this.time.delayedCall(Phaser.Math.Between(900, 2600), step),
      });
      // 走动小颠
      this.tweens.add({ targets: img, y: y - 7, duration: 180, yoyo: true, repeat: 5, ease: 'Sine.easeInOut' });
    };
    this.time.delayedCall(Phaser.Math.Between(400, 1600), step);
  }
  private guestBubble(): void {
    const x = Phaser.Math.Between(90, W - 90), y = Phaser.Math.Between(H * 0.34, H * 0.52);
    const bubble = this.add.container(x, y).setDepth(35).setAlpha(0).setScale(0.4);
    const bg = this.add.graphics();
    bg.fillStyle(0xffffff, 0.94); bg.fillRoundedRect(-34, -30, 68, 56, 18);
    bg.fillTriangle(-8, 24, 10, 24, 0, 40);
    const txt = this.add.text(0, -3, Phaser.Utils.Array.GetRandom(GUEST_BUBBLES), { fontSize: '32px' }).setOrigin(0.5);
    bubble.add([bg, txt]);
    this.tweens.add({ targets: bubble, alpha: 1, scale: 1, y: y - 16, duration: 380, ease: 'Back.easeOut' });
    this.tweens.add({ targets: bubble, alpha: 0, y: y - 44, delay: 1900, duration: 500, onComplete: () => bubble.destroy() });
  }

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
  private layoutCats(): void {
    const want = [...this.managers];
    while (this.cats.length < want.length) {
      const i = this.cats.length;
      const cat = this.add.image(-70, H * 0.78, this.catKey(`cat-manager-${(i % 4) + 1}`, i + 1)).setDepth(18);
      this.fitHeight(cat, 118);
      this.breathe(cat);
      this.cats.push(cat);
      // 入场：从左侧跑进来
      this.tweens.add({ targets: cat, x: W * (0.16 + i * 0.1), duration: 900, ease: 'Back.easeOut',
        onComplete: () => this.wander(cat, 70, W - 70, H * 0.78) });
    }
    while (this.cats.length > want.length) this.cats.pop()?.destroy();
  }

  private onFx(e: FxEvent): void {
    switch (e.type) {
      case 'tap': {
        const x = e.x * W, y = e.y * H;
        this.coinEmitter.explode(7, x, y);
        const s = this.ownerCat.scaleX;
        this.tweens.add({ targets: this.ownerCat, scaleX: s * 1.12, scaleY: this.ownerCat.scaleY * 0.88, duration: 90, yoyo: true });
        break;
      }
      case 'buy': {
        const c = this.stationSprites.get(e.stationId);
        if (c) {
          this.tweens.add({ targets: c, scale: 1.45, duration: 160, yoyo: true, ease: 'Back.easeOut' });
          this.coinEmitter.explode(14, c.x, c.y - 30);
        }
        break;
      }
      case 'hire': this.coinEmitter.explode(18, W * 0.2, H * 0.7); break;
      case 'rush':
        this.tweens.add({ targets: this.rushOverlay, alpha: e.on ? 0.22 : 0, duration: 600 });
        if (e.on) for (let i = 0; i < 5; i++) this.time.delayedCall(i * 220, () => this.guestBubble());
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
        const flash = this.add.rectangle(W / 2, H / 2, W, H, 0xfff3c4, 0.55).setDepth(55);
        this.tweens.add({ targets: flash, alpha: 0, duration: 700, onComplete: () => flash.destroy() });
        this.coinEmitter.explode(26, W / 2, H * 0.45);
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
}
