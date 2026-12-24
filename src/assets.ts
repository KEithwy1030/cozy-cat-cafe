// 素材约定：路径只在这里出现一次。缺图时场景层生成占位纹理，绝不崩。
export const STATION_IDS = [
  'milk', 'espresso', 'croissant', 'cake', 'matcha', 'icecream', 'terrace', 'statue',
] as const;
export type StationId = (typeof STATION_IDS)[number];

export interface StationVisual { emoji: string; color: number; css: string }
export const STATION_VISUAL: Record<StationId, StationVisual> = {
  milk:     { emoji: '🥛', color: 0xf7e8c9, css: '#f7e8c9' },
  espresso: { emoji: '☕', color: 0x8a5a3b, css: '#8a5a3b' },
  croissant:{ emoji: '🥐', color: 0xe8a34c, css: '#e8a34c' },
  cake:     { emoji: '🍰', color: 0xf2a7bb, css: '#f2a7bb' },
  matcha:   { emoji: '🍵', color: 0x7fae5a, css: '#7fae5a' },
  icecream: { emoji: '🍦', color: 0xf6c6d8, css: '#f6c6d8' },
  terrace:  { emoji: '🌿', color: 0x5f9e6e, css: '#5f9e6e' },
  statue:   { emoji: '🗿', color: 0xc9a24b, css: '#c9a24b' },
};

// 实际交付命名（public/assets/ASSETS.md）：店长 cat-manager-1、店员 cat-staff-1..4、
// 站点 station-<kebab simId>.png。与任务约定名不同时以交付为准，缺图仍占位兜底。
const STATION_FILE: Record<StationId, string> = {
  milk: 'station-milk-saucer', espresso: 'station-espresso', croissant: 'station-croissant-oven',
  cake: 'station-cake-stand', matcha: 'station-matcha-bar', icecream: 'station-ice-cream-cart',
  terrace: 'station-rooftop-terrace', statue: 'station-golden-cat-statue',
};
export const ASSET_PATHS = {
  bg: 'assets/bg-cafe.webp',
  catOwner: 'assets/cat-manager-1.webp',
  catManager: (i: number) => `assets/cat-staff-${(i % 4) + 1}.webp`,
  station: (id: StationId) => `assets/${STATION_FILE[id]}.webp`,
  coin: 'assets/icon-coin.webp',
  star: 'assets/icon-star.webp',
} as const;

export const CAT_FALLBACK_COLORS = [0xf2a65a, 0x9b8ea6, 0xe8e3d9, 0x6b5b73, 0xd97b6c];
export const GUEST_BUBBLES = ['☕', '🥐', '🍰', '💛', '✨', '😻', '🍵', '🧁'];
// 顾客辨识：彩色毛衣 + 帽子 + 挎包（店员是白厨师帽 + 围裙 + 托盘，一眼分开）
// 视觉统一(路B): 顾客色板只取场景已有色——陶土红/鼠尾草绿/芥末黄/灰玫瑰/可可棕/奶油,
// 禁蓝紫冷色块(拼贴感主因)。描边统一深棕 0x5a3a20, 与素材风格圣经一致。
export const GUEST_OUTFITS = [0xc96f4a, 0x8aa873, 0xdfa94e, 0xd98a94, 0x9a6a4a, 0xb5524a];
export const GUEST_HATS = [0xdfa94e, 0xb5524a, 0xd98a94, 0xf2d492, 0x8aa873, 0xc96f4a];
export const OUTLINE = 0x5a3a20; // 全场统一描边色
