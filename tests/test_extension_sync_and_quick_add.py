"""The two ways the browser extension talks to the server, both of which were
broken in a way that looked like the extension simply not doing anything.

1. Quick-add. The popup's "add a task" box posted to /api/tasks/quick-add, a
   route that does not exist and never did. Every attempt 404'd and the popup
   said "Could not add task", so a working-looking feature never worked once.

2. Unsupported-LMS sync. Students whose district runs PowerSchool, Aeries,
   Infinite Campus, Skyward or eSchoolPlus have no API to connect to -- those
   are district-managed and issue no developer keys -- so the extension
   scrapes the page they are already signed in to and posts the result to
   /api/import/scraper. That endpoint only ever read the session cookie, while
   the extension posts cross-origin with credentials omitted and a bearer
   token. The cookie was never sent, the token was never read, and every sync
   came back 401. The entire district-LMS path was dead on arrival.

These tests pin the auth contract on both, since that is what was wrong.
"""

from types import SimpleNamespace

import pytest

import App
from db_test_support import delete_identities_for
from App import (ExtensionToken, ImportedGrade, ManualTask, User, bcrypt, db)

PASSWORD = "ext-sync-pw"
TOKEN = "ext-token-abc123"


@pytest.fixture
def client():
    App.app.config["TESTING"] = True
    App.limiter.enabled = False
    with App.app.test_client() as c:
        with App.app.app_context():
            db.create_all()
            _wipe()
        yield c
        with App.app.app_context():
            _wipe()
    App.limiter.enabled = True


def _wipe():
    ids = [u.id for u in User.query.filter(User.email.like("ext+%")).all()]
    if ids:
        ExtensionToken.query.filter(
            ExtensionToken.user_id.in_(ids)).delete(synchronize_session=False)
        ManualTask.query.filter(
            ManualTask.user_id.in_(ids)).delete(synchronize_session=False)
        ImportedGrade.query.filter(
            ImportedGrade.user_id.in_(ids)).delete(synchronize_session=False)
        App.LinkedAccount.query.filter(
            App.LinkedAccount.user_id.in_(ids)).delete(synchronize_session=False)
    delete_identities_for(User.query.filter(User.email.like("ext+%")))
    User.query.filter(User.email.like("ext+%")).delete(synchronize_session=False)
    db.session.commit()


@pytest.fixture
def student():
    """A signed-up student holding an extension token, as the popup issues."""
    with App.app.app_context():
        user = User(email="ext+a@example.com",
                    birth_year=2000,
                    password_hash=bcrypt.generate_password_hash(PASSWORD).decode())
        db.session.add(user)
        db.session.commit()
        db.session.add(ExtensionToken(user_id=user.id, token=TOKEN))
        db.session.commit()
        return user.id


# ── Quick add ─────────────────────────────────────────────────

def test_the_popup_can_add_a_task(client, student):
    r = client.post("/extension/task/add",
                    json={"title": "Read chapter 4"},
                    headers={"X-Extension-Token": TOKEN})
    assert r.status_code == 200
    assert r.get_json()["status"] == "ok"
    with App.app.app_context():
        task = ManualTask.query.filter_by(user_id=student).first()
        assert task.title == "Read chapter 4"


def test_a_task_lands_on_the_right_student(client, student):
    """The token is the only thing naming the owner on this path."""
    client.post("/extension/task/add", json={"title": "Mine"},
                headers={"X-Extension-Token": TOKEN})
    with App.app.app_context():
        task = ManualTask.query.filter_by(title="Mine").first()
        assert task.user_id == student
        assert task.guest_session_id is None


def test_quick_add_without_a_token_is_refused(client, student):
    r = client.post("/extension/task/add", json={"title": "No token"})
    assert r.status_code == 401
    with App.app.app_context():
        assert ManualTask.query.filter_by(title="No token").first() is None


def test_a_bad_token_is_refused(client, student):
    r = client.post("/extension/task/add", json={"title": "Bad token"},
                    headers={"X-Extension-Token": "not-a-real-token"})
    assert r.status_code == 401


def test_an_empty_title_is_a_message_not_a_crash(client, student):
    r = client.post("/extension/task/add", json={"title": "   "},
                    headers={"X-Extension-Token": TOKEN})
    assert r.status_code == 400


def test_an_overlong_title_is_trimmed_rather_than_failing_the_commit(client, student):
    """The column is String(512); a longer title would 500 on an ordinary typo."""
    r = client.post("/extension/task/add", json={"title": "x" * 900},
                    headers={"X-Extension-Token": TOKEN})
    assert r.status_code == 200
    with App.app.app_context():
        assert len(ManualTask.query.filter_by(user_id=student).first().title) <= 512


# ── Unsupported-LMS sync ──────────────────────────────────────

PAYLOAD = {
    "lms": "powerschool",
    "label": "PowerSchool (West HS)",
    "assignments": [
        {"title": "Lab writeup", "course": "Chemistry", "due_date": "2026-10-01"},
    ],
    "grades": [
        {"course": "Chemistry", "percentage": 91.5, "letter": "A-"},
    ],
}


def test_a_district_scrape_is_accepted_on_the_extension_token(client, student):
    """The bug: the extension sends a bearer token and no cookie, and the
    endpoint read only the cookie, so every district sync 401'd."""
    r = client.post("/api/import/scraper", json=PAYLOAD,
                    headers={"Authorization": f"Bearer {TOKEN}"})
    assert r.status_code == 200
    body = r.get_json()
    assert body["assignments_imported"] == 1
    assert body["grades_imported"] == 1


def test_the_popups_header_style_works_too(client, student):
    """The popup sends X-Extension-Token; the worker sends Authorization."""
    r = client.post("/api/import/scraper", json=PAYLOAD,
                    headers={"X-Extension-Token": TOKEN})
    assert r.status_code == 200


def test_scraped_work_is_owned_by_the_token_holder(client, student):
    client.post("/api/import/scraper", json=PAYLOAD,
                headers={"Authorization": f"Bearer {TOKEN}"})
    with App.app.app_context():
        task = ManualTask.query.filter_by(user_id=student).first()
        grade = ImportedGrade.query.filter_by(user_id=student).first()
        assert task.title == "Lab writeup"
        assert task.import_source == "scraper:powerschool"
        assert task.guest_session_id is None
        assert grade.course == "Chemistry"


def test_an_unauthenticated_scrape_is_still_refused(client, student):
    r = client.post("/api/import/scraper", json=PAYLOAD)
    assert r.status_code == 401
    with App.app.app_context():
        assert ManualTask.query.filter_by(user_id=student).first() is None


def test_a_bad_token_cannot_write_into_someone_elses_account(client, student):
    r = client.post("/api/import/scraper", json=PAYLOAD,
                    headers={"Authorization": "Bearer not-a-real-token"})
    assert r.status_code == 401


def test_re_syncing_replaces_rather_than_duplicates(client, student):
    """Auto-sync runs every few hours; without replace the same gradebook
    would pile up a new copy of every assignment each time."""
    for _ in range(3):
        client.post("/api/import/scraper", json=PAYLOAD,
                    headers={"Authorization": f"Bearer {TOKEN}"})
    with App.app.app_context():
        assert ManualTask.query.filter_by(
            user_id=student, import_source="scraper:powerschool").count() == 1


def test_a_session_signed_in_student_still_works(client, student):
    """The token path must not displace the existing cookie path."""
    with client.session_transaction() as sess:
        sess["_user_id"] = str(student)
        sess["_fresh"] = True
    r = client.post("/api/import/scraper", json=PAYLOAD)
    assert r.status_code == 200
    with App.app.app_context():
        assert ManualTask.query.filter_by(user_id=student).count() == 1


# ── Grades round-trip ─────────────────────────────────────────
#
# Found by running the real server rather than the test client: the sync
# reported grades_imported: 2 and the extension still showed "No grades
# available yet". /extension/grades only ever read a StudentVue LinkedAccount
# -- it returned [] for any other account type and returned early for a
# student with no linked account at all, which is every district-LMS student,
# since there is no account for them to link. The write path worked and the
# read path did not know the data existed.

def test_scraped_grades_reach_the_grades_view(client, student):
    client.post("/api/import/scraper", json=PAYLOAD,
                headers={"Authorization": f"Bearer {TOKEN}"})
    r = client.get("/extension/grades", headers={"X-Extension-Token": TOKEN})
    assert r.status_code == 200
    courses = [g.get("course") for g in r.get_json()]
    assert "Chemistry" in courses


def test_grades_carry_the_numbers_the_popup_renders(client, student):
    """The popup averages `percentage` and colours by `letter`."""
    client.post("/api/import/scraper", json=PAYLOAD,
                headers={"Authorization": f"Bearer {TOKEN}"})
    row = next(g for g in client.get(
        "/extension/grades", headers={"X-Extension-Token": TOKEN}).get_json()
        if g["course"] == "Chemistry")
    assert row["percentage"] == 91.5
    assert row["letter"] == "A-"


def test_grades_are_private_to_their_owner(client, student):
    """A grades endpoint that leaked across students would be the worst kind
    of bug to ship, so pin it."""
    client.post("/api/import/scraper", json=PAYLOAD,
                headers={"Authorization": f"Bearer {TOKEN}"})
    with App.app.app_context():
        other = User(email="ext+other@example.com",
                     birth_year=2000,
                     password_hash=bcrypt.generate_password_hash(PASSWORD).decode())
        db.session.add(other)
        db.session.commit()
        db.session.add(ExtensionToken(user_id=other.id, token="other-token"))
        db.session.commit()
    r = client.get("/extension/grades", headers={"X-Extension-Token": "other-token"})
    assert r.status_code == 200
    assert r.get_json() == []


def test_an_unauthenticated_caller_gets_no_grades(client, student):
    assert client.get("/extension/grades").status_code == 401


def test_canvas_extension_tasks_have_canonical_assignment_links(client, student, monkeypatch):
    canvas_url = "https://canvas.example.test"
    with App.app.app_context():
        App.linked_accounts_repository().create_active(
            student, "Synthetic Canvas", "canvas",
            {"canvas_url": canvas_url, "canvas_token": "synthetic"},
        )

    def canvas_get(url, **kwargs):
        if url == f"{canvas_url}/api/v1/courses":
            return SimpleNamespace(json=lambda: [{"id": 7, "name": "Algebra"}])
        assert url.startswith(f"{canvas_url}/api/v1/courses/7/assignments?")
        return SimpleNamespace(json=lambda: [{
            "id": 11, "course_id": 7, "name": "Synthetic problem set",
            "due_at": "2099-01-01T12:00:00Z",
            "html_url": "https://untrusted.example.test/",
        }])

    monkeypatch.setattr(App.requests, "get", canvas_get)
    response = client.get("/extension/tasks", headers={"X-Extension-Token": TOKEN})
    assert response.status_code == 200
    task, = response.get_json()["upcoming"]
    assert task["assignment_url"] == f"{canvas_url}/courses/7/assignments/11"


def test_reset_between_cookie_check_and_extension_handoff_refuses_credential(client, student, monkeypatch):
    with client.session_transaction() as cookie:
        cookie['_user_id'] = str(student)
        cookie['_fresh'] = True
        cookie['session_epoch'] = 0
    with App.app.app_context():
        tokens = App.extension_tokens()
    issue = tokens.issue

    def reset_before_issue(user_id, **values):
        account = App.account_repository().get(user_id)
        App.account_repository().change_password(user_id,
            expected_hash=account.password_hash, password_hash='synthetic-reset-hash')
        return issue(user_id, **values)

    monkeypatch.setattr(tokens, 'issue', reset_before_issue)
    monkeypatch.setattr(App, 'extension_tokens', lambda: tokens)
    response = client.get('/extension/session-token', headers={"Sec-Fetch-Site": "same-origin"})
    assert response.status_code == 401
    assert 'token' not in response.get_json()
    with App.app.app_context():
        assert ExtensionToken.query.filter_by(user_id=student).count() == 1
        assert App.get_extension_user(TOKEN).id == student


def test_extension_session_handoff_requires_an_exact_trusted_origin(client, student, monkeypatch):
    path = "/extension/session-token"
    trusted = "chrome-extension://" + "a" * 32
    with client.session_transaction() as cookie:
        cookie["_user_id"] = str(student)
        cookie["_fresh"] = True
    monkeypatch.delenv("EXTENSION_SESSION_ALLOWED_ORIGINS", raising=False)

    for headers in ({"Origin": trusted}, {"Origin": "https://intelliplan.tech.example"},
                    {"Sec-Fetch-Site": "same-site"}, {}):
        response = client.get(path, headers=headers)
        assert response.status_code == 403
        assert "token" not in response.get_json()
        assert "Access-Control-Allow-Origin" not in response.headers

    monkeypatch.setenv("EXTENSION_SESSION_ALLOWED_ORIGINS", trusted + ",chrome-extension://*")
    response = client.get(path, headers={"Origin": trusted})
    assert response.status_code == 200
    assert response.get_json()["token"] == TOKEN
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Access-Control-Allow-Origin"] == trusted
    assert response.headers["Access-Control-Allow-Credentials"] == "true"
    assert client.get(path, headers={"Origin": trusted + ".evil.test"}).status_code == 403
    assert client.get(path, headers={"Sec-Fetch-Site": "same-origin"}).status_code == 200
