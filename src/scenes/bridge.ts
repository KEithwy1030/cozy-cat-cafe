// DOM UI ↔ Phaser 场景的极简事件桥（避免循环 import）。
export type FxEvent =
  | { type: 'tap'; x: number; y: number }            // 归一化坐标 0..1
  | { type: 'buy'; stationId: string }
  | { type: 'hire'; stationId: string }
  | { type: 'rush'; on: boolean }
  | { type: 'prestige' }
  | { type: 'milestone' }
  | { type: 'sync'; owned: string[]; managers: string[] }
  | { type: 'lang' };

type Handler = (e: FxEvent) => void;
const handlers = new Set<Handler>();
export const fx = {
  emit(e: FxEvent): void { for (const h of handlers) { try { h(e); } catch { /* 演出失败不影响玩法 */ } } },
  on(h: Handler): () => void { handlers.add(h); return () => handlers.delete(h); },
};
