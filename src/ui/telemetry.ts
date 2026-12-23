// 埋点：事件逐条 POST 到 lab-logs Supabase site_requests 表（沿用星尘守卫接法）。
// anon key 为公开 key（RLS 只允许 INSERT），可进前端代码。
// site='cozy-cat-cafe'，path='/telemetry/'+事件名，事件 JSON 塞 referer 并截断 500 字符。
// sendBeacon 不支持自定义头，统一 fetch keepalive；失败留队（localStorage 持久化）
// 指数退避重试，online / 页面隐藏 / 下次打开时补发。

export const TELEMETRY_ENDPOINT =
  'https://hrqlyfsvhjvggnwksbbs.supabase.co/rest/v1/site_requests';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhycWx5ZnN2aGp2Z2dud2tzYmJzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5MjAxMTUsImV4cCI6MjExMjQ5NjExNX0.' +
  'AEoTOytPuABEEOxeNewt5uNFExSm9HxKrExr49FlKE4';
export const GAME_VERSION = '0.1.0';
export const SITE = 'cozy-cat-cafe';

export type TelemetryEvent =
  | 'test_ping'
  | 'session_start'
  | 'first_tap'
  | 'station_buy'
  | 'station_upgrade'
  | 'hire'
  | 'upgrade_buy'
  | 'achievement'
  | 'prestige'
  | 'event_shown'
  | 'event_claim'
  | 'offline_claim'
  | 'ad_offer'
  | 'ad_complete'
  | 'share'
  | 'revive'
  | 'boost'
  | 'story_chapter'
  | 'milestone'
  | 'lang_switch'
  | 'd1_return'
  | 'save_reset';

interface QueuedEvent {
  type: string;
  ts: number;
  data: Record<string, unknown>;
}

const QUEUE_KEY = 'cozy-cat-cafe:telemetry-queue';
const DEVICE_KEY = 'cozy-cat-cafe:device-id';
const QUEUE_CAP = 500;
const BATCH_SIZE = 50;

function storageGet(key: string): string | null {
  try { return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null; }
  catch { return null; }
}
function storageSet(key: string, value: string): void {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, value); }
  catch { /* 存储不可用时保留内存队列 */ }
}

function deviceId(): string {
  let id = storageGet(DEVICE_KEY);
  if (!id) {
    id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    storageSet(DEVICE_KEY, id);
  }
  return id;
}

let queue: QueuedEvent[] = [];
try {
  const raw = storageGet(QUEUE_KEY);
  if (raw) queue = JSON.parse(raw) as QueuedEvent[];
} catch { queue = []; }

let flushing = false;
let flushTimer = 0;
let retryDelayMs = 8000;
// 静默失败：单次会话最多重试 3 轮，之后留队等下次打开/恢复联网，
// 不刷 console error、不无限重试打扰玩家与网络。
let failedFlushes = 0;
const MAX_FAILED_FLUSHES = 3;
let hooksInstalled = false;

function persist(): void {
  storageSet(QUEUE_KEY, JSON.stringify(queue));
}

function scheduleFlush(delayMs = 8000): void {
  if (typeof window === 'undefined' || flushTimer) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = 0;
    void flushTelemetry();
  }, delayMs);
}

function installHooks(): void {
  if (hooksInstalled || typeof window === 'undefined') return;
  hooksInstalled = true;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void flushTelemetry();
  });
  window.addEventListener('pagehide', () => void flushTelemetry());
  window.addEventListener('online', () => { retryDelayMs = 8000; failedFlushes = 0; void flushTelemetry(); });
  if (queue.length > 0) scheduleFlush(1500); // 上次离线留队的补发
}

/** 记录一个事件。data 里别放超长字符串，整包 JSON 会截断到 500 字符。 */
export function track(event: TelemetryEvent | string, data: Record<string, unknown> = {}): void {
  installHooks();
  queue.push({ type: String(event), ts: Date.now(), data });
  if (queue.length > QUEUE_CAP) queue.splice(0, queue.length - QUEUE_CAP);
  persist();
  if (queue.length >= BATCH_SIZE) void flushTelemetry();
  else scheduleFlush();
}

export function pendingTelemetryCount(): number {
  return queue.length;
}

/** 逐条发送（site_requests 一行一事件）；任一条失败停下留队，退避重试。 */
export async function flushTelemetry(): Promise<number> {
  if (flushing || queue.length === 0) return 0;
  if (failedFlushes >= MAX_FAILED_FLUSHES) return 0; // 本会话已静默放弃，队列保留
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;
  flushing = true;
  let sent = 0;
  try {
    while (queue.length > 0 && sent < BATCH_SIZE) {
      const ev = queue[0];
      const referer = JSON.stringify({
        ts: ev.ts, deviceId: deviceId(), version: GAME_VERSION, ...ev.data,
      }).slice(0, 500);
      const res = await fetch(TELEMETRY_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          site: SITE,
          path: `/telemetry/${ev.type}`,
          referer,
          user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
        }),
        keepalive: true,
      });
      if (!res.ok) break;
      queue.shift();
      sent++;
    }
    if (sent > 0) { persist(); retryDelayMs = 8000; failedFlushes = 0; }
    if (queue.length > 0) {
      failedFlushes += 1;
      if (failedFlushes < MAX_FAILED_FLUSHES) {
        scheduleFlush(retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, 5 * 60 * 1000);
      }
    }
  } catch {
    /* 离线/被拦截：队列已持久化，静默退避，有限重试 / 下次打开补发 */
    failedFlushes += 1;
    if (failedFlushes < MAX_FAILED_FLUSHES) {
      scheduleFlush(retryDelayMs);
      retryDelayMs = Math.min(retryDelayMs * 2, 5 * 60 * 1000);
    }
  } finally {
    flushing = false;
  }
  return sent;
}

export function detectSource(): string {
  if (typeof location === 'undefined') return 'direct';
  const host = location.hostname;
  if (host.includes('itch')) return 'itch';
  if (host.includes('crazygames')) return 'crazygames';
  if (host.includes('poki')) return 'poki';
  return 'direct';
}

export function detectPlatform(): string {
  if (typeof window === 'undefined') return 'desktop';
  return window.innerWidth <= 700 || 'ontouchstart' in window ? 'mobile' : 'desktop';
}
