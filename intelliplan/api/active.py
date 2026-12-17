"""Active study blueprint factory.

Routes
------
``GET  /active``                     — the study page
``POST /api/active/start``           — open a session
``POST /api/active/<id>/heartbeat``  — timer tick, pause/resume, focus buckets
``POST /api/active/<id>/finish``     — close as completed or abandoned
``GET  /api/active/current``         — resume after a reload or a device swap
``GET  /api/active/stats``           — what the model has learned so far
``GET  /api/active/next``            — the next session the plan wants done

Design notes
------------
*The timer is authoritative on the server.* A client that reloads, sleeps,
or loses its connection must not lose its accumulated effort, and a client
that lies must not be able to inflate it — so heartbeats carry a monotonic
elapsed count that the repository merges with ``max()``, and the server
independently caps growth against wall time.

*Everything is injected.* Dependencies arrive through
:class:`ActiveDeps` so this module imports neither ``App`` nor the ORM,
and the whole surface is testable with fakes.
"""

from __future__ import annotations

import hmac
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Callable

from flask import Blueprint, abort, current_app, jsonify, render_template, request, session

from intelliplan.repositories.active_sessions import ActiveSessionInProgress, ScheduledStartSkipped
from intelliplan.services.scheduled_study import due_study_block, upcoming_study_block
from intelliplan.services.timeline import stable_block_id
from time_utils import utcnow, valid_timezone

logger = logging.getLogger(__name__)

FLAG_KEY = "active_study"

#: Hard ceiling on a single session. Past this the student has walked away
#: with the tab open, and counting it as effort would poison the model.
MAX_SESSION_SECONDS = 6 * 60 * 60

#: The largest jump in recorded effort a single heartbeat may claim. Clients
#: send one roughly every 15 seconds; allowing several minutes tolerates a
#: sleeping laptop or a slow network without letting a broken (or hostile)
#: client fabricate hours in one call.
MAX_HEARTBEAT_JUMP_SECONDS = 5 * 60


@dataclass(frozen=True)
class ActivePlan:
    data: dict[str, Any]
    revision: str


@dataclass(frozen=True)
class ActiveDeps:
    """Everything the blueprint needs, injected by the glue layer."""

    get_repository: Callable[[], Any]
    current_user_id: Callable[[], int | None]
    guest_session_id: Callable[[], str | None]
    feature_enabled: Callable[[str], bool] = field(default=lambda key: True)
    #: Returns the student's current plan as ``schedule_data``, or None.
    get_plan: Callable[[], ActivePlan | None] = field(default=lambda: None)
    #: Called after a session closes so the scheduler can react.
    on_session_finished: Callable[[Any], str | None] = field(default=lambda row: None)
    emit_signal: Callable[..., Any] = field(default=lambda *a, **k: None)
    focus_allowed: Callable[[], bool] = field(default=lambda: True)
    get_scheduled_config: Callable[[int], tuple[str, str]] = field(default=lambda uid: ('ask', ''))
    set_scheduled_mode: Callable[[int, str], Any] = field(default=lambda uid, mode: None)
    scheduled_allowed: Callable[[], bool] = field(default=lambda: False)


def create_active_blueprint(deps: ActiveDeps, *, companion: bool = False) -> Blueprint:
    name = "extension_active" if companion else "active"
    prefix = "/api/extension/active" if companion else "/api/active"
    bp = Blueprint(name, __name__)

    # ── guards ────────────────────────────────────────────────────────

    def _identity() -> tuple[int | None, str | None]:
        """Who is studying — a logged-in user or a guest browser session.

        Guests get the full feature. A planner that only learns from
        registered users learns from the smaller half of the audience.
        """
        uid = deps.current_user_id()
        if uid is not None:
            return uid, None
        if companion:
            abort(401)
        gid = deps.guest_session_id()
        if not gid:
            abort(401, description="No session. Enable cookies or sign in.")
        return None, gid

    def _require_flag() -> None:
        if not deps.feature_enabled(FLAG_KEY):
            abort(404)

    def _payload() -> dict[str, Any]:
        data = request.get_json(silent=True)
        return data if isinstance(data, dict) else {}

    def _focus_reason(allowed: bool) -> str | None:
        if allowed:
            return None
        return 'sign_in_required' if deps.current_user_id() is None else 'restricted'

    def _session_payload(row: Any) -> dict[str, Any]:
        data = row.to_dict()
        if companion:
            data.pop("focus", None)
        return data

    def _session_or_404(session_id: int) -> Any:
        uid, gid = _identity()
        row = deps.get_repository().get(session_id, user_id=uid, guest_id=gid)
        if row is None:
            abort(404, description="Session not found.")
        return row

    def _clamp_elapsed(row: Any, claimed: Any) -> int | None:
        """Bound a client's claimed elapsed time by what time allows.

        Two independent ceilings, because they fail differently: a bad
        clock produces a huge jump in one heartbeat, and a tab left open
        overnight produces a slow creep to an absurd total.
        """
        try:
            value = int(claimed)
        except (TypeError, ValueError, OverflowError):
            return None
        if value < 0:
            return None
        current = int(row.active_seconds or 0)
        value = min(value, current + MAX_HEARTBEAT_JUMP_SECONDS)
        if row.started_at:
            wall = int((utcnow() - row.started_at).total_seconds())
            value = min(value, max(0, wall))
        return min(value, MAX_SESSION_SECONDS)

    def _clamp_paused(row: Any, claimed: Any) -> int | None:
        """Bound total paused time by the session's wall time, not active time."""
        try:
            value = int(claimed)
        except (TypeError, ValueError, OverflowError):
            return None
        if value < 0:
            return None
        if row.started_at:
            wall = int((utcnow() - row.started_at).total_seconds())
            value = min(value, max(0, wall))
        return min(value, MAX_SESSION_SECONDS)

    # ── page ──────────────────────────────────────────────────────────

    def active_page():
        """Serve the layout that matches the device.

        Two templates, not one responsive template, because a phone changes
        *where controls live* — primary actions move into a fixed thumb-zone
        bar and the supporting detail collapses behind disclosures. That is a
        different document, not a different width, and expressing it purely
        in media queries means shipping both layouts to both devices and
        hiding one.

        Both render the same element ids, so one controller
        (``static/js/ip-active.js``) drives both and cannot drift.
        """
        _require_flag()
        # Keep the app navigation in the same place as the rest of the desktop
        # workspace. Moving it into a top bar on this one page made the whole
        # interface jump as soon as a student started a study session.
        focus_allowed = deps.focus_allowed()
        return render_template(
            "active_mobile.html" if _wants_phone_layout() else "active.html",
            active_page="active",
            focus_allowed=focus_allowed,
            focus_requires_sign_in=deps.current_user_id() is None,
            camera_pairing_allowed=focus_allowed and deps.current_user_id() is not None,
        )

    # ── lifecycle ─────────────────────────────────────────────────────

    @bp.route(prefix + "/start", methods=["POST"])
    def start_session():
        _require_flag()
        uid, gid = _identity()
        body = _payload()
        if_no_active = body.get("if_no_active", False)
        if type(if_no_active) is not bool:
            return jsonify(error="invalid_if_no_active"), 400

        if not companion and "reviewed_block" in body:
            target = body["reviewed_block"]
            if not isinstance(target, dict):
                return jsonify(error="invalid_reviewed_block"), 400
            block_id, date_text, revision = (target.get(key) for key in ("block_id", "date", "revision"))
            if (not isinstance(block_id, str) or not 0 < len(block_id) <= 64
                    or not isinstance(date_text, str) or len(date_text) != 10 or _parse_date(date_text) is None
                    or not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{64}", revision)):
                return jsonify(error="invalid_reviewed_block"), 400
            try:
                plan = deps.get_plan()
            except Exception as exc:
                logger.warning("Reviewed study plan unavailable: %s", type(exc).__name__)
                return jsonify(error="plan_unavailable"), 503
            block = _reviewed_offer(plan, block_id, date_text, revision)
            if block is None:
                return jsonify(error="study_block_changed"), 409
            body = {**block, "focus_enabled": body.get("focus_enabled")}
            if_no_active = True

        title = str(body.get("title") or "").strip()
        if not title:
            return jsonify({"error": "A session needs a title."}), 400
        try:
            planned = int(body.get("planned_minutes") or 0)
        except (TypeError, ValueError, OverflowError):
            return jsonify({"error": "planned_minutes must be a number."}), 400
        if not 1 <= planned <= 300:
            return jsonify({"error": "planned_minutes must be between 1 and 300."}), 400

        due = _parse_date(body.get("due_date"))
        focus_allowed = deps.focus_allowed()
        try:
            row = deps.get_repository().start(
                user_id=uid,
                guest_id=gid,
                title=title,
                planned_minutes=planned,
                block_id=_short(body.get("block_id"), 64),
                task_id=_short(body.get("task_id"), 128),
                course=_short(body.get("course"), 256) or "",
                kind=_short(body.get("kind"), 32) or "homework",
                difficulty=_short(body.get("difficulty"), 16) or "medium",
                due_date=due,
                focus_enabled=bool(body.get("focus_enabled")) and focus_allowed,
                replace_active=not (companion or if_no_active),
            )
        except ActiveSessionInProgress as exc:
            return jsonify(error="session_in_progress", session=_session_payload(exc.session)), 409
        deps.emit_signal(kind="active_session_started", subject_ref=str(row.id))
        return jsonify({"session": _session_payload(row), "focus_allowed": focus_allowed,
                        "focus_reason": _focus_reason(focus_allowed)}), 201

    def scheduled_start_preference():
        _require_flag()
        uid = deps.current_user_id()
        no_store = {'Cache-Control': 'no-store'}
        if uid is None:
            return jsonify(error='sign_in_required'), 401, no_store
        try:
            key = current_app.secret_key
            binding = getattr(session, 'sid', None) or session.get('_id', '')
            if not key or not binding:
                return jsonify(error='automatic_start_unavailable'), 503, no_store
            secret = key.encode() if isinstance(key, str) else key
            proof = hmac.digest(secret, f'scheduled-start:{uid}:{binding}'.encode(), 'sha256').hex()
            mode, zone = deps.get_scheduled_config(uid)
            zone = valid_timezone(zone)
            allowed = bool(zone and deps.scheduled_allowed())
            if request.method == 'POST':
                payload = _payload()
                requested = payload.get('mode')
                supplied = payload.get('proof')
                if requested not in ('ask', 'auto'):
                    return jsonify(error='invalid_start_mode'), 400, no_store
                if (not isinstance(supplied, str) or not re.fullmatch(r'[a-f0-9]{64}', supplied)
                        or not hmac.compare_digest(proof, supplied)):
                    return jsonify(error='scheduled_account_changed'), 409, no_store
                if requested == 'auto' and not allowed:
                    return jsonify(error='automatic_start_unavailable'), 403, no_store
                deps.set_scheduled_mode(uid, requested)
                mode = requested
            return jsonify(mode='auto' if mode == 'auto' else 'ask', available=allowed,
                           timezone=zone, proof=proof), 200, no_store
        except Exception as exc:
            logger.warning('Scheduled study preference unavailable: %s', type(exc).__name__)
            return jsonify(error='automatic_start_unavailable'), 503, no_store

    def scheduled_start():
        _require_flag()
        no_store = {'Cache-Control': 'no-store'}
        uid = deps.current_user_id()
        if uid is None:
            return jsonify(error='sign_in_required'), 401, no_store

        def due_now():
            mode, zone = deps.get_scheduled_config(uid)
            if mode != 'auto' or not valid_timezone(zone) or not deps.scheduled_allowed():
                return None, None
            plan = deps.get_plan()
            due = due_study_block(plan.data.get('schedule'), zone, utcnow()) if plan else None
            offer = _reviewed_offer(plan, due.block_id, due.day, plan.revision) if due else None
            return due, offer

        try:
            due, offer = due_now()
            if not offer:
                return jsonify(started=False), 200, no_store
            title = offer.get('title')
            duration = offer.get('planned_minutes')
            if not isinstance(title, str) or not title.strip() or type(duration) is not int or not 1 <= duration <= 300:
                return jsonify(started=False), 200, no_store
            row = deps.get_repository().start(
                user_id=uid, guest_id=None, title=title.strip(), planned_minutes=duration,
                block_id=due.block_id, task_id=_short(offer.get('task_id'), 128),
                course=_short(offer.get('course'), 256) or '',
                kind=_short(offer.get('kind'), 32) or 'homework',
                difficulty=_short(offer.get('difficulty'), 16) or 'medium',
                due_date=_parse_date(offer.get('due_date')),
                focus_enabled=False, replace_active=False,
                scheduled_day=(due.started_after, due.started_before),
                confirm_scheduled=lambda: due_now() == (due, offer),
            )
        except (ActiveSessionInProgress, ScheduledStartSkipped):
            return jsonify(started=False), 200, no_store
        except Exception as exc:
            logger.warning('Scheduled study start unavailable: %s', type(exc).__name__)
            return jsonify(error='automatic_start_unavailable'), 503, no_store
        deps.emit_signal(kind='active_session_started', subject_ref=str(row.id))
        return jsonify(started=True, session=_session_payload(row)), 201, no_store

    def scheduled_offer():
        _require_flag()
        no_store = {'Cache-Control': 'no-store'}
        uid = deps.current_user_id()
        if uid is None:
            return jsonify(error='sign_in_required'), 401, no_store
        try:
            key = current_app.secret_key
            mode, zone = deps.get_scheduled_config(uid)
            if not key or not valid_timezone(zone) or not deps.scheduled_allowed():
                return jsonify(available=False), 200, no_store
            secret = key.encode() if isinstance(key, str) else key
            scope = hmac.digest(secret, f'desktop-study-offers:{uid}'.encode(), 'sha256').hex()
            result = {'available': True, 'scope': scope, 'manual_start': mode != 'auto', 'offer': None}
            supplied = request.headers.get('X-IntelliPlan-Study-Offer-Scope', '')
            if mode != 'auto' and re.fullmatch(r'[a-f0-9]{64}', supplied) and hmac.compare_digest(supplied, scope):
                now = utcnow()
                plan = deps.get_plan()
                upcoming = upcoming_study_block(plan.data.get('schedule'), zone, now) if plan else None
                if upcoming and not deps.get_repository().active(user_id=uid, guest_id=None):
                    block_id, day, start, expires = upcoming
                    if _reviewed_offer(plan, block_id, day, plan.revision):
                        # A changed start can earn a new reminder. Unrelated plan edits cannot.
                        payload = f'desktop-study-occurrence:{uid}:{block_id}:{start.isoformat()}'
                        result['offer'] = {'block': block_id, 'date': day, 'revision': plan.revision,
                                           'occurrence': hmac.digest(secret, payload.encode(), 'sha256').hex(),
                                           'seconds_until': int((start - now).total_seconds()),
                                           'seconds_remaining': int((expires - now).total_seconds())}
            return jsonify(result), 200, no_store
        except Exception as exc:
            logger.warning('Scheduled study offer unavailable: %s', type(exc).__name__)
            return jsonify(error='study_offer_unavailable'), 503, no_store

    @bp.route(prefix + "/current", methods=["GET"])
    def current_session():
        _require_flag()
        compact = not companion and request.args.get('bar') == '1'
        if compact and deps.current_user_id() is None:
            return jsonify(error='sign_in_required'), 401, {'Cache-Control': 'no-store'}
        uid, gid = _identity()
        repo = deps.get_repository()
        # Sweep first: a session the student abandoned yesterday must not
        # come back as "resume?" today.
        repo.expire_stale(user_id=uid, guest_id=gid)
        row = repo.active(user_id=uid, guest_id=gid)
        if compact:
            clock = None
            if row and row.state in ('running', 'paused'):
                clock = {'state': row.state, 'seconds': max(0, int(row.active_seconds or 0))}
            return jsonify(clock=clock), 200, {'Cache-Control': 'private, no-store'}
        allowed = deps.focus_allowed()
        payload = {
            "session": _session_payload(row) if row else None,
            "focus_allowed": allowed,
            "focus_reason": _focus_reason(allowed),
        }
        if not companion:
            payload["supports_atomic_start"] = True
        return jsonify(payload), 200, {"Cache-Control": "no-store"}

    def focus_permission():
        _require_flag()
        allowed = deps.focus_allowed()
        return jsonify({'allowed': allowed, 'reason': _focus_reason(allowed)}), 200, {'Cache-Control': 'no-store'}

    @bp.route(prefix + "/<int:session_id>/heartbeat", methods=["POST"])
    def heartbeat(session_id: int):
        _require_flag()
        row = _session_or_404(session_id)
        if row.is_terminal:
            return jsonify({"error": "Session already ended.", "session": _session_payload(row)}), 409

        body = _payload()
        repo = deps.get_repository()

        state = body.get("state")
        raw_pause_count = body.get("pause_count")
        if companion:
            if state is not None and state not in ("running", "paused"):
                return jsonify(error="invalid_session_state"), 400
            if ((state is not None or "pause_count" in body)
                    and (type(raw_pause_count) is not int
                         or not 0 <= raw_pause_count <= MAX_SESSION_SECONDS)):
                return jsonify(error="invalid_pause_count"), 400
        # Counts may be enabled after starting a timer. This records that the
        # student opted into summaries during this session, not a live-camera
        # indicator; switching the camera off stops collection on the client.
        focus_allowed = deps.focus_allowed()
        row = repo.update_progress(
            row,
            active_seconds=_clamp_elapsed(row, body.get("active_seconds")),
            paused_seconds=_clamp_paused(row, body.get("paused_seconds")),
            pause_count=_int_or_none(raw_pause_count),
            progress_percent=_int_or_none(body.get("progress_percent")),
            state=state if state in ("running", "paused") else None,
            enable_focus=body.get('enable_focus') is True and focus_allowed,
        )
        if row is None:
            return jsonify({"error": "Session already ended."}), 409

        focus_allowed = focus_allowed and deps.focus_allowed()
        focus = body.get("focus")
        if isinstance(focus, dict) and row.focus_enabled and focus_allowed:
            _record_focus(repo, row, focus)

        return jsonify({"session": _session_payload(row), 'focus_allowed': focus_allowed,
                        'focus_reason': _focus_reason(focus_allowed)})

    def forfeit(session_id: int):
        """Record sparks this session has given up to focus enforcement.

        The number is a running total for the session, not a delta, so a
        dropped request costs nothing: the next one carries the true figure.
        That matters because these arrive once a second while a student is
        away from the desk, which is exactly when the network is least
        likely to be someone's priority.

        Clamped to what the session could plausibly have earned. The client
        is the one counting, and a client-supplied number that reaches the
        spark ledger unbounded is a way to zero somebody's balance.
        """
        _require_flag()
        row = _session_or_404(session_id)
        if row.is_terminal:
            return jsonify({"error": "Session already ended."}), 409

        body = _payload()
        try:
            claimed = int(body.get("sparks") or 0)
        except (TypeError, ValueError):
            claimed = 0

        # A session cannot forfeit more than it could have earned, and it
        # can never go negative.
        ceiling = max(0, int((row.active_seconds or 0) / 60))
        deps.get_repository().record_forfeit(row, min(claimed, ceiling))
        return jsonify({
            "session_id": row.id,
            "sparks_forfeited": row.sparks_forfeited,
        })

    @bp.route(prefix + "/<int:session_id>/finish", methods=["POST"])
    def finish(session_id: int):
        _require_flag()
        row = _session_or_404(session_id)
        if row.is_terminal:
            return jsonify({"session": _session_payload(row)})

        body = _payload()
        repo = deps.get_repository()
        if companion and type(body.get("completed")) is not bool:
            return jsonify(error="completion_required"), 400
        completed = bool(body.get("completed"))

        focus = body.get("focus")
        if isinstance(focus, dict) and row.focus_enabled and deps.focus_allowed():
            _record_focus(repo, row, focus)

        finished = repo.finish(
            row,
            completed=completed,
            active_seconds=_clamp_elapsed(row, body.get("active_seconds")),
            paused_seconds=_clamp_paused(row, body.get("paused_seconds")),
            progress_percent=_int_or_none(body.get("progress_percent")),
            perceived_difficulty=_int_or_none(body.get("perceived_difficulty")),
            notes=_short(body.get("notes"), 2000),
        )
        if finished is None:
            # Another request already closed it; do not replay the hooks.
            return jsonify({"session": _session_payload(_session_or_404(session_id))})
        row = finished
        # The scheduler wants to know immediately — this is the whole point
        # of the feedback loop, and a nightly batch would make the plan
        # stale for a day after every session.
        plan_update = None
        try:
            plan_update = deps.on_session_finished(row)
        except Exception as exc:
            logger.warning("post-session hook failed (session=%s): %s", row.id, exc)
            if completed and row.block_id:
                plan_update = 'unavailable'

        deps.emit_signal(
            kind="active_session_finished",
            subject_ref=str(row.id),
            value={"completed": completed, "minutes": row.active_minutes},
        )
        result = {"session": _session_payload(row), "learned": _learned(repo, row)}
        if plan_update == 'unavailable':
            result['plan_update'] = plan_update
        return jsonify(result)

    # ── introspection ─────────────────────────────────────────────────

    def stats():
        _require_flag()
        uid, gid = _identity()
        repo = deps.get_repository()
        return jsonify(
            {
                "stats": repo.stats(user_id=uid, guest_id=gid),
                "recent": [r.to_dict() for r in repo.recent(user_id=uid, guest_id=gid, limit=10)],
            }
        )

    def next_session():
        """The block the plan wants done next, ready to start.

        Returning the plan's own next block — rather than making the
        student find it — is what keeps Active and the scheduler one
        feature instead of two.
        """
        _require_flag()
        try:
            plan = deps.get_plan()
        except Exception as exc:
            logger.warning('Active plan unavailable: %s', type(exc).__name__)
            return jsonify(error='plan_unavailable'), 503, {'Cache-Control': 'no-store'}
        # "No next block" has three causes and they need different words:
        # no plan at all, a plan whose blocks are all finished, or a plan
        # holding nothing but breaks. Reporting only ``next: null`` made the
        # client tell a student who had finished their plan to go and make
        # one, which reads as the app having lost their schedule.
        from intelliplan.services.timeline import block_key
        requested = request.args.get("block_id", "").strip()[:128]
        requested_day = request.args.get("date", "").strip()[:10]
        if requested and requested_day:
            revision = request.args.get("revision")
            offer = _reviewed_offer(plan, request.args["block_id"], request.args["date"], revision)
            return jsonify(next=offer, has_plan=bool(plan and plan.data.get("schedule")), all_done=False,
                           requested_block_missing=offer is None), 200, {"Cache-Control": "no-store"}

        days = (plan.data.get("schedule") or []) if plan else []
        has_plan = bool(days)
        saw_workable_block = False

        for day in days:
            if requested_day and day.get("date") != requested_day:
                continue
            for index, block in enumerate(day.get("blocks", []) or []):
                if requested and block_key(block, index) != requested:
                    continue
                if block.get("is_break") or block.get("unplaced"):
                    continue
                saw_workable_block = True
                if block.get("done"):
                    continue
                return jsonify(
                    {
                        "has_plan": True,
                        "all_done": False,
                        "next": _block_offer(block, day.get("date")),
                    }
                )
        return jsonify({
            "next": None,
            "has_plan": has_plan,
            "all_done": has_plan and saw_workable_block and not requested,
            **({"requested_block_missing": True} if requested else {}),
        })

    if not companion:
        bp.add_url_rule("/active", view_func=active_page)
        bp.add_url_rule(prefix + "/focus-permission", view_func=focus_permission)
        bp.add_url_rule(prefix + "/<int:session_id>/forfeit", view_func=forfeit, methods=["POST"])
        bp.add_url_rule(prefix + "/stats", view_func=stats)
        bp.add_url_rule(prefix + "/next", view_func=next_session)
        bp.add_url_rule(prefix + "/scheduled-start/preference", view_func=scheduled_start_preference,
                        methods=["GET", "POST"])
        bp.add_url_rule(prefix + "/scheduled-start", view_func=scheduled_start, methods=["POST"])
        bp.add_url_rule(prefix + "/scheduled-offer", view_func=scheduled_offer, methods=["GET"])
    return bp


def _block_offer(block: dict[str, Any], day: str | None) -> dict[str, Any]:
    return {
        "block_id": block.get("block_id") or block.get("id"),
        "task_id": block.get("task_id"),
        "title": block.get("parent_title") or block.get("assignment"),
        "label": block.get("assignment"),
        "course": block.get("course"),
        "kind": block.get("kind"),
        "difficulty": block.get("difficulty"),
        "planned_minutes": block.get("duration_minutes"),
        "due_date": block.get("due_date"),
        "reasons": block.get("reasons") or [],
        "time_slot": block.get("time_slot"),
        "date": day,
        "start_iso": block.get("start_iso"),
    }


def _reviewed_offer(
    plan: ActivePlan | None, block_id: str, day: str, revision: str | None,
) -> dict[str, Any] | None:
    if not plan or (revision is not None and revision != plan.revision):
        return None
    matches = [
        (entry.get("date"), block)
        for entry in plan.data.get("schedule") or [] if isinstance(entry, Mapping)
        for block in entry.get("blocks") or []
        if isinstance(block, Mapping) and stable_block_id(block) == block_id
    ]
    if len(matches) != 1:
        return None
    scheduled_day, block = matches[0]
    if scheduled_day != day or block.get("is_break") or block.get("unplaced") or block.get("done"):
        return None
    offer = _block_offer(block, day)
    offer["block_id"] = block_id
    offer["plan_revision"] = plan.revision
    return offer


# ── device detection ──────────────────────────────────────────────────

#: Tokens that identify a *phone*, not merely a touch device. Tablets are
#: deliberately excluded: an iPad has the screen height the desktop layout
#: assumes, and giving it the phone layout wastes most of the display.
_PHONE_TOKENS = (
    "iphone", "ipod", "android", "windows phone", "blackberry",
    "bb10", "opera mini", "opera mobi", "iemobile", "webos", "fennec",
)
#: Present on Android *tablets* too, so it only counts alongside "mobile".
_ANDROID_PHONE_MARKER = "mobile"


def _wants_phone_layout() -> bool:
    """Whether this request should get the phone layout.

    An explicit ``?view=`` always wins. User-agent sniffing is a heuristic
    that ages badly, and a student on a device we guessed wrong about needs
    a way out that does not involve waiting for a deploy. The override is
    also what makes this testable without faking user agents.
    """
    override = (request.args.get("view") or "").strip().lower()
    if override in ("phone", "mobile"):
        return True
    if override in ("desktop", "full"):
        return False

    ua = (request.headers.get("User-Agent") or "").lower()
    if not ua:
        return False
    if "ipad" in ua or ("android" in ua and _ANDROID_PHONE_MARKER not in ua):
        return False
    return any(token in ua for token in _PHONE_TOKENS)


# ── helpers ───────────────────────────────────────────────────────────


def _record_focus(repo: Any, row: Any, focus: dict[str, Any]) -> None:
    """Persist an attention bucket and the running summary.

    Best-effort by contract: see
    :meth:`ActiveSessionRepository.record_focus_bucket`.
    """
    try:
        repo.record_focus_bucket(
            row.id,
            offset_seconds=int(focus.get("offset_seconds") or 0),
            present=int(focus.get("present") or 0),
            away=int(focus.get("away") or 0),
            absent=int(focus.get("absent") or 0),
            confidence=float(focus.get("confidence") or 0.0),
        )
        summary = focus.get("summary")
        if isinstance(summary, dict):
            repo.apply_focus_summary(
                row,
                samples=int(summary.get("samples") or 0),
                present=int(summary.get("present") or 0),
                away=int(summary.get("away") or 0),
                absent=int(summary.get("absent") or 0),
                distraction_events=int(summary.get("distraction_events") or 0),
                longest_streak_seconds=int(summary.get("longest_streak_seconds") or 0),
            )
    except (TypeError, ValueError) as exc:
        logger.warning("malformed focus payload on session %s: %s", row.id, exc)


def _learned(repo: Any, row: Any) -> dict[str, Any]:
    """What this session changed, in the student's terms.

    Shown right after finishing. A feedback loop the student cannot see is
    indistinguishable from no feedback loop.
    """
    planned = int(row.planned_minutes or 0)
    actual = row.active_minutes
    if not planned or not actual:
        return {}
    if not row.completed_work:
        return {"planned_minutes": planned, "actual_minutes": actual,
                "message": f"You logged {actual} min. This task isn't marked complete yet."}
    delta = actual - planned
    if abs(delta) < max(3, planned * 0.1):
        message = f"Right on your estimate ({actual} min planned {planned})."
    elif delta < 0:
        message = f"Finished {abs(delta)} min faster than planned. Future estimates will come down."
    else:
        message = f"Took {delta} min longer than planned. Future estimates will allow for it."
    return {"planned_minutes": planned, "actual_minutes": actual, "message": message}


def _parse_date(value: Any) -> date | None:
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def _int_or_none(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return None


def _short(value: Any, limit: int) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text[:limit] if text else None
