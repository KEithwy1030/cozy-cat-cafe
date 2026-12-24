#!/usr/bin/env python3
"""35 条 bug 逐条回归：本地 dist + Playwright 真点。用法: weibo-pw venv python regression_bugs.py"""
import json, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = __file__.rsplit('/', 1)[0]
URL = 'http://127.0.0.1:8932/'
results, errors, net_errors = [], [], []
telemetry_reqs = [0]

def check(name, ok, detail=''):
    results.append((name, bool(ok), str(detail)[:160]))
    print(('PASS' if ok else 'FAIL'), name, str(detail)[:160])

def parse_num(txt):
    m = re.search(r'([\d.]+)\s*([KMBTQa]*)', txt.replace(',', ''))
    if not m: return 0
    mult = {'':1,'K':1e3,'M':1e6,'B':1e9,'T':1e12,'Qa':1e15}.get(m.group(2), 1)
    return float(m.group(1)) * mult

def coins(page):
    return parse_num(page.inner_text('#coins'))

_seed_n = [0]
def seed(page, js):
    """下一次 reload 前在 boot 读档前改存档 (beforeunload 写回挡不住 init script)。"""
    _seed_n[0] += 1
    key = f'qa-seed-{_seed_n[0]}'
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

def fresh_page(browser, viewport=None, lang='en'):
    ctx = browser.new_context(viewport=viewport or {'width': 1280, 'height': 800})
    page = ctx.new_page(); page.set_default_timeout(30000)
    page.on('console', lambda m: (net_errors if 'Failed to load resource' in m.text else errors).append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(str(e)+' | '+(getattr(e,'stack',None) or '')[:400]))
    def route(r):
        if 'supabase.co' in r.request.url:
            telemetry_reqs[0] += 1
            r.abort()
        else:
            r.continue_()
    page.route('**/*', route)
    # 分享 stub: 无广告 SDK 环境走分享成功路径
    page.add_init_script("try { Object.defineProperty(navigator, 'share', {value: async () => {}, configurable: true}); } catch(e) {}")
    page.goto(URL + f'?lang={lang}')
    page.wait_for_selector('#game canvas')
    page.wait_for_timeout(900)
    return ctx, page

def reload(page, wait=1100):
    page.reload(); page.wait_for_selector('#game canvas'); page.wait_for_timeout(wait)

srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8932', '-d', f'{ROOT}/dist'],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--disable-dev-shm-usage', '--mute-audio'])

        # ============ P0-1 重置存档 ============
        ctx, page = fresh_page(browser)
        seed(page, "st.coins=99999; st.stations.milkSaucer.owned=9; st.earlyPath='goldenClaw'; st.stations.milkSaucer.manager=true; s.meta.storyShown=5;")
        reload(page)
        check('P0-1 前置富存档', coins(page) > 90000, coins(page))
        page.click('.tab[data-tab="settings"]'); page.wait_for_timeout(400)
        page.click('#set-reset'); page.wait_for_selector('#modal-overlay.on')
        page.click('#modal-primary'); page.wait_for_timeout(1800)
        c_after = coins(page)
        meta = page.inner_text('.station >> nth=0 >> .s-meta')
        check('P0-1 重置生效不写回', c_after < 100 and 'Lv.9' not in meta, f'coins={c_after} meta={meta}')

        # ============ P0-2 boost 冷却 + P1-3 分享文案 ============
        seed(page, "st.coins=5000; st.stations.milkSaucer.owned=5; st.stations.milkSaucer.manager=true; st.earlyPath='goldenClaw'; s.meta.storyShown=5; s.meta.boostReadyAt={instant:0,double:0};")
        reload(page, 1400)
        btn_txt = page.inner_text('#boost-instant')
        check('P1-3 无SDK文案说分享', 'Share' in btn_txt and 'Ad' not in btn_txt, btn_txt)
        before = coins(page)
        # C路分享真闭环: 点boost先出分享卡预览, 预览期不发奖, 点主按钮分享成功才发奖
        page.click('#boost-instant')
        page.wait_for_selector('#modal-overlay.on'); page.wait_for_timeout(700)
        pre_gain = coins(page) - before
        check('C 预览期不发奖', pre_gain < 500 and page.locator('#modal-img').is_visible(),
              f'pre_gain={pre_gain:.0f}')
        page.click('#modal-primary'); page.wait_for_timeout(900)
        gained = coins(page) - before
        cd_txt = page.inner_text('#boost-instant')
        dis = page.get_attribute('#boost-instant', 'aria-disabled')
        check('P0-2 instant到账+进冷却', gained > 1000 and dis == 'true' and 'cooldown' in cd_txt.lower(),
              f'gained={gained:.0f} btn={cd_txt}')
        mid = coins(page)
        page.click('#boost-instant', force=True)
        page.wait_for_function("document.querySelector('#toast').textContent.toLowerCase().includes('cooldown')", timeout=12000)
        toast = page.inner_text('#toast')
        check('P0-2 冷却中连点不刷钱+toast', coins(page) - mid < gained * 0.2 and 'cooldown' in toast.lower(),
              f'delta={coins(page)-mid:.0f} toast={toast}')
        page.click('#boost-double')
        page.wait_for_selector('#modal-overlay.on'); page.wait_for_timeout(400)
        page.click('#modal-primary'); page.wait_for_timeout(900)
        dbl_txt = page.inner_text('#boost-double')
        check('P0-2 double生效显示', '2×' in dbl_txt and page.get_attribute('#boost-double', 'aria-disabled') == 'true', dbl_txt)
        page.click('#boost-double', force=True)
        page.wait_for_function("document.querySelector('#toast').textContent.includes('already active')", timeout=12000)
        check('P0-2 double不叠加', 'already active' in page.inner_text('#toast'), page.inner_text('#toast'))
        reload(page, 1300)
        check('P0-2 冷却刷新不绕过', page.get_attribute('#boost-instant', 'aria-disabled') == 'true',
              page.inner_text('#boost-instant'))

        # ============ P1-1 + P1-15 设置开关 ============
        page.click('.tab[data-tab="settings"]'); page.wait_for_timeout(400)
        snd0 = page.inner_text('#set-sound'); mus0 = page.inner_text('#set-music')
        page.click('#set-sound'); page.wait_for_timeout(250)
        snd1 = page.inner_text('#set-sound'); mus1 = page.inner_text('#set-music')
        focused = page.evaluate("document.activeElement && document.activeElement.id")
        check('P1-1 音效开关立即刷新+不丢焦点', snd1 != snd0 and focused == 'set-sound', f'{snd0}->{snd1} focus={focused}')
        check('P1-15 关音效不连带音乐', mus1 == mus0, f'music {mus0}->{mus1}')
        page.click('#set-music'); page.wait_for_timeout(250)
        check('P1-15 音乐开关独立', page.inner_text('#set-music') != mus0 and page.inner_text('#set-sound') == snd1,
              f"sound={page.inner_text('#set-sound')} music={page.inner_text('#set-music')}")
        page.wait_for_timeout(5200); reload(page, 1200)
        page.click('.tab[data-tab="settings"]'); page.wait_for_timeout(400)
        check('P1-15 开关状态持久化', page.inner_text('#set-sound') == snd1 and page.inner_text('#set-music') != mus0,
              f"sound={page.inner_text('#set-sound')} music={page.inner_text('#set-music')}")
        ctx.close()

        # ============ P1-2 离线翻倍对账 ============
        ctx, page = fresh_page(browser)
        seed(page, """st.coins=100; st.stations.milkSaucer.owned=1; st.earlyPath='goldenClaw'; st.stations.milkSaucer.manager=true;
            s.meta.storyShown=5; s.savedAt=Date.now()-600*1000; s.__keepSavedAt=1;""")
        reload(page, 1600)
        page.wait_for_selector('#modal-overlay.on', timeout=10000)
        claim_txt = page.inner_text('#modal-primary')
        title_txt = page.inner_text('#modal-title')
        check('P1-2 回归面板新文案', 'Welcome back' in title_txt and 'Collect' in claim_txt,
              f'title={title_txt} claim={claim_txt}')
        quoted = parse_num(claim_txt.split('+')[-1])
        pre = coins(page)
        check('P1-2 弹窗前未入账', abs(pre - 100) < 60, f'pre={pre} claim={claim_txt}')
        page.click('#modal-secondary')  # 分享翻倍: 离线路不走预览, 直开系统分享(stub成功)
        # 出分享卡在无头环境慢, 等到账再对账(旧900ms等不到=假失败)
        page.wait_for_function(
            "q => { const t=document.querySelector('#coins').textContent.replace(/,/g,'');"
            " const m=t.match(/([\d.]+)([KMB]?)/); const v=parseFloat(m[1])*({'':1,K:1e3,M:1e6,B:1e9}[m[2]]||1);"
            " return v > 100 + q * 1.5; }", arg=quoted, timeout=60000)
        total_gain = coins(page) - 100
        check('P1-2 翻倍=总2倍', quoted > 0 and abs(total_gain - quoted * 2) < quoted * 0.25,
              f'quoted={quoted} total_gain={total_gain:.0f}')
        ctx.close()

        # ============ P1-4 双开页签 ============
        ctx, page = fresh_page(browser)
        seed(page, "st.coins=5000; st.earlyPath='goldenClaw'; s.meta.storyShown=5;")
        reload(page, 1200)
        page2 = ctx.new_page(); page2.set_default_timeout(30000)
        page2.goto(URL + '?lang=en'); page2.wait_for_selector('#game canvas'); page2.wait_for_timeout(1000)
        page.click('.station >> nth=0 >> .buy-btn'); page.wait_for_timeout(600)
        # 等 A persist (5s) 后 B 应同步到 Lv.1
        try:
            page2.wait_for_function(
                "document.querySelector('.station .s-meta').textContent.includes('Lv.1')", timeout=12000)
            synced = True
        except Exception:
            synced = False
        check('P1-4 双开同步不回滚', synced, page2.inner_text('.station >> nth=0 >> .s-meta'))
        # B 点几下触发 persist 后 A 刷新进度还在
        box = page2.locator('#tap-zone').bounding_box()
        for i in range(3):
            page2.mouse.click(box['x'] + box['width'] * 0.7, box['y'] + box['height'] * 0.6)
            page2.wait_for_timeout(200)
        page2.wait_for_timeout(5600)
        reload(page, 1200)
        check('P1-4 B写档不覆盖A进度', 'Lv.1' in page.inner_text('.station >> nth=0 >> .s-meta'),
              page.inner_text('.station >> nth=0 >> .s-meta'))
        ctx.close()

        # ============ P1-5 切后台补算 ============
        ctx, page = fresh_page(browser)
        seed(page, "st.coins=100; st.stations.milkSaucer.owned=3; st.stations.milkSaucer.manager=true; st.earlyPath='goldenClaw'; s.meta.storyShown=5;")
        reload(page, 1300)
        page.evaluate("""() => {
            Object.defineProperty(document, 'hidden', {value: true, configurable: true});
            document.dispatchEvent(new Event('visibilitychange'));
            const realNow = Date.now.bind(Date);
            window.__realNow = realNow;
            Date.now = () => realNow() + 900*1000;
        }""")
        page.wait_for_timeout(400)
        page.evaluate("""() => {
            Object.defineProperty(document, 'hidden', {value: false, configurable: true});
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        try:
            page.wait_for_selector('#modal-overlay.on', timeout=8000)
            ok = ('Welcome back' in page.inner_text('#modal-title')
                  and 'Away' in page.inner_text('#modal-body')
                  and 'Collect' in page.inner_text('#modal-primary'))
        except Exception:
            ok = False
        check('P1-5 回前台补离线收益', ok,
              page.inner_text('#modal-title') + ' / ' + page.inner_text('#modal-primary') if ok else 'no modal')
        if ok: page.click('#modal-primary'); page.wait_for_timeout(400)
        ctx.close()

        # ============ P1-6 改选路线确认 ============
        ctx, page = fresh_page(browser)
        seed(page, "st.coins=10000; st.stations.milkSaucer.owned=3; st.earlyPath='goldenClaw'; s.meta.storyShown=5;")
        reload(page, 1300)
        page.click('.tab[data-tab="upgrades"]'); page.wait_for_timeout(600)
        sw = page.locator('[data-upgrade-id="switchQuickPaws"] .big-btn')
        sw.scroll_into_view_if_needed(); sw.click()
        page.wait_for_selector('#modal-overlay.on', timeout=8000)
        body = page.inner_text('#modal-body')
        check('P1-6 改选确认写金额', '2.50K' in body or '2500' in body, body)
        page.click('#modal-secondary'); page.wait_for_timeout(500)
        check('P1-6 取消不扣钱', abs(coins(page) - 10000) < 50, coins(page))
        sw.click(); page.wait_for_selector('#modal-overlay.on')
        page.click('#modal-primary'); page.wait_for_timeout(700)
        check('P1-6 确认才扣25%', abs(coins(page) - 7500) < 80, coins(page))
        ctx.close()

        # ============ P1-7 焦点 + P1-8 攒目标确认 ============
        ctx, page = fresh_page(browser)
        seed(page, "st.coins=160; st.totalClicks=50; st.allTimeLifetime=500; st.runLifetime=500; st.stations.milkSaucer.owned=1; st.earlyPath='goldenClaw'; s.meta.storyShown=5;")
        reload(page, 1300)
        page.click('.tab[data-tab="upgrades"]'); page.wait_for_timeout(600)
        btn = page.locator('[data-upgrade-id="swiftPaws"] .big-btn')
        btn.focus(); page.wait_for_timeout(2600)
        still = page.evaluate("document.activeElement && document.activeElement.closest('[data-upgrade-id]')?.dataset.upgradeId")
        check('P1-7 升级页每秒重建不丢焦点', still == 'swiftPaws', f'focus={still}')
        opacity = btn.evaluate("getComputedStyle(document.querySelector('[data-upgrade-id=\"swiftPaws\"] .big-btn')).opacity")
        check('P1-8 可买按钮正常亮度', float(opacity) > 0.9, opacity)
        btn.click(); page.wait_for_selector('#modal-overlay.on', timeout=8000)
        body = page.inner_text('#modal-body')
        check('P1-8 真影响目标才弹+真数字', '120' in body and '160' in body and '150' in body, body)  # A路目标=雇猫120
        page.click('#modal-secondary'); page.wait_for_timeout(400)
        # 富裕: 不弹直接买
        seed(page, "st.coins=100000;")
        reload(page, 1300)
        page.click('.tab[data-tab="upgrades"]'); page.wait_for_timeout(600)
        page.locator('[data-upgrade-id="swiftPaws"] .big-btn').click(); page.wait_for_timeout(700)
        check('P1-8 富裕不弹确认直接买', page.locator('#modal-overlay.on').count() == 0
              and 'Owned' in page.inner_text('[data-upgrade-id="swiftPaws"]'),
              page.inner_text('[data-upgrade-id="swiftPaws"]')[:80])
        # 站点图标键盘可达
        page.click('.tab[data-tab="shop"]'); page.wait_for_timeout(400)
        ico_tag = page.evaluate("document.querySelector('.station .s-ico').tagName")
        page.locator('.station >> nth=0 >> .s-ico').focus()
        page.keyboard.press('Enter'); page.wait_for_timeout(600)
        check('P1-7 站点图标键盘可达+服务', ico_tag == 'BUTTON' and 'served' in page.inner_text('#toast'),
              f'tag={ico_tag} toast={page.inner_text("#toast")}')
        ctx.close()

        # ============ P1-9/10/11 文案与弹窗信息 ============
        ctx, page = fresh_page(browser)
        # timeSec=200: 卡密度轮首卡≥75秒, 专精卡在新档时序下排队延后;
        # 本节测的是成熟存档专精弹窗文案, 按新设计同步成熟时序(非游戏bug)。
        seed(page, """st.coins=5000000; st.runLifetime=4000000; st.stars=3; st.timeSec=200;
            st.partyUntilSec=0; st.rushUntilSec=0; st.nextEventAtSec=100000;
            st.stations.milkSaucer.owned=25; st.stations.milkSaucer.manager=true;
            st.talents={vipFeast:1,heavyPaws:1}; st.earlyPath='goldenClaw'; s.meta.storyShown=5;""")
        reload(page, 2200)
        # 专精弹窗标题带站点名
        try:
            page.wait_for_selector('#choice-overlay.on', timeout=10000)
            title = page.inner_text('#choice-title')
            cards = page.inner_text('#choice-cards')
            check('P1-10 专精标题带站点名', 'Warm Milk' in title, title)
            check('P1-9 专精文案0.55s', '0.55s' in cards, cards[:120].replace('\n', ' '))
            icons = page.evaluate("Array.from(document.querySelectorAll('.choice-card .c-ico')).map(e=>e.textContent)")
            check('P2 选择卡图标区分', len(set(icons)) == len(icons), icons)
            page.click('#choice-later'); page.wait_for_timeout(600)
            check('P2 选择可取消稍后再选', page.locator('#choice-overlay.on').count() == 0, '')
            page.wait_for_timeout(3000)
            check('P2 稍后再选不立刻重弹', page.locator('#choice-overlay.on').count() == 0, '')
        except Exception as e:
            check('P1-10 专精弹窗', False, e)
        page.click('.tab[data-tab="upgrades"]'); page.wait_for_timeout(700)
        # 展开远期看点击升级百分比
        tog = page.locator('.later-toggle')
        if tog.count() and tog.is_visible(): tog.click(); page.wait_for_timeout(500)
        up_txt = page.inner_text('#page-upgrades')
        check('P1-9 点击升级百分比对齐', '0.4%' in up_txt and '0.8%' in up_txt and '1.2%' in up_txt and '2%' in up_txt,
              [x for x in ['0.4%','0.8%','1.2%','2%'] if x in up_txt])
        check('P1-9 早高峰/贵宾磁铁文案', '20s' in up_txt and '20% shorter' in up_txt, '')
        page.click('.tab[data-tab="prestige"]'); page.wait_for_timeout(600)
        pr_txt = page.inner_text('#page-prestige')
        check('P1-9 天赋文案对齐(贵宾盛宴)', '+140%' in pr_txt and '+2.5%' in pr_txt, pr_txt[:140].replace('\n', ' '))
        page.locator('#page-prestige .big-btn').first.click()
        page.wait_for_selector('#modal-overlay.on', timeout=8000)
        body = page.inner_text('#modal-body')
        modal_txt = page.inner_text('#modal-overlay')
        check('P1-11 声望确认信息全(简化弹窗)',
              '+2' in modal_txt and '×2.4' in modal_txt and '×2.9' in modal_txt
              and 'You keep' in body and 'Resets' in body
              and 'Reopen & take' in page.inner_text('#modal-primary'),
              modal_txt.replace('\n', ' | ')[:220])
        page.keyboard.press('Escape'); page.wait_for_timeout(500)
        check('P2 确认弹窗Esc取消', page.locator('#modal-overlay.on').count() == 0, '')
        ctx.close()

        # ============ P1-12 语言 URL ============
        ctx, page = fresh_page(browser, lang='zh')
        page.click('.tab[data-tab="settings"]'); page.wait_for_timeout(500)
        page.select_option('#set-lang', 'en'); page.wait_for_timeout(700)
        url = page.url
        reload(page, 1300)
        title = page.inner_text('#title')
        check('P1-12 ?lang=zh切英文刷新不覆盖', 'lang=en' in url and 'Cozy' in title, f'url={url} title={title}')
        ctx.close()

        # ============ P1-13 1920 布局锚定 ============
        ctx, page = fresh_page(browser, viewport={'width': 1920, 'height': 1080})
        seed(page, "st.coins=5000; st.stations.milkSaucer.owned=5; st.stations.milkSaucer.manager=true; st.earlyPath='goldenClaw'; s.meta.storyShown=5;")
        reload(page, 1600)
        boxes = page.evaluate("""() => {
            const r = (sel) => { const e = document.querySelector(sel); if (!e) return null;
                const b = e.getBoundingClientRect(); return {x:b.x,y:b.y,right:b.right,bottom:b.bottom,w:b.width}; };
            return {canvas: r('#game canvas'), boost: r('#boost-bar'), pill: r('#event-timer')};
        }""")
        c, b, pill = boxes['canvas'], boxes['boost'], boxes['pill']
        inside = b['x'] >= c['x'] - 2 and pill['right'] <= c['right'] + 2
        check('P1-13 1920药丸锚定画布内', inside, f"canvas {c['x']:.0f}-{c['right']:.0f} boost x={b['x']:.0f} pill right={pill['right']:.0f}")
        page.screenshot(path=f'{ROOT}/shots/bugfix-1920.png')
        ctx.close()

        # ============ P1-14 miss 反馈 ============
        ctx, page = fresh_page(browser)
        page.wait_for_timeout(1500)
        before = coins(page)
        box = page.locator('#tap-zone').bounding_box()
        page.mouse.click(box['x'] + 30, box['y'] + 30)  # 左上角空处 miss
        page.wait_for_timeout(600)
        floaters = page.evaluate("Array.from(document.querySelectorAll('.floater')).map(e=>e.textContent)")
        check('P1-14 点非目标零收益无假反馈', coins(page) == before and not any('+0' in f for f in floaters),
              f'coins {before}->{coins(page)} floaters={floaters}')
        ctx.close()

        # ============ P2 杂项 ============
        ctx, page = fresh_page(browser, lang='zh')
        seed(page, "st.coins=999600; s.meta.storyShown=5;")
        reload(page, 1300)
        check('P2 数字进位1000K->1.00M', page.inner_text('#coins') == '1.00M', page.inner_text('#coins'))
        seed(page, "st.coins=14.8; st.stations={};")
        reload(page, 1300)
        buy_txt = page.inner_text('.station >> nth=0 >> .buy-btn')
        check('P2 还差不显示0', '还差1' in buy_txt.replace(' ', ''), buy_txt.replace('\n', ' '))
        locked_meta = page.inner_text('.station >> nth=1 >> .s-meta')
        check('P2 未解锁写解锁条件', '先开' in locked_meta, locked_meta)
        desc_ws = page.evaluate("getComputedStyle(document.querySelector('.station .s-desc')).whiteSpace")
        check('P2 站点描述不截断', desc_ws == 'normal', desc_ws)
        page.click('.station >> nth=1 >> .buy-btn', force=True); page.wait_for_timeout(600)
        check('P2 禁用按钮点击toast解释', '先开' in page.inner_text('#toast'), page.inner_text('#toast'))
        # 成就锁定隐藏+进度
        page.click('.tab[data-tab="achievements"]'); page.wait_for_timeout(600)
        ach = page.inner_text('#page-achievements')
        check('P2 成就锁定隐藏描述+进度数字', '???' in ach and re.search(r'\d+ / [\d.]+[KMB]?', ach) is not None,
              ach[:120].replace('\n', ' '))
        # 新鲜局远期升级折叠
        page.click('.tab[data-tab="upgrades"]'); page.wait_for_timeout(600)
        later_hidden = page.evaluate("""Array.from(document.querySelectorAll('#page-upgrades .card.later'))
            .filter(e => e.style.display === 'none').length""")
        tog_visible = page.locator('.later-toggle').is_visible()
        check('P2 新鲜局远期升级折叠', later_hidden > 5 and tog_visible, f'hidden={later_hidden}')
        ctx.close()

        # 手动服务提示+冷却 / 产出倒退解释 / toast 队列
        ctx, page = fresh_page(browser)
        seed(page, """st.coins=1000; st.stations.milkSaucer.owned=5; st.earlyPath='goldenClaw';
            st.rushUntilSec=st.timeSec+3; s.meta.storyShown=5;""")
        reload(page, 1300)
        ico_title = page.get_attribute('.station >> nth=0 >> .s-ico', 'title')
        check('P2 手动服务提示', 'serve' in (ico_title or '').lower(), ico_title)
        page.click('.station >> nth=0 >> .s-ico'); page.wait_for_timeout(500)
        cd_visible = page.evaluate("document.querySelector('.station .s-cd').style.display !== 'none'")
        page.click('.station >> nth=0 >> .s-ico')
        page.wait_for_function("document.querySelector('#toast').textContent.toLowerCase().includes('ready in')", timeout=10000)
        check('P2 手动服务冷却反馈', cd_visible and 'ready in' in page.inner_text('#toast').lower(),
              f'cd={cd_visible} toast={page.inner_text("#toast")}')
        # rush 结束产出倒退 toast (等 rush 过期; 需店长才有产出, 补雇)
        seed(page, """st.coins=100000; st.stations.milkSaucer.owned=10; st.stations.milkSaucer.manager=true; st.earlyPath='goldenClaw';
            st.rushUntilSec=st.timeSec+2.5;""")
        reload(page, 600)
        try:
            page.wait_for_function("document.querySelector('#toast').textContent.includes('back to normal')", timeout=9000)
            ok = True
        except Exception:
            ok = False
        check('P2 单站产出倒退给解释', ok, page.inner_text('#toast'))
        ctx.close()

        # 损坏存档
        ctx, page = fresh_page(browser)
        page.add_init_script("""try { if (!sessionStorage.getItem('qa-corrupt')) {
            sessionStorage.setItem('qa-corrupt','1');
            localStorage.setItem('cozy-cat-cafe-save-v1', '{bad json!!'); } } catch(e) {}""")
        reload(page, 1500)
        check('P2 坏JSON存档提示不崩', 'could not be read' in page.inner_text('#toast'), page.inner_text('#toast'))
        seed(page, """st.coins=-500; st.stars=-3; st.stations.milkSaucer.owned=2.7; st.earlyPath='goldenClaw';
            st.stations.espresso.owned=-1; st.stations.espresso.manager=true; st.upgrades=['bogusId','swiftPaws'];""")
        reload(page, 1300)
        meta = page.inner_text('.station >> nth=0 >> .s-meta')
        check('P2 负数/小数存档清洗', coins(page) >= 0 and 'Lv.2' in meta, f'coins={coins(page)} meta={meta}')
        ctx.close()

        # demo 不挡演示 + 派对药丸首局解释
        ctx, page = fresh_page(browser)
        page.goto(URL + '?demo=1&lang=zh'); page.wait_for_selector('#game canvas'); page.wait_for_timeout(3500)
        check('P2 demo无选择/故事弹窗挡演示',
              page.locator('#choice-overlay.on').count() == 0 and page.locator('#modal-overlay.on').count() == 0, '')
        page.screenshot(path=f'{ROOT}/shots/bugfix-demo.png')
        ctx.close()
        ctx, page = fresh_page(browser, lang='zh')
        note = page.evaluate("(() => { const e=document.getElementById('party-note'); return e ? e.textContent + '|' + e.style.display : 'none'; })()")
        check('P2 派对药丸首局解释', '猫咪派对' in note, note)
        ctx.close()

        # 手机 390x844 + 双语 + 存档刷新
        ctx, page = fresh_page(browser, viewport={'width': 390, 'height': 844}, lang='zh')
        seed(page, "st.coins=5000; st.stations.milkSaucer.owned=5; st.stations.milkSaucer.manager=true; st.earlyPath='goldenClaw'; s.meta.storyShown=5; s.meta.lang='zh';")
        reload(page, 1500)
        dims = page.evaluate("""() => {
            const c = document.querySelector('#game canvas').getBoundingClientRect();
            const g = document.getElementById('goal-title');
            return {canvasW: c.width, canvasH: c.height, goalScroll: g.scrollWidth, goalClient: g.clientWidth,
                    meta: document.querySelector('.station .s-meta').textContent};
        }""")
        check('P2 手机画布满宽+目标条不裁字', dims['canvasW'] >= 388 and dims['goalScroll'] <= dims['goalClient'] + 2,
              dims)
        check('P2 中文无Lv混杂', '级' in dims['meta'] and 'Lv' not in dims['meta'], dims['meta'])
        page.screenshot(path=f'{ROOT}/shots/bugfix-mobile.png')
        page.wait_for_timeout(5200); reload(page, 1300)
        check('验收 存档刷新还在(手机/中文)', '级' in page.inner_text('.station >> nth=0 >> .s-meta'),
              page.inner_text('.station >> nth=0 >> .s-meta'))
        ctx.close()

        # 全按钮全弹窗清单扫一遍 (无报错)
        ctx, page = fresh_page(browser)
        seed(page, "st.coins=200000; st.stations.milkSaucer.owned=10; st.stations.milkSaucer.manager=true; st.earlyPath='quickPaws'; s.meta.storyShown=5;")
        reload(page, 1500)
        clicked = 0
        for tab in ['shop', 'upgrades', 'achievements', 'prestige', 'settings']:
            page.click(f'.tab[data-tab="{tab}"]'); page.wait_for_timeout(500)
            btns = page.locator(f'#page-{tab} button')
            for i in range(min(btns.count(), 40)):
                b = btns.nth(i)
                try:
                    if b.is_visible() and b.get_attribute('aria-disabled') == 'true':
                        b.scroll_into_view_if_needed(); b.click(timeout=2000, force=True); clicked += 1
                        page.wait_for_timeout(120)
                except Exception:
                    pass
            if page.locator('#modal-overlay.on').count():
                page.keyboard.press('Escape'); page.wait_for_timeout(300)
        check('验收 全页签禁用按钮扫一遍', clicked >= 5, f'clicked={clicked}')
        ctx.close()

        browser.close()
finally:
    srv.terminate()

print(f"\n=== {sum(1 for _, ok, _ in results if ok)}/{len(results)} PASS ===")
print('console errors (non-network):', errors[:10], 'count', len(errors))
print('network resource errors:', len(net_errors), 'telemetry attempts (aborted):', telemetry_reqs[0])
sys.exit(0 if all(ok for _, ok, _ in results) and not errors else 1)
