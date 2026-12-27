"""Account-owned synthetic weeks. Never write to the LMS or schedule repositories."""
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta

from flask import abort, redirect, render_template, request, url_for
from flask_login import current_user
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import selectinload
from werkzeug.exceptions import HTTPException

from intelliplan.services import demo


def register(db):
    class Code(db.Model):
        __tablename__ = "sample_codes"
        id = db.Column(db.Integer, primary_key=True)
        digest = db.Column(db.String(64), unique=True, nullable=False)
        created = db.Column(db.DateTime, default=datetime.utcnow, nullable=False)
        expires = db.Column(db.DateTime)
        revoked = db.Column(db.DateTime)
        capacity = db.Column(db.Integer)
        used = db.Column(db.Integer, default=0, nullable=False)
        issuer = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="SET NULL"))
        revoked_by = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="SET NULL"))

        @property
        def status(self):
            if self.revoked:
                return "Revoked"
            if self.expires and self.expires <= datetime.utcnow():
                return "Expired"
            if self.capacity and self.used >= self.capacity:
                return "Exhausted"
            return "Active"

    class Workspace(db.Model):
        __tablename__ = "sample_workspaces"
        user_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
        code_id = db.Column(db.Integer, db.ForeignKey("sample_codes.id"), nullable=False, index=True)
        redeemed = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
        completed = db.Column(db.JSON, nullable=False, default=list)
        version = db.Column(db.Integer, nullable=False, default=1)
        __mapper_args__ = {"version_id_col": version}
        code = db.relationship(Code, backref="workspaces")

    return Code, Workspace


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def redeem(db, Code, Workspace, uid, value):
    """Reserve and provision in one transaction. A lost response can be retried."""
    if db.session.get(Workspace, uid):
        return True
    key = digest(value)
    code = Code.query.filter_by(digest=key).first()
    if not code or not hmac.compare_digest(code.digest, key):
        return False
    try:
        reserved = Code.query.filter(
            Code.id == code.id, Code.revoked.is_(None),
            db.or_(Code.expires.is_(None), Code.expires > datetime.utcnow()),
            db.or_(Code.capacity.is_(None), Code.used < Code.capacity),
        ).update({Code.used: Code.used + 1}, synchronize_session=False)
        if not reserved:
            db.session.rollback()
            return db.session.get(Workspace, uid) is not None
        now = datetime.utcnow()
        demo.sample_plan(now.date(), [])
        db.session.add(Workspace(user_id=uid, code_id=code.id, redeemed=now))
        db.session.commit()
        return True
    except IntegrityError:
        db.session.rollback()
        if db.session.get(Workspace, uid):
            return True
        raise
    except Exception:
        db.session.rollback()
        raise


def install(app, db, Code, Workspace, require_admin, limiter, admin_path):
    admin_url = admin_path + "/testdata"

    def unavailable():
        db.session.rollback()
        return render_template("sample_access.html", error="Service unavailable. Please retry."), 503

    @app.after_request
    def private_response(response):
        if request.path in (admin_url, "/testdata"):
            response.headers["Cache-Control"] = "private, no-store"
            response.headers["Referrer-Policy"] = "same-origin"
            response.headers["X-Robots-Tag"] = "noindex"
        return response

    @app.route(admin_url, methods=["GET", "POST"])
    @require_admin
    @limiter.limit("12 per minute", methods=["POST"],
                   exempt_when=lambda: request.form.get("action") == "revoke")
    def sample_admin():
        if app.extensions.get("mongo_store") is not None:
            return "Test data access requires SQL account storage.", 503
        try:
            if request.method in ("GET", "HEAD"):
                codes = Code.query.options(selectinload(Code.workspaces)).order_by(Code.id.desc()).all()
                return render_template("sample_admin.html", codes=codes)
            action = request.form.get("action")
            if action == "revoke":
                Code.query.filter(Code.id == request.form.get("id", type=int),
                                  Code.revoked.is_(None)).update(
                    {Code.revoked: datetime.utcnow(), Code.revoked_by: current_user.id})
                db.session.commit()
                return redirect(admin_url, 303)
            if action != "create":
                abort(400)
            try:
                days = int(request.form.get("days", "7"))
                limit = int(request.form.get("limit", "1"))
                if not (0 <= days <= 365 and 0 <= limit <= 10000):
                    raise ValueError
            except ValueError:
                return "Use 0–365 days and 0–10000 redemptions.", 400
            value = secrets.token_urlsafe(32)
            code = Code(digest=digest(value), issuer=current_user.id, capacity=limit or None,
                        expires=datetime.utcnow() + timedelta(days=days) if days else None)
            db.session.add(code)
            db.session.flush()
            # Render before committing so a template failure cannot strand the secret.
            try:
                page = render_template("sample_reveal.html", value=value, number=code.id)
            except Exception:
                db.session.rollback()
                return "Code creation cancelled. Return to the code list and retry.", 503
            db.session.commit()
            return page
        except SQLAlchemyError:
            db.session.rollback()
            return ("Could not confirm the operation. Reload the code list and revoke any "
                    "new code you did not receive before generating a replacement."), 503

    @app.route("/testdata", methods=["GET", "POST"])
    @limiter.limit("10 per minute", methods=["POST"])
    def sample_access():
        if not current_user.is_authenticated:
            if request.method == "POST":
                abort(401)
            return render_template("sample_access.html")
        if app.extensions.get("mongo_store") is not None:
            return "Sample workspaces are unavailable for this storage backend.", 503
        if not current_user.is_active:
            abort(403)
        uid = current_user.id
        try:
            space = db.session.get(Workspace, uid)
            settings = request.form if request.method == "POST" else request.args
            window = settings.get("window", "standard")
            focus = settings.get("focus", "25")
            if window not in demo.WINDOWS or focus not in ("15", "25", "45"):
                abort(400)
            if request.method == "POST":
                action = request.form.get("action")
                if action == "redeem":
                    value = request.form.get("password", "").strip()
                    if len(value) == 43 and redeem(db, Code, Workspace, uid, value):
                        return redirect("/testdata", 303)
                    return render_template("sample_access.html",
                        error="Code unavailable. Check your entry or request a new code."), 400
                if not space:
                    abort(403)
                if action == "reset" and request.form.get("confirm") == "yes":
                    space.completed = []
                elif action == "save":
                    selected = set(request.form.getlist("done"))
                    if not selected <= {row[0] for row in demo.SAMPLE}:
                        abort(400)
                    space.completed = sorted(selected)
                else:
                    abort(400)
                db.session.commit()
                if action == "save":
                    return redirect(url_for("sample_access", window=window, focus=focus), 303)
                return redirect("/testdata", 303)
            if not space:
                return render_template("sample_access.html")
            week = demo.sample_plan(space.redeemed.date(), space.completed, window, int(focus))
            return render_template("demo.html", week=week, sample=space, assignments=demo.SAMPLE,
                                   window=window, focus=int(focus))
        except HTTPException:
            raise
        except Exception:
            return unavailable()
