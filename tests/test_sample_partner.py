import re
import secrets
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Barrier
from unittest.mock import Mock

import pytest
from flask import Flask
from flask_sqlalchemy import SQLAlchemy

import App as a
import notifications_glue
from intelliplan import sample_access as access
from intelliplan.migrations import apply_sample_migrations

ADMIN = a.ADMIN_PATH + "/testdata"
FORM = dict(name="Alex", email="alex@example.test", kind="UGC", message="A video",
            profile="https://example.test/profile")


@pytest.fixture(autouse=True)
def local(monkeypatch):
    from flask import g
    from flask.testing import FlaskClient

    class IndependentClient(FlaskClient):
        def open(self, *args, **kwargs):
            # Flask-Login caches the identity for the shared fixture context.
            g.pop("_login_user", None)
            return super().open(*args, **kwargs)

    monkeypatch.setattr(a.app, "test_client_class", IndependentClient)
    a.limiter.reset()
    monkeypatch.setattr(a, "_send_email", Mock(return_value=True))
    monkeypatch.setattr(a, "_smtp_config", lambda: (None,) * 5)
    monkeypatch.setenv("SUPPORT_EMAIL", "owner@example.test")
    monkeypatch.setenv("RESEND_API_KEY", "stub")
    with a.app.app_context():
        yield
    with a.app.app_context():
        a.db.session.rollback()
        a.SampleWorkspace.query.delete()
        a.SampleCode.query.delete()
        a.ManualTask.query.filter_by(title="Real fixture").delete()
        a.db.session.commit()
    a.limiter.reset()


def account(monkeypatch, admin=False):
    user = a.User(email=secrets.token_hex(10) + "@example.test", birth_year=2005,
                  role="student", email_verified=True)
    a.db.session.add(user)
    a.db.session.commit()
    if admin:
        monkeypatch.setattr(a, "FOUNDER_EMAIL", user.email)
    client = a.app.test_client()
    with client.session_transaction() as s:
        s["_user_id"] = str(user.id)
        s["_fresh"] = True
        s["ip_founder_mode"] = admin
    return client, user.id


def generate(client, limit=1):
    response = client.post(ADMIN, data=dict(action="create", limit=limit))
    assert response.status_code == 200
    assert "no-store" in response.headers["Cache-Control"]
    return re.search(rb'id="secret">([\w-]{43})<', response.data)[1].decode()


def claim(client, value):
    return client.post("/testdata", data=dict(action="redeem", password=value))


def test_admin(monkeypatch):
    regular, _ = account(monkeypatch)
    for client in (regular, a.app.test_client()):
        assert client.get(ADMIN).status_code in (302, 404)
        for action in ("create", "revoke"):
            assert client.post(ADMIN, data=dict(action=action, id=1)).status_code in (302, 404)
    admin, _ = account(monkeypatch, True)
    value = generate(admin)
    code = a.SampleCode.query.one()
    assert code.digest == access.digest(value)
    assert value not in str(vars(code))
    page = admin.get(ADMIN)
    assert page.status_code == 200 and value.encode() not in page.data
    assert admin.post(ADMIN, data=dict(action="revoke", id=code.id)).status_code == 303
    assert claim(regular, value).status_code == 400
    assert generate(admin) != value
    assert a.SampleCode.query.count() == 2


def test_limits_and_retries(monkeypatch):
    admin, _ = account(monkeypatch, True)
    one, uid = account(monkeypatch)
    two, _ = account(monkeypatch)
    expired = generate(admin)
    a.SampleCode.query.one().expires = datetime.utcnow() - timedelta(seconds=1)
    a.db.session.commit()
    for bad in (expired, secrets.token_urlsafe(32)):
        assert b"Code unavailable" in claim(one, bad).data
    value = generate(admin)
    for _ in range(2):
        assert claim(one, value).status_code == 303
    assert claim(two, value).status_code == 400
    assert f"Account #{uid}".encode() in admin.get(ADMIN).data
    assert a.SampleWorkspace.query.count() == 1
    assert a.SampleCode.query.filter_by(digest=access.digest(value)).one().used == 1


def test_workspace(monkeypatch):
    admin, _ = account(monkeypatch, True)
    one, uid = account(monkeypatch)
    two, other = account(monkeypatch)
    value = generate(admin, 2)
    real = a.ManualTask(user_id=uid, title="Real fixture", import_source="csv")
    a.db.session.add(real)
    a.db.session.commit()
    sync = Mock(side_effect=AssertionError)
    monkeypatch.setattr(a, "collect_lms_assignments_for_user", sync)
    with monkeypatch.context() as m:
        m.setattr(access.demo, "sample_plan", Mock(side_effect=RuntimeError))
        assert claim(one, value).status_code == 503
    assert a.SampleCode.query.one().used == 0
    assert not a.SampleWorkspace.query.count()
    for client in (one, two):
        assert claim(client, value).status_code == 303
        page = client.get("/testdata")
        assert b"Sample workspace" in page.data and b"Real fixture" not in page.data
        assert b"Sample grade" in page.data and b"dm-block" in page.data
    assert one.post("/testdata", data=dict(action="save", user_id=other, done="calc-rr")).status_code == 303
    assert a.db.session.get(a.SampleWorkspace, uid).completed == ["calc-rr"]
    assert a.db.session.get(a.SampleWorkspace, other).completed == []
    assert one.post("/testdata", data=dict(action="reset")).status_code == 400
    assert one.post("/testdata", data=dict(action="reset", confirm="yes")).status_code == 303
    assert not a.db.session.get(a.SampleWorkspace, uid).completed
    assert not real.done and a.ManualTask.query.filter_by(user_id=uid).count() == 1
    assert notifications_glue._plan_payloads_for([uid, other]) == {uid: None, other: None}
    sync.assert_not_called()


def test_concurrent(tmp_path):
    app = Flask(__name__)
    app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite:///" + str(tmp_path / "race.db")
    db = SQLAlchemy(app)

    class User(db.Model):
        __tablename__ = "users"
        id = db.Column(db.Integer, primary_key=True)

    code, space = access.register(db)
    value = secrets.token_urlsafe(32)
    with app.app_context():
        User.__table__.create(db.engine)
        for _ in range(2):
            apply_sample_migrations(db, code, space)
        db.session.add_all([User(id=1), User(id=2), code(digest=access.digest(value), capacity=1)])
        db.session.commit()
    gate = Barrier(2)

    def attempt(uid):
        with app.app_context():
            gate.wait(timeout=5)
            return access.redeem(db, code, space, uid, value)

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(attempt, [1, 2])) == [False, True]
    with app.app_context():
        assert code.query.one().used == space.query.count() == 1


@pytest.mark.parametrize("field,value", [
    ("name", ""), ("message", "x" * 4001), ("email", "bad"),
    ("email", "a@example.test\r\nBcc:x"), ("kind", "Other"),
    ("profile", "javascript:alert(1)"), ("profile", "https://user@host.test"),
])
def test_validation(field, value):
    response = a.app.test_client().post("/partner", data={**FORM, field: value})
    assert response.status_code == 400
    a._send_email.assert_not_called()


def test_public(monkeypatch):
    client = a.app.test_client()
    assert b"Sign in" in client.get("/testdata").data
    assert claim(client, secrets.token_urlsafe(32)).status_code == 401
    assert b"Partner with IntelliPlan" in client.get("/partner").data
    assert b"sent for review" in client.post("/partner", data=FORM).data
    a._send_email.assert_called_once()
    a._send_email.return_value = False
    response = client.post("/partner", data={**FORM, "message": "<script>bad()</script>"})
    assert response.status_code == 503 and b"&lt;script&gt;" in response.data
    monkeypatch.delenv("RESEND_API_KEY")
    assert b"not configured" in client.get("/partner").data
    assert client.post("/partner", data=FORM).status_code == 503
    assert a._send_email.call_count == 2


def test_throttle():
    client = a.app.test_client()
    for _ in range(5):
        client.post("/partner", data=FORM)
    assert client.post("/partner", data=FORM).status_code == 429
    assert a._send_email.call_count == 5


def test_return_and_csrf(monkeypatch):
    _, uid = account(monkeypatch)
    user = a.db.session.get(a.User, uid)
    password = secrets.token_urlsafe()
    user.password_hash = a.bcrypt.generate_password_hash(password).decode()
    a.db.session.commit()
    client = a.app.test_client()
    client.get("/login/account?sample=1")
    result = client.post("/login/account", data={"email": user.email, "password": password})
    assert result.location == "/testdata"
    assert client.post("/testdata", data={"action": "reset", "confirm": "yes"}).status_code == 403
    assert client.post("/testdata", headers={"Origin": "https://example.invalid"},
                       data={"action": "redeem"}).status_code == 403


def test_throttle_codes(monkeypatch):
    admin, _ = account(monkeypatch, True)
    for _ in range(12):
        assert admin.post(ADMIN, data={"action": "create", "limit": -1}).status_code == 400
    assert admin.post(ADMIN, data={"action": "create"}).status_code == 429
    client, _ = account(monkeypatch)
    for _ in range(10):
        assert claim(client, secrets.token_urlsafe(32)).status_code == 400
    assert claim(client, secrets.token_urlsafe(32)).status_code == 429


def test_reveal_failure_rolls_back(monkeypatch):
    admin, _ = account(monkeypatch, True)
    with monkeypatch.context() as m:
        m.setattr(access, "render_template", Mock(side_effect=RuntimeError))
        assert admin.post(ADMIN, data=dict(action="create")).status_code == 503
    assert a.SampleCode.query.count() == 0
    generate(admin)


def test_entitlement_lifecycle(monkeypatch):
    from flask_login import login_user

    admin, _ = account(monkeypatch, True)
    one, uid = account(monkeypatch)
    first = generate(admin)
    second = generate(admin)
    assert claim(one, first).status_code == 303
    assert claim(one, second).status_code == 303
    assert a.SampleCode.query.filter_by(digest=access.digest(second)).one().used == 0
    code = a.SampleCode.query.filter_by(digest=access.digest(first)).one()
    admin.post(ADMIN, data=dict(action="revoke", id=code.id))
    assert b"Sample workspace" in one.get("/testdata").data
    with a.app.test_request_context():
        login_user(a.db.session.get(a.User, uid))
        a._account_delete_impl()
    a.db.session.expire_all()
    assert a.db.session.get(a.User, uid) is None
    assert not a.SampleWorkspace.query.count()
    assert a.SampleCode.query.filter_by(digest=access.digest(first)).one().used == 1


def test_failed_commit(monkeypatch):
    from sqlalchemy.exc import SQLAlchemyError

    admin, _ = account(monkeypatch, True)
    client, _ = account(monkeypatch)
    value = generate(admin)
    commit = a.db.session.commit

    def fail_workspace_commit():
        # Leave Flask-Session's independent cookie persistence transaction alone.
        if any(isinstance(row, a.SampleWorkspace) for row in a.db.session.new):
            raise SQLAlchemyError
        return commit()

    with monkeypatch.context() as m:
        m.setattr(a.db.session, "commit", fail_workspace_commit)
        assert claim(client, value).status_code == 503
    assert not a.SampleWorkspace.query.count()
    assert a.SampleCode.query.one().used == 0
    assert claim(client, value).status_code == 303


def test_import_refresh_cannot_replace_sample(monkeypatch):
    admin, _ = account(monkeypatch, True)
    client, uid = account(monkeypatch)
    assert claim(client, generate(admin)).status_code == 303
    assert client.post("/testdata", data=dict(action="save", done="bio-lab")).status_code == 303
    assert not a.LinkedAccount.query.filter_by(user_id=uid).count()
    assert client.get("/api/import/status").get_json()["sources"] == {}
    for source in ("scraper:canvas", "scraper:studentvue"):
        owner = {"user_id": uid, "guest_session_id": None}
        a._persist_import([{"title": "Real fixture"}], [{"course": "Imported"}],
                          source=source, owner=owner)
        assert client.get("/api/import/status").get_json()["sources"] == {
            source: {"assignments": 1, "grades": 1}}
        assert b"Real fixture" not in client.get("/testdata").data
        a._persist_import([], [], source=source, owner=owner)
        assert not a.ImportedGrade.query.filter_by(user_id=uid).count()
        assert a.db.session.get(a.SampleWorkspace, uid).completed == ["bio-lab"]


def test_temporary_student_signs_in_replans_and_resets(monkeypatch):
    admin, _ = account(monkeypatch, True)
    invite = generate(admin)
    _, uid = account(monkeypatch)
    student = a.db.session.get(a.User, uid)
    password = secrets.token_urlsafe()
    student.password_hash = a.bcrypt.generate_password_hash(password).decode()
    a.db.session.commit()

    client = a.app.test_client()
    client.get("/login/account?sample=1")
    login = client.post("/login/account", data={"email": student.email, "password": password})
    assert login.location == "/testdata"
    assert claim(client, invite).status_code == 303
    initial = client.get("/testdata").data
    assert b"Plani" in initial and b"Use 25 min" in initial
    changed = client.post("/testdata", data=dict(action="save", window="short", focus="15",
                                                  done="bio-quiz"), follow_redirects=True)
    assert b"Use 15 min" in changed.data
    assert b"still need a time slot" in changed.data
    assert b'value="bio-quiz" checked' in changed.data
    assert client.get("/testdata?window=bogus").status_code == 400
    assert client.post("/testdata", data=dict(action="save", focus="-1")).status_code == 400
    reset = client.post("/testdata", data=dict(action="reset", confirm="yes"), follow_redirects=True)
    assert b"Use 25 min" in reset.data
    assert b'value="bio-quiz" checked' not in reset.data
    assert not a.LinkedAccount.query.filter_by(user_id=uid).count()
    assert not a.SavedSchedule.query.filter_by(user_id=uid).count()
    a._send_email.assert_not_called()
