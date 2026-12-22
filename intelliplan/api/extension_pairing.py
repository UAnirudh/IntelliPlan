"""User-approved browser handoff for Chrome extension sign-in."""

import hmac
import os
import re
import secrets
from time import time
from urllib.parse import urlencode

from flask import Blueprint, g, jsonify, redirect, render_template, request, session
from flask_login import current_user

import child_privacy
import desktop_auth
from .overlay_beta import COMPANION_ID, is_beta_owner
from intelliplan.api.roles import adult_home
from intelliplan.learning import policy
from intelliplan.persistence.accounts import PasswordConflict
from intelliplan.persistence.desktop import desktop_tickets
from intelliplan.persistence.extensions import extension_tokens


extension_pair_bp = Blueprint("extension_pair", __name__)
APPROVAL_TTL = 10 * 60
APPROVAL_SESSION_KEY = "pending_extension_approval"


def _allowed_extension(extension_id, user):
    if extension_id == COMPANION_ID:
        return is_beta_owner(user)
    if not isinstance(extension_id, str) or not re.fullmatch(r"[a-p]{32}", extension_id):
        return False
    configured = os.getenv("EXTENSION_PAIRING_ALLOWED_ORIGINS", "")
    return f"chrome-extension://{extension_id}" in {value.strip() for value in configured.split(",")}


def _valid_nonce(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{43}", value) is not None


def _ticket_hash(extension_id, code):
    return desktop_auth.hash_code(f"extension-pair:{extension_id}:{code}")


def _callback(extension_id):
    return f"https://{extension_id}.chromiumapp.org/pair"


def _browser_signed_in():
    return current_user.is_authenticated and session.get("_user_id") == current_user.get_id()


def _study_access(user):
    return (not child_privacy.hold_reason(user, require_known_age=True)
            and adult_home(user) is None and policy.decision(user, "study")[0])


def _same_origin_post():
    origin = request.headers.get("Origin")
    if origin:
        return origin == request.host_url.rstrip("/")
    return request.headers.get("Sec-Fetch-Site") == "same-origin"


@extension_pair_bp.after_request
def _pairing_headers(response):
    callback = g.get("extension_pair_callback")
    response.headers["Cache-Control"] = "no-store"
    # Chromium sends Origin: null on form POSTs from no-referrer pages.
    response.headers["Referrer-Policy"] = "same-origin" if callback else "no-referrer"
    response.headers["X-Robots-Tag"] = "noindex"
    form_action = f"'self' {callback}" if callback else "'self'"
    response.headers["Content-Security-Policy"] = (
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; "
        f"form-action {form_action}; base-uri 'none'"
    )
    return response


@extension_pair_bp.route("/extension/pair", methods=["GET", "POST"])
def approve():
    if request.method == "GET":
        extension_id = request.args.get("extension_id")
        challenge = request.args.get("code_challenge")
        state = request.args.get("state")
        if not _allowed_extension(extension_id, current_user) or not _valid_nonce(challenge) or not _valid_nonce(state):
            return render_template("extension_pair.html", error="This extension is unavailable for browser sign-in."), 400
        if not _browser_signed_in():
            return render_template("extension_pair.html", sign_in=True)
        if not _study_access(current_user):
            return render_template("extension_pair.html", error="Active Study is unavailable for this account."), 403

        csrf = secrets.token_urlsafe(32)
        session[APPROVAL_SESSION_KEY] = {
            "extension_id": extension_id,
            "challenge": challenge,
            "state": state,
            "user_id": current_user.get_id(),
            "csrf": csrf,
            "created_at": int(time()),
        }
        g.extension_pair_callback = _callback(extension_id)
        return render_template("extension_pair.html", csrf=csrf, email=current_user.email)

    approval = session.get(APPROVAL_SESSION_KEY)
    csrf = request.form.get("csrf_token", "")
    if (not _browser_signed_in() or not _same_origin_post() or not approval
            or not _valid_nonce(csrf) or not hmac.compare_digest(csrf, approval["csrf"])
            or approval["user_id"] != current_user.get_id()
            or time() - approval["created_at"] >= APPROVAL_TTL
            or not _allowed_extension(approval["extension_id"], current_user)):
        return render_template("extension_pair.html", error="Open browser sign-in again from the extension."), 403
    if not _study_access(current_user):
        return render_template("extension_pair.html", error="Active Study is unavailable for this account."), 403

    session.pop(APPROVAL_SESSION_KEY)
    extension_id = approval["extension_id"]
    code = desktop_auth.new_code()
    try:
        desktop_tickets().issue(
            current_user.id, code_hash=_ticket_hash(extension_id, code),
            code_challenge=approval["challenge"], expected_epoch=session.get("session_epoch", 0),
        )
    except (ValueError, LookupError):
        return render_template("extension_pair.html", error="Sign in again and retry from the extension."), 401
    query = urlencode({"code": code, "state": approval["state"]})
    return redirect(f"{_callback(extension_id)}?{query}", 303)


@extension_pair_bp.post("/api/extension/pair/exchange")
def exchange():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(error="invalid_code"), 400
    extension_id, code, verifier = (payload.get(key) for key in ("extension_id", "code", "verifier"))
    if ((extension_id != COMPANION_ID and not _allowed_extension(extension_id, None)) or not _valid_nonce(code)
            or not isinstance(verifier, str) or not desktop_auth.is_valid_verifier(verifier)):
        return jsonify(error="invalid_code"), 400
    redemption = desktop_tickets().redeem(code_hash=_ticket_hash(extension_id, code), verifier=verifier)
    if redemption is None or not _allowed_extension(extension_id, redemption.user) or not _study_access(redemption.user):
        return jsonify(error="invalid_code"), 400
    user = redemption.user
    try:
        token = extension_tokens().issue(user.id, expected_epoch=redemption.session_epoch)
    except PasswordConflict:
        return jsonify(error="invalid_code"), 400
    return jsonify(status="ok", token=token, email=user.email)
