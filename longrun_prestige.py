#!/usr/bin/env python3
"""长局真打验证: 首次 prestige 全路径 + 二次 prestige + 离线 8h/未来时间。
真点: 开局点顾客买首站、专精/天赋/路线卡真点、prestige 确认真点、重开后真点买站。
合法快进(非真玩, 日志标 FAST-FORWARD): 改存档 coins/runLifetime/站点等级模拟长局积累,
改 savedAt+lastSeenEpochMs 模拟离线。乘数用同档 stars=5 vs stars=0 的 #rate A/B 对照。
用法: npm run build 后 ~/workspace/weibo-pw/venv/bin/python longrun_prestige.py
截图: shots/longrun-*.png ; 每步数字打印 STEP 行。"""
import json, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = __file__.rsplit('/', 1)[0]
URL = 'http://127.0.0.1:8951/'
results, errors = [], []

def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS' if ok else 'FAIL'), name, str(detail)[:220], flush=True)

def step(name, **kw):
    print('STEP', time.strftime('%H:%M:%S'), name, json.dumps(kw, ensure_ascii=False), flush=True)

def num(txt):
    m = re.search(r'([\d.]+)\s*([KMBTQa]*)', (txt or '').replace(',', ''))
    if not m: return 0.0
    return float(m.group(1)) * {'':1,'K':1e3,'M':1e6,'B':1e9,'T':1e12,'Qa':1e15}.get(m.group(2), 1)

def coins(page): return num(page.inner_text('#coins'))
def stars(page): return num(page.inner_text('#stars'))
def rate(page): return num(page.inner_text('#rate'))

_seed_n = [0]
def seed(page, js):
    """下一次 reload 前在 boot 读档前改存档 (同 regression_bugs.py 的已验证手法)。"""
    _seed_n[0] += 1
    key = f'lr-seed-{_seed_n[0]}'
    page.add_init_script(f"""try {{ const k='cozy-cat-cafe-save-v1'; const raw=localStorage.getItem(k);
        if (raw && !sessionStorage.getItem('{key}')) {{ sessionStorage.setItem('{key}','1');
        const s=JSON.parse(raw); const st=JSON.parse(s.state);
        // 构筑前置轮隔离: 富存档默认已选特质/小专精且看过抉择首弹, 否则特质卡
        // 18s 自动弹出打断本脚本测的其它流程(特质/小专精本身由盲测+balance验)。
        st.catTrait=st.catTrait||'traitSwift';
        st.miniSpecs=Object.assign({{milkSaucer:'miniCrew',espresso:'miniCrew',croissantOven:'miniCrew'}}, st.miniSpecs||{{}});
        s.meta.dilemmaAutoShown=true;
        {js}
        s.state=JSON.stringify(st); if (!s.__keepSavedAt) s.savedAt=Date.now();
        localStorage.setItem(k, JSON.stringify(s)); }} }} catch(e) {{}}""")

CALM = "st.partyUntilSec=0; st.rushUntilSec=0; st.adBoostUntilSec=0; st.nextEventAtSec=(st.timeSec||0)+100000; s.meta.storyShown=5; s.meta.milestonesSeen=[0,1,2,3,4,5,6,7,8,9,10];"

def fresh(browser, lang='zh'):
    ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
    page = ctx.new_page(); page.set_default_timeout(30000)
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    page.on('pageerror', lambda e: (errors.append(str(e)), print('PAGEERROR_AT', time.strftime('%H:%M:%S'), str(e), flush=True)))
    page.route('**/*', lambda r: r.abort() if 'supabase.co' in r.request.url else r.continue_())
    page.add_init_script("try { Object.defineProperty(navigator, 'share', {value: async () => {}, configurable: true}); } catch(e) {}")
    page.goto(URL + f'?lang={lang}')
    try:
        page.wait_for_selector('#game canvas', timeout=20000)
    except Exception:
        print('STEP fresh-retry canvas timeout, reload once (rebuild race?)', flush=True)
        page.reload(); page.wait_for_selector('#game canvas', timeout=30000)
    page.wait_for_timeout(1000)
    return ctx, page

def reload(page, wait=1500):
    page.reload(); page.wait_for_selector('#game canvas'); page.wait_for_timeout(wait)

def tap_customers(page, n, gap=380):
    box = page.locator('#game canvas').bounding_box()
    slots = [0.77, 0.63, 0.49, 0.35, 0.21]
    for i in range(n):
        page.mouse.click(box['x'] + box['width'] * slots[i % len(slots)],
                         box['y'] + box['height'] * 0.68)
        page.wait_for_timeout(gap)

def dismiss_modals(page, max_n=4):
    """关掉故事/里程碑类普通弹窗(点主按钮), 返回关掉的标题列表。prestige 确认不在此列(调用方控制时机)。"""
    titles = []
    for _ in range(max_n):
        if page.locator('#modal-overlay.on').count() == 0: break
        titles.append(page.inner_text('#modal-title'))
        page.click('#modal-primary'); page.wait_for_timeout(600)
    return titles

def handle_choices(page, pick_rule, max_n=5, shot_prefix=None, wait_ms=6000):
    # wait_ms: 卡密度轮自动弹间隔≥40秒, prestige 后天赋/多张专精排队
    # 延后是新设计(不丢弃), 等待期望同步到 50 秒(非游戏bug)。
    """处理抉择队列(天赋/路线/专精): 记录每张卡全文, 按 pick_rule(title, cards)->index 真点。
    返回 [(title, [card_texts], picked_index)]。"""
    seen = []
    for i in range(max_n):
        try:
            page.wait_for_selector('#choice-overlay.on', timeout=wait_ms)
        except Exception:
            break
        page.wait_for_timeout(400)
        title = page.inner_text('#choice-title')
        body = page.inner_text('#choice-body')
        cards = page.evaluate("Array.from(document.querySelectorAll('.choice-card')).map(e=>e.innerText.replace(/\\n/g,' | '))")
        if shot_prefix:
            page.screenshot(path=f'{ROOT}/shots/{shot_prefix}-{i}.png')
        idx = pick_rule(title, cards)
        step('choice', title=title, body=body[:120], cards=cards, pick=idx)
        page.click(f'.choice-card >> nth={idx}')
        page.wait_for_timeout(900)
        seen.append((title, cards, idx))
        dismiss_modals(page, 2)
    return seen

def do_prestige(page, tag):
    """真点 prestige 页按钮 + 确认弹窗主按钮。返回 (页文本, 确认弹窗全文)。"""
    page.click('.tab[data-tab="prestige"]'); page.wait_for_timeout(700)
    page_txt = page.inner_text('#page-prestige').replace('\n', ' | ')
    page.screenshot(path=f'{ROOT}/shots/longrun-{tag}-prestige-page.png')
    page.locator('#page-prestige .big-btn').first.click()
    page.wait_for_selector('#modal-overlay.on', timeout=8000)
    page.wait_for_timeout(400)
    modal = (page.inner_text('#modal-title') + ' | ' + page.inner_text('#modal-body')).replace('\n', ' | ')
    page.screenshot(path=f'{ROOT}/shots/longrun-{tag}-prestige-confirm.png')
    step('prestige-confirm', tag=tag, page=page_txt[:260], modal=modal[:320])
    page.click('#modal-primary'); page.wait_for_timeout(1200)
    return page_txt, modal

srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8951', '-d', f'{ROOT}/dist'],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--disable-dev-shm-usage', '--mute-audio'])

        # ===== 1) 真点开局: 点顾客 -> 买首站 =====
        ctx, page = fresh(browser)
        c0 = coins(page)
        for _ in range(6):
            tap_customers(page, 10)
            if coins(page) >= 15: break
        c1 = coins(page)
        bought = False
        if c1 >= 15:
            page.click('.station >> nth=0 >> .buy-btn'); page.wait_for_timeout(700)
            bought = ('Lv.1' in page.inner_text('.station >> nth=0 >> .s-meta') or '1 级' in page.inner_text('.station >> nth=0 >> .s-meta'))
        step('real-start', coins_before=c0, coins_after_taps=c1, bought_first=bought,
             goal=page.evaluate("document.querySelector('#goal-title')?.textContent||''"))
        check('真点开局进账+买首站', c1 > c0 and bought, f'{c0}->{c1} bought={bought}')
        page.screenshot(path=f'{ROOT}/shots/longrun-01-real-start.png')

        # ===== 2) FAST-FORWARD 到首次 prestige 门槛(改存档, 非真玩) =====
        # runLifetime 25M -> pending=floor(sqrt(25M/1M))=5 星; 奶站已选专精, 意式 25 台待选专精
        # timeSec=3600: 卡密度轮首卡≥75秒, 快进存档须同步成熟时序,
        # 否则专精卡按新设计排队延后(非游戏bug, 与 regression P1-10 同口径)。
        seed(page, f"""st.coins=9000000; st.runLifetime=25000000; st.allTimeLifetime=25000000;
            st.timeSec=3600;
            st.stars=0; st.prestigeCount=0; st.totalClicks=900; st.earlyPath='goldenClaw';
            st.stations.milkSaucer.owned=25; st.stations.milkSaucer.manager=true;
            st.stations.espresso.owned=25; st.stations.espresso.manager=true;
            st.stations.croissantOven.owned=10; st.stations.croissantOven.manager=true;
            st.stations.cakeStand.owned=5;
            st.specializations={{milkSaucer:'milkDoubleCream'}}; {CALM}""")
        reload(page, 2000)
        dismiss_modals(page)
        step('ff1-pre-prestige', coins=coins(page), stars=stars(page), rate=rate(page),
             rate_txt=page.inner_text('#rate'))
        # 意式专精二选一应弹出, 真点第 1 张
        seen = handle_choices(page, lambda t, c: 0, max_n=2, shot_prefix='longrun-02-spec-pre')
        check('prestige前专精二选一出现(2卡)', any(len(c) == 2 for _, c, _ in seen), seen)
        dismiss_modals(page)
        pre_coins, pre_stars, pre_rate = coins(page), stars(page), rate(page)
        page.screenshot(path=f'{ROOT}/shots/longrun-03-pre-prestige.png')

        # ===== 3) 真点首次 prestige =====
        page_txt, modal = do_prestige(page, '04-first')
        check('prestige页显示+5星', '+5' in page_txt, page_txt[:200])
        check('prestige页写乘数×1.0->×2.9(log公式)', ('×1.0' in page_txt and '×2.9' in page_txt), page_txt[:260])
        # 天赋三选一: 优先选点按路线(不污染下面自动速率 A/B), 记全文
        def pick_talent(title, cards):
            for i, c in enumerate(cards):
                if any(k in c for k in ('点按', '点击', 'Tap', 'Click')): return i
            return 0
        seen = handle_choices(page, pick_talent, max_n=1, shot_prefix='longrun-05-talent1', wait_ms=50000)
        talent_cards = seen[0][1] if seen else []
        check('天赋三选一出现(3卡)', len(talent_cards) == 3, talent_cards)
        dismiss_modals(page)
        post_coins, post_stars = coins(page), stars(page)
        meta0 = page.inner_text('.station >> nth=0 >> .s-meta')
        step('post-prestige1', coins=post_coins, stars=post_stars, meta0=meta0,
             rate=rate(page), goal=page.evaluate("document.querySelector('#goal-title')?.textContent||''"))
        check('星星入账 0->5', pre_stars == 0 and post_stars == 5, f'{pre_stars}->{post_stars}')
        check('重开重置金币与站点', post_coins < 1000 and 'Lv.25' not in meta0,
              f'coins {pre_coins:.0f}->{post_coins:.0f} meta={meta0}')
        page.screenshot(path=f'{ROOT}/shots/longrun-06-after-prestige1.png')

        # ===== 4) 乘数 A/B: 同档 stars=5 vs stars=0 自动速率(快进布景, 真读 #rate) =====
        base = """st.coins=50000; st.runLifetime=60000; st.allTimeLifetime=25060000;
            st.stations.milkSaucer.owned=24; st.stations.milkSaucer.manager=true;
            st.stations.espresso.owned=0; st.stations.espresso.manager=false;
            st.stations.croissantOven.owned=0; st.stations.croissantOven.manager=false;
            st.stations.cakeStand.owned=0; st.specializations={}; st.earlyPath=null;"""
        seed(page, base + CALM)  # stars 保持 5
        reload(page, 2000); dismiss_modals(page)
        # 路线二选一(重开后重选, 与首局 goldenClaw 不同选 quickPaws=第2张)
        seen = handle_choices(page, lambda t, c: 1 if len(c) == 2 else 0, max_n=2,
                              shot_prefix='longrun-07-path-repick')
        check('重开后路线可重选(2卡)', any(len(c) == 2 for _, c, _ in seen), seen)
        dismiss_modals(page); page.wait_for_timeout(1200)
        r5 = rate(page)
        seed(page, base + "st.stars=0; st.earlyPath='quickPaws';" + CALM)
        reload(page, 2000); dismiss_modals(page); page.wait_for_timeout(1200)
        r0 = rate(page)
        ratio = (r5 / r0) if r0 else 0
        step('multiplier-ab', rate_stars5=r5, rate_stars0=r0, ratio=round(ratio, 3))
        import math
        lin, logf = 1.5, 1 + 2.4 * math.log10(6)
        which = 'old-linear' if abs(ratio-lin) < 0.15 else ('log 1+2.4log10(1+stars)' if abs(ratio-logf) < 0.15 else 'NEITHER')
        step('multiplier-formula', ratio=round(ratio,3), linear=lin, log=round(logf,3), matches=which)
        check('星星乘数生效(速率比对公式)', which != 'NEITHER', f'r5={r5} r0={r0} ratio={ratio:.3f} matches={which}')
        # 恢复 stars=5 继续长局
        seed(page, base + "st.stars=5; st.earlyPath='quickPaws';" + CALM)
        reload(page, 2000); dismiss_modals(page)

        # ===== 5) 重开后继续玩: 真点买第25台 -> 专精重选(选另一分支) =====
        c_before = coins(page)
        page.click('.station >> nth=0 >> .buy-btn'); page.wait_for_timeout(800)
        meta0 = page.inner_text('.station >> nth=0 >> .s-meta')
        step('repick-buy25', coins_before=c_before, coins_after=coins(page), meta0=meta0)
        check('重开后能继续买站到25', '25' in meta0, meta0)
        seen = handle_choices(page, lambda t, c: 1 if len(c) == 2 else 0, max_n=2,
                              shot_prefix='longrun-08-spec-repick')
        check('专精可重选(重开后2卡再现)', any(len(c) == 2 for _, c, _ in seen), seen)
        dismiss_modals(page)
        c_tap0 = coins(page); tap_customers(page, 8); c_tap1 = coins(page)
        check('重开后点顾客继续进账', c_tap1 > c_tap0, f'{c_tap0:.0f}->{c_tap1:.0f}')
        page.screenshot(path=f'{ROOT}/shots/longrun-09-continue-after-repick.png')

        # ===== 6) FAST-FORWARD 二次 prestige(改存档, 非真玩): runLifetime 100M -> +10 星 =====
        seed(page, f"""st.coins=60000000; st.runLifetime=100000000; st.allTimeLifetime=125000000;
            st.stations.espresso.owned=25; st.stations.espresso.manager=true;
            st.stations.croissantOven.owned=25; st.stations.croissantOven.manager=true;
            st.stations.cakeStand.owned=10; st.stations.cakeStand.manager=true; {CALM}""")
        reload(page, 2000); dismiss_modals(page)
        seen = handle_choices(page, lambda t, c: 0, max_n=2, shot_prefix='longrun-10-spec2', wait_ms=50000)
        dismiss_modals(page)
        step('ff2-pre-prestige', coins=coins(page), stars=stars(page), rate=rate(page), choices=len(seen))
        page_txt, modal = do_prestige(page, '11-second')
        check('二次prestige页显示+10星', '+10' in page_txt, page_txt[:200])
        check('二次prestige页乘数×2.9->×3.9(log公式)', ('×2.9' in page_txt and '×3.9' in page_txt), page_txt[:260])
        seen = handle_choices(page, pick_talent, max_n=1, shot_prefix='longrun-12-talent2', wait_ms=50000)
        check('二次天赋三选一(3卡)', bool(seen) and len(seen[0][1]) == 3, seen)
        dismiss_modals(page)
        step('post-prestige2', coins=coins(page), stars=stars(page), rate=rate(page))
        check('二次星星入账 5->15', stars(page) == 15, stars(page))
        # 重开后真点继续玩: 点顾客攒钱买首站
        page.click('.tab[data-tab="shop"]'); page.wait_for_timeout(600)
        for _ in range(6):
            tap_customers(page, 10)
            if coins(page) >= 15: break
        c1 = coins(page); bought = False
        if c1 >= 15:
            page.click('.station >> nth=0 >> .buy-btn'); page.wait_for_timeout(700)
            bought = ('Lv.1' in page.inner_text('.station >> nth=0 >> .s-meta') or '1 级' in page.inner_text('.station >> nth=0 >> .s-meta'))
        step('post2-real-play', coins_after_taps=c1, bought=bought)
        check('二次重开后能继续玩(真点买站)', bought, f'coins={c1} bought={bought}')
        page.screenshot(path=f'{ROOT}/shots/longrun-13-after-prestige2.png')
        ctx.close()

        # ===== 7) 离线回归: savedAt+lastSeen 改 8 小时前(快进, 非真等) =====
        ctx, page = fresh(browser)
        seed(page, f"""st.coins=1000; st.runLifetime=50000; st.allTimeLifetime=50000; st.stars=0;
            st.earlyPath='goldenClaw';
            st.stations.milkSaucer.owned=10; st.stations.milkSaucer.manager=true;
            st.stations.espresso.owned=5; st.stations.espresso.manager=true;
            s.savedAt=Date.now()-8*3600*1000; st.lastSeenEpochMs=Date.now()-8*3600*1000;
            s.__keepSavedAt=1; {CALM}""")
        reload(page, 1800)
        page.wait_for_selector('#modal-overlay.on', timeout=10000)
        page.wait_for_timeout(400)
        title = page.inner_text('#modal-title'); body = page.inner_text('#modal-body')
        primary = page.inner_text('#modal-primary')
        quoted = num(re.search(r'([\d.,]+\s*[KMBTQa]*)', primary).group(1)) if re.search(r'[\d]', primary) else 0
        pre = coins(page)
        page.screenshot(path=f'{ROOT}/shots/longrun-14-offline-8h.png')
        step('offline-8h-modal', title=title, body=body, primary=primary, quoted=quoted, coins_pre_claim=pre)
        # 期望: (奶10台×1×2里程碑 + 意式5台×5)=45/秒 ×50% ×28800秒 = 648,000
        # 站点产出部分 45/秒×50%×28800=648K 为下限; 新版报价另含店长招呼客流(guestService)
        check('离线8h欢迎面板+报价量级', 648000*0.9 < quoted < 648000*2.5,
              f'title={title} quoted={quoted:.0f} station_part=648000')
        check('离线领取前未入账', pre < 5000, f'pre={pre:.0f}')
        page.click('#modal-primary'); page.wait_for_timeout(1000)
        post = coins(page)
        step('offline-8h-claimed', coins_post=post, delta=post - pre)
        check('离线领取入账≈报价', abs((post - pre) - quoted) < quoted * 0.05 + 500,
              f'delta={post-pre:.0f} quoted={quoted:.0f}')
        ctx.close()

        # ===== 8) 未来时间不刷钱 =====
        ctx, page = fresh(browser)
        seed(page, f"""st.coins=1000; st.runLifetime=50000; st.allTimeLifetime=50000; st.stars=0;
            st.earlyPath='goldenClaw';
            st.stations.milkSaucer.owned=10; st.stations.milkSaucer.manager=true;
            st.stations.espresso.owned=5; st.stations.espresso.manager=true;
            s.savedAt=Date.now()+2*3600*1000; st.lastSeenEpochMs=Date.now()+2*3600*1000;
            s.__keepSavedAt=1; {CALM}""")
        reload(page, 1800)
        page.wait_for_timeout(3000)
        modal_on = page.locator('#modal-overlay.on').count() > 0
        c_future = coins(page)
        step('offline-future', modal=modal_on, coins=c_future,
             modal_title=page.inner_text('#modal-title') if modal_on else '')
        # 自动收入 45/秒 × 约5秒 ≈ 225, 远小于离线报价量级
        check('未来时间不弹离线不刷钱', not modal_on and c_future < 3000,
              f'modal={modal_on} coins={c_future:.0f}')
        page.screenshot(path=f'{ROOT}/shots/longrun-15-offline-future.png')
        ctx.close()

        # ===== 9) 离线分享翻倍=总2倍 + 回前台补算 =====
        ctx, page = fresh(browser)
        seed(page, f"""st.coins=100; st.stations.milkSaucer.owned=1; st.earlyPath='goldenClaw';
            st.stations.milkSaucer.manager=true;
            s.savedAt=Date.now()-600*1000; st.lastSeenEpochMs=Date.now()-600*1000;
            s.__keepSavedAt=1; {CALM}""")
        reload(page, 1800)
        page.wait_for_selector('#modal-overlay.on', timeout=10000)
        primary = page.inner_text('#modal-primary')
        quoted = num(re.search(r'\+([\d.,]+\s*[KMBTQa]*)', primary).group(1))
        pre = coins(page)
        step('offline-double-modal', primary=primary, quoted=quoted, pre=pre,
             secondary=page.inner_text('#modal-secondary'))
        page.click('#modal-secondary')  # 分享翻倍(stub 成功)
        try:
            page.wait_for_function(
                "q => { const t=document.querySelector('#coins').textContent.replace(/,/g,'');"
                " const m=t.match(/([\\d.]+)([KMB]?)/); const v=parseFloat(m[1])*({'':1,K:1e3,M:1e6,B:1e9}[m[2]]||1);"
                " return v > 100 + q * 1.5; }", arg=quoted, timeout=60000)
            waited = True
        except Exception:
            waited = False
        gain = coins(page) - 100
        step('offline-double-claimed', gain=gain, quoted=quoted, waited=waited)
        check('离线翻倍=总2倍', waited and quoted > 0 and abs(gain - quoted * 2) < quoted * 0.3,
              f'quoted={quoted:.0f} gain={gain:.0f}')
        ctx.close()

        ctx, page = fresh(browser)
        seed(page, f"""st.coins=100; st.stations.milkSaucer.owned=3; st.stations.milkSaucer.manager=true;
            st.earlyPath='goldenClaw'; {CALM}""")
        reload(page, 1500); dismiss_modals(page)
        page.evaluate("""() => {
            Object.defineProperty(document, 'hidden', {value: true, configurable: true});
            document.dispatchEvent(new Event('visibilitychange'));
            const realNow = Date.now.bind(Date); window.__realNow = realNow;
            Date.now = () => realNow() + 900*1000;
        }""")
        page.wait_for_timeout(400)
        page.evaluate("""() => {
            Object.defineProperty(document, 'hidden', {value: false, configurable: true});
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        try:
            page.wait_for_selector('#modal-overlay.on', timeout=8000)
            title = page.inner_text('#modal-title')
        except Exception:
            title = ''
        step('visibility-offline', title=title)
        check('回前台补离线收益弹窗', ('欢迎' in title or 'Welcome' in title), title or 'no modal')
        if title: page.click('#modal-primary'); page.wait_for_timeout(500)
        ctx.close()
        browser.close()
finally:
    srv.terminate()
print(f"\n=== {sum(1 for _, ok in results if ok)}/{len(results)} PASS === errors={errors[:5]} count={len(errors)}")
sys.exit(0 if all(ok for _, ok in results) and not errors else 1)
