// 临时 stub：src/sim/economy.ts（另一路）未落地时保证可玩+构建通过。
// simAdapter 用 import.meta.glob 探测真 sim，落地后自动切换，本文件不再被调用。
// 整合时可整文件删除。数值仅为占位手感，不代表正式平衡。
import { STATION_IDS, type StationId } from '../assets';

export interface StubStation { level: number; manager: boolean }
export interface StubState {
  coins: number; stars: number; totalEarned: number; clicks: number;
  stations: Record<StationId, StubStation>;
  upgrades: Record<string, boolean>;
  boostUntil: number; rushUntil: number; prestigeCount: number;
}
const BASE_COST: Record<StationId, number> = { milk: 15, espresso: 100, croissant: 600, cake: 3000, matcha: 15000, icecream: 80000, terrace: 450000, statue: 2500000 };
const BASE_OUT: Record<StationId, number> = { milk: 1, espresso: 6, croissant: 32, cake: 170, matcha: 900, icecream: 4800, terrace: 26000, statue: 150000 };
export const STUB_BASE = { BASE_COST, BASE_OUT };
export const stationCost = (s: StubState, id: StationId) => Math.ceil(BASE_COST[id] * Math.pow(1.15, s.stations[id].level));
export const managerCost = (id: StationId) => BASE_COST[id] * 12;
export const stationOutput = (s: StubState, id: StationId) =>
  BASE_OUT[id] * s.stations[id].level * (s.stations[id].manager ? 2 : 1) * (1 + s.stars * 0.05);
export const perSecond = (s: StubState) => STATION_IDS.reduce((a, id) => a + stationOutput(s, id), 0);
const mult = (s: StubState) => (Date.now() < s.boostUntil ? 2 : 1) * (Date.now() < s.rushUntil ? 3 : 1);

export function createState(): StubState {
  const stations = {} as Record<StationId, StubStation>;
  for (const id of STATION_IDS) stations[id] = { level: 0, manager: false };
  return { coins: 0, stars: 0, totalEarned: 0, clicks: 0, stations, upgrades: {}, boostUntil: 0, rushUntil: 0, prestigeCount: 0 };
}
export function click(s: StubState): number {
  const gain = (1 + perSecond(s) * 0.05) * mult(s);
  s.coins += gain; s.totalEarned += gain; s.clicks++; return gain;
}
export function tick(s: StubState, dt: number): void {
  const gain = perSecond(s) * mult(s) * dt;
  s.coins += gain; s.totalEarned += gain;
}
export function buyStation(s: StubState, id: StationId): boolean {
  const c = stationCost(s, id); if (s.coins < c) return false;
  s.coins -= c; s.stations[id].level++; return true;
}
export function buyManager(s: StubState, id: StationId): boolean {
  const c = managerCost(id);
  if (s.stations[id].manager || s.stations[id].level === 0 || s.coins < c) return false;
  s.coins -= c; s.stations[id].manager = true; return true;
}
export const STUB_UPGRADES = [
  { id: 'click1', cost: 500 }, { id: 'global1', cost: 5000 },
  { id: 'click2', cost: 50000 }, { id: 'global2', cost: 500000 },
];
export function buyUpgrade(s: StubState, id: string): boolean {
  const u = STUB_UPGRADES.find((x) => x.id === id);
  if (!u || s.upgrades[id] || s.coins < u.cost) return false;
  s.coins -= u.cost; s.upgrades[id] = true; return true;
}
export function prestigeGain(s: StubState): number {
  return Math.floor(Math.sqrt(s.totalEarned / 100000));
}
export function prestige(s: StubState): number {
  const gain = prestigeGain(s); if (gain <= 0) return 0;
  const stars = s.stars + gain, count = s.prestigeCount + 1;
  Object.assign(s, createState(), { stars, prestigeCount: count });
  return gain;
}
export function offlineEarnings(s: StubState, seconds: number): number {
  const gain = perSecond(s) * Math.min(seconds, 8 * 3600) * 0.5;
  s.coins += gain; s.totalEarned += gain; return gain;
}
export function grantBoost(s: StubState, kind: string): number {
  if (kind === 'double') { s.boostUntil = Date.now() + 60000; return 0; }
  if (kind === 'rush') { s.rushUntil = Date.now() + 30000; return 0; }
  const gain = Math.max(50, perSecond(s) * 300); // instant
  s.coins += gain; s.totalEarned += gain; return gain;
}
