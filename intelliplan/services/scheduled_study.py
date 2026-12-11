"""Choose one due study block using the account's stored time zone."""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from intelliplan.services.focus_shield import block_window
from intelliplan.services.timeline import stable_block_id
from time_utils import zone_for

START_WINDOW = timedelta(seconds=90)


@dataclass(frozen=True)
class DueStudyBlock:
    block_id: str
    day: str
    started_after: datetime
    started_before: datetime


def _unambiguous_utc(local, zone):
    first = local.replace(tzinfo=zone, fold=0).astimezone(timezone.utc)
    second = local.replace(tzinfo=zone, fold=1).astimezone(timezone.utc)
    if first != second or first.astimezone(zone).replace(tzinfo=None) != local:
        return None
    return first.replace(tzinfo=None)


def due_study_block(schedule: Any, zone_name: str, now: datetime) -> DueStudyBlock | None:
    zone = zone_for(zone_name)
    if zone is None or not isinstance(schedule, list):
        return None
    local_now = now.replace(tzinfo=timezone.utc).astimezone(zone).replace(tzinfo=None)
    current_day = local_now.date()
    windows = []
    for entry in schedule:
        if not isinstance(entry, dict) or entry.get("date") not in (
            current_day.isoformat(), (current_day - timedelta(days=1)).isoformat(),
        ):
            continue
        day = date.fromisoformat(entry["date"])
        for block in entry.get("blocks") or []:
            if not isinstance(block, dict) or block.get("done") or block.get("is_break") or block.get("unplaced"):
                continue
            try:
                window = block_window(day, block)
            except (OverflowError, TypeError, ValueError):
                continue
            if window is None:
                continue
            start, end = (_unambiguous_utc(wall, zone) for wall in window)
            if (start is None or end is None) and window[0] <= local_now < window[1]:
                return None
            if start is not None and end is not None and start <= now < end:
                windows.append((block, day, start))
    if len(windows) != 1:
        return None
    block, day, start = windows[0]
    block_id = stable_block_id(block)
    if block_id is None or now >= start + START_WINDOW:
        return None
    day_start = _unambiguous_utc(datetime.combine(day, time.min), zone)
    day_end = _unambiguous_utc(datetime.combine(day + timedelta(days=1), time.min), zone)
    if day_start is None or day_end is None:
        return None
    return DueStudyBlock(block_id, day.isoformat(), day_start, max(day_end, start + START_WINDOW))
