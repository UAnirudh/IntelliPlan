"""Selected-event operations for a connected Outlook account."""

from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
import re
from urllib.parse import quote

import requests
import outlook_calendar_helper as graph

from intelliplan.services.calendar_event_links import outlook_event_link
from intelliplan.services.event_edit_times import (
    WEEKDAYS, future_series_date, unique_local_instant, validate_times,
)

MAX_PAGES = 10


class CalendarIncomplete(RuntimeError):
    pass


class EventChanged(RuntimeError):
    pass


class UnsupportedEvent(EventChanged):
    pass


def _pages(token, path, params=None):
    seen = set()
    for _ in range(MAX_PAGES):
        # Validate even if graph_get is replaced by a test adapter.
        graph._graph_url(path)
        result = graph.graph_get(token, path, params)
        if not isinstance(result, dict) or not isinstance(result.get("value"), list):
            raise CalendarIncomplete("Calendar listing is incomplete.")
        yield from result["value"]
        next_link = result.get("@odata.nextLink")
        if not next_link:
            return
        if not isinstance(next_link, str) or next_link in seen:
            break
        seen.add(next_link)
        path, params = next_link, None
    raise CalendarIncomplete("Calendar listing is incomplete.")


def _calendar_path(calendar_id):
    if not isinstance(calendar_id, str) or not 0 < len(calendar_id) <= 1024:
        raise ValueError("Select a calendar.")
    return "/me/calendars/" + quote(calendar_id, safe="")


def list_calendars(token):
    rows = _pages(token, "/me/calendars", {"$select": "id,name,canEdit", "$top": "250"})
    calendars = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]:
            raise CalendarIncomplete("Calendar listing is incomplete.")
        if row.get("canEdit") is True:
            calendars.append({"id": row["id"], "name": row.get("name") or "Calendar"})
    return calendars


def list_events(token, calendar_id, start, end):
    path = _calendar_path(calendar_id) + "/calendarView"
    rows = _pages(token, path, {"startDateTime": start, "endDateTime": end,
                                 "$select": "id,subject,start,end,isAllDay,isCancelled,type,seriesMasterId,changeKey,attendees,originalStartTimeZone,originalEndTimeZone,webLink",
                                 "$top": "250", "$orderby": "start/dateTime"})
    events = []
    for row in rows:
        if isinstance(row, dict) and row.get("isCancelled"):
            continue
        if not isinstance(row, dict) or not row.get("id") or not row.get("@odata.etag"):
            raise CalendarIncomplete("Calendar listing is incomplete.")
        if not isinstance(row.get("start"), dict) or not isinstance(row.get("end"), dict):
            raise CalendarIncomplete("Calendar listing is incomplete.")
        all_day_dates = None
        if row.get("isAllDay") is True:
            try:
                all_day_dates = _all_day_dates(row)
            except (TypeError, ValueError, OverflowError):
                pass
        start_boundary, end_boundary = row["start"], row["end"]
        if not row.get("isAllDay"):
            try:
                start_boundary = {"dateTime": _listing_instant(start_boundary)}
                end_boundary = {"dateTime": _listing_instant(end_boundary)}
            except (TypeError, ValueError, OverflowError):
                # Keep the row visible but make it non-editable if its instant
                # cannot be established without guessing a zone or DST fold.
                start_boundary, end_boundary = {}, {}
        events.append({"id": row["id"], "version": row["@odata.etag"],
                       "title": row.get("subject") or "Untitled", "start": start_boundary, "end": end_boundary,
                       "series_id": row.get("seriesMasterId"), "event_type": row.get("type"),
                       "all_day": row.get("isAllDay") is True, "has_attendees": bool(row.get("attendees")),
                       "start_date": all_day_dates[0] if all_day_dates else None,
                       "end_date": all_day_dates[1] if all_day_dates else None,
                       "event_url": outlook_event_link(row.get("webLink"), row["id"])})
    return events


def _listing_instant(boundary):
    """Normalize a Graph boundary to an unambiguous UTC instant for the UI."""
    raw = boundary.get("dateTime")
    if not isinstance(raw, str):
        raise ValueError("Invalid calendar time.")
    fraction = re.search(r"\.(\d+)(?:Z|[+-]\d\d:\d\d)?$", raw, re.IGNORECASE)
    if fraction and any(digit != "0" for digit in fraction.group(1)[6:]):
        raise ValueError("Calendar time has unsupported precision.")
    raw = re.sub(r"(\.\d{6})\d+", r"\1", raw.replace("Z", "+00:00"))
    parsed = datetime.fromisoformat(raw)
    if parsed.utcoffset() is not None:
        return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    name = boundary.get("timeZone")
    if not isinstance(name, str) or not name:
        raise ValueError("Missing calendar time zone.")
    zone = graph._graph_zone(name)
    return unique_local_instant(parsed, zone).isoformat().replace("+00:00", "Z")


def _all_day_dates(event):
    start_zone, end_zone = event.get("originalStartTimeZone"), event.get("originalEndTimeZone")
    if not isinstance(start_zone, str) or not start_zone or start_zone != end_zone:
        raise ValueError("The all-day event's calendar time zone is unavailable.")
    zone = graph._graph_zone(start_zone)
    boundaries = []
    for key in ("start", "end"):
        boundary = event[key]
        if not isinstance(boundary, dict) or not isinstance(boundary.get("timeZone"), str) or not boundary["timeZone"]:
            raise ValueError("The all-day event has an unknown time zone.")
        local = graph._graph_datetime(boundary).replace(tzinfo=timezone.utc).astimezone(zone)
        if local.hour or local.minute or local.second or local.microsecond:
            raise ValueError("The all-day event has unsupported boundaries.")
        boundaries.append(local.date().isoformat())
    from intelliplan.services.event_edit_times import validate_dates
    validate_dates(*boundaries)
    return boundaries[0], boundaries[1], start_zone


def _local_boundary(instant, zone_name):
    """Preserve the event's zone, refusing a wall time Graph cannot disambiguate."""
    if not isinstance(zone_name, str) or not zone_name:
        raise UnsupportedEvent("This event's time zone is unavailable.")
    try:
        zone = graph._graph_zone(zone_name)
        local = instant.astimezone(zone)
        wall = local.replace(tzinfo=None)
        try:
            unique_local_instant(wall, zone)
        except ValueError:
            raise UnsupportedEvent("Choose a time outside the clock change.")
    except (ValueError, OverflowError):
        raise UnsupportedEvent("This event's time zone is unavailable.") from None
    return {"dateTime": wall.isoformat(), "timeZone": zone_name}


def update_times(token, calendar_id, event_id, version, start, end, zone):
    if not all(isinstance(v, str) and 0 < len(v) <= 1024 for v in (event_id, version)):
        raise ValueError("Select an event and version.")
    start_utc, end_utc = validate_times(start, end, zone)
    path = _calendar_path(calendar_id) + "/events/" + quote(event_id, safe="")
    url = graph._graph_url(path)
    current = graph.graph_get(token, path)
    if (not isinstance(current, dict) or current.get("id") != event_id
            or current.get("@odata.etag") != version or current.get("isCancelled")):
        raise EventChanged("This event changed. Refresh and review it again.")
    if current.get("isAllDay") or current.get("type") == "seriesMaster":
        raise UnsupportedEvent("This event needs to be edited in its calendar.")
    headers = {**graph._headers(token), "If-Match": version}
    body = {"start": _local_boundary(start_utc, current.get("originalStartTimeZone")),
            "end": _local_boundary(end_utc, current.get("originalEndTimeZone"))}
    response = requests.patch(url, json=body, headers=headers, timeout=15, allow_redirects=False)
    if 300 <= response.status_code < 400:
        raise CalendarIncomplete("Calendar returned an unexpected redirect.")
    response.raise_for_status()
    result = response.json()
    if not isinstance(result, dict) or result.get("id") != event_id:
        raise CalendarIncomplete("Calendar did not confirm the update.")
    return result


def update_dates(token, calendar_id, event_id, version, start, end):
    from intelliplan.services.event_edit_times import validate_dates
    first, last = validate_dates(start, end)
    if not all(isinstance(v, str) and 0 < len(v) <= 1024 for v in (event_id, version)):
        raise ValueError("Select an event and version.")
    path = _calendar_path(calendar_id) + "/events/" + quote(event_id, safe="")
    url = graph._graph_url(path)
    current = graph.graph_get(token, path)
    if (not isinstance(current, dict) or current.get("id") != event_id
            or current.get("@odata.etag") != version or current.get("isCancelled")):
        raise EventChanged("This event changed. Refresh and review it again.")
    if current.get("isAllDay") is not True or current.get("type") == "seriesMaster":
        raise UnsupportedEvent("This event needs to be edited in its calendar.")
    try:
        _old_start, _old_end, zone = _all_day_dates(current)
    except (KeyError, TypeError, ValueError, OverflowError):
        raise UnsupportedEvent("This all-day event needs to be edited in its calendar.") from None
    zone_info = graph._graph_zone(zone)
    body = {}
    for boundary, day in (("start", first), ("end", last)):
        midnight = datetime.combine(day, datetime.min.time())
        try:
            unique_local_instant(midnight, zone_info)
        except (ValueError, OverflowError):
            raise UnsupportedEvent("Choose all-day event dates outside the clock change.") from None
        body[boundary] = {"dateTime": midnight.isoformat(), "timeZone": zone}
    response = requests.patch(url, json=body, headers={**graph._headers(token), "If-Match": version},
                              timeout=15, allow_redirects=False)
    if 300 <= response.status_code < 400:
        raise CalendarIncomplete("Calendar returned an unexpected redirect.")
    response.raise_for_status()
    result = response.json()
    if not isinstance(result, dict) or result.get("id") != event_id:
        raise CalendarIncomplete("Calendar did not confirm the update.")
    return result


def series_details(token, calendar_id, event_id, version, zone=None):
    """Resolve the provider-owned series for the selected occurrence."""
    base = _calendar_path(calendar_id) + "/events/"
    event = graph.graph_get(token, base + quote(event_id, safe=""))
    if (not isinstance(event, dict) or event.get("id") != event_id
            or event.get("@odata.etag") != version or event.get("isCancelled")):
        raise EventChanged("This event changed. Refresh and review it again.")
    series_id = event.get("seriesMasterId")
    if not isinstance(series_id, str) or not series_id:
        if event.get("type") != "singleInstance" or event.get("recurrence"):
            raise UnsupportedEvent("This event needs to be edited in its calendar.")
        source_zone = event.get("originalStartTimeZone")
        try:
            if not isinstance(source_zone, str) or not source_zone:
                raise ValueError
            if event.get("isAllDay"):
                anchor, _end, source_zone = _all_day_dates(event)
            else:
                start, end = event.get("start"), event.get("end")
                if any(not isinstance(boundary, dict) or not isinstance(boundary.get("timeZone"), str)
                       or not boundary["timeZone"] for boundary in (start, end)):
                    raise ValueError
                instant = graph._graph_datetime(start).replace(tzinfo=timezone.utc)
                if graph._graph_datetime(end).replace(tzinfo=timezone.utc) <= instant:
                    raise ValueError
                end_zone = event.get("originalEndTimeZone")
                if not isinstance(end_zone, str) or not end_zone:
                    raise ValueError
                graph._graph_zone(end_zone)
                anchor = instant.astimezone(graph._graph_zone(source_zone)).date().isoformat()
        except (KeyError, TypeError, ValueError, OverflowError):
            raise UnsupportedEvent("This event's time zone or dates need to be reviewed in its calendar.") from None
        return {"series_id": event_id, "version": version, "frequency": "none", "interval": 1,
                "has_attendees": bool(event.get("attendees")), "recurrence": None, "anchor_date": anchor,
                "frequencies": ["daily", "weekly", "monthly", "yearly"], "is_new": True,
                "recurrence_zone": source_zone,
                "weekly_days": [("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")[date.fromisoformat(anchor).weekday()]]}
    series = graph.graph_get(token, base + quote(series_id, safe=""), {
        "$select": "id,type,isCancelled,recurrence,attendees,isAllDay,start,end,originalStartTimeZone,"
                   "originalEndTimeZone,cancelledOccurrences,exceptionOccurrences",
        "$expand": "exceptionOccurrences",
    })
    if (not isinstance(series, dict) or series.get("id") != series_id or series.get("type") != "seriesMaster"
            or not isinstance(series.get("@odata.etag"), str) or not series["@odata.etag"] or series.get("isCancelled")):
        raise EventChanged("This series is no longer available for editing.")
    # A master update can reset individual edits and restore cancelled occurrences.
    collections = ("cancelledOccurrences", "exceptionOccurrences")
    if ("@odata.nextLink" in series or any(
            not isinstance(series.get(name), list) or f"{name}@odata.nextLink" in series
            for name in collections)):
        raise UnsupportedEvent("Outlook could not confirm this series has no changed or cancelled occurrences. Edit the series in Outlook.")
    if event.get("type") == "exception" or any(series[name] for name in collections):
        raise UnsupportedEvent("This series has changed or cancelled occurrences. Edit the series in Outlook.")
    recurrence = series.get("recurrence")
    if not isinstance(recurrence, dict) or not isinstance(recurrence.get("pattern"), dict) or not isinstance(recurrence.get("range"), dict):
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    pattern = recurrence["pattern"]
    interval, frequency = pattern.get("interval"), pattern.get("type")
    if type(interval) is not int or not 1 <= interval <= 365 or frequency not in (
            "daily", "weekly", "absoluteMonthly", "relativeMonthly", "absoluteYearly", "relativeYearly"):
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    family = {"daily": "daily", "weekly": "weekly", "absoluteMonthly": "monthly", "relativeMonthly": "monthly",
              "absoluteYearly": "yearly", "relativeYearly": "yearly"}[frequency]
    anchor = recurrence["range"].get("startDate")
    try:
        parsed_anchor = date.fromisoformat(anchor)
        if parsed_anchor.isoformat() != anchor:
            raise ValueError
    except (TypeError, ValueError):
        parsed_anchor = None
        anchor = None
    weekdays = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
    simple = bool(parsed_anchor and (
        frequency == "daily" or
        (frequency == "weekly" and pattern.get("daysOfWeek") == [weekdays[parsed_anchor.weekday()]]) or
        (frequency == "absoluteMonthly" and pattern.get("dayOfMonth") == parsed_anchor.day) or
        (frequency == "absoluteYearly" and pattern.get("dayOfMonth") == parsed_anchor.day and pattern.get("month") == parsed_anchor.month)))
    weekly_days = None
    if parsed_anchor and frequency == "weekly":
        days = pattern.get("daysOfWeek")
        if isinstance(days, list) and days and all(day in weekdays for day in days) and len(set(days)) == len(days):
            weekly_days = [day for day in weekdays if day in days]
    elif parsed_anchor and simple:
        weekly_days = [weekdays[parsed_anchor.weekday()]]
    return {"series_id": series_id, "version": series["@odata.etag"], "frequency": family,
            "interval": interval, "has_attendees": bool(series.get("attendees")), "recurrence": recurrence,
            "frequencies": ["daily", "weekly", "monthly", "yearly"] if simple else [family], "anchor_date": anchor,
            "recurrence_zone": recurrence["range"].get("recurrenceTimeZone") or series.get("originalStartTimeZone"),
            "is_new": False, "weekly_days": weekly_days, "_master": series}


def _series_master_time(info):
    master = info.get('_master')
    if info.get('is_new') or not isinstance(master, dict) or master.get('isAllDay') is not False:
        return None
    if not isinstance(master.get('start'), dict) or not isinstance(master.get('end'), dict):
        return None
    name = master.get('originalStartTimeZone')
    end_name = master.get('originalEndTimeZone')
    if not isinstance(name, str) or not name or not isinstance(end_name, str) or not end_name:
        return None
    try:
        zone = graph._graph_zone(name)
        if graph._graph_zone(end_name) != zone or graph._graph_zone(info.get('recurrence_zone')) != zone:
            return None
        first = datetime.fromisoformat(_listing_instant(master['start']).replace('Z', '+00:00'))
        last = datetime.fromisoformat(_listing_instant(master['end']).replace('Z', '+00:00'))
        local_start, local_end = first.astimezone(zone), last.astimezone(zone)
        if local_start.date().isoformat() != info.get('anchor_date'):
            return None
        if (unique_local_instant(local_start.replace(tzinfo=None), zone) != first
                or unique_local_instant(local_end.replace(tzinfo=None), zone) != last):
            return None
        seconds = (last - first).total_seconds()
        if local_start.second or local_start.microsecond or seconds % 60 or not 60 <= seconds <= 604800:
            return None
        return first, last, zone, name
    except (KeyError, TypeError, ValueError, OverflowError):
        return None


def series_time_preview(info):
    times = _series_master_time(info)
    if not times:
        return None
    first, last, zone, name = times
    result = {'wall_time': first.astimezone(zone).strftime('%H:%M'),
              'duration_minutes': int((last - first).total_seconds() // 60), 'zone': name}
    result.update(_series_date_limits(info, zone))
    return result


def _series_date_limits(info, zone):
    from intelliplan.services.event_edit_times import earliest_series_date

    pattern, bounds = info['recurrence']['pattern'], info['recurrence']['range']
    kind = bounds.get('type')
    if kind not in ('noEnd', 'numbered', 'endDate'):
        return {}
    count = bounds.get('numberOfOccurrences')
    if kind == 'numbered' and (type(count) is not int or count < 1):
        return {}
    try:
        anchor = future_series_date(info['anchor_date'], zone)
    except ValueError:
        return {}
    if not (pattern['type'] == 'daily' or
            (pattern['type'] == 'weekly' and pattern.get('daysOfWeek') == [WEEKDAYS[anchor.weekday()]]
             and pattern.get('firstDayOfWeek', 'sunday') in WEEKDAYS)):
        return {}
    limits = {'min_start_date': earliest_series_date(zone).isoformat()}
    if kind == 'endDate':
        value = bounds.get('endDate')
        try:
            last = date.fromisoformat(value)
        except (TypeError, ValueError):
            return {}
        if last.isoformat() != value or last < anchor:
            return {}
        limits['max_start_date'] = value
    return limits


def _new_series_date(info, zone, value):
    limits = _series_date_limits(info, zone)
    if not limits:
        raise UnsupportedEvent('Change the first date for this series in Outlook.')
    last = limits.get('max_start_date')
    return future_series_date(value, zone, last_date=date.fromisoformat(last) if last else None)


def _series_master_dates(info):
    master = info.get("_master")
    if info.get("is_new") or not isinstance(master, dict) or master.get("isAllDay") is not True:
        return None
    try:
        start, end, zone_name = _all_day_dates(master)
        source_zone = graph._graph_zone(zone_name)
        recurrence_zone = info.get("recurrence_zone")
        if (start != info.get("anchor_date") or not recurrence_zone
                or graph._graph_zone(recurrence_zone) != source_zone):
            return None
        # Re-encoding the boundaries as source-zone midnights must preserve their instants.
        for key, day in (("start", start), ("end", end)):
            local = datetime.fromisoformat(day + "T00:00:00")
            instant = unique_local_instant(local, source_zone)
            if _listing_instant(master[key]) != instant.isoformat().replace("+00:00", "Z"):
                return None
        first, last = date.fromisoformat(start), date.fromisoformat(end)
        days = (last - first).days
        if 1 <= days <= 366:
            return first, days, zone_name
    except (KeyError, TypeError, ValueError, OverflowError):
        pass
    return None


def series_day_preview(info):
    dates = _series_master_dates(info)
    if not dates:
        return None
    _first, days, zone_name = dates
    result = {"duration_days": days}
    zone = graph._graph_zone(zone_name)
    result.update(_series_date_limits(info, zone))
    return result


def update_series_days(token, calendar_id, event_id, version, series_version, days, *, start_date=None):
    if type(days) is not int or not 1 <= days <= 366:
        raise ValueError("Choose a duration between 1 and 366 days.")
    info = series_details(token, calendar_id, event_id, version)
    if info["version"] != series_version:
        raise EventChanged("This series changed. Refresh and review it again.")
    dates = _series_master_dates(info)
    if not dates:
        raise UnsupportedEvent("This all-day series needs to be edited in its calendar.")
    first, _days, zone_name = dates
    zone = graph._graph_zone(zone_name)
    start = first
    if start_date is not None:
        start = _new_series_date(info, zone, start_date)
    try:
        end = start + timedelta(days=days)
        for boundary in (start, end):
            unique_local_instant(datetime.combine(boundary, datetime.min.time()), zone)
    except (ValueError, OverflowError):
        raise UnsupportedEvent("Choose valid series dates in the series time zone.") from None
    body = {"start": {"dateTime": start.isoformat() + "T00:00:00", "timeZone": zone_name},
            "end": {"dateTime": end.isoformat() + "T00:00:00", "timeZone": zone_name}}
    if start != first:
        body["recurrence"] = _reanchored_recurrence(info, start)
    return _patch_series(token, calendar_id, info["series_id"], series_version, body)


def update_series_time(token, calendar_id, event_id, version, series_version, wall_time, minutes, *, start_date=None):
    from intelliplan.services.event_edit_times import new_series_times
    info = series_details(token, calendar_id, event_id, version)
    if info['version'] != series_version:
        raise EventChanged('This series changed. Refresh and review it again.')
    times = _series_master_time(info)
    if not times:
        raise UnsupportedEvent('This series time needs to be edited in its calendar.')
    start, _end, zone, name = times
    new_date = None
    if start_date is not None:
        new_date = _new_series_date(info, zone, start_date)
    try:
        first, last = new_series_times(start, zone, wall_time, minutes, start_date=new_date)
    except (ValueError, OverflowError):
        raise UnsupportedEvent('Choose a valid series date and time outside the clock change.') from None
    body = {"start": _local_boundary(first, name), "end": _local_boundary(last, name)}
    if new_date and new_date.isoformat() != info['anchor_date']:
        body['recurrence'] = _reanchored_recurrence(info, new_date)
    return _patch_series(token, calendar_id, info["series_id"], series_version, body)


def _reanchored_recurrence(info, new_date):
    current_pattern = info['recurrence']['pattern']
    current_range = info['recurrence']['range']
    # Graph returns defaulted fields that are irrelevant to these pattern and range types.
    pattern = {key: current_pattern[key] for key in ('type', 'interval')}
    if pattern['type'] == 'weekly':
        pattern.update(daysOfWeek=[WEEKDAYS[new_date.weekday()]],
                       firstDayOfWeek=current_pattern.get('firstDayOfWeek', 'sunday'))
    bounds = {'type': current_range['type'], 'startDate': new_date.isoformat()}
    if bounds['type'] == 'numbered':
        bounds['numberOfOccurrences'] = current_range['numberOfOccurrences']
    if bounds['type'] == 'endDate':
        bounds['endDate'] = current_range['endDate']
    if current_range.get('recurrenceTimeZone'):
        bounds['recurrenceTimeZone'] = current_range['recurrenceTimeZone']
    return {'pattern': pattern, 'range': bounds}


def _patch_series(token, calendar_id, series_id, version, body):
    path = _calendar_path(calendar_id) + "/events/" + quote(series_id, safe="")
    response = requests.patch(graph._graph_url(path), json=body,
                              headers={**graph._headers(token), "If-Match": version},
                              timeout=15, allow_redirects=False)
    if 300 <= response.status_code < 400:
        raise CalendarIncomplete("Calendar returned an unexpected redirect.")
    response.raise_for_status()
    result = response.json()
    if not isinstance(result, dict) or result.get("id") != series_id:
        raise CalendarIncomplete("Calendar did not confirm the update.")
    return result


def update_interval(token, calendar_id, event_id, version, series_version, interval, frequency=None, zone=None, end_date=None, remove_end=False, weekdays=None, occurrence_count=None):
    if type(interval) is not int or not 1 <= interval <= 365:
        raise ValueError("Choose an interval between 1 and 365.")
    if type(remove_end) is not bool or (remove_end and end_date is not None):
        raise ValueError("Choose one repeat end rule.")
    if occurrence_count is not None and (type(occurrence_count) is not int or not 1 <= occurrence_count <= 9999 or end_date is not None or remove_end):
        raise ValueError("Choose one valid repeat end rule.")
    info = series_details(token, calendar_id, event_id, version, zone=zone)
    if info["version"] != series_version:
        raise EventChanged("This series changed. Refresh and review it again.")
    recurrence = deepcopy(info["recurrence"]) if not info["is_new"] else {
        "range": {"type": "noEnd", "startDate": info["anchor_date"], "recurrenceTimeZone": info["recurrence_zone"]}}
    frequency = frequency or info["frequency"]
    if frequency not in info["frequencies"]:
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    if weekdays is not None:
        from intelliplan.services.event_edit_times import validate_weekdays
        weekdays = validate_weekdays(weekdays)
        if frequency != "weekly" or info.get("weekly_days") is None:
            raise UnsupportedEvent("These repeat days need to be edited in the calendar.")
    if end_date is not None:
        from intelliplan.services.event_edit_times import validate_repeat_end
        validate_repeat_end(end_date, info["anchor_date"])
        recurrence["range"]["type"] = "endDate"
        recurrence["range"]["endDate"] = end_date
        recurrence["range"].pop("numberOfOccurrences", None)
    elif remove_end:
        recurrence["range"]["type"] = "noEnd"
        recurrence["range"].pop("endDate", None)
        recurrence["range"].pop("numberOfOccurrences", None)
    elif occurrence_count is not None:
        recurrence["range"]["type"] = "numbered"
        recurrence["range"]["numberOfOccurrences"] = occurrence_count
        recurrence["range"].pop("endDate", None)
    if frequency == info["frequency"]:
        recurrence["pattern"]["interval"] = interval
    else:
        anchor = date.fromisoformat(info["anchor_date"])
        day_names = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
        kind = {"daily": "daily", "weekly": "weekly", "monthly": "absoluteMonthly", "yearly": "absoluteYearly"}[frequency]
        pattern = {"type": kind, "interval": interval}
        if frequency == "weekly":
            pattern.update(daysOfWeek=[day_names[anchor.weekday()]], firstDayOfWeek="sunday")
        if frequency in ("monthly", "yearly"):
            pattern["dayOfMonth"] = anchor.day
        if frequency == "yearly":
            pattern["month"] = anchor.month
        recurrence["pattern"] = pattern
    if weekdays is not None:
        recurrence["pattern"]["daysOfWeek"] = weekdays
    return _patch_series(token, calendar_id, info["series_id"], series_version, {"recurrence": recurrence})
