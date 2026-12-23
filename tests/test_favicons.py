"""Browser pages must advertise icon URLs that work on each public host."""
from html.parser import HTMLParser

import pytest

import App


class IconLinks(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.icons = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'link' and 'icon' in attrs.get('rel', ''):
            self.icons.append(attrs)


@pytest.mark.parametrize('path', ['/', '/demo/planner', '/login/account', '/register', '/teacher', '/prochoro'])
def test_pages_advertise_resolvable_browser_and_touch_icons(path):
    client = App.app.test_client()
    response = client.get(path, follow_redirects=True)
    assert response.status_code == 200
    icons = IconLinks(response.get_data(as_text=True)).icons
    if path == '/demo/planner':
        assert "img-src 'self'" in response.headers['Content-Security-Policy']
        assert "connect-src 'none'" in response.headers['Content-Security-Policy']
    assert any(i.get('type') == 'image/svg+xml' for i in icons)
    assert any(i.get('type') == 'image/png' and i.get('sizes') == '32x32' for i in icons)
    assert any(i.get('rel') == 'apple-touch-icon' and i.get('sizes') == '180x180' for i in icons)
    for icon in icons:
        assert client.get(icon['href']).status_code == 200


@pytest.mark.parametrize('host', ['https://intelliplan.tech', 'https://parent.intelliplan.tech', 'https://teacher.intelliplan.tech'])
def test_conventional_icon_urls_serve_assets_without_login(host):
    client = App.app.test_client()
    for path, mime, asset in [
        ('/favicon.ico', 'image/vnd.microsoft.icon', 'favicon.ico'),
        ('/apple-touch-icon.png', 'image/png', 'brand-mark-180.png'),
    ]:
        response = client.get(path, base_url=host)
        assert response.status_code == 200
        assert response.mimetype == mime
        assert response.data == client.get('/static/icons/' + asset, base_url=host).data


def test_minimal_fallback_pages_include_icon_fallbacks():
    icons = IconLinks(App._mini_page('Test page', '<p>Test</p>')).icons
    assert {i['href'] for i in icons} >= {
        '/favicon.ico', '/static/icons/favicon-32.png',
        '/static/icons/brand-mark.svg', '/static/icons/brand-mark-180.png',
    }


def test_navigation_uses_the_standalone_plani_mark():
    client = App.app.test_client()
    for path in ('/', '/login/account', '/register', '/prochoro'):
        body = client.get(path).get_data(as_text=True)
        assert 'class="logo-text"' not in body
        assert 'aria-label="IntelliPlan home"' in body
        assert '<img src="/static/icons/brand-mark.svg"' in body
    svg = client.get('/static/icons/brand-mark.svg').get_data(as_text=True)
    assert '<title>Plani</title>' in svg
    assert 'prefers-color-scheme: dark' in svg
