#!/usr/bin/env python3
"""本轮整合验收: 陌生人盲测首5分钟(手机真点到雇猫) + 目标梯子/派对补测。
用法: npm run build 后 ~/workspace/weibo-pw/venv/bin/python acceptance_round.py
盲测规则: 不读说明, 只看屏幕目标条/提示, 1点/秒点排队顾客, 攒够就点发亮的买/雇按钮。"""
import json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = __file__.rsplit('/', 1)[0]
URL = 'http://127.0.0.1:8944/'
results, errors = [], []
def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS' if ok else 'FAIL'), name, str(detail)[:170], flush=True)

def num(txt):
    m = re.search(r'([\d.]+)\s*([KMBTQa]*)', (txt or '').replace(',', ''))
    if not m: return 0.0
    return float(m.group(1)) * {'':1,'K':1e3,'M':1e6,'B':1e9,'T':1e12,'Qa':1e15}.get(m.group(2), 1)

SNAP = """() => {
  const q = s => document.querySelector(s);
  const st = document.querySelectorAll('.station')[0];
  return {
    coins: q('#coins')?.textContent || '', rate: q('#rate')?.textContent || '',
    goal: q('#goal-title')?.textContent || '', goalLabel: q('#goal-label')?.textContent || '',
    goalProg: q('#goal-progress')?.textContent || '',
    hint: q('#tutorial-bubble')?.textContent || '', hintVis: (() => { const e=q('#tutorial-bubble'); if(!e) return false; const r=e.getBoundingClientRect(); return r.width>0 && getComputedStyle(e).display!=='none'; })(),
    modal: !!q('#modal-overlay.on'), choice: !!q('#choice-overlay.on'),
    banner: q('#banner')?.textContent || '', toast: q('#toast')?.textContent || '',
    party: q('#event-timer')?.textContent || '',
    meta0: st?.querySelector('.s-meta')?.textContent || '',
    buy0: st?.querySelector('.buy-btn')?.textContent || '',
    hire0: st?.querySelector('.hire-btn')?.textContent || '',
    hireCls: st?.querySelector('.hire-btn')?.className || '',
    canvas: (() => { const r = q('#game canvas')?.getBoundingClientRect();
      return r ? {x:r.x,y:r.y,w:r.width,h:r.height} : null; })(),
  };
}"""

srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8944', '-d', f'{ROOT}/dist'],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--disable-dev-shm-usage', '--mute-audio'])

        # ============ 盲测: 手机 390x844 中文新档 ============
        ctx = browser.new_context(viewport={'width': 390, 'height': 844},
                                  is_mobile=True, has_touch=True)
        page = ctx.new_page(); page.set_default_timeout(30000)
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        page.on('pageerror', lambda e: errors.append(str(e)+' | '+(getattr(e,'stack',None) or '')[:400]))
        page.route('**/*', lambda r: r.abort() if 'supabase.co' in r.request.url else r.continue_())
        t_nav = time.time()
        page.goto(URL + '?lang=zh')
        page.wait_for_selector('#game canvas')
        page.wait_for_function("document.querySelector('#goal-title')?.textContent.length > 0")
        t_ready = time.time() - t_nav
        s0 = page.evaluate(SNAP)
        print(f'BLIND ready_s={t_ready:.1f} goal={s0["goal"]} hint={s0["hint"]} party={s0["party"]}', flush=True)
        page.screenshot(path=f'{ROOT}/shots/accept-blind-0-first.png')
        check('盲测 首屏目标+点谁提示可见', bool(s0['goal']) and s0['hintVis'] and '顾客' in s0['hint'], s0['goal']+' | '+s0['hint'])

        t0 = time.time()
        slots = [0.77, 0.63, 0.49, 0.35, 0.21]  # 排队位(队首靠右), 陌生人扫顾客排
        taps = misses = 0
        first_coin = first_buy = hire_at = party_at = None
        goals_seen, popups_first60, banners = [], 0, []
        bought = hired = False
        prev_coins, prev_modal = 0.0, False
        party_shot = hire_shot = False
        deadline = t0 + 300
        cv = s0['canvas']
        s = s0
        while time.time() < deadline:
            el = time.time() - t0
            c = num(s['coins'])
            if s['goal'] and (not goals_seen or goals_seen[-1][2] != s['goal']):
                goals_seen.append((round(el, 1), s['goalLabel'] + ' ' + s['goal'], s['goal']))
                print(f'BLIND t={el:.0f}s taps={taps} goal -> {goals_seen[-1][1]} prog={s["goalProg"]} coins={c:.0f}', flush=True)
            if (s['modal'] or s['choice']) and not prev_modal:
                if el <= 60: popups_first60 += 1
                print(f'BLIND t={el:.0f}s POPUP modal={s["modal"]} choice={s["choice"]}', flush=True)
            prev_modal = s['modal'] or s['choice']
            if s['banner'] and (not banners or banners[-1][1] != s['banner']):
                banners.append((round(el, 1), s['banner']))
            if first_coin is None and c > 0:
                first_coin = el
            if party_at is None and ('派对' in s['party'] and '后' not in s['party']):
                party_at = el
                print(f'BLIND t={el:.0f}s PARTY pill={s["party"]}', flush=True)
                page.screenshot(path=f'{ROOT}/shots/accept-blind-party.png'); party_shot = True
            if s['modal']:
                page.click('#modal-primary'); page.wait_for_timeout(500)
                s = page.evaluate(SNAP); continue
            if s['choice']:
                page.click('.choice-card >> nth=0'); page.wait_for_timeout(500)
                s = page.evaluate(SNAP); continue
            if bought and not hired and c >= 120:
                page.click('.station >> nth=0 >> .hire-btn')
                hire_at = time.time() - t0; hired = True
                page.wait_for_timeout(900)
                s2 = page.evaluate(SNAP)
                print(f'BLIND t={hire_at:.0f}s taps={taps} HIRED rate={s2["rate"]} goal={s2["goal"]} banner={s2["banner"]} toast={s2["toast"]}', flush=True)
                page.screenshot(path=f'{ROOT}/shots/accept-blind-hire.png'); hire_shot = True
                break
            if not bought and c >= 15:
                page.click('.station >> nth=0 >> .buy-btn')
                first_buy = time.time() - t0; bought = True
                page.wait_for_timeout(600)
                s = page.evaluate(SNAP); cv = s['canvas']
                print(f'BLIND t={first_buy:.0f}s taps={taps} BOUGHT coins={s["coins"]} goal={s["goal"]} meta={s["meta0"]}', flush=True)
                page.screenshot(path=f'{ROOT}/shots/accept-blind-bought.png')
                continue
            # 连点4下再采样(采样本身在无头环境约1s, 逐点采样会把点速拖到0.4/s失真)
            for _ in range(4):
                page.touchscreen.tap(cv['x'] + cv['w'] * slots[taps % len(slots)],
                                     cv['y'] + cv['h'] * 0.68)
                taps += 1
                page.wait_for_timeout(350)
            s = page.evaluate(SNAP)
        print(f'BLIND taps={taps} misses_prebuy={misses} first_coin={first_coin} first_buy={first_buy} '
              f'hire_at={hire_at} party_at={party_at} popups60={popups_first60}', flush=True)
        print('BLIND goals:', json.dumps(goals_seen, ensure_ascii=False), flush=True)
        print('BLIND banners:', json.dumps(banners[:8], ensure_ascii=False), flush=True)
        check('盲测 首分钟零弹窗', popups_first60 == 0, f'popups60={popups_first60}')
        check('盲测 点顾客真进账(首币<15s)', first_coin is not None and first_coin < 15, f'first_coin={first_coin}')
        check('盲测 买首站(<60s)', first_buy is not None and first_buy < 60, f'first_buy={first_buy}')
        check('盲测 雇到首猫(<=240s墙钟/点数见日志)', hire_at is not None and hire_at <= 240, f'hire_at={hire_at} taps={taps}')
        check('盲测 目标梯子买后直指雇猫120', any('雇' in g and '120' in g for _, g, _t in goals_seen),
              goals_seen)

        # 雇猫后自愿继续: 先挂机5s看自动收入, 再继续点30s看下一目标是否清楚
        if hired:
            a = num(page.evaluate("document.querySelector('#coins').textContent"))
            page.wait_for_timeout(5000)
            b = num(page.evaluate("document.querySelector('#coins').textContent"))
            s = page.evaluate(SNAP)
            print(f'BLIND idle5s coins {a:.0f}->{b:.0f} rate={s["rate"]} goal={s["goal"]}', flush=True)
            check('盲测 雇猫后自动收入真涨(挂机5s)', b > a, f'{a:.0f}->{b:.0f} rate={s["rate"]}')
            cont_taps = 0; t_c = time.time()
            while time.time() - t_c < 30:
                s = page.evaluate(SNAP)
                if party_at is None and ('派对' in s['party'] and '后' not in s['party']):
                    party_at = time.time() - t0
                    print(f'BLIND t={party_at:.0f}s PARTY(post-hire) pill={s["party"]}', flush=True)
                    page.screenshot(path=f'{ROOT}/shots/accept-blind-party.png')
                if s['modal']:
                    page.click('#modal-primary'); page.wait_for_timeout(400); continue
                if s['choice']:
                    page.click('.choice-card >> nth=0'); page.wait_for_timeout(400); continue
                cv = s['canvas']
                page.touchscreen.tap(cv['x'] + cv['w'] * slots[cont_taps % len(slots)],
                                     cv['y'] + cv['h'] * 0.68)
                cont_taps += 1
                page.wait_for_timeout(1000)
            s = page.evaluate(SNAP)
            print(f'BLIND continue30s taps={cont_taps} coins={s["coins"]} goal={s["goalLabel"]} {s["goal"]} prog={s["goalProg"]}', flush=True)
            page.screenshot(path=f'{ROOT}/shots/accept-blind-continue.png')
            check('盲测 雇猫后下一目标可见', bool(s['goal']), s['goal'])
        check('盲测 派对如期触发', party_at is not None and party_at <= 150, f'party_at={party_at}')
        ctx.close()

        # ============ 目标梯子种子态三档(桌面) ============
        def seeded(js):
            c2 = browser.new_context(viewport={'width': 1280, 'height': 900})
            p = c2.new_page(); p.set_default_timeout(30000)
            p.on('pageerror', lambda e: errors.append(str(e)+' | '+(getattr(e,'stack',None) or '')[:400]))
            p.route('**/*', lambda r: r.abort() if 'supabase.co' in r.request.url else r.continue_())
            p.goto(URL + '?lang=zh'); p.wait_for_selector('#game canvas'); p.wait_for_timeout(900)
            p.add_init_script(f"""try {{ const k='cozy-cat-cafe-save-v1'; const raw=localStorage.getItem(k);
              if (raw && !sessionStorage.getItem('acc-seed')) {{ sessionStorage.setItem('acc-seed','1');
              const s=JSON.parse(raw); const st=JSON.parse(s.state); {js}
              s.state=JSON.stringify(st); s.savedAt=Date.now();
              localStorage.setItem(k, JSON.stringify(s)); }} }} catch(e) {{}}""")
            p.reload(); p.wait_for_selector('#game canvas'); p.wait_for_timeout(1100)
            return c2, p
        c2, p = seeded("st.totalClicks=30; st.allTimeLifetime=800; st.runLifetime=800; st.coins=50; st.stations.milkSaucer.owned=1; s.meta.storyShown=5;")
        g = p.evaluate("document.querySelector('#goal-title').textContent")
        check('梯子 买首站后直指雇猫(不绕意式)', '雇' in g and '120' in g, g); c2.close()
        c2, p = seeded("st.totalClicks=30; st.allTimeLifetime=800; st.runLifetime=800; st.coins=50; st.stations.milkSaucer.owned=1; st.stations.milkSaucer.manager=true; st.earlyPath='goldenClaw'; s.meta.storyShown=5;")
        g = p.evaluate("document.querySelector('#goal-title').textContent")
        check('梯子 雇猫后指第二站', '意式' in g or '100' in g, g); c2.close()
        c2, p = seeded("st.totalClicks=300; st.allTimeLifetime=90000; st.runLifetime=90000; st.coins=5000; st.stations.milkSaucer.owned=5; st.stations.milkSaucer.manager=true; st.stations.espresso.owned=3; st.earlyPath='goldenClaw'; s.meta.storyShown=5;")
        g = p.evaluate("document.querySelector('#goal-label').textContent + ' ' + document.querySelector('#goal-title').textContent")
        check('梯子 中期目标不回退首局', '1/6' not in g and '2/6' not in g and '3/6' not in g, g); c2.close()
        browser.close()
finally:
    srv.terminate()
print(f"\n=== {sum(1 for _, ok in results if ok)}/{len(results)} PASS === errors={errors[:5]} count={len(errors)}")
sys.exit(0 if all(ok for _, ok in results) and not errors else 1)
