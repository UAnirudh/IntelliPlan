import os
from functools import lru_cache
from flask import Blueprint, request, send_file, redirect
from flask_login import current_user


overlay_beta = Blueprint('overlay_beta', __name__)

OWNER_EMAIL = 'uanirudh0811@gmail.com'
COMPANION_ID = 'lgiccfjebchlnmojpajnkjnefmegbocb'
COMPANION_ARCHIVE = '/opt/companion.zip'
WINDOWS_INSTALLER = '/opt/overlay-win.exe'
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

@lru_cache(maxsize=2)
def _packaged(path, size, modified):
    """Check PE and NSIS headers and reject truncated installers."""
    if size < 1024 * 1024:
        return False
    try:
        with open(path, 'rb') as f:
            header = f.read(1024 * 1024)
    except OSError:
        return False
    pe = int.from_bytes(header[60:64], 'little')
    if not header.startswith(b'MZ') or header[pe:pe + 4] != b'PE\x00\x00':
        return False
    # The unsigned NSIS first header starts on a sector boundary.
    for offset in range(512, len(header) - 28, 512):
        if header[offset + 4:offset + 20] == b'\xef\xbe\xad\xdeNullsoftInst':
            length = int.from_bytes(header[offset + 24:offset + 28], 'little')
            return offset + length == size
    return False


def _windows_ready():
    try:
        stat = os.stat(WINDOWS_INSTALLER)
    except OSError:
        return False
    return _packaged(WINDOWS_INSTALLER, stat.st_size, stat.st_mtime_ns)


def is_beta_owner(user):
    return (getattr(user, 'is_authenticated', False)
            and getattr(user, 'email_verified', False) is True
            and (user.email or '').strip().lower() == OWNER_EMAIL)


@overlay_beta.before_request
def check_auth():
    if not current_user.is_authenticated:
        if request.endpoint == 'overlay_beta.overlay':
            return redirect('/login?next=/overlay')
        return '', 404
    if not is_beta_owner(current_user):
        return '', 404


@overlay_beta.after_request
def protect_beta(response):
    response.headers['Cache-Control'] = 'private, no-store'
    response.headers['X-Robots-Tag'] = 'noindex'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['Content-Security-Policy'] = (
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
        "base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    )
    if request.endpoint == 'overlay_beta.overlay':
        response.headers['X-Companion-Package'] = 'ready' if os.path.isfile(COMPANION_ARCHIVE) else 'unavailable'
        response.headers['X-Desktop-Package'] = 'ready' if _windows_ready() else 'unavailable'
    response.vary.add('Cookie')
    return response

@overlay_beta.route('/overlay', methods=['GET'])
def overlay():
    return send_file(os.path.join(ROOT, 'intelliplan/overlay_ui/index.html'), mimetype='text/html', conditional=False)

@overlay_beta.route('/overlay/access', methods=['GET'])
def access():
    return '', 204

@overlay_beta.route('/overlay/assets/<name>', methods=['GET'])
def assets(name):
    allowlist = {
        'beta.js': os.path.join(ROOT, 'intelliplan/overlay_ui/beta.js'),
        'beta.css': os.path.join(ROOT, 'intelliplan/overlay_ui/beta.css'),
        'screen-circle-coach.js': os.path.join(ROOT, 'desktop/src/screen-circle-coach.js'),
        'study-assistant-recall.js': os.path.join(ROOT, 'desktop/src/study-assistant-recall.js'),
        'study-assistant-matches.js': os.path.join(ROOT, 'desktop/src/study-assistant-matches.js'),
    }

    path = allowlist.get(name)
    if not path:
        return '', 404
    return send_file(path, conditional=False)


@overlay_beta.get('/overlay/windows')
def windows():
    path = WINDOWS_INSTALLER
    if not _windows_ready():
        return '', 503
    return send_file(path, as_attachment=True, mimetype='application/octet-stream',
                     download_name='IntelliPlan-Overlay-Beta.exe')


@overlay_beta.get('/overlay/companion')
def companion():
    if not os.path.isfile(COMPANION_ARCHIVE):
        return '', 503
    return send_file(COMPANION_ARCHIVE, as_attachment=True, download_name='IntelliPlan-Companion-Beta.zip')
