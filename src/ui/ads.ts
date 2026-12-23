// 激励视频适配：CrazyGames/Poki SDK 在场走真广告；无 SDK 走分享兜底真闭环——
// navigator.share 成功或复制链接成功才发奖，用户取消（AbortError）不发奖、可重试。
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

export type RewardOutcome = 'ad' | 'shared' | 'copied' | 'cancelled' | 'failed';

/** resolve outcome；'ad'|'shared'|'copied' 才发奖。shareText 由调用方带当前战绩。 */
export async function showRewarded(_kind: BoostKind, shareText: string): Promise<RewardOutcome> {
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
    try {
      await navigator.share({ title: t('game.title'), text, url: GAME_URL });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      // 其他错误落到剪贴板
    }
  }
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(`${text} ${GAME_URL}`); return 'copied'; }
    catch { return 'failed'; }
  }
  return 'failed';
}
