#!/usr/bin/env python3
"""陌生人盲测行为: 手机 390x844 中文新档真点 5 分钟(墙钟), 不读说明。
陌生人规则(只看屏幕): 跟目标条走; 点排队顾客赚钱; 目标说雇就攒钱雇,
否则买得起最便宜的站点/雇得起的猫就点; 弹窗先读 2-3 秒再点主按钮,
抉择卡读全文选第一张(记录原文判是否看得懂)。记录卡点: 目标变化、
弹窗原文、长时间买不起、点按无进账、提示叠层。截图 shots/blind-midlate-*.png。
用法: npm run build 后 ~/workspace/weibo-pw/venv/bin/python blind_midlate.py [秒数=300]"""
import json, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = __file__.rsplit('/', 1)[0]
URL = 'http://127.0.0.1:8953/'
DUR = int(sys.argv[1]) if len(sys.argv) > 1 else 300
errors, events = [], []

def num(txt):
    m = re.search(r'([\d.]+)\s*([KMBTQa]*)', (txt or '').replace(',', ''))
    if not m: return 0.0
    return float(m.group(1)) * {'':1,'K':1e3,'M':1e6,'B':1e9,'T':1e12,'Qa':1e15}.get(m.group(2), 1)

SNAP = """() => {
  const q = s => document.querySelector(s);
  const stations = Array.from(document.querySelectorAll('.station')).map(st => ({
    meta: st.querySelector('.s-meta')?.textContent || '',
    buy: st.querySelector('.buy-btn')?.textContent || '',
    buyCls: st.querySelector('.buy-btn')?.className || '',
    hire: st.querySelector('.hire-btn')?.textContent || '',
    hireCls: st.querySelector('.hire-btn')?.className || '',
  }));
  return {
    coins: q('#coins')?.textContent || '', rate: q('#rate')?.textContent || '',
    stars: q('#stars')?.textContent || '',
    goal: q('#goal-title')?.textContent || '', goalLabel: q('#goal-label')?.textContent || '',
    goalProg: q('#goal-progress')?.textContent || '',
    hint: q('#tutorial-bubble')?.textContent || '',
    modal: !!q('#modal-overlay.on'), choice: !!q('#choice-overlay.on'),
    modalTitle: q('#modal-title')?.textContent || '', modalBody: q('#modal-body')?.textContent || '',
    modalPrimary: q('#modal-primary')?.textContent || '',
    choiceTitle: q('#choice-title')?.textContent || '', choiceBody: q('#choice-body')?.textContent || '',
    choiceCards: Array.from(document.querySelectorAll('.choice-card')).map(e=>e.innerText.replace(/\\n/g,' | ')),
    banner: q('#banner')?.textContent || '', toast: q('#toast')?.textContent || '',
    party: q('#event-timer')?.textContent || '', stations,
    canvas: (() => { const r = q('#game canvas')?.getBoundingClientRect();
      return r ? {x:r.x,y:r.y,w:r.width,h:r.height} : null; })(),
  };
}"""

def cost_of(btn_txt):
    # 按钮文案形如 "买 15" / "雇猫 120" / "15 🪙": 取最后一个数字
    # 新版按钮: "🪙 15 还差5" 首个数字=价格, 末个=差额(误读曾把盲测卡死在 disabled 按钮)
    ms = re.findall(r'([\d.,]+)\s*([KMBTQa]*)', btn_txt or '')
    if not ms: return None
    v, suf = ms[0]
    try: return float(v.replace(',', '')) * {'':1,'K':1e3,'M':1e6,'B':1e9,'T':1e12,'Qa':1e15}.get(suf, 1)
    except ValueError: return None

srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8953', '-d', f'{ROOT}/dist'],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--disable-dev-shm-usage', '--mute-audio'])
        ctx = browser.new_context(viewport={'width': 390, 'height': 844},
                                  is_mobile=True, has_touch=True)
        page = ctx.new_page(); page.set_default_timeout(30000)
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/*', lambda r: r.abort() if 'supabase.co' in r.request.url else r.continue_())
        t_nav = time.time()
        page.goto(URL + '?lang=zh')
        page.wait_for_selector('#game canvas')
        page.wait_for_function("document.querySelector('#goal-title')?.textContent.length > 0")
        s = page.evaluate(SNAP)
        print(f"BLIND ready_s={time.time()-t_nav:.1f} goal={s['goalLabel']} {s['goal']} hint={s['hint']}", flush=True)
        page.screenshot(path=f'{ROOT}/shots/blind-midlate-00-first.png')

        t0 = time.time()
        slots = [0.77, 0.63, 0.49, 0.35, 0.21]
        taps = buys = hires = 0
        goals, popups, choices, banners = [], [], [], []
        first_coin = first_buy = hire_at = party_at = None
        last_coin_change, last_coins = t0, 0.0
        stuck_notes, shot_n = [], 1
        prev_modal = prev_choice = False
        while time.time() - t0 < DUR:
            el = time.time() - t0
            c = num(s['coins'])
            if s['goal'] and (not goals or goals[-1][1] != s['goal']):
                goals.append((round(el), s['goal']))
                print(f"BLIND t={el:.0f}s goal -> {s['goalLabel']} {s['goal']} prog={s['goalProg']} coins={c:.0f} rate={s['rate']}", flush=True)
            if c != last_coins:
                last_coins, last_coin_change = c, time.time()
                if first_coin is None and c > 0: first_coin = el
            elif time.time() - last_coin_change > 25:
                note = f"t={el:.0f}s 金币25秒没涨 coins={c:.0f} goal={s['goal']}"
                if not stuck_notes or stuck_notes[-1] != note:
                    stuck_notes.append(note); print('BLIND STUCK', note, flush=True)
                last_coin_change = time.time()
            if party_at is None and '派对' in s['party'] and '后' not in s['party']:
                party_at = el
                print(f"BLIND t={el:.0f}s PARTY {s['party']}", flush=True)
                page.screenshot(path=f'{ROOT}/shots/blind-midlate-party.png')
            if s['banner'] and (not banners or banners[-1][1] != s['banner']):
                banners.append((round(el), s['banner'][:80]))
            if s['modal'] and not prev_modal:
                popups.append((round(el), s['modalTitle'], s['modalBody'][:160], s['modalPrimary']))
                print(f"BLIND t={el:.0f}s MODAL {s['modalTitle']} | {s['modalBody'][:160]} | btn={s['modalPrimary']}", flush=True)
                page.screenshot(path=f'{ROOT}/shots/blind-midlate-modal-{len(popups)}.png')
                page.wait_for_timeout(2000)  # 陌生人读弹窗
                page.click('#modal-primary'); page.wait_for_timeout(600)
                s = page.evaluate(SNAP); prev_modal = s['modal']; continue
            if s['choice'] and not prev_choice:
                choices.append((round(el), s['choiceTitle'], s['choiceBody'][:160], s['choiceCards']))
                print(f"BLIND t={el:.0f}s CHOICE {s['choiceTitle']} | {s['choiceBody'][:160]} | cards={json.dumps(s['choiceCards'], ensure_ascii=False)}", flush=True)
                page.screenshot(path=f'{ROOT}/shots/blind-midlate-choice-{len(choices)}.png')
                page.wait_for_timeout(3000)  # 陌生人读抉择卡
                page.click('.choice-card >> nth=0'); page.wait_for_timeout(700)
                s = page.evaluate(SNAP); prev_choice = s['choice']; continue
            prev_modal, prev_choice = s['modal'], s['choice']

            # 陌生人决策: 目标说雇 -> 只攒雇猫钱; 否则买得起就买最便宜的/雇得起就雇
            acted = False
            goal_hire = '雇' in s['goal']
            # 先雇: 任一站 hire 买得起且(目标指雇 或 已有自动收入基础) -> 雇最便宜的
            hire_opts = [(cost_of(st['hire']), i) for i, st in enumerate(s['stations'])
                         if cost_of(st['hire']) and 'is-disabled' not in st['hireCls'] and c >= cost_of(st['hire'])]
            buy_opts = [(cost_of(st['buy']), i) for i, st in enumerate(s['stations'])
                        if cost_of(st['buy']) and 'is-disabled' not in st['buyCls'] and c >= cost_of(st['buy'])]
            if hire_opts and (goal_hire or hires >= 1):
                cost, i = min(hire_opts)
                # 雇第二只前留一点周转, 首雇不留
                if hires == 0 or c >= cost * 1.2:
                    try:
                        page.click(f'.station >> nth={i} >> .hire-btn', timeout=4000)
                    except Exception:
                        print(f'BLIND t={el:.0f}s hire click blocked (popup race), re-snapshot', flush=True)
                        s = page.evaluate(SNAP); continue
                    page.wait_for_timeout(900)
                    hires += 1; acted = True
                    if hire_at is None: hire_at = time.time() - t0
                    s2 = page.evaluate(SNAP)
                    print(f"BLIND t={el:.0f}s HIRE station{i} cost={cost:.0f} coins={s2['coins']} rate={s2['rate']} banner={s2['banner'][:60]} toast={s2['toast'][:60]}", flush=True)
                    page.screenshot(path=f'{ROOT}/shots/blind-midlate-hire{hires}.png')
                    s = s2; continue
            if buy_opts and not goal_hire:
                cost, i = min(buy_opts)
                # 陌生人攒劲: 买完别清零到没法动, 首站例外
                if buys == 0 or c >= cost * 1.5:
                    try:
                        page.click(f'.station >> nth={i} >> .buy-btn', timeout=4000)
                    except Exception:
                        print(f'BLIND t={el:.0f}s buy click blocked (popup race), re-snapshot', flush=True)
                        s = page.evaluate(SNAP); continue
                    page.wait_for_timeout(600)
                    buys += 1; acted = True
                    if first_buy is None: first_buy = time.time() - t0
                    s2 = page.evaluate(SNAP)
                    print(f"BLIND t={el:.0f}s BUY station{i} cost={cost:.0f} coins={s2['coins']} meta={s2['stations'][i]['meta']}", flush=True)
                    s = s2; continue
            if acted:
                s = page.evaluate(SNAP); continue
            # 点顾客: 4 下一采样, 约 0.8 点/秒
            cv = s['canvas']
            for _ in range(4):
                page.touchscreen.tap(cv['x'] + cv['w'] * slots[taps % len(slots)],
                                     cv['y'] + cv['h'] * 0.68)
                taps += 1
                page.wait_for_timeout(350)
            s = page.evaluate(SNAP)
            if int(el) // 60 >= shot_n and el > 55:
                page.screenshot(path=f'{ROOT}/shots/blind-midlate-{shot_n}min.png'); shot_n += 1

        s = page.evaluate(SNAP)
        page.screenshot(path=f'{ROOT}/shots/blind-midlate-final.png')
        summary = dict(dur=DUR, taps=taps, buys=buys, hires=hires, first_coin=first_coin,
                       first_buy=first_buy, hire_at=hire_at, party_at=party_at,
                       coins=s['coins'], rate=s['rate'], goal=f"{s['goalLabel']} {s['goal']}",
                       goals=goals, popups=len(popups), choices=len(choices),
                       banners=banners[:10], stuck=stuck_notes, errors=errors[:5])
        print('BLIND SUMMARY', json.dumps(summary, ensure_ascii=False), flush=True)
        print('BLIND POPUPS', json.dumps(popups, ensure_ascii=False), flush=True)
        print('BLIND CHOICES', json.dumps(choices, ensure_ascii=False), flush=True)
        ok = hire_at is not None and not errors
        print(f"=== blind {'PASS' if ok else 'FAIL'} hire_at={hire_at} errors={len(errors)} ===")
        ctx.close(); browser.close()
        sys.exit(0 if ok else 1)
finally:
    srv.terminate()
