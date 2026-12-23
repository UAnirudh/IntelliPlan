"""Timetable + Today timeline through the real app.

Covers the seams: class time reaching the scheduler as busy time (so no
study block can land in class), the timeline payload shape, and the move
endpoint's auth, validation, preview-vs-commit and conflict handling.
No network: calendar lookups and school imports are stubbed.
"""

import io
import json
from datetime import date, datetime, timedelta

import pytest
from flask_login import login_user

import App
from db_test_support import delete_identities_for
from App import ClassMeeting, FeatureFlag, SavedSchedule, TimetableSettings, User, db
from intelliplan.api import timetable as timetable_api
import scheduler_engine

# A Monday far enough ahead that "now" never trims the day.
MONDAY = date.today() + timedelta(days=(7 - date.today().weekday()) % 7 or 7)


@pytest.fixture
def client(monkeypatch):
    App.app.config["TESTING"] = True
    App.limiter.enabled = False
    # No calendar is connected in tests; make that explicit so nothing
    # reaches for Google or Microsoft.
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *a, **k: {})
    with App.app.test_client() as c:
        with App.app.app_context():
            _clean()
        yield c
        with App.app.app_context():
            _clean()
    App.limiter.enabled = True


def _clean():
    ClassMeeting.query.delete()
    TimetableSettings.query.delete()
    SavedSchedule.query.filter(SavedSchedule.user_id.isnot(None)).delete(synchronize_session=False)
    FeatureFlag.query.filter_by(key="timetable").delete()
    users = User.query.filter(User.email.like("tt+%"))
    user_ids = [row.id for row in users]
    for model in (App.StudentSignal, App.ActiveSession, App.UserStreak):
        model.query.filter(model.user_id.in_(user_ids)).delete(synchronize_session=False)
    delete_identities_for(users)
    users.delete(synchronize_session=False)
    db.session.commit()


def make_user(email="tt+a@example.com"):
    with App.app.app_context():
        u = User(email=email, password_hash=App.bcrypt.generate_password_hash("hunter2ok").decode(), name="TT")
        db.session.add(u)
        db.session.commit()
        return u.id


def test_sql_import_at_capacity_preserves_retained_classes_and_allows_replacement(client):
    from intelliplan.persistence.timetable import TimetableError, timetable_repository
    uid = make_user()
    rows = [{'course': f'Class {n}', 'external_id': f'source-{n}'} for n in range(30)]
    with App.app.app_context():
        repository = timetable_repository()
        repository.import_classes(uid, rows, 'studentvue')
        original_ids = {row.id for row in repository.list(uid)}
        with pytest.raises(TimetableError):
            repository.import_classes(uid, [{'course': 'New'}, *rows], 'studentvue')
        assert {row.id for row in repository.list(uid)} == original_ids
        assert repository.import_classes(uid, [{'course': 'Replacement'}, *rows[1:]], 'studentvue') == 30
        assert {row.course for row in repository.list(uid)} == {'Replacement', *(f'Class {n}' for n in range(1, 30))}


def login(client, uid):
    with client.session_transaction() as sess:
        sess["_user_id"] = str(uid)
        sess["_fresh"] = True


def add_class(client, **fields):
    body = {"course": "Chemistry", "start": "09:00", "end": "10:00", **fields}
    r = client.post("/api/timetable/classes", json=body)
    assert r.status_code == 200, r.get_json()
    return r.get_json()


def block(bid, title, start, end, day=MONDAY):
    s = datetime.combine(day, datetime.min.time()).replace(hour=start // 60, minute=start % 60)
    e = datetime.combine(day, datetime.min.time()).replace(hour=end // 60, minute=end % 60)
    return {"block_id": bid, "assignment": title, "course": "Math", "duration_minutes": end - start,
            "start_iso": s.isoformat(), "end_iso": e.isoformat(), "time_slot": "", "is_break": False}


def save_plan(uid, blocks, day=MONDAY, progress=None):
    with App.app.app_context():
        db.session.add(SavedSchedule(
            user_id=uid, name="Plan", is_active=True,
            schedule_data=json.dumps({"schedule": [{"date": day.isoformat(), "blocks": blocks}]}),
            progress_json=json.dumps(progress or {}),
        ))
        db.session.commit()


def saved_blocks(uid):
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=uid, is_active=True).first()
        return json.loads(row.schedule_data)["schedule"][0]["blocks"]


# ── The scheduler never overlaps classes ─────────────────────────────


def _overlaps(a, b):
    return a[0] < b[1] and b[0] < a[1]


def _minute(iso):
    t = datetime.fromisoformat(iso)
    return t.hour * 60 + t.minute


def test_class_time_is_busy_time_for_the_planner(client):
    uid = make_user()
    login(client, uid)
    add_class(client, course="Chem", start="13:00", end="14:30")
    with App.app.test_request_context():
        login_user(db.session.get(User, uid))
        busy = App._planner_busy_by_date(horizon_days=14)
    school_days = [d for d in busy if d.weekday() < 5]
    assert school_days, busy
    assert all(busy[d] == [(13 * 60, 14 * 60 + 30)] for d in school_days)
    assert not any(d.weekday() >= 5 for d in busy)


def test_placed_blocks_never_overlap_a_class():
    classes = {MONDAY: [(12 * 60, 13 * 60), (14 * 60, 15 * 60 + 30)]}
    windows = scheduler_engine.windows_for_date(
        MONDAY, {"Mon": {"start": "11:00", "end": "19:00"}}, "afternoon", None,
        now=datetime.combine(MONDAY - timedelta(days=1), datetime.min.time()), busy_by_date=classes,
    )
    blocks = [{"assignment": f"Task {i}", "duration_minutes": 45, "difficulty": "Medium"} for i in range(6)]
    placed, _overflow = scheduler_engine.place_day_blocks(blocks, windows)
    assert placed
    for b in placed:
        span = (_minute(b["start_iso"]), _minute(b["end_iso"]))
        for cls in classes[MONDAY]:
            assert not _overlaps(span, cls), (b["assignment"], span, cls)


def test_reflow_keeps_dragged_blocks_out_of_class(client):
    """The drag-and-drop re-time path consults the timetable too."""
    uid = make_user()
    login(client, uid)
    add_class(client, course="Band", start="16:00", end="17:30", weekdays=[MONDAY.strftime("%a")])
    data = {"schedule": [{"date": MONDAY.isoformat(), "blocks": [
        {"assignment": "Essay", "duration_minutes": 60, "is_break": False},
        {"assignment": "Problem set", "duration_minutes": 60, "is_break": False},
    ]}]}
    with App.app.test_request_context():
        login_user(db.session.get(User, uid))
        out = App.reflow_schedule(
            data, availability={"Mon": {"start": "15:00", "end": "21:00"}}, commitments="",
            dna=scheduler_engine.StudyDNA(), preferred_time="afternoon",
        )
    placed = [b for b in out["schedule"][0]["blocks"] if not b.get("is_break")]
    assert len(placed) == 2
    for b in placed:
        assert not _overlaps((_minute(b["start_iso"]), _minute(b["end_iso"])), (16 * 60, 17 * 60 + 30))


def test_kill_switch_takes_class_time_out_of_the_planner(client):
    uid = make_user()
    login(client, uid)
    add_class(client)
    with App.app.app_context():
        db.session.add(FeatureFlag(key="timetable", enabled=False))
        db.session.commit()
    with App.app.test_request_context():
        login_user(db.session.get(User, uid))
        assert App._class_busy_by_date(uid, MONDAY, 7) == {}


# ── Timetable API ────────────────────────────────────────────────────


def test_timetable_requires_sign_in(client):
    assert client.get("/api/timetable").status_code == 401
    assert client.post("/api/timetable/classes", json={"course": "X"}).status_code == 401


def test_add_class_validates_times(client):
    login(client, make_user())
    bad = client.post("/api/timetable/classes", json={"course": "Chem", "start": "10:00", "end": "09:00"})
    assert bad.status_code == 400
    half = client.post("/api/timetable/classes", json={"course": "Chem", "start": "10:00"})
    assert half.status_code == 400
    assert client.post("/api/timetable/classes", json={"course": ""}).status_code == 400


def test_classes_are_scoped_to_their_owner(client):
    a = make_user("tt+a@example.com")
    b = make_user("tt+b@example.com")
    login(client, a)
    class_id = add_class(client)["classes"][0]["id"]
    login(client, b)
    assert client.get("/api/timetable").get_json()["classes"] == []
    assert client.delete(f"/api/timetable/classes/{class_id}").status_code == 404


def test_rotation_settings_and_today_is(client):
    login(client, make_user())
    add_class(client, course="Chem", rotation_days=["A"])
    r = client.put("/api/timetable/settings", json={"kind": "ab", "today_is": "B", "date": MONDAY.isoformat()})
    body = r.get_json()
    assert r.status_code == 200, body
    assert body["settings"]["kind"] == "ab" and body["settings"]["anchor_date"] == MONDAY.isoformat()
    assert body["today"]["rotation_label"] == "B Day"
    assert body["classes"][0]["rotation_days"] == [1]
    saturday = MONDAY - timedelta(days=2)
    r = client.put("/api/timetable/settings", json={"today_is": 1, "date": saturday.isoformat()})
    assert r.status_code == 400


def test_skip_days_validation(client):
    login(client, make_user())
    ok = client.put("/api/timetable/settings", json={"skip_days": [
        {"start": MONDAY.isoformat(), "label": "Holiday"}]})
    assert ok.status_code == 200
    assert ok.get_json()["settings"]["skip_days"][0]["end"] == MONDAY.isoformat()
    assert client.put("/api/timetable/settings", json={"skip_days": [{"start": "nope"}]}).status_code == 400


def test_import_maps_and_upserts_without_network(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    monkeypatch.setattr(timetable_api, "_linked_account",
                        lambda kind: {"login_type": kind} if kind == "studentvue" else None)
    payload = {
        "classes": [
            {"course": "Algebra", "period": "1", "room": "101", "teacher": "Kim", "start": "08:00",
             "end": "08:50", "weekdays": [], "rotation_days": [1], "source": "studentvue", "external_id": "S1"},
            {"course": "Art", "period": "2", "room": "", "teacher": "", "start": "", "end": "",
             "weekdays": [], "rotation_days": [2], "source": "studentvue", "external_id": "S2"},
        ],
        "rotation_hint": {"kind": "ab", "length": 2, "today_is": 1, "date": MONDAY.isoformat()},
        "bell": {"1": ["08:00", "08:50"]},
    }
    monkeypatch.setattr(timetable_api, "fetch_timetable", lambda kind, acct: json.loads(json.dumps(payload)))
    r = client.post("/api/timetable/import", json={"source": "auto"})
    body = r.get_json()
    assert r.status_code == 200, body
    assert body["imported"] == 2 and body["untimed"] == 1 and body["source"] == "studentvue"
    assert body["settings"]["kind"] == "ab" and body["settings"]["bell"] == {"1": ["08:00", "08:50"]}
    # Re-import with a class dropped: it leaves the timetable too.
    payload["classes"] = payload["classes"][:1]
    body = client.post("/api/timetable/import", json={"source": "studentvue"}).get_json()
    assert [c["course"] for c in body["classes"]] == ["Algebra"]


def test_import_without_a_connection_asks_for_one(client, monkeypatch):
    login(client, make_user())
    monkeypatch.setattr(timetable_api, "_linked_account", lambda kind: None)
    r = client.post("/api/timetable/import", json={})
    assert r.status_code == 409 and r.get_json()["needs_connection"] is True


def test_photo_import_falls_back_when_ai_is_unavailable(client, monkeypatch):
    login(client, make_user())
    monkeypatch.setattr(App, "ai_available", lambda: False)
    r = client.post("/api/timetable/photo", data={"image": (io.BytesIO(b"\x89PNG..."), "s.png", "image/png")},
                    content_type="multipart/form-data")
    assert r.status_code == 503 and r.get_json()["fallback"] == "manual"


def test_photo_import_returns_drafts_and_saves_nothing(client, monkeypatch):
    login(client, make_user())
    monkeypatch.setattr(App, "ai_available", lambda: True)
    monkeypatch.setattr(App, "ai_vision", lambda **kw: json.dumps({"classes": [
        {"course": "Physics", "start": "10:00", "end": "10:50", "days": ["Mon"]}]}))
    r = client.post("/api/timetable/photo", data={"image": (io.BytesIO(b"img"), "s.png", "image/png")},
                    content_type="multipart/form-data")
    body = r.get_json()
    assert r.status_code == 200 and body["draft"] is True
    assert body["classes"][0]["course"] == "Physics"
    assert client.get("/api/timetable").get_json()["classes"] == []


# ── Timeline ─────────────────────────────────────────────────────────


def test_timeline_requires_sign_in(client):
    assert client.get("/api/today/timeline").status_code == 401
    assert client.post("/api/today/timeline/move", json={}).status_code == 401


def test_timeline_payload_shape(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    add_class(client, course="Chemistry", room="Lab 2", period="3", start="09:00", end="10:00")
    save_plan(uid, [block("b1", "Essay draft", 16 * 60, 17 * 60), block("b2", "Quiz review", 17 * 60 + 10, 17 * 60 + 40)],
              progress={"b2": {"done": True}})
    monkeypatch.setattr(App, "_calendar_busy_by_date",
                        lambda horizon, start=None: {MONDAY: [(19 * 60, 20 * 60)]})
    r = client.get(f"/api/today/timeline?date={MONDAY.isoformat()}&now=08:00")
    body = r.get_json()
    assert r.status_code == 200
    assert body["status"] == "ok" and body["date"] == MONDAY.isoformat()
    assert body["school_day"] is True and body["has_plan"] is True and body["has_timetable"] is True
    assert body["range"] == {"start": 7 * 60, "end": 22 * 60}
    assert [i["kind"] for i in body["items"]] == ["class", "study", "study", "busy"]
    item = body["items"][0]
    for key in ("id", "kind", "title", "subtitle", "start", "end", "start_minute", "end_minute", "label", "movable"):
        assert key in item
    assert item["movable"] is False and item["room"] == "Lab 2"
    study = body["items"][1]
    assert study["id"] == "b1" and study["movable"] is True and study["start"] == "16:00"
    assert body["items"][2]["done"] is True
    assert body["next_class"]["title"] == "Chemistry"
    assert body["counts"] == {"class": 1, "study": 2, "busy": 1}


def test_timeline_rejects_a_bad_date(client):
    login(client, make_user())
    assert client.get("/api/today/timeline?date=31-12-2026").status_code == 400


def test_weekend_timeline_has_no_classes(client):
    uid = make_user()
    login(client, uid)
    add_class(client)
    body = client.get(f"/api/today/timeline?date={(MONDAY - timedelta(days=1)).isoformat()}").get_json()
    assert body["school_day"] is False and body["items"] == []


# ── Moving a block ───────────────────────────────────────────────────


@pytest.mark.parametrize("payload,status", [
    ({}, 400),
    ({"block_id": "b1"}, 400),
    ({"block_id": "b1", "date": "tomorrow", "start": "16:00"}, 400),
    ({"block_id": "b1", "date": MONDAY.isoformat(), "start": "4ish"}, 400),
    ({"block_id": "nope", "date": MONDAY.isoformat(), "start": "16:00"}, 404),
    ({"block_id": "b1", "date": MONDAY.isoformat(), "start": "03:00"}, 200),  # priced, refused
])
def test_move_validation(client, payload, status):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60)])
    r = client.post("/api/today/timeline/move", json={**payload, "preview": True})
    assert r.status_code == status, r.get_json()
    if status == 200:
        assert r.get_json()["allowed"] is False


def test_move_without_a_plan_is_404(client):
    login(client, make_user())
    r = client.post("/api/today/timeline/move", json={"block_id": "b1", "date": MONDAY.isoformat(), "start": "16:00"})
    assert r.status_code == 404


def test_preview_then_commit(client):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60), block("b2", "Reading", 18 * 60, 18 * 60 + 30)])
    move = {"block_id": "b2", "date": MONDAY.isoformat(), "start": "15:00"}

    preview = client.post("/api/today/timeline/move", json={**move, "preview": True}).get_json()
    assert preview["preview"] is True and preview["saved"] is False and preview["allowed"] is True
    assert preview["block"]["start"] == "15:00" and preview["block"]["end"] == "15:30"
    assert "Nothing else changes" in preview["summary"]
    assert [b["block_id"] for b in saved_blocks(uid)] == ["b1", "b2"]  # untouched

    done = client.post("/api/today/timeline/move", json={**move, "preview": False, "reviewed": preview["reviewed"]}).get_json()
    assert done["saved"] is True
    blocks = saved_blocks(uid)
    assert [b["block_id"] for b in blocks] == ["b2", "b1"]  # re-sorted by clock
    assert blocks[0]["start_iso"].endswith("15:00:00") and blocks[0]["moved_by_student"] is True
    assert blocks[1]["start_iso"].endswith("16:00:00")      # nothing else moved
    assert done["timeline"]["items"][0]["id"] == "b2"




def reviewed_move(client, monkeypatch, uid, *, day=MONDAY, local_now=None, block_id="b1"):
    from intelliplan import scheduler_clock

    login(client, uid)
    monkeypatch.setattr(scheduler_clock, "utcnow", lambda: local_now or datetime.combine(day, datetime.min.time()))
    agenda = client.get("/api/scheduler/calendar").get_json()
    assert agenda["date"] == day.isoformat() and agenda["supports_reviewed_move"] is True
    assert agenda["supports_reviewed_reschedule"] is True
    assert agenda["supports_opening_search"] is True
    assert agenda["supports_earlier_opening"] is True
    return {"block_id": block_id, "date": agenda["date"], "start": "15:00",
            "expected_plan_revision": agenda["plan_revision"],
            "expected_timezone_label": agenda["move_timezone_label"]}


def test_find_earlier_time(client, monkeypatch):
    uid = make_user()
    save_plan(uid, [block("b1", "Essay", 900, 930), block("b2", "Reading", 840, 860)])

    move = {**reviewed_move(client, monkeypatch, uid), "destination_date": MONDAY.isoformat(), "duration_minutes": 25}

    busy = [(875, 900)]
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *a, **k: {MONDAY: busy})

    search = {**move, "preview": True, "find_opening": True, "earlier": True}
    response = client.post("/api/today/timeline/move", json=search)

    assert response.status_code == 200
    data = response.get_json()
    assert data["block"]["start"] == "13:35"
    assert data["found_opening"] and not data["saved"]
    assert _minute(saved_blocks(uid)[0]["start_iso"]) == 900

    busy.append((815, 840))

    commit_payload = {**move, "start": "13:35", "reviewed": data["reviewed"]}
    res_conflict = client.post("/api/today/timeline/move", json=commit_payload)
    assert res_conflict.status_code == 409

    busy.pop()
    res_success = client.post("/api/today/timeline/move", json=commit_payload)
    assert res_success.status_code == 200
    assert _minute(saved_blocks(uid)[0]["start_iso"]) == 815


def test_earlier_opening_limits(client, monkeypatch):
    uid = make_user()
    work = block("b1", "Essay", 900, 930)
    work["deadline_at"] = f"{MONDAY}T14:30:00"
    save_plan(uid, [work])
    search = {**reviewed_move(client, monkeypatch, uid), "destination_date": MONDAY.isoformat(),
              "duration_minutes": 25, "preview": True, "find_opening": True, "earlier": True}
    url = "/api/today/timeline/move"
    for invalid in ({"allow_shorter": True}, {"preview": False}, {"earlier": 1}, {"find_opening": False}):
        assert client.post(url, json={**search, **invalid}).status_code == 400
    assert client.post(url, json=search).get_json()["block"]["start"] == "14:05"
    assert client.post(url, json={**search, "start": "14:00"}).get_json()["block"]["start"] == "13:45"
    assert client.post(url, json={**search, "start": "05:12"}).status_code == 422
    reviewed_move(client, monkeypatch, uid, local_now=datetime.combine(MONDAY, datetime.min.time()).replace(hour=14, minute=5))
    assert client.post(url, json=search).status_code == 422


def test_find_later_time(client, monkeypatch):
    uid = make_user()
    save_plan(uid, [block("b1", "Essay", 900, 930), block("b2", "Reading", 960, 1000)])

    move = {**reviewed_move(client, monkeypatch, uid), "destination_date": MONDAY.isoformat(), "duration_minutes": 25}

    busy = [(915, 945)]
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *a, **k: {MONDAY: busy})

    response = client.post("/api/today/timeline/move", json={**move, "preview": True, "find_opening": True})
    assert response.status_code == 200
    preview = response.get_json()

    # Only 15 minutes are free between the calendar event and Reading.
    assert preview["block"]["start"] == "16:40"
    assert preview["warnings"] == preview["conflicts"] == []
    assert preview["found_opening"] and not preview["saved"]

    assert _minute(saved_blocks(uid)[0]["start_iso"]) == 900

    commit = {**move, "start": "16:40", "reviewed": preview["reviewed"]}
    busy.append((1010, 1040))
    conflict = client.post("/api/today/timeline/move", json=commit)
    assert conflict.status_code == 409 and conflict.get_json()["saved"] is False
    assert _minute(saved_blocks(uid)[0]["start_iso"]) == 900
    busy.pop()
    response = client.post("/api/today/timeline/move", json=commit)
    assert response.status_code == 200
    assert _minute(next(b for b in saved_blocks(uid) if b["block_id"] == "b1")["start_iso"]) == 1000


def test_opening_search_finds_shorter_duration_with_allow_shorter(client, monkeypatch):
    uid = make_user()
    work = block("b1", "Essay", 900, 930)
    work["deadline_at"] = f"{MONDAY}T15:39:00"
    save_plan(uid, [work])
    move = {**reviewed_move(client, monkeypatch, uid), "destination_date": MONDAY.isoformat(),
            "duration_minutes": 25}
    url = "/api/today/timeline/move"
    search = {**move, "preview": True, "find_opening": True, "allow_shorter": True}
    assert client.post(url, json={**search, "allow_shorter": 1}).status_code == 400
    blocked = client.post(url, json={**search, "start": "15:20"})
    assert blocked.status_code == 422
    assert blocked.get_json()["error_code"] == "no_study_opening"
    assert blocked.get_json()["saved"] is False
    full = client.post(url, json={**search, "duration_minutes": 20}).get_json()
    assert full["block"]["duration_minutes"] == 20 and "shortened" not in full
    result = client.post(url, json=search)
    assert result.status_code == 200
    preview = result.get_json()
    assert preview["shortened"] and not preview["saved"]
    assert preview["block"]["duration_minutes"] == 24
    assert preview["block"]["start"] == "15:15"
    assert _minute(saved_blocks(uid)[0]["start_iso"]) == 900
    commit = {**move, "start": "15:15", "duration_minutes": 24, "reviewed": preview["reviewed"]}
    assert client.post(url, json={**commit, "allow_shorter": True}).status_code == 400
    assert client.post(url, json=commit).status_code == 200
    assert _minute(saved_blocks(uid)[0]["end_iso"]) == 939


def test_shorter_opening_prefers_longest_gap_then_earliest(client, monkeypatch):
    uid = make_user()
    save_plan(uid, [block("b1", "Essay", 900, 930), block("b2", "Reading", 970, 990)])
    move = {**reviewed_move(client, monkeypatch, uid), "destination_date": MONDAY.isoformat(),
            "duration_minutes": 25, "find_opening": True, "allow_shorter": True, "preview": True}
    # Windows after 15:15 are 10, 20 and 20 minutes, interrupted by busy time and Reading.
    busy = [(925, 950), (1010, 1440)]
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *a, **k: {MONDAY: busy})
    url = "/api/today/timeline/move"
    preview = client.post(url, json=move).get_json()
    assert preview["block"]["start"] == "15:50"
    assert preview["block"]["duration_minutes"] == 20
    assert preview["shortened"] and not preview["saved"]
    busy.append((955, 960))
    commit = {k: v for k, v in move.items() if k not in {"preview", "find_opening", "allow_shorter"}}
    commit.update(start="15:50", duration_minutes=20, reviewed=preview["reviewed"])
    assert client.post(url, json=commit).status_code == 409
    assert _minute(saved_blocks(uid)[0]["start_iso"]) == 900


def test_opening_search_requires_preview_and_respects_deadline(client, monkeypatch):
    uid = make_user()
    work = block("b1", "Essay", 900, 930)
    work["deadline_at"] = f"{MONDAY}T15:39:00"
    save_plan(uid, [work])
    move = {**reviewed_move(client, monkeypatch, uid), "destination_date": MONDAY.isoformat(),
            "duration_minutes": 25, "find_opening": True}
    url = "/api/today/timeline/move"
    assert client.post(url, json=move).status_code == 400
    for start in ("15:00", "23:30"):
        result = client.post(url, json={**move, "preview": True, "start": start})
        assert result.status_code == 422 and result.get_json()["saved"] is False
    assert _minute(saved_blocks(uid)[0]["start_iso"]) == 900


def test_reschedule_creates_destination_day_preserves_metadata_and_revises_totals(client, monkeypatch):
    uid = make_user()
    work = block("b1", "Synthetic Essay", 960, 990)
    tomorrow = MONDAY + timedelta(days=1)
    later = MONDAY + timedelta(days=2)
    work.update(deadline_at=f"{tomorrow}T15:20:00", window_slot="evening",
                placed_label="Old slot", custom={"keep": True})
    progress = {"b1": {"done": False, "percent": 25}, "b2": {"done": True}}
    save_plan(uid, [work, block("b2", "Reading", 1050, 1090)], progress=progress)
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=uid).first()
        plan = json.loads(row.schedule_data)
        plan["schedule"].append({"date": later.isoformat(), "blocks": [], "custom": "untouched"})
        plan["total_study_time"] = "1 hours 10 minutes"
        row.schedule_data = json.dumps(plan)
        db.session.commit()

    move = {**reviewed_move(client, monkeypatch, uid), "destination_date": tomorrow.isoformat(),
            "duration_minutes": 45}
    url = "/api/today/timeline/move"
    preview = client.post(url, json={**move, "preview": True}).get_json()
    assert preview["saved"] is False and preview["allowed"] is True
    assert preview["block"]["date"] == tomorrow.isoformat()
    assert preview["block"]["end"] == "15:45" and preview["block"]["duration_minutes"] == 45
    assert preview["warnings"] == [{"kind": "deadline", "title": "Assignment deadline",
                                    "date": tomorrow.isoformat(), "time": "15:20"}]
    assert "deadline" in preview["summary"].lower()
    assert [b["block_id"] for b in saved_blocks(uid)] == ["b1", "b2"]
    for change in ({"duration_minutes": 40}, {"destination_date": later.isoformat()}, {"start": "15:15"}):
        stale = client.post(url, json={**move, **change, "reviewed": preview["reviewed"]})
        assert stale.status_code == 409 and stale.get_json()["saved"] is False
    response = client.post(url, json={**move, "reviewed": preview["reviewed"]})
    body = response.get_json()
    assert response.status_code == 200 and body["saved"] is True
    assert body["timeline"]["date"] == tomorrow.isoformat()
    assert body["placed"]["date"] == tomorrow.isoformat() and body["placed"]["block_id"] == "b1"
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=uid).first()
        assert json.loads(row.progress_json) == progress
        plan = json.loads(row.schedule_data)
        source, destination, unmodified = plan["schedule"]
        assert [b["block_id"] for b in source["blocks"]] == ["b2"] and source["total_minutes"] == 40
        assert destination["date"] == tomorrow.isoformat() and destination["total_minutes"] == 45
        assert unmodified == {"date": later.isoformat(), "blocks": [], "custom": "untouched"}
        moved = destination["blocks"][0]
        assert moved["start_iso"] == f"{tomorrow}T15:00:00" and moved["end_iso"] == f"{tomorrow}T15:45:00"
        assert moved["block_id"] == "b1" and moved["custom"] == {"keep": True}
        assert moved["window_slot"] == "afternoon" and moved["placed_label"].startswith("Tue ")
        assert plan["total_study_time"] == "1 hours 25 minutes"


def test_reviewed_future_session_can_move_to_today_and_shorten(client, monkeypatch):
    from intelliplan import scheduler_clock

    uid = make_user()
    future = MONDAY + timedelta(days=2)
    progress = {"b1": {"done": False, "percent": 25}}
    save_plan(uid, [block("b1", "Synthetic essay", 960, 1020, day=future)], day=future, progress=progress)
    login(client, uid)
    monkeypatch.setattr(scheduler_clock, "utcnow", lambda: datetime.combine(MONDAY, datetime.min.time()).replace(hour=10))

    agenda = client.get(f"/api/scheduler/calendar?date={future}").get_json()
    assert agenda["supports_reviewed_reschedule"] is True
    assert agenda["planner_today"] == MONDAY.isoformat()
    assert next(item for item in agenda["items"] if item["id"] == "b1")["reviewable"] is True
    move = {"block_id": "b1", "date": future.isoformat(), "start": "15:00",
            "destination_date": MONDAY.isoformat(), "duration_minutes": 30,
            "expected_plan_revision": agenda["plan_revision"],
            "expected_timezone_label": agenda["move_timezone_label"]}
    url = "/api/today/timeline/move"
    preview = client.post(url, json={**move, "preview": True}).get_json()
    assert preview["allowed"] and not preview["saved"]
    assert preview["block"]["date"] == MONDAY.isoformat()
    assert preview["block"]["duration_minutes"] == 30
    assert client.post(url, json={**move, "duration_minutes": 20, "reviewed": preview["reviewed"]}).status_code == 409
    response = client.post(url, json={**move, "reviewed": preview["reviewed"]})
    assert response.status_code == 200 and response.get_json()["saved"] is True
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=uid, is_active=True).first()
        plan = json.loads(row.schedule_data)
        assert json.loads(row.progress_json) == progress
        assert plan["schedule"][0]["date"] == MONDAY.isoformat()
        moved = plan["schedule"][0]["blocks"][0]
        assert moved["block_id"] == "b1" and moved["start_iso"] == f"{MONDAY}T15:00:00"
        assert moved["duration_minutes"] == 30
        assert plan["schedule"][1]["blocks"] == []


def test_future_review_rechecks_time_conflicts_and_calendar_changes(client, monkeypatch):
    from intelliplan import scheduler_clock

    uid = make_user()
    future = MONDAY + timedelta(days=2)
    save_plan(uid, [block("b1", "Essay", 960, 1020, day=future)], day=future)
    login(client, uid)
    monkeypatch.setattr(scheduler_clock, "utcnow", lambda: datetime.combine(MONDAY, datetime.min.time()).replace(hour=10))
    busy = {}
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *a, **k: busy)
    agenda = client.get(f"/api/scheduler/calendar?date={future}").get_json()
    move = {"block_id": "b1", "date": future.isoformat(), "start": "15:00",
            "destination_date": MONDAY.isoformat(), "duration_minutes": 30,
            "expected_plan_revision": agenda["plan_revision"],
            "expected_timezone_label": agenda["move_timezone_label"]}
    url = "/api/today/timeline/move"
    assert client.post(url, json={**move, "start": "09:00", "preview": True}).status_code == 422
    assert client.post(url, json={**move, "destination_date": (MONDAY - timedelta(days=1)).isoformat(), "preview": True}).status_code == 422
    preview = client.post(url, json={**move, "preview": True}).get_json()
    assert preview["allowed"] and not preview["warnings"]
    busy[MONDAY] = [(900, 930)]
    rejected = client.post(url, json={**move, "reviewed": preview["reviewed"]})
    assert rejected.status_code == 409 and rejected.get_json()["saved"] is False
    assert saved_blocks(uid)[0]["start_iso"] == f"{future}T16:00:00"
    past = client.get(f"/api/scheduler/calendar?date={MONDAY - timedelta(days=1)}").get_json()
    assert "supports_reviewed_reschedule" not in past


@pytest.mark.parametrize("case", ["ambiguous", "duplicate_day", "overlap", "busy_changed", "cas"])
def test_reschedule_rechecks_destination_and_concurrent_changes(client, monkeypatch, case):
    uid = make_user()
    work = block("b1", "Essay", 960, 990)
    tomorrow = MONDAY + timedelta(days=1)
    other = block("b2", "Reading", 920 if case == "overlap" else 1050, 1090, day=tomorrow)
    save_plan(uid, [work])
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=uid).first()
        plan = json.loads(row.schedule_data)
        if case == "ambiguous":
            positional = block("unused", "Legacy", 1010, 1040)
            del positional["block_id"]
            plan["schedule"][0]["blocks"].insert(0, positional)
            del other["block_id"]
        plan["schedule"].append({"date": tomorrow.isoformat(), "blocks": [other]})
        if case == "duplicate_day":
            plan["schedule"].append({"date": f"{tomorrow}T00:00:00", "blocks": []})
        row.schedule_data = json.dumps(plan)
        db.session.commit()

    move = {**reviewed_move(client, monkeypatch, uid), "destination_date": tomorrow.isoformat(),
            "duration_minutes": 40}
    url = "/api/today/timeline/move"
    busy = {}
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: busy)
    response = client.post(url, json={**move, "preview": True})
    preview = response.get_json()
    if case in ("ambiguous", "duplicate_day"):
        assert response.status_code == 409 and preview["saved"] is False
    elif case == "overlap":
        assert preview["allowed"] is False and preview["conflicts"][0]["title"] == "Reading"
    else:
        assert preview["allowed"] and not preview["warnings"]
        if case == "busy_changed":
            busy[tomorrow] = [(910, 935)]
        else:
            apply = timetable_api.timeline_service.apply_reschedule

            def concurrent_progress(*args):
                apply(*args)
                row = SavedSchedule.query.filter_by(user_id=uid).first()
                row.progress_json = '{"b1":{"percent":50}}'
                db.session.commit()

            monkeypatch.setattr(timetable_api.timeline_service, "apply_reschedule", concurrent_progress)
        rejected = client.post(url, json={**move, "reviewed": preview["reviewed"]})
        assert rejected.status_code == 409 and rejected.get_json()["saved"] is False
    assert any(item["start_iso"] == work["start_iso"] for item in saved_blocks(uid))


def test_reschedule_uses_destination_zone_rules_and_rejects_unreviewed_extensions(client, monkeypatch):
    uid = make_user()
    with App.app.app_context():
        db.session.add(App.UserStreak(user_id=uid, timezone="America/Nuuk"))
        db.session.commit()
    today = date(2023, 3, 24)
    save_plan(uid, [block("b1", "Essay", 360, 480, day=today)], day=today)
    move = reviewed_move(client, monkeypatch, uid, day=today, local_now=datetime(2023, 3, 24, 18))
    url = "/api/today/timeline/move"
    payload = {**move, "start": "21:30", "destination_date": "2023-03-25", "duration_minutes": 120, "preview": True}
    result = client.post(url, json=payload)
    assert result.status_code == 422 and result.get_json()["error_code"] == "invalid_local_time"
    assert client.post(url, json={**payload, "destination_date": "2023-03-23"}).status_code == 422
    assert client.post(url, json={**payload, "destination_date": "2025-03-25"}).status_code == 422
    assert client.post(url, json={**payload, "duration_minutes": True}).status_code == 422
    assert client.post(url, json={**payload, "duration_minutes": "30"}).status_code == 422
    legacy = {key: value for key, value in payload.items() if not key.startswith("expected_")}
    assert client.post(url, json=legacy).status_code == 400


@pytest.mark.parametrize("change", ["none", "progress", "busy", "unavailable", "active"])
def test_reviewed_move_requires_confirmation_and_rechecks_state(client, monkeypatch, change):
    uid = make_user()
    save_plan(uid, [block("b1", "Essay", 960, 990), block("b2", "Reading", 1050, 1090)])
    move = reviewed_move(client, monkeypatch, uid)
    url = "/api/today/timeline/move"
    add_class(client, start="14:30", end="15:00")
    blocked = client.post(url, json={**move, "start": "14:45", "preview": True}).get_json()
    assert blocked["allowed"] is False and blocked["conflicts"][0]["kind"] == "class"
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *a, **k: {MONDAY: [(900, 920)]})
    preview = client.post(url, json={**move, "preview": True}).get_json()
    assert preview["allowed"] is True and preview["saved"] is False
    assert preview["warnings"][0]["kind"] == "busy"
    assert preview["reviewed"]["plan_revision"] == move["expected_plan_revision"]
    assert client.post(url, json=move).status_code == 409
    assert client.post(url, json={**move, "start": "15:15", "reviewed": preview["reviewed"]}).status_code == 409
    assert [_minute(item["start_iso"]) for item in saved_blocks(uid)] == [960, 1050]

    if change == "progress":
        with App.app.app_context():
            row = SavedSchedule.query.filter_by(user_id=uid, is_active=True).first()
            row.progress_json = json.dumps({"b1": {"done": True}})
            db.session.commit()
    elif change == "busy":
        monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *a, **k: {})
    elif change == "unavailable":
        def unavailable(*args, require_complete=False, **kwargs):
            if require_complete:
                raise App.CalendarUnavailable(("google",))
            return {}
        monkeypatch.setattr(App, "_calendar_busy_by_date", unavailable)
    elif change == "active":
        started = client.post("/api/active/start", json={
            "title": "Synthetic Essay", "planned_minutes": 30, "block_id": "b1"})
        assert started.status_code == 201

    confirm = {**move, "reviewed": preview["reviewed"]}
    result = client.post(url, json=confirm)
    if change == "none":
        assert result.status_code == 200 and result.get_json()["saved"] is True
        assert [_minute(item["start_iso"]) for item in saved_blocks(uid)] == [900, 1050]
        assert saved_blocks(uid)[0]["duration_minutes"] == 30
        assert client.post(url, json=confirm).status_code == 409
    else:
        assert result.status_code == (503 if change == "unavailable" else 409)
        assert result.get_json()["saved"] is False
        assert [_minute(item["start_iso"]) for item in saved_blocks(uid)] == [960, 1050]


@pytest.mark.parametrize("case", ["unplaced", "break", "completed", "fallback",
                                  "duplicate", "duplicate_day", "unknown"])
def test_reviewed_move_only_targets_a_unique_unfinished_scheduled_study_block(client, monkeypatch, case):
    uid = make_user()
    block_id = "idx-0" if case in ("fallback", "duplicate") else "b1"
    work = block(block_id, "Essay", 960, 990)
    if case == "unplaced":
        work["unplaced"] = True
    if case == "break":
        work["is_break"] = True
    if case in ("fallback", "duplicate"):
        del work["block_id"]
    blocks = [work, block(block_id, "Duplicate", 1050, 1090)] if case == "duplicate" else [work]
    save_plan(uid, blocks, progress={"b1": True} if case == "completed" else None)
    if case == "duplicate_day":
        with App.app.app_context():
            row = SavedSchedule.query.filter_by(user_id=uid, is_active=True).first()
            plan = json.loads(row.schedule_data)
            plan["schedule"].insert(0, {"date": f"{MONDAY}T00:00:00", "blocks": [None]})
            row.schedule_data = json.dumps(plan)
            db.session.commit()
    move = reviewed_move(client, monkeypatch, uid, block_id="external-event" if case == "unknown" else block_id)
    response = client.post("/api/today/timeline/move", json={**move, "preview": True})
    assert response.status_code == 409 and response.get_json()["error_code"] == "move_review_changed"


def test_reviewed_move_uses_same_account_day_as_agenda_and_rejects_past_time(client, monkeypatch):
    uid = make_user()
    with App.app.app_context():
        db.session.add(App.UserStreak(user_id=uid, timezone="America/Los_Angeles"))
        db.session.commit()
    day = date(2026, 12, 6)
    save_plan(uid, [block("b1", "Essay", 1430, 1435, day=day)], day=day)
    # Monday 04:00 UTC is Sunday 20:00 in the account zone. Desktop sends no device zone.
    move = reviewed_move(client, monkeypatch, uid, day=day, local_now=datetime(2026, 12, 7, 4))
    url = "/api/today/timeline/move"
    assert client.post(url, json={**move, "preview": True}).status_code == 422
    move.update(start="22:00", preview=True)
    preview = client.post(url, json=move).get_json()
    assert move["expected_timezone_label"] == "America/Los_Angeles"
    assert preview["reviewed"]["timezone"] == preview["reviewed"]["timezone_label"] == "America/Los_Angeles"
    assert preview["allowed"] is True
    utc_agenda = client.get("/api/scheduler/calendar", headers={"X-Timezone": "UTC"}).get_json()
    assert utc_agenda["date"] == "2026-12-07" and utc_agenda["move_timezone_label"] == "UTC"
    for zone in ("UTC", "America/Vancouver"):
        rejected = client.post(url, json=move, headers={"X-Timezone": zone})
        assert rejected.status_code == 409
        assert "time zone changed" in rejected.get_json()["message"]


def test_reviewed_move_rejects_a_dst_gap_in_account_zone(client, monkeypatch):
    uid = make_user()
    with App.app.app_context():
        db.session.add(App.UserStreak(user_id=uid, timezone="America/Nuuk"))
        db.session.commit()
    # Nuuk skipped 22:00–23:00 local on this date. Both proposed endpoints
    # are valid wall times, but the elapsed time is an hour shorter.
    day = date(2023, 3, 25)
    save_plan(uid, [block("b1", "Essay", 360, 480, day=day)], day=day)
    move = reviewed_move(client, monkeypatch, uid, day=day, local_now=datetime(2023, 3, 25, 18))
    result = client.post("/api/today/timeline/move", json={**move, "start": "21:30", "preview": True})
    assert result.status_code == 422 and result.get_json()["error_code"] == "invalid_local_time"


def test_assigning_time_to_unplaced_work_requires_review_and_marks_it_placed(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    work = block("b1", "Essay", 16 * 60, 17 * 60)
    work.update(unplaced=True, start_iso="2020-01-01T08:00:00", end_iso="2020-01-01T09:00:00")
    save_plan(uid, [work])
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: {})
    payload = {"block_id": "b1", "date": MONDAY.isoformat(), "start": "15:00"}
    preview = client.post("/api/today/timeline/move", json={**payload, "preview": True}).get_json()
    assert preview["allowed"] and preview["block"]["end"] == "16:00"
    result = client.post("/api/today/timeline/move", json={**payload, "reviewed": preview["reviewed"]})
    assert result.status_code == 200 and result.get_json()["saved"] is True
    saved = saved_blocks(uid)[0]
    assert not saved.get("unplaced") and saved["start_iso"].endswith("15:00:00")
    assert result.get_json()["placed"]["end_iso"].endswith("16:00:00")
    assert result.get_json()["timeline"]["items"][0]["id"] == "b1"




def test_choose_time_refuses_a_session_that_is_already_placed(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60)])
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: {})
    response = client.post("/api/today/timeline/move", json={"block_id": "b1", "date": MONDAY.isoformat(),
        "start": "15:00", "preview": True, "require_unplaced": True})
    assert response.status_code == 409 and response.get_json()["error_code"] == "session_already_placed"
    assert saved_blocks(uid)[0]["start_iso"].endswith("16:00:00")


def test_placing_a_session_rejects_another_change_after_review(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    work = block("b1", "Essay", 16 * 60, 17 * 60)
    work["unplaced"] = True
    save_plan(uid, [work])
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: {})
    payload = {"block_id": "b1", "date": MONDAY.isoformat(), "start": "15:00"}
    preview = client.post("/api/today/timeline/move", json={**payload, "preview": True}).get_json()
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=uid, is_active=True).first()
        plan = json.loads(row.schedule_data)
        plan["schedule"][0]["blocks"][0]["start_iso"] = f"{MONDAY}T18:00:00"
        row.schedule_data = json.dumps(plan)
        db.session.commit()
    response = client.post("/api/today/timeline/move", json={**payload, "reviewed": preview["reviewed"]})
    assert response.status_code == 409 and response.get_json()["error_code"] == "move_review_changed"
    assert saved_blocks(uid)[0]["start_iso"].endswith("18:00:00")



def test_placing_a_session_rejects_a_nonexistent_local_day(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    skipped = date(2011, 12, 30)  # Pacific/Apia skipped this whole local date.
    work = block("b1", "Essay", 16 * 60, 17 * 60, day=skipped)
    work["unplaced"] = True
    save_plan(uid, [work], day=skipped)
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: {})
    result = client.post("/api/today/timeline/move", json={"block_id": "b1", "date": skipped.isoformat(),
        "start": "10:00", "timezone": "Pacific/Apia", "preview": True})
    assert result.status_code == 422 and result.get_json()["error_code"] == "invalid_local_time"
    assert saved_blocks(uid)[0]["unplaced"] is True


def test_placing_a_session_requires_the_reviewed_timezone(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    work = block("b1", "Essay", 16 * 60, 17 * 60)
    work["unplaced"] = True
    save_plan(uid, [work])
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: {})
    payload = {"block_id": "b1", "date": MONDAY.isoformat(), "start": "15:00", "timezone": "UTC"}
    preview = client.post("/api/today/timeline/move", json={**payload, "preview": True}).get_json()
    response = client.post("/api/today/timeline/move", json={**payload, "timezone": "America/Los_Angeles",
                                                               "reviewed": preview["reviewed"]})
    assert response.status_code == 409 and response.get_json()["error_code"] == "move_review_changed"
    assert saved_blocks(uid)[0]["unplaced"] is True


def test_unplaced_work_with_missing_duration_is_not_silently_extended(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    work = block("b1", "Essay", 16 * 60, 17 * 60)
    work.update(unplaced=True, duration_minutes=0)
    save_plan(uid, [work])
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: {})
    result = client.post("/api/today/timeline/move", json={"block_id": "b1", "date": MONDAY.isoformat(),
                                                              "start": "15:00", "preview": True}).get_json()
    assert result["allowed"] is False and "at least 5 minutes" in result["summary"]
    assert saved_blocks(uid)[0]["unplaced"] is True


def test_calendar_overlap_added_after_preview_requires_another_review(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60)])
    busy = {}
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: busy)
    move = {"block_id": "b1", "date": MONDAY.isoformat(), "start": "19:30"}
    preview = client.post("/api/today/timeline/move", json={**move, "preview": True}).get_json()
    assert preview["allowed"] and not preview["warnings"]
    busy[MONDAY] = [(19 * 60, 20 * 60)]
    response = client.post("/api/today/timeline/move", json={**move, "reviewed": preview["reviewed"]})
    assert response.status_code == 409 and response.get_json()["error_code"] == "move_review_changed"
    assert saved_blocks(uid)[0]["start_iso"].endswith("16:00:00")
    fresh = client.post("/api/today/timeline/move", json={**move, "preview": True}).get_json()
    assert fresh["warnings"]
    result = client.post("/api/today/timeline/move", json={**move, "reviewed": fresh["reviewed"]})
    assert result.status_code == 200 and result.get_json()["saved"] is True


def test_unreviewed_move_is_not_saved(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60)])
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *args, **kwargs: {})
    response = client.post("/api/today/timeline/move", json={"block_id": "b1", "date": MONDAY.isoformat(), "start": "15:00"})
    assert response.status_code == 409 and response.get_json()["error_code"] == "move_review_changed"
    assert saved_blocks(uid)[0]["start_iso"].endswith("16:00:00")


def test_a_move_into_class_is_refused_even_without_a_preview(client):
    uid = make_user()
    login(client, uid)
    add_class(client, course="Chemistry", start="09:00", end="10:00")
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60)])
    move = {"block_id": "b1", "date": MONDAY.isoformat(), "start": "09:30"}
    preview = client.post("/api/today/timeline/move", json={**move, "preview": True}).get_json()
    assert preview["allowed"] is False and preview["conflicts"][0]["kind"] == "class"
    assert "Chemistry" in preview["summary"]
    r = client.post("/api/today/timeline/move", json=move)
    assert r.status_code == 409
    assert saved_blocks(uid)[0]["start_iso"].endswith("16:00:00")


def test_a_move_onto_another_block_is_refused(client):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60), block("b2", "Reading", 18 * 60, 18 * 60 + 30)])
    r = client.post("/api/today/timeline/move",
                    json={"block_id": "b2", "date": MONDAY.isoformat(), "start": "16:30"})
    assert r.status_code == 409 and r.get_json()["conflicts"][0]["kind"] == "study"


def test_calendar_busy_time_is_a_warning_not_a_refusal(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60)])
    monkeypatch.setattr(App, "_calendar_busy_by_date",
                        lambda horizon, start=None, **kwargs: {MONDAY: [(19 * 60, 20 * 60)]})
    body = client.post("/api/today/timeline/move", json={
        "block_id": "b1", "date": MONDAY.isoformat(), "start": "19:30", "preview": True}).get_json()
    assert body["allowed"] is True and body["warnings"] and "calendar" in body["summary"]


@pytest.mark.parametrize("preview", [True, False])
def test_move_does_not_assume_calendar_is_free_during_outage(client, monkeypatch, preview):
    from intelliplan.services.calendar_availability import CalendarUnavailable

    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("b1", "Essay", 16 * 60, 17 * 60)])

    def unavailable(horizon, start=None, require_complete=False):
        assert require_complete
        raise CalendarUnavailable(("google",))

    monkeypatch.setattr(App, "_calendar_busy_by_date", unavailable)
    response = client.post("/api/today/timeline/move", json={
        "block_id": "b1", "date": MONDAY.isoformat(), "start": "15:00", "preview": preview})
    assert response.status_code == 503
    assert response.get_json()["error_code"] == "calendar_unavailable"
    assert saved_blocks(uid)[0]["start_iso"].endswith("16:00:00")


def test_moving_someone_elses_block_finds_nothing(client):
    a = make_user("tt+a@example.com")
    b = make_user("tt+b@example.com")
    save_plan(a, [block("b1", "Essay", 16 * 60, 17 * 60)])
    login(client, b)
    r = client.post("/api/today/timeline/move", json={"block_id": "b1", "date": MONDAY.isoformat(), "start": "15:00"})
    assert r.status_code == 404
    assert saved_blocks(a)[0]["start_iso"].endswith("16:00:00")


def test_flag_off_404s(client):
    login(client, make_user())
    with App.app.app_context():
        db.session.add(FeatureFlag(key="timetable", enabled=False))
        db.session.commit()
    assert client.get("/api/today/timeline").status_code == 404
    assert client.get("/api/timetable").status_code == 404



@pytest.mark.parametrize("change", ["completed", "moved", "deleted", "duplicate"])
def test_reviewed_start_refuses_a_changed_sql_plan(client, change):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("earlier", "Earlier", 840, 865), block("selected", "Selected", 900, 940)])
    url = f"/api/scheduler/calendar?date={MONDAY}"
    agenda = client.get(url).get_json()
    selected = next(item for item in agenda["items"] if item["id"] == "selected")
    assert selected["reviewable"]
    target = {"block_id": "selected", "date": MONDAY.isoformat(), "revision": agenda["plan_revision"]}
    lookup = client.get("/api/active/next", query_string=target).get_json()
    assert lookup["next"]["title"] == "Selected"

    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=uid, is_active=True).one()
        data = json.loads(row.schedule_data)
        blocks = data["schedule"][0]["blocks"]
        if change == "completed":
            row.progress_json = json.dumps({"selected": {"done": True}})
        elif change == "moved":
            blocks[1] = block("selected", "Selected", 950, 990)
        elif change == "deleted":
            blocks.pop()
        else:
            blocks.append(block("selected", "Duplicate", 1000, 1040))
        row.schedule_data = json.dumps(data)
        db.session.commit()

    result = client.post("/api/active/start", json={"reviewed_block": target})
    assert result.status_code == 409 and result.get_json()["error"] == "study_block_changed"
    assert client.get("/api/active/current").get_json()["session"] is None
    refreshed = client.get(url).get_json()
    assert refreshed["plan_revision"] != target["revision"]
    if change == "duplicate":
        assert all(not item.get("reviewable") for item in refreshed["items"] if item["id"] == "selected")
        target["revision"] = refreshed["plan_revision"]
        assert client.post("/api/active/start", json={"reviewed_block": target}).status_code == 409


def test_reviewed_start_uses_only_the_selected_block_and_preserves_an_active_timer(client):
    uid = make_user()
    login(client, uid)
    save_plan(uid, [block("earlier", "Earlier", 840, 865), block("selected", "Selected", 900, 940)])
    day = MONDAY.isoformat()
    revision = client.get(f"/api/scheduler/calendar?date={day}").get_json()["plan_revision"]
    target = {"block_id": "selected", "date": day, "revision": revision}
    payload = {"reviewed_block": target, "title": "Forged", "block_id": "earlier", "planned_minutes": 5}
    active = client.post("/api/active/start", json=payload)
    assert active.status_code == 201
    session = active.get_json()["session"]
    assert (session["title"], session["block_id"], session["planned_minutes"]) == ("Selected", "selected", 40)
    other = {**target, "block_id": "earlier"}
    conflict = client.post("/api/active/start", json={"reviewed_block": other, "if_no_active": False})
    assert conflict.status_code == 409
    assert conflict.get_json()["session"]["id"] == session["id"]
    assert client.get("/api/active/current").get_json()["session"]["title"] == "Selected"


def test_scheduler_calendar_uses_saved_plan_and_availability(client, monkeypatch):
    uid = make_user()
    login(client, uid)
    add_class(client, course="Chemistry", weekdays="Mon", start="15:00", end="15:30")
    with App.app.app_context():
        App._get_or_create_identity(uid).weekly_commitments = "Robotics Mon 5pm-6pm"
        db.session.commit()
    exam = dict(block("exam", "Mock geometry exam", 16 * 60, 17 * 60),
                kind="exam", due_date=(MONDAY + timedelta(days=1)).isoformat())
    save_plan(uid, [exam])
    monkeypatch.setattr(App, "_calendar_busy_by_date",
                        lambda *a, **k: {MONDAY: [(18 * 60, 19 * 60)]})
    response = client.get(f"/api/scheduler/calendar?date={MONDAY}&duration=60&tz=America/Los_Angeles")
    assert response.status_code == 200
    body = response.get_json()
    assert body["calendar_timezone_label"] == "America/Los_Angeles"
    assert [item["kind"] for item in body["items"]] == ["class", "study", "commitment", "busy"]
    assert body["opening"] == {"start": "19:00", "end": "20:00"}
    assert body["exams"] == [{"title": "Mock geometry exam", "review": [MONDAY.isoformat(), "16:00"],
                              "unscheduled": False}]


def test_next_calendar_opening_respects_duration_and_overlaps(client, monkeypatch):
    login(client, make_user())
    monkeypatch.setattr(App, "_calendar_busy_by_date",
                        lambda *a, **k: {MONDAY: [(480, 600), (500, 660), (680, 720)]})
    url = f"/api/scheduler/calendar?date={MONDAY}&duration=30"
    assert client.get(url).get_json()["opening"]["start"] == "15:00"
    assert client.get(url + "&after_minute=420").get_json()["opening"]["start"] == "07:15"
    assert client.get(url + "&after_minute=480").get_json()["opening"] == {"start": "12:00", "end": "12:30"}
    assert client.get(url + "&after_minute=1290").get_json()["opening"] is None
    for invalid in ("-1", "1440", "later"):
        assert client.get(url + "&after_minute=" + invalid).status_code == 400
    assert client.get("/api/scheduler/calendar?after_minute=480").status_code == 400


def test_scheduler_calendar_withholds_suggestion_when_provider_fails(client, monkeypatch):
    login(client, make_user())

    def busy(*args, require_complete=False, **kwargs):
        if require_complete:
            raise App.CalendarUnavailable(("google",))
        return {}

    monkeypatch.setattr(App, "_calendar_busy_by_date", busy)
    assert client.get("/api/scheduler/calendar").get_json()["calendar_unavailable"] is True
    assert client.get("/api/scheduler/calendar?duration=60").status_code == 503
    assert client.get("/api/scheduler/calendar?duration=60&after_minute=480").status_code == 503
    assert client.get("/api/scheduler/calendar?duration=not-a-number").status_code == 400


@pytest.mark.parametrize(("day", "zone", "offset", "interval", "expected"), [
    ("2026-12-02", "Asia/Tokyo", 0, (90, 150), ("2026-12-01T16:30:00+00:00", "2026-12-01T17:30:00+00:00")),
    ("2026-12-02", "", 330, (1380, 1440), ("2026-12-02T17:30:00+00:00", "2026-12-02T18:30:00+00:00")),
    ("2026-11-01", "America/Los_Angeles", 0, (0, 1440), ("2026-11-01T07:00:00+00:00", "2026-11-02T08:00:00+00:00")),
    ("2026-11-01", "America/Los_Angeles", 0, (90, 180), None),
    ("2026-03-08", "America/Los_Angeles", 0, (120, 240), None),
])
def test_calendar_search_window_is_anonymous_and_requires_unique_endpoints(
        client, monkeypatch, day, zone, offset, interval, expected):
    from intelliplan import scheduler_clock

    current = date.fromisoformat(day)
    monkeypatch.setattr(scheduler_clock, "now_for", lambda *a, **k: datetime.combine(current, datetime.min.time()))
    monkeypatch.setattr(scheduler_clock, "timezone_for", lambda uid: (zone, offset))
    monkeypatch.setattr(App, "_calendar_busy_by_date", lambda *a, **k: {current: [interval]})
    login(client, make_user())

    def search_window():
        response = client.get(f"/api/scheduler/calendar?date={day}")
        assert response.status_code == 200
        item = response.get_json()["items"][0]
        assert item["kind"] == "busy" and item["title"] == "Busy"
        return item["calendar_search_window"]

    first = search_window()
    if expected is None:
        assert first is None
        return
    assert (first["start"], first["end"]) == expected
    assert set(first) == {"start", "end", "proof"}
    assert len(first["proof"]) == 64
    assert search_window() == first
    login(client, make_user("tt+other@example.com"))
    assert search_window()["proof"] != first["proof"]



def test_scheduler_calendar_reads_a_month_in_one_calendar_query(client, monkeypatch):
    login(client, make_user())
    calls = []
    last = MONDAY + timedelta(days=30)

    def busy(days, start, require_complete):
        calls.append((days, start, require_complete))
        return {last: [(12 * 60, 13 * 60)]}

    monkeypatch.setattr(App, "_calendar_busy_by_date", busy)
    response = client.get(f"/api/scheduler/calendar?date={MONDAY}&days=31")
    assert response.status_code == 200
    days = response.get_json()["days"]
    assert len(days) == 31
    assert days[0]["date"] == MONDAY.isoformat()
    assert days[-1]["items"][0]["kind"] == "busy"
    assert calls == [(31, MONDAY, True)]
    assert client.get("/api/scheduler/calendar?days=32").status_code == 400
    assert client.get("/api/scheduler/calendar?days=invalid").status_code == 400
    assert client.get("/api/scheduler/calendar?days=7&duration=30").status_code == 400
