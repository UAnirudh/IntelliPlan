"""The live plan calendar feed: a secret URL calendars subscribe to.

Pins the two halves separately:

* the renderer -- valid RFC 5545 (VCALENDAR/VEVENT, CRLF, folding,
  escaping), UTC times when the student's timezone is known, UIDs that
  survive a re-fetch, and nothing in it the student did not put in the plan;
* the route -- the token is the only credential, so a wrong, malformed,
  rotated or revoked token is a plain 404, and the link can be created,
  replaced and turned off from Settings.
"""

from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta

import pytest
from db_test_support import delete_identities_for

from intelliplan.services import plan_feed

NOW = datetime(2026, 10, 1, 12, 0)  # naive UTC


def plan():
    return {"schedule": [
        {"date": "2026-10-01", "blocks": [
            {"block_id": "d1-b1", "assignment": "Essay; draft, v2\nnotes", "course": "English",
             "start_iso": "2026-09-28T16:00:00", "end_iso": "2026-09-28T16:45:00",
             "due_date": "2026-10-03", "notes": "private thoughts about my teacher"},
            {"block_id": "d1-b2", "assignment": "Long break", "is_break": True,
             "start_iso": "2026-09-28T16:45:00", "end_iso": "2026-09-28T17:00:00"},
            {"block_id": "d1-b3", "assignment": "Problem set", "course": "Calc",
             "time_slot": "7:00 PM - 7:30 PM"},
            {"block_id": "u1", "assignment": "No room", "unplaced": True,
             "time_slot": "No free time — needs rescheduling"},
        ]},
    ]}


def events(ics):
    return re.findall(r"BEGIN:VEVENT\r\n(.*?)END:VEVENT", ics, re.S)


def unfold(ics):
    return ics.replace("\r\n ", "")


# ── Renderer ──────────────────────────────────────────────────────────


def test_is_a_well_formed_calendar():
    ics = plan_feed.build_plan_calendar(plan(), tz_name="America/Los_Angeles", now=NOW)
    assert ics.startswith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")
    assert ics.endswith("END:VCALENDAR\r\n")
    assert "\n" not in ics.replace("\r\n", "")  # CRLF only
    assert ics.count("BEGIN:VEVENT") == ics.count("END:VEVENT") == 3  # 2 blocks + 1 due date
    for ev in events(ics):
        assert re.search(r"^UID:\S+@intelliplan\.tech\r$", ev, re.M)
        assert "DTSTAMP:20261001T120000Z" in ev
    for line in ics.split("\r\n"):
        assert len(line.encode("utf-8")) <= 75
    assert "METHOD:PUBLISH" in ics and "REFRESH-INTERVAL;VALUE=DURATION:PT1H" in ics


def test_times_are_utc_when_the_timezone_is_known():
    ics = plan_feed.build_plan_calendar(plan(), tz_name="America/Los_Angeles", now=NOW)
    # 4:00 PM PDT on Oct 1 -> 23:00Z; the ISO's stale generation date is ignored.
    assert "DTSTART:20261001T230000Z" in ics
    assert "DTEND:20261001T234500Z" in ics
    # time_slot fallback: 7 PM PDT -> 02:00Z next day.
    assert "DTSTART:20261002T020000Z" in ics


@pytest.mark.parametrize('slot', ['2:30 AM - 3:00 AM', '1:30 AM - 2:30 AM'])
def test_spring_forward_gap_is_not_published_as_an_invalid_event(slot):
    data = {'schedule': [{'date': '2026-03-08', 'blocks': [
        {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': slot}]}]}
    with pytest.raises(plan_feed.InvalidCalendarTimeError):
        plan_feed.build_plan_calendar(data, tz_name='America/Los_Angeles', now=NOW)


def test_valid_session_across_spring_forward_remains_publishable():
    data = {'schedule': [{'date': '2026-03-08', 'blocks': [
        {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': '1:30 AM - 3:30 AM'}]}]}
    ics = plan_feed.build_plan_calendar(data, tz_name='America/Los_Angeles', now=NOW)
    assert 'DTSTART:20260308T093000Z' in ics
    assert 'DTEND:20260308T103000Z' in ics


def test_overnight_gap_reports_the_scheduled_day():
    data = {'schedule': [{'date': '2026-03-07', 'blocks': [
        {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': '11:30 PM - 2:30 AM'}]}]}
    with pytest.raises(plan_feed.InvalidCalendarTimeError) as caught:
        plan_feed.build_plan_calendar(data, tz_name='America/Los_Angeles', now=NOW)
    assert caught.value.day == date(2026, 3, 7)


def test_repeated_fall_time_uses_first_occurrence_consistently():
    data = {'schedule': [{'date': '2026-11-01', 'blocks': [
        {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': '1:00 AM - 1:30 AM'}]}]}
    ics = plan_feed.build_plan_calendar(data, tz_name='America/Los_Angeles', now=NOW)
    assert 'DTSTART:20261101T080000Z' in ics
    assert 'DTEND:20261101T083000Z' in ics


def test_floating_wall_clock_when_no_timezone_is_recorded():
    ics = plan_feed.build_plan_calendar(plan(), tz_name="", now=NOW)
    assert "DTSTART:20261001T160000\r\n" in ics
    assert "Z\r\nDTEND" not in ics


@pytest.mark.parametrize('slot', [
    '4:00 PM – 4:45 PM',
    '16:00 - 16:45',
    '16:00–16:45',
    '4:00 p.m. - 4:45 p.m.',
])
def test_calendar_accepts_the_same_clock_formats_as_the_timeline(slot):
    from intelliplan.services.timeline import _block_minutes

    block = {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': slot}
    assert _block_minutes(block) == (16 * 60, 16 * 60 + 45)
    data = {'schedule': [{'date': '2026-10-01', 'blocks': [block]}]}
    ics = plan_feed.build_plan_calendar(data, now=NOW)
    assert 'DTSTART:20261001T160000\r\n' in ics
    assert 'DTEND:20261001T164500\r\n' in ics


def test_calendar_24_hour_midnight_is_the_next_day():
    data = {'schedule': [{'date': '2026-10-01', 'blocks': [
        {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': '23:30–24:00'}]}]}
    ics = plan_feed.build_plan_calendar(data, now=NOW)
    assert 'DTSTART:20261001T233000\r\n' in ics
    assert 'DTEND:20261002T000000\r\n' in ics


def test_text_is_escaped():
    ics = unfold(plan_feed.build_plan_calendar(plan(), now=NOW))
    assert "SUMMARY:Essay\\; draft\\, v2\\nnotes (English)" in ics
    assert plan_feed.ics_escape("a\\b") == "a\\\\b"


def test_long_lines_fold_on_character_boundaries():
    long = {"schedule": [{"date": "2026-10-01", "blocks": [
        {"assignment": "Ünïcödé " * 20, "course": "Français", "time_slot": "4:00 PM - 5:00 PM"}]}]}
    ics = plan_feed.build_plan_calendar(long, now=NOW)
    for line in ics.split("\r\n"):
        assert len(line.encode("utf-8")) <= 75
    assert ("SUMMARY:" + "Ünïcödé " * 20).strip() in unfold(ics)


def test_uids_are_stable_across_fetches():
    a = plan_feed.build_plan_calendar(plan(), now=NOW)
    b = plan_feed.build_plan_calendar(plan(), now=NOW + timedelta(hours=3))
    uids = lambda s: re.findall(r"^UID:(.*)\r$", s, re.M)
    assert uids(a) == uids(b) and len(set(uids(a))) == len(uids(a))
    # ...and an unchanged plan has an unchanged ETag despite the new DTSTAMP.
    assert a != b
    assert plan_feed.content_etag(a).startswith('W/"')
    assert plan_feed.content_etag(a) == plan_feed.content_etag(b)
    changed = plan()
    changed["schedule"][0]["blocks"][0]["start_iso"] = "2026-09-28T15:00:00"
    assert plan_feed.content_etag(plan_feed.build_plan_calendar(changed, now=NOW)) != plan_feed.content_etag(a)


def test_block_uid_survives_a_cross_day_move_and_is_unique_by_subscription():
    original_plan = plan()
    moved = plan()
    moved["schedule"][0]["date"] = "2026-10-02"
    uid = lambda data, scope: re.search(r"^UID:(.*)\r$", events(
        plan_feed.build_plan_calendar(data, now=NOW, calendar_id=scope))[0], re.M)[1]
    assert uid(original_plan, "first") == uid(moved, "first")
    assert uid(original_plan, "first") != uid(original_plan, "second")



def test_due_event_uid_is_scoped_to_subscription_and_stable_across_fetches():
    items = [{"title": "Lab", "course": "Chemistry", "due_date": "2026-10-05"}]

    def uid(scope, detail="full", when=NOW):
        calendar = plan_feed.build_plan_calendar({}, items, now=when, calendar_id=scope, detail=detail)
        event = next(event for event in events(calendar) if "VALUE=DATE" in event)
        return re.search(r"^UID:(.*)\r$", event, re.M)[1]

    assert uid("first") == uid("first", "private", NOW + timedelta(hours=1))
    assert uid("first") != uid("second")


@pytest.mark.parametrize("task_id,identity", [
    ("11::step::1", ("canvas", "11", "7", "url")),
    ("manual-11", ("manual", "11", "", "")),
])
def test_stale_deadline_absent(task_id, identity):
    block = {"time_slot": "7:00 PM - 7:30 PM", "task_id": task_id, "assignment": "Lab part 1", "parent_title": "Lab",
             "course": "Science", "due_date": "2026-10-03"}
    rows = [{"title": "Lab", "course": "Science", "due_date": "2026-10-05", "identity": identity}]
    result = plan_feed.build_plan_calendar({"schedule": [{"date": "2026-10-01", "blocks": [block]}]}, rows, now=NOW)
    assert "DTSTART;VALUE=DATE:20261003" not in result
    assert "DTSTART;VALUE=DATE:20261005" in result


@pytest.mark.parametrize("task_id,course,ambiguous", [
    ("11::step::1", "Science", True),
    (None, "Science", False),
    ("11::step::1", "Art", False),
    ("12::step::1", "Science", False),  # unrelated id 12 case
])
def test_plan_calendar_due_date_preserved(task_id, course, ambiguous):
    block = {
        "time_slot": "7:00 PM - 7:30 PM",
        "task_id": task_id,
        "assignment": "Lab",
        "parent_title": "Lab",
        "course": course,
        "due_date": "2026-10-03"
    }

    row = {"title": "Lab", "course": "Science", "due_date": "2026-10-05", "identity": ("canvas", "11", "7", "url1")}
    rows = [row]
    if ambiguous:
        rows.append({**row, "identity": ("canvas", "11", "7", "url2")})

    result = plan_feed.build_plan_calendar({"schedule": [{"date": "2026-10-01", "blocks": [block]}]}, rows, now=NOW)
    assert "DTSTART;VALUE=DATE:20261003" in result


def test_distinct_source_deadlines_keep_stable_private_uids_and_do_not_duplicate_plan_rows():
    first = {"title": "Lab", "course": "Chem", "due_date": "2026-10-05",
             "identity": ("canvas", "synthetic-id-1", "7", "https://example.test/private")}
    second = {**first, "identity": ("canvas", "synthetic-id-2", "7", "https://example.test/private")}
    plan_data = {"schedule": [{"date": "2026-10-01", "blocks": [
        {"block_id": "study", "assignment": "Lab", "course": "Chem", "due_date": "2026-10-05",
         "time_slot": "4:00 PM - 5:00 PM"}]}]}
    def deadlines(rows):
        calendar = plan_feed.build_plan_calendar(plan_data, rows, now=NOW, calendar_id='fixture')
        assert 'synthetic-id' not in calendar and 'example.test/private' not in calendar
        return [event for event in events(calendar) if 'CATEGORIES:Deadline' in event]

    original = deadlines([first, second, first])
    reversed_rows = deadlines([second, first])
    uids = lambda rows: {re.search(r'^UID:(.*)\r$', event, re.M)[1] for event in rows}
    assert len(original) == 2 and len(uids(original)) == 2
    assert uids(original) == uids(reversed_rows)


@pytest.mark.parametrize('source,identity', [
    ('canvas', '12'), ('schoology', '12'), ('google_classroom', 'gc-12'),
    ('blackboard', 'bb-7-12'), ('moodle', 'mdl-12'), ('notion', 'n-12'), ('todoist', 't-12'),
])
def test_deadline_source_identity_distinguishes_provider_rows(source, identity):
    from intelliplan.services.lms_sync import deadline_identity
    row = {'source': source, 'id': identity, 'course_id': '7'}
    assert deadline_identity(row) != deadline_identity({**row, 'id': identity + '-other'})
    assert deadline_identity(row) != deadline_identity({**row, 'source': 'another-provider'})


@pytest.mark.parametrize('identity', ['', 'gc-', 'mdl-', 'bb-7-', True, None])
def test_missing_provider_ids_are_not_treated_as_reliable(identity):
    from intelliplan.services.lms_sync import deadline_identity
    assert deadline_identity({'source': 'blackboard', 'id': identity}) is None


def test_due_dates_are_all_day_transparent_and_deduped():
    items = [{"title": "Essay; draft, v2\nnotes", "course": "English", "due_date": "2026-10-03"},
             {"title": "Lab", "course": "Chem", "due_date": "2026-10-05"},
             {"title": "Ancient", "course": "Chem", "due_date": "2025-01-01"}]
    ics = plan_feed.build_plan_calendar(plan(), items, now=NOW)
    due = [e for e in events(ics) if "VALUE=DATE" in e]
    assert len(due) == 2  # the essay once (plan + list), the lab; the old one dropped
    lab = next(e for e in due if "Lab" in e)
    assert "DTSTART;VALUE=DATE:20261005" in lab and "DTEND;VALUE=DATE:20261006" in lab
    assert "TRANSP:TRANSPARENT" in lab


def test_breaks_and_unplaced_blocks_are_left_out():
    ics = plan_feed.build_plan_calendar(plan(), now=NOW)
    assert "Long break" not in ics and "No room" not in ics


def test_nothing_the_student_did_not_put_in_the_plan():
    ics = plan_feed.build_plan_calendar(plan(), now=NOW, link="https://intelliplan.tech/scheduler")
    assert "private thoughts" not in ics  # block notes stay in the app
    assert "@example.com" not in ics


def test_private_mode_hides_titles_and_courses():
    ics = plan_feed.build_plan_calendar(
        plan(), [{"title": "Lab", "course": "Chem", "due_date": "2026-10-05"}],
        now=NOW, detail="private")
    for word in ("Essay", "English", "Calc", "Problem set", "Lab", "Chem"):
        assert word not in ics
    assert "SUMMARY:Study block" in ics and "SUMMARY:Assignment due" in ics


# ── Route ─────────────────────────────────────────────────────────────


@pytest.fixture
def client():
    import App

    App.app.config["TESTING"] = True
    App.limiter.enabled = False
    with App.app.test_client() as c:
        yield c
    App.limiter.enabled = True


@pytest.fixture
def user_id():
    import App
    from App import CalendarFeedToken, LinkedAccount, ManualTask, SavedSchedule, User, db

    email = "feed+owner@example.com"
    with App.app.app_context():
        existing_ids = [row.id for row in User.query.filter_by(email=email).all()]
        LinkedAccount.query.filter(LinkedAccount.user_id.in_(existing_ids)).delete(synchronize_session=False)
        delete_identities_for(User.query.filter_by(email=email))
        User.query.filter_by(email=email).delete(synchronize_session=False)
        db.session.commit()
        user = User(email=email, password_hash="x", name="Feed Owner Name")
        db.session.add(user)
        db.session.commit()
        uid = user.id
        App.invalidate_lms_cache_for_user(uid)
        today = date.today()
        data = {"schedule": [{"date": today.isoformat(), "blocks": [
            {"block_id": "d1-b1", "assignment": "Bio reading", "course": "Biology",
             "time_slot": "4:00 PM - 4:45 PM"}]}]}
        db.session.add(SavedSchedule(user_id=uid, is_active=True, schedule_data=json.dumps(data)))
        db.session.add(ManualTask(user_id=uid, title="Poster", course="Art",
                                  due_date=(today + timedelta(days=3)).isoformat()))
        db.session.commit()
    yield uid
    App.invalidate_lms_cache_for_user(uid)
    with App.app.app_context():
        for model in (CalendarFeedToken, LinkedAccount, ManualTask, SavedSchedule):
            model.query.filter_by(user_id=uid).delete(synchronize_session=False)
        delete_identities_for(User.query.filter_by(id=uid))
        User.query.filter_by(id=uid).delete(synchronize_session=False)
        db.session.commit()


def login(client, uid):
    with client.session_transaction() as sess:
        sess["_user_id"] = str(uid)
        sess["_fresh"] = True


def feed_path(urls):
    from urllib.parse import urlsplit

    return urlsplit(urls["https"]).path


def create(client, **body):
    resp = client.post("/api/calendar/feed", json=body)
    assert resp.status_code == 200, resp.get_data(as_text=True)
    return resp.get_json()


def test_managing_the_link_needs_a_login(client):
    assert client.get("/api/calendar/feed").status_code == 401
    assert client.post("/api/calendar/feed", json={}).status_code == 401
    assert client.post("/api/calendar/feed/revoke").status_code == 401


def test_create_gives_subscribe_links_for_every_calendar(client, user_id):
    login(client, user_id)
    assert client.get("/api/calendar/feed").get_json()["active"] is False
    d = create(client)
    assert d["active"] and d["detail"] == "full"
    urls = d["urls"]
    assert urls["webcal"].startswith("webcal://") and urls["webcal"].endswith(".ics")
    assert urls["https"].startswith("https://")
    assert urls["google"].startswith("https://calendar.google.com/calendar/render?cid=webcal%3A%2F%2F")
    # Creating again keeps the same link -- a second device must not break the first.
    assert create(client)["urls"] == urls


def test_scheduler_subscription_defaults_private_and_keeps_an_existing_link(client, user_id):
    login(client, user_id)
    first = client.post("/api/calendar/feed", json={"detail": "private", "create_only": True})
    assert first.status_code == 200 and "no-store" in first.headers["Cache-Control"]
    subscription = first.get_json()
    assert subscription["detail"] == "private"
    assert create(client, detail="full")["urls"] == subscription["urls"]
    second = create(client, detail="private", create_only=True)
    assert second["detail"] == "full"
    assert second["urls"] == subscription["urls"]


def test_the_feed_serves_the_plan_without_a_cookie(client, user_id):
    login(client, user_id)
    urls = create(client)["urls"]
    with client.session_transaction() as sess:
        sess.clear()
    resp = client.get(feed_path(urls))
    assert resp.status_code == 200
    assert resp.mimetype == "text/calendar"
    assert "private" in resp.headers["Cache-Control"]
    body = resp.get_data(as_text=True)
    assert "SUMMARY:Bio reading (Biology)" in body
    assert "SUMMARY:Due: Poster (Art)" in body
    # No identity in the feed: not the email, not the name.
    assert "feed+owner" not in body and "Feed Owner Name" not in body

    again = client.get(feed_path(urls), headers={"If-None-Match": resp.headers["ETag"]})
    assert again.status_code == 304
    # Existing clients may still have the former strong form cached. GET
    # compares validators weakly, so both forms (and *) must revalidate.
    old_tag = resp.headers['ETag'].removeprefix('W/')
    assert client.get(feed_path(urls), headers={'If-None-Match': old_tag}).status_code == 304
    assert client.get(feed_path(urls), headers={'If-None-Match': '*'}).status_code == 304


def test_the_feed_follows_plan_changes(client, user_id):
    import App
    from App import SavedSchedule, db

    login(client, user_id)
    path = feed_path(create(client)["urls"])
    first = client.get(path)
    with App.app.app_context():
        row = SavedSchedule.query.filter_by(user_id=user_id).first()
        data = json.loads(row.schedule_data)
        data["schedule"][0]["blocks"][0]["assignment"] = "Bio quiz prep"
        row.schedule_data = json.dumps(data)
        db.session.commit()
    second = client.get(path, headers={"If-None-Match": first.headers["ETag"]})
    assert second.status_code == 200
    assert "Bio quiz prep" in second.get_data(as_text=True)


@pytest.mark.parametrize(('progress', 'completed'), [
    ({'legacy': {'done': True}}, True),
    ({'current': {'done': False}, 'legacy': {'done': True}}, False),
    ({'current': {'done': True}, 'legacy': {'done': False}}, True),
])
def test_feed_uses_current_progress_or_legacy_fallback(client, user_id, progress, completed):
    from App import SavedSchedule, app, db

    with app.app_context():
        row = SavedSchedule.query.filter_by(user_id=user_id, is_active=True).one()
        data = json.loads(row.schedule_data)
        data['schedule'][0]['blocks'][0].update(block_id='current', id='legacy')
        row.schedule_data = json.dumps(data)
        row.progress_json = json.dumps(progress)
        db.session.commit()
    login(client, user_id)
    response = client.get(feed_path(create(client)['urls']))
    assert response.status_code == 200
    text = unfold(response.get_data(as_text=True))
    assert ('SUMMARY:✓ Bio reading (Biology)' in text) is completed


def test_calendar_does_not_mutate_reused_native_plan(client, user_id, monkeypatch):
    from types import SimpleNamespace
    import App

    plan = {'schedule': [{'date': '2026-10-01', 'blocks': [
        {'block_id': 'first', 'assignment': 'Practice', 'time_slot': '4:00 PM - 4:30 PM'}]}]}
    row = SimpleNamespace(schedule_data=plan, progress_json={'first': {'done': True}})
    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', SimpleNamespace(active=lambda uid: row))
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    assert 'SUMMARY:✓ Practice' in unfold(client.get(path).get_data(as_text=True))
    assert 'done' not in plan['schedule'][0]['blocks'][0]
    row.progress_json = {}
    assert 'SUMMARY:Practice' in unfold(client.get(path).get_data(as_text=True))


def test_calendar_shows_unchecked_block_as_unfinished(client, user_id):
    from App import SavedSchedule, app, db

    with app.app_context():
        row = SavedSchedule.query.filter_by(user_id=user_id, is_active=True).one()
        data = json.loads(row.schedule_data)
        data['schedule'][0]['blocks'][0]['done'] = True
        row.schedule_data = json.dumps(data)
        row.progress_json = json.dumps({'d1-b1': {'done': False}})
        db.session.commit()
    login(client, user_id)
    text = unfold(client.get(feed_path(create(client)['urls'])).get_data(as_text=True))
    assert 'SUMMARY:Bio reading (Biology)' in text
    assert 'SUMMARY:✓ Bio reading (Biology)' not in text


def test_private_subscription_revalidates_a_moved_study_session(client, user_id, monkeypatch):
    from App import SavedSchedule, app
    import notifications_glue

    monkeypatch.setattr(notifications_glue, "_timezone_for", lambda uid: "")
    login(client, user_id)
    path = feed_path(create(client, detail="private")["urls"])
    before = client.get(path)
    assert "no-store" in before.headers["Cache-Control"]
    assert "SUMMARY:Study block" in before.get_data(as_text=True)
    old_uid = re.search(r"^UID:(.*)\r$", events(before.get_data(as_text=True))[0], re.M)[1]

    with app.app_context():
        plan_data = json.loads(SavedSchedule.query.filter_by(user_id=user_id, is_active=True).one().schedule_data)
    session = plan_data["schedule"][0]["blocks"][0]
    session.update(start_iso="2026-10-01T18:00:00", end_iso="2026-10-01T18:45:00")
    saved = client.post("/schedule/save", json={"schedule_data": plan_data, "name": "Moved study session"})
    assert saved.status_code == 200 and saved.get_json()["status"] == "ok"

    after = client.get(path, headers={"If-None-Match": before.headers["ETag"]})
    assert after.status_code == 200
    text = after.get_data(as_text=True)
    assert "SUMMARY:Bio reading" not in text
    assert re.search(r"^UID:(.*)\r$", events(text)[0], re.M)[1] == old_uid
    day = plan_data["schedule"][0]["date"].replace("-", "")
    assert f"DTSTART:{day}T180000" in text
    assert f"DTSTART:{day}T160000" not in text
    unchanged = client.get(path, headers={"If-None-Match": after.headers["ETag"]})
    assert unchanged.status_code == 304 and "no-store" in unchanged.headers["Cache-Control"]
    refreshed = client.get("/api/calendar/feed").get_json()["last_fetched_at"]
    assert datetime.fromisoformat(refreshed).utcoffset() == timedelta(0)


def test_interactive_move_updates_active_study_and_the_subscribed_feed(client, user_id, monkeypatch):
    import App
    import notifications_glue

    day = date.today().isoformat()
    monkeypatch.setattr(App, "_planner_busy_by_date", lambda **kwargs: {})
    monkeypatch.setattr(App, "build_scheduler_personalization", lambda **kwargs: (None, None, None))
    monkeypatch.setattr(notifications_glue, "_timezone_for", lambda uid: "")
    login(client, user_id)
    path = feed_path(create(client)["urls"])
    previous = client.get(path)
    original = next(event for event in events(previous.get_data(as_text=True)) if "Bio reading" in event)
    uid = re.search(r"^UID:(.*)\r$", original, re.M)[1]
    loaded = client.get("/schedule/saved").get_json()
    schedule = loaded["data"]["schedule"]
    block = schedule[0]["blocks"].pop()
    tomorrow = (date.fromisoformat(day) + timedelta(days=1)).isoformat()
    block.update(start_iso=f"{tomorrow}T18:00:00", end_iso=f"{tomorrow}T18:30:00",
                 duration_minutes=30, time_slot="6:00 PM - 6:30 PM")
    schedule.append({"date": tomorrow, "blocks": [block]})
    payload = {"schedule_data": loaded["data"]}
    preview = client.post("/schedule/reflow", json=payload)
    assert preview.status_code == 200 and preview.get_json()["saved"] is False
    assert client.get(path, headers={"If-None-Match": previous.headers["ETag"]}).status_code == 304

    payload.update(schedule_id=loaded["id"], revision=loaded["revision"])
    moved = client.post("/schedule/reflow", json=payload)
    assert moved.status_code == 200 and moved.get_json()["saved"] is True
    assert client.get("/schedule/saved").get_json()["revision"] == moved.get_json()["revision"]
    next_session = client.get("/api/active/next", query_string={
        "block_id": block["block_id"], "date": tomorrow}).get_json()["next"]
    assert next_session["start_iso"] == f"{tomorrow}T18:00:00"
    assert next_session["planned_minutes"] == 30

    refreshed = client.get(path, headers={"If-None-Match": previous.headers["ETag"]})
    assert refreshed.status_code == 200
    latest = next(event for event in events(refreshed.get_data(as_text=True)) if "Bio reading" in event)
    assert re.search(r"^UID:(.*)\r$", latest, re.M)[1] == uid
    new_date = tomorrow.replace("-", "")
    assert f"DTSTART:{new_date}T180000" in latest and f"DTEND:{new_date}T183000" in latest
    assert client.post("/schedule/reflow", json=payload).status_code == 409


def test_interactive_move_refuses_to_overwrite_a_concurrent_plan_edit(client, user_id, monkeypatch):
    import App
    from intelliplan.persistence.schedule_plans import plans

    login(client, user_id)
    loaded = client.get("/schedule/saved").get_json()
    monkeypatch.setattr(App, "build_scheduler_personalization", lambda **kwargs: (None, None, None))

    def concurrent_change(**kwargs):
        repository = plans()
        current = repository.active(user_id)
        data = json.loads(current.schedule_data)
        data["concurrent_edit"] = True
        assert repository.replace(user_id, current, json.dumps(data))
        return {}

    monkeypatch.setattr(App, "_planner_busy_by_date", concurrent_change)
    response = client.post("/schedule/reflow", json={
        "schedule_data": loaded["data"], "schedule_id": loaded["id"], "revision": loaded["revision"],
    })
    assert response.status_code == 409 and response.get_json()["saved"] is False
    assert client.get("/schedule/saved").get_json()["data"]["concurrent_edit"] is True


@pytest.mark.parametrize("reschedule,legacy_id", [(False, False), (True, False), (True, True)])
def test_timeline_move_reaches_subscribed_feed_with_same_uid(client, user_id, monkeypatch, reschedule, legacy_id):
    import App
    import notifications_glue
    from intelliplan import scheduler_clock

    # Keep this entirely synthetic: no linked external calendars are read.
    monkeypatch.setattr(App, '_calendar_busy_by_date', lambda *args, **kwargs: {})
    monkeypatch.setattr(notifications_glue, '_timezone_for', lambda uid: '')
    login(client, user_id)
    if legacy_id:
        with App.app.app_context():
            row = App.SavedSchedule.query.filter_by(user_id=user_id, is_active=True).one()
            data = json.loads(row.schedule_data)
            block = data['schedule'][0]['blocks'][0]
            block['id'] = block.pop('block_id')
            row.schedule_data = json.dumps(data)
            App.db.session.commit()
    path = feed_path(create(client, detail='private')['urls'])
    before = client.get(path)
    before_events = events(before.get_data(as_text=True))
    before_event = next(event for event in before_events if 'SUMMARY:Study block' in event)
    uid = re.search(r'^UID:(.*)\r$', before_event, re.M)[1]
    today = date.today()
    destination = today + timedelta(days=1) if reschedule else today
    payload = {'block_id': 'd1-b1', 'date': today.isoformat(), 'start': '18:00'}
    if reschedule:
        monkeypatch.setattr(scheduler_clock, "utcnow", lambda: datetime.combine(today, datetime.min.time()))
        agenda = client.get('/api/scheduler/calendar', headers={'X-Timezone': 'UTC'}).get_json()
        payload.update(destination_date=destination.isoformat(), duration_minutes=45, timezone='UTC',
                       expected_plan_revision=agenda['plan_revision'], expected_timezone_label=agenda['move_timezone_label'])

    preview = client.post('/api/today/timeline/move', json={**payload, 'preview': True})
    assert preview.status_code == 200 and preview.get_json()['saved'] is False
    assert client.get(path, headers={'If-None-Match': before.headers['ETag']}).status_code == 304

    moved = client.post('/api/today/timeline/move', json={**payload, 'preview': False, 'reviewed': preview.get_json()['reviewed']})
    assert moved.status_code == 200 and moved.get_json()['saved'] is True
    after = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert after.status_code == 200
    after_events = events(after.get_data(as_text=True))
    study_events = [event for event in after_events if 'SUMMARY:Study block' in event]
    assert len(study_events) == 1
    assert re.search(r'^UID:(.*)\r$', study_events[0], re.M)[1] == uid
    assert f"DTSTART:{destination:%Y%m%d}T180000" in study_events[0]
    if reschedule:
        assert f"DTEND:{destination:%Y%m%d}T184500" in study_events[0]
    assert client.get(path, headers={'If-None-Match': after.headers['ETag']}).status_code == 304




def test_moved_untimed_session_does_not_break_other_subscribed_events(client, user_id, monkeypatch):
    import App
    import notifications_glue
    from intelliplan.api.next_action import _apply_to_schedule_data

    monkeypatch.setattr(App, '_calendar_busy_by_date', lambda *args, **kwargs: {})
    monkeypatch.setattr(notifications_glue, '_timezone_for', lambda uid: '')
    day = date.today()
    with App.app.app_context():
        row = App.SavedSchedule.query.filter_by(user_id=user_id, is_active=True).one()
        plan = json.loads(row.schedule_data)
        block = plan['schedule'][0]['blocks'][0]
        block.update(task_id='moved-task', duration_minutes=45)
        plan['schedule'][0]['blocks'].append({
            'block_id': 'keep', 'task_id': 'keep-task', 'assignment': 'Keep studying',
            'duration_minutes': 30, 'time_slot': '5:00 PM - 5:30 PM'})
        row.schedule_data = json.dumps(plan)
        App.db.session.commit()
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200
    assert 'Bio reading' in before.get_data(as_text=True)
    original = next(event for event in events(before.get_data(as_text=True)) if 'Bio reading' in event)
    original_uid = re.search(r'^UID:(.*)\r$', original, re.M)[1]
    with App.app.app_context():
        row = App.SavedSchedule.query.filter_by(user_id=user_id, is_active=True).one()
        plan = _apply_to_schedule_data(json.loads(row.schedule_data), action='move',
                                       task_id='moved-task', day=day, to_day=day + timedelta(days=1), minutes=0)
        assert plan['schedule'][1]['blocks'][0]['unplaced'] is True
        row.schedule_data = json.dumps(plan)
        App.db.session.commit()
    after = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert after.status_code == 200
    assert 'Keep studying' in after.get_data(as_text=True)
    assert 'Due: Poster' in after.get_data(as_text=True)
    assert 'Bio reading' not in after.get_data(as_text=True)
    moved_day = day + timedelta(days=1)
    payload = {'block_id': 'd1-b1', 'date': moved_day.isoformat(), 'start': '16:00'}
    preview = client.post('/api/today/timeline/move', json={**payload, 'preview': True})
    assert preview.status_code == 200 and preview.get_json()['allowed'] is True
    placed = client.post('/api/today/timeline/move', json={**payload, 'reviewed': preview.get_json()['reviewed']})
    assert placed.status_code == 200 and placed.get_json()['saved'] is True
    refreshed = client.get(path, headers={'If-None-Match': after.headers['ETag']})
    assert refreshed.status_code == 200
    event = next(event for event in events(refreshed.get_data(as_text=True)) if 'Bio reading' in event)
    assert re.search(r'^UID:(.*)\r$', event, re.M)[1] == original_uid
    assert f"DTSTART:{moved_day.strftime('%Y%m%d')}T160000" in event
    assert f"DTEND:{moved_day.strftime('%Y%m%d')}T164500" in event


def test_shortened_session_updates_the_subscribed_feed_with_same_uid(client, user_id, monkeypatch):
    import App
    import notifications_glue
    from intelliplan.api.next_action import _apply_to_schedule_data

    monkeypatch.setattr(App, '_calendar_busy_by_date', lambda *args, **kwargs: {})
    monkeypatch.setattr(notifications_glue, '_timezone_for', lambda uid: '')
    day = date.today()
    with App.app.app_context():
        row = App.SavedSchedule.query.filter_by(user_id=user_id, is_active=True).one()
        plan = json.loads(row.schedule_data)
        block = plan['schedule'][0]['blocks'][0]
        block.update(task_id='synthetic-task', duration_minutes=45,
                     start_iso=f'{day}T16:00:00', end_iso=f'{day}T16:45:00')
        row.schedule_data = json.dumps(plan)
        App.db.session.commit()
    login(client, user_id)
    path = feed_path(create(client, detail='private')['urls'])
    before = client.get(path)
    original = next(event for event in events(before.get_data(as_text=True)) if 'SUMMARY:Study block' in event)
    uid = re.search(r'^UID:(.*)\r$', original, re.M)[1]
    assert f"DTEND:{day.strftime('%Y%m%d')}T164500" in original
    with App.app.app_context():
        row = App.SavedSchedule.query.filter_by(user_id=user_id, is_active=True).one()
        updated = _apply_to_schedule_data(json.loads(row.schedule_data), action='shorten',
                                          task_id='synthetic-task', day=day, to_day=None, minutes=30)
        row.schedule_data = json.dumps(updated)
        App.db.session.commit()
    after = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert after.status_code == 200
    shortened = next(event for event in events(after.get_data(as_text=True)) if 'SUMMARY:Study block' in event)
    assert re.search(r'^UID:(.*)\r$', shortened, re.M)[1] == uid
    assert f"DTSTART:{day.strftime('%Y%m%d')}T160000" in shortened
    assert f"DTEND:{day.strftime('%Y%m%d')}T163000" in shortened


def test_calendar_feed_follows_the_configured_mongo_plan_repository(client, user_id, monkeypatch):
    import mongomock
    import App
    import notifications_glue
    from intelliplan.persistence.codec import pack_document
    from intelliplan.persistence.mongo import MongoStore
    from intelliplan.persistence.mongo_schedule_plans import MongoPlans

    mongo_client = mongomock.MongoClient()
    store = MongoStore('mongodb://test', 'calendar_test', client_factory=lambda *args, **kwargs: mongo_client)
    store.transaction = lambda work: work(store.database, None)
    store.database.users.insert_one({'id': user_id})
    day = date.today().isoformat()
    data = {'schedule': [{'date': day, 'blocks': [{
        'block_id': 'mongo-block', 'id': 'legacy', 'assignment': 'Synthetic Mongo work', 'course': 'Math',
        'duration_minutes': 45, 'start_iso': day + 'T16:00:00', 'end_iso': day + 'T16:45:00',
    }]}]}
    store.database.saved_schedules.insert_one(pack_document({
        'id': 101, 'user_id': user_id, 'is_active': True, 'created_at': '2026-01-01T00:00:00',
        'schedule_data': json.dumps(data), 'progress_json': json.dumps({'legacy': {'done': True}}),
    }))
    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', MongoPlans(store))
    monkeypatch.setattr(App, '_calendar_busy_by_date', lambda *args, **kwargs: {})
    monkeypatch.setattr(notifications_glue, '_timezone_for', lambda uid: '')
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert 'SUMMARY:✓ Synthetic Mongo work' in unfold(before.get_data(as_text=True))
    assert 'Bio reading' not in before.get_data(as_text=True)  # stale SQL fixture
    original = next(event for event in events(before.get_data(as_text=True)) if 'Synthetic Mongo work' in event)
    uid = re.search(r'^UID:(.*)\r$', original, re.M)[1]

    sql_plan = client.get("/schedule/saved").get_json()
    interactive_edit = {"schedule_data": sql_plan["data"], "schedule_id": sql_plan["id"],
                        "revision": sql_plan["revision"]}
    for url in ("/schedule/reflow", "/schedule/update"):
        blocked = client.post(url, json=interactive_edit)
        assert blocked.status_code == 409
        assert blocked.get_json()["saved"] is False
        assert "Today timeline" in blocked.get_json()["message"]
    assert client.get("/schedule/saved").get_json()["revision"] == sql_plan["revision"]
    assert client.get(path, headers={"If-None-Match": before.headers["ETag"]}).status_code == 304

    payload = {'block_id': 'mongo-block', 'date': day, 'start': '18:00'}
    reviewed = client.post('/api/today/timeline/move', json={**payload, 'preview': True}).get_json()['reviewed']
    moved = client.post('/api/today/timeline/move', json={**payload, 'preview': False, 'reviewed': reviewed})
    assert moved.status_code == 200 and moved.get_json()['saved'] is True
    after = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert after.status_code == 200
    event = next(event for event in events(after.get_data(as_text=True)) if 'Synthetic Mongo work' in event)
    assert re.search(r'^UID:(.*)\r$', event, re.M)[1] == uid
    assert f"DTSTART:{day.replace('-', '')}T180000" in event

    # The session-completion path writes to this same repository. Start with
    # an unfinished synthetic block and verify the next feed revalidation.
    from types import SimpleNamespace
    from active_glue import _complete_saved_plan_block
    from intelliplan.persistence.codec import update_fields
    store.database.saved_schedules.update_one({'id': 101}, update_fields({'progress_json': '{}'}))
    unfinished = client.get(path, headers={'If-None-Match': after.headers['ETag']})
    assert unfinished.status_code == 200
    assert 'SUMMARY:✓ Synthetic Mongo work' not in unfold(unfinished.get_data(as_text=True))
    with App.app.app_context():
        _complete_saved_plan_block(SimpleNamespace(
            completed_work=True, user_id=user_id, guest_session_id=None,
            block_id='mongo-block', task_id=None, title='Synthetic Mongo work',
            started_at=datetime.utcnow()))
    completed = client.get(path, headers={'If-None-Match': unfinished.headers['ETag']})
    assert completed.status_code == 200
    completed_events = [event for event in events(completed.get_data(as_text=True))
                        if 'Synthetic Mongo work' in event]
    assert len(completed_events) == 1
    assert re.search(r'^UID:(.*)\r$', completed_events[0], re.M)[1] == uid
    assert 'SUMMARY:✓ Synthetic Mongo work' in unfold(completed_events[0])


def test_calendar_store_failure_is_not_an_empty_success(client, user_id, monkeypatch):
    import App

    class UnavailablePlans:
        def active(self, uid):
            raise RuntimeError('synthetic private diagnostic')

    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', UnavailablePlans())
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    response = client.get(path)
    assert response.status_code == 503
    assert 'no-store' in response.headers['Cache-Control']
    assert 'BEGIN:VCALENDAR' not in response.get_data(as_text=True)
    assert 'synthetic private diagnostic' not in response.get_data(as_text=True)


@pytest.mark.parametrize('invalid', ['not-json', '[]', [], 7])
def test_configured_plan_store_rejects_invalid_progress_and_recovers(client, user_id, monkeypatch, invalid):
    from types import SimpleNamespace
    import App

    row = SimpleNamespace(schedule_data={'schedule': [{'date': '2026-10-01', 'blocks': [
        {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': '4:00 PM - 4:30 PM'}]}]},
        progress_json='{"synthetic":{"done":true}}')
    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository',
                        SimpleNamespace(active=lambda uid: row))
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200
    assert 'SUMMARY:✓ Practice' in unfold(before.get_data(as_text=True))
    row.progress_json = invalid
    failed = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert failed.status_code == 503
    assert 'no-store' in failed.headers['Cache-Control']
    assert 'BEGIN:VCALENDAR' not in failed.get_data(as_text=True)
    assert client.get('/api/calendar/feed').json['issue'] == {'code': 'unavailable'}
    row.progress_json = {'synthetic': {'done': True}}
    assert 'SUMMARY:✓ Practice' in unfold(client.get(path).get_data(as_text=True))


def test_calendar_rejects_skipped_local_time_and_recovers(client, user_id, monkeypatch):
    import calendar_feed_glue
    import notifications_glue

    data = {'schedule': [{'date': '2026-03-08', 'blocks': [
        {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': '1:30 AM - 3:30 AM'}]}]}
    monkeypatch.setattr(calendar_feed_glue, '_calendar_plan', lambda uid: data)
    monkeypatch.setattr(notifications_glue, '_timezone_for', lambda uid: 'America/Los_Angeles')
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200
    data['schedule'][0]['blocks'][0]['time_slot'] = '2:30 AM - 3:00 AM'
    failed = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert failed.status_code == 503
    assert 'no-store' in failed.headers['Cache-Control']
    assert 'BEGIN:VCALENDAR' not in failed.get_data(as_text=True)
    status = client.get('/api/calendar/feed').get_json()
    assert status['issue'] == {'code': 'invalid_local_time', 'date': '2026-03-08'}
    data['schedule'][0]['blocks'][0]['time_slot'] = '3:30 AM - 4:00 AM'
    recovered = client.get(path)
    assert recovered.status_code == 200
    assert 'DTSTART:20260308T103000Z' in recovered.get_data(as_text=True)
    assert client.get('/api/calendar/feed').get_json()['issue'] is None


def test_unreadable_start_does_not_publish_partial_calendar(client, user_id, monkeypatch):
    import calendar_feed_glue
    import notifications_glue

    data = {'schedule': [{'date': '2026-10-01', 'blocks': [
        {'block_id': 'synthetic', 'assignment': 'Practice', 'time_slot': '4:00 PM - 4:30 PM'},
        {'block_id': 'unplaced', 'assignment': 'Not scheduled', 'unplaced': True}]}]}
    monkeypatch.setattr(calendar_feed_glue, '_calendar_plan', lambda uid: data)
    monkeypatch.setattr(notifications_glue, '_timezone_for', lambda uid: '')
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200
    assert 'SUMMARY:Practice' in before.get_data(as_text=True)
    data['schedule'][0]['blocks'][0]['time_slot'] = 'unreadable'
    failed = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert failed.status_code == 503 and 'no-store' in failed.headers['Cache-Control']
    assert 'BEGIN:VCALENDAR' not in failed.get_data(as_text=True)
    assert client.get('/api/calendar/feed').json['issue'] == {
        'code': 'invalid_schedule_time', 'date': '2026-10-01'}
    data['schedule'][0]['blocks'][0]['time_slot'] = '5:00 PM - 5:30 PM'
    recovered = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert recovered.status_code == 200 and 'DTSTART:20261001T170000' in recovered.get_data(as_text=True)
    assert client.get('/api/calendar/feed').json['issue'] is None


def test_calendar_settings_reports_unavailable_data_without_private_diagnostics(client, user_id, monkeypatch):
    import calendar_feed_glue

    login(client, user_id)
    create(client)
    def unavailable(uid):
        raise RuntimeError('synthetic private diagnostic')
    monkeypatch.setattr(calendar_feed_glue, '_calendar_plan', unavailable)
    response = client.get('/api/calendar/feed')
    assert response.status_code == 200
    assert response.json['active'] is True
    assert response.json['issue'] == {'code': 'unavailable'}
    assert 'no-store' in response.headers['Cache-Control']
    assert 'synthetic private diagnostic' not in response.get_data(as_text=True)


@pytest.mark.parametrize('failure', ['unavailable', 'invalid_plan', 'invalid_progress'])
def test_sql_calendar_plan_failure_does_not_erase_events(client, user_id, monkeypatch, failure):
    import notifications_glue

    login(client, user_id)
    path = feed_path(create(client)['urls'])

    def unavailable(ids):
        if failure == 'invalid_plan':
            return {user_id: (b'[]', b'{}')}
        if failure == 'invalid_progress':
            return {user_id: (b'{"schedule":[]}', b'not-json')}
        raise RuntimeError('synthetic private diagnostic')

    monkeypatch.setattr(notifications_glue, '_plan_payloads_for', unavailable)
    response = client.get(path)
    assert response.status_code == 503
    assert 'no-store' in response.headers['Cache-Control']
    assert 'BEGIN:VCALENDAR' not in response.get_data(as_text=True)
    assert 'synthetic private diagnostic' not in response.get_data(as_text=True)


def test_sql_calendar_with_no_saved_plan_remains_available(client, user_id):
    from App import SavedSchedule, app, db

    with app.app_context():
        SavedSchedule.query.filter_by(user_id=user_id).delete()
        db.session.commit()
    login(client, user_id)
    response = client.get(feed_path(create(client)['urls']))
    assert response.status_code == 200
    assert 'BEGIN:VCALENDAR' in response.get_data(as_text=True)
    assert 'Bio reading' not in response.get_data(as_text=True)


def test_calendar_task_store_failure_does_not_erase_deadlines(client, user_id):
    import App
    from sqlalchemy import event

    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200
    assert 'Due: Poster (Art)' in unfold(before.get_data(as_text=True))

    def fail_task_read(conn, cursor, statement, parameters, context, executemany):
        if App.ManualTask.__tablename__ in statement and statement.lstrip().upper().startswith('SELECT'):
            raise RuntimeError('synthetic private diagnostic')

    with App.app.app_context():
        engine = App.db.engine
    event.listen(engine, 'before_cursor_execute', fail_task_read)
    try:
        response = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    finally:
        event.remove(engine, 'before_cursor_execute', fail_task_read)
    assert response.status_code == 503
    assert 'no-store' in response.headers['Cache-Control']
    assert 'BEGIN:VCALENDAR' not in response.get_data(as_text=True)
    assert 'synthetic private diagnostic' not in response.get_data(as_text=True)
    recovered = client.get(path)
    assert recovered.status_code == 200
    assert 'Due: Poster (Art)' in unfold(recovered.get_data(as_text=True))


def test_calendar_cache_read_failure_does_not_publish_partial_feed(client, user_id, monkeypatch):
    import App

    due_date = (date.today() + timedelta(days=2)).isoformat()
    monkeypatch.setattr(App, '_lms_calendar_cache_get', lambda uid: [
        {'title': 'Synthetic deadline', 'course': 'Math', 'due_date': due_date}])
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200 and 'Due: Synthetic deadline' in unfold(before.get_data(as_text=True))

    def unavailable(uid):
        raise RuntimeError('synthetic private diagnostic')

    monkeypatch.setattr(App, '_lms_calendar_cache_get', unavailable)
    failed = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert failed.status_code == 503 and 'no-store' in failed.headers['Cache-Control']
    assert 'BEGIN:VCALENDAR' not in failed.get_data(as_text=True)
    assert 'synthetic private diagnostic' not in failed.get_data(as_text=True)
    assert client.get('/api/calendar/feed').json['issue'] == {'code': 'unavailable'}


def test_canvas_feed_keeps_same_named_assignments_distinct_after_due_date_change(client, user_id, monkeypatch):
    import App
    import canvas_helper

    with App.app.app_context():
        App.linked_accounts_repository().create_active(user_id, 'Synthetic school', 'canvas', {
            'canvas_url': 'https://canvas.example.test', 'canvas_token': 'synthetic-token'})
    state = {'due': (date.today() + timedelta(days=3)).isoformat(), 'calls': 0}
    monkeypatch.setattr(canvas_helper, 'fetch_assignment_overview',
                        lambda *a, **k: ([{'id': 7, 'name': 'Science'}], set()))

    def assignments(*args, **kwargs):
        state['calls'] += 1
        return ({7: [{'id': ident, 'course_id': 7, 'name': 'Synthetic lab',
                      'due_at': state['due'] + 'T12:00:00Z'} for ident in (11, 12)]}, True)

    monkeypatch.setattr(canvas_helper, 'fetch_course_assignment_lists', assignments)
    with App.app.app_context():
        planner_rows = App.collect_lms_assignments_for_user(user_id, observe_grade_pulse=False)
    assert len([row for row in planner_rows if row.get('title') == 'Synthetic lab']) == 1
    # A saved split session still carries the original deadline after a refresh.
    original_date = state['due']
    block = {'task_id': str(planner_rows[0]['id']) + '::step::1', 'assignment': 'Lab part 1',
             'parent_title': 'Synthetic lab', 'course': 'Science', 'due_date': original_date,
             'time_slot': '7:00 PM - 7:30 PM'}
    saved = {'schedule': [{'date': date.today().isoformat(), 'blocks': [block]}]}
    monkeypatch.setattr('calendar_feed_glue._calendar_plan', lambda uid: saved)
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200

    def deadline_uids(response):
        matches = [event for event in events(unfold(response.get_data(as_text=True)))
                   if 'SUMMARY:Due: Synthetic lab (Science)' in event]
        return {re.search(r'^UID:(.*)\r$', event, re.M)[1] for event in matches}

    original_uids = deadline_uids(before)
    assert len(original_uids) == 2
    cached = client.get(path)
    assert deadline_uids(cached) == original_uids and state['calls'] == 2
    state['due'] = (date.today() + timedelta(days=5)).isoformat()
    App.invalidate_lms_cache_for_user(user_id)
    after = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert after.status_code == 200 and deadline_uids(after) == original_uids
    labs = [event for event in events(unfold(after.get_data(as_text=True)))
            if 'SUMMARY:Due: Synthetic lab (Science)' in event]
    assert len(labs) == 2
    assert all('DTSTART;VALUE=DATE:' + state['due'].replace('-', '') in event for event in labs)
    assert 'Lab part 1' in after.get_data(as_text=True)
    assert 'DTSTART;VALUE=DATE:' + state['due'].replace('-', '') in after.get_data(as_text=True)


@pytest.mark.parametrize('source', ['classroom', 'blackboard', 'moodle'])
def test_connected_lms_same_named_deadlines_remain_distinct(client, user_id, monkeypatch, source):
    import App
    from types import SimpleNamespace

    due = (date.today() + timedelta(days=3)).isoformat()
    def rows(*args, **kwargs):
        return [{'id': source + '-' + str(ident), 'course_id': '7', 'title': 'Synthetic lab',
                 'course': 'Science', 'due_date': due} for ident in (11, 12)]
    if source == 'classroom':
        monkeypatch.setattr(App, '_classroom_access_token_for', lambda uid: ('synthetic', object()))
        monkeypatch.setattr(App, '_classroom_fetch_assignments', rows)
    elif source == 'blackboard':
        monkeypatch.setattr(App, '_blackboard_access_token_for', lambda uid: (
            'synthetic', SimpleNamespace(institution_url='https://example.test', bb_user_id='1')))
        monkeypatch.setattr(App, '_blackboard_fetch_assignments', rows)
    else:
        original_grants = App.lms_grants
        grant = SimpleNamespace(moodle_url='https://example.test', ws_token='synthetic', moodle_user_id='1')
        monkeypatch.setattr(App, 'lms_grants', lambda name: SimpleNamespace(get=lambda uid: grant)
                            if name == 'moodle' else original_grants(name))
        monkeypatch.setattr(App, '_moodle_fetch_assignments', rows)
    login(client, user_id)
    response = client.get(feed_path(create(client)['urls']))
    matches = [event for event in events(unfold(response.get_data(as_text=True)))
               if 'SUMMARY:Due: Synthetic lab (Science)' in event]
    assert response.status_code == 200 and len(matches) == 2
    assert len({re.search(r'^UID:(.*)\r$', event, re.M)[1] for event in matches}) == 2


def test_calendar_refreshes_canvas_after_cache_expiry_and_rejects_partial_sync(client, user_id, monkeypatch):
    import App
    import canvas_helper
    import grade_pulse_glue

    with App.app.app_context():
        App.linked_accounts_repository().create_active(user_id, 'Synthetic school', 'canvas', {
            'canvas_url': 'https://canvas.example.test', 'canvas_token': 'synthetic-token'})
    monkeypatch.setattr(App, '_LMS_CALENDAR_CACHE', {})
    state = {'calls': 0, 'complete': True, 'due': (date.today() + timedelta(days=3)).isoformat()}
    monkeypatch.setattr(canvas_helper, 'fetch_assignment_overview',
                        lambda *a, **k: ([{'id': 7, 'name': 'Geometry'}], set()))

    def assignments(*args, **kwargs):
        state['calls'] += 1
        return ({7: [{'id': 11, 'course_id': 7, 'name': 'Synthetic proof',
                       'due_at': state['due'] + 'T12:00:00Z'}]}, state['complete'])

    monkeypatch.setattr(canvas_helper, 'fetch_course_assignment_lists', assignments)
    monkeypatch.setattr(grade_pulse_glue, 'observe_assignments',
                        lambda *a, **k: pytest.fail('calendar refresh must not modify the plan'))
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200 and 'Due: Synthetic proof (Geometry)' in unfold(before.get_data(as_text=True))
    initial_calls = state['calls']
    App.invalidate_lms_cache_for_user(user_id)
    after = client.get(path)
    assert after.status_code == 200 and 'Due: Synthetic proof (Geometry)' in unfold(after.get_data(as_text=True))
    assert state['calls'] > initial_calls
    assert after.headers['ETag'] == before.headers['ETag']

    App.invalidate_lms_cache_for_user(user_id)
    state['complete'] = False
    failed = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert failed.status_code == 503 and 'no-store' in failed.headers['Cache-Control']
    assert 'BEGIN:VCALENDAR' not in failed.get_data(as_text=True)

    state['complete'] = True
    state['due'] = (date.today() + timedelta(days=4)).isoformat()
    recovered = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert recovered.status_code == 200
    assert 'Due: Synthetic proof (Geometry)' in unfold(recovered.get_data(as_text=True))
    assert recovered.headers['ETag'] != before.headers['ETag']

    # A cache hit must not bypass a source-policy change.
    from intelliplan.learning import policy
    original_decision = policy.decision
    monkeypatch.setattr(policy, 'decision', lambda user, capability:
                        (False, 'institution_policy') if capability == 'canvas'
                        else original_decision(user, capability))
    restricted = client.get(path, headers={'If-None-Match': recovered.headers['ETag']})
    assert restricted.status_code == 200
    assert 'Synthetic proof' not in restricted.get_data(as_text=True)


def test_calendar_does_not_cache_a_failed_lms_refresh(client, user_id, monkeypatch):
    import App
    import schoology_helper

    with App.app.app_context():
        App.linked_accounts_repository().create_active(user_id, 'Synthetic school', 'schoology', {
            'schoology_key': 'synthetic', 'schoology_secret': 'synthetic'})
    monkeypatch.setattr(App, '_LMS_CALENDAR_CACHE', {})

    def failed(*args):
        raise RuntimeError('synthetic failure')

    monkeypatch.setattr(schoology_helper, 'get_schoology_assignments', failed)
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    response = client.get(path)
    assert response.status_code == 503
    assert App._lms_calendar_cache_get(user_id) is None
    due = (date.today() + timedelta(days=2)).isoformat()
    monkeypatch.setattr(schoology_helper, 'get_schoology_assignments', lambda *a: [
        {'id': '1', 'title': 'Synthetic reading', 'course': 'English', 'due_date': due}])
    recovered = client.get(path)
    assert recovered.status_code == 200
    assert 'Due: Synthetic reading (English)' in unfold(recovered.get_data(as_text=True))


def test_calendar_rejects_a_partial_schoology_page_and_recovers(client, user_id, monkeypatch):
    import App
    import schoology_helper

    with App.app.app_context():
        App.linked_accounts_repository().create_active(user_id, 'Synthetic school', 'schoology', {
            'schoology_key': 'synthetic', 'schoology_secret': 'synthetic'})
    monkeypatch.setattr(App, '_LMS_CALENDAR_CACHE', {})
    state = {'partial': False}
    due = (date.today() + timedelta(days=2)).isoformat() + ' 18:00:00'

    def schoology(key, secret, endpoint):
        if endpoint == '/sections':
            return {'section': [{'id': 7, 'course_title': 'English'}],
                    'links': {'next': 'synthetic'} if state['partial'] else {}}
        return {'assignment': [{'id': 1, 'title': 'Synthetic reading', 'due': due}]}

    monkeypatch.setattr(schoology_helper, 'make_schoology_request', schoology)
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200 and 'Due: Synthetic reading (English)' in unfold(before.get_data(as_text=True))
    App.invalidate_lms_cache_for_user(user_id)
    state['partial'] = True
    failed = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert failed.status_code == 503 and 'no-store' in failed.headers['Cache-Control']
    assert App._lms_calendar_cache_get(user_id) is None
    state['partial'] = False
    recovered = client.get(path)
    assert recovered.status_code == 200 and 'Due: Synthetic reading (English)' in unfold(recovered.get_data(as_text=True))


@pytest.mark.parametrize('source', ['studentvue', 'hac', 'calendar_feed', 'classroom', 'blackboard', 'moodle', 'notion'])
def test_calendar_propagates_connector_partial_signal(client, user_id, monkeypatch, source):
    import App
    import ics_feed
    from types import SimpleNamespace
    from intelliplan.services.lms_sync import incomplete

    def partial(*args, **kwargs):
        incomplete()
        return []

    monkeypatch.setattr(App, '_LMS_CALENDAR_CACHE', {})
    if source in {'studentvue', 'hac', 'calendar_feed'}:
        credentials = {
            'studentvue': {'sv_district_url': 'https://example.test', 'sv_username': 'synthetic', 'sv_password': 'synthetic'},
            'hac': {'hac_district_url': 'https://example.test', 'hac_username': 'synthetic', 'hac_password': 'synthetic'},
            'calendar_feed': {'feed_url': 'https://example.test/feed'},
        }[source]
        with App.app.app_context():
            App.linked_accounts_repository().create_active(user_id, 'Synthetic school', source, credentials)
    if source == 'studentvue':
        monkeypatch.setattr(App, 'get_sv_assignments', partial)
        monkeypatch.setattr(App, 'get_missing_assignments', lambda *a: [])
    elif source == 'hac':
        monkeypatch.setattr(App, '_hac_tasks', partial)
    elif source == 'calendar_feed':
        monkeypatch.setattr(ics_feed, 'import_assignments', partial)
    elif source == 'classroom':
        monkeypatch.setattr(App, '_classroom_access_token_for', lambda uid: ('synthetic', object()))
        monkeypatch.setattr(App, '_classroom_fetch_assignments', partial)
    elif source == 'blackboard':
        monkeypatch.setattr(App, '_blackboard_access_token_for', lambda uid: (
            'synthetic', SimpleNamespace(institution_url='https://example.test', bb_user_id='1')))
        monkeypatch.setattr(App, '_blackboard_fetch_assignments', partial)
    elif source == 'moodle':
        original_grants = App.lms_grants
        grant = SimpleNamespace(moodle_url='https://example.test', ws_token='synthetic', moodle_user_id='1')
        monkeypatch.setattr(App, 'lms_grants', lambda name: SimpleNamespace(get=lambda uid: grant)
                            if name == 'moodle' else original_grants(name))
        monkeypatch.setattr(App, '_moodle_fetch_assignments', partial)
    else:
        monkeypatch.setattr(App, '_notion_enabled_for_planner', lambda uid: True)
        monkeypatch.setattr(App, '_notion_grant_for_user', lambda uid: SimpleNamespace(token='synthetic', database_id='synthetic'))
        monkeypatch.setattr(App, '_notion_planner_stamp', lambda grant: 'synthetic')
        monkeypatch.setattr(App, 'get_notion_tasks', partial)
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    response = client.get(path)
    assert response.status_code == 503 and 'no-store' in response.headers['Cache-Control']
    assert App._lms_calendar_cache_get(user_id) is None


@pytest.mark.parametrize('source', ['blackboard', 'moodle'])
def test_calendar_refreshes_all_pages_and_rejects_later_failure(client, user_id, monkeypatch, source):
    import App
    from types import SimpleNamespace
    from datetime import datetime, timezone

    monkeypatch.setattr(App, '_LMS_CALENDAR_CACHE', {})
    state = {'fail': False}
    due = date.today() + timedelta(days=3)
    if source == 'blackboard':
        monkeypatch.setattr(App, '_blackboard_access_token_for', lambda uid: (
            'synthetic', SimpleNamespace(institution_url='https://school.example.test', bb_user_id='1')))
        def get(url, **kwargs):
            if '/users/1/courses' in url:
                return SimpleNamespace(status_code=200, json=lambda: {'results': [{'courseId': '7'}]})
            if '/v3/courses/' in url:
                return SimpleNamespace(status_code=200, json=lambda: {'name': 'Synthetic course'})
            if '?offset=1' in url:
                if state['fail']:
                    return SimpleNamespace(status_code=503, json=lambda: {})
                return SimpleNamespace(status_code=200, json=lambda: {'results': [
                    {'id': '2', 'name': 'Later page', 'grading': {'due': due.isoformat() + 'T12:00:00Z'}}]})
            return SimpleNamespace(status_code=200, json=lambda: {'results': [], 'paging': {'nextPage': '?offset=1'}})
        monkeypatch.setattr(App.requests, 'get', get)
        expected = 'Due: Later page (Synthetic course)'
    else:
        original_grants = App.lms_grants
        grant = SimpleNamespace(moodle_url='https://school.example.test', ws_token='synthetic', moodle_user_id='1')
        monkeypatch.setattr(App, 'lms_grants', lambda name: SimpleNamespace(get=lambda uid: grant)
                            if name == 'moodle' else original_grants(name))
        timestamp = int(datetime(due.year, due.month, due.day, tzinfo=timezone.utc).timestamp())
        def call(url, token, function, **params):
            if function == 'core_enrol_get_users_courses':
                return []
            assert function == 'core_calendar_get_action_events_by_timesort'
            if params.get('aftereventid'):
                if state['fail']:
                    raise RuntimeError('synthetic outage')
                return {'events': [{'id': 51, 'name': 'Later page', 'timesort': timestamp,
                                    'course': {'fullname': 'Synthetic course'}}]}
            return {'events': [{'id': i, 'name': 'Work ' + str(i), 'timesort': timestamp}
                               for i in range(1, 51)]}
        monkeypatch.setattr(App, '_moodle_call', call)
        expected = 'Due: Later page (Synthetic course)'
    login(client, user_id)
    path = feed_path(create(client)['urls'])
    before = client.get(path)
    assert before.status_code == 200 and expected in unfold(before.get_data(as_text=True))
    App.invalidate_lms_cache_for_user(user_id)
    state['fail'] = True
    failed = client.get(path, headers={'If-None-Match': before.headers['ETag']})
    assert failed.status_code == 503 and 'no-store' in failed.headers['Cache-Control']
    assert App._lms_calendar_cache_get(user_id) is None
    state['fail'] = False
    recovered = client.get(path)
    assert recovered.status_code == 200 and expected in unfold(recovered.get_data(as_text=True))


@pytest.mark.parametrize("token", [
    "A" * 43,                       # well formed, never issued
    "short",                        # malformed
    "!" * 40,                       # right length, wrong alphabet
])
def test_a_bad_token_is_a_plain_404(client, user_id, token):
    resp = client.get(f"/calendar/{token}.ics")
    assert resp.status_code == 404
    assert "BEGIN:VCALENDAR" not in resp.get_data(as_text=True)


def test_rotate_kills_the_old_link(client, user_id):
    login(client, user_id)
    old = feed_path(create(client)["urls"])
    rotated = client.post("/api/calendar/feed/rotate").get_json()
    new = feed_path(rotated["urls"])
    assert new != old
    assert client.get(old).status_code == 404
    assert client.get(new).status_code == 200


def test_revoke_turns_the_feed_off_and_it_can_come_back(client, user_id):
    login(client, user_id)
    path = feed_path(create(client)["urls"])
    off = client.post("/api/calendar/feed/revoke").get_json()
    assert off["active"] is False
    assert client.get(path).status_code == 404
    assert client.get("/api/calendar/feed").get_json()["active"] is False
    back = create(client)
    assert feed_path(back["urls"]) != path
    assert client.get(path).status_code == 404


def test_private_mode_from_settings(client, user_id):
    login(client, user_id)
    urls = create(client)["urls"]
    d = create(client, detail="private")
    assert d["detail"] == "private" and d["urls"] == urls
    body = client.get(feed_path(urls)).get_data(as_text=True)
    assert "Bio reading" not in body and "Biology" not in body
    assert "SUMMARY:Study block" in body


def test_only_a_hash_is_used_for_lookup(client, user_id):
    import App
    from App import CalendarFeedToken
    import calendar_feed_glue

    login(client, user_id)
    token = feed_path(create(client)["urls"]).rsplit("/", 1)[1][:-4]
    with App.app.app_context():
        row = CalendarFeedToken.query.filter_by(user_id=user_id).first()
        assert row.token_hash == calendar_feed_glue.hash_token(token)
        assert row.token_hash != token


def test_calendar_includes_more_than_500_manual_deadlines(client, user_id):
    from App import ManualTask, app, db
    tasks = []
    with app.app_context():
        for i in range(505):
            task = ManualTask(user_id=user_id, title=f'Synthetic deadline {i:03d}', course='Synthetic Course', due_date=(date.today() + timedelta(days=2)).isoformat())
            tasks.append(task)
        db.session.add_all(tasks)
        db.session.commit()
    login(client, user_id)
    response = client.get(feed_path(create(client)['urls']))
    assert response.status_code == 200
    response_text = unfold(response.get_data(as_text=True))
    for i in range(505):
        assert f'Synthetic deadline {i:03d}' in response_text
