"""Requires the same local fixture server as browser.py. All intercepted data are synthetic."""
import os
from playwright.sync_api import sync_playwright,expect

with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.getenv('CHROME'))
    for width in (320,390,820,1440):
        t=b.new_page(viewport={'width':width,'height':880}, reduced_motion='reduce')
        t.set_default_timeout(8000)
        errors=[]
        t.on('pageerror',lambda e:errors.append(str(e)))
        def config(route):
            r=route.fetch()
            route.fulfill(response=r,json={**r.json(),'swap':{'provider':'jupiter','network':'mainnet'}})
        def partial(route):
            r=route.fetch()
            data=r.json()
            data['exit']['curve'][0]={'fraction':.1,'error':'QUOTE_RATE','message':'Jupiter rate limit reached.'}
            route.fulfill(response=r,json=data)
        t.route('**/api/config',config)
        t.route('**/api/analyze',partial)
        t.goto('http://127.0.0.1:8791/')
        t.locator('.fast').click()
        expect(t.locator('#exitcurve h2')).to_have_text('3 of 4 exit quotes available')
        expect(t.locator('#exitcurve')).to_contain_text('Jupiter rate limit reached')
        expect(t.locator('.sizes strong').first).to_have_text('Unavailable')
        expect(t.locator('#exitcurve polyline')).to_have_count(0)
        expect(t.locator('#summary')).not_to_contain_text('Real transaction')
        assert t.evaluate('document.documentElement.scrollWidth')<=width
        t.unroute('**/api/analyze')
        t.get_by_text('Refresh analysis',exact=True).click()
        expect(t.locator('#exitcurve h2')).to_have_text('4 of 4 exit quotes available')
        assert t.evaluate('document.documentElement.scrollWidth')<=width
        assert not errors,errors
        print('PASS partial quotes, recovery, responsive layout',width)
        t.close()
