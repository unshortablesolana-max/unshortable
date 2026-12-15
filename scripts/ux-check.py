"""Run after building web with the local --test-server. Uses synthetic providers only."""
import os
from playwright.sync_api import sync_playwright,expect

with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.getenv('CHROME'))
    for w in (320,390,820,1440):
        t=b.new_page(viewport={'width':w,'height':850},reduced_motion='reduce',has_touch=True)
        errors=[]
        t.on('pageerror',lambda e:errors.append(str(e)))
        t.set_default_timeout(6000)
        t.goto('http://127.0.0.1:8791')
        def fits():
            assert t.evaluate('document.documentElement.scrollWidth')<=w,w
        def button(name):
            return t.get_by_role('button',name=name,exact=True)
        t.locator('#tok').wait_for()
        fits()
        expect(t.locator('.insight')).to_contain_text('78.1%')
        button('Link breaks').tap()
        expect(t.locator('.insight')).to_contain_text('SOL hedge rejected')
        expect(t.locator('.insight')).to_contain_text('10.0%')
        plot=t.locator('.preview svg')
        plot.press('Home')
        expect(plot).to_have_attribute('aria-valuenow','0')
        plot.press('ArrowRight')
        expect(plot).to_have_attribute('aria-valuenow','1')
        t.locator('.connect>.btn').tap()
        expect(t.locator('.menu')).to_be_visible()
        t.keyboard.press('Escape')
        expect(t.locator('.menu')).to_be_hidden()
        t.locator('.skip').tap()
        button('POPCAT').tap()
        t.route('**/api/search?*',lambda route:route.fulfill(json={'results':[dict(mint='7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',symbol='TST',name='Test token',image=None,liquidityUsd=50000)]}))
        tok=t.locator('#tok')
        expect(tok).to_have_value('POPCAT')
        tok.fill('test')
        expect(t.get_by_role('option')).to_be_visible()
        expect(tok).to_have_value('test')
        if w==390:
            t.get_by_role('option').tap()
        else:
            tok.press('ArrowDown')
            tok.press('Enter')
        expect(tok).to_have_value('TST')
        t.locator('#amt').fill('0')
        expect(t.locator('.ask .btn')).to_be_disabled()
        t.locator('#amt').fill('25000')
        t.locator('.describe').tap()
        expect(t.locator('#nl')).to_be_visible()
        expect(t.locator('#limit0')).to_be_visible()
        t.locator('details.adv summary').tap()
        fits()
        t.locator('.rerun').tap()
        t.locator('.verdict').wait_for()
        fits()
        for name,target in [('Strategies','strategies'),('Exit curve','exitcurve'),('Evidence','proof'),('Paper session','monitor'),('Verdict','summary')]:
            button(name).tap()
            assert t.evaluate('document.activeElement.id')==target
            fits()
        button('Edit position').tap()
        t.locator('#amt').fill('5')
        expect(t.locator('.verdict')).to_have_count(0)
        t.get_by_text('Try the $100k simulation',exact=False).first.tap()
        t.locator('.stage button').nth(1).tap()
        expect(t.locator('.readout')).to_contain_text('No protection passes')
        t.locator('.stage button').nth(2).tap()
        expect(t.locator('.readout')).to_contain_text('Sell over 20 days')
        t.locator('.stage button').first.tap()
        t.locator('.labactions button').nth(1).tap()
        t.locator('.stressTools button').nth(1).tap()
        expect(t.locator('.shock')).to_contain_text('The short adds $14,591')
        fits()
        assert not errors,errors
        t.close()
        print('PASS controls, chart, form, navigation, guided scenarios, stress and width',w,flush=True)
