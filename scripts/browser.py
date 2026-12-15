"""Start node backend/scripts/examples.mjs --test-server after building web. Requires Playwright."""
from playwright.sync_api import sync_playwright
import os,json
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.getenv("CHROME"))
 for w in (1440,390,320):
  t=b.new_page(viewport=dict(width=w,height=900))
  errors=[]
  t.on('pageerror',lambda e: errors.append(str(e)))
  t.set_default_timeout(45000)
  t.goto('http://127.0.0.1:8791')
  if w == 1440:
   t.get_by_text("Analyze $25k POPCAT",exact=False).first.click()
  else:
   t.get_by_text("POPCAT",exact=True).first.click()
   t.get_by_text("Find my hedge",exact=False).first.click()
  t.locator('.verdict').wait_for()
  assert t.evaluate("document.body.scrollWidth") <= w
  if w == 1440: assert t.locator("#amt").input_value()=="25000"
  assert t.locator(".provenance .plot").count()==1
  t.get_by_text("Review evidence",exact=True).click()
  print(w,'verdict',t.evaluate('document.body.scrollWidth'),flush=True)
  with t.expect_download() as d:
   t.get_by_text('Download evidence',exact=False).first.click()
  path=d.value.path()
  t.locator('input[type=file]').set_input_files(str(path))
  t.get_by_text('Hash intact',exact=False).wait_for()
  data=json.load(open(path))
  data['inputs']['now']+=1
  t.locator('input[type=file]').set_input_files(dict(name='changed.json',mimeType='application/json',buffer=json.dumps(data).encode()))
  t.get_by_text('Hash does not match',exact=False).wait_for()
  t.get_by_text('14 days ago',exact=True).click()
  t.get_by_text('Start paper session',exact=True).click()
  t.locator('.session').first.wait_for()
  t.locator('#amt').fill('20000')
  t.locator('.verdict').wait_for(state='detached')
  t.reload()
  t.locator('.session').first.wait_for()
  assert not errors,errors
  print('Evidence, tamper detection, session, invalidation and reload passed')
