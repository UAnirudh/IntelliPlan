"""Selected-event operations against one Google account.

This adapter takes an already authorized service; account selection and policy
are owned by the caller. It never converts free/busy intervals into events.
"""

from datetime import date, datetime, time, timedelta, timezone

from intelliplan.services.calendar_event_links import google_event_link

MAX_PAGES = 10
PAGE_SIZE = 250
_ALL_DAY_FUTURE_CUTOFF_ZONE = timezone(timedelta(hours=14))
_RRULE_WEEKDAYS = ('MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU')


class CalendarIncomplete(RuntimeError):
    """A provider listing could not be obtained completely."""


class EventChanged(RuntimeError):
    """The selected event changed or is no longer editable."""


class UnsupportedEvent(EventChanged):
    """The provider event uses a form this editor cannot safely change."""


def _event_boundary(instant, existing):
    """Keep an event's existing zone while moving its absolute time."""
    from datetime import datetime
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    name = existing.get("timeZone")
    try:
        if name:
            zone = ZoneInfo(name)
        else:
            old = datetime.fromisoformat(existing["dateTime"].replace("Z", "+00:00"))
            if old.utcoffset() is None:
                raise ValueError
            zone = old.tzinfo
        value = {"dateTime": instant.astimezone(zone).isoformat()}
        if name:
            value["timeZone"] = name
        return value
    except (KeyError, TypeError, ValueError, ZoneInfoNotFoundError, OverflowError):
        raise UnsupportedEvent("This event's time zone is unavailable.") from None


def _pages(call):
    page = None
    seen = set()
    for _ in range(MAX_PAGES):
        result = call(page).execute()
        if not isinstance(result, dict) or not isinstance(result.get("items", []), list):
            raise CalendarIncomplete("Calendar listing is incomplete.")
        yield from result.get("items", [])
        page = result.get("nextPageToken")
        if page is None or page == "":
            return
        if not isinstance(page, str) or page in seen:
            break
        seen.add(page)
    raise CalendarIncomplete("Calendar listing is incomplete.")


def list_calendars(service, *, list_scope):
    """List visible writable calendars, or only primary with a narrow grant."""
    if not list_scope:
        return [{"id": "primary", "name": "Primary calendar"}]
    rows = _pages(lambda page: service.calendarList().list(
        minAccessRole="writer", maxResults=PAGE_SIZE, pageToken=page,
        showHidden=True, fields="items(id,summary,primary,accessRole),nextPageToken"))
    out = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]:
            raise CalendarIncomplete("Calendar listing is incomplete.")
        if row.get("accessRole") in ("owner", "writer"):
            out.append({"id": row["id"], "name": row.get("summary") or "Calendar"})
    return out


def list_events(service, calendar_id, start, end):
    """Read event instances with their identities and versions intact."""
    rows = _pages(lambda page: service.events().list(
        calendarId=calendar_id, timeMin=start, timeMax=end,
        singleEvents=True, orderBy="startTime", maxResults=PAGE_SIZE, pageToken=page,
        fields="items(id,etag,status,summary,start,end,recurringEventId,eventType,attendees,htmlLink),nextPageToken"))
    out = []
    for event in rows:
        if isinstance(event, dict) and event.get("status") == "cancelled":
            continue
        if (not isinstance(event, dict) or not isinstance(event.get("id"), str) or not event["id"]
                or not isinstance(event.get("etag"), str) or not event["etag"]):
            raise CalendarIncomplete("Calendar listing is incomplete.")
        start_value, end_value = event.get("start"), event.get("end")
        if not isinstance(start_value, dict) or not isinstance(end_value, dict):
            raise CalendarIncomplete("Calendar listing is incomplete.")
        out.append({"id": event["id"], "version": event["etag"],
                    "title": event.get("summary") or "Untitled",
                    "start": start_value, "end": end_value,
                    "all_day": bool(start_value.get("date") and end_value.get("date")),
                    "series_id": event.get("recurringEventId"),
                    "event_type": event.get("eventType") or "default",
                    "has_attendees": bool(event.get("attendees")),
                    "event_url": google_event_link(event.get("htmlLink"))})
    return out


def update_times(service, calendar_id, event_id, version, start, end, zone):
    """Conditionally update one selected event or occurrence, never a series."""
    if not all(isinstance(value, str) and value for value in (calendar_id, event_id, version, start, end, zone)):
        raise ValueError("A selected event and version are required.")
    from intelliplan.services.event_edit_times import validate_times

    start_utc, end_utc = validate_times(start, end, zone)
    current = service.events().get(calendarId=calendar_id, eventId=event_id).execute()
    if (not isinstance(current, dict) or current.get("id") != event_id
            or current.get("etag") != version or current.get("status") == "cancelled"):
        raise EventChanged("This event changed. Refresh and review it again.")
    if (current.get("locked") is True or current.get("eventType", "default") != "default"
            or not isinstance(current.get("start"), dict) or not current["start"].get("dateTime")
            or not isinstance(current.get("end"), dict) or not current["end"].get("dateTime")
            or current.get("recurrence")):
        raise UnsupportedEvent("This event needs to be edited in its calendar.")
    request = service.events().patch(
        calendarId=calendar_id, eventId=event_id, sendUpdates="all",
        body={"start": _event_boundary(start_utc, current["start"]),
              "end": _event_boundary(end_utc, current["end"])})
    request.headers["If-Match"] = version
    result = request.execute()
    if not isinstance(result, dict) or result.get("id") != event_id:
        raise CalendarIncomplete("Calendar did not confirm the update.")
    return result


def update_dates(service, calendar_id, event_id, version, start, end):
    """Conditionally move or resize one all-day occurrence using exclusive end dates."""
    if not all(isinstance(v, str) and v for v in (calendar_id, event_id, version)):
        raise ValueError("A selected event and version are required.")
    from intelliplan.services.event_edit_times import validate_dates
    validate_dates(start, end)
    current = service.events().get(calendarId=calendar_id, eventId=event_id).execute()
    if (not isinstance(current, dict) or current.get("id") != event_id
            or current.get("etag") != version or current.get("status") == "cancelled"):
        raise EventChanged("This event changed. Refresh and review it again.")
    if (current.get("locked") is True or current.get("eventType", "default") != "default"
            or not isinstance(current.get("start"), dict) or not current["start"].get("date")
            or not isinstance(current.get("end"), dict) or not current["end"].get("date")
            or current["start"].get("dateTime") or current["end"].get("dateTime")
            or current.get("recurrence")):
        raise UnsupportedEvent("This event needs to be edited in its calendar.")
    request = service.events().patch(calendarId=calendar_id, eventId=event_id, sendUpdates="all",
                                     body={"start": {"date": start}, "end": {"date": end}})
    request.headers["If-Match"] = version
    result = request.execute()
    if not isinstance(result, dict) or result.get("id") != event_id:
        raise CalendarIncomplete("Calendar did not confirm the update.")
    return result


def series_details(service, calendar_id, event_id, version, zone=None):
    """Resolve an occurrence to its series without trusting a client-supplied parent."""
    event = service.events().get(calendarId=calendar_id, eventId=event_id).execute()
    if (not isinstance(event, dict) or event.get("id") != event_id or event.get("etag") != version
            or event.get("status") == "cancelled"):
        raise EventChanged("This event changed. Refresh and review it again.")
    series_id = event.get("recurringEventId")
    if not isinstance(series_id, str) or not series_id:
        if (event.get("locked") is True or event.get("eventType", "default") != "default"
                or event.get("recurrence") or not isinstance(event.get("start"), dict)
                or not isinstance(event.get("end"), dict)):
            raise UnsupportedEvent("This event needs to be edited in its calendar.")
        from datetime import date
        start, end = event["start"], event["end"]
        anchor = str(start.get("date") or start.get("dateTime") or "")[:10]
        try:
            if date.fromisoformat(anchor).isoformat() != anchor:
                raise ValueError
            if start.get("date") and end.get("date") and not start.get("dateTime") and not end.get("dateTime"):
                from intelliplan.services.event_edit_times import validate_dates
                validate_dates(start["date"], end["date"])
                recurrence_zone = None
            elif start.get("dateTime") and end.get("dateTime") and not start.get("date") and not end.get("date"):
                from intelliplan.services.event_edit_times import validate_times
                recurrence_zone = start.get("timeZone") or zone
                if end.get("timeZone") and end["timeZone"] != recurrence_zone:
                    raise ValueError
                validate_times(start["dateTime"], end["dateTime"], recurrence_zone)
            else:
                raise ValueError
        except (TypeError, ValueError):
            raise UnsupportedEvent("This event's time zone or dates need to be reviewed in its calendar.") from None
        from intelliplan.services.event_edit_times import WEEKDAYS
        return {"series_id": event_id, "version": version, "frequency": "none", "interval": 1,
                "has_attendees": bool(event.get("attendees")), "recurrence": [], "anchor_date": anchor,
                "frequencies": ["daily", "weekly", "monthly", "yearly"], "is_new": True,
                "recurrence_zone": recurrence_zone, "event_start": start, "event_end": end,
                "all_day": bool(start.get("date")), "weekly_days": [WEEKDAYS[date.fromisoformat(anchor).weekday()]]}
    series = service.events().get(calendarId=calendar_id, eventId=series_id).execute()
    if (not isinstance(series, dict) or series.get("id") != series_id
            or not isinstance(series.get("etag"), str) or not series["etag"]
            or series.get("status") == "cancelled" or series.get("locked") is True
            or series.get("eventType", "default") != "default"):
        raise EventChanged("This series is no longer available for editing.")
    recurrence = series.get("recurrence")
    if not isinstance(recurrence, list) or not all(isinstance(line, str) for line in recurrence):
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    rules = [line for line in recurrence if line.startswith("RRULE:")]
    if len(rules) != 1:
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    parts = rules[0][6:].split(";")
    pairs = [part.split("=", 1) for part in parts]
    if (any(len(pair) != 2 or not pair[0] or not pair[1] for pair in pairs)
            or len({pair[0] for pair in pairs}) != len(pairs)):
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    rule = dict(pairs)
    frequency = rule.get("FREQ")
    if frequency not in ("DAILY", "WEEKLY", "MONTHLY", "YEARLY"):
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    try:
        interval = int(rule.get("INTERVAL", "1"))
    except ValueError:
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.") from None
    if not 1 <= interval <= 365:
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    from datetime import date
    boundary = series.get("start") if isinstance(series.get("start"), dict) else {}
    anchor = str(boundary.get("date") or boundary.get("dateTime") or "")[:10]
    try:
        if date.fromisoformat(anchor).isoformat() != anchor:
            anchor = None
    except ValueError:
        anchor = None
    switchable = bool(anchor and len(recurrence) == 1 and set(rule) <= {"FREQ", "INTERVAL", "COUNT", "UNTIL"})
    choices = ["daily", "weekly", "monthly", "yearly"] if switchable else [frequency.lower()]
    from intelliplan.services.event_edit_times import WEEKDAYS
    codes = dict(zip(("MO", "TU", "WE", "TH", "FR", "SA", "SU"), WEEKDAYS))
    weekly_days = None
    if anchor and switchable and frequency != "WEEKLY":
        weekly_days = [WEEKDAYS[date.fromisoformat(anchor).weekday()]]
    elif (anchor and frequency == "WEEKLY" and set(rule) <= {"FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "WKST"}
          and all(line.startswith(("RRULE:", "EXDATE:", "EXDATE;")) for line in recurrence)):
        byday = rule.get("BYDAY", "").split(",") if rule.get("BYDAY") else []
        if not byday:
            weekly_days = [WEEKDAYS[date.fromisoformat(anchor).weekday()]]
        elif all(code in codes for code in byday) and len(set(byday)) == len(byday):
            weekly_days = [day for day in WEEKDAYS if day in {codes[code] for code in byday}]
    return {"series_id": series_id, "version": series["etag"], "frequency": frequency.lower(),
            "interval": interval, "has_attendees": bool(series.get("attendees")), "recurrence": recurrence,
            "frequencies": choices, "anchor_date": anchor, "is_new": False,
            "recurrence_zone": boundary.get("timeZone"), "all_day": bool(boundary.get("date")), "weekly_days": weekly_days,
            "_master": series, "_rule": rule}


def _series_master_time(info):
    """Return validated master instants and its recurrence zone, or None."""
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
    from intelliplan.services.event_edit_times import unique_local_instant, validate_times
    master = info.get('_master')
    if info.get('is_new') or not isinstance(master, dict):
        return None
    start, end = master.get('start'), master.get('end')
    if not isinstance(start, dict) or not isinstance(end, dict) or start.get('date') or end.get('date'):
        return None
    name = start.get('timeZone')
    if not isinstance(name, str) or not name or (end.get('timeZone') and end['timeZone'] != name):
        return None
    try:
        first, last = validate_times(start.get('dateTime'), end.get('dateTime'), name)
        zone = ZoneInfo(name)
        local_start, local_end = first.astimezone(zone), last.astimezone(zone)
        if (unique_local_instant(local_start.replace(tzinfo=None), zone) != first
                or unique_local_instant(local_end.replace(tzinfo=None), zone) != last):
            return None
        seconds = (last - first).total_seconds()
        if local_start.second or local_start.microsecond or seconds % 60 or not 60 <= seconds <= 604800:
            return None
        return first, last, zone, name
    except (TypeError, ValueError, OverflowError, ZoneInfoNotFoundError):
        return None


def series_time_preview(info):
    times = _series_master_time(info)
    if not times:
        return None
    first, last, zone, name = times
    result = {'wall_time': first.astimezone(zone).strftime('%H:%M'),
              'duration_minutes': int((last - first).total_seconds() // 60), 'zone': name}
    result.update(_series_date_limits(info, first.astimezone(zone).date(), zone))
    return result


def _until_date(value, zone=None):
    """Read a date-only cutoff or a UTC cutoff at local end of day."""
    from intelliplan.services.event_edit_times import unique_local_instant

    fmt = '%Y%m%d' if zone is None else '%Y%m%dT%H%M%SZ'
    try:
        parsed = datetime.strptime(value, fmt)
        if parsed.strftime(fmt) != value:
            return None
        if zone is not None:
            cutoff = parsed.replace(tzinfo=timezone.utc)
            parsed = cutoff.astimezone(zone)
            if (parsed.time() != time(23, 59, 59)
                    or unique_local_instant(parsed.replace(tzinfo=None), zone) != cutoff):
                return None
        return parsed.date()
    except (ValueError, OverflowError):
        return None


def _series_date_limits(info, first_date, zone):
    from intelliplan.services.event_edit_times import earliest_series_date

    rule = info['_rule']
    if len(info['recurrence']) != 1 or set(rule) - {'FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'WKST', 'BYDAY'}:
        return {}
    if 'COUNT' in rule and ('UNTIL' in rule or not rule['COUNT'].isascii()
                            or not rule['COUNT'].isdecimal() or not rule['COUNT'].strip('0')):
        return {}
    if 'WKST' in rule and rule['WKST'] not in _RRULE_WEEKDAYS:
        return {}
    earliest = earliest_series_date(zone)
    if first_date.isoformat() != info['anchor_date'] or first_date < earliest:
        return {}
    weekday = _RRULE_WEEKDAYS[first_date.weekday()]
    if not ((rule['FREQ'] == 'DAILY' and 'BYDAY' not in rule)
            or (rule['FREQ'] == 'WEEKLY' and rule.get('BYDAY', weekday) == weekday)):
        return {}
    limits = {'min_start_date': earliest.isoformat()}
    if 'UNTIL' in rule:
        last = _until_date(rule['UNTIL'], None if info['all_day'] else zone)
        if last is None or last < first_date:
            return {}
        limits['max_start_date'] = last.isoformat()
    return limits


def _new_series_date(info, first, zone, value):
    from intelliplan.services.event_edit_times import future_series_date

    limits = _series_date_limits(info, first, zone)
    if not limits:
        raise UnsupportedEvent('Change the first date for this series in Google Calendar.')
    last = limits.get('max_start_date')
    return future_series_date(value, zone, last_date=date.fromisoformat(last) if last else None)


def _reanchor_weekly_rule(info, first, new_first):
    if info['frequency'] != 'weekly' or first.weekday() == new_first.weekday():
        return {}
    rule = {**info['_rule'], 'BYDAY': _RRULE_WEEKDAYS[new_first.weekday()]}
    return {'recurrence': ['RRULE:' + ';'.join(f'{key}={value}' for key, value in rule.items())]}


def _can_change_series_wall_time(info, zone):
    """Reject recurrence clauses that depend on the old clock time."""
    rule = info['_rule']
    if len(info['recurrence']) != 1 or set(rule) - {
            'FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'WKST', 'BYDAY', 'BYMONTH',
            'BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO', 'BYSETPOS'}:
        return False
    if 'UNTIL' not in rule:
        return True
    if 'COUNT' in rule:
        return False
    return _until_date(rule['UNTIL'], zone) is not None


def _require_no_detached_exceptions(service, calendar_id, series_id):
    """Check for exceptions before changing the series' occurrence schedule."""
    # Google lists detached changes and cancellations separately from the master RRULE.
    # A date window or iCalUID filter could miss exceptions. Request only identities.
    rows = _pages(lambda page: service.events().list(
        calendarId=calendar_id, singleEvents=False, showDeleted=True, showHiddenInvitations=True, maxResults=2500,
        pageToken=page, fields="items(id,recurringEventId),nextPageToken"))
    master_seen = False
    try:
        for row in rows:
            if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]:
                raise CalendarIncomplete("Calendar listing is incomplete.")
            if "recurringEventId" in row:
                parent_id = row["recurringEventId"]
                if not isinstance(parent_id, str) or not parent_id:
                    raise CalendarIncomplete("Calendar listing is incomplete.")
                if parent_id == series_id:
                    raise UnsupportedEvent(
                        "This series has changed or cancelled occurrences. Edit the series in Google Calendar.")
            if row["id"] == series_id:
                master_seen = True
        if not master_seen:
            raise CalendarIncomplete("Calendar listing is incomplete.")
    except CalendarIncomplete:
        raise UnsupportedEvent(
            "Google Calendar could not verify the series' occurrences. Edit the series in Google Calendar.") from None


def update_series_time(service, calendar_id, event_id, version, series_version, wall_time, minutes, *, start_date=None):
    from intelliplan.services.event_edit_times import new_series_times
    info = series_details(service, calendar_id, event_id, version)
    if info['version'] != series_version:
        raise EventChanged('This series changed. Refresh and review it again.')
    times = _series_master_time(info)
    if not times:
        raise UnsupportedEvent('This series time needs to be edited in its calendar.')
    start, _end, zone, name = times
    new_date = None
    if start_date is not None:
        new_date = _new_series_date(info, start.astimezone(zone).date(), zone, start_date)
    try:
        first, last = new_series_times(start, zone, wall_time, minutes, start_date=new_date)
    except (ValueError, OverflowError):
        raise UnsupportedEvent('Choose a valid series date and time outside the clock change.') from None
    body = {'end': {'dateTime': last.astimezone(zone).isoformat(), 'timeZone': name}}
    if first != start:
        if not _can_change_series_wall_time(info, zone):
            raise UnsupportedEvent('Change the start time for this recurrence in Google Calendar.')
        # The master ETag protects the master update; Google provides no joint
        # precondition for an exception added independently after this check.
        _require_no_detached_exceptions(service, calendar_id, info['series_id'])
        body['start'] = {'dateTime': first.astimezone(zone).isoformat(), 'timeZone': name}
        if new_date is not None:
            body.update(_reanchor_weekly_rule(info, start.astimezone(zone).date(), new_date))
    request = service.events().patch(
        calendarId=calendar_id, eventId=info['series_id'], sendUpdates='all', body=body)
    request.headers['If-Match'] = series_version
    result = request.execute()
    if not isinstance(result, dict) or result.get('id') != info['series_id']:
        raise CalendarIncomplete('Calendar did not confirm the update.')
    return result


def _series_master_dates(info):
    """Return validated all-day master dates, or None."""
    from intelliplan.services.event_edit_times import validate_dates

    master = info.get('_master')
    if info.get('is_new') or not isinstance(master, dict):
        return None
    start, end = master.get('start'), master.get('end')
    if not isinstance(start, dict) or not isinstance(end, dict) or 'dateTime' in start or 'dateTime' in end:
        return None
    try:
        first, last = validate_dates(start.get('date'), end.get('date'))
    except ValueError:
        return None
    if (last - first).days > 366:
        return None
    return first, last


def series_day_preview(info):
    dates = _series_master_dates(info)
    if dates is None:
        return None
    first, last = dates
    result = {'duration_days': (last - first).days}
    # Google date-only boundaries need no time zone. Requiring a date after
    # today at UTC+14 guarantees the first date is future in every calendar zone.
    result.update(_series_date_limits(info, first, _ALL_DAY_FUTURE_CUTOFF_ZONE))
    return result


def update_series_days(service, calendar_id, event_id, version, series_version, days, *, start_date=None):
    """Resize an all-day series and optionally move a supported future pattern."""
    from intelliplan.services.event_edit_times import future_series_date

    if type(days) is not int or not 1 <= days <= 366:
        raise ValueError('Choose a duration between 1 and 366 days.')
    info = series_details(service, calendar_id, event_id, version)
    if info['version'] != series_version:
        raise EventChanged('This series changed. Refresh and review it again.')
    dates = _series_master_dates(info)
    if dates is None:
        raise UnsupportedEvent('This series duration needs to be edited in its calendar.')
    first, _ = dates
    new_first = first
    if start_date is not None:
        new_first = _new_series_date(info, first, _ALL_DAY_FUTURE_CUTOFF_ZONE, start_date)
    try:
        last = new_first + timedelta(days=days)
    except OverflowError:
        raise ValueError('Choose a duration that ends on a valid date.') from None
    body = {'end': {'date': last.isoformat()}}
    if new_first != first:
        # The master ETag cannot protect against exceptions added independently after the scan.
        _require_no_detached_exceptions(service, calendar_id, info['series_id'])
        body['start'] = {'date': new_first.isoformat()}
        body.update(_reanchor_weekly_rule(info, first, new_first))
    request = service.events().patch(
        calendarId=calendar_id, eventId=info['series_id'], sendUpdates='all',
        body=body)
    request.headers['If-Match'] = series_version
    result = request.execute()
    if not isinstance(result, dict) or result.get('id') != info['series_id']:
        raise CalendarIncomplete('Calendar did not confirm the update.')
    return result


def update_interval(service, calendar_id, event_id, version, series_version, interval, frequency=None, zone=None, end_date=None, remove_end=False, weekdays=None, occurrence_count=None):
    """Update a supported recurrence without discarding complex rule details."""
    if type(interval) is not int or not 1 <= interval <= 365:
        raise ValueError("Choose an interval between 1 and 365.")
    if type(remove_end) is not bool or (remove_end and end_date is not None):
        raise ValueError("Choose one repeat end rule.")
    if occurrence_count is not None and (type(occurrence_count) is not int or not 1 <= occurrence_count <= 9999 or end_date is not None or remove_end):
        raise ValueError("Choose one valid repeat end rule.")
    info = series_details(service, calendar_id, event_id, version, zone=zone)
    if info["version"] != series_version:
        raise EventChanged("This series changed. Refresh and review it again.")
    frequency = frequency or info["frequency"]
    if frequency not in info["frequencies"]:
        raise UnsupportedEvent("This recurrence needs to be edited in its calendar.")
    if weekdays is not None:
        from datetime import date
        from intelliplan.services.event_edit_times import WEEKDAYS, validate_weekdays
        weekdays = validate_weekdays(weekdays)
        if frequency != "weekly" or info.get("weekly_days") is None:
            raise UnsupportedEvent("These repeat days need to be edited in the calendar.")
        start_weekday = WEEKDAYS[date.fromisoformat(info["anchor_date"]).weekday()]
        if start_weekday not in weekdays:
            raise UnsupportedEvent(f"Include {start_weekday.capitalize()}, the series' first day, in the repeat days.")
        byday = ",".join(dict(zip(WEEKDAYS, ("MO", "TU", "WE", "TH", "FR", "SA", "SU")))[day] for day in weekdays)
    until = None
    if (end_date is not None or remove_end or occurrence_count is not None) and any(
            not line.startswith(("RRULE:", "EXDATE:", "EXDATE;")) for line in info["recurrence"]):
        raise UnsupportedEvent("This recurrence's end date needs to be edited in its calendar.")
    if end_date is not None:
        from datetime import datetime, time, timezone
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
        from intelliplan.services.event_edit_times import validate_repeat_end
        end = validate_repeat_end(end_date, info["anchor_date"])
        if info["all_day"]:
            until = end.strftime("%Y%m%d")
        else:
            try:
                source_zone = ZoneInfo(info["recurrence_zone"])
                wall = datetime.combine(end, time(23, 59, 59))
                candidates = {wall.replace(tzinfo=source_zone, fold=fold).astimezone(timezone.utc)
                              for fold in (0, 1)
                              if wall.replace(tzinfo=source_zone, fold=fold).astimezone(timezone.utc)
                              .astimezone(source_zone).replace(tzinfo=None) == wall}
                if len(candidates) != 1:
                    raise ValueError
                until = next(iter(candidates)).strftime("%Y%m%dT%H%M%SZ")
            except (TypeError, ValueError, OverflowError, ZoneInfoNotFoundError):
                raise UnsupportedEvent("This recurrence's time zone needs to be edited in its calendar.") from None
    recurrence = []
    if info["is_new"]:
        recurrence.append(f"RRULE:FREQ={frequency.upper()};INTERVAL={interval}" + (f";BYDAY={byday}" if weekdays is not None else "") + (f";UNTIL={until}" if until else "") + (f";COUNT={occurrence_count}" if occurrence_count is not None else ""))
    for line in info["recurrence"]:
        if line.startswith("RRULE:"):
            parts = line[6:].split(";")
            parts = [f"FREQ={frequency.upper()}" if part.startswith("FREQ=") else part for part in parts]
            if weekdays is not None:
                parts = [part for part in parts if not part.startswith("BYDAY=")]
                parts.append(f"BYDAY={byday}")
            if until or remove_end or occurrence_count is not None:
                parts = [part for part in parts if not part.startswith(("COUNT=", "UNTIL="))]
            if until:
                parts.append(f"UNTIL={until}")
            if occurrence_count is not None:
                parts.append(f"COUNT={occurrence_count}")
            if any(part.startswith("INTERVAL=") for part in parts):
                parts = [f"INTERVAL={interval}" if part.startswith("INTERVAL=") else part for part in parts]
            else:
                parts.append(f"INTERVAL={interval}")
            line = "RRULE:" + ";".join(parts)
        recurrence.append(line)
    if not info["is_new"]:
        if recurrence == info["recurrence"]:
            return info["_master"]
        # A rule change can move or remove the original slot for a detached exception.
        _require_no_detached_exceptions(service, calendar_id, info["series_id"])
    body = {"recurrence": recurrence}
    if info["is_new"] and info["recurrence_zone"]:
        body["start"] = {"dateTime": info["event_start"]["dateTime"], "timeZone": info["recurrence_zone"]}
        body["end"] = {"dateTime": info["event_end"]["dateTime"], "timeZone": info["recurrence_zone"]}
    request = service.events().patch(calendarId=calendar_id, eventId=info["series_id"],
                                     sendUpdates="all", body=body)
    request.headers["If-Match"] = series_version
    result = request.execute()
    if not isinstance(result, dict) or result.get("id") != info["series_id"]:
        raise CalendarIncomplete("Calendar did not confirm the update.")
    return result
