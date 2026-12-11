"""Choose one due study block using the account's stored time zone."""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from intelliplan.services.focus_shield import block_window
from intelliplan.services.timeline import stable_block_id
from time_utils import zone_for

START_WINDOW = timedelta(seconds=90)
OFFER_LEAD = timedelta(minutes=15)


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


def upcoming_study_block(schedule: Any, zone_name: str, now: datetime) -> tuple[str, str, datetime, datetime] | None:
    """Find a uniquely earliest, unfinished block close to its saved start."""
    zone = zone_for(zone_name)
    if zone is None or not isinstance(schedule, list):
        return None
    day = now.replace(tzinfo=timezone.utc).astimezone(zone).date()
    days = {offset.isoformat(): offset for offset in (day - timedelta(days=1), day, day + timedelta(days=1))}
    candidates = []
    for entry in schedule:
        if not isinstance(entry, dict) or not isinstance(entry.get('date'), str) or entry['date'] not in days:
            continue
        local_day = days[entry['date']]
        blocks = entry.get('blocks')
        for block in blocks if isinstance(blocks, list) else []:
            if not isinstance(block, dict) or block.get('done') or block.get('is_break') or block.get('unplaced'):
                continue
            try:
                span = block_window(local_day, block)
                start, end = (_unambiguous_utc(local, zone) for local in span) if span else (None, None)
            except (OverflowError, TypeError, ValueError):
                continue
            if start is None or end is None or not start - OFFER_LEAD <= now < min(end, start + START_WINDOW):
                continue
            candidates.append((start, stable_block_id(block), local_day.isoformat(), min(end, start + START_WINDOW)))
    candidates.sort(key=lambda item: item[0])
    if not candidates or (len(candidates) > 1 and candidates[0][0] == candidates[1][0]):
        return None
    start, block_id, selected_day, expires = candidates[0]
    return (block_id, selected_day, start, expires) if block_id else None
