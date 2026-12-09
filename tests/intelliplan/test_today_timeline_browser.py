"""Synthetic browser checks for the reviewed study move."""

import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.sync_api import sync_playwright

SOURCE = Path(__file__).resolve().parents[2] / "static/js/today_timeline.js"
HTML = """<section id="tlCard" hidden><div id="tlRotation"></div><div id="tlStatus"></div>
<div id="tlEmpty"></div><div id="tlScroll"><div id="tlGrid"></div></div>
<div id="tlConfirm" hidden><p id="tlConfirmMsg"></p><button id="tlConfirmYes">Move it</button>
<button id="tlConfirmNo">Cancel</button></div><p id="tlNext"></p></section>"""


@pytest.mark.parametrize("outcome", ["saved", "changed", "network"])
def test_study_move_sends_the_exact_review_and_reports_the_result(outcome):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        requests = []
        reviewed = {}

        def route(handler):
            req = handler.request
            parsed = urlsplit(req.url)
            if parsed.path == "/":
                return handler.fulfill(content_type="text/html", body=HTML)
            if parsed.path == "/api/today/timeline":
                day = parse_qs(parsed.query)["date"][0]
                return handler.fulfill(json={"status": "ok", "date": day, "range": {"start": 300, "end": 1440},
                    "items": [{"id": "b1", "kind": "study", "title": "Practice", "label": "4:00 PM – 5:00 PM",
                               "start_minute": 960, "end_minute": 1020, "movable": True}], "school_day": True})
            if parsed.path == "/api/today/timeline/move":
                body = json.loads(req.post_data)
                requests.append(body)
                if body["preview"]:
                    reviewed.update({"block_id": body["block_id"], "date": body["date"],
                                     "details": {"start": body["start"], "warnings": []}})
                    return handler.fulfill(json={"status": "ok", "allowed": True,
                                                  "summary": "Practice moves to 4:15 PM.", "reviewed": reviewed})
                if outcome == "network":
                    return handler.abort()
                if outcome == "changed":
                    return handler.fulfill(status=409, json={"message": "The plan or calendar availability changed. Refresh the page and review the move again."})
                return handler.fulfill(json={"status": "ok", "saved": True, "timeline": {
                    "date": body["date"], "range": {"start": 300, "end": 1440}, "items": [], "school_day": True}})
            return handler.abort()

        page.route("**/*", route)
        page.goto("https://fixture.test/")
        page.add_script_tag(content=SOURCE.read_text(encoding="utf-8"))
        block = page.locator(".tl-item")
        block.focus()
        block.press("ArrowDown")
        block.press("Enter")
        page.locator("#tlConfirmYes").click()
        if outcome == "changed":
            page.get_by_text("The plan or calendar availability changed. Refresh the page and review the move again.").wait_for()
        elif outcome == "network":
            page.get_by_text("Couldn\'t confirm whether the move was saved. Refresh your plan before trying again.").wait_for()
        else:
            page.get_by_text("Moved Practice to 4:15 PM.").wait_for()
        assert len(requests) == 2
        assert requests[1]["reviewed"] == reviewed
        assert requests[1]["start"] == requests[0]["start"] == "16:15"
        browser.close()
