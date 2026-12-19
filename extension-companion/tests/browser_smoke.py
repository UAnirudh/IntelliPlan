"""Load the built MV3 extension in an isolated Chromium profile with fake endpoints."""

from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
ARTIFACTS = ROOT / "artifacts"
TEST_TOKEN = "synthetic-extension-token"
DEBUG = False


def test_companion():
    session = None

    def api(route):
        nonlocal session
        request = route.request
        path = request.url.split("intelliplan.tech", 1)[1]
        if DEBUG:
            print(request.method, path, flush=True)
        if path == "/extension/login":
            assert request.post_data_json["email"] == "learner@example.test"
            route.fulfill(json={"status": "ok", "token": TEST_TOKEN})
        elif path == "/extension/tasks":
            assert request.headers["x-extension-token"] == TEST_TOKEN
            route.fulfill(json={"today": [{
                "title": "Read chapter 4", "course": "World Literature", "id": 4,
                "source": "canvas", "assignment_url": "https://school.example/courses/1/assignments/4",
            }], "overdue": [{
                "title": "Review the lab questions", "course": "Biology", "id": 7, "source": "manual",
            }], "upcoming": []})
        elif path.endswith("/current"):
            assert request.all_headers()["authorization"] == "Bearer " + TEST_TOKEN
            route.fulfill(json={"session": session})
        elif path.endswith("/start"):
            payload = request.post_data_json
            assert payload["task_id"] == "4"
            session = {"id": 1, "title": payload["title"], "planned_minutes": payload["planned_minutes"],
                       "state": "running", "active_seconds": 0, "paused_seconds": 0, "pause_count": 0}
            route.fulfill(status=201, json={"session": session})
        elif path.endswith("/heartbeat"):
            payload = request.post_data_json
            session["state"] = payload["state"]
            session["pause_count"] = payload["pause_count"]
            route.fulfill(json={"session": session})
        elif path.endswith("/finish"):
            assert request.post_data_json["completed"] is True
            ended = {**session, "state": "completed"}
            session = None
            route.fulfill(json={"session": ended})
        elif path == "/api/extension/tutor":
            assert request.all_headers()["authorization"] == "Bearer " + TEST_TOKEN
            payload = request.post_data_json
            assert payload["messages"] == [{"role": "user", "content": "What is a motif?"}]
            route.fulfill(json={"reply": "A motif is a recurring element that gains meaning through repetition.",
                                "conversation_id": 17})
        elif path == "/extension/logout":
            assert request.headers["x-extension-token"] == TEST_TOKEN
            route.fulfill(json={"status": "ok"})
        else:
            route.abort()

    def launch(playwright, profile):
        context = playwright.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, viewport={"width": 390, "height": 800},
            args=[f"--disable-extensions-except={DIST}", f"--load-extension={DIST}",
                  "--host-resolver-rules=MAP intelliplan.tech ~NOTFOUND, MAP school.example ~NOTFOUND"],
        )
        context.route("https://intelliplan.tech/**", api)
        context.route("https://school.example/**", lambda route: route.fulfill(body="Synthetic Canvas assignment"))
        context.set_default_timeout(7_000)
        worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
        page = context.new_page()
        page.goto(worker.url.rsplit("/", 1)[0] + "/popup.html")
        return context, page

    ARTIFACTS.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="intelliplan-extension-test-") as profile, sync_playwright() as playwright:
        context, page = launch(playwright, profile)
        expect(page.get_by_role("button", name="Start focus timer")).to_be_visible()
        expect(page.get_by_role("button", name="AI Tutor", exact=True)).to_be_visible()
        page.locator("main").screenshot(path=ARTIFACTS / "popup-light.png")
        page.get_by_text("Use email and password").click()
        page.get_by_label("Email").fill("learner@example.test")
        page.get_by_label("Password").fill("synthetic")
        page.get_by_role("button", name="Sign in", exact=True).click()
        expect(page.get_by_role("link", name="Open Read chapter 4")).to_have_attribute(
            "href", "https://school.example/courses/1/assignments/4")
        page.get_by_role("button", name="Use Read chapter 4 in timer").click()
        expect(page.get_by_label("Study topic")).to_have_value("Read chapter 4")
        page.get_by_role("button", name="Start focus timer").click()
        page.get_by_role("button", name="Pause", exact=True).click()
        expect(page.get_by_text("Paused", exact=True)).to_be_visible()
        context.close()

        context, page = launch(playwright, profile)
        expect(page.get_by_text("Paused", exact=True)).to_be_visible()
        expect(page.get_by_role("link", name="Open Read chapter 4")).to_be_visible()
        page.get_by_role("button", name="Resume", exact=True).click()
        expect(page.get_by_text("Running", exact=True)).to_be_visible()
        page.evaluate("""async () => {
            const { focusSession } = await chrome.storage.local.get('focusSession');
            focusSession.runningSince = Date.now() - focusSession.durationMs - 1000;
            await chrome.storage.local.set({ focusSession });
        }""")
        expect(page.get_by_text("Time’s up", exact=True)).to_be_visible()
        page.get_by_role("button", name="New timer").click()

        page.get_by_text("Timer options").click()
        page.get_by_label("Start automatically later").check()
        later = (datetime.now() + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M")
        page.get_by_label("Start time", exact=True).fill(later)
        page.get_by_role("button", name="Schedule timer").click()
        expect(page.get_by_text("Scheduled", exact=True)).to_be_visible()
        page.get_by_role("button", name="Cancel scheduled timer").click()
        expect(page.get_by_role("button", name="Start focus timer")).to_be_visible()

        page.get_by_role("button", name="Use Read chapter 4 in timer").click()
        page.get_by_role("button", name="Synced session", exact=True).click()
        synced = page.get_by_role("region", name="Synced Active Study")
        if DEBUG:
            print(page.evaluate("chrome.runtime.sendMessage({type:'study.read'})"), flush=True)
        synced.get_by_role("button", name="Start 25 min synced session").click()
        expect(synced.get_by_text("Running", exact=True)).to_be_visible()
        synced.get_by_role("button", name="Pause", exact=True).click()
        expect(synced.get_by_text("Paused", exact=True)).to_be_visible()
        page.emulate_media(color_scheme="dark")
        page.locator("main").screenshot(path=ARTIFACTS / "popup-dark.png")
        synced.get_by_role("button", name="Resume", exact=True).click()
        expect(synced.get_by_text("Running", exact=True)).to_be_visible()
        synced.get_by_role("button", name="Mark done", exact=True).click()
        expect(synced.get_by_text("Session saved.", exact=True)).to_be_visible()

        synced.get_by_text("Schedule a synced session").click()
        synced.get_by_label("Sync start time").fill(later)
        synced.get_by_label("Open the selected assignment").check()
        synced.get_by_role("button", name="Schedule synced start").click()
        expect(synced.get_by_text("Scheduled session", exact=True)).to_be_visible()
        worker = context.service_workers[0]
        worker.evaluate("""() => { const original = chrome.tabs.create.bind(chrome.tabs); chrome.tabs.create = async options => { globalThis.__openedResource = options.url; return original(options); }; }""")
        with context.expect_page() as opened_resource:
            page.evaluate("""async () => {
                const { scheduledActiveStudy } = await chrome.storage.local.get('scheduledActiveStudy');
                scheduledActiveStudy.startsAt = Date.now() - 1000;
                await chrome.storage.local.set({ scheduledActiveStudy });
            }""")
        assert worker.evaluate("globalThis.__openedResource") == "https://school.example/courses/1/assignments/4"
        expect(synced.get_by_text("Session started", exact=True)).to_be_visible()
        expect(synced.get_by_text("Running", exact=True)).to_be_visible()

        page.get_by_role("button", name="AI Tutor", exact=True).click()
        page.get_by_label("Ask a study question").fill("What is a motif?")
        page.get_by_role("button", name="Send to Tutor").click()
        expect(page.get_by_text("A motif is a recurring element that gains meaning through repetition.")).to_be_visible()
        page.locator("main").screenshot(path=ARTIFACTS / "popup-tutor.png")
        page.get_by_role("button", name="Study", exact=True).click()

        panel = context.new_page()
        panel.clock.install()
        panel.goto(page.url.replace("/popup.html", "/sidepanel.html"))
        expect(panel.get_by_role("heading", name="Study Companion")).to_be_visible()
        expect(panel.get_by_role("button", name="Side panel")).to_have_count(0)
        # Simulate a different client starting, pausing and finishing a session.
        session = dict(id=42, title="Desktop review", planned_minutes=25, state="running",
                       active_seconds=754, paused_seconds=0, pause_count=0)
        panel.get_by_role("button", name="Synced session", exact=True).click()
        region = panel.get_by_role("region", name="Synced Active Study")
        expect(region.get_by_text("Desktop review")).to_be_visible()
        expect(region.get_by_text("12:34 recorded")).to_be_visible()
        session.update(state='paused', pause_count=1)
        panel.clock.fast_forward(5000)
        panel.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(region.get_by_role("button", name="Resume")).to_be_visible()
        session = None
        panel.clock.fast_forward(30000)
        expect(region.get_by_text("Desktop review")).to_be_hidden()
        expect(region.get_by_role("button", name="Start 25 min synced session")).to_be_visible()

        page.get_by_role("button", name="Sign out", exact=True).click()
        expect(panel.get_by_role("button", name="Connect account")).to_be_visible()
        context.close()


if __name__ == "__main__":
    test_companion()
    print("Chromium extension smoke test passed.")
