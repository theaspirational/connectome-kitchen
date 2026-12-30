#!/usr/bin/env python3
"""Writes dist/ for Windows: the files of this folder, and install.ps1 with their hashes. usage: python3 seal.py <version> <address> <out>"""
import hashlib, pathlib, shutil, sys
version, address, out = sys.argv[1], sys.argv[2].rstrip('/'), pathlib.Path(sys.argv[3])
here = pathlib.Path(__file__).resolve().parent
RUNTIME = 'https://files.pythonhosted.org/packages/98/33/be9ef68901200813fc174a06758b4ae48ca4eb58fa783280dd879d5fd048/msvc_runtime-14.51.36231-cp312-cp312-win_amd64.whl'
names = ['connectome.mjs', 'powershell-server.mjs', 'app/package.json', 'app/bun.lock', 'codex/package.json', 'codex/bun.lock']
rows = []
for name in names:
    data = (here / name).read_bytes(); (out / name).parent.mkdir(parents=True, exist_ok=True); (out / name).write_bytes(data)
    rows.append(f"    '{name}' = '{hashlib.sha256(data).hexdigest()}'")
text = (here / 'install.ps1').read_text()
for mark, value in {'@VERSION@': version, '@FROM@': address, '@FILES@': '\n'.join(rows), '@RUNTIME_URL@': RUNTIME}.items():
    assert text.count(mark) == 1, mark
    text = text.replace(mark, value)
assert text.isascii() and '@' + 'RUNTIME' not in text
(out / 'install.ps1').write_text(text)
