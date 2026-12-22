from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Barrier, Event
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import pytest
from flask import Flask, g
from flask_login import current_user
from flask_sqlalchemy import SQLAlchemy

import App
import chatbot_api
import desktop_auth
from intelliplan.api.extension_pairing import APPROVAL_SESSION_KEY
from intelliplan.learning import policy
from intelliplan.models.active_session import register
from intelliplan.repositories.active_sessions import ActiveSessionInProgress, ActiveSessionRepository
from time_utils import utcnow


PREFIX = "/api/extension/active"
START = {"title": "Synthetic calculus review", "planned_minutes": 20}
ORIGIN = "chrome-extension://" + "a" * 32
PAIR = "/extension/pair"
EXCHANGE = "/api/extension/pair/exchange"
EXTENSION_ID = "a" * 32
TUTOR = "/api/extension/tutor"
QUESTION = {"messages": [{"role": "user", "content": "What does a fraction represent?"}]}


def bearer(token):
    return {"Authorization": f"Bearer {token}", "Origin": ORIGIN}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setitem(App.app.config, "TESTING", True)
    monkeypatch.setattr(App.limiter, "enabled", False)
    with App.app.app_context():
        App.db.create_all()
    return App.app.test_client()


@pytest.fixture
def accounts(client):
    def create():
        user = App.User(email=f"companion+{uuid4().hex}@example.test", birth_year=1990)
        App.db.session.add(user)
        App.db.session.flush()
        token = uuid4().hex
        App.db.session.add(App.ExtensionToken(user_id=user.id, token=token))
        return user.id, token

    with App.app.app_context():
        first, second = create(), create()
        App.db.session.commit()

    try:
        yield first, second
    finally:
        with App.app.app_context():
            ids = [first[0], second[0]]
            for model in (App.StudentSignal, App.TaskFeedback, App.ActiveSession,
                          App.FocusShieldSettings, App.DesktopPair, App.ExtensionToken, App.DesktopAuthCode):
                model.query.filter(model.user_id.in_(ids)).delete(synchronize_session=False)
            App.User.query.filter(App.User.id.in_(ids)).delete(synchronize_session=False)
            App.db.session.commit()


def set_browser_session(client, user_id):
    with client.session_transaction() as cookie:
        cookie["_user_id"] = str(user_id)
        cookie["_fresh"] = True
        cookie["session_epoch"] = 0


def test_companion_session_lifecycle_is_shared_with_web(client, accounts):
    (user_id, token), (other_id, _) = accounts
    headers = bearer(token)
    assert client.get(f"{PREFIX}/current", headers=headers).get_json()["session"] is None

    response = client.post(f"{PREFIX}/start", json={**START, "user_id": other_id, "focus_enabled": True},
                           headers=headers)
    assert response.status_code == 201
    assert response.headers["Cache-Control"] == "no-store"
    session = response.get_json()["session"]
    assert session["state"] == "running"
    assert "focus" not in session
    path = f"{PREFIX}/{session['id']}"
    repeated = client.post(f"{PREFIX}/start", json=START, headers=headers)
    assert repeated.status_code == 409
    assert repeated.get_json()["session"]["id"] == session["id"]

    payload = {"state": "paused", "pause_count": 1, "active_seconds": 0, "paused_seconds": 0}
    paused = client.post(f"{path}/heartbeat", json=payload, headers=headers)
    assert paused.status_code == 200
    assert paused.get_json()["session"]["state"] == "paused"
    assert paused.get_json()["session"]["paused_at"]
    browser = App.app.test_client()
    set_browser_session(browser, user_id)
    web = browser.get("/api/active/current").get_json()["session"]
    assert (web["id"], web["state"], web["focus"]["enabled"]) == (session["id"], "paused", False)

    resumed = client.post(f"{path}/heartbeat", json={**payload, "state": "running"}, headers=headers)
    assert resumed.status_code == 200
    assert resumed.get_json()["session"]["state"] == "running"

    finished = client.post(f"{path}/finish", json={"completed": True}, headers=headers)
    assert finished.status_code == 200
    assert finished.get_json()["session"]["state"] == "completed"
    assert client.post(f"{path}/heartbeat", json=payload, headers=headers).status_code == 409
    replay = client.post(f"{path}/finish", json={"completed": False}, headers=headers)
    assert replay.status_code == 200
    assert replay.get_json()["session"]["completed_work"] is True
    assert browser.get("/api/active/current").get_json()["session"] is None

    with App.app.app_context():
        signals = App.StudentSignal.query.filter_by(user_id=user_id, subject_ref=str(session["id"])).all()
        assert {signal.kind for signal in signals} == {"active_session_started", "active_session_finished"}
        assert len(signals) == 2


def test_companion_requires_bearer_and_uses_its_owner(client, accounts):
    (owner_id, token), (_, other_token) = accounts
    response = client.post(f"{PREFIX}/start", json=START, headers=bearer(token))
    session_id = response.get_json()["session"]["id"]
    set_browser_session(client, owner_id)

    for headers in ({}, bearer("invalid-token"), {"X-Extension-Token": token}):
        assert client.get(f"{PREFIX}/current", headers=headers).status_code == 401

    headers = bearer(other_token)
    assert client.get(f"{PREFIX}/current", headers=headers).get_json()["session"] is None
    for action in ("heartbeat", "finish"):
        response = client.post(f"{PREFIX}/{session_id}/{action}", json={}, headers=headers)
        assert response.status_code == 404

    for private_route in ("focus-permission", "next", "stats", f"{session_id}/forfeit"):
        assert client.get(f"{PREFIX}/{private_route}", headers=bearer(token)).status_code == 404


def test_companion_requires_study_policy_and_valid_account(client, accounts, monkeypatch):
    (user_id, token), (teacher_id, teacher_token) = accounts
    with App.app.app_context():
        App.db.session.get(App.User, teacher_id).role = "teacher"
        App.db.session.commit()
    headers = bearer(token)
    decide = policy.decision
    monkeypatch.setattr(policy, "decision", lambda user, key:
                        (False, "institution_policy") if (user.id, key) == (user_id, "study")
                        else decide(user, key))
    response = client.get(f"{PREFIX}/current", headers=headers)
    assert response.status_code == 403
    assert response.get_json()["error"] == "institution_policy"
    assert client.get(f"{PREFIX}/current", headers=bearer(teacher_token)).status_code == 403

    with App.app.app_context():
        App.db.session.get(App.User, user_id).birth_year = datetime.now().year - 8
        App.db.session.commit()
    assert client.get(f"{PREFIX}/current", headers=headers).status_code == 401


def test_companion_validates_mutations(client, accounts):
    (_, token), _ = accounts
    headers = bearer(token)
    for payload in ({"planned_minutes": 20}, {"title": START["title"]}):
        assert client.post(f"{PREFIX}/start", json=payload, headers=headers).status_code == 400
    session_id = client.post(f"{PREFIX}/start", json=START, headers=headers).get_json()["session"]["id"]
    path = f"{PREFIX}/{session_id}"
    bad_pauses = ({"state": "paused"}, {"state": "paused", "pause_count": 10**20},
                  {"state": "unknown", "pause_count": 0})
    for payload in bad_pauses:
        assert client.post(f"{path}/heartbeat", json=payload, headers=headers).status_code == 400
    assert client.post(f"{path}/finish", json={"completed": "false"}, headers=headers).status_code == 400
    assert client.get(f"{PREFIX}/current", headers=headers).get_json()["session"]["state"] == "running"


def test_web_can_opt_into_non_replacing_start(client, accounts):
    (user_id, token), _ = accounts
    response = client.post(f"{PREFIX}/start", json=START, headers=bearer(token))
    session_id = response.get_json()["session"]["id"]
    set_browser_session(client, user_id)
    assert client.get("/api/active/current").get_json()["supports_atomic_start"] is True

    path = "/api/active/start"
    response = client.post(path, json={**START, "if_no_active": "true"})
    assert response.status_code == 400
    response = client.post(path, json={**START, "if_no_active": True})
    assert response.status_code == 409
    assert response.get_json()["session"]["id"] == session_id

    response = client.post(path, json=START)
    assert response.status_code == 201
    assert response.get_json()["session"]["id"] != session_id


@pytest.mark.parametrize("first_replaces_active", [False, True])
def test_conditional_start_keeps_the_first_concurrent_session(tmp_path, first_replaces_active):
    app = Flask(__name__)
    app.config["SQLALCHEMY_DATABASE_URI"] = f"sqlite:///{(tmp_path / 'study.db').as_posix()}"
    db = SQLAlchemy(app)

    class User(db.Model):
        __tablename__ = "users"
        id = db.Column(db.Integer, primary_key=True)

    session_model, focus_model = register(db)
    with app.app_context():
        db.create_all()
        db.session.add(User(id=1))
        db.session.commit()

    writes_started = Barrier(2, timeout=5)
    first_has_transaction = Event()
    second_attempted_write = Event()

    class FirstStart(ActiveSessionRepository):
        def _expire_stale(self, *args, **kwargs):
            result = super()._expire_stale(*args, **kwargs)
            first_has_transaction.set()
            writes_started.wait()
            assert second_attempted_write.wait(5)
            return result

    class SecondStart(ActiveSessionRepository):
        def _expire_stale(self, *args, **kwargs):
            second_attempted_write.set()
            return super()._expire_stale(*args, **kwargs)

    def start(repo_type, title, replace_active):
        with app.app_context():
            repo = repo_type(session_model, focus_model, db.session)
            try:
                row = repo.start(user_id=1, guest_id=None, title=title, planned_minutes=20,
                                 replace_active=replace_active)
            except ActiveSessionInProgress as exc:
                return False, exc.session.id
            return True, row.id

    with ThreadPoolExecutor(max_workers=2) as workers:
        first = workers.submit(start, FirstStart, "First session", first_replaces_active)
        assert first_has_transaction.wait(5)
        second = workers.submit(start, SecondStart, "Later companion", False)
        writes_started.wait()
        created, session_id = first.result(timeout=10)
        assert created is True
        assert second.result(timeout=10) == (False, session_id)

    with app.app_context():
        session = session_model.query.one()
        assert (session.id, session.title, session.state) == (session_id, "First session", "running")


@pytest.fixture
def pairing(monkeypatch):
    monkeypatch.setenv("EXTENSION_PAIRING_ALLOWED_ORIGINS", ORIGIN)
    verifier = desktop_auth.new_verifier()
    return verifier, {
        "extension_id": EXTENSION_ID,
        "code_challenge": desktop_auth.challenge_for(verifier),
        "state": desktop_auth.new_verifier(),
    }


def approve_pairing(client, parameters):
    screen = client.get(PAIR, query_string=parameters)
    assert screen.status_code == 200
    assert b"Connect extension" in screen.data
    assert screen.headers["X-Frame-Options"] == "DENY"
    assert "frame-ancestors 'none'" in screen.headers["Content-Security-Policy"]
    assert f"form-action 'self' https://{EXTENSION_ID}.chromiumapp.org/pair" in screen.headers[
        "Content-Security-Policy"]
    assert screen.headers["Cache-Control"] == "no-store"
    with client.session_transaction() as cookie:
        csrf = cookie[APPROVAL_SESSION_KEY]["csrf"]
    origin = f"{client.application.config['PREFERRED_URL_SCHEME']}://localhost"
    approval = client.post(PAIR, data={"csrf_token": csrf}, headers={"Origin": origin})
    assert approval.status_code == 303
    assert approval.headers["Referrer-Policy"] == "no-referrer"
    callback = urlsplit(approval.headers["Location"])
    assert (callback.scheme, callback.netloc, callback.path) == (
        "https", f"{EXTENSION_ID}.chromiumapp.org", "/pair")
    params = parse_qs(callback.query)
    assert params["state"] == [parameters["state"]]
    return {"extension_id": EXTENSION_ID, "code": params["code"][0]}


def test_browser_pairing_exchanges_once_for_a_fresh_extension_token(client, accounts, pairing):
    (user_id, old_token), _ = accounts
    verifier, params = pairing
    hint = client.get(PAIR, query_string=params)
    assert b"Open IntelliPlan sign-in" in hint.data
    set_browser_session(client, user_id)
    grant = {**approve_pairing(client, params), "verifier": verifier}

    extension = App.app.test_client()
    desktop = extension.post("/api/desktop/auth/exchange", json=grant)
    assert desktop.status_code == 400

    response = extension.post(EXCHANGE, json=grant)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    token = response.get_json()["token"]
    assert token != old_token
    assert extension.get(f"{PREFIX}/current", headers=bearer(token)).status_code == 200
    assert extension.post(EXCHANGE, json=grant).status_code == 400
    assert extension.get(f"{PREFIX}/current").status_code == 401


def test_browser_pairing_requires_an_allowed_id_and_same_origin_approval(client, accounts, pairing, monkeypatch):
    (user_id, _), _ = accounts
    _, params = pairing
    set_browser_session(client, user_id)
    monkeypatch.delenv("EXTENSION_PAIRING_ALLOWED_ORIGINS")
    assert client.get(PAIR, query_string=params).status_code == 400
    monkeypatch.setenv("EXTENSION_PAIRING_ALLOWED_ORIGINS", ORIGIN)
    assert client.get(PAIR, query_string={**params, "extension_id": EXTENSION_ID + ".evil.test"}).status_code == 400
    assert client.get(PAIR, query_string=params).status_code == 200
    with client.session_transaction() as cookie:
        csrf = cookie[APPROVAL_SESSION_KEY]["csrf"]
    assert client.post(PAIR, data={"csrf_token": csrf}, headers={"Origin": ORIGIN}).status_code == 403
    assert client.post(PAIR, data={"csrf_token": csrf}).status_code == 403
    origin = f"{client.application.config['PREFERRED_URL_SCHEME']}://localhost"
    assert client.post(PAIR, data={"csrf_token": "a" * 43},
                       headers={"Origin": origin}).status_code == 403
    with App.app.app_context():
        assert App.DesktopAuthCode.query.filter_by(user_id=user_id).count() == 0


@pytest.mark.parametrize("invalidated_by", ["wrong_verifier", "expiry", "credential_reset", "blocked_policy"])
def test_browser_pairing_rejects_an_invalidated_grant(client, accounts, pairing, monkeypatch, invalidated_by):
    (user_id, _), _ = accounts
    verifier, params = pairing
    set_browser_session(client, user_id)
    grant = {**approve_pairing(client, params), "verifier": verifier}
    if invalidated_by == "wrong_verifier":
        grant["verifier"] = desktop_auth.new_verifier()
    elif invalidated_by == "blocked_policy":
        monkeypatch.setattr(policy, "decision", lambda user, key: (False, "institution_policy"))
    else:
        with App.app.app_context():
            if invalidated_by == "expiry":
                ticket = App.DesktopAuthCode.query.filter_by(user_id=user_id).one()
                ticket.created_at = utcnow() - timedelta(minutes=3)
            else:
                App.db.session.get(App.User, user_id).session_epoch = 1
            App.db.session.commit()

    response = App.app.test_client().post(EXCHANGE, json=grant)
    assert response.status_code == 400
    assert response.get_json() == {"error": "invalid_code"}
    with App.app.app_context():
        assert App.ExtensionToken.query.filter_by(user_id=user_id).count() == 1


@pytest.fixture
def tutor_provider(accounts, monkeypatch):
    called = []

    def reply(**kwargs):
        called.append((current_user.id, g.learning_actor.id, kwargs["messages"]))
        return "Consider how many equal parts make up the whole."

    monkeypatch.setattr(chatbot_api, "_safety_check_user_message", lambda *_: None)
    monkeypatch.setattr(chatbot_api, "_safety_check_assistant_reply", lambda *_: None)
    monkeypatch.setattr(chatbot_api, "_prepare_adaptive_turn", lambda *_: None)
    monkeypatch.setattr(chatbot_api, "_premium_tutor_turn", lambda *_: None)
    monkeypatch.setattr(chatbot_api, "_llm_chat", reply)
    monkeypatch.setattr("learning_graph_glue._learning_graph_on_tutor_interaction", lambda *_: None)

    try:
        yield called
    finally:
        with App.app.app_context():
            ids = [user_id for user_id, _ in accounts]
            chatbot_api._ensure_tutor_memory_table()
            for table in (chatbot_api._TUTOR_CONVO_TABLE, chatbot_api._TUTOR_MEMORY_TABLE):
                App.db.session.execute(table.delete().where(table.c.user_id.in_(ids)))
            chatbot_api.ai_firewall.ensure_tables()
            quota = chatbot_api.ai_firewall.QUOTA_TABLE
            App.db.session.execute(quota.delete().where(quota.c.subject.in_([f"user:{uid}" for uid in ids])))
            App.db.session.commit()


def test_extension_tutor_shares_owned_history_and_quota(client, accounts, tutor_provider, monkeypatch):
    (owner_id, token), (other_id, other_token) = accounts
    headers = bearer(token)
    monkeypatch.setitem(App.app.config, "FREE_TUTOR_MESSAGES_PER_MONTH", 2)

    response = client.post(TUTOR, headers=headers, json=QUESTION)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert "Set-Cookie" not in response.headers
    convo_id = response.get_json()["conversation_id"]
    assert response.get_json()["reply"] == "Consider how many equal parts make up the whole."

    payload = {"conversation_id": convo_id, "messages": [{"role": "user", "content": "Can you give an example?"}]}
    response = client.post(TUTOR, headers=bearer(other_token), json=payload)
    assert response.status_code == 404
    assert response.get_json()["error"] == "conversation_not_found"
    assert len(tutor_provider) == 1

    response = client.post(TUTOR, headers=headers, json=payload)
    assert response.status_code == 200
    assert response.get_json()["conversation_id"] == convo_id
    assert all(reported_owner == policy_owner == owner_id for reported_owner, policy_owner, _ in tutor_provider)
    sent = tutor_provider[-1][2]
    assert any(m["content"] == QUESTION["messages"][0]["content"] for m in sent)

    response = client.post(TUTOR, headers=headers, json=payload)
    assert response.status_code == 429
    assert response.get_json()["limit_type"] == "tutor_messages"
    assert len(tutor_provider) == 2
    with App.app.app_context():
        owner = App.db.session.get(App.User, owner_id)
        other = App.db.session.get(App.User, other_id)
        assert (owner.monthly_tutor_messages, other.monthly_tutor_messages) == (2, 0)
        assert chatbot_api.ai_firewall.usage_snapshot(other)["requests_today"] == 0

    assert client.get(f"/api/tutor/conversations/{convo_id}", headers=headers).status_code == 404
    assert client.post("/api/tutor", headers=headers, json=QUESTION).status_code == 401
    assert client.post(TUTOR, json=QUESTION).status_code == 401
    web = App.app.test_client()
    set_browser_session(web, owner_id)
    assert len(web.get(f"/api/tutor/conversations/{convo_id}").get_json()["messages"]) == 4


def test_extension_tutor_refuses_cookies_and_revoked_tokens(client, accounts, tutor_provider):
    (user_id, token), (_, other_token) = accounts
    headers = bearer(token)
    set_browser_session(client, user_id)
    no_cookies = App.app.test_client()
    for credential in ({}, headers, bearer(other_token)):
        assert client.post(TUTOR, headers=credential, json=QUESTION).status_code == 401

    remember_cookie = App.app.config.get("REMEMBER_COOKIE_NAME", "remember_token")
    no_cookies.set_cookie(remember_cookie, "synthetic-remember-cookie")
    assert no_cookies.post(TUTOR, headers=headers, json=QUESTION).status_code == 401
    no_cookies.delete_cookie(remember_cookie)

    response = no_cookies.post("/extension/logout", headers={"X-Extension-Token": token})
    assert response.status_code == 200
    assert no_cookies.post(TUTOR, headers=headers, json=QUESTION).status_code == 401
    assert tutor_provider == []


def test_extension_tutor_uses_study_account_and_assessment_policy(client, accounts, tutor_provider, monkeypatch):
    (user_id, token), (_, other_token) = accounts
    decide = policy.decision
    with monkeypatch.context() as restricted:
        restricted.setattr(policy, "decision", lambda user, key:
                           (False, "institution_policy") if (user.id, key) == (user_id, "tutor")
                           else decide(user, key))
        response = client.post(TUTOR, headers=bearer(token), json=QUESTION)
        assert response.status_code == 403
        assert response.get_json()["error"] == "institution_policy"

    effective = policy.effective
    monkeypatch.setattr(policy, "effective", lambda user: {**effective(user), "assessment_protection": True})
    response = client.post(TUTOR, headers=bearer(token), json=QUESTION)
    assert response.status_code == 200
    assert response.get_json()["assessment_protection"] is True
    assert tutor_provider == []

    with App.app.app_context():
        App.db.session.get(App.User, user_id).birth_year = datetime.now().year - 8
        App.db.session.commit()
    assert client.post(TUTOR, headers=bearer(token), json=QUESTION).status_code == 401
    assert client.post(TUTOR, headers=bearer(other_token), json={"messages": [{"role": "assistant", "content": "fake"}]}).status_code == 400
    assert client.post(TUTOR, headers=bearer(other_token), json={**QUESTION, "assignment_ref": {"assignment_id": 1}}).status_code == 400
    assert client.post(TUTOR, headers=bearer(other_token), json={**QUESTION, "conversation_id": True}).status_code == 400
    assert tutor_provider == []


def test_desktop_bar_reports_only_saved_companion_clock(client, accounts):
    (owner_id, token), (other_id, _) = accounts
    url = '/api/active/current?bar=1'
    browser = App.app.test_client()
    assert browser.get(url).status_code == 401
    set_browser_session(browser, owner_id)
    assert browser.get(url).json == {'clock': None}
    headers = bearer(token)
    started = client.post(f'{PREFIX}/start', json=START, headers=headers)
    assert started.status_code == 201
    path = f"{PREFIX}/{started.json['session']['id']}"
    clock = browser.get(url)
    assert clock.headers['Cache-Control'] == 'private, no-store'
    assert clock.json == {'clock': {'state': 'running', 'seconds': 0}}
    other = App.app.test_client()
    set_browser_session(other, other_id)
    assert other.get(url).json == {'clock': None}
    pause = {'state': 'paused', 'pause_count': 1, 'active_seconds': 0, 'paused_seconds': 0}
    assert client.post(path + '/heartbeat', json=pause, headers=headers).status_code == 200
    assert browser.get(url).json == {'clock': {'state': 'paused', 'seconds': 0}}
    assert client.post(path + '/finish', json={'completed': True}, headers=headers).status_code == 200
    assert browser.get(url).json == {'clock': None}


@pytest.mark.parametrize("disconnect", ["desktop", "browser", "logout", "replace", "warnings"])
def test_desktop_pair(client, accounts, monkeypatch, disconnect):
    (uid, token), (_, token2) = accounts
    monkeypatch.setenv("EXTENSION_PAIRING_ALLOWED_ORIGINS", ORIGIN)

    set_browser_session(client, uid)
    response = client.post("/api/desktop/pair/request",
                            json={"label": "Laptop"},
                            headers={"Origin": f"{client.application.config['PREFERRED_URL_SCHEME']}://localhost", "X-Plani-Pair": "1"})
    assert response.status_code == 201
    desktop = response.get_json()
    assert response.headers["Cache-Control"] == "no-store"
    rid = response.get_json()["requestId"]

    res1 = client.post("/api/extension/desktop/pending", headers=bearer(token)).get_json()
    assert any(r["requestId"] == rid for r in res1["requests"])

    res2 = client.post("/api/extension/desktop/pending", headers=bearer(token2)).get_json()
    assert len(res2["requests"]) == 0

    claim = {"requestId": rid, "label": "School"}
    path = "/api/extension/desktop/claim"
    assert client.post(path, json=claim, headers=bearer(token2)).status_code == 403
    assert client.post(path, json=claim, headers={"Authorization": "Bearer " + token}).status_code == 403
    response = client.post("/api/extension/desktop/claim",
                            json={"requestId": rid, "label": "School"}, headers=bearer(token))
    assert response.status_code == 201

    browser = response.get_json()
    guest = client.application.test_client().get(f"/extension/desktop/approve/{rid}")
    assert "Sign in to IntelliPlan" in guest.text
    assert desktop["comparison"] not in guest.text
    assert client.post(path, json=claim, headers=bearer(token)).status_code == 403
    response = client.get(f"/extension/desktop/approve/{rid}")
    assert desktop["comparison"] in response.text
    assert browser["registration"] not in response.text
    assert response.status_code == 200

    with client.session_transaction() as cookie:
        csrf = cookie['desktop_approval']['csrf']

    response = client.post(f"/extension/desktop/approve/{rid}",
                            data={"csrf_token": csrf, "confirm": "yes"},
                            headers={"Origin": f"{client.application.config['PREFERRED_URL_SCHEME']}://localhost"})
    assert response.status_code == 200

    response = client.post(f"/extension/desktop/approve/{rid}",
                            data={"csrf_token": csrf, "confirm": "yes"},
                            headers={"Origin": f"{client.application.config['PREFERRED_URL_SCHEME']}://localhost"})
    assert response.status_code == 403

    res_final = client.post("/api/extension/desktop/pending", headers=bearer(token)).get_json()
    assert len(res_final["requests"]) == 0

    web = {**bearer(token), "X-Plani-Registration": browser["registration"]}
    pc = {"Origin": f"{client.application.config['PREFERRED_URL_SCHEME']}://localhost",
          "X-Plani-Pair": "1", "X-Plani-Registration": desktop["registration"]}
    web_url, pc_url = "/api/extension/desktop/", "/api/desktop/pair/"
    status = client.post(web_url + "status", headers=web).get_json()
    assert status["label"] == "Laptop"
    pair = status["pairId"]
    assert client.post(pc_url + "status", headers=pc, json={}).get_json() == {"pairId": pair, "label": "School"}
    assert client.post(web_url + "status", headers=bearer(token)).status_code == 403
    url, headers = (pc_url, pc) if disconnect == "desktop" else (web_url, web)
    assert client.post(url + "disconnect", headers=headers, json={"pairId": "stale"}).status_code == 403
    if disconnect == "warnings":
        def warning_plan():
            return client.post(web_url + "warnings", headers=web, json={"pairId": pair}).get_json()

        assert client.post(web_url + "warnings", headers=web, json={"pairId": "old"}).status_code == 403
        assert warning_plan() == {"available": False}
        active = client.post(PREFIX + "/start", headers=web, json=START).get_json()["session"]
        first = warning_plan()
        assert set(first) == {"available", "sessionRef", "targets"}
        assert first["available"] and first["targets"] and len(first["sessionRef"]) == 64
        assert warning_plan() == first
        from datetime import timedelta
        with App.app.app_context():
            settings = App.FocusShieldSettings(user_id=uid, enabled=False, blocklist_json='["games.example"]')
            App.db.session.add(settings)
            App.db.session.commit()
        assert warning_plan() == {"available": False}
        with App.app.app_context():
            settings = App.FocusShieldSettings.query.filter_by(user_id=uid).one()
            settings.enabled = True
            settings.break_block_key = f"active-{active['id']}"
            settings.break_until = utcnow() + timedelta(minutes=3)
            App.db.session.commit()
        assert warning_plan() == {"available": False}
        with App.app.app_context():
            settings = App.FocusShieldSettings.query.filter_by(user_id=uid).one()
            settings.break_until = None
            App.db.session.commit()
        assert warning_plan()["targets"] == ["games.example"]
        study = f"{PREFIX}/{active['id']}"
        payload = {"state": "paused", "pause_count": 1, "active_seconds": 0, "paused_seconds": 0}
        assert client.post(study + "/heartbeat", headers=web, json=payload).status_code == 200
        assert warning_plan() == {"available": False}
        payload["state"] = "running"
        assert client.post(study + "/heartbeat", headers=web, json=payload).status_code == 200
        assert warning_plan()["sessionRef"] != first["sessionRef"]
        assert client.post(study + "/finish", headers=web, json={"completed": True}).status_code == 200
        assert warning_plan() == {"available": False}
        return
    if disconnect == "replace":
        replacement = client.post(pc_url + "request", headers=pc, json={"label": "Laptop"}).get_json()
        new_id = replacement["requestId"]
        claimed = client.post(path, headers=bearer(token), json={"requestId": new_id, "label": "Home"})
        new_web = {**bearer(token), "X-Plani-Registration": claimed.get_json()["registration"]}
        assert client.post(web_url + "status", headers=web).get_json() == status
        assert client.post(web_url + "status", headers=new_web).status_code == 403
        approve = f"/extension/desktop/approve/{new_id}"
        assert "replace the connection" in client.get(approve).text
        with client.session_transaction() as cookie:
            csrf = cookie["desktop_approval"]["csrf"]
        assert client.post(approve, data={"csrf_token": csrf, "confirm": "yes"},
                           headers={"Origin": pc["Origin"]}).status_code == 200
        assert client.post(web_url + "status", headers=web).status_code == 403
        assert client.post(web_url + "status", headers=new_web).get_json()["pairId"] != pair
        assert client.post(pc_url + "status", headers=pc, json={}).get_json()["label"] == "Home"
        return
    if disconnect == "logout":
        client.post("/logout")
    else:
        assert client.post(url + "disconnect", headers=headers, json={"pairId": pair}).status_code == 200
    assert client.post(web_url + "status", headers=web).status_code == 403
    assert client.post(pc_url + "status", headers=pc, json={}).status_code == 403


@pytest.mark.parametrize("invalid", ["expired", "revoked", "csrf", "wrong_account", "wrong_origin"])
def test_desktop_pair_denials(client, accounts, monkeypatch, invalid):
    (uid, token), (other, _) = accounts

    monkeypatch.setenv("EXTENSION_PAIRING_ALLOWED_ORIGINS", ORIGIN)
    set_browser_session(client, uid)

    origin = f"{client.application.config['PREFERRED_URL_SCHEME']}://localhost"

    resp = client.post("/api/desktop/pair/request",
                       json={"label": "Laptop"},
                       headers={"Origin": origin, "X-Plani-Pair": "1"})
    rid = resp.get_json()["requestId"]

    resp = client.post("/api/extension/desktop/claim",
                 json={"requestId": rid, "label": "School"},
                 headers=bearer(token))
    assert resp.status_code == 201

    resp = client.get(f"/extension/desktop/approve/{rid}")
    assert resp.status_code == 200

    with client.session_transaction() as cookie:
        csrf = cookie['desktop_approval']['csrf']

    if invalid == "expired":
        with App.app.app_context():
            App.DesktopPair.query.filter_by(request_id=rid).update({"expires_at": utcnow()})
            App.db.session.commit()

    elif invalid == "revoked":
        with App.app.app_context():
            App.ExtensionToken.query.filter_by(token=token).delete()
            App.db.session.commit()

    elif invalid == "csrf":
        csrf = "bad"

    elif invalid == "wrong_account":
        set_browser_session(client, other)

    elif invalid == "wrong_origin":
        origin = "https://other.example"

    resp = client.post(f"/extension/desktop/approve/{rid}",
                       data={"csrf_token": csrf, "confirm": "yes"},
                       headers={"Origin": origin})
    assert resp.status_code == 403


def test_pairing_form_browser(client, accounts, monkeypatch):
    sync_api = pytest.importorskip("playwright.sync_api")
    (uid, token), _ = accounts
    monkeypatch.setenv("EXTENSION_PAIRING_ALLOWED_ORIGINS", ORIGIN)
    set_browser_session(client, uid)
    origin = f"{client.application.config['PREFERRED_URL_SCHEME']}://localhost"
    result = client.post("/api/desktop/pair/request", json={"label": "Laptop"},
                         headers={"Origin": origin, "X-Plani-Pair": "1"}).get_json()
    rid = result["requestId"]
    client.post("/api/extension/desktop/claim", json={"requestId": rid, "label": "School"},
                headers=bearer(token))
    screen = client.get(f"/extension/desktop/approve/{rid}")
    approval_url = f"https://localhost/extension/desktop/approve/{rid}"
    expected_code = result["comparison"]
    origins = []
    with sync_api.sync_playwright() as p:
        from pathlib import Path
        if not Path(p.chromium.executable_path).exists():
            pytest.skip("Chromium is not installed")
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()

        def handler(route):
            request = route.request
            if request.url == approval_url:
                if request.method == "GET":
                    route.fulfill(
                        status=200,
                        content_type="text/html",
                        headers={
                            "Content-Security-Policy": screen.headers.get("Content-Security-Policy"),
                            "Referrer-Policy": screen.headers.get("Referrer-Policy"),
                        },
                        body=screen.text
                    )
                elif request.method == "POST":
                    origins.append(request.all_headers().get("origin"))
                    route.fulfill(
                        status=200,
                        content_type="text/html",
                        body="Connected"
                    )
            else:
                route.abort()

        page.route("**/*", handler)
        page.goto(approval_url)

        assert expected_code in page.locator("main").inner_text()
        page.get_by_role("button", name="Pair devices").click()

        page.wait_for_selector("text=Connected", timeout=5000)
        assert origins == ["https://localhost"]
        browser.close()


def test_companion_beta_identity(client, accounts, pairing, monkeypatch):
    import base64
    import hashlib
    import sys
    from pathlib import Path
    from intelliplan.api import overlay_beta as beta

    key = Path(__file__).resolve().parents[1] / "extension-companion/beta-public-key.txt"
    digest = hashlib.sha256(base64.b64decode(key.read_bytes())).hexdigest()[:32]
    assert beta.COMPANION_ID == ''.join(chr(97 + int(n, 16)) for n in digest)

    (uid, token), (other_uid, other_token) = accounts
    verifier, params = pairing
    params['extension_id'] = beta.COMPANION_ID
    monkeypatch.setattr(sys.modules[__name__], 'EXTENSION_ID', beta.COMPANION_ID)
    monkeypatch.setattr(sys.modules[__name__], 'ORIGIN', 'chrome-extension://' + beta.COMPANION_ID)
    monkeypatch.delenv('EXTENSION_PAIRING_ALLOWED_ORIGINS')
    with App.app.app_context():
        user = App.db.session.get(App.User, uid)
        monkeypatch.setattr(beta, 'OWNER_EMAIL', user.email)

    endpoint = '/api/extension/desktop/pending'
    for account, credential in [(other_uid, other_token), (uid, token)]:
        set_browser_session(client, account)
        assert client.get(PAIR, query_string=params).status_code == 400
        assert client.post(endpoint, headers=bearer(credential)).status_code == 403
    with App.app.app_context():
        App.db.session.get(App.User, uid).email_verified = True
        App.db.session.commit()
    grant = {**approve_pairing(client, params), "verifier": verifier}
    extension = App.app.test_client()
    response = extension.post(EXCHANGE, json=grant)
    assert response.status_code == 200
    assert extension.post(endpoint, headers=bearer(response.json['token'])).status_code == 200
    assert extension.post(endpoint, headers=bearer(other_token)).status_code == 403
    assert extension.post(EXCHANGE, json=grant).status_code == 400
