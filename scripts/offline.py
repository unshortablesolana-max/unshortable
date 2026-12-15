from pathlib import Path
from base64 import b64encode
import re
root=Path('web/dist')
html=(root/'index.html').read_text()
js=next(root.glob('assets/index-*.js')).read_text().replace('</script','<\\/script')
css=next(root.glob('assets/index-*.css')).read_text()
html=re.sub('<script .*?</script>',lambda _: '<script type="module">location.hash="demo";'+js+'</script>',html)
html=re.sub('<link rel="stylesheet"[^>]*>',lambda _: '<style>'+css+'</style>',html)
for name in ('favicon.png', 'apple-touch-icon.png', 'logo.png'):
    image = b64encode((root / name).read_bytes()).decode('ascii')
    html = html.replace('/' + name, 'data:image/png;base64,' + image)
Path('UNSHORTABLE-demo.html').write_text(html, encoding='utf-8')
