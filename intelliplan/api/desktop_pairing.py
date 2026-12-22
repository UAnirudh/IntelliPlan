"""Account-bound approval of a desktop and an extension profile."""

from datetime import timedelta
import hmac
import secrets

from flask import Blueprint, current_app, jsonify, render_template, request, session
from flask_login import current_user

import desktop_auth
from time_utils import utcnow
from .extension_pairing import (
    _allowed_extension, _browser_signed_in, _pairing_headers, _same_origin_post,
    _study_access, _valid_nonce,
)

desktop_pair_bp = Blueprint("desktop_pair", __name__)


@desktop_pair_bp.after_request
def _headers(response):
    response = _pairing_headers(response)
    if request.endpoint == "desktop_pair.approve_desktop":
        # Chromium otherwise sends Origin: null on the approval form POST.
        response.headers["Referrer-Policy"] = "same-origin"
    return response


@desktop_pair_bp.before_request
def _require_sql_identity():
    if any(current_app.extensions.get(key) is not None for key in
           ("mongo_store", "extension_tokens_repository")):
        return jsonify(error="pairing_unavailable"), 503


def _denied():
    return jsonify(error="pairing_unavailable"), 403


def _label(payload):
    label = payload.get("label")
    if isinstance(label, str) and len(label) <= 60 and label.isprintable():
        return label.strip()


def _desktop_write():
    # Require both exact same origin and a non-simple header on JSON writes.
    return (_browser_signed_in() and _study_access(current_user)
            and request.headers.get("Origin") == request.host_url.rstrip("/")
            and request.headers.get("X-Plani-Pair") == "1" and request.is_json)


def _extension_identity():
    from App import ExtensionToken, get_extension_user

    origin = request.headers.get("Origin", "")
    parts = request.headers.get("Authorization", "").split()
    denied = (None, None, None)
    if (not origin.startswith("chrome-extension://")
            or len(parts) != 2 or parts[0].lower() != "bearer"):
        return denied
    user = get_extension_user(parts[1])
    if user is None or not _allowed_extension(origin.removeprefix("chrome-extension://"), user) or not _study_access(user):
        return denied
    token = ExtensionToken.query.filter_by(user_id=user.id, token=parts[1]).first()
    if not token:
        return denied
    return user, token, origin


def _requests(user):
    from App import DesktopPair

    return DesktopPair.query.filter_by(user_id=user.id, session_epoch=user.session_epoch or 0).filter(
        DesktopPair.expires_at > utcnow())


def _pending(user, request_id):
    if _valid_nonce(request_id):
        return _requests(user).filter_by(request_id=request_id).first()


@desktop_pair_bp.post("/api/extension/desktop/pending")
def pending_desktops():
    user, _, _ = _extension_identity()
    if user is None:
        return _denied()
    from App import DesktopPair
    rows = _requests(user).filter_by(pending_hash=None).order_by(
        DesktopPair.expires_at.desc()).limit(10)
    return jsonify(requests=[dict(requestId=row.request_id, label=row.device_label) for row in rows])


@desktop_pair_bp.post("/api/desktop/pair/request")
def request_desktop():
    from App import db, DesktopPair

    payload = request.get_json(silent=True)
    if not _desktop_write() or not isinstance(payload, dict) or not _label(payload):
        return _denied()
    uid = current_user.id
    epoch = current_user.session_epoch or 0
    secret = request.headers.get('X-Plani-Registration')

    if secret is not None:
        if not _valid_nonce(secret):
            return _denied()
        row = DesktopPair.query.filter_by(
            user_id=uid,
            session_epoch=epoch,
            desktop_hash=desktop_auth.hash_code(secret)
        ).first()
        if not row:
            return _denied()
    else:
        secret = secrets.token_urlsafe(32)
        DesktopPair.query.filter(DesktopPair.user_id == uid, DesktopPair.pair_id.is_(None),
                                 DesktopPair.expires_at <= utcnow()).delete(synchronize_session=False)
        previous = session.get("desktop_registration")
        if previous and DesktopPair.query.filter_by(
                desktop_hash=previous, user_id=uid, session_epoch=epoch).first():
            return _denied()
        row = DesktopPair(
            user_id=uid,
            session_epoch=epoch,
            desktop_hash=desktop_auth.hash_code(secret)
        )
        db.session.add(row)

    row.device_label = _label(payload)
    row.request_id = secrets.token_urlsafe(32)
    row.comparison = f"{secrets.randbelow(1000000):06d}"
    row.expires_at = utcnow() + timedelta(minutes=5)
    row.pending_hash = None
    row.pending_origin = None
    row.pending_label = None
    row.pending_token_id = row.pending_token_hash = None
    session["desktop_registration"] = row.desktop_hash
    request_id, comparison = row.request_id, row.comparison
    db.session.commit()
    return jsonify(registration=secret, requestId=request_id, comparison=comparison), 201


@desktop_pair_bp.post("/api/extension/desktop/claim")
def claim_desktop():
    from App import DesktopPair, db

    user, token, origin = _extension_identity()
    if user is None:
        return _denied()

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict) or not _label(payload):
        return _denied()

    row = _pending(user, payload.get("requestId"))
    if row is None:
        return _denied()

    secret = secrets.token_urlsafe(32)

    update_query = DesktopPair.query.filter_by(
        desktop_hash=row.desktop_hash,
        request_id=row.request_id,
        pending_hash=None
    ).filter(DesktopPair.expires_at > utcnow())

    count = update_query.update(
        dict(
            pending_hash=desktop_auth.hash_code(secret),
            pending_token_id=token.id,
            pending_token_hash=desktop_auth.hash_code(token.token),
            pending_origin=origin,
            pending_label=_label(payload)
        ),
        synchronize_session=False
    )

    if count != 1:
        db.session.rollback()
        return _denied()

    db.session.commit()
    return jsonify(registration=secret), 201


def _consume(row):
    from App import db, DesktopPair, ExtensionToken, User
    from sqlalchemy import exists

    token = db.session.get(ExtensionToken, row.pending_token_id)
    if not token or desktop_auth.hash_code(token.token) != row.pending_token_hash:
        return False
    query = DesktopPair.query.filter(
        DesktopPair.desktop_hash == row.desktop_hash,
        DesktopPair.request_id == row.request_id,
        DesktopPair.pending_hash == row.pending_hash,
        DesktopPair.pair_id == row.pair_id,
        DesktopPair.expires_at > utcnow(),
        exists().where(ExtensionToken.id == row.pending_token_id, ExtensionToken.user_id == row.user_id),
        exists().where(User.id == row.user_id, User.session_epoch == row.session_epoch)
    )

    count = query.update(dict(
        pair_id=secrets.token_urlsafe(32),
        browser_hash=row.pending_hash,
        browser_origin=row.pending_origin,
        browser_label=row.pending_label,
        token_id=row.pending_token_id,
        token_hash=row.pending_token_hash,
        request_id=None,
        expires_at=None,
        comparison=None,
        pending_hash=None,
        pending_token_id=None,
        pending_token_hash=None,
        pending_origin=None,
        pending_label=None
    ), synchronize_session=False)

    if count != 1:
        db.session.rollback()
        return False
    db.session.commit()
    return True


@desktop_pair_bp.route("/extension/desktop/approve/<request_id>", methods=["GET", "POST"])
def approve_desktop(request_id):
    if request.method == "GET" and not _browser_signed_in():
        return render_template("desktop_pair.html", sign_in=True)
    if not _browser_signed_in() or not _study_access(current_user):
        return _denied()

    row = _pending(current_user, request_id)
    if (not row or not row.pending_hash
            or not _allowed_extension(row.pending_origin.removeprefix("chrome-extension://"), current_user)):
        return _denied()

    if request.method == "GET":
        csrf = secrets.token_urlsafe(32)
        session['desktop_approval'] = {
            "user": int(current_user.id),
            "request": request_id,
            "browser": row.pending_hash,
            "previous": row.pair_id,
            "csrf": csrf
        }
        return render_template("desktop_pair.html", row=row, csrf=csrf)

    if not _same_origin_post():
        return _denied()

    data = request.form
    auth = session.pop("desktop_approval", None)

    if (not auth or auth["user"] != int(current_user.id)
            or auth["request"] != request_id or auth["browser"] != row.pending_hash
            or auth["previous"] != row.pair_id or not _valid_nonce(data.get("csrf_token"))
            or not hmac.compare_digest(auth["csrf"], data.get("csrf_token"))
            or data.get("confirm") != "yes"):
        return _denied()

    if _consume(row):
        return render_template("desktop_pair.html", done=True)

    return _denied()


@desktop_pair_bp.post("/api/extension/desktop/warnings")
@desktop_pair_bp.post("/api/extension/desktop/status")
@desktop_pair_bp.post("/api/extension/desktop/disconnect")
def browser_pair_status():
    from App import DesktopPair
    user, token, origin = _extension_identity()
    secret = request.headers.get("X-Plani-Registration")

    if user is None or not _valid_nonce(secret):
        return _denied()

    row = DesktopPair.query.filter_by(
        user_id=user.id,
        session_epoch=user.session_epoch or 0,
        browser_hash=desktop_auth.hash_code(secret),
        browser_origin=origin,
        token_id=token.id,
        token_hash=desktop_auth.hash_code(token.token)
    ).first()

    if not row or not row.pair_id:
        return _denied()

    if request.path.endswith("/warnings"):
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or body.get("pairId") != row.pair_id:
            return _denied()
        return _warning_session(row, user)
    return _status_or_disconnect(row, row.device_label)


@desktop_pair_bp.post("/api/desktop/pair/status")
@desktop_pair_bp.post("/api/desktop/pair/disconnect")
def desktop_pair_status():
    from App import DesktopPair, ExtensionToken, db

    secret = request.headers.get("X-Plani-Registration")
    if not _desktop_write() or not _valid_nonce(secret):
        return _denied()
    row = DesktopPair.query.filter_by(user_id=current_user.id, session_epoch=current_user.session_epoch or 0,
                                      desktop_hash=desktop_auth.hash_code(secret)).first()
    if not row:
        return jsonify(error="registration_missing"), 403
    session["desktop_registration"] = row.desktop_hash
    if not request.path.endswith("/disconnect"):
        token = db.session.get(ExtensionToken, row.token_id) if row.token_id else None
        if (not token or token.user_id != row.user_id or desktop_auth.hash_code(token.token) != row.token_hash
                or not _allowed_extension(row.browser_origin.removeprefix("chrome-extension://"), current_user)):
            return jsonify(pairId=None)
    return _status_or_disconnect(row, row.browser_label)


def _status_or_disconnect(row, label):
    from App import DesktopPair, db

    if request.path.endswith("/disconnect"):
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or "pairId" not in body or body["pairId"] != row.pair_id:
            return _denied()
        count = DesktopPair.query.filter_by(desktop_hash=row.desktop_hash, pair_id=row.pair_id,
                                             request_id=row.request_id).delete(synchronize_session=False)
        if count != 1:
            db.session.rollback()
            return _denied()
        db.session.commit()
        return jsonify(disconnected=True)
    return jsonify(pairId=row.pair_id, label=label)


def _warning_session(row, user):
    """Return only the eligible sites and a reference for this run of the timer."""
    from App import ActiveSession, ActiveFocusSample, db
    from focus_shield_glue import _settings_for, _blocklist
    from intelliplan.repositories.active_sessions import ActiveSessionRepository, STALE_SESSION_MINUTES

    now = utcnow()
    settings = _settings_for(user.id)
    if settings and not settings.enabled:
        return jsonify(available=False)

    active = ActiveSessionRepository(ActiveSession, ActiveFocusSample, db.session).active(
        user_id=user.id, guest_id=None
    )

    if (
        not active
        or active.state != "running"
        or not active.updated_at
        or (now - active.updated_at) > timedelta(minutes=STALE_SESSION_MINUTES)
    ):
        return jsonify(available=False)

    break_key = f"active-{active.id}"
    if settings:
        if (settings.break_block_key == break_key and settings.break_until and settings.break_until > now
                or settings.released_block_key == break_key and settings.released_until and settings.released_until > now):
            return jsonify(available=False)

    key = current_app.secret_key
    ref = hmac.digest(
        key.encode() if isinstance(key, str) else key,
        f"warn:{row.pair_id}:{active.id}:{active.started_at}:{active.pause_count}".encode(),
        "sha256",
    ).hex()

    targets = _blocklist(settings)
    if targets:
        return jsonify(available=True, sessionRef=ref, targets=targets)

    return jsonify(available=False)
