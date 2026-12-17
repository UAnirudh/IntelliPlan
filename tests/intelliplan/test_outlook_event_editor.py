from types import SimpleNamespace

import pytest

from intelliplan.services import outlook_event_editor as editor


@pytest.fixture
def outlook_all_day_series(monkeypatch):
    occurrence = {"id": "occurrence", "@odata.etag": 'W/"v1"', "type": "occurrence",
                  "seriesMasterId": "series", "isAllDay": True,
                  "start": {"dateTime": "2026-03-15T07:00:00", "timeZone": "UTC"}}
    master = {"id": "series", "@odata.etag": 'W/"s1"', "type": "seriesMaster", "isAllDay": True,
              "cancelledOccurrences": [], "exceptionOccurrences": [],
              "start": {"dateTime": "2026-03-08T08:00:00.0000000", "timeZone": "UTC"},
              "end": {"dateTime": "2026-03-09T07:00:00.0000000", "timeZone": "UTC"},
              "originalStartTimeZone": "Pacific Standard Time", "originalEndTimeZone": "Pacific Standard Time",
              "recurrence": {"pattern": {"type": "weekly", "interval": 1, "daysOfWeek": ["sunday"]},
                             "range": {"type": "numbered", "startDate": "2026-03-08",
                                       "recurrenceTimeZone": "Pacific Standard Time", "numberOfOccurrences": 5}}}

    def get(token, path, params=None):
        if path.endswith("/series"):
            assert {"cancelledOccurrences", "exceptionOccurrences"} <= set(params["$select"].split(","))
            assert params["$expand"] == "exceptionOccurrences"
            return master
        return occurrence

    monkeypatch.setattr(editor.graph, "graph_get", get)
    return occurrence, master


@pytest.mark.parametrize("days,expected_end", [(2, "2026-03-10"), (366, "2027-03-09")])
def test_all_day_series_duration_uses_master_calendar_dates(monkeypatch, outlook_all_day_series, days, expected_end):
    calls = []

    def patch(url, **kwargs):
        calls.append((url, kwargs))
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "series"})

    monkeypatch.setattr(editor.requests, "patch", patch)
    token = {"access_token": "synthetic"}
    info = editor.series_details(token, "cal", "occurrence", 'W/"v1"')
    assert editor.series_day_preview(info) == {"duration_days": 1}
    assert editor.update_series_days(token, "cal", "occurrence", 'W/"v1"', 'W/"s1"', days) == {"id": "series"}
    (url, request), = calls
    assert url.endswith("/me/calendars/cal/events/series")
    assert request["headers"]["If-Match"] == 'W/"s1"'
    assert request["allow_redirects"] is False
    assert request["json"] == {
        "start": {"dateTime": "2026-03-08T00:00:00", "timeZone": "Pacific Standard Time"},
        "end": {"dateTime": expected_end + "T00:00:00", "timeZone": "Pacific Standard Time"},
    }


@pytest.mark.parametrize("pattern_type", ["daily", "weekly"])
def test_all_day_move_preserves_numbered_recurrence(monkeypatch, outlook_all_day_series, pattern_type):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, "earliest_series_date", lambda zone: date(2026, 3, 8))
    _, master = outlook_all_day_series
    pattern = {"type": pattern_type, "interval": 2}
    if pattern_type == "weekly":
        pattern.update(daysOfWeek=["sunday"], firstDayOfWeek="monday")
    master["recurrence"]["pattern"] = pattern
    requests = []
    def patch(url, **kwargs):
        requests.append(kwargs)
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "series"})

    monkeypatch.setattr(editor.requests, "patch", patch)
    args = ({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"', 'W/"s1"', 2)
    with pytest.raises(ValueError, match="after today"):
        editor.update_series_days(*args, start_date="2026-03-07")
    assert not requests
    editor.update_series_days(*args, start_date="2027-03-13")
    payload = requests[0]["json"]
    assert payload["start"] == {"dateTime": "2027-03-13T00:00:00", "timeZone": "Pacific Standard Time"}
    assert payload["end"] == {"dateTime": "2027-03-15T00:00:00", "timeZone": "Pacific Standard Time"}
    assert payload["recurrence"]["range"] == {
        "type": "numbered", "startDate": "2027-03-13", "recurrenceTimeZone": "Pacific Standard Time",
        "numberOfOccurrences": 5,
    }
    if pattern_type == "weekly":
        assert payload["recurrence"]["pattern"] == {**pattern, "daysOfWeek": ["saturday"]}
    else:
        assert payload["recurrence"]["pattern"] == pattern


@pytest.mark.parametrize("all_day", [True, False])
def test_date_bounded_outlook_move_preserves_inclusive_end(monkeypatch, outlook_all_day_series, all_day):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2026, 3, 8))
    _, master = outlook_all_day_series
    master["isAllDay"] = all_day
    if not all_day:
        master["start"]["dateTime"] = "2026-03-08T17:00:00"
        master["end"]["dateTime"] = "2026-03-08T18:00:00"
    bounds = {"type": "endDate", "startDate": "2026-03-08", "endDate": "2026-03-09",
              "recurrenceTimeZone": "Pacific Standard Time"}
    master["recurrence"]["range"] = bounds
    calls = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        calls.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None,
                                                json=lambda: {"id": "series"})))
    args = ({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"', 'W/"s1"')
    info = editor.series_details(*args[:4])
    if all_day:
        preview = editor.series_day_preview(info)
        update, changes = editor.update_series_days, (2,)
    else:
        preview = editor.series_time_preview(info)
        update, changes = editor.update_series_time, ("10:30", 45)
    assert preview["min_start_date"] == "2026-03-08"
    assert preview["max_start_date"] == "2026-03-09"
    with pytest.raises(ValueError, match="on or before 2026-03-09"):
        update(*args, *changes, start_date="2026-03-10")
    assert not calls
    update(*args, *changes, start_date="2026-03-09")
    (write,) = calls
    assert write["headers"]["If-Match"] == 'W/"s1"'
    assert write["json"]["recurrence"]["range"] == {**bounds, "startDate": "2026-03-09"}
    assert write["json"]["recurrence"]["pattern"]["daysOfWeek"] == ["monday"]


@pytest.mark.parametrize("pattern_changes,range_changes", [
    ({"daysOfWeek": ["sunday", "monday"]}, {}),
    ({"firstDayOfWeek": "unknown"}, {}),
    ({}, {"type": "endDate", "endDate": "2026-03-07"}),
    ({}, {"type": "endDate", "endDate": "20260322"}),
    ({}, {"numberOfOccurrences": True}),
    ({}, {"numberOfOccurrences": 0}),
])
def test_all_day_move_refuses_unsupported_recurrence(
        monkeypatch, outlook_all_day_series, pattern_changes, range_changes):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, "earliest_series_date", lambda zone: date(2026, 3, 8))
    _, master = outlook_all_day_series
    master["recurrence"]["pattern"].update(pattern_changes)
    master["recurrence"]["range"].update(range_changes)
    monkeypatch.setattr(editor.requests, "patch", lambda *a, **kw: pytest.fail("unexpected write"))
    args = ({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"', 'W/"s1"', 2)
    assert editor.series_day_preview(editor.series_details(*args[:4])) == {"duration_days": 1}
    with pytest.raises(editor.UnsupportedEvent, match="first date"):
        editor.update_series_days(*args, start_date="2027-03-13")


@pytest.mark.parametrize("start_date,days", [("2011-12-30", 1), ("2011-12-29", 1)])
def test_all_day_move_rejects_nonexistent_midnight(monkeypatch, outlook_all_day_series, start_date, days):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, "earliest_series_date", lambda zone: date(2011, 12, 28))
    _, master = outlook_all_day_series
    master.update(originalStartTimeZone="Pacific/Apia", originalEndTimeZone="Pacific/Apia",
                  start={"dateTime": "2011-12-28T10:00:00", "timeZone": "UTC"},
                  end={"dateTime": "2011-12-29T10:00:00", "timeZone": "UTC"})
    master["recurrence"]["pattern"] = {"type": "daily", "interval": 1}
    master["recurrence"]["range"].update(startDate="2011-12-28", recurrenceTimeZone="Pacific/Apia")
    monkeypatch.setattr(editor.requests, "patch", lambda *a, **kw: pytest.fail("unexpected write"))
    args = ({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"', 'W/"s1"')
    assert "min_start_date" in editor.series_day_preview(editor.series_details(*args[:4]))
    with pytest.raises(editor.UnsupportedEvent, match="valid series dates"):
        editor.update_series_days(*args, days, start_date=start_date)


@pytest.mark.parametrize("stale_event,stale_series", [(True, False), (False, True)])
def test_all_day_series_duration_requires_both_current_versions(
        monkeypatch, outlook_all_day_series, stale_event, stale_series):
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))
    with pytest.raises(editor.EventChanged):
        editor.update_series_days({"access_token": "synthetic"}, "cal", "occurrence",
                                  'W/"old"' if stale_event else 'W/"v1"', 'W/"old"' if stale_series else 'W/"s1"', 2)


@pytest.mark.parametrize("days", [False, 0, 367, "2"])
def test_all_day_series_duration_rejects_invalid_input_before_reading(monkeypatch, days):
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: pytest.fail("unexpected read"))
    with pytest.raises(ValueError, match="between 1 and 366 days"):
        editor.update_series_days({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"', 'W/"s1"', days)


@pytest.mark.parametrize("master_changes,range_changes", [
    ({"isAllDay": False}, {}),
    ({"originalEndTimeZone": "UTC"}, {}),
    ({"end": {"dateTime": "2026-03-09T07:30:00", "timeZone": "UTC"}}, {}),
    ({"end": {"dateTime": "2026-03-09T07:00:00.0000001", "timeZone": "UTC"}}, {}),
    ({"end": {"dateTime": "2027-03-10T08:00:00", "timeZone": "UTC"}}, {}),
    ({}, {"startDate": "2026-03-09"}),
    ({}, {"recurrenceTimeZone": "UTC"}),
])
def test_all_day_series_duration_refuses_unsupported_master(
        monkeypatch, outlook_all_day_series, master_changes, range_changes):
    _, master = outlook_all_day_series
    master.update(master_changes)
    master["recurrence"]["range"].update(range_changes)
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))
    token = {"access_token": "synthetic"}
    info = editor.series_details(token, "cal", "occurrence", 'W/"v1"')
    assert editor.series_day_preview(info) is None
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_series_days(token, "cal", "occurrence", 'W/"v1"', 'W/"s1"', 2)


@pytest.mark.parametrize("changes, missing, message", [
    ({"exceptionOccurrences": [{"id": "moved", "occurrenceId": "OID.series.2026-03-15"}]},
     None, "has changed or cancelled occurrences"),
    ({"cancelledOccurrences": ["OID.series.2026-03-22"]}, None, "has changed or cancelled occurrences"),
    ({}, "exceptionOccurrences", "could not confirm"),
    ({}, "cancelledOccurrences", "could not confirm"),
    ({"cancelledOccurrences": None}, None, "could not confirm"),
    ({"exceptionOccurrences": {}}, None, "could not confirm"),
    ({"exceptionOccurrences@odata.nextLink": "https://graph.microsoft.com/v1.0/next"}, None, "could not confirm"),
    ({"cancelledOccurrences@odata.nextLink": "https://graph.microsoft.com/v1.0/next"}, None, "could not confirm"),
    ({"@odata.nextLink": "https://graph.microsoft.com/v1.0/next"}, None, "could not confirm"),
])
def test_outlook_series_preview_rejects_unsafe_occurrence_metadata(outlook_all_day_series, changes, missing, message):
    _, master = outlook_all_day_series
    master.update(changes)
    if missing:
        del master[missing]

    with pytest.raises(editor.UnsupportedEvent, match=message):
        editor.series_details({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"')


@pytest.mark.parametrize("operation,arguments", [
    (editor.update_interval, (2,)),
    (editor.update_series_time, ("10:30", 45)),
    (editor.update_series_days, (2,)),
])
def test_outlook_series_write_rechecks_occurrence_metadata(monkeypatch, outlook_all_day_series, operation, arguments):
    occurrence, master = outlook_all_day_series
    if operation is editor.update_series_time:
        master.update(isAllDay=False, start={"dateTime": "2026-03-08T16:00:00", "timeZone": "UTC"},
                      end={"dateTime": "2026-03-08T17:00:00", "timeZone": "UTC"})
        occurrence["isAllDay"] = False
    token = {"access_token": "synthetic"}
    preview = editor.series_details(token, "cal", "occurrence", 'W/"v1"')
    master["cancelledOccurrences"] = ["OID.series.2026-03-22"]
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))

    with pytest.raises(editor.UnsupportedEvent, match="has changed or cancelled occurrences"):
        operation(token, "cal", "occurrence", 'W/"v1"', preview["version"], *arguments)


def test_outlook_series_preview_rejects_selected_exception_even_if_master_lists_are_empty(outlook_all_day_series):
    occurrence, _ = outlook_all_day_series
    occurrence["type"] = "exception"
    with pytest.raises(editor.UnsupportedEvent, match="has changed or cancelled occurrences"):
        editor.series_details({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"')


def test_calendar_pages_are_limited_to_writable_entries(monkeypatch):
    calls = []
    def get(token, path, params=None):
        calls.append((path, params))
        if len(calls) == 1:
            return {"value": [{"id": "a", "name": "Writable", "canEdit": True}],
                    "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendars?skip=1"}
        return {"value": [{"id": "b", "name": "Read only", "canEdit": False}]}
    monkeypatch.setattr(editor.graph, "graph_get", get)
    assert editor.list_calendars({"access_token": "synthetic"}) == [{"id": "a", "name": "Writable"}]
    assert len(calls) == 2 and calls[1][1] is None


def test_pagination_refuses_untrusted_origin(monkeypatch):
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: {"value": [], "@odata.nextLink": "https://example.test/v1.0/next"})
    with pytest.raises(ValueError):
        editor.list_calendars({"access_token": "synthetic"})


@pytest.mark.parametrize("boundary,expected", [
    ({"dateTime": "2026-12-02T14:00:00", "timeZone": "Pacific Standard Time"}, "2026-12-02T22:00:00Z"),
    ({"dateTime": "2026-12-02T22:00:00.0000000", "timeZone": "UTC"}, "2026-12-02T22:00:00Z"),
    ({"dateTime": "2026-12-02T14:00:00-08:00"}, "2026-12-02T22:00:00Z"),
])
def test_listing_normalizes_outlook_timed_boundaries(boundary, expected):
    assert editor._listing_instant(boundary) == expected


@pytest.mark.parametrize("boundary", [
    {"dateTime": "2026-12-02T14:00:00"},
    {"dateTime": "2026-12-02T14:00:00", "timeZone": "Unknown zone"},
    {"dateTime": "2026-11-01T01:30:00", "timeZone": "Pacific Standard Time"},
    {"dateTime": "2026-03-08T02:30:00", "timeZone": "Pacific Standard Time"},
    {"dateTime": "2026-12-02T14:00:00.0000001", "timeZone": "UTC"},
])
def test_listing_keeps_unsafe_timed_events_visible_but_uneditable(monkeypatch, boundary):
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: {"value": [{"id": "e", "@odata.etag": "v",
        "subject": "Example", "start": boundary, "end": boundary}]})
    event = editor.list_events({"access_token": "synthetic"}, "cal", "start", "end")[0]
    assert event["title"] == "Example" and event["start"] == {} and event["end"] == {}


def test_listing_returns_a_current_outlook_link_for_the_selected_occurrence(monkeypatch):
    def calendar_view(_token, _path, params):
        assert "webLink" in params["$select"]
        boundary = {"dateTime": "2026-12-02T14:00:00", "timeZone": "UTC"}
        return {"value": [{"id": "occurrence/1=", "@odata.etag": "v", "type": "occurrence",
                           "seriesMasterId": "series", "start": boundary, "end": boundary,
                           "webLink": "https://outlook.live.com/owa/?itemid=occurrence%2F1%3D&path=/calendar/item"}]}

    monkeypatch.setattr(editor.graph, "graph_get", calendar_view)
    [event] = editor.list_events({"access_token": "synthetic"}, "cal", "start", "end")
    assert event["event_url"] == "https://outlook.live.com/calendar/item/occurrence%2F1%3D"


@pytest.mark.parametrize("event_type", ["occurrence", "exception"])
def test_edit_targets_occurrence_and_sends_conditional_version(monkeypatch, event_type):
    token = {"access_token": "synthetic"}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: {"id": "occurrence", "@odata.etag": 'W/"v1"', "type": event_type,
                                                                  "originalStartTimeZone": "Pacific Standard Time", "originalEndTimeZone": "Pacific Standard Time"})
    calls = []
    def patch(url, **kwargs):
        calls.append((url, kwargs))
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "occurrence"})
    monkeypatch.setattr(editor.requests, "patch", patch)
    editor.update_times(token, "cal", "occurrence", 'W/"v1"', "2026-12-02T14:00:00-08:00",
                        "2026-12-02T14:30:00-08:00", "America/Los_Angeles")
    url, args = calls[0]
    assert url.endswith("/me/calendars/cal/events/occurrence")
    assert args["headers"]["If-Match"] == 'W/"v1"' and args["allow_redirects"] is False
    assert set(args["json"]) == {"start", "end"}
    assert args["json"]["start"] == {"dateTime": "2026-12-02T14:00:00", "timeZone": "Pacific Standard Time"}


@pytest.mark.parametrize("change", [{"@odata.etag": 'W/"v2"'}, {"isCancelled": True},
                                    {"isAllDay": True}, {"type": "seriesMaster"}])
def test_changed_or_unsupported_event_is_not_written(monkeypatch, change):
    event = {"id": "e", "@odata.etag": 'W/"v1"', **change}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: event)
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))
    with pytest.raises(editor.EventChanged):
        editor.update_times({"access_token": "synthetic"}, "cal", "e", 'W/"v1"',
                            "2026-12-02T14:00:00-08:00", "2026-12-02T14:30:00-08:00", "America/Los_Angeles")


def test_series_interval_preserves_pattern_and_end_range(monkeypatch):
    recurrence = {"pattern": {"type": "weekly", "interval": 1, "daysOfWeek": ["monday", "wednesday"]},
                  "range": {"type": "numbered", "startDate": "2026-12-01", "numberOfOccurrences": 12}}
    def get(token, path, params=None):
        if path.endswith("/series"):
            return {"id": "series", "@odata.etag": 'W/"s1"', "type": "seriesMaster", "recurrence": recurrence,
                    "cancelledOccurrences": [], "exceptionOccurrences": []}
        return {"id": "occurrence", "@odata.etag": 'W/"v1"', "seriesMasterId": "series"}
    monkeypatch.setattr(editor.graph, "graph_get", get)
    calls = []
    def patch(url, **kwargs):
        calls.append((url, kwargs))
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "series"})
    monkeypatch.setattr(editor.requests, "patch", patch)
    token = {"access_token": "synthetic"}
    assert editor.series_details(token, "cal", "occurrence", 'W/"v1"')["interval"] == 1
    editor.update_interval(token, "cal", "occurrence", 'W/"v1"', 'W/"s1"', 2)
    body = calls[0][1]["json"]["recurrence"]
    assert body["pattern"]["interval"] == 2 and body["pattern"]["daysOfWeek"] == ["monday", "wednesday"]
    assert body["range"] == recurrence["range"] and recurrence["pattern"]["interval"] == 1
    assert calls[0][1]["headers"]["If-Match"] == 'W/"s1"'


def test_series_edit_does_not_write_after_master_changes(monkeypatch):
    def get(token, path, params=None):
        if path.endswith("/series"):
            return {"id": "series", "@odata.etag": 'W/"new"', "type": "seriesMaster",
                    "cancelledOccurrences": [], "exceptionOccurrences": [],
                    "recurrence": {"pattern": {"type": "daily", "interval": 1}, "range": {"type": "noEnd"}}}
        return {"id": "occurrence", "@odata.etag": 'W/"v1"', "seriesMasterId": "series"}
    monkeypatch.setattr(editor.graph, "graph_get", get)
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))
    with pytest.raises(editor.EventChanged):
        editor.update_interval({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"', 'W/"old"', 2)


@pytest.mark.parametrize("pattern, expected_days", [
    ({"type": "weekly", "interval": 2, "firstDayOfWeek": "monday", "daysOfWeek": ["sunday"]}, ["tuesday"]),
    ({"type": "daily", "interval": 2}, None),
])
def test_future_outlook_series_date_preserves_count_and_validates_anchor(
        monkeypatch, outlook_all_day_series, pattern, expected_days):
    from datetime import date
    from intelliplan.services import event_edit_times

    monkeypatch.setattr(event_edit_times, 'earliest_series_date', lambda zone: date(2026, 3, 8))
    occurrence, master = outlook_all_day_series
    master["isAllDay"] = False
    master["start"]["dateTime"] = "2026-03-08T17:00:00"
    master["end"]["dateTime"] = "2026-03-08T18:00:00"
    master["recurrence"]["pattern"] = pattern
    calls = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        calls.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None,
                                                json=lambda: {"id": "series"})))
    args = ({"access_token": "synthetic"}, "cal", "occurrence", 'W/"v1"', 'W/"s1"')
    info = editor.series_details(*args[:4])
    assert editor.series_time_preview(info)["min_start_date"] == "2026-03-08"

    bounds = master["recurrence"]["range"]
    bounds["startDate"] = "2026-03-09"
    mismatch = editor.series_details(*args[:4])
    assert editor.series_time_preview(mismatch) is None
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_series_time(*args, "10:30", 45, start_date="2026-03-10")
    bounds["startDate"] = "2026-03-08"

    master["cancelledOccurrences"] = ["cancelled"]
    with pytest.raises(editor.UnsupportedEvent, match="changed or cancelled"):
        editor.update_series_time(*args, "10:30", 45, start_date="2026-03-10")
    master["cancelledOccurrences"] = []
    assert not calls

    editor.update_series_time(*args, "10:30", 45, start_date="2026-03-10")
    write, = calls
    assert write["headers"]["If-Match"] == 'W/"s1"'
    assert write["json"] == {
        "start": {"dateTime": "2026-03-10T10:30:00", "timeZone": "Pacific Standard Time"},
        "end": {"dateTime": "2026-03-10T11:15:00", "timeZone": "Pacific Standard Time"},
        "recurrence": {"pattern": {**pattern, **({"daysOfWeek": expected_days} if expected_days else {})},
                       "range": {**bounds, "startDate": "2026-03-10"}},
    }
    assert bounds["startDate"] == "2026-03-08"


def test_series_time_uses_master_zone_and_conditional_version(monkeypatch):
    master = {'id': 'series', '@odata.etag': 'W/"s1"', 'type': 'seriesMaster', 'isAllDay': False,
              'cancelledOccurrences': [], 'exceptionOccurrences': [],
              'start': {'dateTime': '2026-12-02T22:00:00', 'timeZone': 'UTC'},
              'end': {'dateTime': '2026-12-02T23:00:00', 'timeZone': 'UTC'},
              'originalStartTimeZone': 'Pacific Standard Time', 'originalEndTimeZone': 'Pacific Standard Time',
              'recurrence': {'pattern': {'type': 'weekly', 'interval': 1, 'daysOfWeek': ['wednesday']},
                             'range': {'type': 'noEnd', 'startDate': '2026-12-02', 'recurrenceTimeZone': 'Pacific Standard Time'}}}
    monkeypatch.setattr(editor.graph, 'graph_get', lambda token, path, params=None: master if path.endswith('/series') else
                        {'id': 'occurrence', '@odata.etag': 'W/"v1"', 'seriesMasterId': 'series'})
    calls = []
    def patch(url, **kwargs):
        calls.append((url, kwargs))
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {'id': 'series'})
    monkeypatch.setattr(editor.requests, 'patch', patch)
    token = {'access_token': 'synthetic'}
    info = editor.series_details(token, 'cal', 'occurrence', 'W/"v1"')
    assert editor.series_time_preview(info) == {'wall_time': '14:00', 'duration_minutes': 60, 'zone': 'Pacific Standard Time'}
    with pytest.raises(editor.EventChanged):
        editor.update_series_time(token, 'cal', 'occurrence', 'W/"v1"', 'W/"old"', '10:30', 45)
    assert not calls
    editor.update_series_time(token, 'cal', 'occurrence', 'W/"v1"', 'W/"s1"', '10:30', 45)
    assert calls[0][0].endswith('/me/calendars/cal/events/series')
    assert calls[0][1]['headers']['If-Match'] == 'W/"s1"'
    assert calls[0][1]['json'] == {
        'start': {'dateTime': '2026-12-02T10:30:00', 'timeZone': 'Pacific Standard Time'},
        'end': {'dateTime': '2026-12-02T11:15:00', 'timeZone': 'Pacific Standard Time'}}
    calls.clear()
    master['@odata.etag'] = 'W/"new"'
    with pytest.raises(editor.EventChanged):
        editor.update_series_time(token, 'cal', 'occurrence', 'W/"v1"', 'W/"s1"', '10:30', 45)
    assert not calls
    master['isAllDay'] = True
    assert editor.series_time_preview({**info, '_master': master}) is None
    assert editor.series_time_preview({**info, '_master': {**master, 'isAllDay': False, 'start': None}}) is None


def test_all_day_edit_preserves_calendar_zone_across_dst(monkeypatch):
    event = {"id": "e", "@odata.etag": 'W/"v1"', "type": "occurrence", "isAllDay": True,
             "originalStartTimeZone": "Pacific Standard Time", "originalEndTimeZone": "Pacific Standard Time",
             "start": {"dateTime": "2026-03-08T08:00:00", "timeZone": "UTC"},
             "end": {"dateTime": "2026-03-09T07:00:00", "timeZone": "UTC"}}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: event)
    writes = []
    def patch(url, **kwargs):
        writes.append(kwargs)
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "e"})
    monkeypatch.setattr(editor.requests, "patch", patch)
    assert editor._all_day_dates(event)[:2] == ("2026-03-08", "2026-03-09")
    editor.update_dates({"access_token": "synthetic"}, "cal", "e", 'W/"v1"', "2026-03-09", "2026-03-11")
    assert writes[0]["json"] == {"start": {"dateTime": "2026-03-09T00:00:00", "timeZone": "Pacific Standard Time"},
                                  "end": {"dateTime": "2026-03-11T00:00:00", "timeZone": "Pacific Standard Time"}}
    assert writes[0]["headers"]["If-Match"] == 'W/"v1"'


# Use past transitions so updates to Cuba's future clock rules cannot
# move the gap or fold away from the dates the fixture exercises.
@pytest.mark.parametrize("start,end", [
    ("2024-03-09", "2024-03-10"),
    ("2024-03-10", "2024-03-11"),
    ("2024-11-02", "2024-11-03"),
    ("2024-11-03", "2024-11-04"),
])
def test_all_day_edit_rejects_missing_or_ambiguous_midnight(monkeypatch, start, end):
    event = {"id": "e", "@odata.etag": "v", "type": "occurrence", "isAllDay": True,
             "originalStartTimeZone": "America/Havana", "originalEndTimeZone": "America/Havana",
             "start": {"dateTime": "2024-03-07T05:00:00", "timeZone": "UTC"},
             "end": {"dateTime": "2024-03-08T05:00:00", "timeZone": "UTC"}}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: event)
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))

    with pytest.raises(editor.UnsupportedEvent, match="clock change"):
        editor.update_dates({"access_token": "synthetic"}, "cal", "e", "v", start, end)


def test_all_day_unknown_zone_does_not_write(monkeypatch):
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: {"id": "e", "@odata.etag": "v", "isAllDay": True,
                                                                    "originalStartTimeZone": "tzone://Microsoft/Custom",
                                                                    "originalEndTimeZone": "tzone://Microsoft/Custom"})
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))
    with pytest.raises(editor.EventChanged):
        editor.update_dates({"access_token": "synthetic"}, "cal", "e", "v", "2026-03-09", "2026-03-10")


def test_all_day_listing_exposes_source_calendar_dates(monkeypatch):
    event = {"id": "e", "@odata.etag": "v", "isAllDay": True,
             "originalStartTimeZone": "Pacific Standard Time", "originalEndTimeZone": "Pacific Standard Time",
             "start": {"dateTime": "2026-03-08T08:00:00", "timeZone": "UTC"},
             "end": {"dateTime": "2026-03-09T07:00:00", "timeZone": "UTC"}}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: {"value": [event]})
    items = editor.list_events({"access_token": "synthetic"}, "cal", "2026-03-08T00:00:00Z", "2026-03-10T00:00:00Z")
    assert items[0]["all_day"] is True
    assert (items[0]["start_date"], items[0]["end_date"]) == ("2026-03-08", "2026-03-09")


def test_simple_frequency_change_uses_series_start_and_preserves_range(monkeypatch):
    recurrence = {"pattern": {"type": "daily", "interval": 1},
                  "range": {"type": "endDate", "startDate": "2026-12-02", "endDate": "2027-02-01"}}
    def get(token, path, params=None):
        if path.endswith("/series"):
            return {"id": "series", "@odata.etag": "s1", "type": "seriesMaster", "recurrence": recurrence,
                    "cancelledOccurrences": [], "exceptionOccurrences": []}
        return {"id": "e", "@odata.etag": "v1", "seriesMasterId": "series"}
    monkeypatch.setattr(editor.graph, "graph_get", get)
    writes = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        writes.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "series"})))
    token = {"access_token": "synthetic"}
    info = editor.series_details(token, "cal", "e", "v1")
    assert info["anchor_date"] == "2026-12-02" and "weekly" in info["frequencies"]
    editor.update_interval(token, "cal", "e", "v1", "s1", 2, "weekly")
    result = writes[0]["json"]["recurrence"]
    assert result["pattern"] == {"type": "weekly", "interval": 2, "daysOfWeek": ["wednesday"], "firstDayOfWeek": "sunday"}
    assert result["range"] == recurrence["range"]


def test_complex_weekly_pattern_cannot_be_replaced_implicitly(monkeypatch):
    def get(token, path, params=None):
        if path.endswith("/series"):
            return {"id": "series", "@odata.etag": "s1", "type": "seriesMaster",
                    "cancelledOccurrences": [], "exceptionOccurrences": [],
                    "recurrence": {"pattern": {"type": "weekly", "interval": 1, "daysOfWeek": ["monday", "wednesday"]},
                                   "range": {"type": "noEnd", "startDate": "2026-12-02"}}}
        return {"id": "e", "@odata.etag": "v1", "seriesMasterId": "series"}
    monkeypatch.setattr(editor.graph, "graph_get", get)
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))
    token = {"access_token": "synthetic"}
    assert editor.series_details(token, "cal", "e", "v1")["frequencies"] == ["weekly"]
    with pytest.raises(editor.EventChanged):
        editor.update_interval(token, "cal", "e", "v1", "s1", 1, "monthly")


def test_cancelled_event_without_version_does_not_break_listing(monkeypatch):
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: {"value": [{"isCancelled": True}]})
    assert editor.list_events({"access_token": "synthetic"}, "cal", "start", "end") == []


def test_all_day_event_with_missing_boundary_zone_is_not_guessed():
    event = {"originalStartTimeZone": "Pacific Standard Time", "originalEndTimeZone": "Pacific Standard Time",
             "start": {"dateTime": "2026-03-08T08:00:00"}, "end": {"dateTime": "2026-03-09T07:00:00", "timeZone": "UTC"}}
    with pytest.raises(ValueError):
        editor._all_day_dates(event)


@pytest.mark.parametrize("zone,start,end", [
    ("Pacific Standard Time", "2026-11-01T08:30:00+00:00", "2026-11-01T10:30:00+00:00"),
    ("tzone://Microsoft/Custom", "2026-12-02T14:00:00+00:00", "2026-12-02T15:00:00+00:00"),
])
def test_timed_edit_refuses_ambiguous_or_unknown_source_zone(monkeypatch, zone, start, end):
    event = {"id": "e", "@odata.etag": "v", "type": "occurrence", "originalStartTimeZone": zone, "originalEndTimeZone": zone}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: event)
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))
    with pytest.raises(editor.EventChanged):
        editor.update_times({"access_token": "synthetic"}, "cal", "e", "v", start, end, "UTC")


def test_one_time_outlook_event_can_become_a_series_in_its_source_zone(monkeypatch):
    event = {"id": "e", "@odata.etag": "v", "type": "singleInstance", "isAllDay": False,
             "originalStartTimeZone": "Pacific Standard Time", "originalEndTimeZone": "Pacific Standard Time",
             "start": {"dateTime": "2026-12-02T22:00:00", "timeZone": "UTC"},
             "end": {"dateTime": "2026-12-02T23:00:00", "timeZone": "UTC"}}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: event)
    writes = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        writes.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "e"})))
    token = {"access_token": "synthetic"}
    info = editor.series_details(token, "cal", "e", "v")
    assert info["is_new"] and info["anchor_date"] == "2026-12-02"
    editor.update_interval(token, "cal", "e", "v", "v", 2, frequency="weekly")
    recurrence = writes[0]["json"]["recurrence"]
    assert recurrence["pattern"] == {"type": "weekly", "interval": 2, "daysOfWeek": ["wednesday"], "firstDayOfWeek": "sunday"}
    assert recurrence["range"] == {"type": "noEnd", "startDate": "2026-12-02", "recurrenceTimeZone": "Pacific Standard Time"}
    assert set(writes[0]["json"]) == {"recurrence"}


def test_one_time_all_day_outlook_event_uses_its_calendar_date_for_repeat(monkeypatch):
    event = {"id": "e", "@odata.etag": "v", "type": "singleInstance", "isAllDay": True,
             "originalStartTimeZone": "Pacific Standard Time", "originalEndTimeZone": "Pacific Standard Time",
             "start": {"dateTime": "2026-03-08T08:00:00", "timeZone": "UTC"},
             "end": {"dateTime": "2026-03-09T07:00:00", "timeZone": "UTC"}}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: event)
    writes = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        writes.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "e"})))
    editor.update_interval({"access_token": "synthetic"}, "cal", "e", "v", "v", 1, frequency="yearly")
    result = writes[0]["json"]["recurrence"]
    assert result["pattern"] == {"type": "absoluteYearly", "interval": 1, "dayOfMonth": 8, "month": 3}
    assert result["range"]["startDate"] == "2026-03-08" and result["range"]["recurrenceTimeZone"] == "Pacific Standard Time"


def test_one_time_event_with_unknown_source_zone_cannot_be_made_recurring(monkeypatch):
    event = {"id": "e", "@odata.etag": "v", "type": "singleInstance", "isAllDay": False,
             "originalStartTimeZone": "tzone://Microsoft/Custom", "originalEndTimeZone": "UTC",
             "start": {"dateTime": "2026-12-02T22:00:00", "timeZone": "UTC"},
             "end": {"dateTime": "2026-12-02T23:00:00", "timeZone": "UTC"}}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: event)
    monkeypatch.setattr(editor.requests, "patch", lambda *args, **kwargs: pytest.fail("unexpected write"))
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_interval({"access_token": "synthetic"}, "cal", "e", "v", "v", 1, frequency="daily")


def test_repeat_end_date_preserves_start_and_zone_but_replaces_count(monkeypatch):
    recurrence = {"pattern": {"type": "daily", "interval": 1},
                  "range": {"type": "numbered", "startDate": "2026-03-01", "numberOfOccurrences": 20,
                            "recurrenceTimeZone": "Pacific Standard Time"}}
    def get(token, path, params=None):
        if path.endswith("/series"):
            return {"id": "series", "@odata.etag": "s1", "type": "seriesMaster", "recurrence": recurrence,
                    "cancelledOccurrences": [], "exceptionOccurrences": []}
        return {"id": "e", "@odata.etag": "v1", "seriesMasterId": "series"}
    monkeypatch.setattr(editor.graph, "graph_get", get)
    writes = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        writes.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "series"})))
    editor.update_interval({"access_token": "synthetic"}, "cal", "e", "v1", "s1", 1, end_date="2026-03-08")
    new_range = writes[0]["json"]["recurrence"]["range"]
    assert new_range == {"type": "endDate", "startDate": "2026-03-01", "endDate": "2026-03-08",
                         "recurrenceTimeZone": "Pacific Standard Time"}
    assert recurrence["range"]["numberOfOccurrences"] == 20


@pytest.mark.parametrize("range_type,limit", [("numbered", {"numberOfOccurrences": 20}), ("endDate", {"endDate": "2026-04-01"})])
def test_remove_end_preserves_outlook_pattern_and_zone(monkeypatch, range_type, limit):
    recurrence = {"pattern": {"type": "weekly", "interval": 1, "daysOfWeek": ["monday", "wednesday"]},
                  "range": {"type": range_type, "startDate": "2026-03-01", "recurrenceTimeZone": "Pacific Standard Time", **limit}}
    def get(token, path, params=None):
        return ({"id": "series", "@odata.etag": "s1", "type": "seriesMaster", "recurrence": recurrence,
                 "cancelledOccurrences": [], "exceptionOccurrences": []}
                if path.endswith("/series") else {"id": "e", "@odata.etag": "v1", "seriesMasterId": "series"})
    monkeypatch.setattr(editor.graph, "graph_get", get)
    writes = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        writes.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "series"})))
    editor.update_interval({"access_token": "synthetic"}, "cal", "e", "v1", "s1", 2, remove_end=True)
    changed = writes[0]["json"]["recurrence"]
    assert changed["range"] == {"type": "noEnd", "startDate": "2026-03-01", "recurrenceTimeZone": "Pacific Standard Time"}
    assert changed["pattern"]["daysOfWeek"] == ["monday", "wednesday"] and changed["pattern"]["interval"] == 2
    assert recurrence["range"]["type"] == range_type and writes[0]["headers"]["If-Match"] == "s1"


def test_series_interval_updates_days_of_week_correctly(monkeypatch):
    recurrence = {"pattern": {"type": "weekly", "interval": 1, "daysOfWeek": ["monday", "wednesday"], "firstDayOfWeek": "sunday"},
                  "range": {"type": "numbered", "startDate": "2026-12-01", "numberOfOccurrences": 12}}
    def get(token, path, params=None):
        if path.endswith("/series"):
            return {"id": "series", "@odata.etag": 'W/"s1"', "type": "seriesMaster", "recurrence": recurrence,
                    "cancelledOccurrences": [], "exceptionOccurrences": []}
        return {"id": "occurrence", "@odata.etag": 'W/"v1"', "seriesMasterId": "series"}
    monkeypatch.setattr(editor.graph, "graph_get", get)
    calls = []
    def patch(url, **kwargs):
        calls.append((url, kwargs))
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "series"})
    monkeypatch.setattr(editor.requests, "patch", patch)
    token = {"access_token": "synthetic"}
    editor.update_interval(token, "cal", "occurrence", 'W/"v1"', 'W/"s1"', 1, weekdays=["monday", "friday"])
    body = calls[0][1]["json"]["recurrence"]
    assert body["pattern"]["daysOfWeek"] == ["monday", "friday"]
    assert body["range"] == recurrence["range"]
    assert body["pattern"]["interval"] == 1
    assert body["pattern"]["firstDayOfWeek"] == "sunday"
    assert calls[0][1]["headers"]["If-Match"] == 'W/"s1"'


def test_update_interval_weekly_custom_days(monkeypatch):
    event = {"id": "e", "@odata.etag": "v", "type": "singleInstance", "isAllDay": False,
             "originalStartTimeZone": "Pacific Standard Time", "originalEndTimeZone": "Pacific Standard Time",
             "start": {"dateTime": "2026-12-02T22:00:00", "timeZone": "UTC"},
             "end": {"dateTime": "2026-12-02T23:00:00", "timeZone": "UTC"}}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *args: event)
    writes = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        writes.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "e"})))

    token = {"access_token": "synthetic"}
    editor.update_interval(token, "cal", "e", "v", "v", 1, frequency="weekly", weekdays=["monday", "friday"])

    recurrence = writes[0]["json"]["recurrence"]
    assert recurrence["pattern"]["daysOfWeek"] == ["monday", "friday"]
    assert recurrence["pattern"]["firstDayOfWeek"] == "sunday"


def test_update_interval_converts_date_range_to_numbered_occurrences(monkeypatch):
    recurrence = {
        "pattern": {"type": "weekly", "interval": 1, "daysOfWeek": ["monday", "wednesday"], "firstDayOfWeek": "sunday"},
        "range": {"type": "endDate", "startDate": "2026-03-01", "endDate": "2026-04-01", "recurrenceTimeZone": "Pacific Standard Time"}
    }
    def get(token, path, params=None):
        if path.endswith("/series"):
            return {"id": "series", "@odata.etag": "s1", "type": "seriesMaster", "recurrence": recurrence,
                    "cancelledOccurrences": [], "exceptionOccurrences": []}
        return {"id": "e", "@odata.etag": "v1", "seriesMasterId": "series"}

    monkeypatch.setattr(editor.graph, "graph_get", get)
    writes = []
    monkeypatch.setattr(editor.requests, "patch", lambda url, **kwargs: (
        writes.append(kwargs) or SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"id": "series"})))

    editor.update_interval({"access_token": "synthetic"}, "cal", "e", "v1", "s1", 1, occurrence_count=5)

    result = writes[0]["json"]["recurrence"]
    new_range = result["range"]

    assert result["pattern"] == {"type": "weekly", "interval": 1, "daysOfWeek": ["monday", "wednesday"], "firstDayOfWeek": "sunday"}
    assert new_range["type"] == "numbered"
    assert new_range["numberOfOccurrences"] == 5
    assert "endDate" not in new_range
    assert new_range["startDate"] == "2026-03-01"
    assert writes[0]["headers"]["If-Match"] == "s1"


@pytest.mark.parametrize("zone,day,expected", [
    ("Newfoundland Standard Time", "2026-01-15", "08:30"),
    ("Newfoundland Standard Time", "2026-07-15", "09:30"),
    ("Canada Central Standard Time", "2026-07-15", "06:00"),
    ("Bangladesh Standard Time", "2026-07-15", "18:00"),
    ("SE Asia Standard Time", "2026-07-15", "19:00"),
    ("E. South America Standard Time", "2026-07-15", "09:00"),
])
def test_outlook_move_preserves_windows_zone_across_seasons(monkeypatch, zone, day, expected):
    event = {"id": "e", "@odata.etag": "v", "type": "singleInstance",
             "originalStartTimeZone": zone, "originalEndTimeZone": zone}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *_: event)
    monkeypatch.setattr(editor, "_patch_event", lambda *args: args[-1])
    body = editor.update_times({}, "cal", "e", "v", day + "T12:00:00Z", day + "T12:20:00Z", "UTC")
    assert body["start"] == {"timeZone": zone, "dateTime": f"{day}T{expected}:00"}
    assert body["end"]["timeZone"] == zone


def test_outlook_all_day_move_preserves_dhaka_midnight_and_rejects_unknown_zone(monkeypatch):
    zone = "Bangladesh Standard Time"
    event = {"id": "e", "@odata.etag": "v", "isAllDay": True,
             "originalStartTimeZone": zone, "originalEndTimeZone": zone,
             "start": {"dateTime": "2026-12-01T18:00:00", "timeZone": "UTC"},
             "end": {"dateTime": "2026-12-02T18:00:00", "timeZone": "UTC"}}
    monkeypatch.setattr(editor.graph, "graph_get", lambda *_: event)
    monkeypatch.setattr(editor, "_patch_event", lambda *args: args[-1])
    args = ({}, "cal", "e", "v", "2026-12-04", "2026-12-06")
    body = editor.update_dates(*args)
    assert body["start"] == {"timeZone": zone, "dateTime": "2026-12-04T00:00:00"}
    assert body["end"] == {"timeZone": zone, "dateTime": "2026-12-06T00:00:00"}
    event["originalStartTimeZone"] = event["originalEndTimeZone"] = "Unknown School Zone"
    with pytest.raises(editor.UnsupportedEvent):
        editor.update_dates(*args)
