from pathlib import Path
import re
root=Path('web/dist')
html=(root/'index.html').read_text()
js=next(root.glob('assets/index-*.js')).read_text().replace('</script','<\\/script')
css=next(root.glob('assets/index-*.css')).read_text()
html=re.sub('<script .*?</script>',lambda _: '<script type="module">location.hash="demo";'+js+'</script>',html)
html=re.sub('<link rel="stylesheet"[^>]*>',lambda _: '<style>'+css+'</style>',html)
Path('UNSHORTABLE-demo.html').write_text(html.replace('/favicon.svg','data:,'))
