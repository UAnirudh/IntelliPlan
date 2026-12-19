"""Validate explicitly selected calendar times without guessing a DST offset."""

from datetime import date, datetime, timedelta, timezone, tzinfo
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


class InvalidRepeatEnd(ValueError):
    pass


class InvalidSeriesStart(ValueError):
    pass


WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def local_instants(local, zone):
    """Return all UTC instants corresponding to a local wall time."""
    if local.tzinfo is not None:
        raise ValueError("Expected a local wall time without an offset.")
    if not isinstance(zone, tzinfo):
        raise ValueError("A valid time zone is required.")
    candidates = set()
    for fold in (0, 1):
        aware = local.replace(tzinfo=zone, fold=fold)
        utc = aware.astimezone(timezone.utc)
        if utc.astimezone(zone).replace(tzinfo=None) == local:
            candidates.add(utc)
    return candidates


def unique_local_instant(local, zone):
    """Resolve a wall time only when it represents exactly one UTC instant."""
    candidates = local_instants(local, zone)
    if len(candidates) != 1:
        raise ValueError("The local time is ambiguous or does not exist.")
    return next(iter(candidates))


def earliest_series_date(zone):
    return datetime.now(zone).date() + timedelta(days=1)


def future_series_date(value, zone, *, last_date=None):
    """Parse a strict date that begins after today in the series time zone."""
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise InvalidSeriesStart("Choose a valid first date for the series.")
    try:
        first = date.fromisoformat(value)
    except ValueError:
        raise InvalidSeriesStart("Choose a valid first date for the series.") from None
    if first < earliest_series_date(zone):
        raise InvalidSeriesStart("Choose a first date after today in the series time zone.")
    if last_date is not None and first > last_date:
        raise InvalidSeriesStart(f"Choose a first date on or before {last_date.isoformat()}, the last allowed occurrence start.")
    return first


def new_series_times(start_utc, zone, wall_time, minutes, *, start_date=None):
    """Apply a wall time and elapsed duration on the chosen series start day."""
    if type(minutes) is not int or not 1 <= minutes <= 10080:
        raise ValueError("Choose a duration between one minute and seven days.")
    if not isinstance(wall_time, str) or not re.fullmatch(r'\d{2}:\d{2}', wall_time):
        raise ValueError("Choose a valid series start time.")
    if not isinstance(start_utc, datetime) or start_utc.utcoffset() is None or not isinstance(zone, tzinfo):
        raise ValueError("The series time zone is unavailable.")
    anchor = start_date if start_date is not None else start_utc.astimezone(zone).date()
    hour, minute = map(int, wall_time.split(':'))
    local = datetime(anchor.year, anchor.month, anchor.day, hour, minute)
    new_start = unique_local_instant(local, zone)
    new_end = new_start + timedelta(minutes=minutes)
    end_wall = new_end.astimezone(zone).replace(tzinfo=None)
    if unique_local_instant(end_wall, zone) != new_end:
        raise ValueError("The series end time is ambiguous.")
    return new_start, new_end


def validate_weekdays(days):
    """Return a canonical nonempty set of weekday names."""
    if (not isinstance(days, list) or not days or len(days) > 7
            or any(not isinstance(day, str) or day not in WEEKDAYS for day in days)
            or len(set(days)) != len(days)):
        raise ValueError("Choose at least one valid weekday.")
    return [day for day in WEEKDAYS if day in days]


def validate_times(start, end, zone_name):
    """Return UTC instants for two offset-bearing local times in an IANA zone.

    An explicit offset disambiguates repeated wall times. Round-tripping via UTC
    rejects spring-forward gaps and offsets that don't belong to the chosen zone.
    """
    if not isinstance(zone_name, str) or not zone_name or len(zone_name) > 128:
        raise ValueError("Choose a valid time zone.")
    try:
        zone = ZoneInfo(zone_name)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("Choose a valid time zone.") from None

    def parse(value):
        if not isinstance(value, str) or len(value) > 64 or "T" not in value:
            raise ValueError("Choose a valid date and time with an offset.")
        try:
            parsed = datetime.fromisoformat(value)
            if parsed.utcoffset() is None:
                raise ValueError
            instant = parsed.astimezone(timezone.utc)
            local = instant.astimezone(zone)
        except (OverflowError, TypeError, ValueError):
            raise ValueError("Choose a valid date and time with an offset.") from None
        if local.replace(tzinfo=None) != parsed.replace(tzinfo=None) or local.utcoffset() != parsed.utcoffset():
            raise ValueError("That time and offset do not match the selected time zone.")
        return instant

    first, last = parse(start), parse(end)
    if last <= first:
        raise ValueError("The end must be after the start.")
    return first, last


def validate_dates(start, end):
    """Validate an all-day range with an exclusive end date."""
    try:
        if not all(isinstance(value, str) and len(value) == 10 for value in (start, end)):
            raise ValueError
        first, last = date.fromisoformat(start), date.fromisoformat(end)
        if first.isoformat() != start or last.isoformat() != end or last <= first:
            raise ValueError
    except (TypeError, ValueError):
        raise ValueError("Choose valid dates with the end after the start.") from None
    return first, last


def validate_repeat_end(value, anchor):
    """Check a user-chosen inclusive repeat end date against the series start."""
    try:
        if not all(isinstance(v, str) and len(v) == 10 for v in (value, anchor)):
            raise ValueError
        end, start = date.fromisoformat(value), date.fromisoformat(anchor)
        if end.isoformat() != value or start.isoformat() != anchor or end < start:
            raise ValueError
    except (TypeError, ValueError):
        raise InvalidRepeatEnd("Choose an end date on or after the series start.") from None
    return end
