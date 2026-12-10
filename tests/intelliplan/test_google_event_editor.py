from types import SimpleNamespace

import pytest

from intelliplan.services import google_event_editor as editor


class Request:
    def __init__(self, result):
        self.result = result
        self.headers = {}

    def execute(self):
        return self.result


class Events:
    def __init__(self):
        self.calls = []
        self.patch_request = Request({"id": "occurrence"})
        self.current = {"id": "occurrence", "etag": '"v1"',
                        "start": {"dateTime": "2026-12-02T14:00:00-08:00"},
                        "end": {"dateTime": "2026-12-02T15:00:00-08:00"}}

    def list(self, **kwargs):
        if kwargs["singleEvents"] is False:
            return Request({"items": [{"id": "series"}]})
        self.calls.append(kwargs)
        if kwargs["pageToken"] is None:
            return Request({"items": [{"id": "occurrence", "etag": '"v1"',
                                       "summary": "Practice", "start": {"dateTime": "2026-12-02T14:00:00-08:00"},
                                       "end": {"dateTime": "2026-12-02T15:00:00-08:00"},
                                       "recurringEventId": "series",
                                       "htmlLink": "https://www.google.com/calendar/event?eid=synthetic"}], "nextPageToken": "p2"})
        return Request({"items": []})

    def patch(self, **kwargs):
        self.calls.append(kwargs)
        return self.patch_request

    def get(self, **kwargs):
        return Request(self.current)


def test_lists_occurrences_across_pages_with_versions():
    events = Events()
    service = SimpleNamespace(events=lambda: events)
    rows = editor.list_events(service, "calendar", "2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z")
    assert len(rows) == 1 and rows[0]["series_id"] == "series" and rows[0]["version"] == '"v1"'
    assert rows[0]["event_url"] == "https://www.google.com/calendar/event?eid=synthetic"
    assert "htmlLink" in events.calls[0]["fields"]
    assert events.calls[0]["singleEvents"] is True and events.calls[1]["pageToken"] == "p2"


def test_update_only_selected_occurrence_with_conditional_version():
    events = Events()
    service = SimpleNamespace(events=lambda: events)
    editor.update_times(service, "calendar", "occurrence", '"v1"',
                        "2026-12-02T14:00:00-08:00", "2026-12-02T14:30:00-08:00", "America/Los_Angeles")
    assert events.patch_request.headers["If-Match"] == '"v1"'
    assert events.calls[0]["eventId"] == "occurrence"
    assert set(events.calls[0]["body"]) == {"start", "end"}
    assert events.calls[0]["sendUpdates"] == "all"


def test_invalid_time_does_not_send_provider_write():
    events = Events()
    with pytest.raises(ValueError):
        editor.update_times(SimpleNamespace(events=lambda: events), "calendar", "occurrence", '"v1"',
                            "2026-03-08T02:30:00-08:00", "2026-03-08T04:00:00-07:00", "America/Los_Angeles")
    assert not events.calls


def test_provider_conflict_is_not_reported_as_success():
    class ConflictRequest(Request):
        def execute(self):
            raise RuntimeError("precondition failed")

    events = Events()
    events.patch_request = ConflictRequest(None)
    with pytest.raises(RuntimeError, match="precondition failed"):
        editor.update_times(SimpleNamespace(events=lambda: events), "calendar", "occurrence", '"v1"',
                            "2026-12-02T14:00:00-08:00", "2026-12-02T14:30:00-08:00", "America/Los_Angeles")
    assert events.patch_request.headers["If-Match"] == '"v1"'


def test_timed_edit_preserves_source_zone_when_device_zone_differs():
    events = Events()
    events.current["start"]["timeZone"] = "America/Los_Angeles"
    events.current["end"]["timeZone"] = "America/Los_Angeles"
    editor.update_times(SimpleNamespace(events=lambda: events), "calendar", "occurrence", '"v1"',
                        "2026-12-02T22:00:00+00:00", "2026-12-02T22:30:00+00:00", "UTC")
    assert events.calls[0]["body"]["start"] == {"dateTime": "2026-12-02T14:00:00-08:00", "timeZone": "America/Los_Angeles"}
    assert events.calls[0]["body"]["end"] == {"dateTime": "2026-12-02T14:30:00-08:00", "timeZone": "America/Los_Angeles"}


def test_repeated_page_token_is_an_error():
    with pytest.raises(editor.CalendarIncomplete):
        list(editor._pages(lambda page: Request({"items": [], "nextPageToken": "same"})))


def test_calendar_listing_keeps_only_writable_calendars():
    class Calendars:
        def list(self, **kwargs):
            assert kwargs["minAccessRole"] == "writer"
            return Request({"items": [{"id": "a", "summary": "Work", "accessRole": "writer"},
                                      {"id": "b", "summary": "Read only", "accessRole": "reader"}]})

    service = SimpleNamespace(calendarList=lambda: Calendars())
    assert editor.list_calendars(service, list_scope=True) == [{"id": "a", "name": "Work"}]
    assert editor.list_calendars(service, list_scope=False) == [{"id": "primary", "name": "Primary calendar"}]


@pytest.mark.parametrize("change", [
    {"etag": '"new"'}, {"status": "cancelled"}, {"eventType": "outOfOffice"}, {"locked": True},
    {"start": {"date": "2026-12-02"}}, {"recurrence": ["RRULE:FREQ=DAILY"]},
])
def test_changed_or_unsupported_event_is_not_written(change):
    events = Events()
    events.current.update(change)
    with pytest.raises(editor.EventChanged):
        editor.update_times(SimpleNamespace(events=lambda: events), "calendar", "occurrence", '"v1"',
                            "2026-12-02T14:00:00-08:00", "2026-12-02T14:30:00-08:00", "America/Los_Angeles")
    assert not events.calls


def test_series_interval_preserves_rule_components_and_excluded_dates():
    class SeriesEvents(Events):
        def __init__(self):
            super().__init__()
            self.current["recurringEventId"] = "series"
            self.patch_request = Request({"id": "series"})

        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": '"series-v1"',
                                "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=12", "EXDATE:20261214T220000Z"]})
            return Request(self.current)

    events = SeriesEvents()
    service = SimpleNamespace(events=lambda: events)
    info = editor.series_details(service, "cal", "occurrence", '"v1"')
    assert info["frequency"] == "weekly" and info["interval"] == 1
    editor.update_interval(service, "cal", "occurrence", '"v1"', '"series-v1"', 2)
    assert events.calls[0]["eventId"] == "series"
    assert events.calls[0]["body"] == {"recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=12;INTERVAL=2", "EXDATE:20261214T220000Z"]}
    assert events.patch_request.headers["If-Match"] == '"series-v1"'


@pytest.fixture
def timed_series():
    class SeriesEvents(Events):
        def __init__(self):
            super().__init__()
            self.current['recurringEventId'] = 'series'
            self.patch_request = Request({'id': 'series'})
            self.recurrence = ['RRULE:FREQ=WEEKLY']
            self.scan_calls = []
            self.scan_pages = {None: {'items': [{'id': 'series'}]}}

        def list(self, **kwargs):
            self.scan_calls.append(kwargs)
            return Request(self.scan_pages[kwargs['pageToken']])

        def get(self, **kwargs):
            if kwargs['eventId'] == 'series':
                return Request({'id': 'series', 'etag': '"s1"', 'recurrence': self.recurrence,
                                'start': {'dateTime': '2026-12-02T14:00:00-08:00', 'timeZone': 'America/Los_Angeles'},
                                'end': {'dateTime': '2026-12-02T15:00:00-08:00', 'timeZone': 'America/Los_Angeles'}})
            return Request(self.current)

    return SeriesEvents()


@pytest.mark.parametrize('recurrence', ['RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=WE',
                                        'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4'])
def test_future_weekly_series_date_preserves_count_and_checks_exceptions(timed_series, monkeypatch, recurrence):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2026, 12, 2))

    events = timed_series
    events.recurrence = [recurrence]
    service = SimpleNamespace(events=lambda: events)
    args = (service, 'cal', 'occurrence', '"v1"', '"s1"')
    info = editor.series_details(*args[:4])
    assert editor.series_time_preview(info)['min_start_date'] == '2026-12-02'

    original = events.recurrence
    events.recurrence = ['RRULE:FREQ=WEEKLY;BYDAY=WE,FR']
    assert 'min_start_date' not in editor.series_time_preview(editor.series_details(*args[:4]))
    with pytest.raises(editor.UnsupportedEvent, match='first date'):
        editor.update_series_time(*args, '14:00', 60, start_date='2026-12-04')
    events.recurrence = original
    with pytest.raises(ValueError, match='after today'):
        editor.update_series_time(*args, '14:00', 60, start_date='2026-12-01')
    with pytest.raises(editor.UnsupportedEvent, match='clock change'):
        editor.update_series_time(*args, '02:30', 60, start_date='2027-03-14')

    events.scan_pages[None]['items'].append({'id': 'exception', 'recurringEventId': 'series'})
    with pytest.raises(editor.UnsupportedEvent, match='changed or cancelled'):
        editor.update_series_time(*args, '14:00', 60, start_date='2026-12-04')
    assert not events.calls

    events.scan_pages[None]['items'].pop()
    editor.update_series_time(*args, '14:00', 60, start_date='2026-12-04')
    assert events.patch_request.headers['If-Match'] == '"s1"'
    assert events.calls[0]['body'] == {
        'start': {'dateTime': '2026-12-04T14:00:00-08:00', 'timeZone': 'America/Los_Angeles'},
        'end': {'dateTime': '2026-12-04T15:00:00-08:00', 'timeZone': 'America/Los_Angeles'},
        'recurrence': ['RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=FR'],
    }

    events.calls.clear()
    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2026, 12, 3))
    with pytest.raises(editor.UnsupportedEvent, match='first date'):
        editor.update_series_time(*args, '14:00', 60, start_date='2026-12-04')
    assert not events.calls


@pytest.mark.parametrize('until,max_start_date', [
    ('20261205T075959Z', '2026-12-04'),
    ('20270314T065959Z', None),
    ('20261205T180000Z', None),
])
def test_timed_series_date_preserves_local_end_of_day_cutoff(
        monkeypatch, timed_series, until, max_start_date):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2026, 12, 2))
    events = timed_series
    events.recurrence = [f'RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL={until}']
    args = (SimpleNamespace(events=lambda: events), 'cal', 'occurrence', '"v1"', '"s1"')
    preview = editor.series_time_preview(editor.series_details(*args[:4]))
    assert preview.get('max_start_date') == max_start_date
    if max_start_date is None:
        assert 'min_start_date' not in preview
        with pytest.raises(editor.UnsupportedEvent, match='first date'):
            editor.update_series_time(*args, '09:00', 60, start_date='2026-12-05')
        assert not events.calls
        return

    with pytest.raises(ValueError, match='on or before 2026-12-04'):
        editor.update_series_time(*args, '09:00', 60, start_date='2026-12-05')
    assert not events.calls
    editor.update_series_time(*args, '09:00', 60, start_date=max_start_date)
    (write,) = events.calls
    assert write['body']['recurrence'] == [f'RRULE:FREQ=WEEKLY;BYDAY=FR;UNTIL={until}']
    assert write['body']['start']['dateTime'] == '2026-12-04T09:00:00-08:00'
    assert events.patch_request.headers['If-Match'] == '"s1"'


def test_series_time_updates_only_master_with_reviewed_versions(timed_series):
    events = timed_series
    service = SimpleNamespace(events=lambda: events)
    info = editor.series_details(service, 'cal', 'occurrence', '"v1"')
    assert editor.series_time_preview(info) == {'wall_time': '14:00', 'duration_minutes': 60, 'zone': 'America/Los_Angeles'}
    with pytest.raises(editor.EventChanged):
        editor.update_series_time(service, 'cal', 'occurrence', '"v1"', '"old"', '10:30', 45)
    assert not events.calls
    editor.update_series_time(service, 'cal', 'occurrence', '"v1"', '"s1"', '10:30', 45)
    assert events.patch_request.headers['If-Match'] == '"s1"'
    assert events.calls[0]['eventId'] == 'series'
    assert events.scan_calls == [{
        'calendarId': 'cal', 'singleEvents': False, 'showDeleted': True, 'showHiddenInvitations': True, 'maxResults': 2500,
        'pageToken': None, 'fields': 'items(id,recurringEventId),nextPageToken',
    }]
    assert events.calls[0]['body'] == {
        'start': {'dateTime': '2026-12-02T10:30:00-08:00', 'timeZone': 'America/Los_Angeles'},
        'end': {'dateTime': '2026-12-02T11:15:00-08:00', 'timeZone': 'America/Los_Angeles'}}
    events.calls.clear()
    events.current['etag'] = '"changed"'
    with pytest.raises(editor.EventChanged):
        editor.update_series_time(service, 'cal', 'occurrence', '"v1"', '"s1"', '10:30', 45)
    assert not events.calls


@pytest.mark.parametrize('recurrence', [
    pytest.param(['RRULE:FREQ=WEEKLY', 'EXDATE:20261209T220000Z'], id='excluded-date'),
    pytest.param(['RRULE:FREQ=WEEKLY', 'RDATE;TZID=America/Los_Angeles:20261210T140000'], id='extra-date'),
    pytest.param(['RRULE:FREQ=WEEKLY;BYHOUR=14'], id='fixed-hour'),
    pytest.param(['RRULE:FREQ=WEEKLY;BYMINUTE=0,30'], id='fixed-minute'),
    pytest.param(['RRULE:FREQ=WEEKLY;BYSECOND=0'], id='fixed-second'),
    pytest.param(['RRULE:FREQ=WEEKLY;UNTIL=20261209T220000Z'], id='midday-cutoff'),
    pytest.param(['RRULE:FREQ=WEEKLY;UNTIL=20261209T235959Z'], id='utc-midnight-is-not-local-midnight'),
    pytest.param(['RRULE:FREQ=WEEKLY;UNTIL=20261209T235959'], id='floating-cutoff'),
    pytest.param(['RRULE:FREQ=WEEKLY;UNTIL=20261209'], id='date-only-cutoff-on-timed-event'),
    pytest.param(['RRULE:FREQ=WEEKLY;COUNT=2;UNTIL=20261210T075959Z'], id='conflicting-end-rules'),
    pytest.param(['RRULE:FREQ=WEEKLY;X-UNKNOWN=1'], id='unknown-rule-part'),
])
def test_series_clock_change_refuses_time_sensitive_rules_but_allows_duration(timed_series, recurrence):
    timed_series.recurrence = recurrence
    service = SimpleNamespace(events=lambda: timed_series)
    args = (service, 'cal', 'occurrence', '"v1"', '"s1"')
    with pytest.raises(editor.UnsupportedEvent, match='Change the start time'):
        editor.update_series_time(*args, '18:00', 30)
    assert not timed_series.calls

    editor.update_series_time(*args, '14:00', 30)
    assert timed_series.patch_request.headers['If-Match'] == '"s1"'
    assert [(call['eventId'], call['body']) for call in timed_series.calls] == [
        ('series', {'end': {'dateTime': '2026-12-02T14:30:00-08:00', 'timeZone': 'America/Los_Angeles'}})
    ]


@pytest.mark.parametrize('end_rule', ['COUNT=2', 'UNTIL=20261210T075959Z', 'UNTIL=20270701T065959Z'])
def test_series_clock_change_accepts_day_based_rules(timed_series, end_rule):
    timed_series.recurrence = [f'RRULE:FREQ=WEEKLY;BYDAY=WE;{end_rule}']
    service = SimpleNamespace(events=lambda: timed_series)
    editor.update_series_time(service, 'cal', 'occurrence', '"v1"', '"s1"', '18:00', 30)

    assert timed_series.calls[0]['body'] == {
        'start': {'dateTime': '2026-12-02T18:00:00-08:00', 'timeZone': 'America/Los_Angeles'},
        'end': {'dateTime': '2026-12-02T18:30:00-08:00', 'timeZone': 'America/Los_Angeles'},
    }


@pytest.mark.parametrize('exception_id', ['edited-occurrence', 'cancelled-occurrence'])
def test_series_clock_change_refuses_detached_exceptions_on_later_pages(timed_series, exception_id):
    # Google's cancelled resources can lack all event details other than identity and parent.
    timed_series.scan_pages = {
        None: {'items': [{'id': 'series'}, {'id': 'other', 'recurringEventId': 'different-series'}],
               'nextPageToken': 'p2'},
        'p2': {'items': [{'id': exception_id, 'recurringEventId': 'series'}]},
    }
    service = SimpleNamespace(events=lambda: timed_series)
    args = (service, 'cal', 'occurrence', '"v1"', '"s1"')
    with pytest.raises(editor.UnsupportedEvent, match='changed or cancelled occurrences'):
        editor.update_series_time(*args, '10:30', 45)
    assert not timed_series.calls
    assert [call['pageToken'] for call in timed_series.scan_calls] == [None, 'p2']

    editor.update_series_time(*args, '14:00', 45)
    assert set(timed_series.calls[0]['body']) == {'end'}
    assert len(timed_series.scan_calls) == 2


@pytest.mark.parametrize('exception_id', ['edited-occurrence', 'cancelled-occurrence'])
@pytest.mark.parametrize('interval, options', [
    (2, {}),
    (1, {'frequency': 'daily'}),
    (1, {'weekdays': ['wednesday', 'friday']}),
    (1, {'end_date': '2026-12-16'}),
    (1, {'occurrence_count': 2}),
    (1, {'remove_end': True}),
])
def test_series_rule_change_refuses_detached_exceptions_on_later_pages(timed_series, exception_id, interval, options):
    timed_series.recurrence = ['RRULE:FREQ=WEEKLY;INTERVAL=1;COUNT=10']
    timed_series.scan_pages = {
        None: {'items': [{'id': 'series'}], 'nextPageToken': 'p2'},
        'p2': {'items': [{'id': exception_id, 'recurringEventId': 'series'}]},
    }
    service = SimpleNamespace(events=lambda: timed_series)
    with pytest.raises(editor.UnsupportedEvent, match='changed or cancelled occurrences'):
        editor.update_interval(service, 'cal', 'occurrence', '"v1"', '"s1"', interval, **options)
    assert not timed_series.calls
    assert [call['pageToken'] for call in timed_series.scan_calls] == [None, 'p2']


def test_unchanged_series_rule_does_not_write_or_scan(timed_series):
    timed_series.recurrence = ['RRULE:FREQ=WEEKLY;INTERVAL=1']
    service = SimpleNamespace(events=lambda: timed_series)
    result = editor.update_interval(service, 'cal', 'occurrence', '"v1"', '"s1"', 1)
    assert result['id'] == 'series'
    assert not timed_series.calls and not timed_series.scan_calls


@pytest.mark.parametrize('pages', [
    pytest.param({None: {'items': []}}, id='missing-master'),
    pytest.param({None: {'items': [{'id': 'series'}], 'nextPageToken': False}}, id='malformed-token'),
    pytest.param({None: {'items': [{'id': 'series'}, {'id': 'event', 'recurringEventId': None}]}}, id='malformed-parent'),
    pytest.param({
        None: {'items': [{'id': 'series'}], 'nextPageToken': 'repeat'},
        'repeat': {'items': [], 'nextPageToken': 'repeat'},
    }, id='repeated-token'),
])
def test_series_clock_change_refuses_an_incomplete_exception_scan(timed_series, pages):
    timed_series.scan_pages = pages
    service = SimpleNamespace(events=lambda: timed_series)
    with pytest.raises(editor.UnsupportedEvent, match='could not verify'):
        editor.update_series_time(service, 'cal', 'occurrence', '"v1"', '"s1"', '10:30', 45)
    assert not timed_series.calls


def test_series_clock_change_refuses_to_write_past_page_limit(timed_series, monkeypatch):
    monkeypatch.setattr(editor, 'MAX_PAGES', 1)
    timed_series.scan_pages = {None: {'items': [{'id': 'series'}], 'nextPageToken': 'p2'}}
    service = SimpleNamespace(events=lambda: timed_series)
    with pytest.raises(editor.UnsupportedEvent, match='could not verify'):
        editor.update_series_time(service, 'cal', 'occurrence', '"v1"', '"s1"', '10:30', 45)
    assert not timed_series.calls


def test_series_time_preview_rejects_unsupported_or_ambiguous_master():
    master = {'start': {'dateTime': '2026-11-01T01:30:00-07:00', 'timeZone': 'America/Los_Angeles'},
              'end': {'dateTime': '2026-11-01T02:30:00-08:00', 'timeZone': 'America/Los_Angeles'}}
    assert editor.series_time_preview({'_master': master, 'is_new': False}) is None
    assert editor.series_time_preview({'_master': {'start': {'date': '2026-12-02'},
                                                  'end': {'date': '2026-12-03'}}, 'is_new': False}) is None


@pytest.fixture
def all_day_series():
    class SeriesEvents(Events):
        def __init__(self):
            super().__init__()
            self.current.update(recurringEventId='series', start={'date': '2028-03-06'}, end={'date': '2028-03-08'})
            self.master = {
                'id': 'series', 'etag': '"s1"',
                'start': {'date': '2028-02-28'}, 'end': {'date': '2028-03-01'},
                'recurrence': ['RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=12', 'EXDATE;VALUE=DATE:20280313'],
            }
            self.patch_request = Request({'id': 'series'})
            self.scan_pages = {None: {'items': [{'id': 'series'}]}}

        def list(self, **kwargs):
            return Request(self.scan_pages[kwargs['pageToken']])

        def get(self, **kwargs):
            assert kwargs['calendarId'] == 'cal'
            assert kwargs['eventId'] in {'occurrence', 'series'}
            return Request(self.master if kwargs['eventId'] == 'series' else self.current)

    events = SeriesEvents()
    return events, SimpleNamespace(events=lambda: events)


@pytest.mark.parametrize('recurrence', [
    ['RRULE:FREQ=DAILY;INTERVAL=2;COUNT=12'],
    ['RRULE:FREQ=WEEKLY;BYDAY=MO;INTERVAL=2;COUNT=12;WKST=SU'],
])
def test_all_day_move_requires_complete_exception_scan_and_preserves_rule(all_day_series, monkeypatch, recurrence):
    from datetime import date, timedelta
    from intelliplan.services import event_edit_times

    def minimum(zone):
        assert zone.utcoffset(None) == timedelta(hours=14)
        return date(2028, 2, 28)

    monkeypatch.setattr(event_edit_times, 'earliest_series_date', minimum)
    events, service = all_day_series
    events.master['recurrence'] = recurrence
    args = (service, 'cal', 'occurrence', '"v1"', '"s1"', 2)
    info = editor.series_details(*args[:4], zone='Pacific/Honolulu')
    assert editor.series_day_preview(info) == {'duration_days': 2, 'min_start_date': '2028-02-28'}
    with pytest.raises(ValueError, match='after today'):
        editor.update_series_days(*args, start_date='2028-02-27')
    events.scan_pages[None]['nextPageToken'] = 'more'
    events.scan_pages['more'] = {'items': [{'id': 'exception', 'recurringEventId': 'series'}]}
    with pytest.raises(editor.UnsupportedEvent, match='changed or cancelled'):
        editor.update_series_days(*args, start_date='2028-02-29')
    events.scan_pages['more'] = {'items': [], 'nextPageToken': 'more'}
    with pytest.raises(editor.UnsupportedEvent, match='could not verify'):
        editor.update_series_days(*args, start_date='2028-02-29')
    assert not events.calls
    events.scan_pages['more'] = {'items': []}
    editor.update_series_days(*args, start_date='2028-02-29')
    expected = {'start': {'date': '2028-02-29'}, 'end': {'date': '2028-03-02'}}
    if 'BYDAY=MO' in recurrence[0]:
        expected['recurrence'] = [recurrence[0].replace('BYDAY=MO', 'BYDAY=TU')]
    assert events.calls[0]['body'] == expected


@pytest.mark.parametrize('recurrence', [
    ['RRULE:FREQ=DAILY;UNTIL=20280227'],
    ['RRULE:FREQ=DAILY;UNTIL=20280315T075959Z'],
    ['RRULE:FREQ=DAILY;UNTIL=20280230'],
    ['RRULE:FREQ=DAILY;COUNT=12;UNTIL=20280315'],
    ['RRULE:FREQ=DAILY;COUNT=0'],
    ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'],
    ['RRULE:FREQ=WEEKLY;BYDAY=WE'],
    ['RRULE:FREQ=WEEKLY;WKST=WRONG'],
    ['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20280313'],
    ['RRULE:FREQ=DAILY', 'RDATE;VALUE=DATE:20280313'],
])
def test_all_day_move_refuses_unsafe_recurrence(all_day_series, monkeypatch, recurrence):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2028, 2, 28))
    events, service = all_day_series
    events.master['recurrence'] = recurrence
    args = (service, 'cal', 'occurrence', '"v1"', '"s1"', 2)
    assert 'min_start_date' not in editor.series_day_preview(editor.series_details(*args[:4]))
    with pytest.raises(editor.UnsupportedEvent, match='first date'):
        editor.update_series_days(*args, start_date='2028-02-29')
    assert not events.calls


def test_all_day_move_preserves_inclusive_date_cutoff(all_day_series, monkeypatch):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2028, 2, 28))
    events, service = all_day_series
    events.master['recurrence'] = ['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20280229']
    args = (service, 'cal', 'occurrence', '"v1"', '"s1"', 2)
    assert editor.series_day_preview(editor.series_details(*args[:4])) == {
        'duration_days': 2, 'min_start_date': '2028-02-28', 'max_start_date': '2028-02-29',
    }
    with pytest.raises(ValueError, match='on or before 2028-02-29'):
        editor.update_series_days(*args, start_date='2028-03-01')
    assert not events.calls
    editor.update_series_days(*args, start_date='2028-02-29')
    (write,) = events.calls
    assert write['body'] == {
        'start': {'date': '2028-02-29'}, 'end': {'date': '2028-03-02'},
        'recurrence': ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20280229'],
    }


@pytest.mark.parametrize(('days', 'end'), [(1, '2028-02-29'), (366, '2029-02-28')])
def test_series_days_updates_only_the_master_end(all_day_series, days, end):
    events, service = all_day_series
    info = editor.series_details(service, 'cal', 'occurrence', '"v1"')
    assert editor.series_day_preview(info) == {'duration_days': 2}
    assert editor.update_series_days(service, 'cal', 'occurrence', '"v1"', '"s1"', days) == {'id': 'series'}
    assert events.patch_request.headers['If-Match'] == '"s1"'
    assert events.calls == [{
        'calendarId': 'cal', 'eventId': 'series', 'sendUpdates': 'all',
        'body': {'end': {'date': end}},
    }]


@pytest.mark.parametrize(('version', 'series_version'), [('"stale"', '"s1"'), ('"v1"', '"stale"')])
def test_series_days_rejects_stale_versions(all_day_series, version, series_version):
    events, service = all_day_series
    with pytest.raises(editor.EventChanged):
        editor.update_series_days(service, 'cal', 'occurrence', version, series_version, 3)
    assert not events.calls


@pytest.mark.parametrize('days', [True, 0, 367, 2.0, '2'])
def test_series_days_rejects_invalid_duration(all_day_series, days):
    events, service = all_day_series
    with pytest.raises(ValueError, match='between 1 and 366 days'):
        editor.update_series_days(service, 'cal', 'occurrence', '"v1"', '"s1"', days)
    assert not events.calls


@pytest.mark.parametrize(('start', 'end'), [
    ({'dateTime': '2028-02-28T10:00:00Z'}, {'dateTime': '2028-02-28T11:00:00Z'}),
    ({'date': '2028-02-28', 'dateTime': '2028-02-28T10:00:00Z'}, {'date': '2028-03-01'}),
    ({'date': '2028-02-28'}, {'date': '2028-02-28'}),
    ({'date': '2028-02-28'}, {'date': '2028-02-30'}),
    ({'date': '2028-02-28'}, {'date': '2029-03-01'}),
])
def test_series_days_rejects_unsupported_master_dates(all_day_series, start, end):
    events, service = all_day_series
    events.master.update(start=start, end=end)
    info = editor.series_details(service, 'cal', 'occurrence', '"v1"')
    assert editor.series_day_preview(info) is None
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_series_days(service, 'cal', 'occurrence', '"v1"', '"s1"', 3)
    assert not events.calls


def test_series_days_rejects_a_nonrecurring_event(all_day_series):
    events, service = all_day_series
    del events.current['recurringEventId']
    info = editor.series_details(service, 'cal', 'occurrence', '"v1"')
    assert editor.series_day_preview(info) is None
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_series_days(service, 'cal', 'occurrence', '"v1"', '"v1"', 3)
    assert not events.calls


def test_series_days_rejects_an_unrepresentable_end(all_day_series):
    events, service = all_day_series
    events.master.update(start={'date': '9999-12-30'}, end={'date': '9999-12-31'})
    with pytest.raises(ValueError, match='ends on a valid date'):
        editor.update_series_days(service, 'cal', 'occurrence', '"v1"', '"s1"', 2)
    assert not events.calls


def test_series_days_requires_confirmation_from_the_master(all_day_series):
    events, service = all_day_series
    events.patch_request.result = {'id': 'occurrence'}
    with pytest.raises(editor.CalendarIncomplete):
        editor.update_series_days(service, 'cal', 'occurrence', '"v1"', '"s1"', 3)


def test_series_edit_refuses_stale_or_invalid_interval():
    class SeriesEvents(Events):
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": '"new"', "recurrence": ["RRULE:FREQ=DAILY"]})
            return Request({**self.current, "recurringEventId": "series"})
    events = SeriesEvents()
    service = SimpleNamespace(events=lambda: events)
    with pytest.raises(editor.EventChanged):
        editor.update_interval(service, "cal", "occurrence", '"v1"', '"old"', 2)
    with pytest.raises(ValueError):
        editor.update_interval(service, "cal", "occurrence", '"v1"', '"new"', True)
    assert not events.calls


def test_all_day_edit_preserves_date_boundaries_and_occurrence_identity():
    events = Events()
    events.current.update(start={"date": "2026-12-02"}, end={"date": "2026-12-03"}, recurringEventId="series")
    editor.update_dates(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', "2026-12-05", "2026-12-07")
    assert events.calls[0]["body"] == {"start": {"date": "2026-12-05"}, "end": {"date": "2026-12-07"}}
    assert events.calls[0]["eventId"] == "occurrence" and events.patch_request.headers["If-Match"] == '"v1"'


def test_all_day_edit_refuses_to_convert_timed_event():
    events = Events()
    with pytest.raises(editor.EventChanged):
        editor.update_dates(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', "2026-12-05", "2026-12-06")
    assert not events.calls


def test_simple_recurrence_can_change_frequency_without_losing_end():
    class SeriesEvents(Events):
        def __init__(self):
            super().__init__()
            self.patch_request = Request({"id": "series"})
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": '"s1"', "start": {"dateTime": "2026-12-02T14:00:00-08:00"},
                                "recurrence": ["RRULE:FREQ=DAILY;COUNT=12"]})
            return Request({**self.current, "recurringEventId": "series"})
    events = SeriesEvents()
    service = SimpleNamespace(events=lambda: events)
    info = editor.series_details(service, "cal", "occurrence", '"v1"')
    assert info["anchor_date"] == "2026-12-02" and "weekly" in info["frequencies"]
    editor.update_interval(service, "cal", "occurrence", '"v1"', '"s1"', 2, "weekly")
    assert events.calls[0]["body"] == {"recurrence": ["RRULE:FREQ=WEEKLY;COUNT=12;INTERVAL=2"]}


def test_complex_recurrence_does_not_silently_lose_specific_days():
    class SeriesEvents(Events):
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": '"s1"', "start": {"date": "2026-12-02"},
                                "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE"]})
            return Request({**self.current, "recurringEventId": "series"})
    events = SeriesEvents()
    service = SimpleNamespace(events=lambda: events)
    assert editor.series_details(service, "cal", "occurrence", '"v1"')["frequencies"] == ["weekly"]
    with pytest.raises(editor.EventChanged):
        editor.update_interval(service, "cal", "occurrence", '"v1"', '"s1"', 1, "monthly")
    assert not events.calls


def test_cancelled_instance_without_version_does_not_break_listing():
    class CancelledEvents:
        def list(self, **kwargs):
            return Request({"items": [{"status": "cancelled", "id": "old"}]})
    assert editor.list_events(SimpleNamespace(events=lambda: CancelledEvents()), "cal", "start", "end") == []


def test_one_time_event_can_become_a_series_without_changing_its_instant():
    events = Events()
    info = editor.series_details(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', zone="America/Los_Angeles")
    assert info["is_new"] is True and info["anchor_date"] == "2026-12-02"
    editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', '"v1"', 2,
                           frequency="weekly", zone="America/Los_Angeles")
    body = events.calls[0]["body"]
    assert body["recurrence"] == ["RRULE:FREQ=WEEKLY;INTERVAL=2"]
    assert body["start"] == {"dateTime": "2026-12-02T14:00:00-08:00", "timeZone": "America/Los_Angeles"}
    assert body["end"] == {"dateTime": "2026-12-02T15:00:00-08:00", "timeZone": "America/Los_Angeles"}
    assert events.patch_request.headers["If-Match"] == '"v1"'


def test_new_series_rejects_a_zone_that_does_not_match_the_event():
    events = Events()
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', '"v1"', 1,
                               frequency="daily", zone="UTC")
    assert not events.calls


def test_all_day_event_can_become_a_series_without_timed_fields():
    events = Events()
    events.current.update(start={"date": "2026-12-02"}, end={"date": "2026-12-03"})
    editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', '"v1"', 1, frequency="monthly")
    assert events.calls[0]["body"] == {"recurrence": ["RRULE:FREQ=MONTHLY;INTERVAL=1"]}


def test_end_date_converts_to_inclusive_utc_and_replaces_count():
    class SeriesEvents(Events):
        def __init__(self):
            super().__init__()
            self.patch_request = Request({"id": "series"})
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": "s1", "start": {"dateTime": "2026-03-01T10:00:00-08:00", "timeZone": "America/Los_Angeles"},
                                "recurrence": ["RRULE:FREQ=DAILY;COUNT=10"]})
            return Request({**self.current, "recurringEventId": "series"})
    events = SeriesEvents()
    editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', "s1", 1, end_date="2026-03-08")
    assert events.calls[0]["body"]["recurrence"] == ["RRULE:FREQ=DAILY;UNTIL=20260309T065959Z;INTERVAL=1"]


@pytest.mark.parametrize("end_rule", ["COUNT=10", "UNTIL=20261231"])
def test_remove_end_preserves_pattern_and_exceptions(end_rule):
    class SeriesEvents(Events):
        def __init__(self):
            super().__init__()
            self.patch_request = Request({"id": "series"})
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": "s1", "start": {"date": "2026-03-01"},
                    "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;" + end_rule, "EXDATE;VALUE=DATE:20260309"]})
            return Request({**self.current, "recurringEventId": "series"})
    events = SeriesEvents()
    editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', "s1", 2, remove_end=True)
    assert events.calls[0]["body"]["recurrence"] == ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2", "EXDATE;VALUE=DATE:20260309"]
    assert events.patch_request.headers["If-Match"] == "s1"


@pytest.mark.parametrize("options", [{"end_date": "2026-03-08"}, {"remove_end": True}])
def test_end_date_refuses_unconstrained_extra_dates(options):
    class SeriesEvents(Events):
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": "s1", "start": {"date": "2026-03-01"},
                                "recurrence": ["RRULE:FREQ=DAILY", "RDATE;VALUE=DATE:20270401"]})
            return Request({**self.current, "recurringEventId": "series"})
    events = SeriesEvents()
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', "s1", 1, **options)
    assert not events.calls


def test_new_all_day_repeat_accepts_an_inclusive_last_date():
    events = Events()
    events.current.update(start={"date": "2026-12-02"}, end={"date": "2026-12-03"})
    editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', '"v1"',
                           1, frequency="daily", end_date="2026-12-05")
    assert events.calls[0]["body"]["recurrence"] == ["RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=20261205"]


def test_repeat_end_before_first_day_never_writes():
    events = Events()
    events.current.update(start={"date": "2026-12-02"}, end={"date": "2026-12-03"})
    with pytest.raises(ValueError):
        editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', '"v1"',
                               1, frequency="daily", end_date="2026-12-01")
    assert not events.calls


@pytest.mark.parametrize("weekdays", [
    pytest.param(["wednesday", "friday"], id="includes-series-start"),
    pytest.param(["monday", "friday"], id="omits-series-start"),
])
def test_update_interval_with_weekdays_and_exdate(weekdays):
    class SeriesEvents(Events):
        def __init__(self):
            super().__init__()
            self.current.update(recurringEventId="series",
                                start={"date": "2026-12-07"}, end={"date": "2026-12-08"})
            self.patch_request = Request({"id": "series"})

        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": '"series-v1"',
                                "start": {"date": "2026-12-02"}, "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=12", "EXDATE;VALUE=DATE:20261216"]})
            return Request(self.current)

    events = SeriesEvents()
    service = SimpleNamespace(events=lambda: events)
    args = (service, "cal", "occurrence", '"v1"', '"series-v1"', 1)
    if "wednesday" not in weekdays:
        with pytest.raises(editor.UnsupportedEvent, match="Include Wednesday"):
            editor.update_interval(*args, weekdays=weekdays)
        assert not events.calls
    else:
        editor.update_interval(*args, weekdays=weekdays)
        assert events.calls[0]["body"] == {"recurrence": ["RRULE:FREQ=WEEKLY;COUNT=12;BYDAY=WE,FR;INTERVAL=1", "EXDATE;VALUE=DATE:20261216"]}


def test_update_interval_refuses_mismatched_weekdays():
    class SeriesEvents(Events):
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": "s1", "start": {"date": "2026-03-01"},
                                "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE", "RDATE;VALUE=DATE:20270401"]})
            return Request({**self.current, "recurringEventId": "series"})
    events = SeriesEvents()
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', "s1", 1, weekdays=["monday", "friday"])
    assert not events.calls


def test_one_time_all_day_event_to_weekly_series_with_weekdays():
    events = Events()
    events.current.update(start={"date": "2026-12-02"}, end={"date": "2026-12-03"})
    editor.update_interval(
        SimpleNamespace(events=lambda: events),
        "cal", "occurrence", '"v1"', '"v1"', 1,
        frequency="weekly", weekdays=["monday", "wednesday", "friday"], zone="America/Los_Angeles"
    )
    body = events.calls[0]["body"]
    assert body["recurrence"] == ["RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR"]


@pytest.mark.parametrize(("start", "end"), [
    pytest.param({"date": "2026-12-02"}, {"date": "2026-12-03"}, id="all-day"),
    pytest.param({"dateTime": "2026-12-02T18:00:00-08:00"}, {"dateTime": "2026-12-02T19:00:00-08:00"}, id="timed"),
])
def test_one_time_event_rejects_weekdays_that_omit_local_start(start, end):
    events = Events()
    events.current.update(start=start, end=end)
    with pytest.raises(editor.UnsupportedEvent, match="Include Wednesday"):
        editor.update_interval(
            SimpleNamespace(events=lambda: events),
            "cal", "occurrence", '"v1"', '"v1"', 1,
            frequency="weekly", weekdays=["monday", "thursday", "friday"], zone="America/Los_Angeles",
        )
    assert not events.calls


def test_update_interval_with_occurrence_count():
    class SeriesEvents(Events):
        def __init__(self):
            super().__init__()
            self.patch_request = Request({"id": "series"})
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({
                    "id": "series",
                    "etag": "s1",
                    "start": {"date": "2026-03-01"},
                    "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260401", "EXDATE;VALUE=DATE:20260309"]
                })
            return Request({**self.current, "recurringEventId": "series"})

    events = SeriesEvents()
    editor.update_interval(
        SimpleNamespace(events=lambda: events),
        "cal",
        "occurrence",
        '"v1"',
        "s1",
        1,
        occurrence_count=5
    )

    assert events.patch_request.headers["If-Match"] == "s1"
    assert events.calls[0]["body"]["recurrence"] == ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5;INTERVAL=1", "EXDATE;VALUE=DATE:20260309"]


def test_update_interval_with_daily_frequency_and_count():
    events = Events()
    events.current.update(start={"date": "2026-12-02"}, end={"date": "2026-12-03"})
    editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', '"v1"', 1, frequency="daily", occurrence_count=5)
    assert events.calls[0]["body"]["recurrence"] == ["RRULE:FREQ=DAILY;INTERVAL=1;COUNT=5"]


@pytest.mark.parametrize("invalid_count", [True, 0, 10000])
def test_update_interval_invalid_count(invalid_count):
    events = Events()
    events.current.update(start={"date": "2026-12-02"}, end={"date": "2026-12-03"})
    with pytest.raises(ValueError):
        editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', '"v1"', 1, frequency="daily", occurrence_count=invalid_count)
    assert not events.calls


def test_update_interval_with_occurrence_count_raises_unsupported_event():
    class SeriesEvents(Events):
        def get(self, **kwargs):
            if kwargs["eventId"] == "series":
                return Request({"id": "series", "etag": "s1", "start": {"date": "2027-01-01"},
                                "recurrence": ["RRULE:FREQ=WEEKLY", "RDATE;VALUE=DATE:20270401"]})
            return Request({**self.current, "recurringEventId": "series"})
    events = SeriesEvents()
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_interval(SimpleNamespace(events=lambda: events), "cal", "occurrence", '"v1"', "s1", 1, occurrence_count=5)
    assert not events.calls
