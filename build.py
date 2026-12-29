"""Assemble index.html from src/. Head and body are taken from buildDoc() in src/app.js so both stay identical."""
import json, pathlib, re

root = pathlib.Path(__file__).parent
css = (root / "src/app.css").read_text()
code = (root / "src/app.js").read_text()
state = json.dumps(json.loads((root / "src/state.json").read_text())).replace("<", "\\u003c")
assert "</script" not in code and "</style" not in css

meta = re.search(r"'(<meta name=\"claude:search\".*?>)\\n'", code).group(1).replace("\\'", "'")
fonts = re.search(r"'(<link rel=\"stylesheet\".*?>)\\n'", code).group(1)
html = (
    '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Capacity board</title>\n'
    f'{meta}\n{fonts}\n'
    f'<style id="css">{css}</style>\n</head>\n<body>\n<div id="app"></div>\n<dialog id="dlg"></dialog>\n'
    f'<script type="application/json" id="state">{state}</script>\n<script id="code">{code}</script>\n</body>\n</html>\n'
)
(root / "index.html").write_text(html)
print(len(html), "bytes")
