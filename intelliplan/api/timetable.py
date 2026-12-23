"""Class timetable and the Today timeline.

Endpoints:

  GET    /api/timetable                       classes, rotation, bell, today's label
  POST   /api/timetable/classes               add one class
  POST   /api/timetable/classes/bulk          save several (confirmed photo drafts)
  PATCH  /api/timetable/classes/<id>          edit one
  DELETE /api/timetable/classes/<id>          remove one
  PUT    /api/timetable/settings              rotation, anchor ("today is B"),
                                              no-school days, bell schedule
  POST   /api/timetable/import                {source: auto|studentvue|schoology}
  POST   /api/timetable/photo                 image → draft classes (not saved)
  GET    /api/today/timeline?date=YYYY-MM-DD  the day, merged and to scale
  POST   /api/today/timeline/move             {block_id, date, start, preview}

Signed-in only: a timetable is a standing fact about a student, and a
guest session is not somewhere to keep one.

The move endpoint follows the same contract as ``/api/schedule/adjust``:
``preview: true`` prices the move and saves nothing; the commit recomputes
the price against the plan as it is now (a preview is a claim the browser
made) and refuses a move into a class or another block.
Reviewed agenda moves can also supply destination_date and duration_minutes.

Feature flag ``timetable`` is a kill switch (default on). Off, every route
404s and the scheduler no longer sees class time.
"""

from __future__ import annotations

import base64
import hmac
import json
import logging
import re
from collections import Counter
from collections.abc import Mapping
from datetime import date, datetime, timedelta, timezone

from flask import Blueprint, current_app, jsonify, request
from intelliplan.persistence.timetable import TimetableError, timetable_repository, SETTINGS_FIELDS
from intelliplan.persistence.schedule_plans import plan_revision, plans
from intelliplan.persistence.json_values import loads_exact, dumps_exact
from flask_login import current_user

from intelliplan.domain.timetable import (
    MAX_CYCLE_LENGTH,
    ROTATION_KINDS,
    WEEKDAY_ABBR,
    Rotation,
    anchor_for_today,
    fmt_clock,
    is_school_day,
    label_for_index,
    parse_clock,
    parse_int_list,
    parse_skip_day,
    parse_weekdays,
    rotation_day,
    rotation_label,
)
from intelliplan.services import timeline as timeline_service
from intelliplan.services.calendar_availability import CalendarUnavailable

logger = logging.getLogger(__name__)

bp = Blueprint("timetable", __name__)

FLAG_KEY = "timetable"
MAX_CLASSES = 30
MAX_SKIP_DAYS = 80
MAX_CLASS_MINUTES = 6 * 60
MAX_IMAGE_BYTES = 10 * 1024 * 1024
_ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}


def _app():
    import App  # lazy: App imports this module's blueprint at boot

    return App


def _fail(message, code=400, **extra):
    return jsonify({"status": "error", "message": message, **extra}), code


def timetable_enabled():
    App = _app()
    store = current_app.extensions.get('mongo_store')
    flag = store.database.feature_flags.find_one({'key': FLAG_KEY}) if store is not None else None
    return (flag is None or flag.get('enabled') is True) if store is not None else App.feature_enabled(FLAG_KEY)


def _guard():
    """``(user_id, None)`` or ``(None, error_response)``."""
    if not timetable_enabled():
        return None, _fail("Not found.", 404)
    if not current_user.is_authenticated:
        return None, _fail("Sign in to keep a timetable.", 401)
    return current_user.id, None


def _settings_row(uid, create=False):
    from intelliplan.persistence.timetable import TimetableRecord
    return timetable_repository().get_settings(uid) or (TimetableRecord(configuration=True) if create else None)


def _rotation(uid):
    row = _settings_row(uid)
    return (row.rotation() if row else Rotation()), (row.bell() if row else {})


def _class_rows(uid):
    return timetable_repository().list(uid)


def _parse_date(raw):
    text = str(raw or "").strip()[:10]
    if not text:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def _state(uid, today=None):
    today = today or date.today()
    rotation, bell = _rotation(uid)
    meetings = [r.to_meeting() for r in _class_rows(uid)]
    n = rotation_day(today, rotation)
    row = _settings_row(uid)
    return {
        "status": "ok",
        "classes": [m.with_bell(bell).to_dict() | {"inherits_bell": not m.timed and m.with_bell(bell).timed}
                    for m in meetings],
        "settings": {
            **rotation.to_dict(),
            "bell": bell,
            "last_import_source": (row.last_import_source if row else "") or "",
            "last_import_at": row.last_import_at.isoformat() if row and row.last_import_at else None,
            "day_labels": [label_for_index(rotation, i) for i in range(1, rotation.length + 1)]
            if rotation.rotates else [],
        },
        "today": {
            "date": today.isoformat(),
            "rotation_day": n,
            "rotation_label": rotation_label(today, rotation),
            "needs_anchor": rotation.rotates and rotation.anchor_date is None,
        },
    }


def _after_change(uid):
    """Class time feeds the plan; anything cached from before is stale."""
    App = _app()
    try:
        App.invalidate_schedule_cache(user_id=uid)
    except Exception:
        pass
    try:
        from intelliplan.api.command_center import invalidate_today

        invalidate_today(uid)
    except Exception:
        pass


# ── Validation ───────────────────────────────────────────────────────


def _clean_class(data, *, partial=False, max_rotation=MAX_CYCLE_LENGTH):
    """``(fields, error)``. ``fields`` holds only what was sent when partial."""
    if not isinstance(data, dict):
        return None, "Send a JSON object."
    out = {}
    if not partial or "course" in data:
        course = str(data.get("course") or data.get("name") or "").strip()[:256]
        if not course:
            return None, "Enter the class name."
        out["course"] = course
    for field, limit in (("period", 32), ("room", 64), ("teacher", 128), ("color", 16)):
        if not partial or field in data:
            out[field] = str(data.get(field) or "").strip()[:limit]
    if not partial or "start" in data or "end" in data:
        start_raw, end_raw = data.get("start"), data.get("end")
        start = parse_clock(start_raw) if start_raw not in (None, "") else None
        end = parse_clock(end_raw) if end_raw not in (None, "") else None
        if (start_raw not in (None, "") and start is None) or (end_raw not in (None, "") and end is None):
            return None, "Times look like 08:15 or 1:30 PM."
        if (start is None) != (end is None):
            return None, "Give both a start and an end time, or neither."
        if start is not None:
            if end <= start:
                return None, "The class has to end after it starts."
            if end - start > MAX_CLASS_MINUTES:
                return None, "A single class can't be longer than six hours."
        out["start_time"] = fmt_clock(start) if start is not None else ""
        out["end_time"] = fmt_clock(end) if end is not None else ""
    if not partial or "weekdays" in data:
        days = parse_weekdays(data.get("weekdays"))
        out["weekdays"] = ",".join(WEEKDAY_ABBR[d] for d in days)
    if not partial or "rotation_days" in data:
        out["rotation_days"] = ",".join(
            str(n) for n in parse_int_list(data.get("rotation_days"), hi=max_rotation)
        )
    return out, None




# ── Timetable CRUD ───────────────────────────────────────────────────


@bp.route("/api/timetable", methods=["GET"])
def timetable_get():
    uid, err = _guard()
    if err:
        return err
    return jsonify(_state(uid, _parse_date(request.args.get("date"))))


@bp.route("/api/timetable/classes", methods=["POST"])
def timetable_add_class():
    uid, err = _guard()
    if err:
        return err
    if len(_class_rows(uid)) >= MAX_CLASSES:
        return _fail(f"A timetable holds up to {MAX_CLASSES} classes.")
    fields, problem = _clean_class(request.get_json(silent=True))
    if problem:
        return _fail(problem)
    try:
        timetable_repository().add(uid, {'source': 'manual', **fields}, MAX_CLASSES)
    except TimetableError as exc:
        return _fail(str(exc))
    except Exception as exc:
        logger.warning("timetable add failed: %s", exc)
        return _fail("Could not save that class. Please try again.", 500)
    _after_change(uid)
    return jsonify(_state(uid))


@bp.route("/api/timetable/classes/bulk", methods=["POST"])
def timetable_add_bulk():
    uid, err = _guard()
    if err:
        return err
    body = request.get_json(silent=True) or {}
    rows = body.get("classes") if isinstance(body, dict) else None
    if not isinstance(rows, list) or not rows:
        return _fail("Send {\"classes\": [...]}.")
    source = str(body.get("source") or "manual")
    if source not in ("manual", "photo"):
        source = "manual"
    cleaned = []
    for row in rows[:MAX_CLASSES]:
        fields, problem = _clean_class(row)
        if problem:
            return _fail(f"{(row or {}).get('course') or 'A class'}: {problem}" if isinstance(row, dict) else problem)
        cleaned.append(fields)
    saved = _upsert(uid, cleaned, source)
    if saved is None:
        return _fail("Could not save those classes. Please try again.", 500)
    _after_change(uid)
    return jsonify({**_state(uid), "saved": saved})


@bp.route("/api/timetable/classes/<int:class_id>", methods=["PATCH", "DELETE"])
def timetable_modify_class(class_id):
    uid, err = _guard()
    if err:
        return err
    fields = None
    if request.method != 'DELETE':
        fields, problem = _clean_class(request.get_json(silent=True), partial=True)
        if problem:
            return _fail(problem)
    try:
        if not timetable_repository().modify(uid, class_id, fields):
            return _fail("Class not found.", 404)
    except Exception as exc:
        logger.warning("timetable modify failed: %s", type(exc).__name__)
        return _fail("Could not save that change.", 500)
    _after_change(uid)
    return jsonify(_state(uid))


@bp.route("/api/timetable/settings", methods=["PUT", "POST"])
def timetable_settings():
    uid, err = _guard()
    if err:
        return err
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _fail("Send a JSON object.")
    try:
        timetable_repository().change_settings(uid, lambda row: _clean_settings(row, data))
    except TimetableError as exc:
        return _fail(str(exc))
    except Exception as exc:
        logger.warning("timetable settings failed: %s", type(exc).__name__)
        return _fail("Could not save your timetable settings.", 500)
    _after_change(uid)
    return jsonify(_state(uid, _parse_date(data.get("date"))))


def _clean_settings(row, data):
    if "kind" in data:
        kind = str(data.get("kind") or "none")
        if kind not in ROTATION_KINDS:
            raise TimetableError("Rotation must be none, ab, cycle or week.")
        if kind != (row.rotation_kind or "none"):
            # A different rotation means the old anchor names a day that no
            # longer exists.
            row.anchor_date, row.anchor_day = None, 1
        row.rotation_kind = kind
    if "length" in data:
        try:
            length = int(data.get("length"))
        except (TypeError, ValueError):
            raise TimetableError("Cycle length must be a number.")
        if not 2 <= length <= MAX_CYCLE_LENGTH:
            raise TimetableError(f"Cycles run from 2 to {MAX_CYCLE_LENGTH} days.")
        row.cycle_length = length
    if "school_weekdays" in data:
        days = parse_weekdays(data.get("school_weekdays"))
        if not days:
            raise TimetableError("Pick at least one school day.")
        row.school_weekdays = ",".join(WEEKDAY_ABBR[d] for d in days)
    if "skip_days" in data:
        raw = data.get("skip_days")
        if not isinstance(raw, list):
            raise TimetableError("skip_days must be a list.")
        skips = []
        for item in raw[:MAX_SKIP_DAYS]:
            skip = parse_skip_day(item)
            if skip is None:
                raise TimetableError("Each no-school day needs a date (YYYY-MM-DD), and ranges must be under 4 months.")
            skips.append({"start": skip.start.isoformat(), "end": skip.end.isoformat(), "label": skip.label})
        row.skip_days_json = json.dumps(sorted(skips, key=lambda s: s["start"]))
    if "bell" in data:
        raw = data.get("bell")
        if not isinstance(raw, dict):
            raise TimetableError("bell must map a period to [start, end].")
        bell = {}
        for period, span in list(raw.items())[:20]:
            if not isinstance(span, (list, tuple)) or len(span) < 2:
                raise TimetableError(f"Period {period}: give a start and an end time.")
            start, end = parse_clock(span[0]), parse_clock(span[1])
            if start is None or end is None or end <= start:
                raise TimetableError(f"Period {period}: the times don't make sense.")
            bell[str(period).strip()[:32]] = [fmt_clock(start), fmt_clock(end)]
        row.bell_json = json.dumps(bell)

    rotation = row.rotation()
    if "today_is" in data:
        if not rotation.rotates:
            raise TimetableError("Choose a rotation first.")
        today = _parse_date(data.get("date")) or date.today()
        n = parse_int_list([data.get("today_is")], hi=rotation.length)
        if not n:
            raise TimetableError("That isn't a day in this rotation.")
        if rotation.kind != "week" and not is_school_day(today, rotation):
            raise TimetableError("There's no school that day. Pick a school day to set the rotation from.")
        anchored = anchor_for_today(today, n[0], rotation)
        row.anchor_date, row.anchor_day = anchored.anchor_date, anchored.anchor_day
    elif "anchor_date" in data:
        row.anchor_date = _parse_date(data.get("anchor_date"))
        if "anchor_day" in data:
            n = parse_int_list([data.get("anchor_day")], hi=rotation.length)
            row.anchor_day = n[0] if n else 1
    return {key: getattr(row, key) for key in SETTINGS_FIELDS}


# ── Import ───────────────────────────────────────────────────────────


def _upsert(uid, rows, source, result=None):
    try:
        transform = (lambda row: _import_settings(row, result, source)) if result is not None else None
        return timetable_repository().import_classes(uid, rows, source, transform)
    except Exception as exc:
        logger.warning("timetable upsert failed: %s", type(exc).__name__)
        return None


def _rows_for_upsert(classes, max_rotation):
    out = []
    for item in classes:
        fields, problem = _clean_class(item, max_rotation=max_rotation)
        if problem:
            # A class with impossible times is still a class: keep the name,
            # drop the times, and let the editor ask for them.
            fields, problem = _clean_class({**item, "start": "", "end": ""}, max_rotation=max_rotation)
            if problem:
                continue
        fields["external_id"] = item.get("external_id") or ""
        out.append(fields)
    return out


def _import_settings(row, result, source):
    hint = result.get("rotation_hint")
    if hint and (row.rotation_kind or "none") == "none" and hint.get("kind") in ROTATION_KINDS:
        row.rotation_kind = hint["kind"]
        row.cycle_length = int(hint.get("length") or 2)
        anchor = _parse_date(hint.get("date"))
        if anchor and hint.get("today_is"):
            row.anchor_date, row.anchor_day = anchor, int(hint["today_is"])
    bell = row.bell()
    for period, span in (result.get("bell") or {}).items():
        bell.setdefault(str(period), list(span))
    row.bell_json = json.dumps(bell)
    row.last_import_source = source
    from time_utils import utcnow
    row.last_import_at = utcnow()
    return {key: getattr(row, key) for key in SETTINGS_FIELDS}


def _linked_account(kind):
    App = _app()
    acct = None
    try:
        acct = App._linked_account_by_type(kind)
    except Exception:
        acct = None
    if not acct:
        try:
            active = App.get_active_account()
        except Exception:
            active = None
        if active and active.get("login_type") == kind:
            acct = active
    return acct


def fetch_timetable(kind, acct):
    """Run one importer. Split out so tests can stub the network edge."""
    from intelliplan.integrations import timetable_import

    if kind == "studentvue":
        return timetable_import.fetch_studentvue_timetable(
            acct.get("sv_district_url"), acct.get("sv_username"), acct.get("sv_password"),
        )
    return timetable_import.fetch_schoology_timetable(
        acct.get("schoology_key"), acct.get("schoology_secret"),
    )


@bp.route("/api/timetable/import", methods=["POST"])
def timetable_import_route():
    uid, err = _guard()
    if err:
        return err
    body = request.get_json(silent=True)
    if body is None:
        body = {}
    if not isinstance(body, dict):
        return _fail("Send a JSON object with the timetable source.")
    wanted = str(body.get("source") or "auto").lower()
    if wanted not in ("auto", "studentvue", "schoology"):
        return _fail("source must be auto, studentvue or schoology.")
    kinds = ["studentvue", "schoology"] if wanted == "auto" else [wanted]
    empty_source = None
    unavailable_source = None
    for kind in kinds:
        acct = _linked_account(kind)
        if not acct:
            continue
        try:
            result = fetch_timetable(kind, acct)
        except Exception as exc:
            logger.warning("timetable import from %s failed: %s", kind, exc)
            unavailable_source = unavailable_source or kind
            continue
        classes = result.get("classes") or []
        if not classes:
            empty_source = empty_source or kind
            continue
        hint = result.get("rotation_hint") or {}
        max_rotation = int(hint.get("length") or MAX_CYCLE_LENGTH)
        saved = _upsert(uid, _rows_for_upsert(classes, max_rotation), kind, result)
        if saved is None:
            return _fail("Could not save your classes. Please try again.", 500)
        _after_change(uid)
        untimed = sum(1 for c in classes if not c.get("start"))
        needs_days = sum(1 for c in classes if c.get("needs_days"))
        return jsonify({
            **_state(uid), "imported": saved, "source": kind,
            "untimed": untimed, "needs_days": needs_days,
            "rotation_hint": result.get("rotation_hint"),
        })
    if unavailable_source:
        return _fail(
            "Your school's system didn't send a class schedule just now. "
            "Try again later, or add your classes by hand.",
            502, source=unavailable_source,
        )
    if empty_source:
        return jsonify({**_state(uid), "imported": 0, "source": empty_source,
                        "message": "Your school didn't share a class schedule. Add your classes by hand below."})
    return _fail("Connect StudentVUE or Schoology to import your schedule, or add classes by hand.",
                 409, needs_connection=True)


@bp.route("/api/timetable/photo", methods=["POST"])
def timetable_photo():
    """Read a photo of a printed schedule into *draft* classes.

    Nothing is saved: a vision model can misread a 3 as an 8, and a
    timetable that is silently wrong is worse than none. The student
    checks the drafts and saves them through ``/classes/bulk``.
    """
    uid, err = _guard()
    if err:
        return err
    App = _app()
    upload = request.files.get("image")
    if upload is None:
        return _fail("Choose a photo of your schedule.")
    if upload.content_type not in _ALLOWED_IMAGE_TYPES:
        return _fail("Use a JPEG, PNG, WebP or GIF image.")
    raw = upload.read()
    if not raw:
        return _fail("That photo is empty.")
    if len(raw) > MAX_IMAGE_BYTES:
        return _fail("That photo is too large. The limit is 10 MB.", 413)
    try:
        available = bool(App.ai_available())
    except Exception:
        available = False
    if not available:
        return _fail("Photo import isn't available right now. Add your classes by hand.",
                     503, fallback="manual")
    from intelliplan.integrations.timetable_import import PHOTO_PROMPT, parse_photo_timetable

    try:
        text = App.ai_vision(
            system_prompt="You read school timetables into structured data.",
            user_text=PHOTO_PROMPT,
            image_b64=base64.b64encode(raw).decode("ascii"),
            image_mime=upload.content_type,
            temperature=0.0,
            max_tokens=2000,
        )
    except Exception as exc:
        logger.warning("timetable photo read failed: %s", exc)
        return _fail("We couldn't read that photo just now. Add your classes by hand, or try again.",
                     502, fallback="manual")
    parsed = parse_photo_timetable(text or "")
    if not parsed["classes"]:
        return _fail("We couldn't find any classes in that photo. Try a sharper, straight-on shot.",
                     422, fallback="manual")
    return jsonify({"status": "ok", "draft": True, **parsed})


# ── Today timeline ───────────────────────────────────────────────────


def _active_plan(uid):
    row = plans().active(uid)
    if row is None:
        return None, None, {}
    try:
        data = loads_exact(row.schedule_data) if row.schedule_data else None
    except (TypeError, ValueError):
        data = None
    try:
        progress = loads_exact(row.progress_json) if row.progress_json else {}
    except (TypeError, ValueError):
        progress = {}
    return row, data if isinstance(data, dict) else None, progress if isinstance(progress, dict) else {}


def _calendar_busy(day):
    App = _app()
    try:
        return list((App._calendar_busy_by_date(1, start=day) or {}).get(day, []))
    except Exception as exc:
        logger.info("timeline calendar busy failed: %s", exc)
        return []


def _client_now(day):
    """The student's wall clock, when the page sends it (``now=HH:MM``).

    The server's clock is UTC; "the next class" has to be measured from
    the student's own time of day.
    """
    raw = request.args.get("now")
    if raw is None and request.method == "POST":
        body = request.get_json(silent=True)
        raw = body.get("now") if isinstance(body, dict) else None
    minute = parse_clock(raw)
    if minute is None or minute >= 24 * 60:
        return None
    return datetime.combine(day, datetime.min.time()).replace(hour=minute // 60 % 24, minute=minute % 60)


def _timeline_payload(uid, day, now=None):
    _row, data, progress = _active_plan(uid)
    rotation, bell = _rotation(uid)
    meetings = [r.to_meeting() for r in _class_rows(uid)]
    payload = timeline_service.build_timeline(
        day, schedule_data=data, progress=progress, meetings=meetings,
        rotation=rotation, bell=bell, busy=_calendar_busy(day), now=now,
    )
    payload["has_plan"] = bool(data and data.get("schedule"))
    payload["has_timetable"] = bool(meetings)
    return payload


def _weekly_commitments(uid):
    from intelliplan.persistence.identity import identities
    from scheduler_engine import parse_commitments
    identity = identities().get(uid)
    return parse_commitments(identity.weekly_commitments if identity else "")


def _move_timezone_label(zone: str, offset: int) -> str:
    if zone:
        return zone
    hours, minutes = divmod(abs(offset), 60)
    return f"UTC{'+' if offset >= 0 else '-'}{hours:02d}:{minutes:02d}"


def _add_calendar_search_windows(uid, day, items, clock_timezone):
    from intelliplan.services.event_edit_times import unique_local_instant
    from time_utils import zone_for

    name, offset = clock_timezone
    zone = zone_for(name) or timezone(timedelta(minutes=offset))
    midnight = datetime.combine(day, datetime.min.time())
    secret = current_app.secret_key
    if isinstance(secret, str):
        secret = secret.encode()
    for item in items:
        if item["kind"] != "busy":
            continue
        item["calendar_search_window"] = None
        start_minute, end_minute = item["start_minute"], item["end_minute"]
        try:
            start, end = (unique_local_instant(midnight + timedelta(minutes=minute), zone)
                          for minute in (start_minute, end_minute))
        except (ValueError, OverflowError):
            continue
        if end <= start or not secret:
            continue
        first, last = start.isoformat(), end.isoformat()
        scope = json.dumps(["calendar-busy-handoff", uid, day.isoformat(), start_minute, end_minute,
                            _move_timezone_label(name, offset), first, last]).encode()
        item["calendar_search_window"] = {"start": first, "end": last,
                                          "proof": hmac.digest(secret, scope, "sha256").hex()}


@bp.route("/api/scheduler/calendar", methods=["GET"])
def scheduler_calendar():
    from intelliplan.scheduler_clock import now_for, timezone_for

    uid, err = _guard()
    if err:
        return err
    clock_timezone = timezone_for(uid)
    now = now_for(uid, clock_timezone=clock_timezone)
    raw_day = request.args.get("date")
    day = _parse_date(raw_day) if raw_day else now.date()
    if day is None or (day - now.date()).days not in range(-366, 367):
        return _fail("Choose a date within one year of today.")
    days = request.args.get("days", type=int) if "days" in request.args else 1
    if (days is None or not 1 <= days <= 31 or (day - now.date()).days + days - 1 > 366
            or (days > 1 and "duration" in request.args)):
        return _fail("Choose up to 31 days within one year of today.")
    duration = request.args.get("duration", type=int)
    if "duration" in request.args and (duration is None or not 15 <= duration <= 240):
        return _fail("Choose an activity length between 15 minutes and 4 hours.")

    after = request.args.get("after_minute", type=int)
    if "after_minute" in request.args and (duration is None or after is None or not 0 <= after < 1440):
        return _fail("Choose a start minute and activity length for a later opening.")
    try:
        payload = calendar_agenda(uid, day, now, days=days, duration=duration,
                                  study_review=True, after_minute=after)
    except CalendarUnavailable:
        return _fail("Calendar availability couldn't be checked. Try again before adding an activity.", 503)
    if days == 1:
        payload["planner_today"] = now.date().isoformat()
        payload["calendar_timezone_label"] = _move_timezone_label(*clock_timezone)
        _add_calendar_search_windows(uid, day, payload["items"], clock_timezone)
    if now.date() <= day <= now.date() + timedelta(days=366) and days == 1 and payload.get("plan_revision"):
        payload["supports_reviewed_move"] = True
        payload["supports_reviewed_reschedule"] = True
        payload["supports_opening_search"] = True
        payload["supports_earlier_opening"] = True
        payload["move_timezone_label"] = payload["calendar_timezone_label"]
    return _app()._no_store(jsonify(payload))


def calendar_agenda(uid, day, now, *, days=1, duration=None, study_review=False, after_minute=None):
    """Shared scheduler agenda for a signed-in owner's validated date range."""
    from intelliplan.services.calendar_slots import first_opening
    from scheduler_engine import DAY_ABBR

    row, data, progress = _active_plan(uid)
    rotation, bell = _rotation(uid)
    meetings = [r.to_meeting() for r in _class_rows(uid)]
    unavailable = False
    try:
        busy = _app()._calendar_busy_by_date(days, start=day, require_complete=True) or {}
    except CalendarUnavailable:
        unavailable = True
        if duration is not None:
            raise
        busy = _app()._calendar_busy_by_date(days, start=day) or {}

    weekly = _weekly_commitments(uid)
    review_ids = Counter(
        timeline_service.stable_block_id(block)
        for entry in (data or {}).get("schedule") or [] if isinstance(entry, Mapping)
        for block in entry.get("blocks") or [] if isinstance(block, Mapping)
    ) if study_review and days == 1 else Counter()
    agendas = []
    for offset in range(days):
        current = day + timedelta(days=offset)
        agenda = timeline_service.build_timeline(
            current, schedule_data=data, progress=progress, meetings=meetings,
            rotation=rotation, bell=bell, busy=busy.get(current, ()),
            commitments=weekly.get(DAY_ABBR[current.weekday()], ()),
        )
        if review_ids:
            stable_ids = {timeline_service.stable_block_id(block) for block in timeline_service.day_blocks(data, current)}
            visible_ids = Counter(item["id"] for item in agenda["items"])
            for item in agenda["items"]:
                key = item["id"]
                if (item["kind"] == "study" and not item["done"] and key in stable_ids
                        and review_ids[key] == 1 and visible_ids[key] == 1):
                    item["reviewable"] = True
        agendas.append({
            "date": current.isoformat(),
            "items": agenda["items"],
            "exams": timeline_service.tomorrow_exams(current, data, progress),
        })

    payload = {"status": "ok", "calendar_unavailable": unavailable}
    if days > 1:
        payload["days"] = agendas
    else:
        payload.update(agendas[0])
        if study_review and data is not None:
            payload["plan_revision"] = plan_revision(row)
    if duration is not None:
        earliest = now.hour * 60 + now.minute + 1 if day == now.date() else 0
        intervals = [(item["start_minute"], item["end_minute"]) for item in payload["items"]]
        if after_minute is not None:
            earliest = max(earliest, after_minute + 1)
        payload["opening"] = first_opening(
            intervals, duration, earliest=earliest, chronological=after_minute is not None,
        ) if day >= now.date() else None
    return payload


@bp.route("/api/today/timeline", methods=["GET"])
def today_timeline():
    uid, err = _guard()
    if err:
        return err
    raw = request.args.get("date")
    day = _parse_date(raw)
    if raw and day is None:
        return _fail("date must be YYYY-MM-DD.")
    day = day or date.today()
    return jsonify({"status": "ok", **_timeline_payload(uid, day, _client_now(day))})


def _deadline_warning(block, destination, end_minute, clock_timezone):
    from intelliplan.intelligence.deadlines import local_deadline

    end = datetime.combine(destination, datetime.min.time()) + timedelta(minutes=end_minute)
    deadline = local_deadline(block.get("deadline_at"), *clock_timezone)
    if deadline is not None:
        if end > deadline:
            return {"kind": "deadline", "title": "Assignment deadline", "date": deadline.date().isoformat(),
                    "time": deadline.strftime("%H:%M")}
        return None
    due = _parse_date(block.get("due_date"))
    if due is not None and destination > due:
        return {"kind": "deadline", "title": "Assignment due date", "date": due.isoformat()}
    return None


@bp.route("/api/today/timeline/move", methods=["POST"])
def today_timeline_move():
    uid, err = _guard()
    if err:
        return err
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return _fail("Send a JSON object.")
    block_id = str(body.get("block_id") or "").strip()[:64]
    if not block_id:
        return _fail("block_id is required.")
    day = _parse_date(body.get("date"))
    if day is None:
        return _fail("date must be YYYY-MM-DD.")
    start = parse_clock(body.get("start"))
    if start is None:
        return _fail("start must be a time like 16:30.")
    preview = bool(body.get("preview"))
    find_opening = body.get("find_opening") is True
    earlier = body.get("earlier") is True
    if "earlier" in body and (not earlier or not find_opening or "allow_shorter" in body):
        return _fail("Earlier searches require a full-length opening preview.", 400, saved=False)
    if "allow_shorter" in body and (not find_opening or body["allow_shorter"] is not True):
        return _fail("Shorter alternatives require an opening preview.", 400, saved=False)
    if "find_opening" in body and (not find_opening or body.get("preview") is not True
                                   or "destination_date" not in body or "duration_minutes" not in body):
        return _fail("Find an opening from a reviewed session before saving.", 400, saved=False)
    expanded = "destination_date" in body or "duration_minutes" in body
    destination = day
    duration = None
    if expanded:
        if "expected_plan_revision" not in body:
            return _fail("Review a scheduled study block before changing its day or length.")
        if "destination_date" in body:
            destination = _parse_date(body["destination_date"])
            if destination is None or body["destination_date"] != destination.isoformat():
                return _fail("destination_date must be YYYY-MM-DD.")
        if "duration_minutes" in body:
            duration = body["duration_minutes"]
            if type(duration) is not int or not 5 <= duration <= 300:
                return _fail("Choose a study session between 5 and 300 minutes.", 422, saved=False)

    row, data, progress = _active_plan(uid)
    if row is None or not data:
        return _fail("There's no saved plan to move blocks in yet.", 404)
    zone_name = body.get("timezone") or ""
    expected_revision = body.get("expected_plan_revision")
    if "expected_plan_revision" in body:
        from intelliplan.scheduler_clock import now_for, timezone_for

        if (not isinstance(expected_revision, str) or not re.fullmatch(r"[a-f0-9]{64}", expected_revision)
                or body.get("block_id") != block_id or body.get("date") != day.isoformat()
                or body.get("start") != fmt_clock(start)
                or body.get("require_unplaced") is True):
            return _fail("Review a scheduled study block before moving it.")
        clock_timezone = timezone_for(uid)
        timezone_label = _move_timezone_label(*clock_timezone)
        if body.get("expected_timezone_label") != timezone_label:
            return _fail("Your plan's time zone changed. Review the updated schedule.",
                         409, error_code="move_review_changed", saved=False)
        now = now_for(uid, clock_timezone=clock_timezone)
        if not 0 <= (day - now.date()).days <= 366:
            return _fail("This session is outside the editable date range. Review the updated schedule.",
                         409, error_code="move_review_changed", saved=False)
        if not 0 <= (destination - now.date()).days <= 366:
            return _fail("Choose today or a date within one year.", 422, saved=False)
        if not find_opening and destination == now.date() and start <= now.hour * 60 + now.minute:
            return _fail("Choose a time later today.", 422, saved=False)
        # Include positional keys when checking collisions because the existing
        # move writer uses them as a fallback for older saved plans.
        entries = [entry for entry in data.get("schedule") or [] if isinstance(entry, Mapping)]
        day_entries = [entry for entry in entries if str(entry.get("date") or "")[:10] == day.isoformat()]
        destination_entries = [entry for entry in entries
                               if str(entry.get("date") or "")[:10] == destination.isoformat()]
        matches = [
            (entry.get("date"), index, block)
            for entry in entries
            for index, block in enumerate(b for b in entry.get("blocks") or [] if isinstance(b, Mapping))
            if timeline_service.block_key(block, index) == block_id
        ]
        if (expected_revision != plan_revision(row) or len(day_entries) != 1 or len(destination_entries) > 1
                or len(matches) != 1
                or matches[0][0] != day.isoformat()
                or timeline_service.stable_block_id(matches[0][2]) != block_id
                or matches[0][2].get("unplaced") or matches[0][2].get("is_break")
                or timeline_service.block_completed(matches[0][2], progress, matches[0][1])):
            return _fail("This study block changed. Review the updated schedule.",
                         409, error_code="move_review_changed", saved=False)
        if expanded:
            touched = [day] if destination == day else [day, destination]
            if (any(not isinstance(entry.get("blocks", []), list) for entry in day_entries + destination_entries)
                    or any(timeline_service.stable_block_id(block) is None
                           for current in touched
                           for block in timeline_service.day_blocks(data, current))):
                return _fail("Some blocks on these days have no stable ID. Refresh the plan before rescheduling.",
                             409, error_code="move_review_changed", saved=False)
        zone_name = clock_timezone[0]
    rotation, bell = _rotation(uid)
    meetings = [r.to_meeting() for r in _class_rows(uid)]
    from scheduler_engine import DAY_ABBR
    try:
        calendar_busy = _app()._calendar_busy_by_date(1, start=destination, require_complete=True) or {}
    except CalendarUnavailable:
        return _fail("Calendar availability couldn't be checked. Try again before moving this session.",
                     503, error_code="calendar_unavailable", saved=False)
    busy = list(calendar_busy.get(destination, ())) + _weekly_commitments(uid).get(DAY_ABBR[destination.weekday()], [])
    if find_opening:
        latest_start = None
        earliest = start + 15
        if earlier:
            earliest = timeline_service.MOVE_FLOOR
            latest_start = start - 15
            from intelliplan.intelligence.deadlines import local_deadline
            deadline = local_deadline(matches[0][2].get("deadline_at"), *clock_timezone)
            if deadline is not None and deadline.date() == destination:
                latest_start = min(latest_start, deadline.hour * 60 + deadline.minute - duration)

        if destination == now.date():
            earliest = max(earliest, now.hour * 60 + now.minute + 1)

        def opening(minutes):
            candidate = timeline_service.next_open_start(
                day, block_id, earliest, minutes, destination=destination, schedule_data=data,
                latest_start=latest_start,
                meetings=meetings, rotation=rotation, bell=bell, busy=busy,
            )
            if candidate is None or _deadline_warning(matches[0][2], destination, candidate + minutes, clock_timezone):
                return None
            return candidate

        start = opening(duration)
        if start is None and body.get("allow_shorter") is True:
            # Every shorter duration also fits a valid gap. Reuse the same busy snapshot.
            left, right = 5, duration - 1
            while left <= right:
                mid = (left + right) // 2
                candidate = opening(mid)
                if candidate is not None:
                    start, duration = candidate, mid
                    left = mid + 1
                else:
                    right = mid - 1
        if start is None:
            if earlier:
                return _fail("No earlier opening fits the full session on this day.",
                             422, error_code="no_study_opening", saved=False)
            return _fail("No later opening fits before midnight and the deadline. Shorten the session or choose another day.",
                         422, error_code="no_study_opening", saved=False)
    check = timeline_service.check_move(
        day, block_id, start, schedule_data=data, meetings=meetings,
        rotation=rotation, bell=bell, busy=busy, destination_day=destination if expanded else None,
        duration_minutes=duration,
    )
    if not check.found:
        return _fail(check.summary, 404)
    if zone_name:
        try:
            from zoneinfo import ZoneInfo
            from intelliplan.services.event_edit_times import unique_local_instant
            if not isinstance(zone_name, str) or len(zone_name) > 128:
                raise ValueError
            zone = ZoneInfo(zone_name)
            midnight = datetime.combine(destination, datetime.min.time())
            first = unique_local_instant(midnight + timedelta(minutes=check.start_minute), zone)
            last = unique_local_instant(midnight + timedelta(minutes=check.end_minute), zone)
            if last - first != timedelta(minutes=check.end_minute - check.start_minute):
                raise ValueError
        except (ValueError, TypeError, KeyError, OverflowError):
            return _fail("This time crosses a clock change or is ambiguous. Choose another time.",
                         422, error_code="invalid_local_time", saved=False)
    details = check.to_dict(destination if expanded else None)
    original = next((block for index, block in enumerate(timeline_service.day_blocks(data, day))
                     if timeline_service.block_key(block, index) == block_id), {})
    if expanded and check.allowed:
        due = _deadline_warning(original, destination, check.end_minute, clock_timezone)
        if due is not None:
            details["warnings"].append(due)
            details["summary"] += " This session would finish after the assignment deadline."
    result = {"status": "ok", "preview": preview, **details}
    if find_opening:
        result["found_opening"] = True
        if duration < body["duration_minutes"]:
            result["shortened"] = True
    source = {key: str(original.get(key) or "") for key in
              ("task_id", "assignment", "start_iso", "end_iso", "time_slot", "duration_minutes")}
    source["unplaced"] = bool(original.get("unplaced"))
    require_unplaced = body.get("require_unplaced") is True
    if require_unplaced and not source["unplaced"]:
        return _fail("This session already has a time. Refresh your plan to see it.",
                     409, error_code="session_already_placed", saved=False)
    reviewed = {"block_id": block_id, "date": day.isoformat(), "timezone": zone_name,
                "require_unplaced": require_unplaced, "details": details, "source": source}
    if expected_revision is not None:
        reviewed.update(plan_revision=expected_revision, timezone_label=timezone_label)
    if expanded:
        reviewed.update(destination_date=destination.isoformat(), duration_minutes=details["block"]["duration_minutes"])
    if preview:
        return jsonify({**result, "saved": False, "reviewed": reviewed})
    if not check.allowed:
        return jsonify({**result, "status": "error", "message": check.summary, "saved": False}), 409
    if body.get("reviewed") != reviewed:
        return _fail("The plan or calendar availability changed. Refresh the page and review the move again.",
                     409, error_code="move_review_changed", saved=False)

    if expected_revision is not None:
        from active_glue import _get_repository

        if timezone_for(uid) != clock_timezone:
            return _fail("Your plan's time zone changed. Review the updated schedule.",
                         409, error_code="move_review_changed", saved=False)
        repo = _get_repository()
        if repo.active(user_id=uid, guest_id=None) is not None:
            return _fail("Finish Active Study before moving a study session.", 409, saved=False)

    try:
        if expanded:
            timeline_service.apply_reschedule(data, day, destination, block_id, check)
        else:
            timeline_service.apply_move(data, day, block_id, check)
        serialized = dumps_exact(data)
        if not plans().replace(uid, row, serialized):
            return _fail("Your plan changed while moving that block. Refresh and try again.", 409, saved=False)
    except Exception as exc:
        logger.warning("timeline move save failed: %s", type(exc).__name__)
        return _fail("Couldn't save that move. Refresh your plan before trying again.", 500)
    _after_change(uid)
    placed = next((block for index, block in enumerate(timeline_service.day_blocks(data, destination))
                   if timeline_service.block_key(block, index) == block_id), None)
    placed_fields = {key: placed[key] for key in ("block_id", "start_iso", "end_iso", "time_slot", "duration_minutes")
                     if placed is not None and key in placed}
    if expanded:
        placed_fields.update(block_id=block_id, date=destination.isoformat())
    return jsonify({**result, "saved": True, "placed": placed_fields,
                    "schedule_id": row.id, "revision": _app()._schedule_edit_revision(serialized),
                    "timeline": _timeline_payload(uid, destination, _client_now(destination))})
