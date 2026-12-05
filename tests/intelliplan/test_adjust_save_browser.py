"""The follow-through sheet must not adopt an unconfirmed plan."""

import json
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright


@pytest.mark.parametrize("failure", ["unconfirmed", "old_server", "network"])
def test_failed_adjustment_keeps_plan_and_requires_refresh(failure):
    source = Path(__file__).resolve().parents[2] / "static/js/followthrough.js"
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        writes = []

        def respond(route):
            url = route.request.url
            if url == "https://fixture.test/":
                return route.fulfill(content_type="text/html", body="""<main data-ft-mount></main><script>
                  var _lastScheduleData = {schedule:[{date:'2026-12-02',blocks:[]}], marker:'original'};
                  var _progressSyncEnabled = true;</script>""")
            if "/api/schedule/forecast" in url:
                return route.fulfill(json={"status": "ok", "risk": {"tasks": []}})
            if "/api/schedule/adjust" in url:
                body = json.loads(route.request.post_data)
                if body.get("preview"):
                    return route.fulfill(json={"status": "ok", "headline": "Review plan", "changes": [], "preview_token": "a" * 64})
                writes.append(body)
                if failure == "network":
                    return route.abort()
                if failure == "old_server":
                    return route.fulfill(json={"status": "ok", "saved": False,
                                               "data": {"schedule": [], "marker": "unsaved"}})
                return route.fulfill(status=503, json={"status": "error", "error_code": "save_unconfirmed",
                    "message": "Could not confirm the plan was saved. Refresh your plan before trying again."})
            return route.abort()

        page.route("**/*", respond)
        page.goto("https://fixture.test/")
        page.add_script_tag(content=source.read_text(encoding="utf-8"))
        page.evaluate("FT.open('skip_day', {})")
        apply_button = page.locator("#ftOverlay .ft-apply")
        apply_button.wait_for(state="visible")
        page.wait_for_function("!document.querySelector('#ftOverlay .ft-apply').disabled")
        apply_button.click()
        page.get_by_text("Could not confirm the plan was saved. Refresh your plan before trying again.").wait_for()
        assert apply_button.is_disabled()
        assert page.evaluate("_lastScheduleData.marker") == "original"
        assert len(writes) == 1
        page.locator("#ftOverlay .ft-cancel").click()
        page.evaluate("FT.open('skip_day', {})")
        assert apply_button.is_disabled()
        assert "Refresh your plan" in page.locator("#ftResult").inner_text()
        assert len(writes) == 1
        browser.close()


def test_preview_change_requires_review():
    source = Path(__file__).resolve().parents[2] / "static/js/followthrough.js"
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        writes = []

        def respond(route):
            url = route.request.url
            if url == "https://fixture.test/":
                return route.fulfill(content_type="text/html", body="""<main data-ft-mount></main><script>
                  var _lastScheduleData = {schedule:[{date:'2026-12-02',blocks:[]}], marker:'original'};
                  var _progressSyncEnabled = true;</script>""")
            if "/api/schedule/forecast" in url:
                return route.fulfill(json={"status": "ok", "risk": {"tasks": []}})
            if "/api/schedule/adjust" in url:
                body = json.loads(route.request.post_data)
                if body.get("preview"):
                    return route.fulfill(json={"status": "ok", "headline": "Review plan", "changes": [], "preview_token": "a" * 64})
                writes.append(body)
                return route.fulfill(status=409, json={"status": "error", "error_code": "preview_changed", "message": "changed"})
            return route.abort()

        page.route("**/*", respond)
        page.goto("https://fixture.test/")
        page.add_script_tag(content=source.read_text(encoding="utf-8"))
        page.evaluate("FT.open('skip_day', {})")
        apply_button = page.locator("#ftOverlay .ft-apply")
        apply_button.wait_for(state="visible")
        page.wait_for_function("!document.querySelector('#ftOverlay .ft-apply').disabled")
        apply_button.click()
        page.get_by_text("Close and reopen", exact=False).wait_for()
        assert apply_button.is_disabled()
        assert len(writes) == 1
        assert writes[0]["preview_token"] == "a" * 64
        assert page.evaluate("_lastScheduleData.marker") == "original"
        page.locator("#ftOverlay .ft-cancel").click()
        page.evaluate("FT.open('skip_day', {})")
        page.wait_for_function("!document.querySelector('#ftOverlay .ft-apply').disabled")
        assert not apply_button.is_disabled()
        assert "Review plan" in page.locator("#ftResult").inner_text()
        browser.close()


def test_preview_without_token_is_not_applicable():
    source = Path(__file__).resolve().parents[2] / "static/js/followthrough.js"
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        writes = []

        def respond(route):
            url = route.request.url
            if url == "https://fixture.test/":
                return route.fulfill(content_type="text/html", body="""<main data-ft-mount></main><script>
                  var _lastScheduleData = {schedule:[{date:'2026-12-02',blocks:[]}], marker:'original'};
                  var _progressSyncEnabled = true;</script>""")
            if "/api/schedule/forecast" in url:
                return route.fulfill(json={"status": "ok", "risk": {"tasks": []}})
            if "/api/schedule/adjust" in url:
                body = json.loads(route.request.post_data)
                if body.get("preview"):
                    return route.fulfill(json={"status": "ok", "headline": "Review plan", "changes": []})
                writes.append(body)
                return route.fulfill(status=409, json={"status": "error", "error_code": "preview_changed", "message": "changed"})
            return route.abort()

        page.route("**/*", respond)
        page.goto("https://fixture.test/")
        page.add_script_tag(content=source.read_text(encoding="utf-8"))
        page.evaluate("FT.open('skip_day', {})")

        page.wait_for_selector("text=Could not verify the preview")

        apply_button = page.locator("#ftOverlay .ft-apply")
        assert apply_button.is_disabled()
        assert len(writes) == 0

        browser.close()
