"""Synthetic connector failures must not masquerade as complete calendars."""
from types import SimpleNamespace
from unittest.mock import Mock

import App
import ics_feed
import notion_helper
import schoology_helper
import studentvue_helper
from intelliplan.services.lms_sync import capture, incomplete


def observed(call):
    failures = []
    with capture(lambda: failures.append(True)):
        result = call()
    return result, bool(failures)


def test_completeness_reporting_is_scoped_and_restored():
    calls = []
    incomplete()
    with capture(lambda: calls.append('outer')):
        with capture(lambda: calls.append('inner')):
            incomplete()
        incomplete()
    incomplete()
    assert calls == ['inner', 'outer']


def test_classroom_reports_a_failed_course_but_allows_empty_success(monkeypatch):
    def partial(url, headers, key, **kwargs):
        if key == 'courses':
            return [{'id': 'synthetic', 'name': 'Math'}]
        raise RuntimeError('synthetic failure')
    monkeypatch.setattr(App, '_classroom_list_rows', partial)
    assert observed(lambda: App._classroom_fetch_assignments('synthetic')) == ([], True)
    monkeypatch.setattr(App, '_classroom_list_rows', lambda *a, **k: [])
    assert observed(lambda: App._classroom_fetch_assignments('synthetic')) == ([], False)


def test_blackboard_reports_failed_and_paginated_course_data(monkeypatch):
    response = SimpleNamespace(status_code=200, json=lambda: {'results': [], 'paging': {'nextPage': '/next'}})
    monkeypatch.setattr(App.requests, 'get', lambda *a, **k: response)
    assert observed(lambda: App._blackboard_fetch_assignments('https://example.test', 'synthetic')) == ([], True)
    response.json = lambda: {'results': []}
    assert observed(lambda: App._blackboard_fetch_assignments('https://example.test', 'synthetic')) == ([], False)
    response.status_code = 503
    assert observed(lambda: App._blackboard_fetch_assignments('https://example.test', 'synthetic')) == ([], True)


def test_hac_reports_partial_fetch_without_hiding_the_other_result(monkeypatch):
    monkeypatch.setattr(App.hac_helper, 'get_assignments', lambda *a: [{'title': 'Synthetic'}])
    def fail(*args):
        raise RuntimeError('synthetic private diagnostic')
    monkeypatch.setattr(App.hac_helper, 'get_missing_assignments', fail)
    rows, incomplete = observed(lambda: App._hac_tasks(
        {'hac_district_url': 'https://example.test', 'hac_username': 'synthetic', 'hac_password': 'synthetic'}, set()))
    assert incomplete and [row['title'] for row in rows] == ['Synthetic']


def test_studentvue_distinguishes_unavailable_gradebook_from_empty_data(monkeypatch):
    monkeypatch.setattr(studentvue_helper, '_gradebook_raw', lambda *a: None)
    assert observed(lambda: studentvue_helper.get_assignments('synthetic', 'synthetic', 'synthetic')) == ([], True)
    monkeypatch.setattr(studentvue_helper, '_gradebook_raw', lambda *a: '<Gradebook/>')
    assert observed(lambda: studentvue_helper.get_assignments('synthetic', 'synthetic', 'synthetic')) == ([], False)


def test_moodle_reports_failed_fallback_but_accepts_an_empty_feed(monkeypatch):
    monkeypatch.setattr(App, '_moodle_call', lambda *a, **k: (_ for _ in ()).throw(RuntimeError('synthetic')))
    assert observed(lambda: App._moodle_fetch_assignments('https://example.test', 'synthetic', '1')) == ([], True)
    monkeypatch.setattr(App, '_moodle_call', lambda *a, **k: [] if a[2] == 'core_enrol_get_users_courses' else {'events': []})
    assert observed(lambda: App._moodle_fetch_assignments('https://example.test', 'synthetic', '1')) == ([], False)


def test_schoology_reports_more_pages_without_discarding_current_rows():
    rows, incomplete = observed(lambda: schoology_helper._collection(
        {'section': [{'id': 1}], 'total': 2, 'links': {'next': 'synthetic'}}, 'section'))
    assert rows == [{'id': 1}] and incomplete
    assert observed(lambda: schoology_helper._collection({'section': [], 'total': 0}, 'section')) == ([], False)


def test_schoology_follows_valid_pages_and_rejects_external_targets(monkeypatch):
    calls = []
    def fetch(key, secret, endpoint):
        calls.append(endpoint)
        if endpoint == '/sections':
            return {'section': [{'id': 1}], 'total': 2,
                    'links': {'next': 'https://api.schoology.com/v1/sections?start=1'}}
        return {'section': [{'id': 2}], 'total': 2, 'links': {}}
    monkeypatch.setattr(schoology_helper, 'make_schoology_request', fetch)
    rows, partial = observed(lambda: schoology_helper._pages('synthetic', 'synthetic', '/sections', 'section'))
    assert [row['id'] for row in rows] == [1, 2] and not partial
    assert calls == ['/sections', '/sections?start=1']
    monkeypatch.setattr(schoology_helper, 'make_schoology_request', lambda *a: {
        'section': [{'id': 1}], 'links': {'next': 'https://other.example/v1/sections?start=1'}})
    assert observed(lambda: schoology_helper._pages('synthetic', 'synthetic', '/sections', 'section'))[1]


def test_notion_reports_broken_pagination(monkeypatch):
    database = SimpleNamespace(query=lambda **kw: {'results': [], 'has_more': True, 'next_cursor': None})
    monkeypatch.setattr(notion_helper, 'get_notion_client', lambda token: SimpleNamespace(databases=database))
    assert observed(lambda: notion_helper.get_notion_tasks('synthetic', 'synthetic')) == ([], True)
    database.query = lambda **kw: {'results': [], 'has_more': False}
    assert observed(lambda: notion_helper.get_notion_tasks('synthetic', 'synthetic')) == ([], False)


def test_calendar_import_reports_a_truncated_feed():
    response = SimpleNamespace(status_code=200, headers={}, content=b'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n')
    session = SimpleNamespace(get=Mock(return_value=response))
    _, incomplete = observed(lambda: ics_feed.fetch_feed(
        'https://example.test/feed', host_check=lambda url: True, session=session))
    assert incomplete
    response.content = b'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'
    assert observed(lambda: ics_feed.fetch_feed(
        'https://example.test/feed', host_check=lambda url: True, session=session))[1] is False
