"""Load the built MV3 extension in an isolated Chromium profile with fake endpoints."""

import json
import shutil
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
ARTIFACTS = ROOT / "artifacts"
TEST_TOKEN = "synthetic-extension-token"
DEBUG = False


def run_companion(test_closing):
    session = None
    rid, registration, pair = "r" * 43, "s" * 43, "p" * 43
    approved = False
    disconnected = False
    running = True

    def api(route):
        nonlocal session, disconnected
        request = route.request
        path = request.url.split("intelliplan.tech", 1)[1]
        if DEBUG:
            print(request.method, path, flush=True)
        if path == "/active":
            route.fulfill(content_type="text/html", body="<textarea>Original</textarea>")
        elif path == "/extension/login":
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
        elif path.startswith("/api/extension/desktop/"):
            headers = request.all_headers()
            assert request.method == "POST"
            assert headers["authorization"] == "Bearer " + TEST_TOKEN
            assert headers.get("origin") == panel.url.rsplit("/", 1)[0], headers.get("origin")
            if path.endswith("/pending"):
                route.fulfill(json={"requests": [{"requestId": rid, "label": "Study computer"}]})
            elif path.endswith("/claim"):
                assert request.post_data_json["requestId"] == rid
                route.fulfill(status=201, json={"registration": registration})
            elif path.endswith("/status"):
                assert headers["x-plani-registration"] == registration
                route.fulfill(status=200 if approved else 403, json={"pairId": pair, "label": "Study computer"})
            elif path.endswith("/warnings"):
                assert headers["x-plani-registration"] == registration
                assert request.post_data_json == {"pairId": pair}
                route.fulfill(json={"available": True, "sessionRef": "a" * 64, "targets": ["games.example"]}
                              if running else {"available": False})
            elif path.endswith("/disconnect"):
                assert headers["x-plani-registration"] == registration
                assert request.post_data_json == {"pairId": pair}
                disconnected = True
                route.fulfill(json={"disconnected": True})
            else:
                route.abort()
        elif path == "/extension/desktop/approve/" + rid:
            route.fulfill(content_type="text/html", body="Compare code")
        elif path == "/extension/logout":
            assert request.headers["x-extension-token"] == TEST_TOKEN
            route.fulfill(json={"status": "ok"})
        else:
            route.abort()

    def launch(playwright, profile):
        # Grant access to the intercepted test domain only in this temporary profile.
        extension = Path(profile) / "fixture" if test_closing else DIST
        if test_closing and not extension.exists():
            shutil.copytree(DIST, extension)
            manifest = extension / "manifest.json"
            data = json.loads(manifest.read_text())
            data["host_permissions"].append("https://*.games.example/*")
            manifest.write_text(json.dumps(data))
        context = playwright.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, viewport={"width": 390, "height": 800},
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                  "--host-resolver-rules=MAP intelliplan.tech ~NOTFOUND, MAP school.example ~NOTFOUND"],
        )
        context.route("https://games.example/**", lambda route: route.fulfill(content_type="text/html", body="Disposable test tab"))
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
        study_link = page.get_by_role("link", name="Active Study")
        with context.expect_page() as opened:
            study_link.click()
        work = opened.value
        work.locator("textarea").fill("Unsaved study notes")
        page.bring_to_front()
        study_link.click()
        work.wait_for_function("document.visibilityState === 'visible'")
        assert [tab for tab in context.pages if tab.url == "https://intelliplan.tech/active"] == [work]
        expect(work.locator("textarea")).to_have_value("Unsaved study notes")
        work.close()
        page.bring_to_front()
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
        synced.get_by_role("button", name="Edit time").click()
        editor = synced.locator(".schedule-editor")
        start = editor.get_by_label("Start time")
        expect(start).to_have_value(later)
        editor.get_by_role("button", name="+30 min").click()
        editor.get_by_role("button", name="Discard edits").click()
        synced.get_by_role("button", name="Edit time").click()
        expect(start).to_have_value(later)
        editor.get_by_role("button", name="+15 min").click()
        moved = datetime.fromisoformat(later) + timedelta(minutes=15)
        expect(start).to_have_value(moved.strftime("%Y-%m-%dT%H:%M"))
        editor.get_by_label("Duration in minutes").fill("12")
        editor.screenshot(path=ARTIFACTS / "schedule-edit.png")
        editor.get_by_role("button", name="Save changes").click()
        expect(editor).to_be_hidden()
        expect(synced.get_by_text("12 min", exact=False)).to_be_visible()
        alarm = page.evaluate("chrome.alarms.get('scheduled-active-study')")
        assert alarm["scheduledTime"] == int(moved.timestamp() * 1000)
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
        assert session["planned_minutes"] == 12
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
        session = dict(id=42, title="Desktop review", task_id="4", course="World Literature", planned_minutes=25, state="running",
                       active_seconds=754, paused_seconds=0, pause_count=0)
        panel.get_by_role("button", name="Synced session", exact=True).click()
        region = panel.get_by_role("region", name="Synced Active Study")
        expect(region.get_by_text("Desktop review")).to_be_visible()
        expect(region.get_by_text("12:34 recorded")).to_be_visible()
        resource = region.get_by_role("link", name="Return to Canvas assignment")
        expect(resource).to_have_attribute("href", "https://school.example/courses/1/assignments/4")
        session.update(state='paused', pause_count=1, task_id='7')
        panel.clock.fast_forward(5000)
        panel.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(region.get_by_role("button", name="Resume")).to_be_visible()
        expect(resource).to_have_count(0)
        session = None
        panel.clock.fast_forward(30000)
        expect(region.get_by_text("Desktop review")).to_be_hidden()
        expect(region.get_by_role("button", name="Start 25 min synced session")).to_be_visible()

        # Undo the synthetic time jumps before comparing worker and UI deadlines.
        panel.clock.set_system_time(datetime.now())
        card = panel.get_by_role("region", name="Desktop connection")
        card.get_by_role("button", name="Pair desktop").click()

        pair_button = card.get_by_role("button", name="Pair with Study computer")
        pair_button.wait_for(state="visible")

        with context.expect_page() as popup_info:
            pair_button.click()

        popup = popup_info.value
        popup.wait_for_url("https://intelliplan.tech/extension/desktop/approve/" + rid)
        approved = True
        panel.bring_to_front()
        card.get_by_role("button", name="Check connection").click()
        expect(card.get_by_text("Connected to Study computer")).to_be_visible()
        assert registration not in card.inner_text()
        card.screenshot(path=ARTIFACTS / "paired.png")
        # Simulate browser permission prompts and tab state without inspecting real tabs.
        panel.evaluate("chrome.permissions.request = async () => false")
        enable = card.get_by_role("button", name="Enable reminders")
        enable.click()
        expect(card.get_by_role("alert")).to_be_visible()
        panel.evaluate("""() => {
            chrome.permissions.request = async request => request.origins[0] === 'https://*.games.example/*';
        }""")
        worker.evaluate("""() => {
            globalThis.warned = 0;
            globalThis.queries = 0;
            chrome.permissions.contains = async request => request.origins[0] === 'https://*.games.example/*';
            globalThis.removals = 0;
            chrome.permissions.remove = async () => { globalThis.removals++; return true; };
            globalThis.originalQuery = chrome.tabs.query;
            chrome.tabs.query = async () => {
                globalThis.queries++;
                return [{url:'https://play.games.example/private', incognito:false}];
            };
            chrome.notifications.create = async (name, data) => {
                if (name === 'study-site-reminder' && !JSON.stringify(data).includes('games.example')) globalThis.warned++;
                return name;
            };
        }""")
        enable.click()
        stop = card.get_by_role("button", name="Stop reminders")
        expect(stop).to_be_visible()
        card.get_by_role("button", name="Pause 10 min").click()
        expect(card.get_by_role("button", name="Resume reminders")).to_be_visible()
        previous = worker.evaluate("chrome.storage.session.get('sitePause').then(x => x.sitePause.key)")
        stop.click()
        expect(stop).to_be_hidden()
        expect(enable).to_be_visible()
        assert worker.evaluate("chrome.storage.session.get('sitePause').then(x => !x.sitePause)")
        enable.click()
        expect(stop).to_be_visible()
        stale = panel.evaluate("""key => chrome.runtime.sendMessage({
            type:'reminder.pause', key, resume:false
        })""", previous)
        assert stale["ok"] is False

        card.get_by_role("button", name="Pause 10 min").click()
        expect(card.get_by_role("button", name="Resume reminders")).to_be_visible()
        card.screenshot(path=ARTIFACTS / "paused.png")
        worker.evaluate("chrome.alarms.create('sessionSiteWarning', {when:Date.now() + 10})")

        for _ in range(80):
            panel.wait_for_timeout(50)
            if worker.evaluate("chrome.alarms.get('sessionSiteWarning').then(a => a && a.scheduledTime > Date.now()+15000)"):
                break
        else:
            raise AssertionError("Alarm condition not met")

        snapshot = worker.evaluate("""async () => {
            const {sitePause, sessionSiteWarning} = await chrome.storage.session.get(['sitePause', 'sessionSiteWarning']);
            return [globalThis.queries, globalThis.warned, sitePause?.key === sessionSiteWarning?.key, sitePause?.until - Date.now()];
        }""")
        assert snapshot[:3] == [0, 0, True] and 580000 < snapshot[3] <= 600000, snapshot
        card.get_by_role("button", name="Resume reminders").click()
        expect(card.get_by_role("button", name="Pause 10 min")).to_be_visible()
        # Simulate the deadline without waiting ten minutes.
        card.get_by_role("button", name="Pause 10 min").click()
        expect(card.get_by_role("button", name="Resume reminders")).to_be_visible()
        worker.evaluate("""async () => {
            const {sitePause} = await chrome.storage.session.get('sitePause');
            await chrome.storage.session.set({sitePause:{...sitePause, until:Date.now()+500}});
        }""")
        expect(card.get_by_role("button", name="Pause 10 min")).to_be_visible()

        def alarm():
            worker.evaluate("chrome.alarms.create('sessionSiteWarning', {when:Date.now() + 10})")
            for _ in range(80):
                panel.wait_for_timeout(50)
                if worker.evaluate("globalThis.warned === 1" if running else
                                   "chrome.storage.session.get('sessionSiteWarning').then(x => !x.sessionSiteWarning)"):
                    return
            raise AssertionError("Reminder alarm did not reconcile")

        alarm()
        assert worker.evaluate("globalThis.queries") == 1
        running = False
        alarm()
        assert worker.evaluate("globalThis.queries") == 1
        assert worker.evaluate("globalThis.warned") == 1
        assert worker.evaluate("globalThis.removals") == 2
        # The form still has the old session. Refuse setup and release its grant.
        enable.click()
        expect(card.get_by_text("Connection error", exact=False)).to_be_visible()
        assert worker.evaluate("globalThis.removals") == 3
        card.get_by_role("button", name="Check connection").click()
        expect(card.get_by_text("Site reminders need", exact=False)).to_be_visible()
        if test_closing:
            running = True
            card.get_by_role("button", name="Check connection").click()
            card.get_by_role("button", name="Set up automatic tab closing").click()
            expect(card.get_by_text("Unsaved work may be lost")).to_be_visible()
            card.screenshot(path=f"{ARTIFACTS}/closing.png")
            card.get_by_role("button", name="Cancel").click()
            expect(card.get_by_role("button", name="Stop closing")).to_be_hidden()

            card.get_by_role("button", name="Set up automatic tab closing").click()
            card.get_by_role("button", name="Enable automatic tab closing").click()
            expect(card.get_by_role("button", name="Stop closing")).to_be_visible()

            worker.evaluate("() => { chrome.tabs.query = globalThis.originalQuery; }")
            target = context.new_page()
            target.goto("https://games.example/play")
            target.bring_to_front()

            # Hold the final browser snapshot to simulate a navigation or pause during validation.
            worker.evaluate("""() => {
                const readWindow = chrome.windows.getLastFocused.bind(chrome.windows);
                globalThis.holdWindow = true;
                chrome.windows.getLastFocused = async options => {
                    const snapshot = await readWindow(options);
                    if (globalThis.holdWindow) await new Promise(resolve => { globalThis.releaseWindow = resolve; });
                    return snapshot;
                };
            }""")

            def hold_close():
                worker.evaluate("chrome.alarms.create('sessionSiteWarning', {when:Date.now()+100})")
                for _ in range(80):
                    panel.wait_for_timeout(50)
                    if worker.evaluate("!!globalThis.releaseWindow"):
                        return
                raise AssertionError("No pending close")

            def release_close():
                worker.evaluate("() => { globalThis.releaseWindow(); delete globalThis.releaseWindow; }")
                panel.wait_for_timeout(200)
                assert not target.is_closed()

            hold_close()
            target.goto("https://games.example/changed")
            release_close()
            hold_close()
            panel.evaluate("""async () => {
                const {sessionSiteWarning} = await chrome.storage.session.get('sessionSiteWarning');
                await chrome.runtime.sendMessage({type:'reminder.pause', key:sessionSiteWarning.key, resume:false});
            }""")
            expect(card.get_by_role("button", name="Resume closing")).to_be_visible()
            release_close()
            card.get_by_role("button", name="Resume closing").click()
            expect(card.get_by_role("button", name="Pause 10 min")).to_be_visible()
            target.bring_to_front()
            worker.evaluate("globalThis.holdWindow = false")
            with target.expect_event("close", timeout=5000):
                worker.evaluate("chrome.alarms.create('sessionSiteWarning', {when:Date.now()+100})")

            assert not panel.is_closed()
            panel.bring_to_front()
            running = False
            survivor = context.new_page()
            survivor.goto("https://games.example/play")
            survivor.bring_to_front()
            alarm()
            assert not survivor.is_closed()
            panel.bring_to_front()
            expect(card.get_by_role("button", name="Stop closing")).to_be_hidden()
        card.get_by_role("button", name="Disconnect").click()
        expect(panel.get_by_text("Connected to Study computer")).to_be_hidden()
        expect(card.get_by_text("Choose Connect browser", exact=False)).to_be_visible()
        assert disconnected

        page.get_by_role("button", name="Sign out", exact=True).click()
        expect(panel.get_by_role("button", name="Connect account")).to_be_visible()
        context.close()


def test_companion():
    run_companion(test_closing=False)


def test_automatic_closing():
    run_companion(test_closing=True)


if __name__ == "__main__":
    test_companion()
    test_automatic_closing()
    print("Chromium extension smoke test passed.")
