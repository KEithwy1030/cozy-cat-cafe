#!/usr/bin/env python3
"""分享真闭环 mock 验收: share成功 / 取消 / 剪贴板(+防刷) / 只下载不发奖。
用法: npm run build 后 ~/workspace/weibo-pw/venv/bin/python share_loop_test.py"""
import subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = __file__.rsplit('/', 1)[0]
URL = 'http://127.0.0.1:8941/?demo=1&lang=zh'
results = []
def check(name, ok, detail=''):
    results.append(ok)
    print(('PASS' if ok else 'FAIL'), name, str(detail)[:140], flush=True)

srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8941', '-d', f'{ROOT}/dist'],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        def fresh(init):
            ctx = browser.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
            page = ctx.new_page(); page.set_default_timeout(90000)
            page.route('**/*', lambda r: r.abort() if 'supabase.co' in r.request.url else r.continue_())
            page.add_init_script(init)
            page.add_init_script("""window.__toasts=[];
              document.addEventListener('DOMContentLoaded',()=>{const el=document.getElementById('toast');
                new MutationObserver(()=>{if(el.textContent)window.__toasts.push(el.textContent)})
                  .observe(el,{childList:true,characterData:true,subtree:true});});""")
            page.goto(URL)
            page.wait_for_selector('#game canvas')
            page.wait_for_selector('#boost-instant', state='visible')
            page.wait_for_timeout(700)
            return ctx, page
        def preview(page, btn='#boost-instant'):
            page.click(btn)
            page.wait_for_selector('#modal-overlay.on')
            page.wait_for_selector('#modal-img', state='visible')
        def toast(page, needle):
            # toast 是队列, 成就等提示可能排前面: 等目标文案出现再读
            page.wait_for_function(
                "n => window.__toasts.some(t => t.includes(n))",
                arg=needle, timeout=30000)
            return page.evaluate("n => window.__toasts.find(t => t.includes(n))", needle)

        # ---- 路1: Web Share 成功(带卡文件)才发奖 ----
        ctx, page = fresh("""window.__share=[]; window.__clip=[];
          Object.defineProperty(navigator,'share',{configurable:true,value:async d=>{window.__share.push({files:(d.files||[]).length,size:d.files&&d.files[0]?d.files[0].size:0,type:d.files&&d.files[0]?d.files[0].type:'',text:d.text})}});
          Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>true});
          Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>window.__clip.push(t)}});""")
        preview(page)
        page.screenshot(path=f'{ROOT}/shots/share-preview.png')
        src = page.get_attribute('#modal-img', 'src')
        check('预览弹窗带分享卡图', src.startswith('data:image/') and len(src) > 20000, len(src))
        page.click('#modal-primary')
        t1 = toast(page, '🪙')
        share = page.evaluate('window.__share')
        check('share成功发奖(toast到账)', '🪙' in t1, t1)
        check('share带PNG卡文件', share and share[0]['files'] == 1 and share[0]['size'] > 20000 and share[0]['type'] == 'image/png', share)
        check('share成功不走剪贴板', page.evaluate('window.__clip.length') == 0)
        page.wait_for_timeout(600)
        btn = page.inner_text('#boost-instant')
        check('发奖后进冷却防连刷', '冷却' in btn, btn)
        ctx.close()

        # ---- 路2: 取消分享不发奖、不落剪贴板、可重试 ----
        ctx, page = fresh("""window.__share=0; window.__clip=[];
          Object.defineProperty(navigator,'share',{configurable:true,value:async()=>{window.__share++;throw new DOMException('cancel','AbortError')}});
          Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>true});
          Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>window.__clip.push(t)}});""")
        preview(page, '#boost-double')
        page.click('#modal-primary')
        t2 = toast(page, '取消')
        check('取消提示无奖励可重试', '取消' in t2 and '重试' in t2, t2)
        check('取消不偷偷复制', page.evaluate('window.__clip.length') == 0)
        page.wait_for_timeout(2600)
        preview(page, '#boost-double')  # 能再次打开预览 = 没进冷却/没发奖
        check('取消后可重试(预览再开)', True)
        page.keyboard.press('Escape'); page.wait_for_timeout(400)
        ctx.close()

        # ---- 路3: 无share走剪贴板: 先明确告知确认, 复制成功发奖, 账本防刷 ----
        ctx, page = fresh("""window.__clip=[];
          Object.defineProperty(navigator,'share',{configurable:true,value:undefined});
          Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>window.__clip.push(t)}});""")
        preview(page)
        page.click('#modal-primary')
        page.wait_for_selector('#modal-overlay.on')
        body = page.inner_text('#modal-body')
        check('剪贴板前明确告知上限/剩余', '每天最多 3 次' in body and '还剩 3 次' in body and '粘贴' in body, body[:80])
        check('确认前未复制未发奖', page.evaluate('window.__clip.length') == 0)
        page.screenshot(path=f'{ROOT}/shots/share-clipboard-confirm.png')
        page.click('#modal-primary')
        t3 = toast(page, '已复制')
        clip = page.evaluate('window.__clip')
        check('复制成功发奖+粘贴提示', '已复制' in t3 and '粘贴' in t3, t3)
        check('复制内容含文案+链接', clip and '暖心猫咖' in clip[0] and 'keithwy1030.github.io/cozy-cat-cafe' in clip[0], clip)
        led = page.evaluate("JSON.parse(localStorage.getItem('cozy-cat-cafe-share-reward-v1')||'{}')")
        check('防刷账本记账', led.get('clipboardCount') == 1, led)
        page.wait_for_timeout(5200)  # 等两条 toast 播完
        preview(page, '#boost-double')  # 另一奖励再走剪贴板: 30分钟冷却应挡住
        page.click('#modal-primary')
        t4 = toast(page, '上限')
        check('冷却内再复制被挡无奖励', '上限' in t4 and '没有奖励' in t4, t4)
        check('被挡时不复制', page.evaluate('window.__clip.length') == 1)
        ctx.close()

        # ---- 路4: 只下载卡不发奖、不进冷却 ----
        ctx, page = fresh("""Object.defineProperty(navigator,'share',{configurable:true,value:async()=>{}});
          Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>true});""")
        preview(page)
        with page.expect_download() as dl:
            page.click('#modal-secondary')
        dl.value.save_as(f'{ROOT}/shots/share-card.png')
        check('下载卡PNG', dl.value.suggested_filename.endswith('.png'), dl.value.suggested_filename)
        t5 = toast(page, '下载不算分享')
        check('下载明确不算分享不发奖', '下载不算分享' in t5, t5)
        page.wait_for_timeout(2600)
        preview(page)  # 还能开预览 = 没发奖没冷却
        check('下载后仍可分享得奖', True)
        ctx.close()
        browser.close()
finally:
    srv.terminate()
print(f'== {sum(results)}/{len(results)} PASS ==')
sys.exit(0 if all(results) else 1)
