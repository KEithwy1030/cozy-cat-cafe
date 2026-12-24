// 每日回访钩子（B 路复玩）：每日三任务 + 7 天连访奖励链。
// 自建 DOM（舞台小药丸 + 自有面板），不碰 hud/sim；奖励经宿主回调走
// simAdapter Game.grantCoins 公开 API 发放，进度只读 GameView 轮询差分。
// 首局零打扰：永不自动弹窗，药丸常驻，红点只在有奖可领时亮。
// 防刷账本（localStorage）：任务按本地日期生成一次并落盘（进度/已领状态
// 都在账本里）；有效日期取 max(今天, 账本见过的最大日期)——时钟回拨停在
// 上次那天、已领的不重置；时钟前跳会把未来日期的任务/连访奖提前烧掉，
// 真到那天无奖可领（自损式防刷，纯客户端能做到的上限）。连访领取按
// 日期集合去重，同一天永远只能领一次。
// 奖励量级（2026-12-25 B 路）：金额不进账本冻结，按领取当下常态自动收入
// 的「秒数」实时算（任务 45 秒/宝箱 150 秒/连访 60→240 秒），面板开着时
// 每轮轮询刷新显示，领取按当前显示值到账——显示多少到账多少。旧口径在
// 账本生成时冻结，新档速率为 0 只剩地板价（连访 +23），对 5 分钟终局
// 自动 1.38K/秒等于没给，明日钩子立不住，故改实时；防跳节奏靠前沿价
// 上限（见 rewardFor），不靠冻结小额。
import { t, onLangChange } from './i18n';
import type { GameView } from './simAdapter';

export interface DailyHost {
  view(): GameView;
  grantCoins(amount: number): number;
  toast(msg: string): void;
  persist(): void;
  refresh(): void;
  /** main meta 的连访天数（首访播种用，之后账本自己维护）。 */
  streakDays: number;
  enabled: boolean;
}

type TaskType = 'serve' | 'earn' | 'buy' | 'hire' | 'upgrade' | 'party';
interface DailyTask {
  type: TaskType; target: number; progress: number;
  /** 旧账本兼容字段：金额已改实时算，此字段不再读也不再写真实值。 */
  reward: number; claimed: boolean;
}
interface Ledger {
  v: 1;
  day: string;            // 当前任务所属日期 YYYY-MM-DD
  maxDay: string;         // 见过的最大日期（回拨钳制）
  tasks: DailyTask[];
  allClaimed: boolean;
  baseClicks: number;     // 生成时计数基线（serve/earn 差分）
  baseEarned: number;
  prev: { levels: number; managers: number; upgrades: number; party: boolean };
  visitDay: string;       // 连访：上次访问日期
  streak: number;
  streakClaimedDays: string[]; // 已领连访奖的日期集合（去重防刷）
  /** 旧账本兼容字段：连访奖已改实时算，不再读。 */
  streakReward?: number;
}
const KEY = 'cozy-cat-cafe:daily-v1';
const TASK_ICON: Record<TaskType, string> = {
  serve: '🐱', earn: '🪙', buy: '🏪', hire: '🐾', upgrade: '⬆️', party: '🎉',
};
// 奖励 = 常态自动收入的秒数（领取时实时算，随进度自动缩放）：
// 单任务 45 秒、三条全完成宝箱 150 秒、连访 7 天 60→240 秒递增。
// 全天合计（3 任务+宝箱+连访第 1 天）≈345 秒收入，是明日回访的钩子量级。
const TASK_SEC = 45;
const CHEST_SEC = 150;
const CHAIN_SEC = [60, 90, 120, 150, 180, 210, 240];
// 地板价：每秒数至少 1.5 金——新档速率为 0 时任务奖 68（够买 3 级奶碟
// 或大半个意式站）、宝箱 230、连访 90 起，不再是 +23 的象征性金额。
const FLOOR_PER_SEC = 1.5;
// 上限：单笔 ≤ 前沿价 × 秒数/15（任务 ≤3 倍、宝箱 ≤10 倍、连访 ≤4–16 倍
// 下一座未开站点的价格）。前沿价是节奏单位：正常推进时秒数收入本就约
// 等于这个量级（盲测 5 分钟速率 1.38K/秒、下一站抹茶 20K，45 秒≈62K
// ≈3.1 倍前沿价，上限只轻微削顶）；只有速率被临时倍率/声望乘数抬高、
// 而站点前沿还停在早期时上限才真正绑定，防一笔奖跳过整段开站节奏
// （上一轮连访按 120 秒实时算在新档 2 分钟领 +2.0K 即此类）。
// 不用「累计总收入比例」做上限：快跑玩家累计/速率仅约 150 秒，比例
// 上限会在钩子最该发力的中后期把奖励压回象征性金额。
const CAP_FRONTIER_DIV = 15;

const dayKey = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const shiftDay = (key: string, delta: number): string => {
  const [y, m, dd] = key.split('-').map(Number);
  return dayKey(new Date(y!, m! - 1, dd! + delta));
};
function fmt(n: number): string {
  if (!Number.isFinite(n)) return '∞';
  const units = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp', 'Oc'];
  let u = 0; let v = n;
  while (Math.abs(v) >= 1000 && u < units.length - 1) { v /= 1000; u++; }
  const str = u === 0 ? String(Math.floor(v))
    : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
  return str + units[u];
}
/** 奖励/目标取整到 2 位有效数字，面板数字干净。 */
const nice = (n: number): number => {
  if (n < 100) return Math.max(1, Math.round(n));
  const p = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / p) * p;
};
const seedOf = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
};
const rngOf = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let x = seed;
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};

export function mountDaily(host: DailyHost): void {
  if (!host.enabled || document.getElementById('daily-pill')) return;

  const counters = (v: GameView) => ({
    levels: v.stations.reduce((n, s) => n + s.level, 0),
    managers: v.stations.filter((s) => s.manager).length,
    upgrades: v.upgrades.filter((u) => u.owned).length + v.specsChosen,
    party: v.partyLeftSec > 0,
  });
  const tierOf = (v: GameView): number => {
    const mgr = counters(v).managers;
    if (mgr === 0 && v.totalEarned < 20000 && v.stars === 0) return 0;
    if (v.totalEarned < 200000 && v.stars === 0) return 1;
    if (v.totalEarned < 5_000_000) return 2;
    return 3;
  };
  /** 节奏前沿价：下一座未开站点的开站价；全开后取最便宜的未雇店长价，
   *  店长也全雇后取最便宜的下一级站点价。 */
  const frontierPrice = (v: GameView): number => {
    const unopened = v.stations.find((s) => s.level === 0);
    if (unopened) return unopened.cost;
    const unhired = v.stations.filter((s) => !s.manager).map((s) => s.managerCost);
    if (unhired.length) return Math.min(...unhired);
    return Math.min(...v.stations.map((s) => s.cost));
  };
  /** sec 秒常态自动收入，地板价保底、前沿价上限防跳节奏（理由见常量处）。
   *  perSecondCalm 不含派对 ×3 等临时倍率，掐派对时机领奖刷不出尖峰。 */
  const rewardFor = (sec: number, v: GameView): number => {
    const floor = sec * FLOOR_PER_SEC;
    const cap = Math.max(floor, (frontierPrice(v) * sec) / CAP_FRONTIER_DIV);
    return nice(Math.min(Math.max(sec * v.perSecondCalm, floor), cap));
  };

  function genTasks(day: string, v: GameView): DailyTask[] {
    const rnd = rngOf(seedOf(day));
    const tier = tierOf(v);
    const c = counters(v);
    const easy: TaskType = rnd() < 0.5 ? 'serve' : 'earn';
    const actionPool: TaskType[] = ['buy'];
    if (c.managers < 8) actionPool.push('hire');
    if (v.upgrades.some((u) => !u.owned && !u.locked)) actionPool.push('upgrade');
    const action = actionPool[Math.floor(rnd() * actionPool.length)]!;
    const thirdPool: TaskType[] = ['party', easy === 'serve' ? 'earn' : 'serve'];
    if (action !== 'buy') thirdPool.push('buy');
    const third = thirdPool[Math.floor(rnd() * thirdPool.length)]!;
    const target = (type: TaskType): number => {
      switch (type) {
        case 'serve': return [30, 50, 80, 120][tier]!;
        case 'earn': return nice(Math.max([600, 5000, 60000, 600000][tier]!, v.perSecondCalm * 240));
        case 'buy': return [4, 8, 12, 16][tier]!;
        case 'hire': return 1;
        case 'upgrade': return [1, 1, 2, 2][tier]!;
        case 'party': return tier < 2 ? 1 : 2;
      }
    };
    return [easy, action, third].map((type) => ({
      type, target: target(type), progress: 0,
      reward: 0, claimed: false, // 金额领取时实时算，不冻结进账本
    }));
  }

  function freshLedger(day: string, v: GameView, streak: number): Ledger {
    return {
      v: 1, day, maxDay: day, tasks: genTasks(day, v), allClaimed: false,
      baseClicks: v.clicks, baseEarned: v.totalEarned, prev: counters(v),
      visitDay: day, streak: Math.max(1, streak), streakClaimedDays: [],
    };
  }
  function load(): Ledger | null {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      const l = JSON.parse(raw) as Ledger;
      if (!l || l.v !== 1 || !Array.isArray(l.tasks) || l.tasks.length !== 3) return null;
      return l;
    } catch { return null; }
  }
  let saveTimer = 0;
  const save = (now = false): void => {
    const write = () => { try { localStorage.setItem(KEY, JSON.stringify(ledger)); } catch { /* 满/禁用静默 */ } };
    if (now) { write(); return; }
    if (saveTimer) return;
    saveTimer = window.setTimeout(() => { saveTimer = 0; write(); }, 2000);
  };

  const v0 = host.view();
  let ledger = load() ?? freshLedger(dayKey(), v0, host.streakDays);
  // 存档被重置（计数大幅倒退）→ 账本跟着清零，不拿旧进度领奖。
  if (v0.clicks < ledger.baseClicks - 5 && v0.totalEarned < ledger.baseEarned * 0.5) {
    ledger = freshLedger(dayKey(), v0, 1);
  }

  /** 日期推进/回拨钳制 + 连访维护。返回是否换了天。 */
  function rollDay(v: GameView): boolean {
    const today = dayKey();
    const eff = today < ledger.maxDay ? ledger.maxDay : today; // 回拨：停在上次那天
    if (eff === ledger.day) return false;
    // 连访：昨天来过 +1，断了重计；前跳多天同样断签（烧掉未来日期的代价）。
    ledger.streak = ledger.visitDay === shiftDay(eff, -1) ? ledger.streak + 1 : 1;
    ledger.visitDay = eff;
    ledger.day = eff;
    ledger.maxDay = eff;
    ledger.tasks = genTasks(eff, v);
    ledger.allClaimed = false;
    ledger.baseClicks = v.clicks;
    ledger.baseEarned = v.totalEarned;
    ledger.prev = counters(v);
    ledger.streakClaimedDays = ledger.streakClaimedDays.filter((d) => d > shiftDay(eff, -90));
    save(true);
    return true;
  }
  rollDay(v0);
  save(true);

  // ---------- DOM ----------
  const style = document.createElement('style');
  style.textContent = `
  #daily-pill{position:absolute;right:10px;top:48px;z-index:24;background:rgba(74,50,32,.92);
    color:#ffe9a8;font-weight:900;font-size:13px;border:2px solid var(--gold,#f5c542);
    border-radius:999px;padding:7px 14px;box-shadow:0 6px 18px rgba(74,50,32,.4);
    font-family:var(--font);cursor:pointer}
  #daily-pill .d-dot{position:absolute;top:-5px;right:-3px;width:13px;height:13px;border-radius:50%;
    background:#e5484d;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35);display:none}
  #daily-pill.has-reward .d-dot{display:block}
  #daily-pill.has-reward{animation:dailyPulse 1.6s ease-in-out infinite}
  /* 脉冲只动阴影不动几何: transform 缩放让药丸永远「不稳定」,
     自动化真点超时、触摸目标也飘（盲测实测点不开）。 */
  @keyframes dailyPulse{0%,100%{box-shadow:0 6px 18px rgba(74,50,32,.4),0 0 0 0 rgba(245,197,66,.55)}
    50%{box-shadow:0 6px 18px rgba(74,50,32,.4),0 0 0 7px rgba(245,197,66,0)}}
  @media (prefers-reduced-motion:reduce){#daily-pill.has-reward{animation:none}}
  #daily-overlay{position:fixed;inset:0;z-index:84;background:rgba(74,50,32,.55);display:none;
    align-items:center;justify-content:center;padding:16px}
  #daily-overlay.on{display:flex}
  .daily-modal{background:var(--cream,#fff8ee);border:3.5px solid var(--brown,#8a5a3b);
    border-radius:24px;max-width:420px;width:100%;max-height:92dvh;overflow-y:auto;
    padding:20px 18px;box-shadow:0 18px 44px rgba(0,0,0,.35);font-family:var(--font);
    animation:modalIn .35s cubic-bezier(.2,1.4,.4,1)}
  .daily-modal h2{margin:0 0 2px;font-size:22px;text-align:center}
  .daily-sub{text-align:center;font-weight:800;color:var(--ink-dim,#9a7a5c);font-size:13px;margin-bottom:12px}
  .daily-sec{font-weight:900;font-size:15px;margin:14px 0 8px}
  .d-task{display:flex;gap:10px;align-items:center;background:#fff;border:2.5px solid var(--line,#e8cf9f);
    border-radius:16px;padding:10px 12px;margin-bottom:8px;box-shadow:0 3px 0 var(--line,#e8cf9f)}
  .d-task .d-ico{font-size:26px;flex:none;width:36px;text-align:center}
  .d-task .d-mid{flex:1;min-width:0}
  .d-task .d-name{font-weight:900;font-size:14.5px;line-height:1.25}
  .d-task .d-prog{font-size:12px;font-weight:800;color:var(--ink-dim,#9a7a5c);font-variant-numeric:tabular-nums}
  .d-bar{height:9px;border-radius:99px;background:#f0e2c4;overflow:hidden;margin-top:4px}
  .d-bar>i{display:block;height:100%;background:var(--green,#5f9e6e);border-radius:99px;transition:width .4s}
  .d-claim{flex:none;background:var(--gold,#f5c542);color:#6b4a08;font-weight:900;border-radius:12px;
    padding:8px 12px;font-size:13.5px;box-shadow:0 3px 0 #c9931a;font-family:var(--font);cursor:pointer;
    font-variant-numeric:tabular-nums}
  .d-claim:active{transform:translateY(2px);box-shadow:0 1px 0 #c9931a}
  .d-claim:disabled{background:#e6d9bd;color:#a68f66;box-shadow:0 3px 0 #cbb98d;cursor:default}
  .d-claim.done{background:#cdeacb;color:#35603f;box-shadow:0 3px 0 #93c79b}
  .d-chain{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}
  .d-day{background:#fff;border:2.5px solid var(--line,#e8cf9f);border-radius:13px;padding:7px 1px;
    text-align:center;font-weight:900;min-width:0;overflow:hidden}
  .d-day .d-dn{font-size:11px;color:var(--ink-dim,#9a7a5c);white-space:nowrap}
  .d-day .d-dr{font-size:11px;color:#b97d10;font-variant-numeric:tabular-nums;white-space:nowrap}
  .d-day.today{border-color:var(--gold,#f5c542);background:#fff6d8;box-shadow:0 0 0 3px rgba(245,197,66,.45)}
  .d-day.got{opacity:.55}
  .d-wide{width:100%;margin-top:10px;padding:11px;font-size:15px;border-radius:15px}
  .daily-tomorrow{text-align:center;font-weight:800;color:var(--ink-dim,#9a7a5c);font-size:13px;
    margin-top:12px;line-height:1.5}`;
  document.head.appendChild(style);

  const pill = document.createElement('button');
  pill.id = 'daily-pill';
  pill.type = 'button';
  (document.getElementById('stage') ?? document.body).appendChild(pill);
  const overlay = document.createElement('div');
  overlay.id = 'daily-overlay';
  document.body.appendChild(overlay);

  const cycleDay = (): number => ((ledger.streak - 1) % 7) + 1;
  const streakClaimable = (): boolean => !ledger.streakClaimedDays.includes(ledger.day);
  const claimableCount = (): number =>
    ledger.tasks.filter((x) => !x.claimed && x.progress >= x.target).length
    + (ledger.tasks.every((x) => x.progress >= x.target) && !ledger.allClaimed ? 1 : 0)
    + (streakClaimable() ? 1 : 0);

  function renderPill(): void {
    const done = ledger.tasks.filter((x) => x.progress >= x.target).length;
    pill.innerHTML = `📅 ${t('daily.pill')} ${done}/3<span class="d-dot"></span>`;
    pill.classList.toggle('has-reward', claimableCount() > 0);
    pill.setAttribute('aria-label', t('daily.title'));
  }

  function taskName(x: DailyTask): string {
    return t(`daily.task.${x.type}`, { n: fmt(x.target) });
  }
  // 面板当前显示的金额快照：领取按显示值到账，显示多少到账多少；
  // 面板开着时每轮轮询按实时速率刷新（见 refreshPanelProgress）。
  let shown = { tasks: [0, 0, 0], chest: 0, streak: 0 };
  const computeShown = (v: GameView): typeof shown => ({
    tasks: ledger.tasks.map(() => rewardFor(TASK_SEC, v)),
    chest: rewardFor(CHEST_SEC, v),
    streak: rewardFor(CHAIN_SEC[cycleDay() - 1]!, v),
  });
  function renderPanel(): void {
    const v = host.view();
    const cd = cycleDay();
    const allDone = ledger.tasks.every((x) => x.progress >= x.target);
    shown = computeShown(v);
    // 未来天数是按当前速率的预估（标 ≈）；今天这一格与领取按钮同值，
    // 不标 ≈，点下去到账的就是这个数。
    const chain = CHAIN_SEC.map((sec, i) => {
      const d = i + 1;
      const got = d < cd || (d === cd && !streakClaimable());
      const amt = d === cd ? fmt(shown.streak) : `≈${fmt(rewardFor(sec, v))}`;
      return `<div class="d-day${d === cd ? ' today' : ''}${got ? ' got' : ''}">
        <div class="d-dn">${t('daily.dayN', { n: d })}</div>
        <div class="d-dr" id="daily-chain-${i}">${got ? '✓' : amt}</div></div>`;
    }).join('');
    overlay.innerHTML = `<div class="daily-modal" role="dialog" aria-label="${t('daily.title')}">
      <h2>📅 ${t('daily.title')}</h2>
      <div class="daily-sub">${t('daily.subtitle')}</div>
      <div class="daily-sec">🎯 ${t('daily.tasksTitle')}</div>
      ${ledger.tasks.map((x, i) => `
      <div class="d-task">
        <div class="d-ico">${TASK_ICON[x.type]}</div>
        <div class="d-mid">
          <div class="d-name">${taskName(x)}</div>
          <div class="d-prog" id="daily-prog-${i}">${fmt(Math.min(x.progress, x.target))} / ${fmt(x.target)}</div>
          <div class="d-bar"><i id="daily-bar-${i}" style="width:${Math.min(100, (x.progress / x.target) * 100)}%"></i></div>
        </div>
        <button type="button" class="d-claim${x.claimed ? ' done' : ''}" id="daily-claim-${i}"
          data-action="task" data-i="${i}" ${x.claimed || x.progress < x.target ? 'disabled' : ''}>
          ${x.claimed ? `✓ ${t('daily.claimed')}` : `+${fmt(shown.tasks[i]!)} 🪙`}</button>
      </div>`).join('')}
      <button type="button" class="d-claim d-wide${ledger.allClaimed ? ' done' : ''}" data-action="all"
        id="daily-chest" ${!allDone || ledger.allClaimed ? 'disabled' : ''}>
        ${ledger.allClaimed ? `✓ ${t('daily.allDone')}` : `🎁 ${t('daily.allBonus', { n: fmt(shown.chest) })}`}</button>
      <div class="daily-sec">🔥 ${t('daily.streakTitle', { n: ledger.streak })}</div>
      <div class="d-chain">${chain}</div>
      <button type="button" class="d-claim d-wide${streakClaimable() ? '' : ' done'}" data-action="streak"
        id="daily-streak" ${streakClaimable() ? '' : 'disabled'}>
        ${streakClaimable()
          ? `🔥 ${t('daily.streakClaim', { n: cd, reward: fmt(shown.streak) })}`
          : `✓ ${t('daily.streakDone')}`}</button>
      <div class="daily-tomorrow" id="daily-tomorrow">${t('daily.tomorrow', {
        n: (cd % 7) + 1, reward: fmt(rewardFor(CHAIN_SEC[cd % 7]!, v)),
      })}</div>
      <button type="button" class="ghost-btn" data-action="close" style="width:100%">${t('daily.close')}</button>
    </div>`;
  }
  /** 面板开着时只刷进度条/数字/按钮可用态与金额，不重建 DOM（防点按被吞）。
   *  金额按实时速率重算并同步 shown 快照，显示与到账永远同值。 */
  function refreshPanelProgress(): void {
    if (!overlay.classList.contains('on')) return;
    const v = host.view();
    const cd = cycleDay();
    shown = computeShown(v);
    ledger.tasks.forEach((x, i) => {
      const prog = document.getElementById(`daily-prog-${i}`);
      const bar = document.getElementById(`daily-bar-${i}`);
      const btn = document.getElementById(`daily-claim-${i}`) as HTMLButtonElement | null;
      if (prog) prog.textContent = `${fmt(Math.min(x.progress, x.target))} / ${fmt(x.target)}`;
      if (bar) bar.style.width = `${Math.min(100, (x.progress / x.target) * 100)}%`;
      if (btn && !x.claimed) {
        btn.disabled = x.progress < x.target;
        btn.textContent = `+${fmt(shown.tasks[i]!)} 🪙`;
      }
    });
    const chest = document.getElementById('daily-chest') as HTMLButtonElement | null;
    if (chest && !ledger.allClaimed) {
      chest.disabled = !ledger.tasks.every((x) => x.progress >= x.target);
      chest.textContent = `🎁 ${t('daily.allBonus', { n: fmt(shown.chest) })}`;
    }
    const streakBtn = document.getElementById('daily-streak') as HTMLButtonElement | null;
    if (streakBtn && streakClaimable()) {
      streakBtn.textContent = `🔥 ${t('daily.streakClaim', { n: cd, reward: fmt(shown.streak) })}`;
    }
    CHAIN_SEC.forEach((sec, i) => {
      const cell = document.getElementById(`daily-chain-${i}`);
      if (!cell) return;
      const d = i + 1;
      const got = d < cd || (d === cd && !streakClaimable());
      if (!got) cell.textContent = d === cd ? fmt(shown.streak) : `≈${fmt(rewardFor(sec, v))}`;
    });
    const tomorrow = document.getElementById('daily-tomorrow');
    if (tomorrow) {
      tomorrow.textContent = t('daily.tomorrow', {
        n: (cd % 7) + 1, reward: fmt(rewardFor(CHAIN_SEC[cd % 7]!, v)),
      });
    }
  }

  function grant(amount: number): void {
    const gained = host.grantCoins(amount);
    host.toast(`+${fmt(gained)} 🪙`);
    host.refresh();
    host.persist();
  }
  overlay.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    if (el === overlay) { overlay.classList.remove('on'); return; }
    const btn = el.closest<HTMLButtonElement>('[data-action]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.action;
    if (act === 'close') { overlay.classList.remove('on'); return; }
    // 领取按面板当前显示值到账（shown 快照，轮询实时刷新），不重算——
    // 重算与显示之间隔着一次速率变化就会出现显示≠到账。
    if (act === 'task') {
      const i = Number(btn.dataset.i);
      const x = ledger.tasks[i]!;
      if (x.claimed || x.progress < x.target) return;
      x.claimed = true; save(true);
      grant(shown.tasks[i]!);
    } else if (act === 'all') {
      if (ledger.allClaimed || !ledger.tasks.every((x) => x.progress >= x.target)) return;
      ledger.allClaimed = true; save(true);
      grant(shown.chest);
    } else if (act === 'streak') {
      if (!streakClaimable()) return;
      ledger.streakClaimedDays.push(ledger.day); save(true);
      grant(shown.streak);
    } else return;
    renderPill();
    renderPanel();
  });
  pill.addEventListener('click', () => {
    // 弹窗/选择卡开着时不叠每日面板（穿透保护期间的误点直接忽略）。
    if (document.querySelector('.overlay.on')) return;
    renderPanel(); overlay.classList.add('on');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') overlay.classList.remove('on');
  });
  onLangChange(() => { renderPill(); if (overlay.classList.contains('on')) renderPanel(); });

  // ---------- 进度轮询（差分计数，prestige 掉级不扣进度） ----------
  function poll(): void {
    const v = host.view();
    if (rollDay(v)) { renderPill(); if (overlay.classList.contains('on')) renderPanel(); return; }
    const c = counters(v);
    const inc = {
      buy: Math.max(0, c.levels - ledger.prev.levels),
      hire: Math.max(0, c.managers - ledger.prev.managers),
      upgrade: Math.max(0, c.upgrades - ledger.prev.upgrades),
      party: c.party && !ledger.prev.party ? 1 : 0,
    };
    let changed = false;
    for (const x of ledger.tasks) {
      const before = x.progress;
      if (x.type === 'serve') x.progress = Math.max(x.progress, v.clicks - ledger.baseClicks);
      else if (x.type === 'earn') x.progress = Math.max(x.progress, v.totalEarned - ledger.baseEarned);
      else x.progress += inc[x.type];
      if (x.progress !== before) changed = true;
    }
    ledger.prev = c;
    if (changed) { save(); renderPill(); }
    refreshPanelProgress(); // 面板开着时金额随速率实时刷新（关着时内部早退）
  }
  renderPill();
  window.setInterval(poll, 700);
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(true); });
  window.addEventListener('beforeunload', () => save(true));
  if (new URLSearchParams(location.search).get('daily') === 'open') {
    setTimeout(() => { renderPanel(); overlay.classList.add('on'); }, 400);
  }
}
