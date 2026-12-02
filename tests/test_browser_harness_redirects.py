"""The browser harnesses must hand POST redirects back to the browser.

Each verify script proxies Chromium into an in-process Flask test client. When
that client follows a redirect itself the browser never sees the 3xx -- and a
redirect the route handler does answer can never be followed either, because
Playwright calls the handler only for the first URL of a redirect chain, so
Chromium resolves the fake host itself and fails with ERR_NAME_NOT_RESOLVED.

So the contract is a navigation for POSTs and following for everything else:
`follow_redirects=not (req.method == 'POST')`, or its mirror
`follow_redirects=req.method != 'POST'`. Every value a file can hand the
option is checked, not just a keyword argument: a dict literal (including
`**{...}`), an `options['follow_redirects'] = ...` store or a wrapper
parameter hides the same regression.
"""

from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CANDIDATES = sorted(ROOT.glob('scripts/*.py')) + sorted(ROOT.glob('tests/browser/*.py'))
OPTION = 'follow_redirects'


def _browser_harnesses():
    """The candidate scripts that mention the option, with their source.

    The gate is the option's name, not `sync_playwright`: a harness may keep
    the test client behind a helper with no Playwright import of its own.
    """
    for path in CANDIDATES:
        source = path.read_text(encoding='utf-8')
        if OPTION in source:
            yield path, source


def _is_post_constant(node):
    return isinstance(node, ast.Constant) and node.value == 'POST'


def _is_method_attr(node):
    return (isinstance(node, ast.Attribute) and node.attr == 'method'
            and isinstance(node.value, ast.Name))


def _post_comparison(node):
    """`<x>.method == 'POST'` or `'POST' == <x>.method`, in either order."""
    if not (isinstance(node, ast.Compare) and len(node.ops) == 1
            and len(node.comparators) == 1):
        return None
    operator = node.ops[0]
    if not isinstance(operator, (ast.Eq, ast.NotEq)):
        return None
    left, right = node.left, node.comparators[0]
    if ((_is_method_attr(left) and _is_post_constant(right))
            or (_is_method_attr(right) and _is_post_constant(left))):
        return operator
    return None


def _skips_only_posts(value):
    """`not (req.method == 'POST')` or its equivalent `req.method != 'POST'`."""
    if isinstance(value, ast.UnaryOp) and isinstance(value.op, ast.Not):
        return isinstance(_post_comparison(value.operand), ast.Eq)
    return isinstance(_post_comparison(value), ast.NotEq)


def _is_option_key(node):
    # None is an unpacked `**{...}` key, so it never matches.
    return isinstance(node, ast.Constant) and node.value == OPTION


def _follow_redirects_values(source, path):
    """Every value a file can hand to `follow_redirects`, direct or not.

    Covers keyword arguments, dict literals (including `**{...}` unpacking),
    `options['follow_redirects'] = ...` stores, and wrapper parameters or bare
    names, so smuggling the option through a helper cannot hide it.
    """
    tree = ast.parse(source, filename=str(path))
    seen = set()
    for node in ast.walk(tree):
        found = None
        if isinstance(node, ast.Call):
            for keyword in node.keywords:
                if keyword.arg == OPTION:
                    found = keyword.value
        elif isinstance(node, ast.Dict):
            for key, value in zip(node.keys, node.values):
                if _is_option_key(key):
                    found = value
        elif isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store):
            if _is_option_key(node.slice):
                found = node.value
        elif isinstance(node, ast.arg) and node.arg == OPTION:
            found = node
        elif (getattr(node, 'id', None) == OPTION
                or getattr(node, 'attr', None) == OPTION):
            found = node

        if found is None:
            continue
        # `follow_redirects=follow_redirects` reaches the fallback above with
        # the same node the keyword branch yielded, so dedupe by position.
        where = (found.lineno, found.col_offset)
        if where not in seen:
            seen.add(where)
            yield found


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
        '(ERR_NAME_NOT_RESOLVED on the mock host); pass '
        "follow_redirects=not (req.method == 'POST') or "
        "follow_redirects=req.method != 'POST': " + '; '.join(offenders))
    # A guard that scans nothing passes for the wrong reason if the lookup above
    # ever stops matching the scripts.
    assert checked, 'no browser harness passed follow_redirects; this guard is scanning nothing'
