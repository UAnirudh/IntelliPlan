"""Active without a schedule, and with one that is finished.

Two reports, one screen. A student who had generated a schedule opened
Active and was told to go and generate a schedule; and Active refused to do
anything at all without a plan, which is a strange rule for a study timer.

The first was two bugs wearing a coat:

  * generating a plan did not save it, and only saved plans are visible to
    Active — so "I generated a schedule" and "the app can see a schedule"
    were different states, silently
  * ``/api/active/next`` reported only ``next: null``, so three different
    situations (no plan, finished plan, plan of nothing but breaks) shared
    one message telling the student to build a plan
"""

import json

import pytest

import App
from db_test_support import delete_identities_for
from App import SavedSchedule, User, db, bcrypt


@pytest.fixture
def client():
    App.app.config["TESTING"] = True
    App.limiter.enabled = False
    with App.app.test_client() as c:
        with App.app.app_context():
            db.create_all()
            SavedSchedule.query.delete()
            delete_identities_for(User.query.filter(User.email.like("active+%")))
            User.query.filter(User.email.like("active+%")).delete(
                synchronize_session=False)
            db.session.commit()
        yield c
        with App.app.app_context():
            SavedSchedule.query.delete()
            delete_identities_for(User.query.filter(User.email.like("active+%")))
            User.query.filter(User.email.like("active+%")).delete(
                synchronize_session=False)
            db.session.commit()
    App.limiter.enabled = True


@pytest.fixture
def student(client):
    with App.app.app_context():
        user = User(email="active+a@example.com",
                    password_hash=bcrypt.generate_password_hash("hunter2ok").decode())
        db.session.add(user)
        db.session.commit()
        uid = user.id
    with client.session_transaction() as s:
        s["_user_id"] = str(uid)
        s["_fresh"] = True
    return uid


def test_active_assignments_use_linked_canvas_and_manual_work(client, student, monkeypatch):
    from types import SimpleNamespace

    with App.app.app_context():
        App.linked_accounts_repository().create_active(
            student, "Test course", "canvas",
            {"canvas_url": "https://canvas.example.test", "canvas_token": "synthetic"},
        )
        db.session.add(App.ManualTask(user_id=student, title="Personal reading", notes="Read chapter two."))
        db.session.commit()
    import canvas_helper
    monkeypatch.setattr(canvas_helper, "planner_completed_assignments", lambda *args, **kwargs: set())

    def canvas_get(url, **kwargs):
        assert url.startswith("https://canvas.example.test/api/v1/")
        links = {}
        if "/courses?" in url:
            if "page=2" in url:
                data = [{"id": 8, "name": "Algebra"}]
            else:
                data = [{"id": 7, "name": "Geometry"}]
                links = {"next": {"url": "https://canvas.example.test/api/v1/courses?page=2"}}
        elif "/courses/8/assignments" in url:
            data = [{"id": 14, "name": "Second course", "due_at": None}]
        elif "page=2" in url:
            data = [{"id": 15, "name": "Second page", "due_at": None}]
        else:
            data = [
                {"id": 11, "name": "Write a proof", "due_at": None,
                 "description": '<p>Explain your proof. <a href="/courses/7/files/3?download=1&amp;v=2">Worksheet</a></p><a href="javascript:alert(1)">Unsafe</a>',
                 "submission_types": ["online_text_entry"]},
                {"id": 12, "name": "Worksheet", "due_at": None, "submission_types": ["on_paper"]},
                {"id": 13, "name": "Quiz", "due_at": None, "submission_types": ["online_quiz"]},
            ]
            links = {"next": {"url": "https://canvas.example.test/api/v1/courses/7/assignments?page=2"}}
        return SimpleNamespace(json=lambda: data, links=links, ok=True)

    monkeypatch.setattr(App.requests, "get", canvas_get)
    import grade_pulse_glue
    observations = []
    monkeypatch.setattr(grade_pulse_glue, "observe_assignments", lambda uid, rows: observations.extend(rows))
    App.invalidate_lms_cache_for_user(student)
    # A non-Active consumer can fill the cache first without receiving links.
    with App.app.app_context():
        shared_first = App.collect_lms_assignments_for_user(student, use_cache=True)
    assert all('resource_links' not in row for row in shared_first)
    assert observations and all('resource_links' not in row for row in observations)
    response = client.get("/api/active/assignments")
    assert response.status_code == 200
    assert "no-store" in response.headers["Cache-Control"]
    rows = {row["title"]: row for row in response.get_json()}
    assert rows["Second course"]["course"] == "Algebra"
    assert rows["Second page"]["course"] == "Geometry"
    proof = rows["Write a proof"]
    assert proof["description"].startswith("Explain your proof. Worksheet Unsafe")
    assert proof["resource_links"] == ["https://canvas.example.test/courses/7/files/3?download=1&v=2"]
    assert "https://" not in proof["description"]
    assert "javascript:" not in proof["description"] and "<a " not in proof["description"]
    # The same cached assignment used by planners and tutor tools does not
    # expose the resource URL or add it to the shared description.
    with App.app.app_context():
        shared = App.collect_lms_assignments_for_user(student, use_cache=True)
    shared_proof = next(row for row in shared if row['title'] == 'Write a proof')
    assert 'resource_links' not in shared_proof
    assert 'download=1' not in shared_proof['description']
    assert proof["assignment_url"] == "https://canvas.example.test/courses/7/assignments/11"
    assert proof["due_date"] == ""
    assert proof["study_medium"] == "online"
    assert rows["Worksheet"]["study_medium"] == "paper"
    assert rows["Quiz"]["study_medium"] == "assessment"
    assert rows["Personal reading"]["description"] == "Read chapter two."
    assert "canvas_token" not in response.get_data(as_text=True)
    with App.app.app_context():
        App.ManualTask.query.filter_by(user_id=student).delete()
        App.LinkedAccount.query.filter_by(user_id=student).delete()
        db.session.commit()
    App.invalidate_lms_cache_for_user(student)



def test_active_canvas_partial_sync_is_reported_and_retried(client, student, monkeypatch):
    from types import SimpleNamespace
    import canvas_helper
    import grade_pulse_glue

    with App.app.app_context():
        App.linked_accounts_repository().create_active(
            student, "Test course", "canvas",
            {"canvas_url": "https://canvas.example.test", "canvas_token": "synthetic"},
        )
        db.session.add(App.ManualTask(user_id=student, title="Personal reading"))
        db.session.commit()
    monkeypatch.setattr(canvas_helper, "planner_completed_assignments", lambda *args, **kwargs: set())
    observations = []
    monkeypatch.setattr(grade_pulse_glue, "observe_assignments", lambda *args: observations.append(args))
    state = {"fail": True}

    def canvas_get(url, **kwargs):
        if "/courses?" in url:
            data = [{"id": 7, "name": "Geometry"}, {"id": 8, "name": "Algebra"}]
        elif "/courses/8/" in url and state["fail"]:
            raise OSError("synthetic outage")
        elif "/courses/8/" in url:
            data = [{"id": 12, "name": "Recovered assignment"}]
        else:
            data = [{"id": 11, "name": "Available assignment"}]
        return SimpleNamespace(json=lambda: data, links={}, ok=True)

    monkeypatch.setattr(App.requests, "get", canvas_get)
    App.invalidate_lms_cache_for_user(student)
    response = client.get("/api/active/assignments")
    assert response.headers["X-IntelliPlan-Canvas-Sync"] == "incomplete"
    assert {row["title"] for row in response.get_json()} >= {"Available assignment", "Personal reading"}
    assert "Recovered assignment" not in {row["title"] for row in response.get_json()}
    assert App._lms_cache_get(student) is None
    assert not observations

    state["fail"] = False
    response = client.get("/api/active/assignments")
    assert "X-IntelliPlan-Canvas-Sync" not in response.headers
    assert "Recovered assignment" in {row["title"] for row in response.get_json()}
    assert observations
    with App.app.app_context():
        App.ManualTask.query.filter_by(user_id=student).delete()
        App.LinkedAccount.query.filter_by(user_id=student).delete()
        db.session.commit()
    App.invalidate_lms_cache_for_user(student)



def test_active_canvas_checklist_failure_is_reported_and_retried(client, student, monkeypatch):
    from types import SimpleNamespace
    import grade_pulse_glue

    with App.app.app_context():
        App.linked_accounts_repository().create_active(
            student, "Test course", "canvas",
            {"canvas_url": "https://canvas.example.test", "canvas_token": "synthetic"},
        )
    state = {"fail": True}
    observations = []
    monkeypatch.setattr(grade_pulse_glue, "observe_assignments", lambda *args: observations.append(args))

    def canvas_get(url, **kwargs):
        if "/planner/overrides" in url:
            if state["fail"]:
                raise OSError("synthetic outage")
            data = [{"plannable_type": "assignment", "plannable_id": 11, "marked_complete": True}]
        elif "/courses?" in url:
            data = [{"id": 7, "name": "Geometry"}]
        else:
            data = [{"id": 11, "name": "Checked task"}, {"id": 12, "name": "Available task"}]
        return SimpleNamespace(json=lambda: data, links={}, ok=True)

    monkeypatch.setattr(App.requests, "get", canvas_get)
    App.invalidate_lms_cache_for_user(student)
    response = client.get("/api/active/assignments")
    assert response.headers["X-IntelliPlan-Canvas-Sync"] == "checklist-unavailable"
    assert {row["title"] for row in response.get_json()} >= {"Checked task", "Available task"}
    assert App._lms_cache_get(student) is None
    assert not observations

    state["fail"] = False
    response = client.get("/api/active/assignments")
    assert "X-IntelliPlan-Canvas-Sync" not in response.headers
    assert {row["title"] for row in response.get_json()} == {"Available task"}
    assert observations
    with App.app.app_context():
        App.LinkedAccount.query.filter_by(user_id=student).delete()
        db.session.commit()
    App.invalidate_lms_cache_for_user(student)


def save_plan(client, days):
    return client.post("/schedule/save",
                       json={"schedule_data": {"schedule": days}, "name": "Test"})


def block(**overrides):
    base = {"assignment": "Read Ch. 4", "course": "Biology",
            "duration_minutes": 45, "is_break": False}
    base.update(overrides)
    return base


@pytest.mark.parametrize(('zone', 'day', 'slot'), [
    ('America/Los_Angeles', 'Thu', 'evening'),
    ('Asia/Tokyo', 'Fri', 'afternoon'),
    ('', 'Fri', 'morning'),
    ('Invalid/Zone', 'Fri', 'morning'),
])
def test_completed_session_feedback_uses_student_wall_clock(client, student, monkeypatch, zone, day, slot):
    from datetime import datetime
    from types import SimpleNamespace
    import active_glue
    import notifications_glue

    monkeypatch.setattr(notifications_glue, '_timezone_for', lambda uid: zone)
    started = datetime(2026, 1, 2, 3)
    ended = datetime(2026, 1, 2, 3, 30)
    with App.app.app_context():
        try:
            App.TaskFeedback.query.filter_by(user_id=student, title='Synthetic task').delete()
            db.session.commit()
            active_glue._mirror_task_feedback(SimpleNamespace(
                id=1, user_id=student, guest_session_id=None, title='Synthetic task', course='Math',
                completed_work=True, active_minutes=30, planned_minutes=30, difficulty='medium',
                started_at=started, ended_at=ended))
            feedback = App.TaskFeedback.query.filter_by(user_id=student, title='Synthetic task').one()
            assert (feedback.day_of_week, feedback.time_of_day) == (day, slot)
            assert feedback.completed_at == ended
            assert feedback.source_session_id == 1
        finally:
            App.TaskFeedback.query.filter_by(user_id=student, title='Synthetic task').delete()
            db.session.commit()


def test_completed_session_is_not_double_counted_by_learning_models(client, student, monkeypatch):
    from time_utils import utcnow
    from intelliplan.intelligence.estimation import build_estimation_model
    from intelliplan.intelligence.behavior import build_behavior_model
    import active_glue
    import next_action_glue

    now = utcnow()
    with App.app.app_context():
        session = App.ActiveSession(user_id=student, title='Synthetic provenance', state='completed',
                                    completed_work=True, started_at=now, ended_at=now,
                                    active_seconds=1800, planned_minutes=30)
        db.session.add(session)
        db.session.commit()
        try:
            active_glue._mirror_task_feedback(session)
            feedback = App._planner_feedback_rows(student, None)
            sessions = App._planner_session_rows(student, None)
            model = build_estimation_model(feedback, sessions, now=now)
            assert model.global_level.weight == pytest.approx(1)
            monkeypatch.setattr(next_action_glue, '_student_profile', lambda uid: ('', True))
            behavior = build_behavior_model(next_action_glue._session_rows(student),
                                            next_action_glue._feedback_rows(student), now=now)
            assert behavior.total_weight == pytest.approx(1)
        finally:
            App.TaskFeedback.query.filter_by(user_id=student, title='Synthetic provenance').delete()
            App.ActiveSession.query.filter_by(id=session.id).delete()
            db.session.commit()


# ── Why there is no next block ───────────────────────────────

def test_today_completion_is_shared_with_active_study(client, student, monkeypatch):
    from datetime import datetime
    from intelliplan import scheduler_clock

    monkeypatch.setattr(scheduler_clock, "now_for", lambda uid: datetime(2026, 11, 27, 12))
    result = save_plan(client, [
        {"date": "2026-11-26", "blocks": [block(block_id="yesterday")]},
        {"date": "2026-11-27", "blocks": [
            block(block_id="today"), block(block_id="break", is_break=True),
            block(block_id="unplaced", unplaced=True),
        ]},
        {"date": "2026-11-28", "blocks": [block(block_id="tomorrow")]},
    ])
    saved_id = result.get_json()["id"]
    next_url = "/api/active/next?date=2026-11-27"
    assert client.get(next_url).get_json()["next"]["block_id"] == "today"
    endpoint = "/schedule/progress/today"
    assert client.post(endpoint, json={"schedule_id": saved_id+1, "date": "2026-11-27"}).status_code == 409
    assert client.post(endpoint, json={"schedule_id": saved_id, "date": "2026-11-28"}).status_code == 409
    response = client.post(endpoint, json={"schedule_id": saved_id, "date": "2026-11-27"})
    assert response.get_json()["progress"] == {"today": {"done": True}}
    assert client.get(next_url).get_json()["next"] is None
    assert client.get("/api/active/next?date=2026-11-28").get_json()["next"]["block_id"] == "tomorrow"


def test_delayed_checklist_cannot_update_a_replacement_plan(client, student):
    url = "/schedule/progress"
    old = save_plan(client, [{"date": "2026-11-27", "blocks": [block(block_id="d1-b1")]}]).get_json()
    old_progress = {"schedule_id": old["id"], "revision": old["revision"],
                    "progress": {"d1-b1": {"done": True}}}
    assert client.post(url, json=old_progress).status_code == 200

    replacement = save_plan(client, [
        {"date": "2026-11-28", "blocks": [block(block_id="d1-b1", assignment="Practice algebra")]},
    ]).get_json()
    assert client.post(url, json=old_progress).status_code == 409
    assert client.post(url, json={**old_progress, "schedule_id": replacement["id"]}).status_code == 409
    assert client.get("/schedule/saved").get_json()["progress"] == {}
    assert client.post(url, json={
        **old_progress, "schedule_id": replacement["id"], "revision": replacement["revision"],
    }).status_code == 200
    assert client.get("/schedule/saved").get_json()["progress"] == old_progress["progress"]


def test_native_plan_reads_do_not_mutate_reused_schedule(client, student, monkeypatch):
    from types import SimpleNamespace

    plan = {'schedule': [{'date': '2026-11-28', 'blocks': [block(block_id='first')]}]}
    row = SimpleNamespace(id=100, schedule_data=plan, progress_json={'first': {'done': True}})
    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', SimpleNamespace(active=lambda uid: row))
    first = client.get('/api/active/next?date=2026-11-28').get_json()
    assert first['next'] is None
    assert 'done' not in plan['schedule'][0]['blocks'][0]
    row.progress_json = {}
    second = client.get('/api/active/next?date=2026-11-28').get_json()
    assert second['next']['block_id'] == 'first'


@pytest.mark.parametrize('failure', ['store', 'plan', 'progress'])
def test_active_reports_plan_read_failure_without_claiming_no_plan(client, student, monkeypatch, failure):
    from types import SimpleNamespace

    def load(uid):
        if failure == 'store':
            raise RuntimeError('synthetic private detail')
        return SimpleNamespace(schedule_data='[]' if failure == 'plan' else '{"schedule":[]}',
                               progress_json='not-json' if failure == 'progress' else '{}')

    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', SimpleNamespace(active=load))
    response = client.get('/api/active/next')
    assert response.status_code == 503
    assert response.json['error'] == 'plan_unavailable'
    assert 'synthetic private detail' not in response.get_data(as_text=True)
    assert 'no-store' in response.headers['Cache-Control']


def test_unchecked_progress_overrides_original_done_state(client, student):
    save_plan(client, [{'date': '2026-11-28', 'blocks': [
        block(block_id='first', done=True)]}])
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=student, is_active=True).one()
        row.progress_json = json.dumps({'first': {'done': False}})
        db.session.commit()
    result = client.get('/api/active/next?date=2026-11-28').get_json()
    assert result['next']['block_id'] == 'first'


def test_finishing_a_session_merges_concurrent_plan_progress(client, student, monkeypatch):
    from datetime import datetime, timedelta
    from types import SimpleNamespace
    from sqlalchemy.orm import Query
    import active_glue

    save_plan(client, [{"date": "2026-11-28", "blocks": [
        block(block_id="first", task_id="a"), block(block_id="second", task_id="b"),
    ]}])
    original_update = Query.update
    raced = []

    def update_with_concurrent_progress(query, values, **kwargs):
        if not raced:
            raced.append(True)
            # Simulate a different request committing after the initial read
            # but before this request's conditional update.
            original_update(SavedSchedule.query.filter_by(user_id=student, is_active=True),
                            {"progress_json": json.dumps({"second": {"done": True}})},
                            synchronize_session=False)
            db.session.commit()
        return original_update(query, values, **kwargs)

    monkeypatch.setattr(Query, 'update', update_with_concurrent_progress)
    with App.app.app_context():
        active_glue._complete_saved_plan_block(SimpleNamespace(
            completed_work=True, block_id='first', task_id='a', title='Read Ch. 4',
            user_id=student, guest_session_id=None, started_at=datetime.utcnow() + timedelta(seconds=1)))
        row = SavedSchedule.query.filter_by(user_id=student, is_active=True).one()
        assert json.loads(row.progress_json) == {'first': {'done': True}, 'second': {'done': True}}
        assert len(raced) == 1


@pytest.mark.parametrize('invalid', ['not-json', '[]', 'null'])
def test_finishing_preserves_unreadable_saved_progress(client, student, invalid):
    from datetime import datetime, timedelta
    from types import SimpleNamespace
    import active_glue

    save_plan(client, [{'date': '2026-11-28', 'blocks': [block(block_id='first', task_id='a')]}])
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=student, is_active=True).one()
        row.progress_json = invalid
        db.session.commit()
        active_glue._complete_saved_plan_block(SimpleNamespace(
            completed_work=True, block_id='first', task_id='a', title='Read Ch. 4',
            user_id=student, guest_session_id=None, started_at=datetime.utcnow() + timedelta(seconds=1)))
        db.session.refresh(row)
        assert row.progress_json == invalid


def test_finishing_merges_native_mapping_progress(client, student, monkeypatch):
    from datetime import datetime, timedelta
    from types import SimpleNamespace
    import active_glue

    plan = {'schedule': [{'date': '2026-11-28', 'blocks': [block(block_id='first', task_id='a')]}]}
    row = SimpleNamespace(created_at=datetime.utcnow() - timedelta(minutes=1), schedule_data=plan,
                          progress_json={'second': {'done': True}})
    updates = []
    repository = SimpleNamespace(active=lambda uid: row,
        replace_progress=lambda uid, expected, progress: updates.append(json.loads(progress)) or True)
    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', repository)
    with App.app.app_context():
        active_glue._complete_saved_plan_block(SimpleNamespace(
            completed_work=True, block_id='first', task_id='a', title='Read Ch. 4',
            user_id=student, guest_session_id=None, started_at=datetime.utcnow()))
    assert updates == [{'first': {'done': True}, 'second': {'done': True}}]


def test_finished_session_reports_when_plan_progress_cannot_be_saved(client, student):
    save_plan(client, [{'date': '2026-11-28', 'blocks': [block(block_id='first', task_id='a')]}])
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=student, is_active=True).one()
        row.progress_json = 'not-json'
        db.session.commit()
    started = client.post('/api/active/start', json={
        'title': 'Read Ch. 4', 'planned_minutes': 45, 'block_id': 'first', 'task_id': 'a'})
    assert started.status_code == 201
    finished = client.post('/api/active/%s/finish' % started.json['session']['id'], json={'completed': True})
    assert finished.status_code == 200
    assert finished.json['session']['state'] == 'completed'
    assert finished.json['plan_update'] == 'unavailable'
    with App.app.app_context():
        assert SavedSchedule.query.filter_by(user_id=student, is_active=True).one().progress_json == 'not-json'


def test_finishing_does_not_mark_a_replaced_block_during_a_race(client, student, monkeypatch):
    from datetime import datetime, timedelta
    from types import SimpleNamespace
    from sqlalchemy.orm import Query
    import active_glue

    save_plan(client, [{"date": "2026-11-28", "blocks": [block(block_id="first", task_id="a")]}])
    original_update = Query.update
    raced = []

    def replace_block_first(query, values, **kwargs):
        if not raced:
            raced.append(True)
            replacement = {"schedule": [{"date": "2026-11-28", "blocks": [
                block(block_id="first", task_id="different", assignment="Different work")]}]}
            original_update(SavedSchedule.query.filter_by(user_id=student, is_active=True),
                            {"schedule_data": json.dumps(replacement)}, synchronize_session=False)
            db.session.commit()
        return original_update(query, values, **kwargs)

    monkeypatch.setattr(Query, 'update', replace_block_first)
    with App.app.app_context():
        active_glue._complete_saved_plan_block(SimpleNamespace(
            completed_work=True, block_id='first', task_id='a', title='Read Ch. 4',
            user_id=student, guest_session_id=None, started_at=datetime.utcnow() + timedelta(seconds=1)))
        row = SavedSchedule.query.filter_by(user_id=student, is_active=True).one()
        assert not json.loads(row.progress_json or '{}').get('first', {}).get('done')
        assert len(raced) == 1


def test_with_no_plan_at_all(client, student):
    body = client.get("/api/active/next").get_json()
    assert body["next"] is None
    assert body["has_plan"] is False
    assert body["all_done"] is False


def test_with_a_plan_that_has_work_left(client, student):
    save_plan(client, [{"date": "2026-08-26", "blocks": [block()]}])
    body = client.get("/api/active/next").get_json()
    assert body["next"]["title"] == "Read Ch. 4"
    assert body["has_plan"] is True
    assert body["all_done"] is False


def test_a_finished_plan_is_reported_as_finished_not_as_missing(client, student):
    """The reported bug. Telling a student who finished their plan to go and
    make one reads as the app having lost their schedule."""
    save_plan(client, [{"date": "2026-08-26", "blocks": [block(done=True)]}])
    body = client.get("/api/active/next").get_json()
    assert body["next"] is None
    assert body["has_plan"] is True
    assert body["all_done"] is True


def test_a_plan_of_nothing_but_breaks_is_not_called_finished(client, student):
    """Nothing was completed, so "everything is done" would be a lie."""
    save_plan(client, [{"date": "2026-08-26",
                        "blocks": [block(assignment="Break", is_break=True)]}])
    body = client.get("/api/active/next").get_json()
    assert body["has_plan"] is True
    assert body["all_done"] is False


def test_breaks_are_never_offered_as_the_next_session(client, student):
    save_plan(client, [{"date": "2026-08-26", "blocks": [
        block(assignment="Break", is_break=True),
        block(assignment="Essay draft"),
    ]}])
    assert client.get("/api/active/next").get_json()["next"]["title"] == "Essay draft"


# ── Studying without a plan ──────────────────────────────────

def test_a_session_can_be_started_with_no_schedule_whatsoever(client, student):
    """Wanting to study for twenty minutes should not require having
    generated a schedule first."""
    assert client.get("/api/active/next").get_json()["has_plan"] is False

    response = client.post("/api/active/start",
                           json={"title": "Biology reading", "planned_minutes": 25})
    assert response.status_code == 201
    session = response.get_json()["session"]
    assert session["title"] == "Biology reading"
    assert session["planned_minutes"] == 25



def test_late_heartbeats_cannot_reverse_pause_or_resume(client, student):
    started = client.post('/api/active/start', json={'title': 'Synthetic task', 'planned_minutes': 25})
    assert started.status_code == 201
    session_id = started.json['session']['id']
    from datetime import timedelta
    with App.app.app_context():
        row = db.session.get(App.ActiveSession, session_id)
        row.started_at = row.started_at - timedelta(minutes=1)
        db.session.commit()
    path = f'/api/active/{session_id}/heartbeat'

    def heartbeat(state, count, active):
        response = client.post(path, json={'state': state, 'pause_count': count, 'active_seconds': active})
        assert response.status_code == 200
        return response.json['session']

    paused = heartbeat('paused', 1, 10)
    assert paused['state'] == 'paused' and paused['paused_at'].endswith('Z')
    late_running = heartbeat('running', 0, 8)
    assert late_running['state'] == 'paused' and late_running['active_seconds'] == 10
    assert late_running['paused_at'] == paused['paused_at']
    resumed = heartbeat('running', 1, 15)
    assert resumed['state'] == 'running' and resumed['paused_at'] is None
    late_paused = heartbeat('paused', 1, 10)
    assert late_paused['state'] == 'running' and late_paused['active_seconds'] == 15
    assert late_paused['paused_at'] is None
    assert heartbeat('paused', 2, 20)['state'] == 'paused'
    assert heartbeat('running', 1, 15)['state'] == 'paused'
    current = client.get('/api/active/current').json['session']
    assert current['state'] == 'paused' and current['pause_count'] == 2





def test_heartbeat_bounds_paused_time_without_losing_long_pauses(client, student):
    from datetime import timedelta
    started = client.post('/api/active/start', json={'title': 'Synthetic task', 'planned_minutes': 25})
    session_id = started.json['session']['id']
    with App.app.app_context():
        row = db.session.get(App.ActiveSession, session_id)
        row.started_at = row.started_at - timedelta(minutes=40)
        db.session.commit()
    path = f'/api/active/{session_id}/heartbeat'
    long_pause = client.post(path, json={'state': 'running', 'pause_count': 1, 'paused_seconds': 1800})
    assert long_pause.status_code == 200
    assert long_pause.json['session']['paused_seconds'] == 1800
    impossible = client.post(path, json={'state': 'running', 'pause_count': 1, 'paused_seconds': 999999})
    assert impossible.status_code == 200
    bounded = impossible.json['session']['paused_seconds']
    assert 2400 <= bounded <= 2410
    negative = client.post(path, json={'state': 'running', 'pause_count': 1, 'paused_seconds': -5})
    assert negative.json['session']['paused_seconds'] == bounded
    nonfinite = client.post(path, json={'state': 'running', 'pause_count': 1,
                                        'paused_seconds': float('inf'), 'active_seconds': float('inf')})
    assert nonfinite.status_code == 200
    assert nonfinite.json['session']['paused_seconds'] == bounded


def test_finishing_while_paused_records_paused_time(client, student):
    from datetime import timedelta
    started = client.post('/api/active/start', json={'title': 'Synthetic task', 'planned_minutes': 25})
    session_id = started.json['session']['id']
    with App.app.app_context():
        row = db.session.get(App.ActiveSession, session_id)
        row.started_at = row.started_at - timedelta(minutes=20)
        db.session.commit()
    paused = client.post(f'/api/active/{session_id}/heartbeat', json={
        'state': 'paused', 'pause_count': 1, 'active_seconds': 30})
    assert paused.json['session']['paused_at']
    result = client.post(f'/api/active/{session_id}/finish', json={
        'completed': False, 'active_seconds': 30, 'paused_seconds': 300})
    assert result.status_code == 200
    with App.app.app_context():
        assert db.session.get(App.ActiveSession, session_id).paused_seconds == 300


def test_legacy_heartbeat_without_pause_count_can_pause_and_resume(client, student):
    started = client.post('/api/active/start', json={'title': 'Synthetic task', 'planned_minutes': 25})
    path = f"/api/active/{started.json['session']['id']}/heartbeat"
    assert client.post(path, json={'state': 'paused'}).json['session']['state'] == 'paused'
    assert client.post(path, json={'state': 'running'}).json['session']['state'] == 'running'


def test_the_ad_hoc_session_becomes_the_current_one(client, student):
    client.post("/api/active/start",
                json={"title": "Chemistry problems", "planned_minutes": 45})
    current = client.get("/api/active/current").get_json()["session"]
    assert current["title"] == "Chemistry problems"


def test_a_session_still_needs_a_title(client, student):
    assert client.post("/api/active/start",
                       json={"title": "  ", "planned_minutes": 25}).status_code == 400


@pytest.mark.parametrize("minutes", [0, -5, 301, "abc"])
def test_an_unusable_duration_is_refused(client, student, minutes):
    assert client.post("/api/active/start",
                       json={"title": "Study", "planned_minutes": minutes}
                       ).status_code == 400


@pytest.mark.parametrize("minutes", [15, 25, 45, 60])
def test_every_duration_the_form_offers_is_accepted(client, student, minutes):
    """The chips and the server must agree, or a button does nothing."""
    response = client.post("/api/active/start",
                           json={"title": f"Session {minutes}",
                                 "planned_minutes": minutes})
    assert response.status_code == 201
    client.post(f"/api/active/{response.get_json()['session']['id']}/finish",
                json={"active_seconds": 60})


def test_a_guest_can_study_too(client):
    """No account, no plan, still a study timer."""
    assert client.post("/api/active/start",
                       json={"title": "Revision", "planned_minutes": 25}
                       ).status_code == 201


# ── Generating a plan makes it visible to Active ─────────────

def test_a_saved_plan_is_what_active_reads(client, student):
    """Generation now persists, because "generated" and "saved" being
    different states is what produced the original report."""
    assert client.get("/api/active/next").get_json()["has_plan"] is False
    save_plan(client, [{"date": "2026-08-26", "blocks": [block()]}])
    assert client.get("/api/active/next").get_json()["has_plan"] is True


def test_saving_a_new_plan_retires_the_previous_one(client, student):
    save_plan(client, [{"date": "2026-08-26", "blocks": [block(assignment="Old")]}])
    save_plan(client, [{"date": "2026-08-27", "blocks": [block(assignment="New")]}])
    assert client.get("/api/active/next").get_json()["next"]["title"] == "New"
    with App.app.app_context():
        assert SavedSchedule.query.filter_by(is_active=True).count() == 1


def test_a_save_without_data_is_refused_rather_than_silently_dropped(client, student):
    """It answers 200 with an error body, which is how an unsaved plan could
    look saved to the caller."""
    body = client.post("/schedule/save", json={"name": "Nothing"}).get_json()
    assert body["status"] == "error"


# ── The page itself ──────────────────────────────────────────
#
# /active serves two templates, and every one of these assertions has to
# hold for both. It did not: the form lived in active.html only, so a
# student on a phone — which is most of them — still met a dead end that
# said "Build a schedule" and offered nothing else. Parametrised by the
# ?view= override rather than by user agent, which is what that override
# exists for.

LAYOUTS = ["/active?view=desktop", "/active?view=phone"]


@pytest.mark.parametrize("url", LAYOUTS)
def test_the_ad_hoc_form_is_present_on_the_page(client, student, url):
    html = client.get(url).data.decode("utf-8", "ignore")
    assert 'id="ipaAdhoc"' in html
    assert 'id="ipaAdhocTitle"' in html
    assert "IPActive.adhocStart()" in html


@pytest.mark.parametrize("url", LAYOUTS)
def test_a_focus_session_can_start_without_typing(client, student, url):
    html = client.get(url).get_data(as_text=True)
    assert 'id="ipaAdhocOptions"' in html
    assert 'id="ipaAdhocDuration"' in html
    assert '<option value="25" selected>25 minutes</option>' in html
    assert 'Start 25-minute session' in html
    start = html.split('id="ipaAdhocStart"', 1)[1].split('>', 1)[0]
    assert "disabled" not in start


@pytest.mark.parametrize("url", LAYOUTS)
def test_building_a_schedule_is_an_option_not_the_only_one(client, student, url):
    """The link away must not be the sole thing on the empty state."""
    html = client.get(url).data.decode("utf-8", "ignore")
    assert "Build a schedule" in html
    assert "Start a session now" in html
