"""The feature is public and discoverable from both the homepage and blog."""
from html.parser import HTMLParser

import App


class Links(HTMLParser):
    def __init__(self, body):
        super().__init__()
        self.hrefs = []
        self.feed(body)

    def handle_starttag(self, tag, attrs):
        if tag == 'a':
            self.hrefs.append(dict(attrs).get('href'))


def test_prochoro_feature_and_article_are_public_and_linked():
    client = App.app.test_client()
    for path in ('/prochoro', '/blog/meet-prochoro'):
        response = client.get(path)
        assert response.status_code == 200
        assert 'noindex' not in response.headers.get('X-Robots-Tag', '')
        links = Links(response.get_data(as_text=True)).hrefs
        assert 'https://prochoro.net/' in links
        assert path in client.get('/sitemap.xml').get_data(as_text=True)
    home_links = Links(client.get('/').get_data(as_text=True)).hrefs
    assert 'https://prochoro.net/' in home_links
    assert '/prochoro' in home_links
    assert '/blog/meet-prochoro' in home_links
    blog_links = Links(client.get('/blog').get_data(as_text=True)).hrefs
    assert '/blog/meet-prochoro' in blog_links


def test_shared_pages_use_transparent_brand_and_tab_icon():
    client = App.app.test_client()
    for path in ('/', '/prochoro', '/blog/meet-prochoro', '/login', '/register'):
        body = client.get(path).get_data(as_text=True)
        assert '<link rel="icon" type="image/svg+xml" sizes="any" href="/static/icons/brand-mark.svg">' in body
        assert '<img src="/static/icons/icon-192.png"' not in body
    for path in ('/static/icons/brand-mark.svg', '/static/icons/favicon-32.png', '/static/icons/favicon-16.png', '/static/icons/favicon.ico'):
        assert client.get(path).status_code == 200


def test_practice_is_opt_in_and_frame_permission_is_scoped():
    client = App.app.test_client()
    for path in ('/', '/prochoro', '/login'):
        response = client.get(path)
        policy = (response.headers.get('Content-Security-Policy')
                  or response.headers['Content-Security-Policy-Report-Only'])
        frames = policy.split('frame-src ', 1)[1].split(';', 1)[0].split()
        assert ('https://prochoro.net' in frames) == (path == '/prochoro')
        body = response.get_data(as_text=True)
        assert ' src="https://prochoro.net/app/"' not in body
        assert ('data-src="https://prochoro.net/app/"' in body) == (path == '/prochoro')
        if path != '/login':
            assert 'data-share' in body and 'data-answer="Median"' in body
