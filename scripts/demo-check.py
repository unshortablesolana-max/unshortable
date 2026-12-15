from pathlib import Path
import os,subprocess,json
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.getenv('CHROME'))
    for width in [320,390,820,1440]:
        page=b.new_page(viewport={'width':width,'height':920})
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.set_default_timeout(45000)
        page.goto(Path('UNSHORTABLE-demo.html').resolve().as_uri())
        for n in range(4):
            page.locator('.impact').wait_for()
            assert page.evaluate('document.documentElement.scrollWidth')<=width
            assert page.get_by_text("Simulated data",exact=True).count()>=2
            if n==0:page.screenshot(path='/tmp/desk'+str(width)+'.png')
            if width==390:
                with page.expect_download() as dl:
                    page.get_by_text('Download simulated evidence',exact=True).click()
                path=dl.value.path()
                ev=json.loads(path.read_text())
                chosen=next((x['id'] for x in ev['outputs']['decisions'] if x['recommended']),None)
                assert chosen==['hedge',None,'sell_slow','sell_slow'][n]
                assert ev['inputs']['simulation']
                subprocess.run(['node','backend/scripts/verify-evidence.mjs',str(path)],check=True)
            if n<2:page.locator('.labactions button').first.click()
            if n==2:page.get_by_text('Tracks SOL',exact=True).click()
        page.locator('input[aria-label="Proxy return"]').press('End')
        page.get_by_text('Exit demo',exact=True).click()
        page.get_by_role('button',name='Try the $100k simulation').click()
        page.locator('.impact').wait_for()
        assert not errors,errors
        page.close()
        print('PASS demo',width,flush=True)
