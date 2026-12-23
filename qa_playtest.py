#!/usr/bin/env python3
"""真人路径验收：本地 dist，Playwright 真操作。用法: weibo-pw venv python qa_playtest.py"""
import json, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = __file__.rsplit('/', 1)[0]
URL = 'http://127.0.0.1:8931/'
results, errors, warnings = [], [], []

def check(name, ok, detail=''):
    results.append((name, bool(ok), detail))
    print(('PASS' if ok else 'FAIL'), name, detail)

def coins(page):
    return page.inner_text('#coins')

srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8931', '-d', f'{ROOT}/dist'],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--disable-dev-shm-usage','--mute-audio'])
        # ---------- 桌面真人路径 ----------
        ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
        page = ctx.new_page(); page.set_default_timeout(90000)
        page.on('console', lambda m: (errors if m.type == 'error' else warnings).append(m.text) if m.type in ('error', 'warning') else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        t0 = time.time()
        page.goto(URL)
        page.wait_for_selector('#game canvas')
        page.wait_for_function("document.querySelector('#tap-hint').textContent.length > 0")
        load_s = time.time() - t0
        hint = page.inner_text('#tap-hint')
        check('首屏英文默认', 'Tap' in hint, f'hint={hint!r} load={load_s:.1f}s')
        page.wait_for_timeout(1500)
        check('首屏无弹窗挡点按', page.locator('#modal-overlay.on').count() == 0, '')
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-first.png')
        box = page.locator('#tap-zone').bounding_box()
        crit = False
        for i in range(80):
            page.mouse.click(box['x'] + box['width'] * (0.35 + 0.02 * (i % 5)), box['y'] + box['height'] * 0.55)
            page.wait_for_timeout(55)
            if page.locator('.floater', has_text='💥').count(): crit = True
            if crit and i >= 15: break
        floaters = page.locator('.floater').count()
        check('点按赚钱+飘字+暴击', int(coins(page)) >= 15 and floaters > 0 and crit, f'coins={coins(page)} floaters={floaters} crit={crit}')
        page.click('.station >> nth=0 >> .buy-btn')
        page.wait_for_selector('#modal-overlay.on', timeout=10000)
        check('买站后故事弹窗', 'Mochi' in page.inner_text('#modal-body'), page.inner_text('#modal-title'))
        page.click('#modal-primary')
        page.wait_for_timeout(500)
        meta = page.inner_text('.station >> nth=0 >> .s-meta')
        check('买第一个站点', 'Lv.1' in meta, meta)
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-bought.png')
        before = coins(page)
        page.click('.station >> nth=0 >> .s-ico')
        page.wait_for_timeout(400)
        toast = page.inner_text('#toast')
        check('手动服务站点', 'served' in toast, f'toast={toast!r} coins {before}->{coins(page)}')
        # 等存档落盘后加速：加钱 + 事件提前（真操作路径不变）
        page.wait_for_function("""() => { const s = localStorage.getItem('cozy-cat-cafe-save-v1');
            return s && JSON.parse(JSON.parse(s).state).stations.milkSaucer.owned >= 1; }""", timeout=10000)
        # beforeunload 会把内存存档写回覆盖手改值，改用 init script 在 boot 读档前改
        page.add_init_script("""try { const k='cozy-cat-cafe-save-v1'; const raw=localStorage.getItem(k);
            if (raw && !sessionStorage.getItem('qa-seeded')) { sessionStorage.setItem('qa-seeded','1');
            const s=JSON.parse(raw); const st=JSON.parse(s.state);
            st.coins += 5000; st.nextEventAtSec = st.timeSec + 2;
            s.state=JSON.stringify(st); s.savedAt=Date.now(); localStorage.setItem(k, JSON.stringify(s)); } } catch(e) {}""")
        page.reload()
        page.wait_for_selector('#banner.on', timeout=25000)
        btitle, bdesc = page.inner_text('#banner .b-title'), page.inner_text('#banner .b-desc')
        check('事件横幅', '{' not in btitle + bdesc and len(btitle) > 2, f'{btitle} / {bdesc}')
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-event.png')
        page.click('.station >> nth=0 >> .hire-btn')
        page.wait_for_timeout(600)
        hire = page.inner_text('.station >> nth=0 >> .hire-btn')
        check('雇店员', 'duty' in hire, hire)
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-hired.png')
        # 升级/成就/声望页无原始键名与占位符
        for tab in ['upgrades', 'achievements', 'prestige']:
            page.click(f'.tab[data-tab="{tab}"]'); page.wait_for_timeout(400)
            txt = page.inner_text(f'#page-{tab}')
            check(f'{tab}页文案', '{' not in txt and 'upgrade.' not in txt and 'achievement.' not in txt, txt[:60].replace('\n', ' '))
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-prestige.png')
        # 切中文
        page.click('.tab[data-tab="settings"]'); page.wait_for_timeout(300)
        page.select_option('#set-lang', 'zh'); page.wait_for_timeout(600)
        page.click('.tab[data-tab="shop"]'); page.wait_for_timeout(400)
        sname = page.inner_text('.station >> nth=0 >> .s-name')
        check('切中文', sname == '暖牛奶' and '咖啡馆' in page.inner_text('#tabs'), f'station={sname}')
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-zh.png')
        # 刷新存档还在
        page.wait_for_timeout(5500)  # 等 persist
        page.reload(); page.wait_for_selector('#game canvas'); page.wait_for_timeout(1200)
        meta2 = page.inner_text('.station >> nth=0 >> .s-meta')
        hire2 = page.inner_text('.station >> nth=0 >> .hire-btn')
        check('刷新存档还在', '级' in meta2 and '在岗' in hire2, f'{meta2} / {hire2}')
        # 离线弹窗：改时间戳模拟离开 2 小时
        page.add_init_script("""try { const k='cozy-cat-cafe-save-v1'; const raw=localStorage.getItem(k);
            if (raw && !sessionStorage.getItem('qa-offline')) { sessionStorage.setItem('qa-offline','1');
            const s=JSON.parse(raw); s.savedAt = Date.now() - 2*3600*1000;
            localStorage.setItem(k, JSON.stringify(s)); } } catch(e) {}""")
        page.reload()
        page.wait_for_selector('#modal-overlay.on', timeout=25000)
        mtitle, mbody, mbtn = page.inner_text('#modal-title'), page.inner_text('#modal-body'), page.inner_text('#modal-primary')
        check('离线弹窗', '你不在' in mtitle and '{' not in mbody + mbtn and '金币' in mbtn, f'{mtitle} / {mbody} / {mbtn}')
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-offline.png')
        page.click('#modal-primary'); page.wait_for_timeout(500)
        check('离线领取后关闭', not page.locator('#modal-overlay.on').count(), f'coins={coins(page)}')

        # ---------- 专精二选一 + 声望天赋三选一 ----------
        page.add_init_script("""try { const k='cozy-cat-cafe-save-v1'; const raw=localStorage.getItem(k);
            if (raw && !sessionStorage.getItem('qa-build')) { sessionStorage.setItem('qa-build','1');
            const s=JSON.parse(raw); const st=JSON.parse(s.state);
            st.coins += 200000; st.runLifetime = 400000000;
            st.stations.milkSaucer.owned = 24; st.stations.milkSaucer.manager = true;
            s.meta.storyShown = 5; s.meta.lang = 'en';
            s.state=JSON.stringify(st); s.savedAt=Date.now(); localStorage.setItem(k, JSON.stringify(s)); } } catch(e) {}""")
        page.reload()
        page.wait_for_selector('#game canvas'); page.wait_for_timeout(1500)
        page.click('.tab[data-tab="shop"]'); page.wait_for_timeout(300)
        page.click('.station >> nth=0 >> .buy-btn')  # 第 25 级触发专精
        page.wait_for_selector('#choice-overlay.on', timeout=10000)
        spec_txt = page.inner_text('#choice-overlay')
        check('专精二选一弹窗', 'Double Cream' in spec_txt and 'Warm Refill' in spec_txt and '{' not in spec_txt,
              spec_txt[:80].replace('\n', ' '))
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-spec.png')
        page.click('.choice-card[data-choice-id="milkWarmRefill"]')
        page.wait_for_timeout(600)
        meta3 = page.inner_text('.station >> nth=0 >> .s-meta')
        check('专精生效显示', 'Warm Refill' in meta3, meta3)
        # 切中文后声望抽天赋
        page.click('.tab[data-tab="settings"]'); page.wait_for_timeout(300)
        page.select_option('#set-lang', 'zh'); page.wait_for_timeout(600)
        page.click('.tab[data-tab="prestige"]'); page.wait_for_timeout(400)
        page.click('#page-prestige .big-btn')
        page.wait_for_selector('#modal-overlay.on', timeout=10000)
        page.click('#modal-primary')
        page.wait_for_selector('#choice-overlay.on', timeout=10000)
        talent_txt = page.inner_text('#choice-overlay')
        check('声望天赋三选一(中文)', '选择天赋' in talent_txt and '流' in talent_txt and '{' not in talent_txt
              and page.locator('.choice-card').count() == 3, talent_txt[:80].replace('\n', ' '))
        page.screenshot(path=f'{ROOT}/shots/qa-desktop-talent-zh.png')
        page.click('.choice-card >> nth=0')
        page.wait_for_timeout(800)
        prestige_txt = page.inner_text('#page-prestige')
        check('天赋入账声望页', '你的天赋' in prestige_txt, prestige_txt[:80].replace('\n', ' '))
        page.wait_for_timeout(5500)  # 等 persist
        page.reload(); page.wait_for_selector('#game canvas'); page.wait_for_timeout(1500)
        page.click('.tab[data-tab="prestige"]'); page.wait_for_timeout(400)
        check('刷新天赋保留', '你的天赋' in page.inner_text('#page-prestige'), '')
        page.click('.tab[data-tab="shop"]'); page.wait_for_timeout(300)
        meta4 = page.inner_text('.station >> nth=0 >> .s-meta')
        check('声望后专精重置可重选', 'Warm Refill' not in meta4 and '暖心续杯' not in meta4, meta4)
        ctx.close()

        # ---------- 手机 390x844 ----------
        mctx = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        mp = mctx.new_page(); mp.set_default_timeout(90000)
        mp.on('console', lambda m: errors.append('mobile: ' + m.text) if m.type == 'error' else None)
        mp.on('pageerror', lambda e: errors.append('mobile: ' + str(e)))
        mp.goto(URL + '?demo=1')
        mp.wait_for_selector('#game canvas'); mp.wait_for_timeout(2500)
        overflow = mp.evaluate('document.documentElement.scrollWidth')
        check('手机demo无横溢', overflow <= 390, f'scrollWidth={overflow} coins={coins(mp)}')
        mp.screenshot(path=f'{ROOT}/shots/qa-mobile-demo.png')
        mp2 = mctx.new_page(); mp2.set_default_timeout(90000)
        mp2.on('pageerror', lambda e: errors.append('mobile2: ' + str(e)))
        mp2.goto(URL)
        mp2.wait_for_selector('#game canvas'); mp2.wait_for_timeout(1200)
        mbox = mp2.locator('#tap-zone').bounding_box()
        for i in range(15):
            mp2.touchscreen.tap(mbox['x'] + mbox['width'] * 0.5, mbox['y'] + mbox['height'] * 0.5)
            mp2.wait_for_timeout(70)
        mp2.click('.station >> nth=0 >> .buy-btn')
        mp2.wait_for_selector('#modal-overlay.on', timeout=10000)
        mp2.click('#modal-primary'); mp2.wait_for_timeout(500)
        mmeta = mp2.inner_text('.station >> nth=0 >> .s-meta')
        check('手机真路径买站', 'Lv.1' in mmeta, mmeta)
        mp2.screenshot(path=f'{ROOT}/shots/qa-mobile-fresh.png')
        mctx.close()
        browser.close()
finally:
    srv.terminate()

app_errors = [e for e in errors if 'Failed to load resource' not in e]
print(f'\n{sum(1 for _, ok, _ in results if ok)}/{len(results)} passed; app console errors={len(app_errors)} resource-load errors={len(errors)-len(app_errors)} (telemetry endpoint unreachable from VM) warnings={len(warnings)}')
for e in errors: print('ERROR:', e[:200])
for w in warnings[:5]: print('WARN:', w[:160])
sys.exit(0 if all(ok for _, ok, _ in results) and not app_errors else 1)
