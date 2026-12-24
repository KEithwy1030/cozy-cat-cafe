// Cozy Cat Café 双语字典：英文默认，中文切换，localStorage 记住选择。
//
// 键名规范（UI 路交 i18n-keys.md 后按此补齐，勿另起一套）：
// - 全小写点分命名空间：<域>.<对象>.<字段>，对象用 camelCase 单词或序号。
//   例：station.espresso.name / event.rushHour.desc / story.chapter.1.title
// - 域：game / ui / currency / station / staff / upgrade / achievement /
//       prestige / event / offline / share / revive / story / settings /
//       tutorial / toast / confirm
// - 字段后缀：.name 名称、.desc 说明、.title 标题、.action 按钮动词、
//   .locked 未解锁文案、.done 完成文案。
// - 占位符用 {name} 形式，t(key, { name: value }) 注入；数值格式化归 UI 层。
// - 每键 EN+ZH 双份（[en, zh] 元组，类型保证不漏译）；缺键回退英文，再缺回退键名本身。
// - 站点另有序号别名 station.1.name … station.8.name（与 slug 键同值），方便 sim 按 index 取。

export type Lang = 'en' | 'zh';

const LANG_KEY = 'cozy-cat-cafe:lang';
let current: Lang = 'en';
try {
  // 优先级：URL ?lang=zh/en > localStorage 存档 > 浏览器语言（zh* 中文，其余英文）
  const urlLang = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('lang') : null;
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(LANG_KEY) : null;
  if (urlLang === 'zh' || urlLang === 'en') current = urlLang;
  else if (saved === 'zh' || saved === 'en') current = saved;
  else if (typeof navigator !== 'undefined' && (navigator.language || '').toLowerCase().startsWith('zh')) current = 'zh';
} catch { /* 默认英文 */ }

const listeners = new Set<(lang: Lang) => void>();

export function getLang(): Lang { return current; }

export function setLang(lang: Lang): void {
  if (lang !== 'en' && lang !== 'zh') return;
  current = lang;
  try { localStorage.setItem(LANG_KEY, lang); } catch { /* 忽略 */ }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    document.title = t('game.title');
  }
  listeners.forEach((fn) => fn(lang));
}

/** 语言切换订阅（UI 重渲染用），返回退订函数。 */
export function onLangChange(fn: (lang: Lang) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

type Entry = readonly [en: string, zh: string];

const DICT: Record<string, Entry> = {
  // ---------- 游戏名 / 通用 ----------
  'game.title': ['Cozy Cat Café', '暖心猫咖'],
  'game.subtitle': ['A tiny café run by very serious cats', '一间由猫咪认真经营的小咖啡馆'],
  'game.tagline': ['Serve the customers in line, hire cats, grow the coziest café in town.', '招呼排队的顾客、雇猫店员，把小店做成全镇最暖的地方。'],
  'ui.play': ['Play', '开始'],
  'ui.continue': ['Continue', '继续'],
  'ui.close': ['Close', '关闭'],
  'ui.confirm': ['Confirm', '确定'],
  'ui.cancel': ['Cancel', '取消'],
  'ui.back': ['Back', '返回'],
  'ui.next': ['Next', '下一步'],
  'ui.skip': ['Skip', '跳过'],
  'ui.claim': ['Claim', '领取'],
  'ui.claimed': ['Claimed', '已领取'],
  'ui.locked': ['Locked', '未解锁'],
  'ui.level': ['Lv. {level}', '{level} 级'],
  'ui.max': ['MAX', '满级'],
  'ui.buy': ['Buy', '购买'],
  'ui.buyAmount': ['Buy ×{amount}', '买 ×{amount}'],
  'ui.owned': ['Owned: {count}', '拥有 {count}'],
  'ui.cost': ['Cost: {cost}', '花费 {cost}'],
  'ui.perSecond': ['{amount}/sec', '{amount}/秒'],
  'ui.perTap': ['{amount}/customer', '{amount}/位顾客'],
  'ui.totalPerSecond': ['Income: {amount}/sec', '收入 {amount}/秒'],
  'ui.notEnough': ['Not enough coins', '金币不够'],
  'ui.tapHint': ['Tap the customers in line to earn coins!', '点排队的顾客赚金币！'],
  'ui.loading': ['Brewing…', '冲泡中…'],
  'ui.saved': ['Saved', '已保存'],
  'ui.new': ['NEW', '新'],
  'ui.free': ['Free', '免费'],
  'ui.seconds': ['{seconds}s', '{seconds} 秒'],
  'ui.minutes': ['{minutes}m', '{minutes} 分钟'],
  'ui.hours': ['{hours}h', '{hours} 小时'],
  'ui.multiplier': ['×{mult}', '×{mult}'],

  // ---------- 货币 ----------
  'currency.coins': ['Coins', '金币'],
  'currency.hearts': ['Hearts', '爱心'],
  'currency.stars': ['Cozy Stars', '暖心星星'],
  'currency.gems': ['Gems', '宝石'],

  // ---------- 站点（8 个，slug 键；序号别名在文件末尾生成） ----------
  'station.title': ['Café Stations', '咖啡馆站点'],
  'station.espresso.name': ['Espresso Counter', '意式咖啡台'],
  'station.espresso.desc': ['Where every great day starts — one shot at a time.', '美好的一天，从一杯浓缩开始。'],
  'station.pastry.name': ['Pastry Case', '糕点柜'],
  'station.pastry.desc': ['Croissants so flaky, the cats nap in the crumbs.', '酥到掉渣的可颂，猫咪在碎屑里打盹。'],
  'station.bubbleTea.name': ['Bubble Tea Bar', '珍珠奶茶吧'],
  'station.bubbleTea.desc': ['Chewy pearls, sweet milk, zero regrets.', 'Q 弹珍珠，香甜奶茶，快乐无负担。'],
  'station.lounge.name': ['Cat Lounge', '猫咪休息区'],
  'station.lounge.desc': ['Guests pay for coffee. They stay for the purring.', '客人是为咖啡来的，是为呼噜声留下的。'],
  'station.books.name': ['Book Nook', '阅读角'],
  'station.books.desc': ['Old novels, warm lamps, and a cat on every lap.', '旧小说、暖台灯，和膝盖上的一只猫。'],
  'station.garden.name': ['Garden Terrace', '花园露台'],
  'station.garden.desc': ['Sunshine, catnip planters, and slow afternoons.', '阳光、猫薄荷盆栽，和慢悠悠的下午。'],
  'station.bakery.name': ['Bakery Kitchen', '烘焙厨房'],
  'station.bakery.desc': ['The whole street follows the smell of fresh bread.', '整条街都循着面包香找过来。'],
  'station.rooftop.name': ['Rooftop Café', '屋顶咖啡馆'],
  'station.rooftop.desc': ['Coffee above the city, cats above it all.', '在城市之上喝咖啡，猫咪在一切之上。'],
  'station.locked': ['Earn {cost} coins to unlock', '赚到 {cost} 金币解锁'],
  'station.income': ['{amount}/sec each', '每个 {amount}/秒'],
  'station.totalIncome': ['Total {amount}/sec', '合计 {amount}/秒'],

  // ---------- 店员 ----------
  'staff.title': ['Cat Staff', '猫店员'],
  'staff.hire': ['Hire', '雇佣'],
  'staff.hired': ['On duty', '已上岗'],
  'staff.hireCost': ['Hire for {cost}', '{cost} 雇佣'],
  'staff.desc': ['Each cat automates one station and boosts its income.', '每只猫自动经营一个站点并提升其收入。'],
  'staff.boost': ['Station income ×{mult}', '站点收入 ×{mult}'],
  'staff.allHired': ['Every station has its cat. Purrfect.', '每个站点都有猫了，完美。'],
  'staff.cat.1.name': ['Mochi', '麻薯'],
  'staff.cat.1.role': ['Head Barista', '首席咖啡师'],
  'staff.cat.2.name': ['Pudding', '布丁'],
  'staff.cat.2.role': ['Pastry Guard', '糕点守护者'],
  'staff.cat.3.name': ['Boba', '波霸'],
  'staff.cat.3.role': ['Bubble Tea Pro', '奶茶高手'],
  'staff.cat.4.name': ['Noodle', '面条'],
  'staff.cat.4.role': ['Professional Napper', '职业陪睡员'],
  'staff.cat.5.name': ['Professor Whiskers', '胡须教授'],
  'staff.cat.5.role': ['Book Curator', '图书管理员'],
  'staff.cat.6.name': ['Sunny', '晴晴'],
  'staff.cat.6.role': ['Garden Keeper', '花园园丁'],
  'staff.cat.7.name': ['Biscuit', '饼干'],
  'staff.cat.7.role': ['Master Baker', '烘焙大师'],
  'staff.cat.8.name': ['Captain', '船长'],
  'staff.cat.8.role': ['Rooftop Lookout', '屋顶瞭望员'],

  // ---------- 升级 ----------
  'upgrade.title': ['Upgrades', '升级'],
  'upgrade.buy': ['Upgrade', '升级'],
  'upgrade.done': ['Upgraded!', '升级完成！'],
  'upgrade.empty': ['No upgrades yet — keep brewing!', '暂无升级，继续冲咖啡吧！'],
  'upgrade.tap.name': ['Golden Paw', '黄金猫爪'],
  'upgrade.tap.desc': ['Serving customers pays ×{mult}', '点顾客收益 ×{mult}'],
  'upgrade.all.name': ['Cozy Atmosphere', '温馨氛围'],
  'upgrade.all.desc': ['All income ×{mult}', '全部收入 ×{mult}'],
  'upgrade.station.name': ['{station} Deluxe', '{station} 豪华版'],
  'upgrade.station.desc': ['{station} income ×{mult}', '{station} 收入 ×{mult}'],
  'upgrade.offline.name': ['Night Shift Cats', '夜班猫咪'],
  'upgrade.offline.desc': ['Offline earnings +{percent}%', '离线收益 +{percent}%'],
  'upgrade.crit.name': ['Lucky Paw', '幸运猫爪'],
  'upgrade.crit.desc': ['Serving a customer has a {percent}% chance for ×{mult} coins', '点顾客有 {percent}% 概率获得 ×{mult} 金币'],

  // ---------- 成就 ----------
  'achievement.title': ['Achievements', '成就'],
  'achievement.unlocked': ['Achievement unlocked!', '成就解锁！'],
  'achievement.progress': ['{current} / {target}', '{current} / {target}'],
  'achievement.firstTap.name': ['First Sip', '第一口'],
  'achievement.firstTap.desc': ['Serve your first customer in line', '招呼第一位排队顾客'],
  'achievement.firstHire.name': ['First Employee', '第一位员工'],
  'achievement.firstHire.desc': ['Hire your first cat', '雇佣第一只猫店员'],
  'achievement.rich.name': ['Coin Mountain', '金币小山'],
  'achievement.rich.desc': ['Earn {amount} coins in total', '累计赚取 {amount} 金币'],
  'achievement.stations.name': ['Full House', '全店开张'],
  'achievement.stations.desc': ['Own {count} stations', '拥有 {count} 个站点'],
  'achievement.prestige.name': ['Star Collector', '星星收藏家'],
  'achievement.prestige.desc': ['Prestige for the first time', '第一次声望重置'],
  'achievement.taps.name': ['Busy Paws', '忙碌的爪子'],
  'achievement.taps.desc': ['Serve {count} customers in line', '招呼 {count} 位排队顾客'],

  // ---------- 声望 ----------
  'prestige.title': ['Prestige', '声望'],
  'prestige.stars': ['Cozy Stars', '暖心星星'],
  'prestige.desc': ['Restart the café and earn Cozy Stars. Each star = +10% all income, forever.', '重新开店并获得暖心星星，每颗星永久 +10% 全部收入。'],
  'prestige.action': ['Prestige now', '立即声望重置'],
  'prestige.gain': ['Reopening now grants +{n} Cozy Stars', '现在重新开店可得 +{n} 颗暖心星星'],
  'prestige.currentBonus': ['Current bonus: income ×{mult}', '当前加成：收入 ×{mult}'],
  'prestige.nextBonus': ['After prestige: income ×{mult}', '重置后：收入 ×{mult}'],
  'prestige.notReady': ['Earn more coins to prestige', '再赚些金币就能声望重置了'],
  'prestige.confirm': ['Restart the café? Stations and coins reset, stars stay forever.', '确定重新开店吗？站点和金币会重置，星星永久保留。'],
  'prestige.done': ['A brand-new café, with starlight in the windows.', '一家崭新的咖啡馆，窗边落满星光。'],

  // ---------- 随机事件（4 个） ----------
  'event.title': ['Special Event', '特别事件'],
  'event.claim': ['Claim reward', '领取奖励'],
  'event.rushHour.name': ['Morning Rush!', '早高峰！'],
  'event.rushHour.desc': ['A queue out the door! Income ×{mult} for {seconds} seconds.', '门口排起长队！{seconds} 秒内收入 ×{mult}。'],
  'event.rainyDay.name': ['Rainy Day Shelter', '雨天避风港'],
  'event.rainyDay.desc': ['Everyone ducks in from the rain and orders something warm. +{amount} coins!', '大家躲进店里避雨，纷纷点上热饮。+{amount} 金币！'],
  'event.influencer.name': ['Influencer Visit', '网红探店'],
  'event.influencer.desc': ['A famous catfluencer just posted your café. Tips pour in: +{amount} coins!', '知名猫咪网红刚发了你的店，小费涌进来：+{amount} 金币！'],
  'event.strayCat.name': ['A Stray Cat Appears', '流浪猫来访'],
  'event.strayCat.desc': ['A hungry stray found your door. Feed it and it may bring friends — and luck.', '一只饿坏的流浪猫找到了你的门。喂饱它，它会带来朋友和好运。'],
  'event.strayCat.action': ['Feed the cat', '喂猫'],
  'event.expiresIn': ['Ends in {seconds}s', '{seconds} 秒后结束'],
  'event.active': ['{name} active: ×{mult}', '{name} 生效中：×{mult}'],

  // ---------- 离线收益 ----------
  'offline.title': ['While You Were Away', '你不在的时候'],
  'offline.desc': ['Your cats kept the café running for {time}.', '你不在的 {time} 里，猫咪们一直在经营。'],
  'offline.earned': ['You earned {amount} coins', '赚到了 {amount} 金币'],
  'offline.claim': ['Collect {n} coins', '收下 {n} 金币'],
  'offline.double': ['Watch an ad to double it', '看广告翻倍领取'],
  'offline.capped': ['Offline earnings cap reached — upgrade Night Shift Cats for more.', '离线收益已达上限，升级「夜班猫咪」可提高。'],

  // ---------- 分享 / 复活 / 加速 ----------
  'share.title': ['Share Your Café', '分享你的咖啡馆'],
  'share.action': ['Share', '分享'],
  'share.text': ['I run a cozy cat café and my cats earn {n} coins/sec! Come play Cozy Cat Café 🐱☕', '我开了一间暖心猫咖，猫店员每秒赚 {n} 金币！来玩《暖心猫咖》🐱☕'],
  'share.copied': ['Link copied!', '链接已复制！'],
  'share.reward': ['Share to earn {amount} coins', '分享可得 {amount} 金币'],
  'revive.title': ['The Cats Miss You!', '猫咪们想你了！'],
  'revive.desc': ['Come back and the cats will brew you a welcome gift: {amount} coins.', '回来吧，猫咪为你准备了欢迎礼：{amount} 金币。'],
  'revive.action': ['Claim welcome gift', '领取欢迎礼'],
  'boost.title': ['Purr Power Boost', '呼噜能量加速'],
  'boost.desc': ['Income ×{mult} for {minutes} minutes', '{minutes} 分钟内收入 ×{mult}'],
  'boost.action': ['Activate boost', '开启加速'],
  'boost.watchAd': ['Watch an ad for ×{mult} income', '看广告获得 ×{mult} 收入'],
  'boost.active': ['2× income · {n} left', '2× 收入 · 剩 {n}'],
  'ad.loading': ['Ad loading…', '广告加载中…'],
  'ad.reward': ['Reward earned!', '奖励到账！'],
  'ad.unavailable': ['Ad not available right now', '广告暂时不可用'],

  // ---------- 故事（5 章） ----------
  'story.title': ['Our Story', '我们的故事'],
  'story.chapter': ['Chapter {n}', '第 {n} 章'],
  'story.locked': ['Reach {amount} total coins to unlock', '累计赚到 {amount} 金币解锁'],
  'story.chapter.1.title': ['A Rainy Beginning', '雨天的开始'],
  'story.chapter.1.desc': ['You found Mochi soaked under the awning, and one warm milk later, you had a business partner.', '你在屋檐下捡到淋湿的麻薯，一杯热牛奶之后，你多了一位合伙人。'],
  'story.chapter.2.title': ['The First Regulars', '第一批常客'],
  'story.chapter.2.desc': ['The neighbors came for coffee and stayed for the cats. Someone left a five-star review: "10/10, would be judged by a cat again."', '邻居们为咖啡而来，为猫咪留下。有人给了五星好评：「满分，愿意再被猫审视一次。」'],
  'story.chapter.3.title': ['Growing Pains', '成长的烦恼'],
  'story.chapter.3.desc': ['The queue grew, the cups ran out, and Pudding started guarding the pastries like treasure. Time to expand.', '队伍变长，杯子不够，布丁开始像守宝藏一样守着糕点。是时候扩店了。'],
  'story.chapter.4.title': ['The Café Everyone Knows', '全镇都知道的店'],
  'story.chapter.4.desc': ['Travelers plan detours just to sit in the garden terrace. The cats pretend not to care. They care.', '旅行者专程绕路来花园露台坐坐。猫咪们假装不在乎。其实很在乎。'],
  'story.chapter.5.title': ['Stars Over the Rooftop', '屋顶上的星星'],
  'story.chapter.5.desc': ['On the rooftop, above the city lights, Captain watches the stars. This little café became a home — for everyone.', '屋顶上，船长望着城市灯火之上的星星。这家小店成了所有人的家。'],

  // ---------- 设置 ----------
  'settings.title': ['Settings', '设置'],
  'settings.sound': ['Sound', '音效'],
  'settings.music': ['Music', '音乐'],
  'settings.mute': ['Mute', '静音'],
  'settings.unmute': ['Unmute', '取消静音'],
  'settings.language': ['Language', '语言'],
  'settings.langEn': ['English', 'English'],
  'settings.langZh': ['中文', '中文'],
  'settings.vibration': ['Vibration', '震动'],
  'settings.reset': ['Reset save', '重置存档'],
  'settings.resetConfirm': ['Erase everything and start over? This cannot be undone.', '确定清空一切重新开始吗？此操作无法撤销。'],
  'settings.version': ['Version {version}', '版本 {version}'],
  'settings.credits': ['Made with love and cat hair.', '用爱与猫毛制作。'],

  // ---------- 教程 / 提示 / 确认 ----------
  'tutorial.tap': ['Tap the cat customers below!', '点下面排队的猫顾客！'],
  'tutorial.earn': ['Tap customers to save up · {cur}/{target} 🪙', '点顾客攒钱 · {cur}/{target} 🪙'],
  'tutorial.buy': ['Saved enough! Tap the glowing button 👇', '攒够了！点发光的按钮 👇'],
  'tutorial.hire': ['Saved enough! Tap the glowing button to hire the cat 🐾', '攒够了！点发光的按钮雇猫 🐾'],
  'tutorial.prestige': ['Prestige to earn stars and grow faster next time.', '声望重置获得星星，下次成长更快。'],
  'toast.welcomeBack': ['Welcome back!', '欢迎回来！'],
  'toast.newStation': ['New station unlocked: {station}', '新站点解锁：{station}'],
  'toast.newCat': ['{cat} joined the team!', '{cat} 加入团队！'],
  'toast.crit': ['Lucky paw! ×{mult}', '幸运猫爪！×{mult}'],
  'confirm.resetDone': ['Save erased. A fresh café awaits.', '存档已清空，新的咖啡馆在等你。'],

  // ---------- 整合补齐：UI/sim 实际键名（2026-12-23 QA） ----------
  'tab.shop': ['Café', '咖啡馆'], 'tab.upgrades': ['Upgrades', '升级'],
  'tab.achievements': ['Awards', '成就'], 'tab.prestige': ['Prestige', '声望'],
  'tab.settings': ['Settings', '设置'],
  'hud.perSecond': ['Auto {n}/sec', '自动 {n}/秒'],
  'hud.rateHelp': ['Auto income per second — hire a cat manager to start it', '自动收入/秒，雇猫店员后才开始涨'],
  'hud.starLabel': ['Prestige', '声望'],
  'hud.starHelp': ['Cozy Stars: prestige currency, each star = +10% income forever', '暖心星星：声望货币，每颗永久 +10% 收入'],
  'hud.tapHint': ['Tap the customers in line to earn coins!', '点排队的顾客赚金币！'],
  'shop.level': ['Lv.{n}', '{n} 级'], 'shop.output': ['{n}/sec', '{n}/秒'],
  'shop.locked': ['Locked', '未解锁'], 'shop.notOwned': ['Not opened yet', '还没开'], 'shop.hire': ['Hire cat', '雇猫店员'],
  'shop.needsManager': ['Needs a cat to earn 🐾', '需店员才自动赚 🐾'],
  'shop.managed': ['Cat on duty 🐾', '猫店员在岗 🐾'],
  'station.milk.name': ['Warm Milk', '暖牛奶'], 'station.milk.desc': ['A saucer of comfort', '一碟暖心的安慰'],
  'station.croissant.name': ['Croissant Oven', '可颂烤箱'], 'station.croissant.desc': ['Flaky, buttery, purrfect', '酥脆黄油香，完美'],
  'station.cake.name': ['Cake Counter', '蛋糕柜台'], 'station.cake.desc': ['Slices that sell themselves', '自己会卖的蛋糕片'],
  'station.matcha.name': ['Matcha Corner', '抹茶角'], 'station.matcha.desc': ['Calm green whisking', '安静地打着绿色茶筅'],
  'station.icecream.name': ['Ice Cream Cart', '冰淇淋车'], 'station.icecream.desc': ['Brain freeze, warm hearts', '冻脑子，暖人心'],
  'station.terrace.name': ['Sunny Terrace', '阳光露台'], 'station.terrace.desc': ['Naps with a view', '带风景的午睡'],
  'station.statue.name': ['Golden Cat Statue', '金猫雕像'], 'station.statue.desc': ['It waves. Money follows.', '它招手，钱就来。'],
  'boost.double': ['▶ Ad · 2× income 4h', '▶ 看广告 · 2×收入4小时'],
  'ads.unlock.toast': ['🎉 New: the small buttons on the left give rewards for an ad — optional!', '🎉 新功能：左边小按钮看广告得奖励，不看也能玩'],
  'boost.instant': ['▶ Ad · instant 2h coins', '▶ 看广告 · 立得2小时金币'],
  'shop.canBuy': ['Can buy', '可买'], 'shop.saving': ['Saving · {n} to go', '攒钱中 · 还差{n}'],
  'shop.lockedBtn': ['Locked', '未解锁'], 'shop.needStation': ['Open this station first', '先开这个站'],
  'choice.tapCard': ['👆 Tap the whole card to pick this', '👆 点整张卡选这个'],
  'choice.picked': ['✓ Picked!', '✓ 选好了！'],
  'boost.shared': ['Thanks for sharing! Reward granted 🎉', '感谢分享！奖励已发放 🎉'],
  'boost.copied': ['Copied! Paste it anywhere to share — reward granted 🎉', '已复制！粘贴到任意地方分享，奖励已发放 🎉'],
  'boost.cancelled': ['Share cancelled — no reward. Tap again to retry.', '已取消分享，没有奖励。可以再点一次重试。'],
  'share.previewTitle': ['Share Your Café Card', '分享你的猫咖卡'],
  'share.previewDesc': ['Share this card to earn the reward. Downloading the card alone does not earn it.', '把这张卡分享出去即可得奖励；只下载卡片不发奖。'],
  'share.previewAction': ['🔗 Share & earn reward', '🔗 分享得奖励'],
  'share.downloadCard': ['⬇ Download card only (no reward)', '⬇ 只下载卡片（不发奖）'],
  'share.cardDownloaded': ['Card downloaded (downloads do not count as shares — no reward).', '卡片已下载（下载不算分享，不发奖）。'],
  'share.clipboardTitle': ['Copy & Share', '复制分享'],
  'share.clipboardDesc': ['This device cannot open a share sheet, so we will copy your café card text + link. Paste it anywhere to share, and the reward is yours.\nCopy-share rewards: up to {cap} per day, {min} min apart. You have {remaining} left today.', '这台设备打不开系统分享，我们会复制你的猫咖文案+链接，粘贴到任意地方分享即可得奖励。\n复制分享奖励：每天最多 {cap} 次、间隔 {min} 分钟，你今天还剩 {remaining} 次。'],
  'share.clipboardConfirm': ['📋 Copy & earn reward', '📋 复制得奖励'],
  'share.manualTitle': ['Copy It Yourself', '手动复制'],
  'share.manualDesc': ['Automatic copy failed. Long-press / select the text below, copy it, paste it anywhere to share, then tap done:\n\n{text}', '自动复制失败。请长按/选中下面文字复制，粘贴到任意地方分享，然后点完成：\n\n{text}'],
  'share.manualDone': ['✓ I copied it', '✓ 我已复制'],
  'share.capped': ['Copy-share reward limit reached (daily cap / cooldown) — no reward this time. Real sharing still works!', '复制分享奖励已达上限（每日次数/冷却中），这次没有奖励。用系统分享仍可得奖！'],
  'share.failed': ['Sharing failed — no reward. Tap again to retry.', '分享失败，没有奖励。可以再点一次重试。'],
  'event.nextIn': ['✨ Event in {n}', '✨ 事件倒计时 {n}'],
  'event.rush.countdown': ['{n}s left', '剩 {n} 秒'],
  'event.vipCat.title': ['🐱 VIP Cat!', '🐱 贵宾猫！'],
  'event.vipCat.desc': ['A very important cat left a huge tip: +{n} coins', '一位贵宾猫留下了大笔小费：+{n} 金币'],
  'event.goldenPaw.title': ['🐾 Golden Paw!', '🐾 黄金猫爪！'],
  'event.goldenPaw.desc': ['Serving customers pays 10× — tap the line!', '点顾客收益 ×10，快点排队顾客！'],
  'event.luckyNap.title': ['😴 Lucky Nap', '😴 幸运午睡'],
  'event.luckyNap.desc': ['Offline earnings doubled for the next 12h', '接下来 12 小时离线收益翻倍'],
  // 张力事件（限时大单 + 猫咪派对，场景演出用）
  'event.party.name': ['🎉 Cat Party!', '🎉 猫咪派对！'],
  'event.party.desc': ['Guests pour in! All income ×{mult} for {seconds}s — tap tap tap!', '顾客涌入！{seconds} 秒内全部收益 ×{mult}，快点快点！'],
  'event.party.pill': ['🎉 Party: income ×{mult} · {n}s', '🎉 派对：收益×{mult} · {n}秒'],
  'event.party.pillActive': ['🎉 Party! Income ×{mult} · {n}s left', '🎉 派对中！收益×{mult} · 剩{n}秒'],
  'event.bigOrder.name': ['🧳 Big Order!', '🧳 大客户订单！'],
  'event.bigOrder.arrive': ['Serve {target} guests in {seconds}s for +{bounty} coins!', '{seconds} 秒内服务 {target} 位顾客，赏金 +{bounty} 金币！'],
  'event.bigOrder.progress': ['🧳 {progress}/{target}', '🧳 大单 {progress}/{target}'],
  'event.bigOrder.bounty': ['+{bounty} coins', '赏金 +{bounty} 金币'],
  'event.bigOrder.done': ['🧳 Big Order Done!', '🧳 大单完成！'],
  'event.bigOrder.doneSub': ['+{bounty} coins — the big client is thrilled! 🎉', '赏金 +{bounty} 金币，大客户超满意！🎉'],
  'event.bigOrder.failed': ['The big client slipped away… bounty lost, no penalty', '大客户溜走了…赏金没了，不扣本金'],
  'toast.served': ['+{n} 🪙 served!', '服务完成 +{n} 🪙'],
  'hire.celebrate.first': ['🎉 First cat hired — auto-earning starts now!', '🎉 第一只猫上岗 — 自动赚钱开始！'],
  'hire.celebrate.title': ['🐾 Cat on duty!', '🐾 猫店员上岗！'],
  'hire.celebrate.rate': ['Auto income {n} 🪙/s and climbing', '自动收入 {n} 🪙/秒，还在涨'],
  'hire.celebrate.sub': ['It serves guests on its own — you can stop tapping', '它自己招呼顾客，你停手也进账'],
  'toast.hired': ['Cat on duty! It auto-serves guests — watch coins pour in 🐾', '猫店员上岗！自动招呼顾客，金币哗哗涨 🐾'],
  'toast.cantAfford': ['Not enough coins yet', '金币还不够'],
  'milestone': ['Milestone! {n} coins earned 🎉', '里程碑！累计赚到 {n} 金币 🎉'],
  'prestige.current': ['You have {n} ★', '你有 {n} 颗星星 ★'],
  'prestige.locked': ['Earn more to unlock prestige', '再多赚些就能声望重置'],
  'upgrade.owned': ['Owned', '已拥有'],
  'ach.locked': ['???', '???'],
  'settings.on': ['On', '开'], 'settings.off': ['Off', '关'],
  'story.continue': ['Continue', '继续'],
  'story.skip': ['Skip story', '跳过故事'],
  'story.chapter1.title': ['A Rainy Beginning', '雨天的开始'],
  'story.chapter2.title': ['The First Regulars', '第一批常客'],
  'story.chapter3.title': ['Growing Pains', '成长的烦恼'],
  'story.chapter4.title': ['The Café Everyone Knows', '全镇都知道的店'],
  'story.chapter5.title': ['Stars Over the Rooftop', '屋顶上的星星'],
  // sim 升级（29）
  'upgrade.milkSaucerMastery1.name': ['Warm Milk Mastery I', '暖牛奶精通 I'], 'upgrade.milkSaucerMastery1.desc': ['Warm Milk income ×2', '暖牛奶收入 ×2'],
  'upgrade.milkSaucerMastery2.name': ['Warm Milk Mastery II', '暖牛奶精通 II'], 'upgrade.milkSaucerMastery2.desc': ['Warm Milk income ×2 again', '暖牛奶收入再 ×2'],
  'upgrade.espressoMastery1.name': ['Espresso Mastery I', '意式咖啡精通 I'], 'upgrade.espressoMastery1.desc': ['Espresso income ×2', '意式咖啡收入 ×2'],
  'upgrade.espressoMastery2.name': ['Espresso Mastery II', '意式咖啡精通 II'], 'upgrade.espressoMastery2.desc': ['Espresso income ×2 again', '意式咖啡收入再 ×2'],
  'upgrade.croissantOvenMastery1.name': ['Croissant Mastery I', '可颂精通 I'], 'upgrade.croissantOvenMastery1.desc': ['Croissant Oven income ×2', '可颂烤箱收入 ×2'],
  'upgrade.croissantOvenMastery2.name': ['Croissant Mastery II', '可颂精通 II'], 'upgrade.croissantOvenMastery2.desc': ['Croissant Oven income ×2 again', '可颂烤箱收入再 ×2'],
  'upgrade.cakeStandMastery1.name': ['Cake Mastery I', '蛋糕精通 I'], 'upgrade.cakeStandMastery1.desc': ['Cake Counter income ×2', '蛋糕柜台收入 ×2'],
  'upgrade.cakeStandMastery2.name': ['Cake Mastery II', '蛋糕精通 II'], 'upgrade.cakeStandMastery2.desc': ['Cake Counter income ×2 again', '蛋糕柜台收入再 ×2'],
  'upgrade.matchaBarMastery1.name': ['Matcha Mastery I', '抹茶精通 I'], 'upgrade.matchaBarMastery1.desc': ['Matcha Corner income ×2', '抹茶角收入 ×2'],
  'upgrade.matchaBarMastery2.name': ['Matcha Mastery II', '抹茶精通 II'], 'upgrade.matchaBarMastery2.desc': ['Matcha Corner income ×2 again', '抹茶角收入再 ×2'],
  'upgrade.iceCreamCartMastery1.name': ['Ice Cream Mastery I', '冰淇淋精通 I'], 'upgrade.iceCreamCartMastery1.desc': ['Ice Cream Cart income ×2', '冰淇淋车收入 ×2'],
  'upgrade.iceCreamCartMastery2.name': ['Ice Cream Mastery II', '冰淇淋精通 II'], 'upgrade.iceCreamCartMastery2.desc': ['Ice Cream Cart income ×2 again', '冰淇淋车收入再 ×2'],
  'upgrade.rooftopTerraceMastery1.name': ['Terrace Mastery I', '露台精通 I'], 'upgrade.rooftopTerraceMastery1.desc': ['Sunny Terrace income ×2', '阳光露台收入 ×2'],
  'upgrade.rooftopTerraceMastery2.name': ['Terrace Mastery II', '露台精通 II'], 'upgrade.rooftopTerraceMastery2.desc': ['Sunny Terrace income ×2 again', '阳光露台收入再 ×2'],
  'upgrade.goldenCatStatueMastery1.name': ['Golden Cat Mastery I', '金猫精通 I'], 'upgrade.goldenCatStatueMastery1.desc': ['Golden Cat Statue income ×2', '金猫雕像收入 ×2'],
  'upgrade.goldenCatStatueMastery2.name': ['Golden Cat Mastery II', '金猫精通 II'], 'upgrade.goldenCatStatueMastery2.desc': ['Golden Cat Statue income ×2 again', '金猫雕像收入再 ×2'],
  'upgrade.cozyAmbience.name': ['Cozy Ambience', '温馨氛围'], 'upgrade.cozyAmbience.desc': ['All income ×1.5', '全部收入 ×1.5'],
  'upgrade.fiveStarReviews.name': ['Five-Star Reviews', '五星好评'], 'upgrade.fiveStarReviews.desc': ['All income ×1.5', '全部收入 ×1.5'],
  'upgrade.catInfluencer.name': ['Cat Influencer', '猫咪网红'], 'upgrade.catInfluencer.desc': ['All income ×2', '全部收入 ×2'],
  'upgrade.franchiseDreams.name': ['Franchise Dreams', '连锁梦想'], 'upgrade.franchiseDreams.desc': ['All income ×2', '全部收入 ×2'],
  'upgrade.swiftPaws.name': ['Swift Paws', '敏捷猫爪'], 'upgrade.swiftPaws.desc': ['Serving customers pays ×2', '点顾客收益 ×2'],
  'upgrade.latteArt.name': ['Latte Art', '拉花艺术'], 'upgrade.latteArt.desc': ['Serving customers pays ×2', '点顾客收益 ×2'],
  'upgrade.doubleShotService.name': ['Double-Shot Service', '双份浓缩服务'], 'upgrade.doubleShotService.desc': ['Customer taps ×2, plus 0.4% of café potential income per customer', '点顾客 ×2，每位再加全店潜在收入的 0.4%'],
  'upgrade.goldenTray.name': ['Golden Tray', '黄金托盘'], 'upgrade.goldenTray.desc': ['Customer taps ×2, plus 0.8% of café potential income per customer', '点顾客 ×2，每位再加全店潜在收入的 0.8%'],
  'upgrade.celebrityBarista.name': ['Celebrity Barista', '明星咖啡师'], 'upgrade.celebrityBarista.desc': ['Customer taps ×2, plus 1.2% of café potential income per customer', '点顾客 ×2，每位再加全店潜在收入的 1.2%'],
  'upgrade.legendaryHost.name': ['Legendary Host', '传奇店主'], 'upgrade.legendaryHost.desc': ['Customer taps ×3, plus 2% of café potential income per customer', '点顾客 ×3，每位再加全店潜在收入的 2%'],
  'upgrade.rushHourPlus.name': ['Rush Hour+', '早高峰+'], 'upgrade.rushHourPlus.desc': ['Cat Party becomes ×4 and lasts 20s (was ×3 for 15s)', '猫咪派对升级为 ×4、持续 20 秒（原 ×3、15 秒）'],
  'upgrade.vipMagnet.name': ['VIP Magnet', '贵宾磁铁'], 'upgrade.vipMagnet.desc': ['VIP tips ×2, Cat Party countdown 20% shorter', '贵宾小费 ×2，猫咪派对倒计时缩短 20%'],
  'upgrade.goldenPawPlus.name': ['Golden Paw+', '黄金猫爪+'], 'upgrade.goldenPawPlus.desc': ['Golden Paw becomes ×15 for 25s', '黄金猫爪升级为 ×15、持续 25 秒'],
  // sim 成就（20）
  'achievement.firstCoins.name': ['First Coins', '第一笔金币'], 'achievement.firstCoins.desc': ['Earn 100 coins total', '累计赚到 100 金币'],
  'achievement.busyMorning.name': ['Busy Morning', '忙碌的早晨'], 'achievement.busyMorning.desc': ['Earn 10K coins total', '累计赚到 1 万金币'],
  'achievement.neighborhoodHit.name': ['Neighborhood Hit', '街区名店'], 'achievement.neighborhoodHit.desc': ['Earn 1M coins total', '累计赚到 100 万金币'],
  'achievement.cityLegend.name': ['City Legend', '城市传奇'], 'achievement.cityLegend.desc': ['Earn 100M coins total', '累计赚到 1 亿金币'],
  'achievement.goldenEmpire.name': ['Golden Empire', '黄金帝国'], 'achievement.goldenEmpire.desc': ['Earn 10B coins total', '累计赚到 100 亿金币'],
  'achievement.tenStations.name': ['Ten Stations', '十个站点'], 'achievement.tenStations.desc': ['Own 10 station units', '拥有 10 个站点单位'],
  'achievement.fiftyStations.name': ['Fifty Stations', '五十个站点'], 'achievement.fiftyStations.desc': ['Own 50 station units', '拥有 50 个站点单位'],
  'achievement.hundredStations.name': ['Hundred Stations', '一百个站点'], 'achievement.hundredStations.desc': ['Own 100 station units', '拥有 100 个站点单位'],
  'achievement.fullMenu.name': ['Full Menu', '全菜单'], 'achievement.fullMenu.desc': ['Own every station', '拥有全部站点'],
  'achievement.firstManager.name': ['First Cat Manager', '第一位猫店长'], 'achievement.firstManager.desc': ['Hire your first cat manager', '雇佣第一位猫店长'],
  'achievement.fullStaff.name': ['Full Cat Staff', '全员猫店员'], 'achievement.fullStaff.desc': ['Hire all 8 cat managers', '雇满 8 位猫店长'],
  'achievement.hundredClicks.name': ['Warm Paws', '暖爪子'], 'achievement.hundredClicks.desc': ['Serve 100 customers in line', '招呼 100 位排队顾客'],
  'achievement.thousandClicks.name': ['Service Machine', '服务机器'], 'achievement.thousandClicks.desc': ['Serve 1,000 customers in line', '招呼 1000 位排队顾客'],
  'achievement.eventWatcher.name': ['Event Watcher', '事件观察员'], 'achievement.eventWatcher.desc': ['See 5 special events', '经历 5 次特别事件'],
  'achievement.eventRegular.name': ['Event Regular', '事件常客'], 'achievement.eventRegular.desc': ['See 25 special events', '经历 25 次特别事件'],
  'achievement.firstStar.name': ['First Star', '第一颗星'], 'achievement.firstStar.desc': ['Hold 1 Cozy Star', '持有 1 颗暖心星星'],
  'achievement.tenStars.name': ['Ten Stars', '十颗星'], 'achievement.tenStars.desc': ['Hold 10 Cozy Stars', '持有 10 颗暖心星星'],
  'achievement.fiftyStars.name': ['Fifty Stars', '五十颗星'], 'achievement.fiftyStars.desc': ['Hold 50 Cozy Stars', '持有 50 颗暖心星星'],
  'achievement.firstPrestige.name': ['Grand Reopening', '盛大重开'], 'achievement.firstPrestige.desc': ['Prestige once', '声望重置 1 次'],
  'achievement.serialReopener.name': ['Serial Reopener', '重开达人'], 'achievement.serialReopener.desc': ['Prestige 3 times', '声望重置 3 次'],

  // ---------- 站点专精（25 级二选一，声望重开可重选） ----------
  'spec.title': ['Choose Your Path! ✨', '二选一：选你的打法！✨'],
  'spec.body': ['Tap a card to pick — it decides how you earn. You can re-pick on a future reopening.', '点一张卡就行，它决定你怎么赚钱；以后重新开店还能再选。'],
  // ---------- 前期二选一（买下第一个站点后立刻选，改道花金币） ----------
  'path.goldenClaw.name': ['👆 Tap to Earn More', '👆 点得更赚'],
  'path.goldenClaw.desc': ['Your lucky taps (5% chance) pay ×8 instead of ×5. Best if you like tapping — no bonus while idle.', '你亲手点顾客时，5% 概率的幸运一击从 ×5 提升到 ×8。爱点就选它，不点就没有这个加成。'],
  'path.quickPaws.name': ['🐾 Auto Earns More', '🐾 自动更赚'],
  'path.quickPaws.desc': ['Cat staff serve guests 60% faster on their own, and stations without staff still earn 20% on their own. Best if you don\'t want to keep tapping.', '猫店员自动招呼顾客快 60%，没店员的站也能自助赚 20%。不想一直点，就选它。'],
  'upgrade.switchGoldenClaw.name': ['Switch to: Tap to Earn More', '改选：点得更赚'],
  'upgrade.switchGoldenClaw.desc': ['Give up Auto Earns More. Switching costs 25% of your coins (min 400).', '放弃自动更赚，改成点得更赚。改选花掉现有金币的 25%（至少 400）。'],
  'upgrade.switchQuickPaws.name': ['Switch to: Auto Earns More', '改选：自动更赚'],
  'upgrade.switchQuickPaws.desc': ['Give up Tap to Earn More. Switching costs 25% of your coins (min 400).', '放弃点得更赚，改成自动更赚。改选花掉现有金币的 25%（至少 400）。'],
  'spec.ready': ['Specialize!', '可选专精！'],
  'spec.chosen': ['⭐ {name} specialized!', '⭐ 已专精：{name}！'],
  'spec.milkDoubleCream.name': ['Double Cream', '双倍奶油'], 'spec.milkDoubleCream.desc': ['Warm Milk income ×1.7, always.', '暖牛奶收入恒定 ×1.7。'],
  'spec.milkWarmRefill.name': ['Warm Refill', '暖心续杯'], 'spec.milkWarmRefill.desc': ['Every customer tap also pays 0.55s of Warm Milk income. Customer-tappers only!', '每点一位顾客额外获得暖牛奶 0.55 秒收入。点顾客流专属！'],
  'spec.espressoDoubleShot.name': ['Double Shot', '双份浓缩'], 'spec.espressoDoubleShot.desc': ['Espresso income ×1.7, always.', '意式咖啡收入恒定 ×1.7。'],
  'spec.espressoRushRoast.name': ['Rush Roast', '高峰烘焙'], 'spec.espressoRushRoast.desc': ['Espresso income ×5 during Cat Party / Rush (stacks with the party bonus).', '猫咪派对/高峰期间意式咖啡收入 ×5（与派对加成叠加）。'],
  'spec.croissantButterLayers.name': ['Butter Layers', '黄油千层'], 'spec.croissantButterLayers.desc': ['Croissant Oven income ×1.7, always.', '可颂烤箱收入恒定 ×1.7。'],
  'spec.croissantGoldenCrust.name': ['Golden Crust', '黄金酥皮'], 'spec.croissantGoldenCrust.desc': ['A lucky tap (crit) also pays 9s of Croissant Oven income.', '点顾客打出幸运一击（暴击）时，额外获得可颂烤箱 9 秒收入。'],
  'spec.cakeDisplayDeluxe.name': ['Display Deluxe', '豪华橱窗'], 'spec.cakeDisplayDeluxe.desc': ['Cake Counter income ×1.7, always.', '蛋糕柜台收入恒定 ×1.7。'],
  'spec.cakeVipSlice.name': ['VIP Slice', '贵宾切片'], 'spec.cakeVipSlice.desc': ['VIP Cat tips also pay 520s of Cake Counter income.', '贵宾猫小费额外包含蛋糕柜台 520 秒收入。'],
  'spec.matchaDoubleWhisk.name': ['Double Whisk', '双茶筅'], 'spec.matchaDoubleWhisk.desc': ['Matcha Corner income ×1.7, always.', '抹茶角收入恒定 ×1.7。'],
  'spec.matchaCalmShift.name': ['Calm Shift', '静夜班次'], 'spec.matchaCalmShift.desc': ['Matcha ×1.35 online, and counts ×5 while you are away.', '抹茶在线 ×1.35，离线时按 ×5 计算。'],
  'spec.iceCreamDoubleScoop.name': ['Double Scoop', '双球冰淇淋'], 'spec.iceCreamDoubleScoop.desc': ['Ice Cream Cart income ×1.7, always.', '冰淇淋车收入恒定 ×1.7。'],
  'spec.iceCreamPawSundae.name': ['Paw Sundae', '猫爪圣代'], 'spec.iceCreamPawSundae.desc': ['Ice Cream income ×30 during Golden Paw. Blink and miss it!', '黄金猫爪期间冰淇淋收入 ×30。稍纵即逝！'],
  'spec.terraceSunnyCrew.name': ['Sunny Crew', '阳光猫团'], 'spec.terraceSunnyCrew.desc': ['Terrace income +20% for every cat manager on staff.', '每有一位猫店长在岗，露台收入 +20%。'],
  'spec.terraceHandPoured.name': ['Hand-Poured', '手冲露台'], 'spec.terraceHandPoured.desc': ['Terrace manual service pays ×4.5, even with a manager on duty.', '露台手动服务收益 ×4.5，有店长在岗也生效。'],
  'spec.statueRushBeacon.name': ['Rush Beacon', '高峰灯塔'], 'spec.statueRushBeacon.desc': ['Golden Cat Statue income ×5 during Cat Party / Rush (stacks with the party bonus).', '猫咪派对/高峰期间金猫雕像收入 ×5（与派对加成叠加）。'],
  'spec.statueStarResonance.name': ['Star Resonance', '星辰共鸣'], 'spec.statueStarResonance.desc': ['Statue income +2% per Cozy Star you hold, up to +100%.', '每持有一颗暖心星星，雕像收入 +2%，上限 +100%。'],
  // ---------- 声望天赋（三选一，永久叠加） ----------
  'talent.title': ['Choose a Talent!', '选择天赋！'],
  'talent.body': ['Reopening grants one permanent talent. Tap a card — talents stack every reopening.', '重新开店可获得一个永久天赋。点一张卡选，天赋每次重新开店都能叠加。'],
  'talent.chosen': ['🌟 Talent learned: {name}!', '🌟 学会天赋：{name}！'],
  'talent.route.click': ['👆 Customer-tap build', '👆 点顾客流'],
  'talent.route.auto': ['🐾 Automation build', '🐾 自动化流'],
  'talent.route.event': ['✨ Event build', '✨ 事件流'],
  'prestige.talents': ['Your Talents', '你的天赋'],
  'talent.heavyPaws.name': ['Heavy Paws', '重爪'], 'talent.heavyPaws.desc': ['+2.5% lucky-tap (crit ×5) chance per stack.', '点顾客幸运一击（暴击 ×5）概率每层 +2.5%。'],
  'talent.comboClaws.name': ['Combo Claws', '连击猫爪'], 'talent.comboClaws.desc': ['Every 25th customer served pays a bonus burst: 5× tap value + 0.55s of café income, per stack.', '每招呼 25 位顾客爆发一笔：5 倍点按收益 + 全店 0.55 秒收入，每层叠加。'],
  'talent.tapFrenzy.name': ['Tap Frenzy', '点按狂热'], 'talent.tapFrenzy.desc': ['Sustained customer-tapping charges up to +33% all income per stack. Stop and it fades.', '持续点顾客蓄力，全部收入最高 +33%/层。停手就会消退。'],
  'talent.catTraining.name': ['Cat Training', '猫咪培训'], 'talent.catTraining.desc': ['Stations with a cat manager earn +32% per stack.', '有猫店长的站点收入每层 +32%。'],
  'talent.selfService.name': ['Self-Service Counter', '自助柜台'], 'talent.selfService.desc': ['Unmanaged stations earn 17% on their own per stack (max 65%).', '没店长的站点也能自助营业，每层 17%（上限 65%）。'],
  'talent.nightShift.name': ['Night Shift Cats', '夜班猫咪'], 'talent.nightShift.desc': ['Offline rate +25% and cap +4h per stack; managed stations +12% online.', '离线收益每层 +25%、上限 +4 小时；有店长站点在线 +12%。'],
  'talent.eventMagnet.name': ['Event Magnet', '事件磁铁'], 'talent.eventMagnet.desc': ['Cat Party countdown is divided by (1 + 0.5 per stack) — parties come much sooner.', '猫咪派对倒计时除以（1 + 每层 0.5），派对来得快得多。'],
  'talent.longEvents.name': ['Longer Parties', '派对延长'], 'talent.longEvents.desc': ['Cat Party +4s per stack (max +12s); Golden Paw lasts 60% longer per stack.', '猫咪派对每层 +4 秒（上限 +12 秒）；黄金猫爪每层延长 60%。'],
  'talent.vipFeast.name': ['VIP Feast', '贵宾盛宴'], 'talent.vipFeast.desc': ['VIP tips +140% per stack, and Cat Parties are +12% more likely to bring a bonus event.', '贵宾小费每层 +140%，且猫咪派对附赠额外事件的概率每层 +12%。'],


  // ---------- bug 修复轮新增 ----------
  'boost.doubleShare': ['🔗 Share · 2× income 4h', '🔗 分享 · 2×收入4小时'],
  'boost.instantShare': ['🔗 Share · instant 2h coins', '🔗 分享 · 立得2小时金币'],
  'boost.cooldown': ['⏳ {n} cooldown', '⏳ 冷却 {n}'],
  'boost.cooldownToast': ['On cooldown — ready in {n}', '冷却中，还剩 {n}'],
  'boost.activeToast': ['2× income already active — {n} left', '2× 收入已生效，还剩 {n}'],
  'ads.unlock.toastShare': ['🎉 New: the small buttons on the left give rewards for sharing — optional!', '🎉 新功能：左边小按钮分享得奖励，不分享也能玩'],
  'offline.doubleShare': ['Share to double it', '分享翻倍领取'],
  'offline.cappedNote': ['(offline cap {h}h reached)', '（离线已达 {h} 小时上限）'],
  'offline.doubleDone': ['Doubled! +{n} 🪙 total', '翻倍成功！共 +{n} 🪙'],
  'shop.lockedNeed': ['Open {station} first to unlock', '先开{station}才能解锁这里'],
  'shop.serveHint': ['Tap to serve: +{n} 🪙', '点图标手动服务：+{n} 🪙'],
  'shop.serveCooldown': ['Serving… ready in {n}s', '服务冷却中，还剩 {n} 秒'],
  'shop.serveManaged': ['Cat manager on duty — it earns on its own', '猫店长在岗，自动赚钱中'],
  'shop.serveNoStation': ['Open this station first', '先开这个站'],
  'shop.outputBack': ['{station} income back to normal (party/boost ended)', '{station}收入恢复正常（派对/加速结束了）'],
  'upgrade.lockedNeed': ['Needs {station} Lv.{n}', '需要{station} {n} 级'],
  'upgrade.later': ['Later upgrades ({n})', '远期升级（{n}）'],
  'upgrade.laterHide': ['Hide later upgrades', '收起远期升级'],
  'upgrade.switchConfirm': ['Switch path for {cost} 🪙? You give up “{from}” and gain “{to}”. This is charged immediately.', '花 {cost} 🪙 改选路线？放弃「{from}」，改成「{to}」，点确定立刻扣钱。'],
  'upgrade.switchTitle': ['Switch your path?', '改选路线？'],
  'upgrade.savingConfirmTitle': ['Save for your goal first?', '先攒目标钱？'],
  'upgrade.savingConfirm': ['Your goal needs {target} 🪙 and you have {coins} 🪙. This upgrade costs {cost} 🪙, leaving {left} 🪙 — still {short} short of the goal. Buy it anyway?', '你的目标需要 {target} 🪙，你现在有 {coins} 🪙。这个升级 {cost} 🪙，买完剩 {left} 🪙，离目标还差 {short}。确定先买升级吗？'],
  'upgrade.buyAnyway': ['Buy upgrade anyway', '还是买升级'],
  'upgrade.keepSaving': ['Keep saving', '先攒目标'],
  'spec.titleFor': ['{station} specialization!', '{station} 专精二选一！'],
  'spec.bodyFor': ['{station} reached Lv.25. Tap a card to pick how it earns — you can re-pick on a future reopening.', '{station} 已到 25 级。点一张卡决定它怎么赚钱，以后重新开店还能再选。'],
  'path.title': ['Choose your playstyle!', '二选一：选你的打法！'],
  'path.body': ['Tap a card to pick — it decides how you earn. Switching later costs coins; reopening lets you re-pick free.', '点一张卡就行，它决定你怎么赚钱。之后改选要花金币，重新开店可免费重选。'],
  'choice.later': ['Decide later (nothing is lost)', '稍后再选（不会丢失）'],
  'prestige.confirmDetail': ['Reopen now for +{gain} ★?\nEach star = +10% all income forever.\nCurrent bonus ×{cur} → after reopening ×{next}.\nResets: coins, stations, managers, upgrades, specializations, early path.\nKeeps: stars, talents, achievements, story. You also draft 1 permanent talent.', '现在重新开店，获得 +{gain} ★？\n每颗星永久 +10% 全部收入。\n当前加成 ×{cur} → 重开后 ×{next}。\n重置：金币、站点、店长、升级、专精、早期路线。\n保留：星星、天赋、成就、故事。还会三选一获得 1 个永久天赋。'],
  'prestige.lockedToast': ['Earn more this run to unlock prestige (first star at 1M run earnings)', '本轮再多赚些才能声望重置（本轮累计 100 万得第一颗星）'],
  'ach.progressNum': ['{cur} / {target}', '{cur} / {target}'],
  'ach.hiddenDesc': ['Keep playing to reveal', '继续玩就能揭晓'],
  'event.party.note': ['🐱 Cat Party: when the countdown ends, all income surges for a few seconds — tap fast!', '🐱 猫咪派对：倒计时结束全店收益大涨几秒，快点顾客！'],
  'save.corrupted': ['Your old save could not be read, so a fresh café was started.', '旧存档读不出来，已为你开了一家新咖啡馆。'],
  'save.synced': ['Progress synced from your other tab 🐾', '已同步另一页签的进度 🐾'],
  'toast.owned': ['Already owned ✓', '已经拥有了 ✓'],

  // ---------- 目标梯子（HUD 常驻，首分钟教学主线） ----------
  'goal.label': ['🎯 Goal {n}/{total}', '🎯 目标 {n}/{total}'],
  'goal.tap.title': ['Serve the customers in line', '招呼排队的顾客'],
  'goal.tap.reward': ['⭐ Stars come later · auto-earning needs a cat', '⭐星星以后能拿 · 自动赚钱需雇猫'],
  'goal.buyFirst.title': ['Save {cost} 🪙 and buy {station}', '攒 {cost} 🪙 买下{station}'],
  'goal.buyFirst.reward': ['Tap customers in line to earn the coins', '点排队顾客赚金币，攒够就买'],
  'goal.grow.title': ['Open {station} {cost}🪙 or hire a cat {hireCost}🪙', '开{station} {cost}🪙 或雇猫 {hireCost}🪙'],
  'goal.grow.reward': ['Either way counts — pick your route', '两条路都算过关，你选'],
  'goal.hire.title': ['Save {cost} 🪙 and hire your first cat', '攒 {cost} 🪙 雇第一只猫店员'],
  'goal.hire.reward': ['The cat auto-serves guests — coins pour in while you idle', '店员自动招呼顾客，停手金币也哗哗涨'],
  'goal.staff.reward': ['Cat auto-serves guests · or grow to 4 station types instead', '店员自动招呼顾客躺赚 · 扩到 4 种站点也算过关'],
  'goal.second.title': ['Open a second station: {station} ({cost} 🪙)', '开第二个站点：{station}（{cost} 🪙）'],
  'goal.second.reward': ['More stations = coins from everywhere', '站点越多，来钱的路子越多'],
  'goal.expand.title': ['Grow to {n} station types', '把站点扩到 {n} 种'],
  'goal.expand.reward': ['Newer stations earn far more · a 2nd cat also counts', '越新的站点每秒赚得越多 · 雇第二只猫也算过关'],
  'goal.prestige.title': ['Prestige for Cozy Stars ⭐', '声望重置，拿暖心星星 ⭐'],
  'goal.prestige.reward': ['+{n} ★ ready · each star = +10% income forever', '可得 +{n} ★ · 每颗星永久 +10% 收入'],
  'goal.prestige.rewardLocked': ['Keep earning this run to unlock your first star (+10% income forever)', '本轮继续赚钱，解锁第一颗星（永久 +10% 收入）'],
  'goal.done.title': ['All goals done — a legendary café! 🏆', '目标全完成，猫咖已成传说！🏆'],
  'goal.done.reward': ['Keep growing: prestige again for more stars', '继续变强：再次声望拿更多星星'],
  'goal.complete': ['🎉 Goal complete: {title}', '🎉 目标完成：{title}'],
  'goal.ready': ['Ready! Tap the glowing button 👇', '攒够了！点发光的按钮 👇'],
  'goal.progressCoins': ['{cur} / {target} 🪙', '{cur} / {target} 🪙'],
  'goal.progressCount': ['{cur} / {target}', '{cur} / {target}'],
};

// 站点序号别名 station.1.* … station.8.*（与 slug 键同值）
const STATION_SLUGS = ['espresso', 'pastry', 'bubbleTea', 'lounge', 'books', 'garden', 'bakery', 'rooftop'] as const;
STATION_SLUGS.forEach((slug, i) => {
  for (const field of ['name', 'desc'] as const) {
    const entry = DICT[`station.${slug}.${field}`];
    if (entry) DICT[`station.${i + 1}.${field}`] = entry;
  }
});

/** 取文案。vars 注入 {name} 占位符；缺键回退英文，再缺回退键名。 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const entry = DICT[key];
  let text = entry ? entry[current === 'zh' ? 1 : 0] : key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

/** 全部键（整合核对 i18n-keys.md 时用）。 */
export function i18nKeys(): string[] {
  return Object.keys(DICT);
}
