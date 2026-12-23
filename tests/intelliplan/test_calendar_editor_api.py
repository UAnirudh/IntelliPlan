import json
from types import SimpleNamespace

import pytest
from flask import Flask

from intelliplan.api import calendar_editor as api


@pytest.fixture
def fixture(monkeypatch):
    scope = "https://www.googleapis.com/auth/calendar.events"
    row = SimpleNamespace(id=7, user_id=42, account_email="synthetic@example.test", account_name="Example",
                          connected_at="date", token_data=json.dumps({"token": "synthetic", "scopes": [scope]}))

    class Repo:
        def list(self, uid):
            assert uid == 42
            return [row]

        def refresh(self, *args):
            return True

    monkeypatch.setattr(api, "current_user", SimpleNamespace(id=42, is_authenticated=True))
    monkeypatch.setattr(api, "google_accounts", lambda: Repo())
    monkeypatch.setattr(api, "outlook_accounts", lambda: SimpleNamespace(get=lambda uid: None))
    monkeypatch.setattr(api, "_app", lambda: SimpleNamespace(_calendar_policy_allowed=lambda uid: uid == 42))
    monkeypatch.setattr(api, "_google_service", lambda grant: (object(), SimpleNamespace(token="synthetic"),
                                                               json.loads(grant.token_data)))
    monkeypatch.setattr(api.google_event_editor, "list_calendars", lambda service, list_scope: [{"id": "primary", "name": "Primary"}])
    app = Flask(__name__)
    app.register_blueprint(api.bp)
    return app.test_client(), monkeypatch, row


def test_account_listing_is_owned_and_not_cached(fixture):
    client, _, _ = fixture
    response = client.get("/api/calendar/editor/accounts")
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    assert response.get_json()["accounts"][0]["id"] == "7"
    assert "synthetic" not in response.get_data(as_text=True).replace("synthetic@example.test", "")


def test_event_selection_requires_connected_account_and_writable_calendar(fixture):
    client, _, _ = fixture
    assert client.post("/api/calendar/editor/events", json={"account": "8", "calendar": "primary", "date": "2026-12-02", "tz": "UTC"}).status_code == 400
    assert client.post("/api/calendar/editor/events", json={"account": "7", "calendar": "other", "date": "2026-12-02", "tz": "UTC"}).status_code == 403


@pytest.mark.parametrize("list_scope", ["https://www.googleapis.com/auth/calendar",
                                        "https://www.googleapis.com/auth/calendar.readonly",
                                        "https://www.googleapis.com/auth/calendar.calendarlist",
                                        "https://www.googleapis.com/auth/calendar.calendarlist.readonly"])
def test_secondary_calendar_scope_is_consistent_for_listing_and_editing(fixture, list_scope):
    client, monkeypatch, row = fixture
    row.token_data = json.dumps({"token": "synthetic", "scopes": [list_scope, "https://www.googleapis.com/auth/calendar.events"]})
    seen = []
    def calendars(service, list_scope):
        seen.append(list_scope)
        return [{"id": "secondary", "name": "Shared"}] if list_scope else []
    monkeypatch.setattr(api.google_event_editor, "list_calendars", calendars)
    monkeypatch.setattr(api.google_event_editor, "list_events", lambda *args: [])
    monkeypatch.setattr(api.google_event_editor, "update_times", lambda *args: None)
    monkeypatch.setattr(api.google_event_editor, "series_details", lambda *args, **kwargs: {
        "version": "s", "frequency": "daily", "interval": 1, "has_attendees": False,
        "frequencies": ["daily"], "anchor_date": "2026-12-02"})
    selected = {"account": "7", "calendar": "secondary", "event": "e", "version": "v"}
    assert client.get("/api/calendar/editor/calendars?account=7&provider=google").status_code == 200
    assert client.post("/api/calendar/editor/events", json={**selected, "date": "2026-12-02", "tz": "UTC"}).status_code == 200
    assert client.post("/api/calendar/editor/move", json={**selected, "start": "2026-12-02T14:00:00Z",
        "end": "2026-12-02T15:00:00Z", "tz": "UTC", "confirm": True}).status_code == 200
    assert client.post("/api/calendar/editor/series/preview", json=selected).status_code == 200
    assert seen == [True, True, True, True]


@pytest.mark.parametrize("scopes,allowed", [
    (["https://www.googleapis.com/auth/calendar"], True),
    (["https://www.googleapis.com/auth/calendar.events"], True),
    (["https://www.googleapis.com/auth/calendar.readonly"], False),
    (["https://www.googleapis.com/auth/calendar.events.freebusy"], False),
])
def test_google_editor_accepts_only_event_writing_grants(monkeypatch, scopes, allowed):
    import google_calendar_helper as helper
    monkeypatch.setattr(helper, "get_calendar_service", lambda token: ("service", "credentials"))
    row = SimpleNamespace(token_data=json.dumps({"token": "synthetic", "scopes": scopes}))
    if allowed:
        assert api._google_service(row)[:2] == ("service", "credentials")
    else:
        with pytest.raises(ValueError):
            api._google_service(row)


def test_move_requires_confirmation_and_passes_selected_identity(fixture):
    client, monkeypatch, _ = fixture
    seen = []
    monkeypatch.setattr(api.google_event_editor, "update_times", lambda *args: seen.append(args))
    body = {"account": "7", "calendar": "primary", "event": "event-1", "version": '"v1"',
            "start": "2026-12-02T14:00:00-08:00", "end": "2026-12-02T14:30:00-08:00", "tz": "America/Los_Angeles"}
    assert client.post("/api/calendar/editor/move", json=body).status_code == 400
    response = client.post("/api/calendar/editor/move", json={**body, "confirm": True})
    assert response.status_code == 200 and response.get_json()["saved"] is True
    assert seen[0][1:4] == ("primary", "event-1", '"v1"')


def test_series_time_requires_confirmation_and_both_versions(fixture):
    client, monkeypatch, _ = fixture
    seen = []
    monkeypatch.setattr(api.google_event_editor, 'update_series_time', lambda *args: seen.append(args))
    body = {'account': '7', 'calendar': 'primary', 'event': 'e', 'version': 'v',
            'series_version': 's', 'wall_time': '10:30', 'duration_minutes': 45}
    assert client.post('/api/calendar/editor/series/time', json=body).status_code == 400
    assert client.post('/api/calendar/editor/series/time', json={**body, 'confirm': True, 'duration_minutes': True}).status_code == 400
    assert client.post('/api/calendar/editor/series/time', json={**body, 'confirm': True, 'wall_time': '25:30'}).status_code == 400
    assert client.post('/api/calendar/editor/series/time', json={**body, 'confirm': True, 'calendar': 'other'}).status_code == 400
    assert not seen
    assert client.post('/api/calendar/editor/series/time', json={**body, 'confirm': True}).get_json()['saved'] is True
    assert seen[0][1:] == ('primary', 'e', 'v', 's', '10:30', 45)


def test_series_first_date_uses_confirmed_selected_versions(fixture):
    client, monkeypatch, _ = fixture
    seen = []
    monkeypatch.setattr(api.google_event_editor, 'update_series_time', lambda *a, **kw: seen.append((a, kw)))
    data = {'account': '7', 'calendar': 'primary', 'event': 'e', 'version': 'v',
            'series_version': 's', 'wall_time': '10:30', 'duration_minutes': 45}
    path = '/api/calendar/editor/series/time'
    assert client.post(path, json={**data, 'start_date': '2026-12-04'}).status_code == 400
    for invalid in (None, '', '2026-02-30', '20261204', '2026-12-04T12:00:00Z'):
        assert client.post(path, json={**data, 'confirm': True, 'start_date': invalid}).status_code == 400
    assert not seen
    response = client.post(path, json={**data, 'confirm': True, 'start_date': '2026-12-04'})
    assert response.get_json()['saved'] is True
    assert seen[0][0][1:] == ('primary', 'e', 'v', 's', '10:30', 45)
    assert seen[0][1] == {'start_date': '2026-12-04'}


def test_series_days_requires_confirmation_and_selected_versions(fixture):
    client, monkeypatch, _ = fixture
    seen = []
    monkeypatch.setattr(api.google_event_editor, 'update_series_days', lambda *args: seen.append(args))
    body = {'account': '7', 'calendar': 'primary', 'event': 'e', 'version': 'v',
            'series_version': 's', 'duration_days': 3}
    assert client.post('/api/calendar/editor/series/days', json=body).status_code == 400
    for value in (True, 0, 367, '3', 3.5):
        assert client.post('/api/calendar/editor/series/days', json={**body, 'duration_days': value, 'confirm': True}).status_code == 400
    assert client.post('/api/calendar/editor/series/days', json={**body, 'confirm': True, 'calendar': 'other'}).status_code == 400
    assert not seen
    response = client.post('/api/calendar/editor/series/days', json={**body, 'confirm': True})
    assert response.status_code == 200 and response.get_json()['saved'] is True
    assert seen[0][1:] == ('primary', 'e', 'v', 's', 3)


def test_series_days_refuses_a_changed_connection(fixture):
    client, monkeypatch, _ = fixture
    monkeypatch.setattr(api, '_same_google_grant', lambda row: False)
    monkeypatch.setattr(api.google_event_editor, 'update_series_days', lambda *args: pytest.fail('must not write'))
    response = client.post('/api/calendar/editor/series/days', json={
        'account': '7', 'calendar': 'primary', 'event': 'e', 'version': 'v',
        'series_version': 's', 'duration_days': 3, 'confirm': True})
    assert response.status_code == 409


@pytest.mark.parametrize('start_date', [None, '2026-03-11'])
def test_google_all_day_series_preview_and_write(fixture, start_date):
    client, monkeypatch, row = fixture
    from datetime import date
    from intelliplan.services import event_edit_times
    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2026, 3, 8))
    class Request:
        def __init__(self, value):
            self.value, self.headers = value, {}
        def execute(self):
            return self.value
    class Events:
        def __init__(self):
            self.version, self.writes, self.patch_request = 's1', [], Request({'id': 'series'})
        def get(self, **kwargs):
            if kwargs['eventId'] == 'series':
                return Request({'id': 'series', 'etag': self.version,
                                'recurrence': ['RRULE:FREQ=WEEKLY;UNTIL=20260315'],
                                'start': {'date': '2026-03-08'}, 'end': {'date': '2026-03-10'}})
            return Request({'id': 'e', 'etag': 'v1', 'recurringEventId': 'series'})
        def patch(self, **kwargs):
            self.writes.append(kwargs)
            return self.patch_request
        def list(self, **kwargs):
            assert kwargs['singleEvents'] is False and kwargs['showDeleted'] is True
            return Request({'items': [{'id': 'series'}]})
    events = Events()
    monkeypatch.setattr(api, '_google_service', lambda grant: (SimpleNamespace(events=lambda: events),
                        SimpleNamespace(token='synthetic'), json.loads(row.token_data)))
    selected = {'account': '7', 'calendar': 'primary', 'event': 'e', 'version': 'v1'}
    preview = client.post('/api/calendar/editor/series/preview', json=selected)
    assert preview.status_code == 200
    assert preview.get_json()['series']['day_edit'] == {
        'duration_days': 2, 'min_start_date': '2026-03-08', 'max_start_date': '2026-03-15'}
    change = {**selected, 'series_version': 's1', 'duration_days': 3, 'confirm': True}
    for invalid_date, hint in [('2026-03-07', 'after today'), ('2026-03-16', 'on or before 2026-03-15')]:
        response = client.post('/api/calendar/editor/series/days', json={**change, 'start_date': invalid_date})
        assert response.status_code == 400
        assert response.get_json()['error_code'] == 'invalid_series_start'
        assert hint in response.get_json()['message']
    assert not events.writes
    if start_date:
        path = '/api/calendar/editor/series/days'
        assert client.post(path, json={**change, 'start_date': start_date, 'confirm': False}).status_code == 400
        for invalid in (None, 20260311, '2026-02-30', '20260311', '2026-03-11T00:00:00'):
            assert client.post(path, json={**change, 'start_date': invalid}).status_code == 400
        change['start_date'] = start_date
        assert client.post(path, json={**change, 'version': 'old'}).status_code == 409
    events.version = 's2'
    assert client.post('/api/calendar/editor/series/days', json=change).status_code == 409
    assert not events.writes
    events.version = 's1'
    assert client.post('/api/calendar/editor/series/days', json=change).get_json()['saved'] is True
    expected = {'end': {'date': '2026-03-11'}}
    if start_date:
        expected = {'start': {'date': '2026-03-11'}, 'end': {'date': '2026-03-14'},
                    'recurrence': ['RRULE:FREQ=WEEKLY;UNTIL=20260315;BYDAY=WE']}
    assert events.writes[0]['body'] == expected
    assert events.patch_request.headers['If-Match'] == 's1'


@pytest.mark.parametrize('start_date', [None, '2027-03-13'])
def test_outlook_all_day_series_preview_and_write(fixture, start_date):
    client, monkeypatch, _ = fixture
    from datetime import date
    from intelliplan.services import event_edit_times
    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2026, 3, 8))
    token = {'access_token': 'synthetic'}
    monkeypatch.setattr(api, '_outlook_token', lambda identity: (token, object()))
    monkeypatch.setattr(api, '_same_outlook_grant', lambda row: True)
    monkeypatch.setattr(api.outlook_event_editor, 'list_calendars', lambda token: [{'id': 'cal', 'name': 'Calendar'}])
    master = {'id': 'series', '@odata.etag': 's1', 'type': 'seriesMaster', 'isAllDay': True,
              'cancelledOccurrences': [], 'exceptionOccurrences': [],
              'start': {'dateTime': '2026-03-08T08:00:00', 'timeZone': 'UTC'},
              'end': {'dateTime': '2026-03-10T07:00:00', 'timeZone': 'UTC'},
              'originalStartTimeZone': 'Pacific Standard Time', 'originalEndTimeZone': 'Pacific Standard Time',
              'recurrence': {'pattern': {'type': 'weekly', 'interval': 1, 'daysOfWeek': ['sunday']},
                             'range': {'type': 'noEnd', 'startDate': '2026-03-08', 'recurrenceTimeZone': 'Pacific Standard Time'}}}
    monkeypatch.setattr(api.outlook_event_editor.graph, 'graph_get', lambda token, path, params=None: master if path.endswith('/series') else
                        {'id': 'e', '@odata.etag': 'v1', 'seriesMasterId': 'series'})
    writes = []
    def patch(url, **kwargs):
        writes.append((url, kwargs))
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {'id': 'series'})
    monkeypatch.setattr(api.outlook_event_editor.requests, 'patch', patch)
    selected = {'provider': 'outlook', 'account': '7', 'calendar': 'cal', 'event': 'e', 'version': 'v1'}
    preview = client.post('/api/calendar/editor/series/preview', json=selected)
    assert preview.status_code == 200
    assert preview.get_json()['series']['day_edit'] == {'duration_days': 2, 'min_start_date': '2026-03-08'}
    change = {**selected, 'series_version': 's1', 'duration_days': 3, 'confirm': True}
    if start_date:
        change['start_date'] = start_date
        assert client.post('/api/calendar/editor/series/days', json={**change, 'version': 'old'}).status_code == 409
    master['cancelledOccurrences'] = ['cancelled-instance']
    assert client.post('/api/calendar/editor/series/days', json=change).status_code == 422
    assert not writes
    master['cancelledOccurrences'] = []
    master['@odata.etag'] = 's2'
    assert client.post('/api/calendar/editor/series/days', json=change).status_code == 409
    assert not writes
    master['@odata.etag'] = 's1'
    assert client.post('/api/calendar/editor/series/days', json=change).get_json()['saved'] is True
    payload = writes[0][1]['json']
    assert payload['end'] == {'dateTime': ('2027-03-16' if start_date else '2026-03-11') + 'T00:00:00',
                              'timeZone': 'Pacific Standard Time'}
    if start_date:
        assert payload['start'] == {'dateTime': '2027-03-13T00:00:00', 'timeZone': 'Pacific Standard Time'}
        assert payload['recurrence'] == {
            'pattern': {'type': 'weekly', 'interval': 1, 'daysOfWeek': ['saturday'], 'firstDayOfWeek': 'sunday'},
            'range': {'type': 'noEnd', 'startDate': start_date, 'recurrenceTimeZone': 'Pacific Standard Time'},
        }
    assert writes[0][1]['headers']['If-Match'] == 's1'


@pytest.mark.parametrize('edit, fields', [
    ('time', {'wall_time': '10:30', 'duration_minutes': 45}),
    ('interval', {'interval': 2}),
])
def test_google_series_preview_and_edit_through_provider(fixture, edit, fields):
    client, monkeypatch, row = fixture
    class Request:
        def __init__(self, value):
            self.value, self.headers = value, {}
        def execute(self):
            return self.value
    class Events:
        def __init__(self):
            self.master_version, self.calls, self.patch_request = 's1', [], Request({'id': 'series'})
            self.items = [{'id': 'series'}]
        def list(self, **kwargs):
            return Request({'items': self.items})
        def get(self, **kwargs):
            if kwargs['eventId'] == 'series':
                return Request({'id': 'series', 'etag': self.master_version, 'recurrence': ['RRULE:FREQ=WEEKLY'],
                    'start': {'dateTime': '2026-12-02T14:00:00-08:00', 'timeZone': 'America/Los_Angeles'},
                    'end': {'dateTime': '2026-12-02T15:00:00-08:00', 'timeZone': 'America/Los_Angeles'}})
            return Request({'id': 'e', 'etag': 'v1', 'recurringEventId': 'series'})
        def patch(self, **kwargs):
            self.calls.append(kwargs)
            return self.patch_request
    events = Events()
    service = SimpleNamespace(events=lambda: events)
    monkeypatch.setattr(api, '_google_service', lambda grant: (service, SimpleNamespace(token='synthetic'), json.loads(row.token_data)))
    selected = {'account': '7', 'calendar': 'primary', 'event': 'e', 'version': 'v1'}
    preview = client.post('/api/calendar/editor/series/preview', json=selected)
    assert preview.status_code == 200
    assert preview.get_json()['series']['time_edit'] == {'wall_time': '14:00', 'duration_minutes': 60, 'zone': 'America/Los_Angeles'}
    path = '/api/calendar/editor/series/' + edit
    change = {**selected, **fields, 'series_version': 's1', 'confirm': True}
    events.master_version = 's2'
    assert client.post(path, json=change).status_code == 409
    assert not events.calls
    events.master_version = 's1'
    events.items.append({'id': 'cancelled-occurrence', 'recurringEventId': 'series'})
    declined = client.post(path, json=change)
    assert declined.status_code == 422
    assert declined.get_json()['error_code'] == 'unsupported_event'
    assert 'changed or cancelled occurrences' in declined.get_json()['message']
    assert not events.calls
    events.items.pop()
    assert client.post(path, json=change).get_json()['saved'] is True
    assert events.calls[0]['eventId'] == 'series' and events.patch_request.headers['If-Match'] == 's1'


def test_outlook_series_time_preview_and_write_through_provider(fixture):
    client, monkeypatch, _ = fixture
    token = {'access_token': 'synthetic'}
    monkeypatch.setattr(api, '_outlook_token', lambda identity: (token, object()))
    monkeypatch.setattr(api, '_same_outlook_grant', lambda row: True)
    monkeypatch.setattr(api.outlook_event_editor, 'list_calendars', lambda token: [{'id': 'cal', 'name': 'Calendar'}])
    master = {'id': 'series', '@odata.etag': 's1', 'type': 'seriesMaster', 'isAllDay': False,
              'cancelledOccurrences': [], 'exceptionOccurrences': [],
              'start': {'dateTime': '2026-12-02T22:00:00', 'timeZone': 'UTC'},
              'end': {'dateTime': '2026-12-02T23:00:00', 'timeZone': 'UTC'},
              'originalStartTimeZone': 'Pacific Standard Time', 'originalEndTimeZone': 'Pacific Standard Time',
              'recurrence': {'pattern': {'type': 'daily', 'interval': 1},
                             'range': {'type': 'noEnd', 'startDate': '2026-12-02', 'recurrenceTimeZone': 'Pacific Standard Time'}}}
    monkeypatch.setattr(api.outlook_event_editor.graph, 'graph_get', lambda token, path, params=None: master if path.endswith('/series') else
                        {'id': 'e', '@odata.etag': 'v1', 'seriesMasterId': 'series'})
    writes = []
    def patch(url, **kwargs):
        writes.append((url, kwargs))
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {'id': 'series'})
    monkeypatch.setattr(api.outlook_event_editor.requests, 'patch', patch)
    selected = {'provider': 'outlook', 'account': '7', 'calendar': 'cal', 'event': 'e', 'version': 'v1'}
    preview = client.post('/api/calendar/editor/series/preview', json=selected)
    assert preview.status_code == 200
    assert preview.get_json()['series']['time_edit']['zone'] == 'Pacific Standard Time'
    change = {**selected, 'series_version': 's1', 'wall_time': '10:30', 'duration_minutes': 45, 'confirm': True}
    master['@odata.etag'] = 's2'
    assert client.post('/api/calendar/editor/series/time', json=change).status_code == 409
    assert not writes
    master['@odata.etag'] = 's1'
    assert client.post('/api/calendar/editor/series/time', json=change).get_json()['saved'] is True
    assert writes[0][1]['headers']['If-Match'] == 's1'


def test_connection_change_stops_write(fixture):
    client, monkeypatch, _ = fixture
    monkeypatch.setattr(api, "_same_google_grant", lambda row: False)
    monkeypatch.setattr(api.google_event_editor, "update_times", lambda *args: pytest.fail("must not write"))
    response = client.post("/api/calendar/editor/move", json={"account": "7", "calendar": "primary", "event": "e",
                                                               "version": "v", "confirm": True,
                                                               "start": "2026-12-02T14:00:00Z", "end": "2026-12-02T15:00:00Z", "tz": "UTC"})
    assert response.status_code == 409


def test_uncertain_provider_write_requires_refresh_not_blind_retry(fixture):
    client, monkeypatch, _ = fixture
    def lost_response(*args):
        raise TimeoutError("synthetic timeout")
    monkeypatch.setattr(api.google_event_editor, "update_times", lost_response)
    response = client.post("/api/calendar/editor/move", json={"account": "7", "calendar": "primary", "event": "e",
                                                               "version": "v", "confirm": True,
                                                               "start": "2026-12-02T14:00:00Z", "end": "2026-12-02T15:00:00Z", "tz": "UTC"})
    assert response.status_code == 502
    assert response.get_json()["error_code"] == "write_unconfirmed"
    assert "Refresh" in response.get_json()["message"]


def test_unsupported_event_is_not_misreported_as_a_stale_version(fixture):
    client, monkeypatch, _ = fixture
    def unsupported(*args):
        raise api.outlook_event_editor.UnsupportedEvent("Choose a time outside the clock change.")
    monkeypatch.setattr(api.google_event_editor, "update_times", unsupported)
    response = client.post("/api/calendar/editor/move", json={"account": "7", "calendar": "primary", "event": "e",
        "version": "v", "confirm": True, "start": "2026-12-02T14:00:00Z", "end": "2026-12-02T15:00:00Z", "tz": "UTC"})
    assert response.status_code == 422 and response.get_json()["error_code"] == "unsupported_event"
    assert response.get_json()["message"] == "Choose a time outside the clock change."


def test_anonymous_and_policy_denied(fixture):
    client, monkeypatch, _ = fixture
    monkeypatch.setattr(api, "current_user", SimpleNamespace(is_authenticated=False))
    assert client.get("/api/calendar/editor/accounts").status_code == 401
    monkeypatch.setattr(api, "current_user", SimpleNamespace(is_authenticated=True, id=42))
    monkeypatch.setattr(api, "_app", lambda: SimpleNamespace(_calendar_policy_allowed=lambda uid: False))
    assert client.get("/api/calendar/editor/accounts").status_code == 403


def test_outlook_selected_event_uses_connected_grant(fixture):
    client, monkeypatch, _ = fixture
    row = SimpleNamespace(id=4, user_id=42, token_data=json.dumps({"access_token": "synthetic"}), account_email="outlook@example.test",
                          account_name="Outlook", connected_at="date")
    monkeypatch.setattr(api, "outlook_accounts", lambda: SimpleNamespace(get=lambda uid: row))
    monkeypatch.setattr(api, "_app", lambda: SimpleNamespace(_calendar_policy_allowed=lambda uid: True,
                                                             get_outlook_token=lambda user_id: {"access_token": "synthetic"}))
    monkeypatch.setattr(api.outlook_event_editor, "list_calendars", lambda token: [{"id": "outlook-cal", "name": "Work"}])
    calls = []
    monkeypatch.setattr(api.outlook_event_editor, "update_times", lambda *args: calls.append(args))
    response = client.post("/api/calendar/editor/move", json={"provider": "outlook", "account": "4", "calendar": "outlook-cal",
                                                               "event": "e", "version": "v", "start": "2026-12-02T14:00:00Z", "end": "2026-12-02T15:00:00Z", "tz": "UTC", "confirm": True})
    assert response.status_code == 200 and response.get_json()["saved"] is True
    assert calls[0][1:4] == ("outlook-cal", "e", "v")
    assert len(client.get("/api/calendar/editor/accounts").get_json()["accounts"]) == 2


@pytest.mark.parametrize("all_day", [False, True])
@pytest.mark.parametrize("provider_status,provider_code,status,error_code", [
    (400, "ErrorOccurrenceCrossingBoundary", 422, "unsupported_event"),
    (400, "OtherError", 502, "write_unconfirmed"),
    (500, "ErrorOccurrenceCrossingBoundary", 502, "write_unconfirmed"),
])
def test_outlook_move_distinguishes_boundary_rejection(
        fixture, all_day, provider_status, provider_code, status, error_code):
    client, monkeypatch, _ = fixture
    editor = api.outlook_event_editor
    token = {"access_token": "synthetic"}
    monkeypatch.setattr(api, "_outlook_token", lambda identity: (token, object()))
    monkeypatch.setattr(api, "_same_outlook_grant", lambda row: True)
    monkeypatch.setattr(editor, "list_calendars", lambda token: [{"id": "cal"}])
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: {
        "id": "e", "@odata.etag": "v", "type": "occurrence", "isAllDay": all_day,
        "originalStartTimeZone": "UTC", "originalEndTimeZone": "UTC",
        "start": {"dateTime": "2026-12-02T00:00:00", "timeZone": "UTC"},
        "end": {"dateTime": "2026-12-03T00:00:00", "timeZone": "UTC"},
    })
    writes = []

    def patch(url, **kwargs):
        writes.append(url)
        response = editor.requests.Response()
        response.url = url
        response.status_code = provider_status
        response._content = json.dumps({"error": {"code": provider_code}}).encode()
        return response

    monkeypatch.setattr(editor.requests, "patch", patch)
    day = {"start": "2026-12-03", "end": "2026-12-04"}
    timed = {"start": "2026-12-03T14:00:00Z", "end": "2026-12-03T15:00:00Z", "tz": "UTC"}
    response = client.post("/api/calendar/editor/move", json={
        "provider": "outlook", "account": "4", "calendar": "cal", "event": "e",
        "version": "v", "confirm": True, "all_day": all_day, **(day if all_day else timed),
    })
    assert response.status_code == status
    result = response.get_json()
    assert result["error_code"] == error_code
    if status == 422:
        assert "adjacent occurrence" in result["message"]
    assert len(writes) == 1
    assert writes[0].endswith("/me/calendars/cal/events/e")


def test_outlook_reconnect_cannot_reuse_a_previous_grant_token(fixture):
    client, monkeypatch, _ = fixture
    old = SimpleNamespace(id=4, user_id=42, token_data=json.dumps({"access_token": "old"}), account_email="old@example.test",
                          account_name="Example", connected_at="first")
    new = SimpleNamespace(id=4, user_id=42, token_data=json.dumps({"access_token": "new"}), account_email="new@example.test",
                          account_name="Example", connected_at="second")
    rows = iter([old, new])
    monkeypatch.setattr(api, "outlook_accounts", lambda: SimpleNamespace(get=lambda uid: next(rows)))
    monkeypatch.setattr(api, "_app", lambda: SimpleNamespace(_calendar_policy_allowed=lambda uid: True,
                                                             get_outlook_token=lambda user_id: {"access_token": "old"}))
    monkeypatch.setattr(api.outlook_event_editor, "list_calendars", lambda token: pytest.fail("old grant must not be used"))
    response = client.get("/api/calendar/editor/calendars?provider=outlook&account=4")
    assert response.status_code == 409 and response.get_json()["error_code"] == "event_changed"


def test_outlook_token_refresh_keeps_the_same_grant(fixture):
    client, monkeypatch, _ = fixture
    old = SimpleNamespace(id=4, user_id=42, token_data=json.dumps({"access_token": "old"}), account_email="same@example.test",
                          account_name="Example", connected_at="first")
    new = SimpleNamespace(**{**vars(old), "token_data": json.dumps({"access_token": "new"})})
    rows = iter([old, new, new])
    monkeypatch.setattr(api, "outlook_accounts", lambda: SimpleNamespace(get=lambda uid: next(rows)))
    monkeypatch.setattr(api, "_app", lambda: SimpleNamespace(_calendar_policy_allowed=lambda uid: True,
                                                             get_outlook_token=lambda user_id: {"access_token": "new"}))
    monkeypatch.setattr(api.outlook_event_editor, "list_calendars", lambda token: [{"id": "cal", "name": "Calendar"}])
    response = client.get("/api/calendar/editor/calendars?provider=outlook&account=4")
    assert response.status_code == 200 and response.get_json()["calendars"][0]["id"] == "cal"


def test_series_preview_and_confirmed_interval_use_both_versions(fixture):
    client, monkeypatch, _ = fixture
    monkeypatch.setattr(api.google_event_editor, "series_details", lambda *args: {
        "version": '"series-v1"', "frequency": "weekly", "interval": 1,
        "has_attendees": True, "frequencies": ["weekly"], "anchor_date": "2026-12-02", "recurrence": ["private provider details"]})
    writes = []
    monkeypatch.setattr(api.google_event_editor, "update_interval", lambda *args: writes.append(args))
    selected = {"provider": "google", "account": "7", "calendar": "primary", "event": "e", "version": '"v1"'}
    result = client.post("/api/calendar/editor/series/preview", json=selected)
    assert result.status_code == 200
    assert result.get_json()["series"] == {"version": '"series-v1"', "frequency": "weekly", "interval": 1, "has_attendees": True,
                                            "frequencies": ["weekly"], "anchor_date": "2026-12-02", "is_new": False, "recurrence_zone": None,
                                            "end_rule": {"kind": "unknown"}}
    assert not writes
    assert client.post("/api/calendar/editor/series/interval", json={**selected, "interval": 2, "series_version": '"series-v1"'}).status_code == 400
    assert client.post("/api/calendar/editor/series/interval", json={**selected, "confirm": True, "interval": True, "series_version": '"series-v1"'}).status_code == 400
    saved = client.post("/api/calendar/editor/series/interval", json={**selected, "confirm": True, "interval": 2, "series_version": '"series-v1"'})
    assert saved.get_json()["saved"] is True
    assert writes[0][1:] == ("primary", "e", '"v1"', '"series-v1"', 2)


@pytest.mark.parametrize("provider,recurrence,expected", [
    ("google", ["RRULE:FREQ=WEEKLY;COUNT=12", "EXDATE;VALUE=DATE:20261214"], {"kind": "count", "value": 12}),
    ("google", ["RRULE:FREQ=DAILY;UNTIL=20261231"], {"kind": "date", "value": "2026-12-31"}),
    ("google", ["RRULE:FREQ=DAILY;UNTIL=20261231T235959Z"], {"kind": "utc", "value": "2026-12-31T23:59:59Z"}),
    ("google", ["RRULE:FREQ=DAILY"], {"kind": "none"}),
    ("google", ["RRULE:FREQ=DAILY;COUNT=2;UNTIL=20261231"], {"kind": "unknown"}),
    ("google", ["RRULE:FREQ=DAILY", "RDATE;VALUE=DATE:20270101"], {"kind": "unknown"}),
    ("google", ["RRULE:FREQ=DAILY;UNTIL=20260230"], {"kind": "unknown"}),
    ("outlook", {"range": {"type": "noEnd"}}, {"kind": "none"}),
    ("outlook", {"range": {"type": "numbered", "numberOfOccurrences": 5}}, {"kind": "count", "value": 5}),
    ("outlook", {"range": {"type": "endDate", "endDate": "2026-12-31"}}, {"kind": "date", "value": "2026-12-31"}),
    ("outlook", {"range": {"type": "numbered", "numberOfOccurrences": True}}, {"kind": "unknown"}),
    ("outlook", {"range": {"type": "endDate", "endDate": "2026-02-30"}}, {"kind": "unknown"}),
])
def test_repeat_end_summary_never_guesses(provider, recurrence, expected):
    assert api._repeat_end(provider, recurrence) == expected


def test_all_day_update_uses_date_path_only_after_confirmation(fixture):
    client, monkeypatch, _ = fixture
    writes = []
    monkeypatch.setattr(api.google_event_editor, "update_dates", lambda *args: writes.append(args))
    monkeypatch.setattr(api.google_event_editor, "update_times", lambda *args: pytest.fail("timed path"))
    data = {"account": "7", "calendar": "primary", "event": "e", "version": "v", "confirm": True,
            "all_day": True, "start": "2026-12-02", "end": "2026-12-03"}
    assert client.post("/api/calendar/editor/move", json={**data, "all_day": "true"}).status_code == 400
    assert client.post("/api/calendar/editor/move", json={**data, "end": "2026-12-02"}).status_code == 400
    assert client.post("/api/calendar/editor/move", json=data).get_json()["saved"] is True
    assert writes[0][1:] == ("primary", "e", "v", "2026-12-02", "2026-12-03")


def test_google_api_through_provider_adapter_rejects_stale_replay(fixture):
    client, monkeypatch, row = fixture
    class Request:
        def __init__(self, value):
            self.value, self.headers = value, {}
        def execute(self):
            if callable(self.value):
                return self.value(self.headers)
            return self.value

    class Events:
        def __init__(self):
            self.version, self.writes = '"v1"', []
        def get(self, **kwargs):
            return Request({"id": "e", "etag": self.version,
                            "start": {"dateTime": "2026-12-02T14:00:00-08:00", "timeZone": "America/Los_Angeles"},
                            "end": {"dateTime": "2026-12-02T15:00:00-08:00", "timeZone": "America/Los_Angeles"}})
        def patch(self, **kwargs):
            def save(headers):
                assert headers["If-Match"] == self.version
                self.writes.append(kwargs)
                self.version = '"v2"'
                return {"id": "e"}
            return Request(save)
    events = Events()
    service = SimpleNamespace(events=lambda: events)
    monkeypatch.setattr(api, "_google_service", lambda grant: (service, SimpleNamespace(token="synthetic"), json.loads(row.token_data)))
    body = {"account": "7", "calendar": "primary", "event": "e", "version": '"v1"', "confirm": True,
            "start": "2026-12-02T22:00:00+00:00", "end": "2026-12-02T22:30:00+00:00", "tz": "UTC"}
    assert client.post("/api/calendar/editor/move", json=body).get_json()["saved"] is True
    assert events.writes[0]["body"]["start"]["timeZone"] == "America/Los_Angeles"
    replay = client.post("/api/calendar/editor/move", json=body)
    assert replay.status_code == 409 and replay.get_json()["error_code"] == "event_changed"
    assert len(events.writes) == 1


def test_new_series_preview_and_confirm_forward_time_zone(fixture):
    client, monkeypatch, _ = fixture
    seen = []
    def details(*args, **kwargs):
        seen.append(("preview", kwargs))
        return {"version": "v", "frequency": "none", "interval": 1, "has_attendees": False,
                "frequencies": ["daily", "weekly"], "anchor_date": "2026-12-02", "is_new": True,
                "recurrence_zone": "America/Los_Angeles"}
    monkeypatch.setattr(api.google_event_editor, "series_details", details)
    monkeypatch.setattr(api.google_event_editor, "update_interval", lambda *args, **kwargs: seen.append(("save", kwargs)))
    body = {"account": "7", "calendar": "primary", "event": "e", "version": "v", "tz": "America/Los_Angeles"}
    response = client.post("/api/calendar/editor/series/preview", json=body)
    assert response.get_json()["series"]["is_new"] is True
    assert client.post("/api/calendar/editor/series/interval", json={**body, "series_version": "v", "interval": 1,
                                                                   "frequency": "daily", "confirm": True}).get_json()["saved"] is True
    assert seen == [("preview", {"zone": "America/Los_Angeles"}),
                    ("save", {"frequency": "daily", "zone": "America/Los_Angeles"})]


def test_repeat_end_is_forwarded_only_after_confirmation(fixture):
    client, monkeypatch, _ = fixture
    writes = []
    monkeypatch.setattr(api.google_event_editor, "update_interval", lambda *args, **kwargs: writes.append(kwargs))
    body = {"account": "7", "calendar": "primary", "event": "e", "version": "v", "series_version": "s",
            "interval": 1, "frequency": "weekly", "end_date": "2026-12-31"}
    assert client.post("/api/calendar/editor/series/interval", json=body).status_code == 400
    assert client.post("/api/calendar/editor/series/interval", json={**body, "confirm": True, "end_date": True}).status_code == 400
    assert client.post("/api/calendar/editor/series/interval", json={**body, "confirm": True}).get_json()["saved"] is True
    assert writes == [{"frequency": "weekly", "end_date": "2026-12-31"}]


def test_remove_end_requires_confirmation_and_cannot_conflict_with_date(fixture):
    client, monkeypatch, _ = fixture
    writes = []
    monkeypatch.setattr(api.google_event_editor, "update_interval", lambda *args, **kwargs: writes.append(kwargs))
    body = {"account": "7", "calendar": "primary", "event": "e", "version": "v", "series_version": "s",
            "interval": 1, "frequency": "weekly", "remove_end": True}
    assert client.post("/api/calendar/editor/series/interval", json=body).status_code == 400
    assert client.post("/api/calendar/editor/series/interval", json={**body, "confirm": True, "end_date": "2026-12-31"}).status_code == 400
    assert client.post("/api/calendar/editor/series/interval", json={**body, "confirm": True, "remove_end": "true"}).status_code == 400
    assert client.post("/api/calendar/editor/series/interval", json={**body, "confirm": True}).get_json()["saved"] is True
    assert writes == [{"frequency": "weekly", "remove_end": True}]


def test_series_interval_validation_and_writes(fixture):
    client, monkeypatch, _ = fixture
    writes = []
    monkeypatch.setattr(api.google_event_editor, "update_interval", lambda *args, **kwargs: writes.append(kwargs))
    body = {"account": "7", "calendar": "primary", "event": "e", "version": "v", "series_version": "s",
            "interval": 1, "frequency": "weekly", "confirm": True}

    # Assert empty weekdays rejected
    assert client.post("/api/calendar/editor/series/interval", json={**body, "weekdays": []}).status_code == 400
    assert len(writes) == 0

    # Assert duplicate monday rejected
    assert client.post("/api/calendar/editor/series/interval", json={**body, "weekdays": ["monday", "monday"]}).status_code == 400
    assert len(writes) == 0

    # Assert invalid weekday rejected
    assert client.post("/api/calendar/editor/series/interval", json={**body, "weekdays": ["notaday"]}).status_code == 400
    assert len(writes) == 0

    # Assert daily frequency rejected (when weekdays are provided)
    assert client.post("/api/calendar/editor/series/interval", json={**body, "frequency": "daily", "weekdays": ["monday"]}).status_code == 400
    assert len(writes) == 0

    # Assert valid weekdays succeed
    response = client.post("/api/calendar/editor/series/interval", json={**body, "weekdays": ["monday", "friday"]})
    assert response.status_code == 200
    assert response.get_json()["saved"] is True

    # Assert forwarded weekdays list matches
    assert response.status_code == 200
    assert writes == [{"frequency": "weekly", "weekdays": ["monday", "friday"]}]


def test_occurrence_count_validation_and_writes(fixture):
    client, monkeypatch, _ = fixture
    writes = []
    monkeypatch.setattr(api.google_event_editor, "update_interval", lambda *args, **kwargs: writes.append(kwargs))
    body = {"account": "7", "calendar": "primary", "event": "e", "version": "v", "series_version": "s",
            "interval": 1, "frequency": "weekly", "confirm": True}

    # Assert occurrence_count zero rejected
    assert client.post("/api/calendar/editor/series/interval", json={**body, "occurrence_count": 0}).status_code == 400
    assert len(writes) == 0

    # Assert occurrence_count 10000 rejected
    assert client.post("/api/calendar/editor/series/interval", json={**body, "occurrence_count": 10000}).status_code == 400
    assert len(writes) == 0

    # Assert conflict with end_date rejected
    assert client.post("/api/calendar/editor/series/interval", json={**body, "occurrence_count": 5, "end_date": "2026-12-31"}).status_code == 400
    assert len(writes) == 0

    # Assert conflict with remove_end rejected
    assert client.post("/api/calendar/editor/series/interval", json={**body, "occurrence_count": 5, "remove_end": True}).status_code == 400
    assert len(writes) == 0

    # Assert valid occurrence_count 5 succeeds
    response = client.post("/api/calendar/editor/series/interval", json={**body, "occurrence_count": 5})
    assert response.status_code == 200
    assert response.get_json()["saved"] is True
    assert writes == [{"frequency": "weekly", "occurrence_count": 5}]


@pytest.mark.parametrize("code, expected", [("invalid_grant", 403), ("temporarily_unavailable", 502)])
def test_calendar_refresh_error_is_actionable_without_echoing_credentials(fixture, code, expected):
    from google.auth.exceptions import RefreshError

    client, monkeypatch, _ = fixture

    def failed(*args, **kwargs):
        raise RefreshError("private-provider-message", {"error": code, "echo": "private-details"})

    monkeypatch.setattr(api.google_event_editor, "list_calendars", failed)
    response = client.get("/api/calendar/editor/calendars?account=7&provider=google")
    assert response.status_code == expected
    assert ("Reconnect Google Calendar" in response.get_json()["message"]) == (expected == 403)
    assert "private" not in response.get_data(as_text=True)
