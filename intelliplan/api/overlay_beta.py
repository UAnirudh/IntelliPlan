import os
from flask import Blueprint, request, send_file, redirect
from flask_login import current_user


overlay_beta = Blueprint('overlay_beta', __name__)

OWNER_EMAIL = 'uanirudh0811@gmail.com'
WINDOWS_ARCHIVE = '/opt/overlay-win.zip'
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

@overlay_beta.before_request
def check_auth():
    if not current_user.is_authenticated:
        if request.endpoint == 'overlay_beta.overlay':
            return redirect('/login?next=/overlay')
        return '', 404
    if (getattr(current_user, 'email_verified', False) is not True
            or (current_user.email or '').strip().lower() != OWNER_EMAIL):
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
    path = WINDOWS_ARCHIVE
    if not os.path.isfile(path):
        return '', 503
    return send_file(path, as_attachment=True, download_name='IntelliPlan-Windows-Beta.zip')
