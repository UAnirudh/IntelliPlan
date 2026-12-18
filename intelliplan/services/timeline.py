"""The Today timeline: one day, drawn to scale, from real data.

Structured and Tiimo made the visual day popular, and in both the student
types every item in by hand. Here the day is already known: classes come
from the timetable, study blocks from the saved plan, and busy time from
the calendars the student connected. This module merges them into a single
list of positioned items, and answers "what happens if I move this block
to 4:30?" before anything is saved.

Moves are applied *literally* — the block the student dragged goes where
they put it and nothing else on the day shifts. That is the same contract
as :mod:`intelliplan.intelligence.overrides`: a drag that quietly
rearranges four other things is a plan the student did not ask for.

Purity
------
No Flask, no ORM, no clock reads.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Iterable, Mapping, Sequence

from intelliplan.domain.timetable import (
    Meeting,
    Rotation,
    fmt_clock,
    meetings_on,
    next_meeting,
    parse_clock,
    rotation_label,
    skip_reason,
)

__all__ = [
    "DEFAULT_DAY_START",
    "DEFAULT_DAY_END",
    "MoveCheck",
    "apply_move",
    "block_key",
    "build_timeline",
    "check_move",
    "day_blocks",
]

#: The visible day when nothing is scheduled outside it.
DEFAULT_DAY_START = 7 * 60
DEFAULT_DAY_END = 22 * 60
#: Earliest / latest a study block may be dragged to.
MOVE_FLOOR = 5 * 60
MOVE_CEILING = 24 * 60


def _fmt12(minutes: int) -> str:
    h, m = divmod(int(minutes) % (24 * 60), 60)
    suffix = "AM" if h < 12 else "PM"
    return f"{h % 12 or 12}:{m:02d} {suffix}"


def _end_clock(minutes: int) -> str:
    """``fmt_clock`` that writes midnight-at-the-end as 24:00, not 00:00."""
    return "24:00" if minutes >= 24 * 60 else fmt_clock(minutes)


def block_key(block: Mapping[str, Any], index: int) -> str:
    """Stable id for a plan block: ``block_id``, then ``id``, then position."""
    return str(block.get("block_id") or block.get("id") or f"idx-{index}")


def stable_block_id(block: Mapping[str, Any]) -> str | None:
    """Return a persisted ID that fits the Active Study session record."""
    key = str(block.get("block_id") or block.get("id") or "")
    return key if 0 < len(key) <= 64 and key.isprintable() and key.strip() == key else None


def _block_minutes(block: Mapping[str, Any]) -> tuple[int, int] | None:
    """Clock range of a plan block. ISO times carry only a trustworthy clock:
    some writers stamp every day's ISO with *today's* date."""
    if block.get("unplaced"):
        return None
    start = end = None
    for key in ("start_iso", "end_iso"):
        raw = block.get(key)
        if not raw:
            continue
        try:
            parsed = datetime.fromisoformat(str(raw))
        except ValueError:
            continue
        minute = parsed.hour * 60 + parsed.minute
        if key == "start_iso":
            start = minute
        else:
            end = minute
    if start is None and block.get("time_slot"):
        parts = str(block["time_slot"]).replace("–", "-").split("-")
        start = parse_clock(parts[0]) if parts else None
        if len(parts) > 1:
            end = parse_clock(parts[1])
    if start is None:
        return None
    if end is None or end <= start:
        try:
            end = start + int(block.get("duration_minutes") or 30)
        except (TypeError, ValueError):
            end = start + 30
    return start, min(end, 24 * 60)


def day_blocks(schedule_data: Mapping[str, Any] | None, day: date) -> list[dict[str, Any]]:
    """The saved plan's blocks for ``day``, or ``[]``."""
    for entry in (schedule_data or {}).get("schedule") or []:
        if isinstance(entry, Mapping) and str(entry.get("date") or "")[:10] == day.isoformat():
            return [b for b in entry.get("blocks") or [] if isinstance(b, Mapping)]
    return []


def _class_item(m: Meeting) -> dict[str, Any]:
    subtitle = " · ".join(
        bit for bit in (
            f"Period {m.period}" if m.period and not str(m.period).lower().startswith("p") else m.period,
            f"Room {m.room}" if m.room and not str(m.room).lower().startswith("room") else m.room,
            m.teacher,
        ) if bit
    )
    return {
        "id": f"class-{m.id}",
        "kind": "class",
        "title": m.course,
        "subtitle": subtitle,
        "course": m.course,
        "room": m.room,
        "period": m.period,
        "teacher": m.teacher,
        "start": fmt_clock(m.start_minute),
        "end": fmt_clock(m.end_minute),
        "start_minute": m.start_minute,
        "end_minute": m.end_minute,
        "label": f"{_fmt12(m.start_minute)} – {_fmt12(m.end_minute)}",
        "movable": False,
        "color": m.color,
    }


def build_timeline(
    day: date,
    *,
    schedule_data: Mapping[str, Any] | None,
    progress: Mapping[str, Any] | None,
    meetings: Sequence[Meeting],
    rotation: Rotation,
    bell: Mapping[str, Sequence[Any]] | None = None,
    busy: Iterable[tuple[int, int]] = (),
    now: datetime | None = None,
    commitments: Iterable[tuple[int, int]] = (),
) -> dict[str, Any]:
    """Everything the timeline draws for ``day``, sorted by start time."""
    items: list[dict[str, Any]] = []
    for m in meetings_on(day, meetings, rotation, bell):
        items.append(_class_item(m))

    progress = progress or {}
    for index, block in enumerate(day_blocks(schedule_data, day)):
        span = _block_minutes(block)
        if span is None:
            continue
        key = block_key(block, index)
        is_break = bool(block.get("is_break"))
        title = str(block.get("assignment") or ("Break" if is_break else "Study block"))
        items.append({
            "id": key,
            "kind": "break" if is_break else "study",
            "title": title,
            "subtitle": str(block.get("course") or ""),
            "course": str(block.get("course") or ""),
            "start": fmt_clock(span[0]),
            "end": fmt_clock(span[1]),
            "start_minute": span[0],
            "end_minute": span[1],
            "label": f"{_fmt12(span[0])} – {_fmt12(span[1])}",
            "movable": not is_break,
            "done": block_completed(block, progress, index),
            "conflict": bool(block.get("conflict")),
        })

    reserved = [
        (kind, title, source, start, end)
        for kind, title, source, intervals in (
            ("busy", "Busy", "From your calendar", busy),
            ("commitment", "Weekly activity", "From your availability", commitments),
        )
        for start, end in _merge(intervals)
    ]
    for kind, title, source, start, end in reserved:
        items.append({
            "id": f"{kind}-{start}-{end}",
            "kind": kind,
            "title": title,
            "subtitle": source,
            "start": fmt_clock(start),
            "end": _end_clock(end),
            "start_minute": start,
            "end_minute": end,
            "label": "All day" if start == 0 and end >= 24 * 60 else f"{_fmt12(start)} – {_fmt12(end)}",
            "movable": False,
        })

    order = {"class": 0, "busy": 1, "commitment": 1, "study": 2, "break": 3}
    items.sort(key=lambda i: (i["start_minute"], order.get(i["kind"], 9), i["end_minute"]))

    # The visible range: the default day, stretched to whatever is on it, on
    # whole hours. All-day busy time does not stretch it to midnight.
    timed = [i for i in items if not (i["kind"] == "busy" and i["start_minute"] == 0 and i["end_minute"] >= 24 * 60)]
    lo = min([DEFAULT_DAY_START] + [i["start_minute"] for i in timed])
    hi = max([DEFAULT_DAY_END] + [i["end_minute"] for i in timed])
    lo, hi = (lo // 60) * 60, min(24 * 60, -(-hi // 60) * 60)

    payload: dict[str, Any] = {
        "date": day.isoformat(),
        "weekday": day.strftime("%A"),
        "school_day": skip_reason(day, rotation) is None,
        "skip_reason": skip_reason(day, rotation),
        "rotation_label": rotation_label(day, rotation),
        "range": {"start": lo, "end": hi},
        "items": items,
        "counts": {
            kind: sum(1 for i in items if i["kind"] == kind)
            for kind in ("class", "study", "busy")
        },
        "next_class": None,
    }
    if now is not None:
        found = next_meeting(now, meetings, rotation, bell)
        if found:
            when, m = found
            payload["next_class"] = {
                **_class_item(m),
                "date": when.isoformat(),
                "rotation_label": rotation_label(when, rotation),
            }
    return payload


def block_completed(block, progress, index):
    state = (progress or {}).get(block_key(block, index))
    return bool(block.get("done") or state is True or (isinstance(state, Mapping) and state.get("done")))


def tomorrow_exams(day, schedule_data, progress):
    """Aggregate study blocks and deferrals into one reminder per exam."""
    tomorrow = (day + timedelta(days=1)).isoformat()
    data = schedule_data or {}
    exams = {}
    for review_day in (day, day + timedelta(days=1)):
        for index, block in enumerate(day_blocks(data, review_day)):
            if block.get("kind") not in ("exam", "test") or block.get("due_date") != tomorrow:
                continue
            span = _block_minutes(block)
            if span is None or block_completed(block, progress, index):
                continue
            title = block.get("parent_title") or block.get("assignment") or "Exam"
            task_id = str(block.get("task_id") or title)
            review = (review_day.isoformat(), fmt_clock(span[0]))
            exam = exams.setdefault(task_id, {"title": title, "review": review, "unscheduled": False})
            exam["review"] = min(exam["review"], review)
    for task in data.get("deferred") or ():
        if task.get("kind") in ("exam", "test") and task.get("due_date") == tomorrow:
            title = task.get("title") or "Exam"
            task_id = str(task.get("task_id") or title)
            exam = exams.setdefault(task_id, {"title": title, "review": None, "unscheduled": False})
            exam["unscheduled"] = True
    return list(exams.values())


def _merge(intervals: Iterable[tuple[int, int]]) -> list[tuple[int, int]]:
    merged: list[tuple[int, int]] = []
    for start, end in sorted((int(a), int(b)) for a, b in intervals if int(b) > int(a)):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


# ── Moving a block ───────────────────────────────────────────────────


@dataclass(frozen=True)
class MoveCheck:
    """What moving one block would do, before it is done."""

    found: bool
    allowed: bool
    start_minute: int = 0
    end_minute: int = 0
    title: str = ""
    conflicts: tuple[dict[str, Any], ...] = ()
    warnings: tuple[dict[str, Any], ...] = ()
    reason: str = ""

    @property
    def summary(self) -> str:
        return self.summary_for()

    def summary_for(self, destination=None) -> str:
        if not self.found:
            return "That study block isn't in today's plan any more."
        when = f"{_fmt12(self.start_minute)} – {_fmt12(self.end_minute)}"
        if destination is not None:
            when += f" on {destination:%a, %b} {destination.day}, {destination.year}"
        if not self.allowed:
            return self.reason or f"Can't move {self.title} to {when}."
        if self.warnings:
            names = ", ".join(sorted({w["title"] for w in self.warnings}))
            return f"{self.title} moves to {when}. It overlaps {names} on your calendar."
        if destination is not None:
            return f"{self.title} moves to {when}."
        return f"{self.title} moves to {when}. Nothing else changes."

    def to_dict(self, destination=None) -> dict[str, Any]:
        result = {
            "allowed": self.allowed,
            "summary": self.summary_for(destination),
            "block": {
                "title": self.title,
                "start": fmt_clock(self.start_minute),
                "end": fmt_clock(self.end_minute),
                "start_minute": self.start_minute,
                "end_minute": self.end_minute,
                "label": f"{_fmt12(self.start_minute)} – {_fmt12(self.end_minute)}",
            },
            "conflicts": list(self.conflicts),
            "warnings": list(self.warnings),
        }
        if destination is not None:
            result["block"].update(date=destination.isoformat(),
                                   end=_end_clock(self.end_minute) if self.allowed else fmt_clock(self.end_minute),
                                   duration_minutes=self.end_minute - self.start_minute)
        return result


def _overlaps(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return a[0] < b[1] and b[0] < a[1]


def next_open_start(day, block_id, earliest, duration, *, destination,
                    schedule_data, meetings, rotation, bell, busy, latest_start=None):
    """Find a free gap on a single planner day, preserving scheduled breaks."""
    occupied = list(busy)
    for meeting in meetings_on(destination, meetings, rotation, bell):
        occupied.append((meeting.start_minute, meeting.end_minute))
    for index, other in enumerate(day_blocks(schedule_data, destination)):
        if destination == day and block_key(other, index) == block_id:
            continue
        span = _block_minutes(other)
        if span:
            occupied.append(span)

    if latest_start is not None:
        candidate = min(latest_start, MOVE_CEILING - duration)
        for start, end in reversed(_merge(occupied)):
            if candidate >= end:
                break
            if candidate + duration <= start:
                continue
            candidate = start - duration
        return candidate if candidate >= max(MOVE_FLOOR, earliest) else None

    candidate = max(MOVE_FLOOR, earliest)
    for start, end in _merge(occupied):
        if candidate + duration <= start:
            break
        candidate = max(candidate, end)
    return candidate if candidate + duration <= MOVE_CEILING else None


def check_move(
    day: date,
    block_id: str,
    new_start: int,
    *,
    schedule_data: Mapping[str, Any] | None,
    meetings: Sequence[Meeting],
    rotation: Rotation,
    bell: Mapping[str, Sequence[Any]] | None = None,
    busy: Iterable[tuple[int, int]] = (),
    destination_day: date | None = None,
    duration_minutes: int | None = None,
) -> MoveCheck:
    """Price a move. Classes and other study blocks are hard conflicts —
    a student cannot be in two places — while calendar busy time is a
    warning: the calendar may hold an optional event, and the student is
    the one who knows."""
    blocks = day_blocks(schedule_data, day)
    target = None
    for index, block in enumerate(blocks):
        if block_key(block, index) == str(block_id) and not block.get("is_break"):
            target = (index, block)
            break
    if target is None:
        return MoveCheck(found=False, allowed=False)
    index, block = target
    span = _block_minutes(block)
    title = str(block.get("assignment") or "Study block")
    if destination_day is not None and span is None:
        return MoveCheck(found=True, allowed=False, start_minute=new_start, end_minute=new_start,
                         title=title, reason="This study block needs a scheduled time before it can move.")
    duration = duration_minutes
    if duration is None:
        try:
            duration = (span[1] - span[0]) if span else int(block.get("duration_minutes") or 0)
        except (TypeError, ValueError, OverflowError):
            duration = 0
    if duration < 5:
        return MoveCheck(found=True, allowed=False, start_minute=new_start, end_minute=new_start,
                         title=title, reason="Choose a study session of at least 5 minutes first.")
    new_end = new_start + duration
    if new_start < MOVE_FLOOR or new_end > MOVE_CEILING:
        return MoveCheck(
            found=True, allowed=False, start_minute=new_start, end_minute=new_end, title=title,
            reason="Study blocks have to sit between 5 AM and midnight.",
        )
    proposed = (new_start, new_end)
    conflicts: list[dict[str, Any]] = []
    destination = destination_day or day
    for m in meetings_on(destination, meetings, rotation, bell):
        if _overlaps(proposed, (m.start_minute, m.end_minute)):
            conflicts.append({"kind": "class", "title": m.course,
                              "start": fmt_clock(m.start_minute), "end": fmt_clock(m.end_minute)})
    destination_blocks = blocks if destination == day else day_blocks(schedule_data, destination)
    for other_index, other in enumerate(destination_blocks):
        if (destination == day and other_index == index) or other.get("is_break"):
            continue
        other_span = _block_minutes(other)
        if other_span and _overlaps(proposed, other_span):
            conflicts.append({"kind": "study", "title": str(other.get("assignment") or "Study block"),
                              "start": fmt_clock(other_span[0]), "end": fmt_clock(other_span[1])})
    warnings = [
        {"kind": "busy", "title": "a busy time", "start": fmt_clock(s), "end": _end_clock(e)}
        for s, e in _merge(busy) if _overlaps(proposed, (s, e))
    ]
    reason = ""
    if conflicts:
        first = conflicts[0]
        reason = (
            f"That would put {title} during {first['title']} "
            f"({_fmt12(parse_clock(first['start']))} – {_fmt12(parse_clock(first['end']))})."
        )
    return MoveCheck(
        found=True, allowed=not conflicts, start_minute=new_start, end_minute=new_end,
        title=title, conflicts=tuple(conflicts), warnings=tuple(warnings), reason=reason,
    )


def _write_block_time(block, day, check, *, source_day=None):
    from intelliplan.services.plan_feed import preserve_legacy_uid

    preserve_legacy_uid(block, source_day or day)
    midnight = datetime.combine(day, datetime.min.time())
    start = midnight + timedelta(minutes=check.start_minute)
    end = midnight + timedelta(minutes=check.end_minute)
    block["start_iso"] = start.isoformat()
    block["end_iso"] = end.isoformat()
    block["time_slot"] = f"{_fmt12(check.start_minute)} - {_fmt12(check.end_minute)}"
    block["duration_minutes"] = check.end_minute - check.start_minute
    block["moved_by_student"] = True
    block.pop("conflict", None)
    block.pop("unplaced", None)
    return start, end


def _sort_key(block):
    span = _block_minutes(block) if isinstance(block, Mapping) else None
    return span[0] if span else 24 * 60


def apply_reschedule(schedule_data, source_day, destination_day, block_id, check):
    """Relocate one uniquely identified block between validated plan days."""
    from intelliplan.intelligence.schedule_totals import recompute_day_totals
    from scheduler_engine import describe_slot, slot_for_hour

    if not check.allowed:
        raise ValueError("move is not allowed")
    entries = schedule_data["schedule"]
    days = {str(entry.get("date") or "")[:10]: entry for entry in entries if isinstance(entry, dict)}
    source = days[source_day.isoformat()]
    destination = days.get(destination_day.isoformat())
    if destination is None:
        destination = {"date": destination_day.isoformat(), "day_name": destination_day.strftime("%A"),
                       "blocks": [], "capacity_minutes": 0}
        before = next((i for i, entry in enumerate(entries) if isinstance(entry, dict)
                       and str(entry.get("date") or "")[:10] > destination_day.isoformat()), len(entries))
        entries.insert(before, destination)
    source_blocks = source["blocks"]
    destination_blocks = destination.setdefault("blocks", [])
    index = next(i for i, block in enumerate(source_blocks) if isinstance(block, dict)
                 and stable_block_id(block) == block_id)
    block = source_blocks.pop(index)
    start, end = _write_block_time(block, destination_day, check, source_day=source_day)
    if "window_slot" in block:
        block["window_slot"] = slot_for_hour(start.hour)
    if "placed_label" in block:
        block["placed_label"] = describe_slot(start, end)
    index = next((i for i, item in enumerate(destination_blocks) if _sort_key(item) > check.start_minute),
                 len(destination_blocks))
    destination_blocks.insert(index, block)

    touched = [source] if destination is source else [source, destination]
    for entry in touched:
        totaled_day = {"blocks": [b for b in entry["blocks"] if isinstance(b, dict)]}
        recompute_day_totals({"schedule": [totaled_day]})
        entry.update({key: value for key, value in totaled_day.items() if key != "blocks"})
    if "total_study_time" in schedule_data:
        minutes = sum(int(b.get("duration_minutes") or 0)
                      for entry in entries if isinstance(entry, dict)
                      for b in entry.get("blocks") or [] if isinstance(b, dict)
                      and not b.get("is_break") and not b.get("unplaced"))
        schedule_data["total_study_time"] = f"{minutes // 60} hours {minutes % 60} minutes"
    return schedule_data


def apply_move(schedule_data: dict[str, Any], day: date, block_id: str, check: MoveCheck) -> dict[str, Any]:
    """Write an allowed move into ``schedule_data`` (in place) and return it.

    The day's blocks are re-sorted by clock so every list view of the plan
    reads top to bottom in the order the day happens.
    """
    if not check.allowed:
        raise ValueError("move is not allowed")
    for entry in schedule_data.get("schedule") or []:
        if str(entry.get("date") or "")[:10] != day.isoformat():
            continue
        blocks = [b for b in entry.get("blocks") or [] if isinstance(b, dict)]
        # Pin every key before re-sorting: a positional id would otherwise
        # point at a different block afterwards.
        keys = [block_key(b, i) for i, b in enumerate(blocks)]
        for block, key in zip(blocks, keys):
            if not block.get("block_id") and not block.get("id"):
                block["block_id"] = key
        for block, key in zip(blocks, keys):
            if key != str(block_id):
                continue
            _write_block_time(block, day, check)
            break
        entry["blocks"] = sorted(blocks, key=_sort_key)
        break
    return schedule_data
