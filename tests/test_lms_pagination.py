"""Pagination tests use synthetic responses and never contact a real LMS."""
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import App
from intelliplan.services.lms_sync import capture


def observed(call):
    errors = []
    with capture(lambda: errors.append(True)):
        result = call()
    return result, bool(errors)


def response(status, body):
    return SimpleNamespace(status_code=status, json=lambda: body)


def test_blackboard_follows_membership_and_gradebook_pages(monkeypatch):
    due = (date.today() + timedelta(days=2)).isoformat() + 'T12:00:00Z'
    base = 'https://school.example.test'
    calls = []
    def get(url, *, headers, timeout, **kwargs):
        assert kwargs.get('allow_redirects') is False
        calls.append(url)
        if url.endswith('/users/me/courses'):
            return response(200, {'results': [{'courseId': '1'}], 'paging': {'nextPage': '?offset=1'}})
        if url.endswith('/users/me/courses?offset=1'):
            return response(200, {'results': [{'courseId': '2'}]})
        if '/v3/courses/' in url:
            return response(200, {'name': 'Synthetic course'})
        if url.endswith('/courses/1/gradebook/columns'):
            return response(200, {'results': [], 'paging': {'nextPage': '?offset=1'}})
        if url.endswith('/courses/1/gradebook/columns?offset=1'):
            return response(200, {'results': [{'id': 'x', 'name': 'Synthetic proof', 'grading': {'due': due}}]})
        if url.endswith('/courses/2/gradebook/columns'):
            return response(200, {'results': []})
        pytest.fail('Unexpected synthetic request: ' + url)
    monkeypatch.setattr(App.requests, 'get', get)
    rows, partial = observed(lambda: App._blackboard_fetch_assignments(base, 'synthetic'))
    assert not partial and [row['title'] for row in rows] == ['Synthetic proof']
    assert any(url.endswith('/users/me/courses?offset=1') for url in calls)


@pytest.mark.parametrize('next_page', [
    'https://other.example.test/learn/api/public/v1/users/me/courses?offset=1',
    '/learn/api/public/v1/other?offset=1',
    '/learn/api/public/v1/users/me/courses#fragment',
])
def test_blackboard_does_not_send_credentials_to_unsafe_page(monkeypatch, next_page):
    calls = []
    def get(url, **kwargs):
        calls.append(url)
        return response(200, {'results': [], 'paging': {'nextPage': next_page}})
    monkeypatch.setattr(App.requests, 'get', get)
    rows, partial = observed(lambda: App._blackboard_fetch_assignments('https://school.example.test', 'synthetic'))
    assert partial and rows == [] and len(calls) == 1


@pytest.mark.parametrize('failure', ['repeated', 'later_error'])
def test_blackboard_marks_repeated_or_failed_later_page_incomplete(monkeypatch, failure):
    def get(url, **kwargs):
        if failure == 'later_error' and '?' in url:
            return response(503, {})
        return response(200, {'results': [], 'paging': {'nextPage': '?offset=1'}})
    monkeypatch.setattr(App.requests, 'get', get)
    assert observed(lambda: App._blackboard_fetch_assignments('https://school.example.test', 'synthetic'))[1]


def test_moodle_batches_more_than_fifty_courses(monkeypatch):
    due = date.today() + timedelta(days=2)
    timestamp = int(datetime(due.year, due.month, due.day, tzinfo=timezone.utc).timestamp())
    batches = []
    def call(url, token, function, **params):
        if function == 'core_enrol_get_users_courses':
            return [{'id': i, 'fullname': 'Synthetic'} for i in range(1, 52)]
        assert function == 'mod_assign_get_assignments'
        batches.append(list(params.values()))
        return {'courses': [{'id': cid, 'assignments': [
            {'id': cid, 'name': 'Work ' + str(cid), 'duedate': timestamp}]} for cid in params.values()]}
    monkeypatch.setattr(App, '_moodle_call', call)
    rows, partial = observed(lambda: App._moodle_fetch_assignments('https://school.example.test', 'synthetic', '1'))
    assert not partial and len(rows) == 51 and [len(batch) for batch in batches] == [50, 1]
    assert rows[-1]['title'] == 'Work 51'


def test_moodle_never_follows_a_redirect_with_its_token(monkeypatch):
    calls = []
    def post(url, **kwargs):
        calls.append((url, kwargs.get('allow_redirects')))
        return response(307, {})
    monkeypatch.setattr(App.requests, 'post', post)
    with pytest.raises(RuntimeError, match='redirected'):
        App._moodle_call('https://school.example.test', 'synthetic', 'synthetic')
    assert calls == [('https://school.example.test/webservice/rest/server.php', False)]


def test_moodle_later_course_batch_failure_is_incomplete(monkeypatch):
    def call(url, token, function, **params):
        if function == 'core_enrol_get_users_courses':
            return [{'id': i} for i in range(1, 52)]
        if function == 'core_calendar_get_action_events_by_timesort':
            return {'events': []}
        if params['courseids[0]'] == 51:
            raise RuntimeError('synthetic outage')
        return {'courses': []}
    monkeypatch.setattr(App, '_moodle_call', call)
    assert observed(lambda: App._moodle_fetch_assignments('https://school.example.test', 'synthetic', '1'))[1]


@pytest.mark.parametrize('remaining', [0, 1])
def test_moodle_pages_equal_timestamp_events_at_exact_boundary(monkeypatch, remaining):
    timestamp = int(datetime.now(timezone.utc).timestamp())
    calls = []
    def call(url, token, function, **params):
        calls.append(params)
        start = 1 if 'aftereventid' not in params else 51
        count = 50 if start == 1 else remaining
        return {'events': [{'id': i, 'name': 'Work ' + str(i), 'timesort': timestamp}
                           for i in range(start, start + count)]}
    monkeypatch.setattr(App, '_moodle_call', call)
    rows, partial = observed(lambda: App._moodle_fetch_action_events('https://school.example.test', 'synthetic', date.today()))
    assert not partial and len(rows) == 50 + remaining
    assert calls[1]['aftereventid'] == 50 and calls[0]['timesortfrom'] == calls[1]['timesortfrom']


@pytest.mark.parametrize('failure', ['repeated', 'later_error', 'missing_cursor'])
def test_moodle_marks_invalid_or_failed_later_page_incomplete(monkeypatch, failure):
    timestamp = int(datetime.now(timezone.utc).timestamp())
    page = [{'id': i, 'name': 'Work', 'timesort': timestamp} for i in range(1, 51)]
    if failure == 'missing_cursor':
        page[-1].pop('id')
    def call(url, token, function, **params):
        if failure == 'later_error' and params.get('aftereventid'):
            raise RuntimeError('synthetic outage')
        return {'events': page}
    monkeypatch.setattr(App, '_moodle_call', call)
    assert observed(lambda: App._moodle_fetch_action_events('https://school.example.test', 'synthetic', date.today()))[1]
