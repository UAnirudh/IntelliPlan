import pytest
from flask import Flask
from flask_login import LoginManager, UserMixin
from intelliplan.api.overlay_beta import overlay_beta, OWNER_EMAIL

@pytest.fixture
def app():
    app = Flask(__name__)
    app.config['TESTING'] = True
    app.config['SECRET_KEY'] = 'test_secret_key'

    # Register the blueprint
    app.register_blueprint(overlay_beta)

    manager = LoginManager(app)

    @manager.user_loader
    def load_user(uid):
        user = UserMixin()
        user.id = uid
        user.is_admin = True
        user.email = OWNER_EMAIL if uid in (OWNER_EMAIL, 'pending') else 'admin@example.test'
        user.email_verified = uid != 'pending'
        return user

    return app

@pytest.fixture
def client(app):
    return app.test_client()

def test_overlay_beta_access_control(client):
    # 1. Anonymous redirect to /login?next=/overlay
    response = client.get('/overlay')
    assert response.status_code == 302
    assert response.headers['Location'] == '/login?next=/overlay'

    assert client.get('/overlay/windows').status_code == 404
    # 2. Anonymous access to /overlay/access and /overlay/assets/beta.js (404)
    resp_access = client.get('/overlay/access')
    assert resp_access.status_code == 404

    resp_js = client.get('/overlay/assets/beta.js')
    assert resp_js.status_code == 404

    for uid in ('admin_id', 'pending'):
        with client.session_transaction() as sess:
            sess['_user_id'] = uid
        for path in ['/overlay/windows', '/overlay', '/overlay/access', '/overlay/assets/beta.js']:
            denied = client.get(path)
            assert denied.status_code == 404
            assert 'no-store' in denied.headers['Cache-Control']

    # 4. Verified OWNER_EMAIL (200 HTML, 204 Access, 200 JS, 404 Unknown)
    with client.session_transaction() as sess:
        sess['_user_id'] = OWNER_EMAIL

    # Verify HTML
    resp_html = client.get('/overlay')
    assert resp_html.status_code == 200
    assert 'text/html' in resp_html.content_type

    # Verify Access (204)
    resp_access_ok = client.get('/overlay/access')
    assert resp_access_ok.status_code == 204

    # Verify JS
    resp_js_ok = client.get('/overlay/assets/beta.js')
    assert resp_js_ok.status_code == 200

    # Verify Unknown File (404)
    resp_unknown = client.get('/overlay/assets/missing.js')
    assert resp_unknown.status_code == 404

    # 5. Security Headers
    # Re-check headers for the owner session
    resp_final = client.get('/overlay')
    assert resp_final.headers.get('Cache-Control') == 'private, no-store'
    assert 'Cookie' in resp_final.vary


def test_overlay_browser(app, tmp_path):
    from threading import Thread
    from werkzeug.serving import make_server
    from flask import session

    playwright = pytest.importorskip('playwright.sync_api')

    @app.get('/fixture-login')
    def fixture_login():
        session['_user_id'] = OWNER_EMAIL
        return 'ready'

    with playwright.sync_playwright() as pw:
        from pathlib import Path
        if not Path(pw.chromium.executable_path).exists():
            pytest.skip('Chromium is not installed')
        browser = pw.chromium.launch()
        server = make_server('127.0.0.1', 0, app)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            page = browser.new_page(viewport={'width': 1250, 'height': 800})
            errors = []
            page.on('pageerror', lambda err: errors.append(str(err)))
            page.set_default_timeout(3500)
            base = f'http://127.0.0.1:{server.server_port}'
            page.goto(base + '/fixture-login')
            page.goto(base + '/overlay')
            page.screenshot(path=tmp_path / 'preview.png')
            assert not errors
            for answer in ['1', '2', '15', '5']:
                page.fill('#answer', answer)
                page.press('#answer', 'Enter')
            assert page.is_visible('#similar'), errors
            page.click('#similar')
            page.click('#pause')
            assert page.text_content('#pause') == 'Resume'
            for index, solution in [(1, '4'), (2, '3')]:
                page.locator('[data-equation]').nth(index).click()
                page.fill('#answer', solution)
                page.press('#answer', 'Enter')
                assert page.is_visible('#similar'), errors
            if page.evaluate('!!window.documentPictureInPicture'):
                page.click('#float')
                page.wait_for_function('!!documentPictureInPicture.window?.document.querySelector("#panel")')
                page.click('#dock')
                assert page.is_visible('#similar')
            page.click('#custom summary')
            page.fill('#custom-input', 'nonsense')
            page.press('#custom-input', 'Enter')
            assert page.text_content('#error')
            page.fill('#custom-input', '2x + 5 = 17')
            page.press('#custom-input', 'Enter')
            page.fill('#answer', '6')
            page.press('#answer', 'Enter')
            assert page.is_visible('#similar')
            page.click('article summary')
            page.fill('#notes', 'Photosynthesis is the process by which plants make food.')
            page.click('#generate')
            for answer in ['wrong', 'photosynthesis']:
                page.fill('#quiz-input', answer)
                page.press('#quiz-input', 'Enter')
                if answer == 'wrong':
                    page.click('#quiz-next')
            assert 'recalled' in page.text_content('#quiz-prompt'), errors
            page.set_viewport_size({'width': 360, 'height': 760})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            page.context.clear_cookies()
            page.evaluate('checkAccess()')
            assert not page.is_visible('#panel')
            assert not errors
        finally:
            browser.close()
            server.shutdown()
            server.server_close()
            thread.join()


def test_private_windows_download(client, monkeypatch, tmp_path):
    archive = tmp_path / 'desktop.exe'
    monkeypatch.setattr('intelliplan.api.overlay_beta.WINDOWS_INSTALLER', str(archive))
    with client.session_transaction() as sess:
        sess['_user_id'] = OWNER_EMAIL
    assert client.get('/overlay/windows').status_code == 503
    archive.write_bytes(b'not an installer')
    assert client.get('/overlay').headers['X-Desktop-Package'] == 'unavailable'
    assert client.get('/overlay/windows').status_code == 503
    content = bytearray(1024 * 1024 + 32)
    content[:2] = b'MZ'
    content[60:64] = (128).to_bytes(4, 'little')
    content[128:132] = b'PE\x00\x00'
    archive.write_bytes(content)
    assert client.get('/overlay/windows').status_code == 503
    content[516:532] = b'\xef\xbe\xad\xdeNullsoftInst'
    content[536:540] = (len(content) - 512).to_bytes(4, 'little')
    archive.write_bytes(content[:-1])
    assert client.get('/overlay/windows').status_code == 503
    archive.write_bytes(content)
    assert b'Windows setup (.exe)' in client.get('/overlay').data
    assert client.get('/overlay').headers['X-Desktop-Package'] == 'ready'
    response = client.get('/overlay/windows')
    assert response.data == archive.read_bytes()
    assert 'IntelliPlan-Overlay-Beta.exe' in response.headers['Content-Disposition']
    assert 'attachment' in response.headers['Content-Disposition']
    assert response.headers['Cache-Control'] == 'private, no-store'
    partial = client.get('/overlay/windows', headers={'Range': 'bytes=0-1'})
    assert partial.status_code == 206 and partial.data == b'MZ'
    with client.session_transaction() as sess:
        sess['_user_id'] = 'admin_id'
    assert client.get('/overlay/windows', headers={'Range': 'bytes=0-1'}).status_code == 404


def test_get_overlay_companion_auth(client, tmp_path, monkeypatch):
    # 1. Anonymous
    resp = client.get("/overlay/companion")
    assert resp.status_code == 404

    import zipfile
    zip_path = tmp_path / "companion.zip"
    monkeypatch.setattr("intelliplan.api.overlay_beta.COMPANION_ARCHIVE", str(zip_path))
    with client.session_transaction() as session:
        session['_user_id'] = OWNER_EMAIL
    assert client.get("/overlay/companion").status_code == 503
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("manifest.json", "{}")
    resp = client.get("/overlay/companion")
    assert resp.data == zip_path.read_bytes()
    assert resp.headers["Cache-Control"] == "private, no-store"
    assert "attachment" in resp.headers["Content-Disposition"]
    for user in ("admin_id", "pending", OWNER_EMAIL):
        with client.session_transaction() as session:
            session['_user_id'] = user
        resp = client.get("/overlay/companion", headers={"Range": "bytes=0-1"})
        if user == OWNER_EMAIL:
            assert resp.status_code == 206 and resp.data == b"PK"
        else:
            assert resp.status_code == 404
