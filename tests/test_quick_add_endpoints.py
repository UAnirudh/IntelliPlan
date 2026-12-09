"""Quick-add over HTTP: every capture surface, one parser, one placement.

Pinned here:

* the web route saves a task, places it in the saved plan and answers with
  where it landed — the whole point versus "added";
* auth matches the rest of the app: session cookie (with the same-origin
  CSRF guard every write gets), Bearer app token on /api/v1 (no Origin, so
  the guard has nothing to check — that is the mobile/share-sheet path),
  X-Extension-Token on the extension route, and nothing for anyone else;
* the extension's old ``{title}`` body keeps working, now parsed.

The student's clock is pinned (Monday 9am) so placements are exact.
"""

import json
from datetime import datetime

import pytest

import App
from db_test_support import delete_identities_for
import plan_insert_glue
import quick_add_glue
from App import ExtensionToken, ManualCourse, ManualTask, SavedSchedule, User, db

NOW = datetime(2026, 10, 5, 9, 0)  # Monday
PASSWORD = "quick-add-pw-1"
EXT_TOKEN = "qa-ext-token-123"


@pytest.fixture
def client(monkeypatch):
    App.app.config["TESTING"] = True
    App.limiter.enabled = False
    monkeypatch.setattr(quick_add_glue, "student_now", lambda uid, hint=None: NOW)
    monkeypatch.setattr(plan_insert_glue, "student_now", lambda uid, hint=None: NOW)
    with App.app.test_client() as c:
        with App.app.app_context():
            db.create_all()
            _wipe()
        yield c
        with App.app.app_context():
            _wipe()
    App.limiter.enabled = True


def _wipe():
    ids = [u.id for u in User.query.filter(User.email.like("qa+%")).all()]
    if ids:
        for model in (ManualTask, SavedSchedule, ManualCourse, ExtensionToken):
            model.query.filter(model.user_id.in_(ids)).delete(synchronize_session=False)
    delete_identities_for(User.query.filter(User.email.like("qa+%")))
    User.query.filter(User.email.like("qa+%")).delete(synchronize_session=False)
    db.session.commit()


@pytest.fixture
def student():
    with App.app.app_context():
        u = User(email="qa+a@example.com", name="Quick", birth_year=2000,
                 parent_consent_granted=True,
                 password_hash=App.bcrypt.generate_password_hash(PASSWORD).decode())
        db.session.add(u)
        db.session.commit()
        db.session.add(ManualCourse(user_id=u.id, name="AP Biology"))
        db.session.add(ExtensionToken(user_id=u.id, token=EXT_TOKEN))
        db.session.commit()
        return u.id


def login(client, uid):
    with client.session_transaction() as sess:
        sess["_user_id"] = str(uid)
        sess["_fresh"] = True


def save_plan(uid, blocks=()):
    with App.app.app_context():
        db.session.add(SavedSchedule(user_id=uid, is_active=True, name="Plan", schedule_data=json.dumps({
            "schedule": [{"date": "2026-10-05", "day_name": "Monday", "blocks": list(blocks)}]})))
        db.session.commit()


def plan_blocks(uid):
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=uid, is_active=True).first()
        return [b for d in json.loads(row.schedule_data)["schedule"] for b in d["blocks"]]


# ── Web: session cookie ───────────────────────────────────────────────


def test_quick_add_saves_parses_and_says_where_it_landed(client, student):
    login(client, student)
    save_plan(student, [{"id": "b1", "assignment": "Math", "duration_minutes": 60,
                         "start_iso": "2026-10-05T17:00:00", "end_iso": "2026-10-05T18:00:00"}])
    r = client.post("/api/quick-add", json={"text": "bio lab due fri 2h"})
    assert r.status_code == 201, r.get_json()
    body = r.get_json()
    assert body["task"]["title"] == "Bio lab"
    assert body["task"]["due_date"] == "2026-10-09"
    assert body["task"]["course"] == "AP Biology"
    assert body["task"]["estimated_time"] == 120
    # Evening fallback window (5–10pm), after Math at 5–6: two hour sittings.
    assert body["placement"]["label"] == "Scheduled Mon 6:05–7:05 PM and Mon 7:10–8:10 PM"
    assert body["message"].endswith(body["placement"]["label"])
    assert "Bio lab" in body["message"]
    added = [b for b in plan_blocks(student) if b.get("task_id") == str(body["task"]["id"])]
    assert len(added) == 2 and all(b["parent_title"] == "Bio lab" for b in added)
    with App.app.app_context():
        task = db.session.get(ManualTask, body["task"]["id"])
        assert task.user_id == student and task.import_source == "quickadd"


@pytest.mark.parametrize('outcome', ['success', 'conflict', 'unavailable'])
def test_quick_add_uses_only_the_configured_plan(client, student, monkeypatch, outcome):
    import mongomock
    from intelliplan.persistence.codec import pack_document, update_fields
    from intelliplan.persistence.mongo import MongoStore
    from intelliplan.persistence.mongo_schedule_plans import MongoPlans

    login(client, student)
    save_plan(student)
    store = MongoStore('mongodb://test', 'quick_add', client_factory=mongomock.MongoClient)
    store.transaction = lambda work: work(store.database, None)
    other = student + 10
    store.database.users.insert_many([{'id': student}, {'id': other}])
    raw = '{"schedule":[{"date":"2026-10-05","blocks":[]}],"precision":0.1234567890123456789}'
    before_progress = '{"b9":{"done":true}}'
    for plan_id, owner in enumerate((student, other), start=100):
        store.database.saved_schedules.insert_one(pack_document({
            'id': plan_id, 'user_id': owner, 'is_active': True,
            'created_at': '2026-10-01T00:00:00', 'schedule_data': raw, 'progress_json': before_progress,
        }))
    repo = MongoPlans(store)
    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', repo)
    edited = raw.replace('"blocks":[]', '"blocks":[{"id":"b1","assignment":"Concurrency fixture"}]')

    def verified_busy(**kwargs):
        if outcome == 'conflict':
            store.database.saved_schedules.update_one({'id': 100}, update_fields({'schedule_data': edited}))
        return {}

    def failed_transaction(work):
        raise OSError('Synthetic repository failure')

    if outcome == 'unavailable':
        store.transaction = failed_transaction
    monkeypatch.setattr(App, '_planner_busy_by_date', verified_busy)
    response = client.post('/api/quick-add', json={'text': 'bio quiz wed 30m'})
    assert response.status_code == 201
    body = response.get_json()
    current = repo.active(student)
    assert current.id == 100 and current.progress_json == before_progress
    assert not plan_blocks(student)
    assert repo.active(other).schedule_data == raw
    if outcome == 'success':
        assert body['placement']['status'] == 'ok'
        assert '0.1234567890123456789' in current.schedule_data
        block = json.loads(current.schedule_data)['schedule'][0]['blocks'][0]
        assert block['task_id'] == str(body['task']['id']) and block['id'] == 'b10'
    else:
        assert body['placement']['status'] == 'error' and not body['placement']['placed']
        assert current.schedule_data == (edited if outcome == 'conflict' else raw)
    with App.app.app_context():
        assert db.session.get(ManualTask, body['task']['id']).user_id == student


def test_sql_placement_refuses_a_superseded_plan(client, student, monkeypatch):
    login(client, student)
    save_plan(student)
    with App.app.app_context():
        original = SavedSchedule.query.filter_by(user_id=student, is_active=True).one()
        original_id, original_plan, created_at = original.id, original.schedule_data, original.created_at

    def activate_newer_plan(**kwargs):
        db.session.add(SavedSchedule(name='Newer plan', user_id=student, is_active=True,
                                     created_at=created_at, schedule_data=original_plan))
        db.session.commit()
        return {}

    monkeypatch.setattr(App, '_planner_busy_by_date', activate_newer_plan)
    response = client.post('/api/quick-add', json={'text': 'bio quiz wed 30m'})
    assert response.status_code == 201 and response.json['placement']['status'] == 'error'
    with App.app.app_context():
        rows = SavedSchedule.query.filter_by(user_id=student).order_by(SavedSchedule.id).all()
        assert len(rows) == 2 and rows[0].id == original_id
        assert all(row.schedule_data == original_plan for row in rows)


def test_without_a_plan_the_task_is_still_saved(client, student):
    login(client, student)
    body = client.post("/api/quick-add", json={"text": "chem quiz tmrw"}).get_json()
    assert body["placement"]["status"] == "no_plan"
    assert "build your plan" in body["message"]
    assert body["task"]["due_date"] == "2026-10-06"


def test_calendar_outage_keeps_added_task_but_does_not_place_it(client, student, monkeypatch):
    from intelliplan.services.calendar_availability import CalendarUnavailable
    login(client, student)
    save_plan(student)
    before = plan_blocks(student)
    def outage(**kwargs):
        assert kwargs == {'user_id': student, 'require_complete': True}
        raise CalendarUnavailable(('google',))
    monkeypatch.setattr(App, '_planner_busy_by_date', outage)
    body = client.post('/api/quick-add', json={'text': 'bio lab fri 2h'}).get_json()
    assert body['placement']['status'] == 'calendar_unavailable'
    assert 'unchanged' in body['message']
    assert plan_blocks(student) == before
    with App.app.app_context():
        assert db.session.get(ManualTask, body['task']['id']) is not None


def test_a_typed_duration_wins_and_an_untyped_one_is_estimated(client, student):
    login(client, student)
    typed = client.post("/api/quick-add", json={"text": "essay 45m", "schedule": False}).get_json()
    guessed = client.post("/api/quick-add", json={"text": "essay", "schedule": False}).get_json()
    assert typed["minutes"] == 45 and typed["minutes_source"] == "typed"
    assert guessed["minutes"] > 0 and guessed["minutes_source"] == "estimated"
    assert guessed["placement"]["status"] == "skipped"


def test_preview_saves_nothing(client, student):
    login(client, student)
    r = client.post("/api/quick-add/preview", json={"text": "bio lab fri 2h"})
    assert r.status_code == 200
    assert r.get_json()["parsed"]["course"] == "AP Biology"
    with App.app.app_context():
        assert ManualTask.query.filter_by(user_id=student).count() == 0


def test_client_supplied_course_names_are_used(client, student):
    login(client, student)
    body = client.post("/api/quick-add/preview",
                       json={"text": "apush reading", "courses": ["AP US History"]}).get_json()
    assert body["parsed"]["course"] == "AP US History"


@pytest.mark.parametrize("payload", [{}, {"text": ""}, {"text": "   "}])
def test_empty_text_is_a_400(client, student, payload):
    login(client, student)
    assert client.post("/api/quick-add", json=payload).status_code == 400


def test_cross_site_quick_add_is_refused(client, student):
    """Same Origin/Referer guard as every other cookie-authenticated write."""
    login(client, student)
    r = client.post("/api/quick-add", json={"text": "evil task"},
                    headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    with App.app.app_context():
        assert ManualTask.query.filter_by(title="Evil task").first() is None


def test_same_origin_quick_add_is_allowed(client, student):
    login(client, student)
    r = client.post("/api/quick-add", json={"text": "fine task"},
                    headers={"Origin": "http://localhost"})
    assert r.status_code == 201


def test_a_guest_can_quick_add_to_their_own_session(client):
    r = client.post("/api/quick-add", json={"text": "guest essay fri", "schedule": False})
    assert r.status_code == 201
    with App.app.app_context():
        task = db.session.get(ManualTask, r.get_json()["task"]["id"])
        assert task.user_id is None and task.guest_session_id
        db.session.delete(task)
        db.session.commit()


def test_guest_placement_keeps_using_their_sql_plan(client, monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from uuid import uuid4

    guest_id, other_id = uuid4().hex, uuid4().hex
    with client.session_transaction() as cookie:
        cookie['guest_id'] = guest_id
    raw = '{"schedule":[{"date":"2026-10-05","blocks":[]}]}'
    with App.app.app_context():
        db.session.add_all([SavedSchedule(guest_session_id=gid, schedule_data=raw, is_active=True)
                            for gid in (guest_id, other_id)])
        db.session.commit()
    active = Mock(side_effect=AssertionError('Guest plans use SQL'))
    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', SimpleNamespace(active=active))
    try:
        response = client.post('/api/quick-add', json={'text': 'guest essay fri 30m'})
        assert response.status_code == 201 and response.json['placement']['status'] == 'ok'
        with App.app.app_context():
            own = SavedSchedule.query.filter_by(guest_session_id=guest_id).one()
            other = SavedSchedule.query.filter_by(guest_session_id=other_id).one()
            assert json.loads(own.schedule_data)['schedule'][0]['blocks'][0]['assignment'] == response.json['task']['title']
            assert other.schedule_data == raw
        active.assert_not_called()
    finally:
        with App.app.app_context():
            SavedSchedule.query.filter(SavedSchedule.guest_session_id.in_((guest_id, other_id))).delete()
            ManualTask.query.filter_by(guest_session_id=guest_id).delete()
            db.session.commit()


# ── /api/v1: bearer token (Android share sheet, desktop tray) ─────────


def _token(client):
    return client.post("/api/v1/auth/token",
                       json={"email": "qa+a@example.com", "password": PASSWORD}).get_json()["token"]


def test_v1_quick_add_with_a_bearer_token(client, student):
    token = _token(client)
    save_plan(student)
    r = client.post("/api/v1/tasks/quick-add", json={"text": "bio quiz wed 30m"},
                    headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 201, r.get_json()
    body = r.get_json()
    assert body["task"]["due_date"] == "2026-10-07"
    assert body["placement"]["label"] == "Scheduled Mon 5:00–5:30 PM"
    with App.app.app_context():
        assert db.session.get(ManualTask, body["task"]["id"]).user_id == student


def test_v1_quick_add_needs_a_credential(client, student):
    assert client.post("/api/v1/tasks/quick-add", json={"text": "x"}).status_code == 401
    r = client.post("/api/v1/tasks/quick-add", json={"text": "x"},
                    headers={"Authorization": "Bearer not-a-token"})
    assert r.status_code == 401


def test_v1_quick_add_needs_text(client, student):
    r = client.post("/api/v1/tasks/quick-add", json={},
                    headers={"Authorization": f"Bearer {_token(client)}"})
    assert r.status_code == 400


def test_the_session_route_also_accepts_the_app_bearer_token(client, student):
    """No Origin header (a native client), so the CSRF guard has nothing to
    object to, and the request loader resolves the token to the student."""
    r = client.post("/api/quick-add", json={"text": "native task", "schedule": False},
                    headers={"Authorization": f"Bearer {_token(client)}"})
    assert r.status_code == 201
    with App.app.app_context():
        assert db.session.get(ManualTask, r.get_json()["task"]["id"]).user_id == student


# ── Extension token ───────────────────────────────────────────────────


def test_extension_text_is_parsed_and_placed(client, student):
    save_plan(student)
    r = client.post("/extension/task/add", json={"text": "bio lab due fri 2h", "timezone": "America/Chicago"},
                    headers={"X-Extension-Token": EXT_TOKEN, "Origin": "chrome-extension://abc"})
    assert r.status_code == 200
    body = r.get_json()
    assert body["status"] == "ok" and body["id"] == body["task"]["id"]
    assert body["task"]["course"] == "AP Biology"
    assert body["placement"]["label"].startswith("Scheduled Mon")


def test_extension_explicit_fields_override_the_parse(client, student):
    r = client.post("/extension/task/add",
                    json={"title": "quiz fri", "due_date": "2026-10-20", "course": "Chem"},
                    headers={"X-Extension-Token": EXT_TOKEN})
    task = r.get_json()["task"]
    assert task["due_date"] == "2026-10-20" and task["course"] == "Chem"


def test_extension_without_a_token_is_refused(client, student):
    r = client.post("/extension/task/add", json={"text": "no token"})
    assert r.status_code == 401

def test_batch_capture_requires_review_and_retries_without_duplicates(client, student):
    path = "/api/quick-add/batch"
    draft = {"format": "lines", "text": "Bio lab due Fri 40m\nRead chapter 6"}
    assert client.post(path, json=draft).status_code == 401
    login(client, student)
    preview = client.post(path, json=draft)
    assert preview.status_code == 200
    assert preview.json["tasks"][0]["due_date"] == "2026-10-09"
    assert "no-store" in preview.headers["Cache-Control"]
    reviewed = {**draft, "confirmation": preview.json["confirmation"]}
    assert client.post(path, json={**reviewed, "text": "Change the task"}).status_code == 409
    assert client.post(path, json=reviewed).json == {"added": 2, "skipped": 0}
    assert client.post(path, json=reviewed).json == {"added": 0, "skipped": 2}
    with App.app.app_context():
        assert ManualTask.query.filter_by(user_id=student, import_source="paste").count() == 2


def test_todoist_only_imports_tasks_and_flags_unreadable_due_dates(client, student):
    login(client, student)
    result = client.post("/api/quick-add/batch", json={"format": "todoist",
        "text": 'TYPE,CONTENT,DATE,PRIORITY\nsection,Week,,\ntask,"Read, then review",2026-10-09,1\nnote,Private comment,,\ntask,Practice,every Friday,4'})
    assert result.status_code == 200
    assert [row["title"] for row in result.json["tasks"]] == ["Read, then review", "Practice"]
    assert result.json["tasks"][0]["priority"] == "High"
    assert result.json["tasks"][1]["due_date"] == ""
    assert result.json["warnings"]
