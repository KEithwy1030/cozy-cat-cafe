#!/usr/bin/env python3
"""决策卡密度盲测: 手机 390x844 中文新档真点 5 分钟(vite dev, 不 build)。
打法同 blind_midlate.py(跟目标条/买最便宜/雇得起就雇/读卡3秒选第一张),
窗口内不点抉择/每日药丸, 只记录药丸出现; 300 秒后真点药丸验能开卡。
记录每张自动弹卡时点(dataset.openedAt/auto/cardTitle)、弹窗、派对、报错。
用法: ~/workspace/weibo-pw/venv/bin/python density_blind.py [秒数=300]"""
import json, os, re, subprocess, sys, time, urllib.request
# /tmp 可能被其他任务占满(实测 512M tmpfs 100%), Playwright profile 走项目内临时目录
os.environ.setdefault('TMPDIR', os.path.join(os.path.dirname(os.path.abspath(__file__)), '.tmp-density'))
os.makedirs(os.environ['TMPDIR'], exist_ok=True)
from playwright.sync_api import sync_playwright

ROOT = __file__.rsplit('/', 1)[0]
URL = 'http://127.0.0.1:8957/'
DUR = int(sys.argv[1]) if len(sys.argv) > 1 else 300
errors = []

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
  const pill = q('#dilemma-pill');
  const pillVis = !!pill && pill.style.display !== 'none'
    && pill.getBoundingClientRect().width > 0;
  const co = q('#choice-overlay');
  return {
    coins: q('#coins')?.textContent || '', rate: q('#rate')?.textContent || '',
    goal: q('#goal-title')?.textContent || '', goalLabel: q('#goal-label')?.textContent || '',
    modal: !!q('#modal-overlay.on'), modalTitle: q('#modal-title')?.textContent || '',
    choice: !!q('#choice-overlay.on'),
    choiceTitle: q('#choice-title')?.textContent || '',
    choiceAuto: co?.dataset.auto || '', choiceOpenedAt: Number(co?.dataset.openedAt || 0),
    choiceCards: Array.from(document.querySelectorAll('.choice-card h3')).map(e => e.textContent),
    pillVis, pillText: pillVis ? pill.textContent : '',
    party: q('#event-timer')?.textContent || '',
    banner: q('#banner')?.textContent || '', stations,
    canvas: (() => { const r = q('#game canvas')?.getBoundingClientRect();
      return r ? {x:r.x,y:r.y,w:r.width,h:r.height} : null; })(),
  };
}"""

def cost_of(btn_txt):
    ms = re.findall(r'([\d.,]+)\s*([KMBTQa]*)', btn_txt or '')
    if not ms: return None
    v, suf = ms[0]
    try: return float(v.replace(',', '')) * {'':1,'K':1e3,'M':1e6,'B':1e9,'T':1e12,'Qa':1e15}.get(suf, 1)
    except ValueError: return None

srv = subprocess.Popen(['./node_modules/.bin/vite', '--port', '8957', '--strictPort',
                        '--host', '127.0.0.1'], cwd=ROOT,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(60):
        try:
            urllib.request.urlopen(URL, timeout=2); break
        except Exception:
            time.sleep(0.5)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--disable-dev-shm-usage', '--mute-audio', '--disable-gpu'])
        # 预热 vite dev 转换缓存(冷启动 ready 15s 会污染 75 秒时点口径);
        # 预热用独立 context, 盲测仍是全新存档。
        warm = browser.new_context(viewport={'width': 390, 'height': 844})
        wp = warm.new_page()
        wp.goto(URL + '?lang=zh'); wp.wait_for_selector('#game canvas')
        wp.wait_for_function("document.querySelector('#goal-title')?.textContent.length > 0")
        warm.close()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844},
                                  is_mobile=True, has_touch=True)
        page = ctx.new_page(); page.set_default_timeout(30000)
        page.on('console', lambda m: errors.append(m.text)
                if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/*', lambda r: r.abort() if 'supabase.co' in r.request.url else r.continue_())
        t_nav = time.time()
        page.goto(URL + '?lang=zh')
        page.wait_for_function("document.querySelector('#goal-title')?.textContent.length > 0")
        t0 = time.time(); t0_ms = t0 * 1000  # 首屏目标可见=开局口径
        page.wait_for_selector('#game canvas')
        s = page.evaluate(SNAP)
        print(f"BLIND ready_s={time.time()-t_nav:.1f} goal_at={t0-t_nav:.1f} goal={s['goalLabel']} {s['goal']}", flush=True)

        slots = [0.77, 0.63, 0.49, 0.35, 0.21]
        taps = buys = hires = 0
        cards, modals, pill_events, parties = [], [], [], []
        seen_opened = set()
        prev = {'modal': False, 'pill': False, 'party': False}
        hire_at = first_buy = None
        last_status = 0

        def observe(s, phase='blind'):
            el = time.time() - t0
            if s['choice'] and s['choiceOpenedAt'] and s['choiceOpenedAt'] not in seen_opened:
                seen_opened.add(s['choiceOpenedAt'])
                rec = dict(t=round((s['choiceOpenedAt'] - t0_ms) / 1000, 1),
                           auto=s['choiceAuto'], title=s['choiceTitle'],
                           cards=s['choiceCards'], party=s['party'], phase=phase)
                cards.append(rec)
                print(f"CARD t={rec['t']}s auto={rec['auto']} title={rec['title']} "
                      f"cards={rec['cards']} party_pill={rec['party']}", flush=True)
            if s['modal'] and not prev['modal']:
                modals.append(dict(t=round(el, 1), title=s['modalTitle'], phase=phase))
                print(f"MODAL t={el:.0f}s {s['modalTitle']}", flush=True)
            prev['modal'] = s['modal']
            if s['pillVis'] != prev['pill']:
                pill_events.append(dict(t=round(el, 1), vis=s['pillVis'], text=s['pillText']))
                print(f"PILL t={el:.0f}s vis={s['pillVis']} text={s['pillText']}", flush=True)
            prev['pill'] = s['pillVis']
            party_now = '派对中' in s['party'] or '猫咪派对！' in s['banner']
            if party_now != prev['party']:
                parties.append(dict(t=round(el, 1), on=party_now, text=s['party']))
                print(f"PARTY t={el:.0f}s on={party_now} {s['party']}", flush=True)
            prev['party'] = party_now

        while time.time() - t0 < DUR:
            el = time.time() - t0
            c = num(s['coins'])
            if el - last_status >= 30:
                last_status = el
                print(f"STATUS t={el:.0f}s coins={s['coins']} rate={s['rate']} "
                      f"goal={s['goal']} buys={buys} hires={hires} taps={taps}", flush=True)
            observe(s)
            if s['modal']:
                page.wait_for_timeout(2000); page.click('#modal-primary')
                page.wait_for_timeout(600); s = page.evaluate(SNAP); observe(s); continue
            if s['choice']:
                page.wait_for_timeout(3000)  # 陌生人读卡
                page.click('.choice-card >> nth=0'); page.wait_for_timeout(700)
                s = page.evaluate(SNAP); observe(s); continue
            goal_hire = '雇' in s['goal']
            hire_opts = [(cost_of(st['hire']), i) for i, st in enumerate(s['stations'])
                         if cost_of(st['hire']) and 'is-disabled' not in st['hireCls']
                         and c >= cost_of(st['hire'])]
            buy_opts = [(cost_of(st['buy']), i) for i, st in enumerate(s['stations'])
                        if cost_of(st['buy']) and 'is-disabled' not in st['buyCls']
                        and c >= cost_of(st['buy'])]
            acted = False
            if hire_opts and (goal_hire or hires >= 1):
                cost, i = min(hire_opts)
                if hires == 0 or c >= cost * 1.2:
                    try: page.click(f'.station >> nth={i} >> .hire-btn', timeout=4000)
                    except Exception:
                        s = page.evaluate(SNAP); observe(s); continue
                    page.wait_for_timeout(900); hires += 1; acted = True
                    if hire_at is None: hire_at = round(time.time() - t0, 1)
                    print(f"HIRE t={time.time()-t0:.0f}s station{i} cost={cost:.0f}", flush=True)
                    s = page.evaluate(SNAP); observe(s); continue
            if buy_opts and not goal_hire:
                cost, i = min(buy_opts)
                if buys == 0 or c >= cost * 1.5:
                    try: page.click(f'.station >> nth={i} >> .buy-btn', timeout=4000)
                    except Exception:
                        s = page.evaluate(SNAP); observe(s); continue
                    page.wait_for_timeout(600); buys += 1; acted = True
                    if first_buy is None: first_buy = round(time.time() - t0, 1)
                    s = page.evaluate(SNAP); observe(s); continue
            if acted:
                s = page.evaluate(SNAP); continue
            cv = s['canvas']
            for _ in range(4):
                page.touchscreen.tap(cv['x'] + cv['w'] * slots[taps % len(slots)],
                                     cv['y'] + cv['h'] * 0.68)
                taps += 1; page.wait_for_timeout(350)
            s = page.evaluate(SNAP)

        observe(s)
        auto_cards = [x for x in cards if x['auto'] == '1' and x['t'] <= DUR]
        gaps = [round(auto_cards[i+1]['t'] - auto_cards[i]['t'], 1)
                for i in range(len(auto_cards) - 1)]
        print(f"WINDOW taps={taps} buys={buys} hires={hires} first_buy={first_buy} hire_at={hire_at} "
              f"coins={s['coins']} rate={s['rate']} goal={s['goalLabel']} {s['goal']}", flush=True)
        print(f"AUTO_CARDS n={len(auto_cards)} gaps={gaps} "
              f"{json.dumps(auto_cards, ensure_ascii=False)}", flush=True)
        print(f"MODALS {json.dumps(modals, ensure_ascii=False)}", flush=True)
        print(f"PILL_EVENTS {json.dumps(pill_events, ensure_ascii=False)}", flush=True)
        print(f"PARTIES {json.dumps(parties, ensure_ascii=False)}", flush=True)
        page.screenshot(path=f'{ROOT}/shots/density-blind-300s.png')

        # ---- 窗口外: 真点药丸验能开卡(等药丸出现, 最多 100 秒) ----
        pill_proof = None
        deadline = time.time() + 100
        while time.time() < deadline:
            s = page.evaluate(SNAP); observe(s, phase='post')
            if s['modal']:
                page.click('#modal-primary'); page.wait_for_timeout(500); continue
            if s['choice']:
                page.wait_for_timeout(1000); page.click('.choice-card >> nth=0')
                page.wait_for_timeout(700); continue
            if s['pillVis']:
                page.screenshot(path=f'{ROOT}/shots/density-blind-pill.png')
                txt = s['pillText']; t_click = round(time.time() - t0, 1)
                page.click('#dilemma-pill', timeout=5000)
                page.wait_for_timeout(2500)
                s2 = page.evaluate(SNAP); observe(s2, phase='post')
                pill_proof = dict(t_click=t_click, pill_text=txt,
                                  opened=s2['choice'], title=s2['choiceTitle'],
                                  auto=s2['choiceAuto'], cards=s2['choiceCards'])
                print(f"PILL_PROOF {json.dumps(pill_proof, ensure_ascii=False)}", flush=True)
                if s2['choice']:
                    page.screenshot(path=f'{ROOT}/shots/density-blind-pill-open.png')
                    page.click('.choice-card >> nth=0'); page.wait_for_timeout(700)
                break
            cv = s['canvas']
            for _ in range(4):
                page.touchscreen.tap(cv['x'] + cv['w'] * slots[taps % len(slots)],
                                     cv['y'] + cv['h'] * 0.68)
                taps += 1; page.wait_for_timeout(350)
        if pill_proof is None:
            print("PILL_PROOF none (100s 内药丸未出现)", flush=True)
        state = page.evaluate("""() => { try {
          const raw = localStorage.getItem('cozy-cat-cafe-save-v1');
          const st = JSON.parse(JSON.parse(raw).state);
          return {timeSec: Math.round(st.timeSec), earlyPath: st.earlyPath,
            catTrait: st.catTrait, miniSpecs: st.miniSpecs,
            owned: Object.fromEntries(Object.entries(st.stations).map(([k,v])=>[k,v.owned])),
            specs: st.specs, pendingDilemma: st.pendingDilemma?.id || null};
        } catch(e) { return {err: String(e)}; } }""")
        print(f"STATE {json.dumps(state, ensure_ascii=False)}", flush=True)
        print(f"ERRORS n={len(errors)} {errors[:5]}", flush=True)
        ok = (len(auto_cards) <= 4 and pill_proof and pill_proof['opened']
              and not errors
              and (not auto_cards or auto_cards[0]['t'] >= 74)
              and all(g >= 39.5 for g in gaps))
        print(f"=== density {'PASS' if ok else 'FAIL'} auto={len(auto_cards)} "
              f"errors={len(errors)} ===", flush=True)
        ctx.close(); browser.close()
        sys.exit(0 if ok else 1)
finally:
    srv.terminate()
