// 激励视频适配：CrazyGames/Poki SDK 在场走真广告；无 SDK 走分享真闭环——
// 1) Web Share 成功 resolve 才发奖（能带分享卡 PNG 就带卡，不能带退纯文字）；
// 2) 用户取消（AbortError）不发奖、不偷偷落剪贴板，可重试；
// 3) 无 Web Share 才走剪贴板：先由调用方弹窗明确告知（复制后粘贴分享、
//    每日上限/冷却），玩家确认且复制成功才发奖；剪贴板也失败走手动复制
//    确认框，确认后才发奖；
// 4) 剪贴板/手动复制发奖有防刷账本：每日上限 + 冷却（localStorage 持久，
//    刷新/双开都算同一本账）。真分享与真广告不受此账本限制。
// 独立下载分享卡（sharecard.ts）不算分享、不发奖。
import { t } from './i18nFallback';

export type BoostKind = 'double' | 'instant';

/** 首局门槛：雇到第一个店员（manager）前不露广告/激励/分享按钮，
 *  陌生人第一眼先看到游戏；老存档已有店员则直接显示。显隐由 hud.render 执行。 */
export function adsUnlocked(stations: ReadonlyArray<{ manager: boolean }>): boolean {
  return stations.some((s) => s.manager);
}
export const GAME_URL = 'https://keithwy1030.github.io/cozy-cat-cafe/';

interface CrazyGamesGlobal { SDK?: { ad?: { requestAd?: (type: string, cb: { adFinished?: () => void; adError?: (e: unknown) => void }) => void } } }
interface PokiGlobal { rewardedBreak?: () => Promise<boolean> }

export function adsAvailable(): boolean {
  const w = window as unknown as { CrazyGames?: CrazyGamesGlobal; PokiSDK?: PokiGlobal };
  return Boolean(w.CrazyGames?.SDK?.ad?.requestAd || w.PokiSDK?.rewardedBreak);
}

// ---------- 剪贴板发奖防刷账本 ----------
export const CLIPBOARD_DAILY_CAP = 3;
export const CLIPBOARD_COOLDOWN_MS = 30 * 60 * 1000;
const LEDGER_KEY = 'cozy-cat-cafe-share-reward-v1';

interface ShareLedger { day: string; clipboardCount: number; lastClipboardAt: number }

function localDay(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}
function loadLedger(now: number): ShareLedger {
  try {
    const raw = localStorage.getItem(LEDGER_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<ShareLedger>;
      if (p.day === localDay(now))
        return { day: p.day, clipboardCount: Number(p.clipboardCount) || 0, lastClipboardAt: Number(p.lastClipboardAt) || 0 };
    }
  } catch { /* 账本读不出按空账本，仍受本次写入约束 */ }
  return { day: localDay(now), clipboardCount: 0, lastClipboardAt: 0 };
}
export interface ClipboardShareStatus {
  allowed: boolean;
  remainingToday: number;
  /** 被冷却挡住时还要等多少秒；被每日上限挡住为 0。 */
  cooldownLeftSec: number;
}
export function clipboardShareStatus(now = Date.now()): ClipboardShareStatus {
  const led = loadLedger(now);
  const remainingToday = Math.max(0, CLIPBOARD_DAILY_CAP - led.clipboardCount);
  const cooldownLeftSec = Math.max(0, Math.ceil((led.lastClipboardAt + CLIPBOARD_COOLDOWN_MS - now) / 1000));
  return { allowed: remainingToday > 0 && cooldownLeftSec === 0, remainingToday, cooldownLeftSec };
}
function recordClipboardReward(now = Date.now()): void {
  const led = loadLedger(now);
  led.clipboardCount += 1;
  led.lastClipboardAt = now;
  try { localStorage.setItem(LEDGER_KEY, JSON.stringify(led)); } catch { /* 存不下也已发奖，不回滚 */ }
}

// ---------- 分享真闭环 ----------
/** 'ad'|'shared'|'copied'|'manual' 才发奖；'cancelled'|'capped'|'failed' 不发。 */
export type RewardOutcome = 'ad' | 'shared' | 'copied' | 'manual' | 'cancelled' | 'capped' | 'failed';

export interface ShareHooks {
  /** 剪贴板兜底前明确告知玩家并取得确认；返回 false = 玩家放弃，不发奖。 */
  confirmClipboard(info: { remainingToday: number; dailyCap: number; cooldownMin: number }): Promise<boolean>;
  /** 剪贴板不可用时展示待复制文本，玩家手动复制后确认；false = 放弃。 */
  manualCopy(text: string): Promise<boolean>;
}

export interface ShareOptions {
  /** 分享卡 PNG（调用方预渲染，保证 share 在用户手势窗口内调用）。 */
  cardFile?: File | null;
  hooks?: ShareHooks;
}

const isAbort = (err: unknown): boolean =>
  err instanceof DOMException && err.name === 'AbortError';

/** resolve outcome；只有真广告看完/真分享成功/确认后的复制成功才发奖。 */
export async function showRewarded(
  _kind: BoostKind, shareText: string, opts: ShareOptions = {},
): Promise<RewardOutcome> {
  const w = window as unknown as { CrazyGames?: CrazyGamesGlobal; PokiSDK?: PokiGlobal };
  if (w.CrazyGames?.SDK?.ad?.requestAd) {
    return new Promise((resolve) => {
      try {
        w.CrazyGames!.SDK!.ad!.requestAd!('rewarded', {
          adFinished: () => resolve('ad'),
          adError: () => resolve('failed'),
        });
      } catch { resolve('failed'); }
    });
  }
  if (w.PokiSDK?.rewardedBreak) {
    try { return (await w.PokiSDK.rewardedBreak()) ? 'ad' : 'failed'; }
    catch { return 'failed'; }
  }

  // 分享兜底
  const text = shareText || t('share.text', { n: 0 });
  if (typeof navigator.share === 'function') {
    // 优先带分享卡图片分享；平台不支持文件时退回纯文字分享。
    const file = opts.cardFile ?? null;
    if (file && typeof navigator.canShare === 'function'
      && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ title: t('game.title'), text, url: GAME_URL, files: [file] });
        return 'shared';
      } catch (err) {
        if (isAbort(err)) return 'cancelled';
        // 文件分享被平台拒绝：落到纯文字分享再试一次
      }
    }
    try {
      await navigator.share({ title: t('game.title'), text, url: GAME_URL });
      return 'shared';
    } catch (err) {
      if (isAbort(err)) return 'cancelled';
      // 其他错误（如平台不支持该载荷）落到剪贴板兜底
    }
  }

  // 剪贴板兜底：防刷账本先行，被挡住不复制、不发奖（调用方明确提示）。
  const status = clipboardShareStatus();
  if (!status.allowed) return 'capped';
  // 没有确认弹窗就不静默复制发奖（假闭环）：宁可失败让玩家重试。
  if (!opts.hooks) return 'failed';
  const confirmed = await opts.hooks.confirmClipboard({
    remainingToday: status.remainingToday,
    dailyCap: CLIPBOARD_DAILY_CAP,
    cooldownMin: Math.round(CLIPBOARD_COOLDOWN_MS / 60000),
  });
  if (!confirmed) return 'cancelled';
  // 确认期间另一页签可能已领走名额：复制前再查一次账本。
  if (!clipboardShareStatus().allowed) return 'capped';

  const payload = `${text} ${GAME_URL}`;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(payload);
      recordClipboardReward();
      return 'copied';
    } catch { /* 落手动复制 */ }
  }
  const done = await opts.hooks.manualCopy(payload);
  if (!done) return 'cancelled';
  if (!clipboardShareStatus().allowed) return 'capped';
  recordClipboardReward();
  return 'manual';
}
