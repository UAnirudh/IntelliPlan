"""Authenticated, explicitly selected calendar event editing."""

import json
import re
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import Blueprint, jsonify, request
from flask_login import current_user

from intelliplan.persistence.google import google_accounts
from intelliplan.persistence.outlook import outlook_accounts, same_grant
from intelliplan.services import google_event_editor, outlook_event_editor
from intelliplan.services.event_edit_times import InvalidRepeatEnd, InvalidSeriesStart

bp = Blueprint("calendar_editor", __name__, url_prefix="/api/calendar/editor")


def _app():
    import App
    return App


def _error(message, status, **extra):
    return jsonify(status="error", message=message, **extra), status


def _repeat_end(provider, recurrence):
    """Describe only provider end rules that can be interpreted unambiguously."""
    unknown = {"kind": "unknown"}
    if provider == "outlook":
        if not isinstance(recurrence, dict) or not isinstance(recurrence.get("range"), dict):
            return unknown
        data = recurrence["range"]
        if data.get("type") == "noEnd":
            return {"kind": "none"}
        if data.get("type") == "numbered":
            count = data.get("numberOfOccurrences")
            return {"kind": "count", "value": count} if type(count) is int and count > 0 else unknown
        if data.get("type") == "endDate":
            value = data.get("endDate")
            try:
                if isinstance(value, str) and len(value) == 10 and date.fromisoformat(value).isoformat() == value:
                    return {"kind": "date", "value": value}
            except ValueError:
                pass
        return unknown
    if provider != "google" or not isinstance(recurrence, list):
        return unknown
    rules = []
    for line in recurrence:
        if not isinstance(line, str):
            return unknown
        if line.startswith("RRULE:"):
            rules.append(line[6:])
        elif not line.startswith(("EXDATE:", "EXDATE;")):
            return unknown
    if len(rules) != 1:
        return unknown
    parts = {}
    for part in rules[0].split(";"):
        key, sep, value = part.partition("=")
        if not sep or not key or not value or key in parts:
            return unknown
        parts[key] = value
    if "COUNT" in parts and "UNTIL" in parts:
        return unknown
    if "COUNT" in parts:
        count = parts["COUNT"]
        return {"kind": "count", "value": int(count)} if count.isascii() and count.isdigit() and 0 < len(count) <= 6 and int(count) > 0 else unknown
    if "UNTIL" in parts:
        value = parts["UNTIL"]
        try:
            if len(value) == 8 and value.isascii() and value.isdigit():
                return {"kind": "date", "value": datetime.strptime(value, "%Y%m%d").date().isoformat()}
            if len(value) == 16:
                parsed = datetime.strptime(value, "%Y%m%dT%H%M%SZ")
                if parsed.strftime("%Y%m%dT%H%M%SZ") == value:
                    return {"kind": "utc", "value": parsed.isoformat() + "Z"}
        except ValueError:
            pass
        return unknown
    return {"kind": "none"}


@bp.after_request
def _no_cache(response):
    response.headers["Cache-Control"] = "no-store"
    return response


def _authorized():
    if not current_user.is_authenticated:
        return _error("Sign in to edit calendar events.", 401)
    if not _app()._calendar_policy_allowed(current_user.id):
        return _error("Calendar editing is unavailable for this account.", 403)
    return None


def _google_grant(identity):
    if not isinstance(identity, str) or not identity.isdecimal() or len(identity) > 20:
        return None
    return next((row for row in google_accounts().list(current_user.id)
                 if str(row.id) == identity), None)


def _google_service(row):
    from google_calendar_helper import get_calendar_service, has_calendar_edit_scope

    token = json.loads(row.token_data)
    if not isinstance(token, dict) or not has_calendar_edit_scope(token):
        raise ValueError("Calendar write permission is required.")
    service, creds = get_calendar_service(token)
    return service, creds, token


def _persist_refresh(row, creds, token):
    if creds.token and creds.token != token.get("token"):
        try:
            return bool(google_accounts().refresh(current_user.id, row, json.dumps({**token, "token": creds.token})))
        except Exception:
            return False
    return True


def _same_google_grant(row):
    current = _google_grant(str(row.id))
    return _app()._calendar_policy_allowed(current_user.id) and same_grant(current, row)


def _outlook_grant(identity):
    row = outlook_accounts().get(current_user.id)
    return row if row is not None and isinstance(identity, str) and str(row.id) == identity else None


def _outlook_token(identity):
    before = _outlook_grant(identity)
    if before is None:
        raise ValueError("Select a connected calendar.")
    token = _app().get_outlook_token(user_id=current_user.id)
    row = _outlook_grant(identity)
    if not isinstance(token, dict) or row is None:
        raise ValueError("Reconnect the calendar.")
    # A refresh can change token_data, but a reconnect must not let the old
    # bearer token be used under the new grant's identity.
    if any(getattr(before, key, None) != getattr(row, key, None)
           for key in ("id", "user_id", "account_email", "connected_at")):
        raise outlook_event_editor.EventChanged("Calendar connection changed.")
    try:
        stored = json.loads(row.token_data)
    except (TypeError, ValueError):
        raise outlook_event_editor.EventChanged("Calendar connection changed.") from None
    if stored != token:
        raise outlook_event_editor.EventChanged("Calendar connection changed.")
    return token, row


def _same_outlook_grant(row):
    return (_app()._calendar_policy_allowed(current_user.id)
            and same_grant(_outlook_grant(str(row.id)), row))


def _provider_error(exc, *, write_possible=False):
    status = getattr(getattr(exc, "resp", None), "status", None)
    if status is None:
        status = getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(exc, (google_event_editor.UnsupportedEvent, outlook_event_editor.UnsupportedEvent)):
        return _error(str(exc), 422, error_code="unsupported_event")
    if isinstance(exc, InvalidRepeatEnd):
        return _error(str(exc), 400, error_code="invalid_repeat_end")
    if isinstance(exc, InvalidSeriesStart):
        return _error(str(exc), 400, error_code="invalid_series_start")
    if isinstance(exc, (google_event_editor.EventChanged, outlook_event_editor.EventChanged)) or status == 412:
        return _error("This event changed. Refresh and review it again.", 409, error_code="event_changed")
    if status in (401, 403):
        return _error("Calendar access is unavailable. Check its permissions or reconnect.", 403)
    if status == 404:
        return _error("That calendar event is no longer available.", 404)
    if write_possible:
        return _error("The calendar did not confirm the change. Refresh the event before trying again.",
                      502, error_code="write_unconfirmed")
    # Google returns a structured OAuth error alongside the private provider message.
    from google.auth.exceptions import RefreshError
    if isinstance(exc, RefreshError) and any(
        isinstance(arg, dict) and arg.get("error") == "invalid_grant" for arg in exc.args
    ):
        return _error("Reconnect Google Calendar in Settings, then try again.", 403,
                      error_code="calendar_reconnect")
    if isinstance(exc, (TypeError, ValueError)):
        return _error("Check the selected event, time, and calendar permissions.", 400)
    return _error("The calendar could not finish the request. Please retry.", 502)


@bp.get("/accounts")
def accounts():
    if error := _authorized():
        return error
    rows = google_accounts().list(current_user.id)
    result = [{"id": str(row.id), "provider": "google",
               "name": row.account_email or row.account_name or "Google Calendar"} for row in rows]
    outlook = outlook_accounts().get(current_user.id)
    if outlook is not None:
        result.append({"id": str(outlook.id), "provider": "outlook",
                       "name": outlook.account_email or outlook.account_name or "Outlook"})
    return jsonify(status="ok", accounts=result)


@bp.get("/calendars")
def calendars():
    if error := _authorized():
        return error
    identity, provider = request.args.get("account"), request.args.get("provider", "google")
    if provider == "outlook":
        try:
            token, row = _outlook_token(identity)
            result = outlook_event_editor.list_calendars(token)
            if not _same_outlook_grant(row):
                return _error("Calendar connection changed. Refresh and try again.", 409)
            return jsonify(status="ok", calendars=result)
        except Exception as exc:
            return _provider_error(exc)
    if provider != "google":
        return _error("Choose a connected calendar provider.", 400)
    row = _google_grant(identity)
    if row is None:
        return _error("Connect or select a calendar account.", 404)
    try:
        from google_calendar_helper import has_calendar_list_scope
        service, creds, token = _google_service(row)
        calendars = google_event_editor.list_calendars(service, list_scope=has_calendar_list_scope(token))
        if not _same_google_grant(row):
            return _error("Calendar connection changed. Refresh and try again.", 409)
        _persist_refresh(row, creds, token)
        return jsonify(status="ok", calendars=calendars)
    except Exception as exc:
        return _provider_error(exc)


@bp.post("/events")
def events():
    if error := _authorized():
        return error
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return _error("Choose a calendar and date.", 400)
    identity, provider = body.get("account"), body.get("provider", "google")
    row = _google_grant(identity) if provider == "google" else None
    calendar = body.get("calendar")
    try:
        if provider not in ("google", "outlook") or (provider == "google" and row is None) or not isinstance(calendar, str) or not 0 < len(calendar) <= 1024:
            raise ValueError
        day = date.fromisoformat(body.get("date", ""))
        days = body.get("days", 7)
        name = body.get("tz", "")
        if type(days) is not int or not 1 <= days <= 31 or not isinstance(name, str) or not name or len(name) > 128:
            raise ValueError
        zone = ZoneInfo(name)
        start = datetime.combine(day, time.min, tzinfo=zone).astimezone(timezone.utc)
        end = datetime.combine(day + timedelta(days=days), time.min, tzinfo=zone).astimezone(timezone.utc)
        if provider == "outlook":
            token, row = _outlook_token(identity)
            allowed = outlook_event_editor.list_calendars(token)
            if calendar not in {item["id"] for item in allowed}:
                return _error("That calendar is not available for editing.", 403)
            items = outlook_event_editor.list_events(token, calendar, start.isoformat(), end.isoformat())
            if not _same_outlook_grant(row):
                return _error("Calendar connection changed. Refresh and try again.", 409)
            return jsonify(status="ok", events=items)
        service, creds, token = _google_service(row)
        from google_calendar_helper import has_calendar_list_scope
        allowed = google_event_editor.list_calendars(service, list_scope=has_calendar_list_scope(token))
        if calendar not in {item["id"] for item in allowed}:
            return _error("That calendar is not available for editing.", 403)
        items = google_event_editor.list_events(service, calendar, start.isoformat(), end.isoformat())
        if not _same_google_grant(row):
            return _error("Calendar connection changed. Refresh and try again.", 409)
        _persist_refresh(row, creds, token)
        return jsonify(status="ok", events=items)
    except (OverflowError, ZoneInfoNotFoundError) as exc:
        return _provider_error(ValueError())
    except Exception as exc:
        return _provider_error(exc)


@bp.post("/move")
def move():
    if error := _authorized():
        return error
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or body.get("confirm") is not True:
        return _error("Review and confirm this event change first.", 400)
    provider = body.get("provider", "google")
    if provider not in ("google", "outlook"):
        return _error("Choose a connected calendar provider.", 400)
    row = _google_grant(body.get("account")) if provider == "google" else None
    if provider == "google" and row is None:
        return _error("Connect or select a calendar account.", 404)
    calendar, event_id, version = body.get("calendar"), body.get("event"), body.get("version")
    if any(not isinstance(v, str) or not 0 < len(v) <= 1024 for v in (calendar, event_id, version)):
        return _error("Select an event to edit.", 400)
    all_day = body.get("all_day", False)
    if type(all_day) is not bool:
        return _error("Choose valid event dates.", 400)
    write_possible = False
    try:
        from intelliplan.services.event_edit_times import validate_dates, validate_times
        if all_day:
            validate_dates(body.get("start"), body.get("end"))
        else:
            validate_times(body.get("start"), body.get("end"), body.get("tz"))
        if provider == "outlook":
            token, row = _outlook_token(body.get("account"))
            allowed = outlook_event_editor.list_calendars(token)
            if calendar not in {item["id"] for item in allowed}:
                return _error("That calendar is not available for editing.", 403)
            if not _same_outlook_grant(row):
                return _error("Calendar connection changed. Refresh and try again.", 409)
            write_possible = True
            if all_day:
                outlook_event_editor.update_dates(token, calendar, event_id, version, body.get("start"), body.get("end"))
            else:
                outlook_event_editor.update_times(token, calendar, event_id, version,
                                                  body.get("start"), body.get("end"), body.get("tz"))
            return jsonify(status="ok", saved=True)
        service, creds, token = _google_service(row)
        from google_calendar_helper import has_calendar_list_scope
        allowed = google_event_editor.list_calendars(service, list_scope=has_calendar_list_scope(token))
        if calendar not in {item["id"] for item in allowed}:
            return _error("That calendar is not available for editing.", 403)
        if not _same_google_grant(row):
            return _error("Calendar connection changed. Refresh and try again.", 409)
        write_possible = True
        if all_day:
            google_event_editor.update_dates(service, calendar, event_id, version, body.get("start"), body.get("end"))
        else:
            google_event_editor.update_times(service, calendar, event_id, version,
                                             body.get("start"), body.get("end"), body.get("tz"))
        refreshed = _persist_refresh(row, creds, token)
        return jsonify(status="ok", saved=True, reconnect_required=not refreshed)
    except Exception as exc:
        return _provider_error(exc, write_possible=write_possible)


def _series_context(body):
    provider = body.get("provider", "google")
    identity, calendar, event_id, version = (body.get(key) for key in ("account", "calendar", "event", "version"))
    if provider not in ("google", "outlook") or any(
            not isinstance(v, str) or not 0 < len(v) <= 1024 for v in (identity, calendar, event_id, version)):
        raise ValueError("Select an event.")
    if provider == "outlook":
        token, row = _outlook_token(identity)
        if calendar not in {item["id"] for item in outlook_event_editor.list_calendars(token)}:
            raise ValueError("Choose a writable calendar.")
        if not _same_outlook_grant(row):
            raise outlook_event_editor.EventChanged("Calendar connection changed.")
        return provider, token, row, None, None
    row = _google_grant(identity)
    if row is None:
        raise ValueError("Select a connected calendar.")
    service, creds, token = _google_service(row)
    from google_calendar_helper import has_calendar_list_scope
    allowed = google_event_editor.list_calendars(service, list_scope=has_calendar_list_scope(token))
    if calendar not in {item["id"] for item in allowed}:
        raise ValueError("Choose a writable calendar.")
    if not _same_google_grant(row):
        raise google_event_editor.EventChanged("Calendar connection changed.")
    return provider, service, row, creds, token


@bp.post("/series/preview")
def series_preview():
    if error := _authorized():
        return error
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return _error("Select an event.", 400)
    try:
        provider, client, row, creds, token = _series_context(body)
        adapter = google_event_editor if provider == "google" else outlook_event_editor
        zone = body.get("tz")
        if zone is not None and (not isinstance(zone, str) or not 0 < len(zone) <= 128):
            raise ValueError("Choose a time zone.")
        info = adapter.series_details(client, body["calendar"], body["event"], body["version"],
                                      **({"zone": zone} if zone else {}))
        current = _same_google_grant(row) if provider == "google" else _same_outlook_grant(row)
        if not current:
            return _error("Calendar connection changed. Refresh and try again.", 409)
        if provider == "google":
            _persist_refresh(row, creds, token)
        result = {key: info[key] for key in ("version", "frequency", "interval", "has_attendees", "frequencies", "anchor_date")}
        result.update(is_new=info.get("is_new", False), recurrence_zone=info.get("recurrence_zone"))
        if not info.get("is_new", False):
            result["end_rule"] = _repeat_end(provider, info.get("recurrence"))
        if "weekly_days" in info:
            result["weekly_days"] = info["weekly_days"]
        time_edit = adapter.series_time_preview(info)
        if time_edit:
            result['time_edit'] = time_edit
        day_edit = adapter.series_day_preview(info)
        if day_edit:
            result['day_edit'] = day_edit
        return jsonify(status="ok", series=result)
    except Exception as exc:
        return _provider_error(exc)


@bp.post("/series/interval")
def series_interval():
    if error := _authorized():
        return error
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or body.get("confirm") is not True
            or type(body.get("interval")) is not int or not 1 <= body["interval"] <= 365
            or not isinstance(body.get("series_version"), str) or not 0 < len(body["series_version"]) <= 1024
            or body.get("frequency") not in (None, "daily", "weekly", "monthly", "yearly")
            or (body.get("end_date") is not None and (not isinstance(body["end_date"], str) or len(body["end_date"]) != 10))
            or type(body.get("remove_end", False)) is not bool
            or (body.get("remove_end") is True and body.get("end_date") is not None)
            or (body.get("tz") is not None and (not isinstance(body["tz"], str) or not 0 < len(body["tz"]) <= 128))
            or (body.get("occurrence_count") is not None and (type(body["occurrence_count"]) is not int or not 1 <= body["occurrence_count"] <= 9999 or body.get("end_date") is not None or body.get("remove_end") is True))):
        return _error("Review and confirm a repeat interval from 1 to 365.", 400)
    if "weekdays" in body:
        try:
            from intelliplan.services.event_edit_times import validate_weekdays
            validate_weekdays(body["weekdays"])
            if body.get("frequency") != "weekly":
                raise ValueError
        except ValueError:
            return _error("Choose at least one valid weekday for a weekly repeat.", 400)
    write_possible = False
    try:
        provider, client, row, creds, token = _series_context(body)
        adapter = google_event_editor if provider == "google" else outlook_event_editor
        write_possible = True
        args = (client, body["calendar"], body["event"], body["version"], body["series_version"], body["interval"])
        options = {"frequency": body["frequency"]} if body.get("frequency") else {}
        if body.get("tz"):
            options["zone"] = body["tz"]
        if body.get("end_date") is not None:
            options["end_date"] = body["end_date"]
        if body.get("remove_end") is True:
            options["remove_end"] = True
        if body.get("occurrence_count") is not None:
            options["occurrence_count"] = body["occurrence_count"]
        if "weekdays" in body:
            options["weekdays"] = body["weekdays"]
        adapter.update_interval(*args, **options)
        refreshed = _persist_refresh(row, creds, token) if provider == "google" else True
        return jsonify(status="ok", saved=True, reconnect_required=not refreshed)
    except Exception as exc:
        return _provider_error(exc, write_possible=write_possible)


@bp.post('/series/time')
def series_time():
    if error := _authorized():
        return error
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or body.get('confirm') is not True
            or not isinstance(body.get('series_version'), str) or not 0 < len(body['series_version']) <= 1024
            or not isinstance(body.get('wall_time'), str) or not re.fullmatch(r'\d{2}:\d{2}', body['wall_time'])
            or type(body.get('duration_minutes')) is not int or not 1 <= body['duration_minutes'] <= 10080):
        return _error('Review and confirm a valid series time and duration.', 400)
    try:
        time.fromisoformat(body['wall_time'])
        start_date = body.get('start_date')
        if 'start_date' in body and (not isinstance(start_date, str) or len(start_date) != 10
                                     or date.fromisoformat(start_date).isoformat() != start_date):
            raise ValueError
    except ValueError:
        return _error('Choose a valid series start date and time.', 400)
    write_possible = False
    try:
        provider, client, row, creds, token = _series_context(body)
        adapter = google_event_editor if provider == 'google' else outlook_event_editor
        write_possible = True
        adapter.update_series_time(client, body['calendar'], body['event'], body['version'],
                                   body['series_version'], body['wall_time'], body['duration_minutes'],
                                   **({'start_date': start_date} if start_date is not None else {}))
        refreshed = _persist_refresh(row, creds, token) if provider == 'google' else True
        return jsonify(status='ok', saved=True, reconnect_required=not refreshed)
    except Exception as exc:
        return _provider_error(exc, write_possible=write_possible)


@bp.post('/series/days')
def series_days():
    if error := _authorized():
        return error
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or body.get('confirm') is not True
            or not isinstance(body.get('series_version'), str) or not 0 < len(body['series_version']) <= 1024
            or type(body.get('duration_days')) is not int or not 1 <= body['duration_days'] <= 366):
        return _error('Review and confirm a series length from 1 to 366 days.', 400)
    start_date = body.get('start_date')
    if 'start_date' in body:
        try:
            if (not isinstance(start_date, str) or len(start_date) != 10
                    or date.fromisoformat(start_date).isoformat() != start_date):
                raise ValueError
        except ValueError:
            return _error('Choose a valid first date for the all-day series.', 400)
    write_possible = False
    try:
        provider, client, row, creds, token = _series_context(body)
        adapter = google_event_editor if provider == 'google' else outlook_event_editor
        write_possible = True
        adapter.update_series_days(client, body['calendar'], body['event'], body['version'],
                                   body['series_version'], body['duration_days'],
                                   **({'start_date': start_date} if start_date is not None else {}))
        refreshed = _persist_refresh(row, creds, token) if provider == 'google' else True
        return jsonify(status='ok', saved=True, reconnect_required=not refreshed)
    except Exception as exc:
        return _provider_error(exc, write_possible=write_possible)
