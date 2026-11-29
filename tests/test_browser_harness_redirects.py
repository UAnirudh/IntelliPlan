"""The browser harnesses must hand POST redirects back to the browser.

Each verify script proxies Chromium into an in-process Flask test client. When
that client follows a redirect itself, the browser never sees the 3xx -- and a
redirect the route handler does answer can never be followed either, because
Playwright calls the handler only for the first URL of a redirect chain, so
Chromium resolves the fake host itself and fails with ERR_NAME_NOT_RESOLVED.

So the contract is: following is allowed for anything that is not a POST (the
handler has to answer a page), and a POST redirect becomes a navigation to the
app's own target. `follow_redirects=True` is the regression this checks for.
"""

from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CANDIDATES = sorted(ROOT.glob('scripts/*.py')) + sorted(ROOT.glob('tests/browser/*.py'))


def _browser_harnesses():
    for path in CANDIDATES:
        source = path.read_text(encoding='utf-8')
        if 'sync_playwright' in source:
            yield path, source


def _follow_redirects_values(source, path):
    tree = ast.parse(source, filename=str(path))
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            for keyword in node.keywords:
                if keyword.arg == 'follow_redirects':
                    yield keyword.value


def _skips_only_posts(value):
    """`not (req.method == 'POST')`, the one form a harness may pass."""
    if not (isinstance(value, ast.UnaryOp) and isinstance(value.op, ast.Not)):
        return False
    test = value.operand
    if not (isinstance(test, ast.Compare) and len(test.ops) == 1):
        return False
    if not isinstance(test.ops[0], ast.Eq):
        return False
    compared = test.comparators[0]
    return isinstance(compared, ast.Constant) and compared.value == 'POST'


def test_every_browser_harness_leaves_post_redirects_to_the_browser():
    checked = 0
    offenders = []
    for path, source in _browser_harnesses():
        for value in _follow_redirects_values(source, path):
            checked += 1
            if not _skips_only_posts(value):
                where = path.relative_to(ROOT).as_posix()
                offenders.append(f'{where}:{value.lineno} uses {ast.unparse(value)}')
    assert not offenders, (
        'a harness that follows a redirect itself hides it from the browser '
        '(ERR_NAME_NOT_RESOLVED on the mock host): ' + '; '.join(offenders))
    # A guard that scans nothing passes for the wrong reason if the lookup above
    # ever stops matching the scripts.
    assert checked, 'no browser harness passed follow_redirects; this guard is scanning nothing'
