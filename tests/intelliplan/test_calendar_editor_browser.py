"""Browser checks use synthetic events and intercept every request."""

import json
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "static/js/scheduler-event-editor.js"
CALENDAR = ROOT / "static/js/scheduler-calendar.js"
PARTIAL = ROOT / "Main_Project/templates/partials/scheduler_calendar.html"
EDITOR_MARKUP = re.search(r'<details\b[^>]*\bid="eventEditor"[^>]*>.*?</details>',
                          PARTIAL.read_text(encoding="utf-8"), re.DOTALL).group()
HTML = f"""<!doctype html><html><body>
<input id="agendaDate" value="2026-12-02" type="date">
<button id="agendaPrev">Previous</button><button id="agendaNext">Next</button><button id="agendaToday">Today</button>
{EDITOR_MARKUP}
</body></html>"""


@pytest.fixture
def browser_page():
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        context = browser.new_context(locale="en-US", timezone_id="America/Los_Angeles")
        page = context.new_page()
        calls = []

        def route(handler):
            path = urlsplit(handler.request.url).path
            if path == "/":
                return handler.fulfill(content_type="text/html", body=HTML)
            if path.endswith("/accounts"):
                body = {"accounts": [{"id": "7", "name": "Example", "provider": "google"}]}
            elif path.endswith("/calendars"):
                body = {"calendars": [{"id": "primary", "name": "Personal"}]}
            elif path.endswith("/events"):
                body = {"events": [{"id": "example", "version": '"v1"', "title": "Practice",
                                    "start": {"dateTime": "2026-12-02T14:00:00-08:00"},
                                    "end": {"dateTime": "2026-12-02T15:00:00-08:00"},
                                    "event_type": "default", "series_id": "series", "has_attendees": True}]}
            elif path.endswith("/move"):
                calls.append(json.loads(handler.request.post_data))
                body = {"saved": True, "status": "ok"}
            elif path.endswith("/series/preview"):
                body = {"series": {"version": '"s1"', "frequency": "weekly", "interval": 1, "has_attendees": True,
                                   "frequencies": ["daily", "weekly", "monthly", "yearly"], "anchor_date": "2026-12-02",
                                   "end_rule": {"kind": "count", "value": 12}}}
            elif path.endswith("/series/interval"):
                calls.append(json.loads(handler.request.post_data))
                body = {"saved": True, "status": "ok"}
            elif path.endswith("/series/time"):
                calls.append(json.loads(handler.request.post_data))
                body = {"saved": True, "status": "ok"}
            elif path.endswith("/series/days"):
                calls.append(json.loads(handler.request.post_data))
                body = {"saved": True, "status": "ok"}
            else:
                return handler.abort()
            return handler.fulfill(content_type="application/json", body=json.dumps(body))

        page.route("**/*", route)
        page.goto("https://fixture.test/")
        page.add_script_tag(content=SOURCE.read_text(encoding="utf-8"))
        yield page, calls
        context.close()
        browser.close()


def test_one_account_and_calendar_are_selected_but_not_an_event(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.wait_for_function("document.querySelector('[name=event]').options.length === 2")
    assert page.locator("[name=account]").input_value() == "0"
    assert page.locator("[name=calendar]").input_value() == "primary"
    assert page.locator("[name=event]").input_value() == ""
    assert page.locator("[name=event]").is_enabled()
    assert page.locator("#eventEditorAdjustment").is_hidden()
    assert not calls


@pytest.mark.parametrize(("zone", "start", "response_zone", "existing_page", "proof", "opens"), [
    ("America/Los_Angeles", 840, "US/Pacific", False, None, True),
    ("America/Los_Angeles", 840, "America/Los_Angeles", True, None, True),
    ("America/New_York", 840, "America/Los_Angeles", False, None, False),
    ("America/Los_Angeles", 840, "America/New_York", False, None, False),
    ("America/Los_Angeles", 810, "America/Los_Angeles", False, None, False),
    ("Asia/Tokyo", 990, "Asia/Tokyo", False, "a", True),
    ("Asia/Tokyo", 990, "Asia/Tokyo", True, "a", True),
    ("Asia/Tokyo", 990, "Asia/Tokyo", False, "b", False),
    ("Asia/Tokyo", 990, "America/New_York", False, "a", False),
    ("Asia/Tokyo", 990, "Asia/Tokyo", False, "c", False),
])
def test_desktop_busy_handoff_revalidates_account_clock_and_current_interval(
        browser_page, zone, start, response_zone, existing_page, proof, opens):
    page, writes = browser_page
    markup = PARTIAL.read_text(encoding="utf-8").replace("{% if current_user.is_authenticated %}", "")
    html = f"""<!doctype html>
    <button id="tab-calendar" aria-selected="false">Calendar</button>
    {markup}
    <script>
      document.getElementById('tab-calendar').addEventListener('click', (event) => {{
        event.currentTarget.setAttribute('aria-selected', 'true');
        document.dispatchEvent(new Event('scheduler:calendar'));
      }});
    </script>
    <script defer src="/scheduler-calendar.js"></script>
    <script defer src="/scheduler-event-editor.js"></script>"""
    loaded_dates = []
    account_reads = []
    events_reads = []
    page.on("request", lambda request: account_reads.append(request.url)
            if request.url.endswith("/api/calendar/editor/accounts") else None)

    def agenda(route):
        loaded_dates.append(route.request.url)
        assert "busy_" not in route.request.url
        # The provider results below are in the browser's local dates.
        window = {} if proof is None else {"calendar_search_window": None if proof == "c" else {
            "start": "2026-12-02T07:30:00+00:00", "end": "2026-12-02T08:30:00+00:00", "proof": "a" * 64,
        }}
        busy = {"kind": "busy", "title": "Busy", "start": "16:30" if proof else "14:00",
                "end": "17:30" if proof else "15:00", "start_minute": 990 if proof else 840,
                "end_minute": 1050 if proof else 900, **window}
        route.fulfill(json={"status": "ok", "date": "2026-12-02", "calendar_timezone_label": response_zone,
                            "exams": [], "items": [busy,
            {"kind": "commitment", "title": "Weekly activity", "start": "13:30", "end": "15:00",
             "label": "1:30 PM – 3:00 PM", "start_minute": 810, "end_minute": 900},
        ]})

    def provider_events(route):
        request = route.request.post_data_json
        events_reads.append(request)
        if request["calendar"] == "unavailable":
            route.fulfill(status=502, json={"message": "Synthetic provider failure"})
            return
        route.fulfill(json={"events": [
            {"id": "example", "version": '"v1"', "title": "Practice", "event_type": "default",
             "start": {"dateTime": "2026-12-01T23:45:00-08:00"}, "end": {"dateTime": "2026-12-02T00:15:00-08:00"}},
            {"id": "all-day", "version": '"v1"', "title": "All-day reminder", "event_type": "default", "all_day": True,
             "start": {"date": "2026-12-01"}, "end": {"date": "2026-12-02"}},
            {"id": "outside-window", "version": '"v1"', "title": "Unrelated event", "event_type": "default",
             "start": {"dateTime": "2026-12-02T16:30:00-08:00"}, "end": {"dateTime": "2026-12-02T17:30:00-08:00"}},
        ]})

    page.route("**/scheduler?view=calendar", lambda route: route.fulfill(content_type="text/html", body=html))
    page.route("**/scheduler-calendar.js", lambda route: route.fulfill(path=CALENDAR))
    page.route("**/scheduler-event-editor.js", lambda route: route.fulfill(path=SOURCE))
    page.route("**/api/scheduler/calendar?**", agenda)
    url = "https://fixture.test/scheduler?view=calendar"
    end = 1050 if proof else 900
    fragment = f"busy_date=2026-12-02&busy_start={start}&busy_end={end}&busy_zone={zone}"
    if proof:
        fragment += "&busy_proof=" + proof * 64
        page.route("**/api/calendar/editor/calendars?**", lambda route: route.fulfill(json={
            "calendars": [{"id": "primary", "name": "Personal"}, {"id": "unavailable", "name": "Offline"}]}))
        page.route("**/api/calendar/editor/events", provider_events)
    if existing_page:
        page.goto(url)
        page.get_by_text("Busy", exact=True).wait_for()
        page.evaluate("(fragment) => { location.hash = fragment; }", fragment)
        page.wait_for_function("document.getElementById('eventEditor').open")
    else:
        page.goto(url + "#" + fragment)
    page.get_by_text("Busy", exact=True).wait_for()
    expected_url = url + "&period=day&date=2026-12-02" if existing_page else url
    assert page.url == expected_url
    assert (page.locator("#eventEditor").get_attribute("open") is not None) == opens
    if opens:
        page.get_by_role("option", name="Practice", exact=False).wait_for(state="attached")
        assert len(account_reads) == 1
        assert "date=2026-12-02" in loaded_dates[-1]
        assert page.locator("[name=event]").input_value() == ""
        assert page.locator("#eventEditorAdjustment").is_hidden()
        if proof:
            assert "tz=" not in loaded_dates[-1]
            assert len(events_reads) == 2
            assert all((request["date"], request["days"], request["tz"]) ==
                       ("2026-11-30", 4, "America/Los_Angeles") for request in events_reads)
            assert page.get_by_role("option", name="All-day reminder", exact=False).count() == 1
            assert page.get_by_role("option", name="Unrelated event", exact=False).count() == 0
            assert page.get_by_text("Some calendars could not be searched.", exact=False).is_visible()
            all_day = page.get_by_role("option", name="All-day reminder", exact=False).get_attribute("value")
            page.locator("[name=event]").select_option(all_day)
            assert page.locator("#eventEditorAllDayFields").is_visible()
            practice = page.get_by_role("option", name="Practice", exact=False).get_attribute("value")
            page.locator("[name=event]").select_option(practice)
            assert page.locator("#eventEditorAdjustment").is_visible()
            page.locator("#eventLonger").click()
            page.locator("#eventEditorReview").click()
            assert page.locator("#eventEditorSave").is_visible()
            assert not writes
            page.locator("#eventEditorSave").click()
            page.wait_for_function("document.querySelector('#eventEditorStatus').textContent === 'Event updated.'")
            assert len(writes) == 1
            assert (writes[0]["provider"], writes[0]["account"], writes[0]["calendar"], writes[0]["event"],
                    writes[0]["version"], writes[0]["confirm"]) == ("google", "7", "primary", "example", '"v1"', True)
            return
    else:
        assert not account_reads
    assert not writes


def test_busy_window_searches_connected_calendars_and_keeps_exact_event_identity(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/accounts", lambda route: route.fulfill(json={
        "accounts": [{"id": "7", "name": "Personal account", "provider": "google"},
                     {"id": "7", "name": "School account", "provider": "outlook"}]}))

    def calendars(route):
        if "provider=google" in route.request.url:
            return route.fulfill(json={"calendars": [{"id": "shared", "name": "Travel"},
                                                     {"id": "down", "name": "Unavailable"}]})
        return route.fulfill(json={"calendars": [{"id": "shared", "name": "Classes"}]})

    def timed(key, start, end, version="original"):
        return {"id": key, "version": version, "title": key, "start": {"dateTime": start},
                "end": {"dateTime": end}}

    def events(route):
        query = route.request.post_data_json
        if query["calendar"] == "down":
            return route.fulfill(status=503, json={"message": "Synthetic outage"})
        earlier = timed("Ends at midnight", "2026-12-01T18:00:00-08:00", "2026-12-02T00:00:00-08:00")
        later = timed("Starts at cutoff", "2026-12-02T00:30:00-08:00", "2026-12-02T01:00:00-08:00")
        overnight = timed("Overnight", "2026-12-02T02:00:00Z", "2026-12-02T08:20:00Z", query["provider"])
        all_day = {"id": "trip", "version": "allday", "title": "Nearby all-day event", "all_day": True,
                   "start": {"date": "2026-12-01"}, "end": {"date": "2026-12-02"}}
        return route.fulfill(json={"events": [earlier, later, overnight, all_day] if query["provider"] == "google" else [overnight]})

    page.route("**/api/calendar/editor/calendars?*", calendars)
    page.route("**/api/calendar/editor/events", events)
    page.evaluate("""() => {
        document.getElementById('eventEditor').open = true;
        document.dispatchEvent(new CustomEvent('scheduler:choose-calendar-event', {
            detail: { day: '2026-12-02', startMinute: 0, endMinute: 30, label: 'midnight to 12:30 AM' }
        }));
    }""")
    page.wait_for_function("document.querySelector('[name=event]').options.length === 4")
    options = page.locator("[name=event] option")
    assert page.locator("[name=account]").is_hidden()
    assert page.locator("[name=calendar]").is_hidden()
    assert page.locator("[name=event]").input_value() == ""
    assert page.locator("#eventEditorAdjustment").is_hidden()
    assert "incomplete" in page.locator("#eventEditorSearchWarning").inner_text()
    labels = options.all_text_contents()
    assert any("Overnight" in label and "Travel · Personal account · Google Calendar" in label for label in labels)
    assert any("Nearby all-day event" in label for label in labels)
    outlook = next(label for label in labels if "Classes · School account · Outlook" in label)
    assert not calls

    page.locator("[name=event]").select_option(label=outlook)
    page.locator("#eventLonger").click()
    page.locator("#eventEditorReview").click()
    assert "School account · Outlook" in page.locator("#eventEditorPreviewTitle").inner_text()
    assert "incomplete" in page.locator("#eventEditorSearchWarning").inner_text()
    assert not calls
    page.locator("#eventEditorSave").click()
    page.wait_for_function("document.querySelector('#eventEditorStatus').textContent === 'Event updated.'")
    assert len(calls) == 1
    assert (calls[0]["provider"], calls[0]["account"], calls[0]["calendar"], calls[0]["event"], calls[0]["version"]) == (
        "outlook", "7", "shared", "Overnight", "outlook")

    page.locator("#eventEditorShowAll").click()
    assert page.locator("[name=account]").is_visible()
    assert page.locator("[name=calendar]").is_visible()
    assert page.locator("#eventEditorSearchWarning").is_hidden()
    assert page.locator("[name=event]").input_value() == ""


def test_busy_window_uses_latest_clicked_block_during_read_and_clears_on_date_change(browser_page):
    page, calls = browser_page
    outstanding = []

    def hold_events(route):
        outstanding.append(route)

    page.route("**/api/calendar/editor/events", hold_events)

    def open_window(start, end, label):
        page.evaluate("""([startMinute, endMinute, label]) => {
            document.getElementById('eventEditor').open = true;
            document.dispatchEvent(new CustomEvent('scheduler:choose-calendar-event', {
                detail: { day: '2026-12-02', startMinute, endMinute, label }
            }));
        }""", [start, end, label])

    with page.expect_request("**/api/calendar/editor/events"):
        open_window(0, 30, "First window")
    open_window(1410, 1440, "Last window")
    events = [
        {"id": "last", "version": "v1", "title": "Spans midnight",
         "start": {"dateTime": "2026-12-02T23:50:00-08:00"}, "end": {"dateTime": "2026-12-03T00:20:00-08:00"}},
        {"id": "first", "version": "v1", "title": "Starts after midnight",
         "start": {"dateTime": "2026-12-03T00:00:00-08:00"}, "end": {"dateTime": "2026-12-03T00:20:00-08:00"}},
    ]
    outstanding[0].fulfill(json={"events": events})
    page.wait_for_function("document.querySelector('[name=event]').options.length === 2")
    assert "Last window" in page.locator("#eventEditorWindowLabel").inner_text()
    assert "Spans midnight" in page.locator("[name=event] option").nth(1).inner_text()
    assert page.locator("[name=event]").input_value() == ""

    page.unroute("**/api/calendar/editor/events", hold_events)
    page.locator("#agendaDate").fill("2026-12-03")
    assert page.locator("#eventEditorWindow").is_hidden()
    assert not calls


def test_closing_busy_search_discards_old_results_before_reopening(browser_page):
    page, calls = browser_page
    outstanding = []
    page.route("**/api/calendar/editor/events", lambda route: outstanding.append(route))
    with page.expect_request("**/api/calendar/editor/events"):
        page.evaluate("""() => {
            document.getElementById('eventEditor').open = true;
            document.dispatchEvent(new CustomEvent('scheduler:choose-calendar-event', {
                detail: { day: '2026-12-02', startMinute: 840, endMinute: 900, label: 'Afternoon' }
            }));
        }""")
    page.locator("summary").click()
    page.wait_for_function("!document.querySelector('#eventEditorRefresh').disabled")
    with page.expect_request("**/api/calendar/editor/events"):
        page.locator("summary").click()
    outstanding[0].fulfill(json={"events": [{"id": "stale", "version": "v1", "title": "Stale candidate",
                                           "start": {"dateTime": "2026-12-02T14:00:00-08:00"},
                                           "end": {"dateTime": "2026-12-02T15:00:00-08:00"}}]})
    outstanding[1].fulfill(json={"events": []})
    page.wait_for_function("document.querySelector('#eventEditorStatus').textContent.includes('No matching events')")
    assert page.locator("[name=event] option").all_text_contents() == ["Choose an event"]
    assert not calls


def test_partial_busy_search_with_zero_matches_does_not_claim_completeness(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/calendars?*", lambda route: route.fulfill(json={
        "calendars": [{"id": "empty", "name": "Empty"}, {"id": "down", "name": "Unavailable"}]}))

    def events(route):
        if route.request.post_data_json["calendar"] == "down":
            return route.fulfill(status=503, json={"message": "Synthetic outage"})
        return route.fulfill(json={"events": []})

    page.route("**/api/calendar/editor/events", events)
    page.evaluate("""() => {
        document.getElementById('eventEditor').open = true;
        document.dispatchEvent(new CustomEvent('scheduler:choose-calendar-event', {
            detail: { day: '2026-12-02', startMinute: 0, endMinute: 60, label: 'Midnight' }
        }));
    }""")
    page.wait_for_function("document.querySelector('#eventEditorStatus').textContent.includes('calendars that responded')")
    assert "incomplete" in page.locator("#eventEditorSearchWarning").inner_text()
    assert page.locator("[name=event]").is_disabled()
    assert page.locator("#eventEditorRefresh").is_enabled()
    assert not calls


def test_ambiguous_agenda_boundary_keeps_the_full_event_list(browser_page):
    page, calls = browser_page
    page.evaluate("""() => {
        document.getElementById('agendaDate').value = '2026-11-01';
        document.getElementById('eventEditor').open = true;
        document.dispatchEvent(new CustomEvent('scheduler:choose-calendar-event', {
            detail: { day: '2026-11-01', startMinute: 90, endMinute: 120, label: 'Ambiguous time' }
        }));
    }""")
    page.wait_for_function("document.querySelector('[name=event]').options.length === 2")
    assert page.locator("#eventEditorWindow").is_hidden()
    assert page.locator("[name=event]").input_value() == ""
    assert not calls


@pytest.mark.parametrize("provider, event_url, label", [
    ("google", "https://calendar.google.com/calendar/event?eid=Synthetic", "Open in Google Calendar"),
    ("outlook", "https://outlook.office365.com/calendar/item/Selected%2FOccurrence%3D", "Open in Outlook"),
])
def test_series_handoff_opens_only_the_selected_event_in_a_new_tab(browser_page, provider, event_url, label):
    page, calls = browser_page
    page.route("**/api/calendar/editor/accounts", lambda route: route.fulfill(json={
        "accounts": [{"id": "7", "name": "Example", "provider": provider}]}))
    start = {"dateTime": "2026-12-02T22:00:00Z"}
    end = {"dateTime": "2026-12-02T23:00:00Z"}
    page.route("**/api/calendar/editor/events", lambda route: route.fulfill(json={"events": [
        {"id": "selected", "version": "v1", "title": "Practice", "start": start, "end": end,
         "series_id": "series", "event_url": event_url},
        {"id": "hostile", "version": "v1", "title": "Other practice", "start": start, "end": end,
         "series_id": "series", "event_url": "https://calendar.google.com.evil.example/calendar/event?eid=Other"},
        {"id": "single", "version": "v1", "title": "One-off", "start": start, "end": end, "event_url": event_url},
    ]}))
    visited = []

    def calendar_page(route):
        visited.append((route.request.url, route.request.headers.get("referer")))
        route.fulfill(content_type="text/html", body="<title>Synthetic calendar</title>")

    page.context.route(f"https://{urlsplit(event_url).hostname}/**", calendar_page)
    page.locator("summary").click()
    page.wait_for_function("document.querySelector('[name=event]').options.length === 4")
    handoff = page.get_by_role("link", name=label)
    assert handoff.is_hidden()
    selected = page.locator("[name=event]")
    selected.select_option("0")
    assert handoff.is_visible()
    assert "whole series" in page.locator("#eventSeriesHandoffHelp").inner_text()
    assert page.get_by_role("button", name="Edit recurring series").is_visible()
    with page.expect_popup() as opened:
        handoff.focus()
        handoff.press("Enter")
    popup = opened.value
    popup.wait_for_load_state()
    assert popup.title() == "Synthetic calendar"
    assert popup.evaluate("window.opener === null")
    assert visited == [(event_url, None)]
    popup.close()
    for option in ("1", "2"):
        selected.select_option(option)
        assert handoff.is_hidden()
        assert page.locator("#eventSeriesHandoffLink").get_attribute("href") is None
    assert not calls


def test_multiple_accounts_require_selection(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/accounts", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"accounts": [
            {"id": "1", "name": "First", "provider": "google"},
            {"id": "2", "name": "Second", "provider": "outlook"}]})))
    page.locator("summary").click()
    page.wait_for_function("document.querySelector('[name=account]').options.length === 3")
    assert page.locator("[name=account]").input_value() == ""
    assert page.locator("[name=calendar]").input_value() == ""
    assert not calls


def test_multiple_calendars_require_selection(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/calendars**", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"calendars": [
            {"id": "primary", "name": "Personal"}, {"id": "other", "name": "School"}]})))
    page.locator("summary").click()
    page.wait_for_function("document.querySelector('[name=calendar]').options.length === 3")
    assert page.locator("[name=account]").input_value() == "0"
    assert page.locator("[name=calendar]").input_value() == ""
    assert page.locator("[name=event]").input_value() == ""
    assert not calls



def test_search_keeps_original_identity_and_requires_reselection(browser_page):
    page, calls = browser_page
    entries = [
        {"id": "first", "version": '"first-v"', "title": "Biology",
         "start": {"dateTime": "2026-12-02T14:00:00-08:00"}, "end": {"dateTime": "2026-12-02T15:00:00-08:00"}},
        {"id": "second", "version": '"second-v"', "title": "Chemistry",
         "start": {"dateTime": "2026-12-02T14:00:00-08:00"}, "end": {"dateTime": "2026-12-02T15:30:00-08:00"}},
        {"id": "third", "version": '"third-v"', "title": "Chemistry",
         "start": {"dateTime": "2026-12-03T14:00:00-08:00"}, "end": {"dateTime": "2026-12-03T15:00:00-08:00"}},
    ]
    page.route("**/api/calendar/editor/events", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"events": entries})))
    page.locator("summary").click()
    page.locator("[name=eventSearch]").fill("cHeMiStRy")
    assert page.locator("[name=event] option").count() == 3
    assert page.locator("[name=event]").input_value() == ""
    page.locator("[name=event]").select_option("1")
    page.locator("#eventEditorReview").click()
    assert page.locator("#eventEditorSave").is_visible()
    page.locator("[name=eventSearch]").fill("no such event")
    assert page.locator("#eventEditorSave").is_hidden()
    assert page.locator("#eventEditorAdjustment").is_hidden()
    assert page.locator("#eventEditorReview").is_disabled()
    assert page.locator("[name=event]").is_disabled()
    assert "No events match" in page.locator("#eventEditorStatus").inner_text()
    page.locator("[name=eventSearch]").fill("chemistry")
    assert page.locator("[name=event]").input_value() == ""
    page.locator("[name=event]").select_option("1")
    page.locator("#eventEditorReview").click()
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert len(calls) == 1
    assert calls[0]["event"] == "second" and calls[0]["version"] == '"second-v"'


def test_review_precedes_one_selected_occurrence_write(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=end]").fill("2026-12-02T14:30")
    page.locator("#eventEditorReview").click()
    assert not calls
    assert page.locator("#eventEditorCurrentTime").inner_text() == "12/2/2026, 2:00:00 PM to 12/2/2026, 3:00:00 PM"
    assert page.locator("#eventEditorProposedTime").inner_text() == "12/2/2026, 2:00:00 PM to 12/2/2026, 2:30:00 PM"
    assert "Only this occurrence changes" in page.locator("#eventEditorPreview").inner_text()
    assert "Attendees may be notified" in page.locator("#eventEditorPreview").inner_text()
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert len(calls) == 1
    assert calls[0]["start"] == "2026-12-02T14:00:00-08:00"
    assert calls[0]["end"] == "2026-12-02T14:30:00-08:00"
    assert calls[0]["version"] == '"v1"' and calls[0]["confirm"] is True


def test_changing_a_reviewed_time_requires_review_again(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventEditorReview").click()
    page.locator("[name=end]").fill("2026-12-02T14:30")
    assert page.locator("#eventEditorSave").is_hidden()
    assert not calls
    page.locator("#eventLater").click()
    page.locator("#eventEditorReview").click()
    page.locator("#eventEditorRestore").click()
    assert page.locator("#eventEditorSave").is_hidden()
    assert page.locator("#eventEditorPreview").is_hidden()
    assert page.locator("[name=start]").input_value() == "2026-12-02T14:00"
    assert page.locator("[name=end]").input_value() == "2026-12-02T15:00"
    assert not calls


def test_quick_adjustments_preserve_duration_and_require_review(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    assert page.locator("#eventShorter").inner_text() == '15 minutes shorter'
    assert page.locator("#eventLonger").inner_text() == '15 minutes longer'
    page.locator("#eventEditorReview").click()
    page.locator("#eventLater").click()
    assert page.locator("[name=start]").input_value() == "2026-12-03T14:00"
    assert page.locator("[name=end]").input_value() == "2026-12-03T15:00"
    assert page.locator("#eventEditorSave").is_hidden()
    page.locator("#eventShorter").click()
    assert page.locator("[name=end]").input_value() == "2026-12-03T14:45"
    assert not calls
    page.locator("#eventEditorReview").click()
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert calls[0]["start"] == "2026-12-03T14:00:00-08:00"
    assert calls[0]["end"] == "2026-12-03T14:45:00-08:00"


def test_changing_start_moves_end_with_the_current_duration(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=end]").fill("2026-12-02T14:30")
    page.locator("[name=start]").fill("2026-12-03T09:00")
    assert page.locator("[name=end]").input_value() == "2026-12-03T09:30"
    assert "same length" in page.locator("#eventEditorStatus").inner_text()
    page.locator("#eventEditorReview").click()
    assert not calls
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert calls[0]["start"] == "2026-12-03T09:00:00-08:00"
    assert calls[0]["end"] == "2026-12-03T09:30:00-08:00"


def test_changing_start_rejects_a_nonexistent_local_time_without_moving_end(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=start]").fill("2026-03-08T02:30")
    assert "does not exist" in page.locator("#eventEditorStatus").inner_text()
    assert page.locator("[name=end]").input_value() == "2026-12-02T15:00"
    assert not calls


def test_changing_start_preserves_elapsed_duration_across_spring_clock_change(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=start]").fill("2026-03-07T01:30")
    page.locator("[name=end]").fill("2026-03-07T03:30")
    page.locator("[name=start]").fill("2026-03-08T01:30")
    assert page.locator("[name=end]").input_value() == "2026-03-08T04:30"
    assert page.locator("#eventLength").input_value() == "120"
    page.locator("#eventLength").select_option("45")
    assert page.locator("[name=end]").input_value() == "2026-03-08T03:15"
    assert not calls


def test_move_and_review_preserve_seconds_and_milliseconds(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/events**", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"events": [{"id": "e", "version": "v", "title": "Example",
            "start": {"dateTime": "2026-12-02T14:00:30.125-08:00"},
            "end": {"dateTime": "2026-12-02T15:00:45.125-08:00"}, "event_type": "default"}]})))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventLater").click()
    assert page.locator("[name=start]").input_value() == "2026-12-03T14:00:30.125"
    assert page.locator("[name=end]").input_value() == "2026-12-03T15:00:45.125"
    page.locator("#eventEditorReview").click()
    preview = page.locator("#eventEditorPreview").inner_text()
    assert "30.125" in preview and "45.125" in preview and not calls
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert calls[0]["start"] == "2026-12-03T14:00:30.125-08:00"
    assert calls[0]["end"] == "2026-12-03T15:00:45.125-08:00"


def test_submillisecond_event_is_not_silently_rounded(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/events**", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"events": [{"id": "e", "version": "v", "title": "Example",
            "start": {"dateTime": "2026-12-02T14:00:30.123456-08:00"},
            "end": {"dateTime": "2026-12-02T15:00:30-08:00"}, "event_type": "default"}]})))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    assert page.locator("#eventEditorReview").is_disabled()
    assert "must be edited in its calendar" in page.locator("#eventEditorStatus").inner_text()
    assert not calls


def test_quick_move_rejects_nonexistent_dst_time_without_changes(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=start]").fill("2026-03-07T02:30")
    page.locator("[name=end]").fill("2026-03-07T03:30")
    page.locator("#eventLater").click()
    assert "does not exist" in page.locator("#eventEditorStatus").inner_text()
    assert page.locator("[name=start]").input_value() == "2026-03-07T02:30"
    assert page.locator("[name=end]").input_value() == "2026-03-07T03:30"
    assert not calls


def test_quick_shorten_does_not_create_zero_length_event(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=end]").fill("2026-12-02T14:15")
    page.locator("#eventShorter").click()
    assert "longer than 15 minutes" in page.locator("#eventEditorStatus").inner_text()
    assert page.locator("[name=end]").input_value() == "2026-12-02T14:15"
    assert not calls


@pytest.mark.parametrize("start,end,expected", [
    ("2026-03-08T02:30", "2026-03-08T04:00", "does not exist"),
    ("2026-11-01T01:30", "2026-11-01T03:00", "occurs twice"),
])
def test_dst_ambiguity_is_never_saved_without_a_clear_time(browser_page, start, end, expected):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=start]").fill(start)
    page.locator("[name=end]").fill(end)
    page.locator("#eventEditorReview").click()
    assert expected in page.locator("#eventEditorStatus").inner_text()
    assert page.locator("#eventEditorSave").is_hidden()
    assert not calls



def test_switching_date_clears_and_disables_stale_fields_while_loading(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=event]").select_option("0")
    page.locator("#eventEditorReview").click()
    page.evaluate("""() => {
      const original = window.fetch;
      window.fetch = (url, options) => String(url).endsWith('/events')
        ? new Promise(resolve => { window.resolveEvents = resolve; })
        : original(url, options);
    }""")
    page.locator("#agendaDate").fill("2026-12-03")
    page.wait_for_function("typeof window.resolveEvents === 'function'")
    assert page.locator("[name=start]").input_value() == ""
    assert page.locator("[name=end]").input_value() == ""
    assert page.locator("[name=start]").is_disabled()
    assert page.locator("[name=end]").is_disabled()
    assert page.locator("#eventEditorReview").is_disabled()
    assert page.locator("#eventEditorSave").is_hidden()
    page.evaluate("window.resolveEvents(new Response(JSON.stringify({events: []}), {status: 200, headers: {'Content-Type': 'application/json'}}))")
    page.locator("#eventEditorStatus").get_by_text("No events in these seven days.").wait_for()
    assert page.locator("[name=start]").is_disabled()
    assert page.locator("[name=end]").is_disabled()
    assert not calls



def test_reopening_after_date_change_refreshes_old_event_list(browser_page):
    page, calls = browser_page
    requested_dates = []
    def events(route):
        requested_dates.append(json.loads(route.request.post_data)["date"])
        return route.fulfill(content_type="application/json", body=json.dumps({"events": []}))
    page.locator("summary").click()
    page.locator("[name=event]").select_option("0")
    page.locator("#eventEditorReview").click()
    page.locator("summary").click()
    page.route("**/api/calendar/editor/events", events)
    page.locator("#agendaDate").fill("2026-12-03")
    assert not requested_dates
    page.locator("summary").click()
    page.locator("#eventEditorStatus").get_by_text("No events in these seven days.").wait_for()
    assert requested_dates == ["2026-12-03"]
    assert page.locator("#eventEditorSave").is_hidden()
    assert page.locator("[name=start]").input_value() == ""
    assert not calls


@pytest.mark.parametrize("outcome", ["success", "failure"])
def test_inflight_old_day_is_reloaded_if_editor_reopens(browser_page, outcome):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=event]").select_option("0")
    page.evaluate("""() => {
      const original = window.fetch;
      window.queryDates = [];
      window.fetch = (url, options) => {
        if (!String(url).endsWith('/events')) return original(url, options);
        window.queryDates.push(JSON.parse(options.body).date);
        if (window.queryDates.length === 1) return new Promise((resolve, reject) => { window.resolveOld = resolve; window.rejectOld = reject; });
        return Promise.resolve(new Response(JSON.stringify({events: []}), {status: 200}));
      };
    }""")
    page.locator("#eventEditorRefresh").click()
    page.wait_for_function("typeof window.resolveOld === 'function'")
    page.locator("summary").click()
    page.locator("#agendaDate").fill("2026-12-03")
    page.locator("summary").click()
    if outcome == "success":
        page.evaluate("window.resolveOld(new Response(JSON.stringify({events: [{id:'old'}]}), {status: 200}))")
    else:
        page.evaluate("window.rejectOld(new Error('old request failed'))")
    page.locator("#eventEditorStatus").get_by_text("No events in these seven days.").wait_for()
    assert page.evaluate("window.queryDates") == ["2026-12-02", "2026-12-03"]
    assert page.locator("[name=event] option").count() == 1
    assert not calls


def test_stale_event_does_not_claim_success(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/move", lambda route: route.fulfill(
        status=409, content_type="application/json",
        body=json.dumps({"message": "This event changed. Refresh and review it again."})))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventEditorReview").click()
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("This event changed. Refresh and review it again.").wait_for()
    assert page.locator("#eventEditorSave").is_hidden()
    assert not calls


@pytest.mark.parametrize("kind", ["move", "repeat"])
@pytest.mark.parametrize("stale_status,latest_status", [(200, 200), (503, 200), (200, 503)])
def test_changing_agenda_date_keeps_editing_locked_through_post_save_refresh(
    browser_page, kind, stale_status, latest_status
):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=event]").select_option("0")
    path = "move" if kind == "move" else "series/interval"
    page.evaluate("""({path, latestStatus}) => {
      const original = window.fetch;
      window.queryDates = [];
      window.fetch = (url, options) => {
        if (String(url).endsWith('/' + path)) {
          return new Promise(resolve => { window.resolveWrite = resolve; });
        }
        if (String(url).endsWith('/events')) {
          window.queryDates.push(JSON.parse(options.body).date);
          if (window.queryDates.length === 1) {
            return new Promise(resolve => { window.resolveStaleEvents = resolve; });
          }
          if (window.queryDates.length === 2 && latestStatus !== 200) {
            return Promise.resolve(new Response(JSON.stringify({message: 'Refresh unavailable.'}), {status: latestStatus}));
          }
        }
        return original(url, options);
      };
    }""", {"path": path, "latestStatus": latest_status})

    if kind == "move":
        page.locator("#eventEditorReview").click()
        page.locator("#eventEditorSave").click()
    else:
        page.locator("#eventRepeatLoad").click()
        page.locator("#eventRepeatReview").click()
        page.locator("#eventRepeatSave").click()
    page.wait_for_function("typeof window.resolveWrite === 'function'")

    page.locator("#agendaDate").fill("2026-12-03")
    page.locator("#agendaDate").fill("2026-12-04")
    assert page.evaluate("window.queryDates") == []
    assert page.locator("[name=event]").is_disabled()
    assert page.locator("#eventEditorRefresh").is_disabled()

    page.evaluate("window.resolveWrite(new Response(JSON.stringify({saved: true}), {status: 200}))")
    page.wait_for_function("typeof window.resolveStaleEvents === 'function'")
    assert page.evaluate("window.queryDates") == ["2026-12-04"]
    page.locator("#agendaDate").fill("2026-12-05")
    assert page.evaluate("window.queryDates") == ["2026-12-04"]
    assert page.locator("[name=event]").is_disabled()
    assert page.locator("#eventEditorRefresh").is_disabled()

    page.evaluate("""status => {
      const body = status === 200 ? {events: [{id: 'stale', title: 'Stale event'}]} : {message: 'Stale date unavailable.'};
      window.resolveStaleEvents(new Response(JSON.stringify(body), {status}));
    }""", stale_status)
    expected_status = "Event updated." if kind == "move" else "Repeat interval updated."
    if latest_status != 200:
        subject = "Event" if kind == "move" else "Series"
        expected_status = f"{subject} updated, but the event list could not refresh."
    page.locator("#eventEditorStatus").get_by_text(expected_status, exact=True).wait_for()
    assert page.evaluate("window.queryDates") == ["2026-12-04", "2026-12-05"]
    assert not page.get_by_role("option", name="Stale event", exact=False).count()
    if latest_status != 200:
        assert page.locator("[name=event]").is_disabled()
        page.locator("#eventEditorRefresh").click()
        page.wait_for_function("document.querySelector('[name=event]').options.length === 2")
        assert page.evaluate("window.queryDates") == ["2026-12-04", "2026-12-05", "2026-12-05"]
    assert page.locator("[name=event]").is_enabled()
    assert page.locator("[name=event]").input_value() == ""
    assert not calls


@pytest.mark.parametrize("kind", ["move", "repeat"])
@pytest.mark.parametrize("failure", ["provider", "network", "missing_confirmation"])
def test_unconfirmed_write_requires_a_successful_event_refresh(browser_page, kind, failure):
    page, calls = browser_page
    attempts = []
    def fail_write(route):
        attempts.append(route.request.post_data)
        if failure == "network":
            return route.abort()
        if failure == "missing_confirmation":
            return route.fulfill(json={})
        return route.fulfill(status=502, content_type="application/json", body=json.dumps({
            "error_code": "write_unconfirmed", "message": "The calendar did not confirm the change."}))
    path = "move" if kind == "move" else "series/interval"
    page.route("**/api/calendar/editor/" + path, fail_write)
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    if kind == "move":
        page.locator("#eventEditorReview").click()
        page.locator("#eventEditorSave").click()
    else:
        page.locator("#eventRepeatLoad").click()
        page.locator("#eventRepeatReview").click()
        page.locator("#eventRepeatSave").click()
    page.locator("#eventEditorStatus").get_by_text("Refresh events before trying again.").wait_for()
    assert page.locator("#eventEditorReview").is_disabled()
    assert page.locator("#eventLater").is_disabled()
    assert page.locator("#eventRepeatLoad").is_hidden()
    assert len(attempts) == 1 and not calls
    page.locator("[name=event]").select_option("")
    page.locator("[name=event]").select_option("0")
    assert page.locator("#eventEditorReview").is_disabled()
    assert "Refresh events" in page.locator("#eventEditorStatus").inner_text()
    def fail_refresh(route):
        return route.fulfill(status=503, content_type="application/json", body=json.dumps({"message": "Refresh unavailable."}))
    page.route("**/api/calendar/editor/events**", fail_refresh)
    page.locator("#eventEditorRefresh").click()
    page.locator("#eventEditorStatus").get_by_text("Refresh unavailable.").wait_for()
    assert page.locator("#eventEditorReview").is_disabled()
    page.unroute("**/api/calendar/editor/events**", fail_refresh)
    page.locator("#eventEditorRefresh").click()
    page.locator("[name=event]").select_option("0")
    assert page.locator("#eventEditorReview").is_enabled()
    assert len(attempts) == 1


def test_failed_write_reloads_the_latest_agenda_day(browser_page):
    page, _ = browser_page
    agenda = page.locator("#agendaDate")
    chooser = page.locator("[name=event]")
    page.locator("summary").click()
    chooser.select_option("0")
    page.evaluate("""() => {
        window.eventDates = [];
        const original = window.fetch;
        window.fetch = (url, options) => {
            if (String(url).endsWith('/move')) {
                return new Promise(resolve => { window.failWrite = resolve; });
            }
            if (String(url).endsWith('/events')) {
                window.eventDates.push(JSON.parse(options.body).date);
                if (window.eventDates.length === 1) {
                    return new Promise(resolve => { window.lateEvents = resolve; });
                }
            }
            return original(url, options);
        };
    }""")
    page.locator("#eventLonger").click()
    page.locator("#eventEditorReview").click()
    page.locator("#eventEditorSave").click()
    page.wait_for_function("typeof window.failWrite === 'function'")
    agenda.fill("2026-12-03")
    page.evaluate("""() => window.failWrite(new Response(JSON.stringify({
        message: 'Synthetic write was unconfirmed.'
    }), {status: 502}))""")
    page.wait_for_function("typeof window.lateEvents === 'function'")
    agenda.fill("2026-12-04")
    assert chooser.is_disabled()
    page.evaluate("""() => window.lateEvents(new Response(JSON.stringify({
        events: [{id: 'stale-event', title: 'Stale event'}]
    }), {status: 200}))""")
    page.locator("#eventEditorStatus").get_by_text("Synthetic write was unconfirmed.").wait_for()
    assert page.evaluate("window.eventDates") == ["2026-12-03", "2026-12-04"]
    assert not chooser.get_by_role("option", name=re.compile("Stale event")).count()
    assert chooser.input_value() == ""
    chooser.select_option("0")
    assert page.locator("#eventEditorReview").is_enabled()


def test_failed_sources_do_not_block_other_connected_calendars(browser_page):
    page, _ = browser_page
    writes = []
    original = ("google", "7")
    other_google = ("google", "8")
    outlook = ("outlook", "7")
    unavailable = set()

    page.route("**/api/calendar/editor/accounts", lambda route: route.fulfill(json={
        "accounts": [{"id": "7", "name": "Personal", "provider": "google"},
                     {"id": "8", "name": "Family", "provider": "google"},
                     {"id": "7", "name": "School", "provider": "outlook"}]}))
    page.route("**/api/calendar/editor/calendars?*", lambda route: route.fulfill(json={
        "calendars": [{"id": "shared", "name": "Calendar"}]}))

    def events(route):
        query = route.request.post_data_json
        key = query["provider"], query["account"]
        if key in unavailable:
            return route.fulfill(json={})
        return route.fulfill(json={"events": [{
            "id": "shared-event", "version": "fresh-" + query["date"], "title": "Synthetic event",
            "start": {"dateTime": "2026-12-02T14:00:00-08:00"},
            "end": {"dateTime": "2026-12-02T15:00:00-08:00"},
            "series_id": "example-series",
            "event_url": "https://calendar.google.com/calendar/event?eid=synthetic"
        }]})

    def move(route):
        change = route.request.post_data_json
        writes.append(change)
        key = change["provider"], change["account"]
        if key != outlook and not any(
            (earlier["provider"], earlier["account"]) == key for earlier in writes[:-1]
        ):
            unavailable.add(key)
            return route.fulfill(status=502, json={"message": "Synthetic write was unconfirmed."})
        return route.fulfill(json={"saved": True})

    page.route("**/api/calendar/editor/events", events)
    page.route("**/api/calendar/editor/move", move)
    page.evaluate("""() => {
        document.getElementById('eventEditor').open = true;
        document.dispatchEvent(new CustomEvent('scheduler:choose-calendar-event', {
            detail: { day: '2026-12-02', startMinute: 840, endMinute: 900, label: 'Afternoon' }
        }));
    }""")
    chooser = page.locator("[name=event]")
    status = page.locator("#eventEditorStatus")
    review = page.locator("#eventEditorReview")
    save = page.locator("#eventEditorSave")

    def select_source(source):
        option = chooser.get_by_role("option", name=re.compile(re.escape(source)))
        chooser.select_option(label=option.inner_text())

    for source in ("Personal · Google Calendar", "Family · Google Calendar"):
        select_source(source)
        assert page.locator("#eventSeriesHandoff").is_visible()
        page.locator("#eventLonger").click()
        review.click()
        save.click()
        status.get_by_text("Synthetic write was unconfirmed. Refresh events before trying again.").wait_for()
        assert review.is_disabled()
        assert page.locator("#eventRepeatLoad").is_hidden()
        assert page.locator("#eventSeriesHandoff").is_hidden()

    select_source("Personal · Google Calendar")
    assert review.is_disabled()
    select_source("School · Outlook")
    page.locator("#eventLonger").click()
    review.click()
    save.click()
    status.get_by_text("Event updated.", exact=True).wait_for()
    assert "incomplete" in page.locator("#eventEditorSearchWarning").inner_text()
    assert chooser.get_by_role("option", name=re.compile("School · Outlook")).count() == 1
    assert [(change["provider"], change["account"]) for change in writes] == [original, other_google, outlook]

    # Browsing and switching dates keeps the failed source isolated. A successful
    # HTTP response without an event list cannot refresh it.
    page.locator("#agendaDate").fill("2026-12-03")
    page.locator("[name=account]").select_option("0")
    status.get_by_text("The calendar did not return an event list.", exact=True).wait_for()
    assert chooser.is_disabled()
    unavailable.remove(original)
    page.locator("#eventEditorRefresh").click()
    chooser.select_option("0")
    assert review.is_enabled()
    assert page.locator("#eventRepeatLoad").is_enabled()
    page.locator("#eventLonger").click()
    review.click()
    save.click()
    status.get_by_text("Event updated.", exact=True).wait_for()
    assert writes[-1]["version"] == "fresh-2026-12-03"
    assert (writes[-1]["provider"], writes[-1]["account"], writes[-1]["calendar"], writes[-1]["event"]) == (
        *original, "shared", "shared-event")


def test_unresolved_provider_time_cannot_be_reviewed_or_saved(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/events**", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"events": [{"id": "e", "version": "v",
            "title": "Example", "start": {}, "end": {}, "event_type": "default"}]})))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    assert "must be edited in its calendar" in page.locator("#eventEditorStatus").inner_text()
    assert page.locator("#eventEditorReview").is_disabled()
    assert page.locator("#eventLater").is_disabled()
    assert not calls


def test_series_repeat_is_reviewed_before_whole_series_write(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventRepeatLoad").click()
    page.locator("#eventRepeatFields").wait_for(state="visible")
    assert page.locator("#eventSeriesTimeUnavailable").is_visible()
    assert "ends after 12 occurrences" in page.locator("#eventRepeatCurrent").inner_text()
    assert "excluded dates" in page.locator("#eventRepeatCurrent").inner_text()
    page.locator("#eventRepeatInterval").fill("2")
    page.locator("#eventRepeatFrequency").select_option("monthly")
    page.locator("#eventRepeatReview").click()
    assert not calls
    assert "whole series" in page.locator("#eventRepeatPreview").inner_text()
    assert "Attendees may be notified" in page.locator("#eventRepeatPreview").inner_text()
    assert "series start date 2026-12-02" in page.locator("#eventRepeatPreview").inner_text()
    page.locator("#eventRepeatSave").click()
    page.locator("#eventEditorStatus").get_by_text("Repeat interval updated.").wait_for()
    assert calls[0]["interval"] == 2 and calls[0]["frequency"] == "monthly" and calls[0]["series_version"] == '"s1"' and calls[0]["confirm"] is True


@pytest.mark.parametrize('provider', ['google', 'outlook'])
def test_series_time_requires_review_and_confirm(browser_page, provider):
    page, calls = browser_page
    page.route('**/api/calendar/editor/accounts', lambda route: route.fulfill(
        content_type='application/json', body=json.dumps({'accounts': [{'id': '7', 'name': 'Example', 'provider': provider}]})))
    page.route('**/api/calendar/editor/series/preview', lambda route: route.fulfill(
        content_type='application/json', body=json.dumps({'series': {'version': 's1', 'frequency': 'weekly', 'interval': 1,
            'has_attendees': True, 'frequencies': ['weekly'], 'anchor_date': '2026-12-02',
            'time_edit': {'wall_time': '14:00', 'duration_minutes': 60, 'zone': 'America/Los_Angeles'}}})))
    page.locator('summary').click()
    page.locator('[name=account]').select_option('0')
    page.locator('[name=calendar]').select_option('primary')
    page.locator('[name=event]').select_option('0')
    page.locator('#eventRepeatLoad').click()
    page.locator('#eventSeriesTimeFields').wait_for(state='visible')
    page.locator('#eventSeriesStart').fill('10:30')
    page.locator('#eventSeriesDuration').fill('45')
    page.locator('#eventSeriesTimeReview').click()
    assert not calls
    assert 'whole series' in page.locator('#eventSeriesTimePreview').inner_text()
    assert 'Attendees may be notified' in page.locator('#eventSeriesTimePreview').inner_text()
    page.locator('#eventSeriesDuration').fill('30')
    assert page.locator('#eventSeriesTimeSave').is_hidden()
    page.locator('#eventSeriesTimeReview').click()
    page.locator('#eventSeriesTimeSave').click()
    page.locator('#eventEditorStatus').get_by_text('Series time updated.').wait_for()
    assert calls == [{'provider': provider, 'account': '7', 'calendar': 'primary', 'event': 'example',
                      'version': '"v1"', 'tz': 'America/Los_Angeles', 'series_version': 's1',
                      'wall_time': '10:30', 'duration_minutes': 30, 'confirm': True}]


@pytest.mark.parametrize('bounded', [False, True])
def test_review_reanchoring_weekly_series_before_provider_write(browser_page, bounded):
    page, calls = browser_page
    page.route('**/api/calendar/editor/series/preview', lambda route: route.fulfill(json={'series': {
        'version': 's1', 'frequency': 'weekly', 'interval': 2, 'has_attendees': True,
        'frequencies': ['weekly'], 'anchor_date': '2026-12-02',
        'time_edit': {'wall_time': '14:00', 'duration_minutes': 60, 'zone': 'America/Los_Angeles',
                      'min_start_date': '2026-12-02',
                      **({'max_start_date': '2026-12-04'} if bounded else {})}}}))
    page.locator('summary').click()
    page.locator('[name=event]').select_option('0')
    page.get_by_role('button', name='Edit recurring series').click()
    first = page.locator('#eventSeriesTimeFields').get_by_label('First date')
    first.wait_for(state='visible')
    assert first.input_value() == '2026-12-02'
    first.fill('2026-12-01')
    page.locator('#eventSeriesTimeReview').click()
    assert page.locator('#eventSeriesTimeSave').is_hidden()
    assert 'on or after 2026-12-02' in page.locator('#eventEditorStatus').inner_text()
    if bounded:
        assert first.get_attribute('max') == '2026-12-04'
        first.fill('2026-12-05')
        page.locator('#eventSeriesTimeReview').click()
        assert page.locator('#eventSeriesTimeSave').is_hidden()
        assert 'on or before 2026-12-04' in page.locator('#eventEditorStatus').inner_text()
    first.fill('2026-12-03')
    page.locator('#eventSeriesTimeReview').click()
    preview = page.locator('#eventSeriesTimePreview').inner_text()
    assert 'from 2026-12-02 to 2026-12-03' in preview
    assert 'from Wednesday to Thursday' in preview
    expected_scope = 'Occurrences can still start through 2026-12-04' if bounded else 'Upcoming occurrences will move'
    assert expected_scope in preview
    assert 'Attendees may be notified' in preview
    assert not calls
    first.fill('2026-12-04')
    assert page.locator('#eventSeriesTimeSave').is_hidden()
    page.locator('#eventSeriesTimeReview').click()
    page.locator('#eventSeriesTimeSave').click()
    page.locator('#eventEditorStatus').get_by_text('Series time updated.').wait_for()
    assert calls == [{'provider': 'google', 'account': '7', 'calendar': 'primary', 'event': 'example',
                      'version': '"v1"', 'tz': 'America/Los_Angeles', 'series_version': 's1',
                      'wall_time': '14:00', 'duration_minutes': 60, 'start_date': '2026-12-04', 'confirm': True}]


def test_unconfirmed_series_time_requires_refresh(browser_page):
    page, calls = browser_page
    page.route('**/api/calendar/editor/series/preview', lambda route: route.fulfill(
        content_type='application/json', body=json.dumps({'series': {'version': 's1', 'frequency': 'weekly', 'interval': 1,
            'has_attendees': False, 'frequencies': ['weekly'], 'anchor_date': '2026-12-02',
            'time_edit': {'wall_time': '14:00', 'duration_minutes': 60, 'zone': 'America/Los_Angeles'}}})))
    page.route('**/api/calendar/editor/series/time', lambda route: route.fulfill(
        status=502, content_type='application/json', body=json.dumps({'message': 'Calendar did not confirm the change.'})))
    page.locator('summary').click()
    page.locator('[name=account]').select_option('0')
    page.locator('[name=calendar]').select_option('primary')
    page.locator('[name=event]').select_option('0')
    page.locator('#eventRepeatLoad').click()
    page.locator('#eventSeriesTimeFields').wait_for(state='visible')
    page.locator('#eventSeriesTimeReview').click()
    page.locator('#eventSeriesTimeSave').click()
    page.locator('#eventEditorStatus').get_by_text('Refresh events before trying again.').wait_for()
    assert page.locator('#eventSeriesTimeSave').is_hidden()
    assert page.locator('#eventEditorReview').is_disabled()
    assert not calls


@pytest.mark.parametrize('provider', ['google', 'outlook'])
@pytest.mark.parametrize('move_first_date', [False, True])
def test_all_day_series_length_requires_review_and_keeps_selected_identity(browser_page, provider, move_first_date):
    page, calls = browser_page
    page.route('**/api/calendar/editor/accounts', lambda route: route.fulfill(json={
        'accounts': [{'id': '7', 'name': 'Example', 'provider': provider}]}))
    page.route('**/api/calendar/editor/events', lambda route: route.fulfill(json={
        'events': [{'id': 'occurrence', 'version': 'v1', 'title': 'Conference', 'all_day': True,
                    'start': {'date': '2026-12-02'}, 'end': {'date': '2026-12-04'},
                    'series_id': 'series', 'event_type': 'occurrence'}]}))
    page.route('**/api/calendar/editor/series/preview', lambda route: route.fulfill(json={
        'series': {'version': 's1', 'frequency': 'weekly', 'interval': 1,
                   'has_attendees': True, 'frequencies': ['weekly'], 'anchor_date': '2026-12-02',
                   'day_edit': {'duration_days': 2, **({'min_start_date': '2026-12-02',
                                                       'max_start_date': '2026-12-05'} if move_first_date else {})}}}))
    page.locator('summary').click()
    page.locator('[name=event]').select_option('0')
    page.locator('#eventRepeatLoad').click()
    page.locator('#eventSeriesDayFields').wait_for(state='visible')
    assert page.locator('#eventSeriesDays').input_value() == '2'
    first_date = page.locator('#eventSeriesAllDayDate')
    if move_first_date:
        assert first_date.input_value() == '2026-12-02'
        assert first_date.get_attribute('max') == '2026-12-05'
        assert page.get_by_role('button', name='Review series dates').is_visible()
        first_date.fill('2026-12-06')
        page.locator('#eventSeriesDaysReview').click()
        assert page.locator('#eventSeriesDaysSave').is_hidden()
        assert 'on or before 2026-12-05' in page.locator('#eventEditorStatus').inner_text()
        first_date.fill('2026-12-01')
        page.locator('#eventSeriesDaysReview').click()
        assert page.locator('#eventSeriesDaysSave').is_hidden()
        assert 'on or after 2026-12-02' in page.locator('#eventEditorStatus').inner_text()
        first_date.fill('2026-12-04')
    else:
        assert first_date.is_hidden()
    page.locator('#eventSeriesDays').fill('3')
    page.locator('#eventSeriesDaysReview').click()
    assert 'whole all-day series 3 days' in page.locator('#eventSeriesDaysPreview').inner_text()
    if move_first_date:
        preview = page.locator('#eventSeriesDaysPreview').inner_text()
        assert 'from 2026-12-02 to 2026-12-04' in preview
        assert 'Wednesday to Friday' in preview
        assert 'Occurrences can still start through 2026-12-05' in preview
        first_date.fill('2026-12-05')
        assert page.locator('#eventSeriesDaysSave').is_hidden()
    assert not calls
    page.locator('#eventSeriesDays').fill('4')
    assert page.locator('#eventSeriesDaysSave').is_hidden()
    page.locator('#eventSeriesDaysReview').click()
    page.locator('#eventSeriesDaysSave').click()
    status = 'All-day series updated.' if move_first_date else 'Series length updated.'
    page.locator('#eventEditorStatus').get_by_text(status).wait_for()
    assert len(calls) == 1
    assert calls[0]['provider'] == provider and calls[0]['event'] == 'occurrence'
    assert calls[0]['version'] == 'v1' and calls[0]['series_version'] == 's1'
    assert calls[0]['duration_days'] == 4 and calls[0]['confirm'] is True
    if move_first_date:
        assert calls[0]['start_date'] == '2026-12-05'
    else:
        assert 'start_date' not in calls[0]


def test_unconfirmed_all_day_series_write_requires_refresh(browser_page):
    page, calls = browser_page
    page.route('**/api/calendar/editor/events', lambda route: route.fulfill(json={
        'events': [{'id': 'occurrence', 'version': 'v1', 'title': 'Conference', 'all_day': True,
                    'start': {'date': '2026-12-02'}, 'end': {'date': '2026-12-04'},
                    'series_id': 'series', 'event_type': 'default'}]}))
    page.route('**/api/calendar/editor/series/preview', lambda route: route.fulfill(json={
        'series': {'version': 's1', 'frequency': 'weekly', 'interval': 1,
                   'has_attendees': False, 'frequencies': ['weekly'], 'anchor_date': '2026-12-02',
                   'day_edit': {'duration_days': 2}}}))
    page.route('**/api/calendar/editor/series/days', lambda route: route.fulfill(
        status=502, json={'message': 'Calendar did not confirm the change.'}))
    page.locator('summary').click()
    page.locator('[name=event]').select_option('0')
    page.locator('#eventRepeatLoad').click()
    page.locator('#eventSeriesDaysReview').click()
    page.locator('#eventSeriesDaysSave').click()
    page.locator('#eventEditorStatus').get_by_text('Refresh events before trying again.').wait_for()
    assert page.locator('#eventSeriesDaysSave').is_hidden()
    assert page.locator('#eventEditorReview').is_disabled()
    assert not calls


@pytest.mark.parametrize('provider', ['google', 'outlook'])
def test_all_day_dates_are_reviewed_and_sent_with_exclusive_end(browser_page, provider):
    page, calls = browser_page
    page.route('**/api/calendar/editor/accounts', lambda route: route.fulfill(
        content_type='application/json', body=json.dumps({'accounts': [{'id': '7', 'name': 'Example', 'provider': provider}]})))
    page.route("**/api/calendar/editor/events**", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"events": [{"id": "all-day", "version": '"v1"',
            "title": "Trip", "start": {"date": "2026-12-02"}, "end": {"date": "2026-12-04"},
            "all_day": True, "event_type": "default"}]})))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    assert page.locator("[name=lastDay]").input_value() == "2026-12-03"
    page.add_style_tag(path=str(ROOT / "static/css/scheduler-agenda.css"))
    assert page.locator("#eventLength").is_hidden()
    assert page.locator("#eventLength").is_disabled()
    page.locator("#eventMoveWeekday").select_option("1")
    assert page.locator("[name=firstDay]").input_value() == "2026-12-07"
    assert page.locator("[name=lastDay]").input_value() == "2026-12-08"
    page.locator("#eventEditorReview").click()
    page.locator("#eventMoveWeekday").select_option("3")
    assert page.locator("#eventEditorSave").is_hidden()
    page.locator("#eventMoveWeekday").select_option("-7")
    assert page.locator("[name=firstDay]").input_value() == "2026-12-02"
    assert page.locator("[name=lastDay]").input_value() == "2026-12-03"
    assert not calls
    assert page.locator("#eventShorter").inner_text() == '1 day shorter'
    assert page.locator("#eventLonger").inner_text() == '1 day longer'
    assert page.locator("#eventMoveEarlier").is_hidden()
    assert page.locator("#eventMoveLater").is_hidden()
    assert page.locator("#eventNextOpening").is_hidden()
    page.locator("#eventEditorReview").click()
    page.locator("#eventShorter").click()
    assert page.locator("#eventEditorSave").is_hidden()
    assert not calls
    assert page.locator("[name=lastDay]").input_value() == "2026-12-02"
    page.locator("#eventShorter").click()
    assert page.locator("[name=lastDay]").input_value() == "2026-12-02"
    assert 'at least one day' in page.locator("#eventEditorStatus").inner_text()
    page.locator("#eventLonger").click()
    assert page.locator("[name=lastDay]").input_value() == "2026-12-03"
    page.locator("[name=firstDay]").fill("2026-12-06")
    assert page.locator("[name=lastDay]").input_value() == "2026-12-07"
    page.locator("[name=firstDay]").fill("2026-12-02")
    page.locator("#eventLater").click()
    assert page.locator("[name=firstDay]").input_value() == "2026-12-03"
    assert page.locator("[name=lastDay]").input_value() == "2026-12-04"
    page.locator("#eventEarlier").click()
    page.locator("[name=lastDay]").fill("2026-12-02")
    page.locator("#eventEditorReview").click()
    assert page.locator("#eventEditorCurrentTime").inner_text() == "All day, 2026-12-02 through 2026-12-03"
    assert page.locator("#eventEditorProposedTime").inner_text() == "All day, 2026-12-02"
    assert not calls
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert calls[0]["provider"] == provider and calls[0]["all_day"] is True and calls[0]["start"] == "2026-12-02" and calls[0]["end"] == "2026-12-03"


def test_starting_recurrence_discloses_no_end_before_write(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/events**", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"events": [{"id": "single", "version": '"v1"',
            "title": "Practice", "start": {"dateTime": "2026-12-02T14:00:00-08:00"},
            "end": {"dateTime": "2026-12-02T15:00:00-08:00"}, "event_type": "default"}]})))
    page.route("**/api/calendar/editor/series/preview", lambda route: route.fulfill(
        content_type="application/json", body=json.dumps({"series": {"version": '"v1"', "frequency": "none", "interval": 1,
            "has_attendees": False, "frequencies": ["daily", "weekly", "monthly", "yearly"],
            "anchor_date": "2026-12-02", "is_new": True, "recurrence_zone": "America/Los_Angeles"}})))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventRepeatLoad").click()
    page.locator("#eventRepeatFrequency").select_option("weekly")
    page.locator("#eventRepeatReview").click()
    assert "no end date" in page.locator("#eventRepeatPreview").inner_text()
    assert not calls
    page.locator("#eventRepeatSave").click()
    page.locator("#eventEditorStatus").get_by_text("Repeating series created.").wait_for()
    assert calls[0]["frequency"] == "weekly" and calls[0]["tz"] == "America/Los_Angeles"


def test_series_end_date_is_reviewed_before_a_write(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventRepeatLoad").click()
    page.locator("#eventRepeatEndMode").select_option("on")
    page.locator("#eventRepeatEndDate").fill("2026-12-31")
    page.locator("#eventRepeatReview").click()
    assert "Later occurrences may disappear" in page.locator("#eventRepeatPreview").inner_text()
    assert "Replacing the existing end rule can also add occurrences" in page.locator("#eventRepeatPreview").inner_text()
    assert not calls
    page.locator("#eventRepeatSave").click()
    page.locator("#eventEditorStatus").get_by_text("Repeat interval updated.").wait_for()
    assert calls[0]["end_date"] == "2026-12-31"


def test_removing_series_end_is_reviewed_before_a_write(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventRepeatLoad").click()
    page.locator("#eventRepeatEndMode").select_option("never")
    page.locator("#eventRepeatReview").click()
    assert "continue indefinitely" in page.locator("#eventRepeatPreview").inner_text()
    assert not calls
    page.locator("#eventRepeatSave").click()
    page.locator("#eventEditorStatus").get_by_text("Repeat interval updated.").wait_for()
    assert calls[0]["remove_end"] is True


def test_series_repeat_modification_updates_calls(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/series/preview", lambda route: route.fulfill(
        content_type="application/json",
        body=json.dumps({
            "series": {
                "version": "s1",
                "frequency": "weekly",
                "interval": 1,
                "has_attendees": False,
                "frequencies": ["weekly"],
                "anchor_date": "2026-12-02",
                "weekly_days": ["monday", "wednesday"]
            }
        })
    ))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventRepeatLoad").click()
    page.locator("#eventRepeatWeekdays").wait_for(state="visible")
    page.locator("#eventRepeatWeekdays input[value=monday]").uncheck()
    page.locator("#eventRepeatWeekdays input[value=friday]").check()
    page.locator("#eventRepeatReview").click()
    assert "Friday" in page.locator("#eventRepeatPreview").inner_text()
    assert len(calls) == 0
    page.locator("#eventRepeatSave").click()
    page.wait_for_selector("text=Repeat interval updated")
    assert calls[0]["weekdays"] == ["wednesday", "friday"]


def test_series_preview_empty_weekdays_shows_error(browser_page):
    page, calls = browser_page
    page.route("**/api/calendar/editor/series/preview", lambda route: route.fulfill(
        content_type="application/json",
        body=json.dumps({
            "series": {
                "version": "s1",
                "frequency": "weekly",
                "interval": 1,
                "has_attendees": False,
                "frequencies": ["weekly"],
                "anchor_date": "2026-12-02",
                "weekly_days": ["monday", "wednesday"]
            }
        })
    ))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventRepeatLoad").click()
    page.wait_for_selector("#eventRepeatWeekdays")
    page.locator("#eventRepeatWeekdays input[value=monday]").uncheck()
    page.locator("#eventRepeatWeekdays input[value=wednesday]").uncheck()
    page.locator("#eventRepeatReview").click()
    assert "Choose at least one weekday" in page.locator("#eventEditorStatus").inner_text()
    assert len(calls) == 0
    assert page.locator("#eventRepeatSave").is_hidden()


@pytest.mark.parametrize('provider,allowed', [('google', False), ('outlook', True)])
def test_new_weekly_pattern_excluding_anchor_is_handled_per_provider(browser_page, provider, allowed):
    page, calls = browser_page
    page.route('**/api/calendar/editor/accounts', lambda route: route.fulfill(json={
        'accounts': [{'id': '7', 'name': 'Example', 'provider': provider}]}))
    page.route('**/api/calendar/editor/series/preview', lambda route: route.fulfill(json={
        'series': {'version': 's1', 'frequency': 'none', 'interval': 1, 'is_new': True,
                   'has_attendees': False, 'frequencies': ['daily', 'weekly'],
                   'anchor_date': '2026-12-02', 'weekly_days': ['wednesday']}}))
    page.locator('summary').click()
    page.locator('[name=event]').select_option('0')
    page.locator('#eventRepeatLoad').click()
    page.locator('#eventRepeatFrequency').select_option('weekly')
    page.locator('#eventRepeatWeekdays input[value=wednesday]').uncheck()
    page.locator('#eventRepeatWeekdays input[value=friday]').check()
    page.locator('#eventRepeatReview').click()
    if allowed:
        assert page.locator('#eventRepeatSave').is_visible()
    else:
        assert page.locator('#eventRepeatSave').is_hidden()
        assert 'series start weekday (wednesday)' in page.locator('#eventEditorStatus').inner_text()
    assert not calls


def test_outlook_exception_guard_is_explained_without_exposing_a_write(browser_page):
    page, calls = browser_page
    page.route('**/api/calendar/editor/accounts', lambda route: route.fulfill(json={
        'accounts': [{'id': '7', 'name': 'Example', 'provider': 'outlook'}]}))
    page.route('**/api/calendar/editor/series/preview', lambda route: route.fulfill(status=422, json={
        'message': 'This series has changed or cancelled occurrences. Edit the series in Outlook.'}))
    page.locator('summary').click()
    page.locator('[name=event]').select_option('0')
    page.locator('#eventRepeatLoad').click()
    page.locator('#eventEditorStatus').get_by_text('Edit the series in Outlook.').wait_for()
    assert page.locator('#eventRepeatFields').is_hidden()
    assert not calls


def test_repeat_count_review(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventRepeatLoad").click()
    page.locator("#eventRepeatEndMode").wait_for(state="visible")
    page.locator("#eventRepeatEndMode").select_option("count")
    page.locator("#eventRepeatEndCount").fill("5")
    page.locator("#eventRepeatReview").click()
    preview_text = page.locator("#eventRepeatPreview").inner_text()
    assert "after 5 occurrences" in preview_text
    assert "Excluded dates" in preview_text
    assert not calls
    page.locator("#eventRepeatSave").click()
    page.locator("#eventEditorStatus").get_by_text("Repeat interval updated.").wait_for()
    assert calls[0]["occurrence_count"] == 5


def test_quick_lengthen_requires_review(browser_page):
    page, calls = browser_page
    page.locator('summary').click()
    page.locator('[name=account]').nth(0).select_option(value="0")
    page.locator('[name=calendar]').select_option(value="primary")
    page.locator('[name=event]').nth(0).select_option(value="0")
    page.locator('#eventEditorReview').click()
    page.locator('#eventLonger').click()
    assert page.locator('[name=start]').input_value() == '2026-12-02T14:00'
    assert page.locator('[name=end]').input_value() == '2026-12-02T15:15'
    assert page.locator('#eventEditorSave').is_hidden()
    assert len(calls) == 0
    page.locator('#eventEditorReview').click()
    page.locator('#eventEditorSave').click()
    page.locator('#eventEditorStatus').get_by_text('Event updated.').wait_for()
    assert calls[0]['end'] == '2026-12-02T15:15:00-08:00'


def test_quick_minute_shifts_require_review(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    assert page.locator("#eventShorter").inner_text() == '15 minutes shorter'
    assert page.locator("#eventLonger").inner_text() == '15 minutes longer'
    page.locator("#eventEditorReview").click()
    page.locator("#eventMoveEarlier").click()
    assert page.locator("[name=start]").input_value() == "2026-12-02T13:45"
    assert page.locator("[name=end]").input_value() == "2026-12-02T14:45"
    assert page.locator("#eventEditorSave").is_hidden()
    page.locator("#eventMoveLater").click()
    page.locator("#eventMoveLater").click()
    page.locator("#eventShorter").click()
    assert page.locator("[name=start]").input_value() == "2026-12-02T14:15"
    assert page.locator("[name=end]").input_value() == "2026-12-02T15:00"
    assert not calls
    page.locator("#eventEditorReview").click()
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert calls[0]["start"] == "2026-12-02T14:15:00-08:00"
    assert calls[0]["end"] == "2026-12-02T15:00:00-08:00"


def test_quick_move_later_then_earlier_shifts_endpoints(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=start]").fill("2026-12-31T23:50")
    page.locator("[name=end]").fill("2027-01-01T00:35")
    page.locator("#eventMoveLater").click()
    assert page.locator("[name=start]").input_value() == "2027-01-01T00:05"
    assert page.locator("[name=end]").input_value() == "2027-01-01T00:50"
    page.locator("#eventMoveEarlier").click()
    assert page.locator("[name=start]").input_value() == "2026-12-31T23:50"
    assert page.locator("[name=end]").input_value() == "2027-01-01T00:35"
    assert not calls


def test_quick_move_rejects_ambiguous_dst_time_in_la(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")
    page.locator("[name=start]").fill("2026-11-01T00:50")
    page.locator("[name=end]").fill("2026-11-01T02:45")
    page.locator("#eventLength").select_option("25")
    assert "occurs twice" in page.locator("#eventEditorStatus").inner_text()
    assert page.locator("[name=end]").input_value() == "2026-11-01T02:45"
    assert page.locator("#eventLength").input_value() == ""
    page.locator("#eventMoveLater").click()
    assert "occurs twice" in page.locator("#eventEditorStatus").inner_text()
    assert page.locator("[name=start]").input_value() == "2026-11-01T00:50"
    assert page.locator("[name=end]").input_value() == "2026-11-01T02:45"
    assert not calls


@pytest.mark.parametrize('provider', ['google', 'outlook'])
def test_event_duration_change(browser_page, provider):
    page, calls = browser_page
    page.route('**/api/calendar/editor/accounts', lambda route: route.fulfill(
        json={'accounts': [{'id': '7', 'name': 'Example', 'provider': provider}]}))
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")

    page.add_style_tag(path=str(ROOT / "static/css/scheduler-agenda.css"))
    page.set_viewport_size({"width": 375, "height": 760})
    assert page.locator("#eventLength").is_visible()
    assert page.locator("[name=firstDay]").is_hidden()
    assert page.locator("#eventLength").input_value() == "60"

    page.locator("#eventLength").select_option("25")
    page.locator("#eventEditorReview").click()

    assert page.locator("[name=end]").input_value() == "2026-12-02T14:25"

    page.locator("#eventLength").select_option("10")
    assert page.locator("#eventEditorSave").is_hidden()
    assert len(calls) == 0

    page.locator("#eventEditorReview").click()
    page.locator("#eventEditorSave").click()

    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert len(calls) == 1
    assert calls[0]['provider'] == provider
    assert calls[0]['event'] == 'example'
    assert calls[0]['start'] == '2026-12-02T14:00:00-08:00'
    assert calls[0]['end'] == '2026-12-02T14:10:00-08:00'


def test_event_shorter_duration(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")

    page.locator("[name=end]").fill("2026-12-02T14:37")

    assert page.locator("#eventLength").input_value() == ""
    assert "37" in page.locator("#eventLength option:checked").text_content()

    page.locator("#eventShorter").click()

    assert "22" in page.locator("#eventLength option:checked").text_content()


def test_weekday_move_preserves_elapsed_length_across_spring_forward(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")

    page.locator("[name=start]").fill("2026-03-07T01:30")
    page.locator("[name=end]").fill("2026-03-07T03:30")
    page.locator("#eventMoveWeekday").select_option("0")

    assert page.locator("[name=start]").input_value() == "2026-03-08T01:30"
    assert page.locator("[name=end]").input_value() == "2026-03-08T04:30"

    assert page.locator("#eventMoveWeekday").input_value() == ""

    page.locator("#eventMoveWeekday").select_option("0")
    assert page.locator("[name=start]").input_value() == "2026-03-15T01:30"
    assert page.locator("[name=end]").input_value() == "2026-03-15T03:30"

    page.locator("#eventMoveWeekday").select_option("-7")
    assert page.locator("[name=start]").input_value() == "2026-03-08T01:30"
    assert page.locator("[name=end]").input_value() == "2026-03-08T04:30"
    assert len(calls) == 0

def test_weekday_move_rejects_nonexistent_start_without_changing_draft(browser_page):
    page, calls = browser_page
    page.locator("summary").click()
    page.locator("[name=account]").select_option("0")
    page.locator("[name=calendar]").select_option("primary")
    page.locator("[name=event]").select_option("0")

    page.locator("[name=start]").fill("2026-03-07T02:30")
    page.locator("[name=end]").fill("2026-03-07T03:30")
    page.locator("#eventMoveWeekday").select_option("0")

    assert page.locator("[name=start]").input_value() == "2026-03-07T02:30"
    assert page.locator("[name=end]").input_value() == "2026-03-07T03:30"
    assert len(calls) == 0

@pytest.mark.parametrize("override", [
    {}, {"calendar_unavailable": True}, {"calendar_timezone_label": "America/New_York"},
    {"opening": None}, {"opening": {"start": "15:30", "end": "16:30"}},
    {"opening": {"start": "13:30", "end": "14:15"}}, {"date": "2026-12-03"},
])
def test_later_opening_preserves_draft_duration_and_requires_confirmation(browser_page, override):
    page, calls = browser_page
    queries = []

    def availability(route):
        queries.append(parse_qs(urlsplit(route.request.url).query))
        route.fulfill(json={
            "date": "2026-12-02", "calendar_unavailable": False,
            "calendar_timezone_label": "America/Los_Angeles",
            "opening": {"start": "15:30", "end": "16:15"}, **override,
        })

    page.route("**/api/scheduler/calendar?*", availability)
    page.locator("summary").click()
    page.locator("[name=event]").select_option("0")
    page.locator("#eventShorter").click()
    page.locator("#eventEditorReview").click()
    page.locator("#eventNextOpening").click()
    page.wait_for_function("!document.querySelector('#eventNextOpening').disabled")
    assert queries == [{"after_minute": ["840"], "duration": ["45"],
                        "date": ["2026-12-02"], "tz": ["America/Los_Angeles"]}]
    assert page.locator("#eventEditorSave").is_hidden()
    assert not calls
    if override:
        assert page.locator("[name=start]").input_value() == "2026-12-02T14:00"
        assert page.locator("[name=end]").input_value() == "2026-12-02T14:45"
        return
    assert page.locator("[name=start]").input_value() == "2026-12-02T15:30"
    assert page.locator("[name=end]").input_value() == "2026-12-02T16:15"
    page.locator("#eventEditorReview").click()
    assert not calls
    page.locator("#eventEditorSave").click()
    page.locator("#eventEditorStatus").get_by_text("Event updated.").wait_for()
    assert calls[0]["start"] == "2026-12-02T15:30:00-08:00"
    assert calls[0]["end"] == "2026-12-02T16:15:00-08:00"


def test_late_opening_response_cannot_replace_a_new_selection(browser_page):
    page, calls = browser_page
    pending = []
    page.route("**/api/scheduler/calendar?*", lambda route: pending.append(route))
    page.locator("summary").click()
    page.locator("[name=event]").select_option("0")
    with page.expect_request("**/api/scheduler/calendar?*"):
        page.locator("#eventNextOpening").click()
    page.locator("#agendaDate").fill("2026-12-03")
    page.locator("#agendaDate").dispatch_event("change")
    page.locator("[name=event]").select_option("0")
    page.locator("#eventMoveLater").click()
    with page.expect_response("**/api/scheduler/calendar?*"):
        pending[0].fulfill(json={
            "date": "2026-12-02", "calendar_unavailable": False,
            "calendar_timezone_label": "America/Los_Angeles",
            "opening": {"start": "17:00", "end": "18:00"},
        })
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    assert page.locator("[name=start]").input_value() == "2026-12-02T14:15"
    assert page.locator("[name=end]").input_value() == "2026-12-02T15:15"
    assert not calls


@pytest.mark.parametrize("endpoint, label", [
    ("accounts", "Retry accounts"),
    ("calendars", "Retry calendars"),
    ("events", "Refresh events"),
])
def test_retry_button_behavior(browser_page, endpoint, label):
    page, calls = browser_page
    page.route(f"**/api/calendar/editor/{endpoint}*",
               lambda route: route.fulfill(status=502, json={"message": "Retry me"}), times=1)
    page.locator("summary").click()
    page.locator("#eventEditorStatus").get_by_text("Retry me").wait_for()
    retry_button = page.locator("#eventEditorRefresh")
    assert retry_button.is_enabled()
    assert retry_button.inner_text() == label
    assert "Loading" not in page.locator("#eventEditorForm").inner_text()
    retry_button.click()
    page.wait_for_function("document.querySelector('[name=event]').options.length === 2")
    assert page.locator("[name=event]").input_value() == ""
    assert retry_button.inner_text() == "Refresh events"
    assert not calls
