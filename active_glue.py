"""Glue between App.py and the Active study blueprint.

Imported by App.py after model setup. Every App import is LAZY (inside a
function), matching ``command_center_glue.py``, so there is no circular
import: by the time any of these callables run, App is fully loaded.

This module is also where the feedback loop is closed. When a session
finishes, three things happen:

1. The session row is already written (the blueprint did that).
2. A ``TaskFeedback`` row is mirrored, so the legacy surfaces that read it
   — Study DNA, the stats page — stay correct without being rewritten.
3. The cached plan for that student is invalidated, so the next schedule
   read re-fits the estimation model against the sitting that just ended.
"""

from __future__ import annotations

from copy import deepcopy
import logging
from typing import Any

from flask import current_app, g, jsonify, request, session
from flask_login import current_user

from intelliplan.api.active import ActiveDeps, ActivePlan, create_active_blueprint
from intelliplan.repositories.active_sessions import ActiveSessionRepository

logger = logging.getLogger(__name__)


# ── identity ──────────────────────────────────────────────────────────


def _current_user_id() -> int | None:
    try:
        if current_user.is_authenticated:
            return int(current_user.id)
    except Exception:
        pass
    return None


def _guest_session_id() -> str | None:
    from App import get_guest_session_id

    try:
        return get_guest_session_id()
    except Exception:
        return None


def _feature_enabled(key: str) -> bool:
    from App import feature_enabled

    try:
        return feature_enabled(key)
    except Exception:
        # A missing flag table must not take the study page down; the flag
        # is a kill switch, and its default is on.
        return True


def _focus_allowed() -> bool:
    if not current_user.is_authenticated:
        # Camera summaries are linked to a learner's account and its privacy
        # settings. Guest timer sessions remain available, but must not collect
        # focus data without an authenticated account and its policy checks.
        return False
    try:
        from child_privacy import hold_reason
        from intelliplan.learning import policy
        policy.invalidate_cache()
        return (not hold_reason(current_user, require_known_age=True)
                and policy.decision(current_user, 'study')[0]
                and policy.decision(current_user, 'focus')[0])
    except Exception:
        logger.warning('Focus permission unavailable', exc_info=True)
        return False


# ── repository ────────────────────────────────────────────────────────


def _get_repository() -> ActiveSessionRepository:
    from App import ActiveFocusSample, ActiveSession, db

    return ActiveSessionRepository(ActiveSession, ActiveFocusSample, db.session)


def _scheduled_account(user_id: int):
    from App import User, account_repository

    account = account_repository().get(user_id)
    if isinstance(account, User):
        # The request's Flask-Login model can predate a concurrent consent update.
        account = User.query.populate_existing().filter_by(id=user_id).first()
    return account


def _scheduled_config(user_id: int) -> tuple[str, str]:
    from App import UserStreak

    row = UserStreak.query.populate_existing().filter_by(user_id=user_id).first()
    account = _scheduled_account(user_id)
    return getattr(account, 'scheduled_study_start', 'ask'), (row.timezone or '') if row else ''


def _set_scheduled_mode(user_id: int, mode: str) -> None:
    from App import account_repository

    with _get_repository().serialize_start_preference(user_id):
        account_repository().set_preferences(user_id, {'scheduled_study_start': mode})


def _scheduled_allowed() -> bool:
    from child_privacy import hold_reason
    from intelliplan.api.roles import adult_home
    from intelliplan.learning import policy

    uid = _current_user_id()
    sid = getattr(session, 'sid', None)
    if uid is None or str(session.get('_user_id')) != str(uid) or not sid:
        return False
    account = _scheduled_account(uid)
    if account is None:
        return False
    epoch = int(getattr(account, 'session_epoch', 0) or 0)
    if int(session.get('session_epoch') or 0) != epoch:
        return False
    # Reload the persisted cookie session because ordinary sign-out deletes it
    # without changing the account epoch. No cookie values leave this request.
    store = current_app.session_interface
    saved = store._retrieve_session_data(store._get_store_id(sid))
    if not saved or str(saved.get('_user_id')) != str(uid) or int(saved.get('session_epoch') or 0) != epoch:
        return False
    policy.invalidate_cache()
    return (adult_home(account) is None
            and not hold_reason(account, require_known_age=True)
            and policy.decision(account, 'study')[0])


# ── plan access ───────────────────────────────────────────────────────


def _get_plan() -> ActivePlan | None:
    """The student's current saved schedule, as ``schedule_data``."""
    from App import SavedSchedule, db
    from intelliplan.persistence.schedule_plans import plan_revision, plans
    from intelliplan.persistence.json_values import loads_exact

    uid = _current_user_id()
    gid = None if uid else _guest_session_id()
    try:
        if uid:
            row = plans().active(uid)
        elif gid:
            row = SavedSchedule.query.filter_by(is_active=True, user_id=None, guest_session_id=gid).order_by(
                SavedSchedule.created_at.desc()).first()
        else:
            return None
        if row is None:
            return None
        data = loads_exact(row.schedule_data) if isinstance(row.schedule_data, str) else deepcopy(row.schedule_data)
        if not isinstance(data, dict):
            raise ValueError('Invalid saved schedule')
        raw_progress = row.progress_json
        progress = {} if raw_progress is None or raw_progress == '' else (
            loads_exact(raw_progress) if isinstance(raw_progress, str) else raw_progress)
        if not isinstance(progress, dict):
            raise ValueError('Invalid schedule progress')
        _mark_done_blocks(data, progress)
        return ActivePlan(data, plan_revision(row))
    except Exception as exc:
        logger.warning("plan lookup failed: %s", type(exc).__name__)
        try:
            db.session.rollback()
        except Exception:
            pass
        raise


def _mark_done_blocks(data: dict[str, Any], progress_json: Any) -> None:
    """Flag blocks the student has already checked off.

    Without this, ``/api/active/next`` cheerfully offers the block they
    finished an hour ago as the next thing to do.
    """
    import json

    progress = progress_json
    if isinstance(progress, str):
        try:
            progress = json.loads(progress)
        except (TypeError, ValueError):
            progress = None
    if not isinstance(progress, dict):
        return
    for day in data.get("schedule", []) or []:
        for block in day.get("blocks", []) or []:
            entry = progress.get(str(block.get('block_id'))) if block.get('block_id') is not None else None
            if entry is None:
                entry = progress.get(str(block.get("id")))
            if isinstance(entry, bool):
                block["done"] = entry
            elif isinstance(entry, dict) and isinstance(entry.get("done"), bool):
                block["done"] = entry["done"]


# ── feedback loop ─────────────────────────────────────────────────────


def _on_session_finished(row: Any) -> str | None:
    """Fan a finished sitting out to everything that should react to it."""
    updated = _complete_saved_plan_block(row)
    _mirror_task_feedback(row)
    _tick_breakdown_step(row)
    _invalidate_plan_cache(row.user_id, row.guest_session_id)
    _notify_session_finished(row)
    return 'unavailable' if updated is False else None


def _complete_saved_plan_block(session: Any) -> bool | None:
    """Record explicit completion only for the same block in the original plan."""
    if not session.completed_work or not session.block_id:
        return
    from App import SavedSchedule, db
    from flask import current_app
    from intelliplan.persistence.json_values import dumps_exact, loads_exact
    from intelliplan.services.timeline import block_key

    def completed_progress(row):
        if not row or row.created_at > session.started_at:
            return None
        try:
            plan = loads_exact(row.schedule_data) if isinstance(row.schedule_data, str) else row.schedule_data
        except (TypeError, ValueError):
            return None
        if not isinstance(plan, dict):
            return None
        matches = [
            block for day in plan.get("schedule") or []
            for index, block in enumerate(day.get("blocks") or [])
            if not block.get("is_break") and not block.get("unplaced") and
            block_key(block, index) == session.block_id and
            str(block.get("parent_title") or block.get("assignment") or "")[:512] == session.title and
            str(block.get("task_id") or "") == str(session.task_id or "")
        ]
        if len(matches) != 1:
            return None
        try:
            raw_progress = row.progress_json
            progress = {} if raw_progress is None or raw_progress == '' else (
                loads_exact(raw_progress) if isinstance(raw_progress, str) else raw_progress)
        except (TypeError, ValueError):
            logger.warning('Could not update saved block progress: invalid progress')
            return None
        if not isinstance(progress, dict):
            logger.warning('Could not update saved block progress: invalid progress')
            return None
        current = progress.get(session.block_id)
        progress[session.block_id] = {**(current if isinstance(current, dict) else {}), "done": True}
        return dumps_exact(progress)

    if session.user_id and (current_app.extensions.get('mongo_store') is not None
                            or current_app.extensions.get('schedule_plan_repository') is not None):
        from intelliplan.persistence.schedule_plans import plans
        try:
            repository = plans()
            for _ in range(3):
                row = repository.active(session.user_id)
                progress = completed_progress(row)
                if progress is None:
                    return False
                if repository.replace_progress(session.user_id, row, progress):
                    return True
            logger.warning("Could not update saved block progress after concurrent changes")
        except Exception:
            logger.warning("Could not update saved block progress", exc_info=True)
        return False

    query = SavedSchedule.query.filter_by(
        user_id=session.user_id, guest_session_id=None if session.user_id else session.guest_session_id,
        is_active=True,
    )
    try:
        for _ in range(3):
            # Refresh after a conflicting writer, and re-check the active plan
            # and block identity on every attempt before merging progress.
            row = query.order_by(SavedSchedule.created_at.desc(), SavedSchedule.id.desc()).populate_existing().first()
            progress = completed_progress(row)
            if progress is None:
                return False
            updated = query.filter_by(id=row.id, progress_json=row.progress_json,
                                      schedule_data=row.schedule_data).update(
                {"progress_json": progress}, synchronize_session=False,
            )
            if updated:
                db.session.commit()
                return True
            db.session.rollback()
        logger.warning("Could not update saved block progress after concurrent changes")
    except Exception:
        db.session.rollback()
        logger.warning("Could not update saved block progress", exc_info=True)
    return False


def _tick_breakdown_step(row: Any) -> None:
    """A "Just 5 minutes" session the student marked done ticks its step.

    Wrapped for the same reason as the notification below: the step is a
    convenience, the session record is the ground truth, and the second must
    never be lost to the first.
    """
    try:
        from breakdown_glue import on_active_session_finished

        on_active_session_finished(row)
    except Exception as exc:
        logger.warning("breakdown step tick failed: %s", exc)


def _notify_session_finished(row: Any) -> None:
    """Let the notification subsystem know. Queued, never sent inline.

    Wrapped because a notification failure must not fail the request that
    ended the student's study session — losing the session record to a
    Twilio hiccup would be an absurd trade.
    """
    try:
        from notifications_glue import on_session_completed

        on_session_completed(row)
    except Exception as exc:
        logger.warning("session-completed notification failed: %s", exc)


def _mirror_task_feedback(row: Any) -> None:
    """Write the legacy ``TaskFeedback`` row for this sitting.

    The new estimation model reads ``active_sessions`` directly, but the
    older surfaces (Study DNA, the stats page, the prompt builder) read
    ``task_feedback``. Mirroring keeps both correct during the transition
    instead of forcing a big-bang rewrite of every consumer.

    Only completed sittings are mirrored. ``task_feedback`` has no notion
    of an abandoned attempt, so writing one there would tell the old
    readers that a 12-minute abandonment was a 12-minute task.
    """
    from App import TaskFeedback, db

    if not getattr(row, "completed_work", False):
        return
    minutes = row.active_minutes
    if minutes <= 0 or not (row.planned_minutes or 0):
        return
    try:
        started = row.started_at
        local_started = started
        if started is not None and row.user_id:
            from notifications_glue import _timezone_for
            from time_utils import to_local

            local_started = to_local(started, _timezone_for(row.user_id))
        db.session.add(
            TaskFeedback(
                user_id=row.user_id,
                guest_session_id=row.guest_session_id,
                source_session_id=row.id,
                title=(row.title or "Study session")[:512],
                course=(row.course or "")[:256],
                estimated_time=int(row.planned_minutes or 0),
                actual_time=minutes,
                difficulty=(row.difficulty or "medium").title()[:16],
                completed_at=row.ended_at or started,
                day_of_week=local_started.strftime("%a") if local_started else "",
                time_of_day=_slot_for(local_started),
            )
        )
        db.session.commit()
    except Exception as exc:
        logger.warning("task feedback mirror failed (session=%s): %s", row.id, exc)
        try:
            db.session.rollback()
        except Exception:
            pass


def _slot_for(moment: Any) -> str:
    if moment is None:
        return ""
    hour = moment.hour
    if hour < 12:
        return "morning"
    if hour < 17:
        return "afternoon"
    return "evening"


def _invalidate_plan_cache(user_id: int | None, guest_id: str | None) -> None:
    """Drop any cached plan so the next read re-fits the model.

    The whole promise of the feedback loop is that finishing a session
    changes the next plan. A cache that outlives the session breaks that
    promise in the most visible way possible.
    """
    try:
        from App import invalidate_schedule_cache

        invalidate_schedule_cache(user_id, guest_id)
    except ImportError:
        pass
    except Exception as exc:
        logger.warning("plan cache invalidation failed: %s", exc)


def _emit_signal(**kwargs: Any) -> None:
    _emit_user_signal(_current_user_id(), **kwargs)


def _emit_user_signal(uid: int | None, **kwargs: Any) -> None:
    if uid is None:
        return
    from App import StudentSignal, db
    from intelliplan.repositories.signals import SignalRepository

    try:
        SignalRepository(StudentSignal, db.session).emit(
            uid,
            kwargs.pop("kind", "active_session"),
            subject_type="active_session",
            subject_ref=str(kwargs.pop("subject_ref", "")),
            value=kwargs.pop("value", None),
        )
    except Exception:
        pass


active_bp = create_active_blueprint(
    ActiveDeps(
        get_repository=_get_repository,
        current_user_id=_current_user_id,
        guest_session_id=_guest_session_id,
        feature_enabled=_feature_enabled,
        get_plan=_get_plan,
        on_session_finished=_on_session_finished,
        emit_signal=_emit_signal,
        focus_allowed=_focus_allowed,
        get_scheduled_config=_scheduled_config,
        set_scheduled_mode=_set_scheduled_mode,
        scheduled_allowed=_scheduled_allowed,
    )
)


def _extension_user_id() -> int | None:
    return g.get("active_extension_user_id")


def _emit_extension_signal(**kwargs: Any) -> None:
    _emit_user_signal(_extension_user_id(), **kwargs)


companion_active_bp = create_active_blueprint(
    ActiveDeps(
        get_repository=_get_repository,
        current_user_id=_extension_user_id,
        guest_session_id=lambda: None,
        feature_enabled=_feature_enabled,
        on_session_finished=_on_session_finished,
        emit_signal=_emit_extension_signal,
        focus_allowed=lambda: False,
    ),
    companion=True,
)


@companion_active_bp.before_request
def _require_extension_study_access():
    if request.method == "OPTIONS":
        return None
    from App import get_extension_user
    from intelliplan.api.roles import adult_home
    from intelliplan.learning import policy

    parts = request.headers.get("Authorization", "").split()
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return jsonify(error="authentication_required"), 401
    user = get_extension_user(parts[1])
    if user is None:
        return jsonify(error="authentication_required"), 401
    home = adult_home(user)
    if home is not None:
        return jsonify(error="student_workspace_only", workspace=home), 403
    allowed, reason = policy.decision(user, "study")
    if not allowed:
        return jsonify(error=reason, feature="study"), 503 if reason == "policy_unavailable" else 403
    g.active_extension_user_id = int(user.id)
    return None


@companion_active_bp.after_request
def _disable_companion_cache(response):
    response.headers["Cache-Control"] = "no-store"
    return response
