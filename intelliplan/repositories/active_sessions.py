"""ActiveSessionRepository — the write and read side of the feedback loop.

The scheduler learns from what this table records, so two things matter
more here than in a typical CRUD repository:

1. **Never lose a finished session.** A session that ends without being
   written is a lesson the model never gets.
2. **Never let telemetry break the page.** Focus-sample writes are
   best-effort and swallow their own failures; a dropped attention bucket
   costs almost nothing, and a 500 during a study session costs the session.
"""

from __future__ import annotations

import logging
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from hashlib import blake2b
from typing import Any, Callable, Iterable, Sequence

from time_utils import utcnow

logger = logging.getLogger(__name__)

#: A running session with no heartbeat for this long is dead — the tab was
#: closed, the laptop slept, the student walked away. We close it as
#: ``expired`` rather than letting it accrue imaginary hours.
STALE_SESSION_MINUTES = 90

#: How far back the estimator looks. Older behaviour is already decayed to
#: near-nothing by the model's half-life, so reading it is wasted I/O.
HISTORY_WINDOW_DAYS = 180

#: Cap on rows pulled for model fitting. Bounds both memory and the cost of
#: fitting for a heavy user with years of history.
HISTORY_ROW_LIMIT = 400


class ActiveSessionInProgress(Exception):
    def __init__(self, session: Any) -> None:
        super().__init__("A study session is already in progress.")
        self.session = session


class ScheduledStartSkipped(Exception):
    """The reviewed block was already started or automatic start was withdrawn."""


class ActiveSessionRepository:
    def __init__(self, session_model: type, focus_model: type, db_session: Any) -> None:
        self._model = session_model
        self._focus = focus_model
        self._session = db_session

    # ── Scoping ───────────────────────────────────────────────────────

    def _scope(self, query: Any, user_id: int | None, guest_id: str | None) -> Any:
        """Restrict a query to one identity.

        A query with neither a user nor a guest id would read every
        student's sessions, so that case returns nothing rather than
        everything — the failure mode of an over-broad scope is a data
        leak, and the failure mode of an empty one is a blank page.
        """
        if user_id:
            return query.filter(self._model.user_id == user_id)
        if guest_id:
            return query.filter(
                self._model.user_id.is_(None),
                self._model.guest_session_id == guest_id,
            )
        return query.filter(False)

    # ── Writes ────────────────────────────────────────────────────────

    def start(
        self,
        *,
        user_id: int | None,
        guest_id: str | None,
        title: str,
        planned_minutes: int,
        block_id: str | None = None,
        task_id: str | None = None,
        course: str = "",
        kind: str = "homework",
        difficulty: str = "medium",
        due_date: date | None = None,
        focus_enabled: bool = False,
        replace_active: bool = True,
        scheduled_day: tuple[datetime, datetime] | None = None,
        confirm_scheduled: Callable[[], bool] | None = None,
    ) -> Any:
        """Open a session, retiring any the student left running.

        Two live sessions for one student is always a bug in the making —
        the timer the page shows and the row the model learns from would
        disagree — so starting one closes the others.
        """
        try:
            self._lock_start(user_id, guest_id)
            # SQLite holds its writer lock from this update through the insert.
            self._expire_stale(user_id, guest_id, force=replace_active)
            if not replace_active:
                current = self.active(user_id=user_id, guest_id=guest_id)
                if current is not None:
                    self._session.commit()
                    raise ActiveSessionInProgress(current)
            if scheduled_day is not None:
                start, end = scheduled_day
                past = self._scope(self._model.query, user_id, guest_id).filter(
                    self._model.block_id == block_id,
                    self._model.started_at >= start,
                    self._model.started_at < end,
                ).first()
                if past is not None or confirm_scheduled is None or not confirm_scheduled():
                    raise ScheduledStartSkipped
            row = self._model(
                user_id=user_id,
                guest_session_id=None if user_id else guest_id,
                block_id=block_id,
                task_id=task_id,
                title=(title or "Study session")[:512],
                course=(course or "")[:256],
                kind=(kind or "homework")[:32],
                difficulty=(difficulty or "medium")[:16],
                planned_minutes=max(0, int(planned_minutes or 0)),
                due_date=due_date,
                state="running",
                focus_enabled=bool(focus_enabled),
                started_at=utcnow(),
            )
            self._session.add(row)
            self._session.commit()
        except ActiveSessionInProgress:
            raise
        except Exception:
            self._session.rollback()
            raise
        return row

    @contextmanager
    def serialize_start_preference(self, user_id: int):
        """Share the session-start lock with a concurrent consent change."""
        try:
            self._lock_start(user_id, None)
            if self._session.get_bind().dialect.name == "sqlite":
                # Acquire SQLite's writer lock without mutating a session.
                self._session.query(self._model).filter(False).update(
                    {"state": self._model.state}, synchronize_session=False,
                )
            yield
            self._session.commit()
        except Exception:
            self._session.rollback()
            raise

    def _lock_start(self, user_id: int | None, guest_id: str | None) -> None:
        if self._session.get_bind().dialect.name != "postgresql":
            return
        from sqlalchemy import text

        # Lock even when the student has no rows. Use a transaction-scoped
        # key so the lock works across workers and releases at commit.
        identity = f"user:{user_id}" if user_id else f"guest:{guest_id}"
        key = int.from_bytes(blake2b(identity.encode(), digest_size=8, person=b"active-start").digest(),
                             "big", signed=True)
        self._session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})

    def get(self, session_id: int, *, user_id: int | None, guest_id: str | None) -> Any | None:
        return self._scope(
            self._model.query.filter(self._model.id == session_id), user_id, guest_id
        ).first()

    def active(self, *, user_id: int | None, guest_id: str | None) -> Any | None:
        """The student's currently open session, if any."""
        return (
            self._scope(
                self._model.query.filter(self._model.state.in_(("running", "paused"))),
                user_id,
                guest_id,
            )
            .order_by(self._model.started_at.desc())
            .first()
        )

    def update_progress(
        self,
        row: Any,
        *,
        active_seconds: int | None = None,
        paused_seconds: int | None = None,
        pause_count: int | None = None,
        progress_percent: int | None = None,
        state: str | None = None,
        enable_focus: bool = False,
    ) -> Any:
        """Apply a heartbeat.

        Timers only move forward. A client that reconnects, or one whose
        clock jumped, must not be able to reduce recorded effort — so
        counters take the maximum of old and new rather than the new value.
        """
        from sqlalchemy import and_, case, func, or_

        now = utcnow()
        updates = {'updated_at': now}
        for name, value in (('active_seconds', active_seconds), ('paused_seconds', paused_seconds),
                            ('pause_count', pause_count)):
            if value is not None:
                value = max(0, int(value))
                previous = func.coalesce(getattr(self._model, name), 0)
                updates[name] = case((previous < value, value), else_=previous)
        if progress_percent is not None:
            updates['progress_percent'] = max(0, min(100, int(progress_percent)))
        if state in ("running", "paused"):
            current_count = func.coalesce(self._model.pause_count, 0)
            if pause_count is None:
                # Compatibility with older clients that do not send a count.
                accepted = True
            else:
                # Each pause increments the counter; resume keeps that count.
                current_order = current_count * 2 + case(
                    (self._model.state == 'running', 1), else_=0)
                incoming_order = max(0, int(pause_count)) * 2 + (1 if state == 'running' else 0)
                accepted = current_order <= incoming_order
            updates['state'] = case((accepted, state), else_=self._model.state)
            if state == 'paused':
                new_pause = or_(self._model.state != 'paused', self._model.paused_at.is_(None))
                if pause_count is not None:
                    new_pause = or_(new_pause, current_count < max(0, int(pause_count)))
                updates['paused_at'] = case((and_(accepted, new_pause), now), else_=self._model.paused_at)
            else:
                updates['paused_at'] = case((accepted, None), else_=self._model.paused_at)
        if enable_focus:
            updates['focus_enabled'] = True
        changed = self._session.query(self._model).filter(
            self._model.id == row.id, self._model.state.in_(("running", "paused"))
        ).update(updates, synchronize_session=False)
        if not changed:
            self._session.rollback()
            return None
        self._session.commit()
        self._session.refresh(row)
        return row

    def record_forfeit(self, row: Any, sparks: int) -> Any:
        """Store sparks this session gave up to focus enforcement.

        Monotonic, like every other counter here: the client sends a
        running total once a second while the student is away, and those
        requests arrive out of order often enough that taking the newest
        value would let the count go backwards.
        """
        row.sparks_forfeited = max(int(row.sparks_forfeited or 0), max(0, int(sparks)))
        row.updated_at = utcnow()
        self._session.commit()
        return row

    def finish(
        self,
        row: Any,
        *,
        completed: bool,
        active_seconds: int | None = None,
        paused_seconds: int | None = None,
        progress_percent: int | None = None,
        perceived_difficulty: int | None = None,
        notes: str | None = None,
    ) -> Any:
        """Close a session as completed or abandoned.

        ``completed`` is the student's own answer, not an inference from the
        clock. Someone who finishes a 45-minute task in 20 minutes has
        completed it, and someone who runs the timer for the full 45 and
        gets nowhere has not.
        """
        from sqlalchemy import case, func

        now = utcnow()
        updates = {'completed_work': bool(completed),
                   'state': 'completed' if completed else 'abandoned',
                   'ended_at': now, 'updated_at': now}
        if active_seconds is not None:
            value = max(0, int(active_seconds))
            previous = func.coalesce(self._model.active_seconds, 0)
            updates['active_seconds'] = case((previous < value, value), else_=previous)
        if paused_seconds is not None:
            value = max(0, int(paused_seconds))
            previous = func.coalesce(self._model.paused_seconds, 0)
            updates['paused_seconds'] = case((previous < value, value), else_=previous)
        if progress_percent is not None:
            updates['progress_percent'] = max(0, min(100, int(progress_percent)))
        elif completed:
            updates['progress_percent'] = 100
        if perceived_difficulty is not None:
            updates['perceived_difficulty'] = max(1, min(5, int(perceived_difficulty)))
        if notes is not None:
            updates['notes'] = notes[:2000]
        changed = self._session.query(self._model).filter(
            self._model.id == row.id, self._model.state.in_(("running", "paused"))
        ).update(updates, synchronize_session=False)
        if not changed:
            self._session.rollback()
            return None
        self._session.commit()
        self._session.refresh(row)
        return row

    def expire_stale(
        self,
        *,
        user_id: int | None,
        guest_id: str | None,
        force: bool = False,
    ) -> int:
        """Close sessions whose heartbeat stopped. Returns how many.

        Expired sessions keep whatever active time they had accrued — that
        time was real — but are never marked completed, because we do not
        know that the work got done.
        """
        count = self._expire_stale(user_id, guest_id, force=force)
        if count:
            self._session.commit()
        return count

    def _expire_stale(self, user_id: int | None, guest_id: str | None, *, force: bool) -> int:
        from sqlalchemy import func

        now = utcnow()
        cutoff = now - timedelta(minutes=STALE_SESSION_MINUTES)
        query = self._scope(
            self._model.query.filter(self._model.state.in_(("running", "paused"))),
            user_id,
            guest_id,
        )
        if not force:
            query = query.filter(self._model.updated_at < cutoff)
        return query.update({'state': 'expired',
                             'ended_at': func.coalesce(self._model.updated_at, now)},
                            synchronize_session=False)

    def record_focus_bucket(
        self,
        session_id: int,
        *,
        offset_seconds: int,
        present: int,
        away: int,
        absent: int,
        confidence: float,
    ) -> bool:
        """Append one aggregated attention bucket. Best-effort.

        Never raises: a lost telemetry row must not interrupt studying.
        """
        try:
            self._session.add(
                self._focus(
                    session_id=session_id,
                    offset_seconds=max(0, int(offset_seconds)),
                    present=max(0, int(present)),
                    away=max(0, int(away)),
                    absent=max(0, int(absent)),
                    confidence=max(0.0, min(1.0, float(confidence))),
                )
            )
            self._session.commit()
            return True
        except Exception as exc:
            logger.warning("focus bucket write failed (session=%s): %s", session_id, exc)
            try:
                self._session.rollback()
            except Exception:
                pass
            return False

    def apply_focus_summary(
        self,
        row: Any,
        *,
        samples: int,
        present: int,
        away: int,
        absent: int,
        distraction_events: int,
        longest_streak_seconds: int,
    ) -> Any:
        # Clients post cumulative session totals. Delayed packets, a restored
        # tab or an older client must never erase observations already saved.
        from sqlalchemy import case, func

        def cumulative(name, value):
            previous = func.coalesce(getattr(self._model, name), 0)
            value = max(0, int(value))
            return case((previous < value, value), else_=previous)

        updates = {
            'focus_present_samples': cumulative('focus_present_samples', present),
            'focus_away_samples': cumulative('focus_away_samples', away),
            'focus_absent_samples': cumulative('focus_absent_samples', absent),
            'distraction_events': cumulative('distraction_events', distraction_events),
            'longest_focus_streak': cumulative('longest_focus_streak', longest_streak_seconds),
            'updated_at': utcnow(),
        }
        counted = sum(updates[name] for name in (
            'focus_present_samples', 'focus_away_samples', 'focus_absent_samples'))
        total = cumulative('focus_samples', samples)
        updates['focus_samples'] = case((total < counted, counted), else_=total)
        # Evaluate against current database values in one update, rather than
        # stale ORM snapshots when two workers receive overlapping packets.
        self._model.query.filter_by(id=row.id).update(updates, synchronize_session=False)
        self._session.commit()
        self._session.refresh(row)
        return row

    # ── Reads for the model ───────────────────────────────────────────

    def observations(
        self,
        *,
        user_id: int | None,
        guest_id: str | None,
        now: datetime | None = None,
    ) -> list[dict[str, Any]]:
        """Rows the estimation model fits on, newest first.

        Only terminal sessions with real recorded time are returned. A
        running session has not finished teaching us anything yet, and a
        session with a zero timer teaches us that the student opened a tab.
        """
        now = now or utcnow()
        since = now - timedelta(days=HISTORY_WINDOW_DAYS)
        rows = (
            self._scope(
                self._model.query.filter(
                    self._model.state.in_(("completed", "abandoned")),
                    self._model.started_at >= since,
                    self._model.active_seconds > 60,
                    self._model.planned_minutes > 0,
                ),
                user_id,
                guest_id,
            )
            .order_by(self._model.started_at.desc())
            .limit(HISTORY_ROW_LIMIT)
            .all()
        )
        return [r.to_observation() for r in rows]

    def recent(
        self,
        *,
        user_id: int | None,
        guest_id: str | None,
        limit: int = 20,
    ) -> list[Any]:
        return (
            self._scope(self._model.query, user_id, guest_id)
            .order_by(self._model.started_at.desc())
            .limit(max(1, min(100, limit)))
            .all()
        )

    def stats(self, *, user_id: int | None, guest_id: str | None) -> dict[str, Any]:
        """Headline numbers for the Active page and the settings panel."""
        rows = self.recent(user_id=user_id, guest_id=guest_id, limit=100)
        terminal = [r for r in rows if r.is_terminal]
        finished = [r for r in terminal if r.completed_work]
        total_minutes = sum(r.active_minutes for r in terminal)
        focus_ratios = [r.focus_ratio for r in terminal if r.focus_ratio is not None]
        return {
            "sessions": len(terminal),
            "completed": len(finished),
            "completion_rate": round(len(finished) / len(terminal), 3) if terminal else None,
            "total_minutes": total_minutes,
            "median_minutes": _median([r.active_minutes for r in finished]),
            "mean_focus_ratio": round(sum(focus_ratios) / len(focus_ratios), 3)
            if focus_ratios
            else None,
        }

    def reality_for(
        self,
        task_ids: Iterable[str],
        *,
        user_id: int | None,
        guest_id: str | None,
        since: datetime | None = None,
    ) -> dict[str, Any]:
        """Aggregate what happened per task, for adaptive rescheduling.

        Returns ``{"completed": {...}, "abandoned": {...}, "finished": {...}}``
        in the shape :class:`intelliplan.intelligence.planner.Reality` wants.
        """
        wanted = {str(t) for t in task_ids if t}
        if not wanted:
            return {"completed": {}, "abandoned": {}, "finished": set()}
        since = since or (utcnow() - timedelta(days=HISTORY_WINDOW_DAYS))
        rows = (
            self._scope(
                self._model.query.filter(
                    self._model.task_id.in_(wanted),
                    self._model.started_at >= since,
                    self._model.state.in_(("completed", "abandoned", "expired")),
                ),
                user_id,
                guest_id,
            )
            .order_by(self._model.started_at.asc())
            .all()
        )
        completed: dict[str, int] = {}
        abandoned: dict[str, int] = {}
        finished: set[str] = set()
        for row in rows:
            key = str(row.task_id)
            if row.completed_work:
                completed[key] = completed.get(key, 0) + row.active_minutes
                if (row.progress_percent or 0) >= 100:
                    finished.add(key)
            else:
                abandoned[key] = abandoned.get(key, 0) + row.active_minutes
        return {"completed": completed, "abandoned": abandoned, "finished": finished}


def _median(values: Sequence[int]) -> int | None:
    if not values:
        return None
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[mid]
    return int(round((ordered[mid - 1] + ordered[mid]) / 2))
