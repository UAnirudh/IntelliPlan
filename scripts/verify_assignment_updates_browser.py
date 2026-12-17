"""Exercise assignment updates in rendered pages with disposable app state."""
from datetime import date, timedelta
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.update(
    DATABASE_URL="sqlite:///:memory:",
    SECRET_KEY="assignment-browser-fixture-only",
    FLASK_ENV="testing",
    NOTIFICATIONS_INPROCESS_CRON="0",
    FOLLOWTHROUGH_INPROCESS_CRON="0",
)
import App  # noqa: E402


def seed(client):
    with App.app.app_context():
        user = App.User(email="assignment-browser@example.test", password_hash="fixture", birth_year=2000)
        App.db.session.add(user)
        App.db.session.commit()
        user_id = user.id
        App._get_or_create_identity(user_id).completed = True
        for doc in App.policy_versions.all_docs():
            App.db.session.add(App.PolicyAcknowledgement(
                user_id=user_id, doc=doc, version=App.policy_versions.current_version(doc)
            ))
        App.db.session.commit()

    with client.session_transaction() as session:
        session["_user_id"] = str(user_id)
        session["_fresh"] = True

    consent = client.post("/api/cookies/consent", json={"granted": []})
    assert consent.status_code == 200

    titles = ("O'Brien's lab", "Reading notes")
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    for title in titles:
        response = client.post("/tasks/manual/create", json={
            "title": title, "course": "Biology", "due_date": yesterday, "priority": "High",
        })
        assert response.status_code == 200 and response.json["status"] == "ok"
    return titles


def verify(page, client):
    first, second = seed(client)
    state = {"reject_next_dismiss": False}
    navigations = []

    def handle(route):
        request = route.request
        url = urlsplit(request.url)
        if url.hostname != "assignment-fixture.test":
            return route.abort()
        if request.is_navigation_request():
            navigations.append(url.path)
        if url.path == "/dismiss" and state["reject_next_dismiss"]:
            state["reject_next_dismiss"] = False
            return route.fulfill(status=503, json={"status": "error", "message": "Try completing again."})
        if url.path == "/live":
            # Stand in for an LMS feed using the same fixture tasks and completion store.
            tasks = client.get("/tasks/unified").get_json()
            return route.fulfill(json=tasks["overdue"])
        if url.path == "/courses":
            return route.fulfill(json=[{"name": "Biology"}])
        response = client.open(
            url.path + ("?" + url.query if url.query else ""),
            method=request.method,
            data=request.post_data_buffer,
            headers={"Content-Type": request.headers.get("content-type", "")},
        )
        headers = {name: value for name, value in response.headers.items()
                   if name.lower() not in {"set-cookie", "content-length"}}
        return route.fulfill(status=response.status_code, headers=headers, body=response.get_data())

    page.route("**/*", handle)

    def visit(path):
        page.goto("http://assignment-fixture.test" + path, wait_until="domcontentloaded")

    visit("/dashboard")
    page.locator('[data-tab="overdue"]').click()
    count = page.locator("#ipdOverdueCount")
    expect(count).to_have_text("2 overdue tasks")
    cards = page.locator(".ipd-task-card")
    cards.filter(has_text=first).get_by_role("button", name="Mark done").click()
    page.locator("#feedbackModal").get_by_role("button", name="OK", exact=True).click()
    expect(count).to_have_text("1 overdue task")
    expect(cards.filter(has_text=first)).to_have_count(0)

    state["reject_next_dismiss"] = True
    cards.filter(has_text=second).get_by_role("button", name="Mark done").click()
    page.get_by_role("button", name="Just dismiss").click()
    expect(page.get_by_text("Try completing again.", exact=True)).to_be_visible()
    expect(count).to_have_text("1 overdue task")
    expect(cards.filter(has_text=second)).to_be_visible()
    page.keyboard.press("Escape")

    cards.filter(has_text=second).get_by_role("button", name="Mark done").click()
    page.get_by_role("button", name="Just dismiss").click()
    expect(page.locator("#ipdOverdueBanner")).to_be_hidden()
    expect(page.get_by_text("Nothing overdue.", exact=True)).to_be_visible()

    visit("/dismissed")
    completed = page.locator("#dismissedList .assignment-card")
    for title in (first, second):
        completed.filter(has_text=title).get_by_role("button", name="Restore").click()
        expect(completed.filter(has_text=title)).to_have_count(0)
    expect(page.get_by_text("Nothing dismissed yet")).to_be_visible()

    visit("/priority")
    expect(page.locator("#statHigh")).to_have_text("2")
    rows = page.locator("#assignmentsList .assignment-card")
    rows.filter(has_text=first).get_by_role("button", name="Done", exact=True).click()
    expect(page.locator("#statHigh")).to_have_text("1")
    page.locator("#prioritySearch").fill(first)
    expect(rows).to_have_count(0)
    expect(page.locator("#emptyState")).to_be_visible()

    visit("/classes")
    expect(page.locator("#statTotal")).to_have_text("1")
    page.locator("#classDropBtn").click()
    page.locator('#classMenu [data-filter="Biology"]').click()
    rows.filter(has_text=second).get_by_role("button", name="Done", exact=True).click()
    expect(page.locator("#statTotal")).to_have_text("0")
    expect(page.locator("#emptyState")).to_be_visible()
    page.locator("#classDropBtn").click()
    page.locator('#classMenu [data-filter="all"]').click()
    expect(rows).to_have_count(0)

    assert navigations == ["/dashboard", "/dismissed", "/priority", "/classes"], navigations
    print("Assignment completion, restore and failure recovery passed without page reloads.")


def main():
    App.limiter.enabled = False
    client = App.app.test_client()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        try:
            page = browser.new_page(service_workers="block")
            page.set_default_timeout(7000)
            verify(page, client)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
