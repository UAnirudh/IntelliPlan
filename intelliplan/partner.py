"""Public contact via the existing plain-text transactional mail transport."""
import os
import re
from urllib.parse import urlsplit

from flask import render_template, request

TYPES = ("Partnership", "Creator", "UGC", "Collaboration")
LIMITS = {"name": 100, "email": 254, "kind": 32, "message": 4000, "profile": 500}
DOMAIN = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"


def email_ok(value):
    return (len(value) <= 254 and ".." not in value and not value.startswith(".")
            and ".@" not in value and re.fullmatch(
                r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@" + DOMAIN, value, re.I | re.ASCII))


def profile_ok(value):
    try:
        url = urlsplit(value)
        return (url.scheme == "https" and url.username is None and url.port in (None, 443)
                and re.fullmatch(DOMAIN, url.hostname or "", re.I | re.ASCII)
                and not re.search(r'[\s<>"\\]', value))
    except ValueError:
        return False


def validate(fields):
    for name, limit in LIMITS.items():
        value = fields[name]
        if len(value) > limit or (name != "profile" and not value.strip()):
            return f"Check {name}. Use up to {limit} characters."
        if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", value) or (
                name != "message" and ("\r" in value or "\n" in value)):
            return f"Remove control characters from {name}."
    if not email_ok(fields["email"]):
        return "Enter a valid email address."
    if fields["kind"] not in TYPES:
        return "Choose an inquiry type."
    if fields["profile"] and not profile_ok(fields["profile"]):
        return "Use a valid HTTPS profile link or leave it blank."


def install(app, limiter, send, smtp):
    @app.after_request
    def protect_inquiry(response):
        if request.endpoint == "partner":
            response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.route("/partner", methods=["GET", "POST"])
    @limiter.limit("5 per hour", methods=["POST"])
    def partner():
        destination = os.getenv("SUPPORT_EMAIL", "").strip()
        try:
            ready = bool(email_ok(destination) and (os.getenv("RESEND_API_KEY") or smtp()[0]))
        except ValueError:
            ready = False
        fields = {k: request.form.get(k, "") for k in LIMITS}
        error = None
        if request.method == "POST":
            error = validate(fields)
            if not ready:
                error = "Contact is not configured yet. Keep a copy and try later."
            if not error:
                body = (f"From: {fields['name']}\nEmail: {fields['email']}\n"
                        f"Profile: {fields['profile']}\n\n{fields['message']}")
                try:
                    sent = send(destination, "IntelliPlan inquiry: " + fields["kind"], body)
                except Exception:
                    sent = False
                if sent:
                    return render_template("partner.html", sent=True)
                error = "We couldn't confirm delivery. Please retry."
                return render_template("partner.html", fields=fields, types=TYPES, ready=True, error=error), 503
        return render_template("partner.html", fields=fields, types=TYPES, ready=ready, error=error), (
            400 if error and ready else 503 if error else 200)
