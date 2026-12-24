// 猫咖战绩分享卡：竖版 1080×1350 游戏风格卡面，Canvas 绘制导出 PNG。
// 暖奶油底 + 咖啡馆底图 + 店长猫 + 遮阳棚 + 爪印 + 大数字（每秒收入）。
// 图片加载失败降级为纯绘制版，绝不抛错影响发奖判定（下载/分享失败都不发奖，
// 发奖只认 ads.ts 的真分享结果；独立下载不算分享、不发奖）。
export interface CafeShareData {
  lang: string;
  /** 每秒收入（原始值，分档用）与格式化文本（大数字展示）。 */
  perSecond: number;
  perSecondText: string;
  totalEarnedText: string;
  /** 站点总台数 / 猫店长数 / 星星数。 */
  stations: number;
  managers: number;
  stars: number;
}

interface Tier { color: string; deep: string; badge: [string, string]; headline: [string, string] }

// 按每秒收入分档（只决定卡面配色/称号，不碰任何经济数值）。
function tierOf(d: CafeShareData): Tier {
  if (d.perSecond >= 50000 || d.stars >= 50)
    return { color: '#e8a81c', deep: '#9a6a08', badge: ['传奇猫咖', 'LEGENDARY CAFÉ'], headline: ['金猫招手，客人排队', 'THE GOLDEN CAT WAVES'] };
  if (d.perSecond >= 500)
    return { color: '#d96a8b', deep: '#a03d5c', badge: ['排队名店', 'CROWD FAVOURITE'], headline: ['全镇最暖的角落', 'THE COZIEST SPOT IN TOWN'] };
  if (d.perSecond >= 10)
    return { color: '#7fae5a', deep: '#4c7231', badge: ['人气猫咖', 'RISING CAFÉ'], headline: ['猫店员们忙起来了', 'THE CATS ARE ON DUTY'] };
  return { color: '#c98a4b', deep: '#8a5a3b', badge: ['小店开张', 'JUST OPENED'], headline: ['一间小店，一个大梦', 'ONE TINY CAFÉ, ONE BIG DREAM'] };
}

const W = 1080;
const H = 1350;
const DISPLAY = '"Baloo 2","Noto Sans SC","PingFang SC",sans-serif';
const BODY = '"Noto Sans SC","PingFang SC",sans-serif';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = new URL(src, document.baseURI).href;
  });
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** 猫爪印：一个肉垫 + 四个趾垫。 */
function paw(g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha: number, rot = 0): void {
  g.save();
  g.translate(x, y);
  g.rotate(rot);
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(0, r * 0.35, r * 0.62, r * 0.5, 0, 0, Math.PI * 2);
  g.fill();
  for (const [dx, dy, s] of [[-0.72, -0.32, 0.3], [-0.26, -0.58, 0.34], [0.26, -0.58, 0.34], [0.72, -0.32, 0.3]] as const) {
    g.beginPath();
    g.ellipse(dx * r, dy * r, s * r, s * r * 1.25, dx * 0.5, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

function fitFont(
  g: CanvasRenderingContext2D, text: string, weight: string, size: number, family: string, maxWidth: number,
): number {
  let s = size;
  g.font = `${weight} ${s}px ${family}`;
  while (g.measureText(text).width > maxWidth && s > 16) {
    s -= 2;
    g.font = `${weight} ${s}px ${family}`;
  }
  return s;
}

export async function renderShareCard(data: CafeShareData, gameUrl: string): Promise<HTMLCanvasElement> {
  const zh = data.lang === 'zh';
  const tier = tierOf(data);
  const [bg, cat] = await Promise.all([
    loadImage('assets/bg-cafe.webp'),
    loadImage('assets/cat-manager-1.webp'),
  ]);
  try {
    await Promise.race([
      document.fonts.load('800 90px "Baloo 2"'),
      new Promise((r) => setTimeout(r, 900)),
    ]);
  } catch { /* 字体未就绪走系统字体 */ }

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;

  // ---- 底：暖奶油渐变 + 咖啡馆底图压淡 ----
  const base = g.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, '#fff6e3');
  base.addColorStop(0.55, '#ffe9c9');
  base.addColorStop(1, '#ffd9ae');
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);
  if (bg) {
    const scale = Math.max(W / bg.width, H / bg.height);
    const dw = bg.width * scale;
    const dh = bg.height * scale;
    g.globalAlpha = 0.32;
    g.drawImage(bg, (W - dw) / 2, (H - dh) / 2, dw, dh);
    g.globalAlpha = 1;
    const wash = g.createLinearGradient(0, 0, 0, H);
    wash.addColorStop(0, 'rgba(255,246,227,0.55)');
    wash.addColorStop(0.5, 'rgba(255,240,214,0.25)');
    wash.addColorStop(1, 'rgba(255,222,182,0.72)');
    g.fillStyle = wash;
    g.fillRect(0, 0, W, H);
  }
  // 散落爪印
  const paws: Array<[number, number, number, number]> = [
    [110, 330, 34, -0.4], [965, 300, 40, 0.35], [90, 760, 28, 0.3],
    [985, 720, 30, -0.3], [150, 1080, 36, 0.2], [940, 1060, 34, -0.25],
  ];
  for (const [x, y, r, rot] of paws) paw(g, x, y, r, tier.color, 0.28, rot);

  // ---- 遮阳棚：红白/档色条纹 + 扇贝边 ----
  const awnH = 118;
  const stripes = 12;
  for (let i = 0; i < stripes; i++) {
    g.fillStyle = i % 2 === 0 ? tier.color : '#fffaf0';
    const x = (W / stripes) * i;
    g.fillRect(x, 0, W / stripes + 1, awnH);
    g.beginPath();
    g.arc(x + W / stripes / 2, awnH, W / stripes / 2, 0, Math.PI);
    g.fill();
  }
  g.fillStyle = 'rgba(138,90,59,0.18)';
  g.fillRect(0, awnH + W / stripes / 2, W, 10);

  // ---- 双层描边框 ----
  g.save();
  g.shadowColor = tier.color;
  g.shadowBlur = 22;
  g.strokeStyle = tier.deep;
  g.lineWidth = 6;
  roundRect(g, 30, 30, W - 60, H - 60, 40);
  g.stroke();
  g.restore();
  g.strokeStyle = 'rgba(138,90,59,0.35)';
  g.lineWidth = 2;
  roundRect(g, 50, 50, W - 100, H - 100, 32);
  g.stroke();
  paw(g, W / 2, 32, 26, tier.deep, 1);

  g.textAlign = 'center';
  g.textBaseline = 'middle';

  // ---- 游戏名 ----
  const title = zh ? '暖心猫咖' : 'COZY CAT CAFÉ';
  fitFont(g, title, '800', zh ? 118 : 92, DISPLAY, W - 220);
  g.save();
  g.shadowColor = 'rgba(138,90,59,0.45)';
  g.shadowBlur = 0;
  g.shadowOffsetY = 6;
  g.fillStyle = '#6b4226';
  g.fillText(title, W / 2, 252);
  g.restore();
  g.fillStyle = tier.deep;
  g.font = `800 30px ${BODY}`;
  g.fillText(zh ? 'C O Z Y   C A T   C A F É' : 'A TINY CAFÉ RUN BY VERY SERIOUS CATS', W / 2, 330);

  // ---- 分档徽章 ----
  const badge = `🐾 ${zh ? tier.badge[0] : tier.badge[1]} 🐾`;
  g.font = `900 36px ${BODY}`;
  const bw = g.measureText(badge).width + 72;
  const bx = (W - bw) / 2;
  const by = 366;
  const badgeGrad = g.createLinearGradient(bx, by, bx + bw, by);
  badgeGrad.addColorStop(0, tier.deep);
  badgeGrad.addColorStop(0.5, tier.color);
  badgeGrad.addColorStop(1, tier.deep);
  g.save();
  g.shadowColor = 'rgba(107,66,38,0.4)';
  g.shadowBlur = 14;
  g.shadowOffsetY = 5;
  g.fillStyle = badgeGrad;
  roundRect(g, bx, by, bw, 62, 31);
  g.fill();
  g.restore();
  g.fillStyle = '#fffaf0';
  g.fillText(badge, W / 2, by + 33);

  // ---- 店长猫：拱形相框 + 光晕 ----
  const cx = W / 2;
  const cy = 640;
  const glow = g.createRadialGradient(cx, cy, 40, cx, cy, 300);
  glow.addColorStop(0, `${tier.color}66`);
  glow.addColorStop(1, `${tier.color}00`);
  g.fillStyle = glow;
  g.beginPath();
  g.arc(cx, cy, 300, 0, Math.PI * 2);
  g.fill();
  g.save();
  g.fillStyle = 'rgba(107,66,38,0.25)';
  g.beginPath();
  g.ellipse(cx, cy + 196, 190, 30, 0, 0, Math.PI * 2);
  g.fill();
  g.restore();
  if (cat) {
    const size = 400;
    g.save();
    g.shadowColor = 'rgba(107,66,38,0.45)';
    g.shadowBlur = 30;
    g.shadowOffsetY = 12;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(cat, cx - size / 2, cy - size / 2, size, size);
    g.restore();
  } else {
    paw(g, cx, cy, 130, tier.color, 0.9);
  }
  paw(g, cx - 272, cy - 130, 34, tier.deep, 0.75, -0.4);
  paw(g, cx + 278, cy - 70, 28, tier.deep, 0.75, 0.4);

  // ---- 头条称号 ----
  const headline = zh ? tier.headline[0] : tier.headline[1];
  fitFont(g, headline, '800', zh ? 58 : 46, DISPLAY, W - 240);
  g.fillStyle = '#6b4226';
  g.fillText(headline, cx, 884);

  // ---- 大数字：每秒收入 ----
  g.fillStyle = tier.deep;
  g.font = `900 32px ${BODY}`;
  g.fillText(zh ? '猫店员每秒赚' : 'MY CATS EARN', cx, 936);
  const big = `${data.perSecondText}${zh ? ' 金币/秒' : ' coins/sec'}`;
  fitFont(g, big, '800', 118, DISPLAY, W - 180);
  g.save();
  g.shadowColor = `${tier.color}aa`;
  g.shadowBlur = 24;
  g.shadowOffsetY = 5;
  g.fillStyle = '#8a4b12';
  g.fillText(big, cx, 1040);
  g.restore();

  // ---- 三个小数字 ----
  const stats: Array<[string, string]> = [
    [zh ? '站点' : 'STATIONS', String(data.stations)],
    [zh ? '猫店长' : 'CAT MANAGERS', String(data.managers)],
    [zh ? '星星' : 'STARS', `${data.stars} ⭐`],
  ];
  const boxW = 284;
  const gap = 24;
  const startX = (W - boxW * 3 - gap * 2) / 2;
  const boxY = 1108;
  const boxH = 118;
  stats.forEach(([label, value], i) => {
    const x = startX + i * (boxW + gap);
    g.fillStyle = 'rgba(255,250,240,0.88)';
    roundRect(g, x, boxY, boxW, boxH, 24);
    g.fill();
    g.strokeStyle = `${tier.color}bb`;
    g.lineWidth = 3;
    roundRect(g, x, boxY, boxW, boxH, 24);
    g.stroke();
    g.fillStyle = tier.color;
    roundRect(g, x + 26, boxY, boxW - 52, 7, 3);
    g.fill();
    g.fillStyle = 'rgba(107,66,38,0.85)';
    g.font = `800 26px ${BODY}`;
    g.fillText(label, x + boxW / 2, boxY + 40);
    fitFont(g, value, '800', 58, DISPLAY, boxW - 36);
    g.fillStyle = '#6b4226';
    g.fillText(value, x + boxW / 2, boxY + 88);
  });

  // ---- 累计 + 挑战语 + 链接 ----
  g.fillStyle = 'rgba(107,66,38,0.9)';
  g.font = `800 29px ${BODY}`;
  g.fillText(
    zh ? `累计赚到 ${data.totalEarnedText} 金币 · 你的猫咖能超过我吗？`
      : `${data.totalEarnedText} coins earned in total — can your café beat mine?`,
    cx, 1264,
  );
  g.font = `700 26px ${BODY}`;
  g.fillStyle = tier.deep;
  g.fillText(gameUrl.replace(/^https?:\/\//, ''), cx, 1304);

  return c;
}

/** 卡面 PNG 文件（Web Share files 用）；失败返回 null，调用方退回纯文字分享。 */
export async function shareCardFile(data: CafeShareData, gameUrl: string): Promise<File | null> {
  try {
    const c = await renderShareCard(data, gameUrl);
    const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/png'));
    return blob ? new File([blob], 'cozy-cat-cafe-card.png', { type: 'image/png' }) : null;
  } catch {
    return null;
  }
}

/** 独立下载分享卡 PNG。不发奖、不算分享；失败静默。 */
export async function downloadShareCard(data: CafeShareData, gameUrl: string): Promise<boolean> {
  try {
    const c = await renderShareCard(data, gameUrl);
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = 'cozy-cat-cafe-card.png';
    a.click();
    return true;
  } catch {
    return false;
  }
}
