"""Glue between App.py and the notification subsystem.

Imported by App.py after model setup. Every App import is LAZY (inside a
function), matching ``command_center_glue.py`` and ``active_glue.py``.

This module owns three things the pure subsystem deliberately does not:

* **Providers.** The actual WebPush / SMTP / Twilio calls, wrapped so that
  a permanent failure is reported as one — retrying a wrong phone number
  five times only costs money.
* **The sweep.** Walking students, building their events from the plan they
  can actually see, and enqueuing.
* **The routes.** A cron endpoint to flush the outbox, and a preferences
  API.
"""

from __future__ import annotations

import logging
import hmac
import json
import os
import time
from collections import OrderedDict
from contextvars import ContextVar
from dataclasses import replace
from datetime import date, datetime, timedelta
from threading import RLock
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user

from time_utils import utcnow

from intelliplan.notifications import (
    Channel,
    Dispatcher,
    PermanentDeliveryError,
    preferences_from_user,
)
from intelliplan.notifications.events import EventKind
from intelliplan.notifications import sources

logger = logging.getLogger(__name__)

notifications_bp = Blueprint("notifications", __name__)

# Only raw plan JSON is cached. Every use first checks current owner, active
# row identity and fresh database-side digests of both payload columns. No
# permission, delivery preference, recipient address or credential is cached.
_PLAN_CACHE_MAX_ENTRIES = 128
_PLAN_CACHE_MAX_BYTES = 8 * 1024 * 1024
_PLAN_CACHE_ENTRY_BYTES = 1024 * 1024
_PLAN_PAYLOAD_CACHE = OrderedDict()
_PLAN_CACHE_BYTES = 0
_PLAN_CACHE_LOCK = RLock()
_SWEEP_FACTS = ContextVar('notification_sweep_facts', default=None)


def _clear_plan_payload_cache():
    global _PLAN_CACHE_BYTES
    with _PLAN_CACHE_LOCK:
        _PLAN_PAYLOAD_CACHE.clear()
        _PLAN_CACHE_BYTES = 0


def _cache_payload(owner, fingerprint=None, payload=None):
    """Read/touch a matching entry, replace one, or remove a stale owner."""
    global _PLAN_CACHE_BYTES
    with _PLAN_CACHE_LOCK:
        old = _PLAN_PAYLOAD_CACHE.pop(owner, None)
        if old:
            _PLAN_CACHE_BYTES -= sum(map(len, old[1]))
        if payload is None and old and fingerprint == old[0]:
            payload = old[1]
        if payload is None:
            return None
        size = sum(map(len, payload))
        if size > _PLAN_CACHE_ENTRY_BYTES or size > _PLAN_CACHE_MAX_BYTES:
            return payload
        _PLAN_PAYLOAD_CACHE[owner] = (fingerprint, payload)
        _PLAN_CACHE_BYTES += size
        while len(_PLAN_PAYLOAD_CACHE) > _PLAN_CACHE_MAX_ENTRIES or _PLAN_CACHE_BYTES > _PLAN_CACHE_MAX_BYTES:
            _, evicted = _PLAN_PAYLOAD_CACHE.popitem(last=False)
            _PLAN_CACHE_BYTES -= sum(map(len, evicted[1]))
        return payload


def _fingerprints_supported():
    from App import db
    return db.engine.dialect.name == 'postgresql'


def _plan_payloads_for(user_ids):
    """Latest active plans in bounded queries; unchanged bodies stay off wire.

    MD5 is a content-change marker, not an authentication mechanism. Separate
    hashes avoid ambiguous concatenation. Body reads carry their own hashes so
    a concurrent edit cannot associate a newer body with an earlier digest.
    """
    from sqlalchemy import func
    from App import SavedSchedule, User, db
    owners = set(user_ids)
    if not owners:
        return {}
    engine = db.engine
    ranked = db.session.query(SavedSchedule.id.label('plan_id'), func.row_number().over(
        partition_by=SavedSchedule.user_id,
        order_by=(SavedSchedule.created_at.desc(), SavedSchedule.id.desc()),
    ).label('position')).join(User, User.id == SavedSchedule.user_id).filter(
        SavedSchedule.user_id.in_(owners), SavedSchedule.is_active.is_(True)).subquery()
    latest = SavedSchedule.query.join(ranked, SavedSchedule.id == ranked.c.plan_id).filter(ranked.c.position == 1)
    out = dict.fromkeys(owners)
    if not _fingerprints_supported():
        # SQLite/local instances stay correct without requiring a custom SQL
        # hashing function. They do not retain a cache without a fresh digest.
        for uid in owners:
            _cache_payload((engine, uid))
        for uid, _rid, raw, progress in latest.with_entities(
                SavedSchedule.user_id, SavedSchedule.id, SavedSchedule.schedule_data, SavedSchedule.progress_json).all():
            out[uid] = ((raw or '').encode('utf-8'), (progress or '{}').encode('utf-8'))
        return out
    hashes = (func.md5(SavedSchedule.schedule_data), func.md5(func.coalesce(SavedSchedule.progress_json, '{}')))
    heads = latest.with_entities(SavedSchedule.user_id, SavedSchedule.id, *hashes).all()
    missing, present = [], set()
    for uid, rid, data_hash, progress_hash in heads:
        present.add(uid)
        key = (rid, data_hash, progress_hash)
        out[uid] = _cache_payload((engine, uid), key)
        if out[uid] is None:
            missing.append(rid)
    for uid in owners - present:
        _cache_payload((engine, uid))
    if missing:
        rows = latest.filter(SavedSchedule.id.in_(missing)).with_entities(
            SavedSchedule.user_id, SavedSchedule.id, SavedSchedule.schedule_data,
            SavedSchedule.progress_json, *hashes).all()
        for uid, rid, raw, progress, data_hash, progress_hash in rows:
            payload = ((raw or '').encode('utf-8'), (progress or '{}').encode('utf-8'))
            out[uid] = _cache_payload((engine, uid), (rid, data_hash, progress_hash), payload)
    return out


# ── Providers ─────────────────────────────────────────────────────────
#
# Each returns True on success, raises PermanentDeliveryError when the
# destination will never work, and lets anything else propagate so the
# dispatcher can retry it.


class DeliveryFailed(Exception):
    """A retryable failure that knows why it failed.

    Returning a bare ``False`` from a provider is also retryable, but the
    dispatcher can only record it as "provider reported failure" — which
    tells whoever is looking at a stuck queue nothing at all. Raising this
    instead puts the provider's own words in ``last_error``, where they
    are visible from /api/notifications/recent and the admin views.

    Deliberately local to this module rather than added to the
    notifications package: the subsystem's contract is "True, raise
    PermanentDeliveryError, or raise anything else to retry", and this is
    just a well-named instance of "anything else".
    """


def _push_ttl_for(row: Any) -> int | None:
    """How long a push service should hold this message.

    The outbox already knows when a message stops being worth delivering —
    ``expires_at`` exists precisely so a "starts in 15 minutes" reminder is
    not delivered at midnight. Handing that same deadline to the push
    service extends the guarantee past our own queue: if the phone is off
    until after the deadline, the message is dropped by the service rather
    than arriving stale.

    Returns None for rows with no expiry, letting the caller's default
    stand.
    """
    from App import PUSH_MIN_TTL
    from time_utils import utcnow

    if not getattr(row, "expires_at", None):
        return None
    remaining = int((row.expires_at - utcnow()).total_seconds())
    return max(PUSH_MIN_TTL, remaining)


_PUSH_PROGRESS_PREFIX = "[intelliplan-push-sent:v1:"


def _push_progress_from_error(value: Any) -> set[str]:
    """Recover compact hashes of endpoints that accepted this outbox item.

    Keeping this in the existing last_error field avoids a schema change.
    Raw push endpoints are deliberately never persisted in error text.
    """
    text = str(value or "")
    start = text.rfind(_PUSH_PROGRESS_PREFIX)
    if start < 0:
        return set()
    payload = text[start + len(_PUSH_PROGRESS_PREFIX):].split("]", 1)[0]
    return {part for part in payload.split(",") if len(part) == 16
            and all(ch in "0123456789abcdef" for ch in part)}


def _push_retry_error(sent_endpoint_keys: set[str]) -> str:
    marker = _PUSH_PROGRESS_PREFIX + ",".join(sorted(sent_endpoint_keys)) + "]"
    return ("Push provider temporarily unavailable; retrying. " + marker)[:512]


def _send_push(row: Any) -> bool:
    from App import _send_push_to_user

    delivered = _send_push_to_user(
        row.user_id,
        {"title": row.title, "body": row.body, "url": row.url},
        ttl=_push_ttl_for(row),
        return_details=True,
        skip_endpoint_keys=_push_progress_from_error(getattr(row, "last_error", None)),
    )
    sent_endpoint_keys = _push_progress_from_error(getattr(row, "last_error", None))
    sent_endpoint_keys.update(delivered.get("sent_endpoint_keys") or [])

    # A retry can have no endpoints left after skipping devices that already
    # accepted this notification. That is a completed delivery, not a dead
    # one. Otherwise, an empty endpoint set is permanent.
    if delivered.get("active", 0) <= 0:
        if sent_endpoint_keys:
            return True
        raise PermanentDeliveryError("no active push subscriptions")

    failed = delivered.get("failed_endpoint_keys") or []
    if failed:
        # Dispatcher backoff handles a transient provider outage. Recording
        # accepted endpoint hashes prevents retries from notifying those
        # devices twice while another endpoint recovers.
        raise DeliveryFailed(_push_retry_error(sent_endpoint_keys))

    if delivered.get("sent", 0) > 0 or sent_endpoint_keys:
        return True

    # Every remaining endpoint was permanently rejected (for example, the
    # browser returned 410 or Expo returned DeviceNotRegistered) and has
    # been removed. This cannot heal with a retry.
    raise PermanentDeliveryError("no active push subscriptions")


def _send_sms(row: Any) -> bool:
    from App import User, _sms_send_for_user

    user = User.query.get(row.user_id)
    if user is None or not getattr(user, "phone", None):
        raise PermanentDeliveryError("no phone number on file")
    ok, detail = _sms_send_for_user(user, row.body[:300])
    if ok:
        return True
    text = str(detail or "").lower()
    # The "will never work" family. Retrying a malformed number or an
    # opted-out recipient just burns attempts until the row goes dead.
    if any(w in text for w in ("invalid", "not a valid", "unsubscribed",
                               "blacklist", "opted out", "must be 10 digits",
                               "no phone")):
        raise PermanentDeliveryError(str(detail)[:200])
    # A misconfigured sender is retryable — the key can be added without a
    # redeploy — but it is not a transient blip, and returning a bare
    # False recorded it in the outbox as "provider reported failure". That
    # is the least useful sentence available: the real reason ("No email
    # sender configured", "Resend 403: domain not verified") went to
    # stdout and nowhere a person looking at the queue would find it.
    raise DeliveryFailed(str(detail or "provider reported failure")[:400])


def _send_email(row: Any) -> bool:
    from App import User, _send_email

    user = User.query.get(row.user_id)
    from intelliplan.learning import policy
    if user and not policy.decision(user, 'notifications')[0]:
        raise PermanentDeliveryError('notifications restricted by institution')
    address = getattr(user, "email", None) if user else None
    if not address:
        raise PermanentDeliveryError("no email address on file")
    body = f"{row.body}\n\n{_base_url()}{row.url}\n\nIntelliPlan"
    if getattr(row, "kind", "") != EventKind.STREAK_AT_RISK.value:
        return bool(_send_email(address, row.title or "IntelliPlan", body))
    # Sent without the general reminder opt-in, so it carries its own way
    # out: one click, no login, and it switches off only streak emails.
    from intelliplan.email.sender import make_unsubscribe_token

    off = f"{_base_url()}/email/streak-off/{make_unsubscribe_token(address, scope='streak')}"
    body += f"\n\nStop streak emails: {off}"
    headers = {"List-Unsubscribe": f"<{off}>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"}
    return bool(_send_email(address, row.title or "IntelliPlan", body, headers=headers))


def _base_url() -> str:
    from App import APP_BASE_URL

    return (APP_BASE_URL or "").rstrip("/")


def _senders() -> dict[Channel, Any]:
    return {
        Channel.PUSH: _send_push,
        Channel.SMS: _send_sms,
        Channel.EMAIL: _send_email,
    }


# ── Wiring ────────────────────────────────────────────────────────────


def get_dispatcher() -> Dispatcher:
    from App import NotificationOutbox, db

    return Dispatcher(NotificationOutbox, db.session, _senders(),
                      row_is_current=_reminder_row_is_current)


_ASSIGNMENT_REMINDER_KINDS = frozenset({
    EventKind.SESSION_UPCOMING.value,
    EventKind.SESSION_MISSED.value,
    EventKind.DEADLINE_APPROACHING.value,
})


def _completed_assignment_keys(user_id: int) -> set[str]:
    """Titles which make an assignment reminder no longer useful."""
    from App import DismissedAssignment, ManualTask, _norm_title

    completed = {
        _norm_title(row.title) for row in DismissedAssignment.query.filter_by(user_id=user_id).all()
        if row.title
    }
    completed.update(
        _norm_title(row.title) for row in ManualTask.query.filter_by(user_id=user_id, done=True).all()
        if row.title
    )
    return completed


def _row_references_title(row: Any, title_key: str) -> bool:
    """Compatibility path for outbox rows written before ``entity_key``."""
    from App import _norm_title

    entity_key = _norm_title(getattr(row, "entity_key", "") or "")
    if entity_key:
        return entity_key == title_key
    # Legacy queued rows have only rendered copy. This is deliberately a
    # fallback; all new assignment reminders carry an exact entity key.
    return bool(title_key and title_key in _norm_title(getattr(row, "body", "") or ""))


def _reminder_row_is_current(row: Any) -> bool:
    """Delivery-time guard against reminders for work now marked complete."""
    if getattr(row, "kind", "") not in _ASSIGNMENT_REMINDER_KINDS:
        return True
    try:
        return not any(
            _row_references_title(row, title_key)
            for title_key in _completed_assignment_keys(row.user_id)
        )
    except Exception as exc:
        # A temporary validation problem must not discard a reminder. The
        # next retry will validate again, and normal expiry still applies.
        logger.warning("completion check failed for notification %s (%s)",
                       getattr(row, "id", "?"), type(exc).__name__)
        return True


def cancel_assignment_reminders(user_id: int, title: str) -> int:
    """Cancel queued/sending reminders for an assignment just completed.

    The dispatcher also checks this at delivery time, closing the race where
    a worker claimed a row at exactly the moment a student finished it.
    """
    from App import NotificationOutbox, _norm_title, db

    if not user_id or not title:
        return 0
    title_key = _norm_title(title)
    if not title_key:
        return 0
    try:
        rows = NotificationOutbox.query.filter(
            NotificationOutbox.user_id == user_id,
            NotificationOutbox.kind.in_(_ASSIGNMENT_REMINDER_KINDS),
            NotificationOutbox.state.in_(("pending", "sending")),
        ).all()
        cancelled = 0
        for row in rows:
            if _row_references_title(row, title_key):
                row.state = "cancelled"
                row.claimed_at = None
                row.last_error = "cancelled: assignment completed"
                cancelled += 1
        if cancelled:
            db.session.commit()
        return cancelled
    except Exception as exc:
        db.session.rollback()
        logger.warning("completion cancellation failed for user %s (%s)",
                       user_id, type(exc).__name__)
        return 0


def _timezone_for(user_id: int) -> str:
    """The student's IANA timezone, or "" when none has been recorded.

    It lives on the streak row rather than the user row -- that is where the
    browser's timezone gets captured -- which is why notifications never saw
    it and fell back to a utc_offset_minutes no client ever sets.
    """
    from App import UserStreak

    try:
        row = UserStreak.query.filter_by(user_id=user_id).first()
    except Exception:
        return ""
    return (row.timezone or "") if row else ""


def _preferences_for(user: Any):
    from App import PushSubscription

    facts = _SWEEP_FACTS.get()
    if facts is not None and user.id in facts['preferences']:
        return facts['preferences'][user.id]

    subscribed = False
    try:
        subscribed = (
            PushSubscription.query.filter(PushSubscription.user_id == user.id).count() > 0
        )
    except Exception:
        pass
    return preferences_from_user(
        user, push_subscribed=subscribed, tz_name=_timezone_for(user.id)
    )


def _plan_for(user_id: int, *, strict: bool = False) -> dict | None:
    """Load the active plan; strict callers distinguish failure from absence."""
    from App import db

    try:
        facts = _SWEEP_FACTS.get()
        payload = (facts['plans'].get(user_id) if facts is not None
                   else _plan_payloads_for([user_id]).get(user_id))
        if payload is None:
            return None
        # Decode afresh; callers and progress application never mutate cache.
        data = json.loads(payload[0])
        if not isinstance(data, dict):
            if strict:
                raise ValueError('Invalid saved schedule')
            return None
        try:
            progress = json.loads(payload[1])
        except (TypeError, ValueError):
            if strict:
                raise
            progress = None
        if strict and not isinstance(progress, dict):
            raise ValueError('Invalid schedule progress')
        if isinstance(progress, dict):
            for day in data.get("schedule", []) or []:
                for block in day.get("blocks", []) or []:
                    entry = progress.get(str(block.get('block_id'))) if block.get('block_id') is not None else None
                    if entry is None:
                        entry = progress.get(str(block.get('id')))
                    if entry is True or (isinstance(entry, dict) and entry.get("done")):
                        block["done"] = True
        return data
    except Exception as exc:
        _cache_payload((db.engine, user_id))
        logger.warning("plan load failed for user %s (%s)", user_id, type(exc).__name__)
        try:
            db.session.rollback()
        except Exception:
            pass
        if strict:
            raise
        return None


def _started_block_ids(user_id: int) -> list[str]:
    """Blocks the student has actually opened a session against today."""
    from App import ActiveSession

    facts = _SWEEP_FACTS.get()
    if facts is not None:
        return list(facts['started'].get(user_id, ()))

    try:
        since = utcnow() - timedelta(days=1)
        rows = (
            ActiveSession.query.filter(
                ActiveSession.user_id == user_id,
                ActiveSession.started_at >= since,
            )
            .limit(200)
            .all()
        )
        return [str(r.block_id) for r in rows if r.block_id]
    except Exception:
        return []


def sweep_user(user: Any, now: datetime | None = None) -> int:
    """Raise every event this student's current plan warrants. Returns count."""
    from intelliplan.learning import policy
    if not policy.decision(user, 'notifications')[0]:
        return 0
    now = now or utcnow()
    prefs = _preferences_for(user)
    if not prefs.channels:
        return 0  # nothing enabled — do not build events nobody will read

    plan = _plan_for(user.id)
    if not plan:
        return 0

    events = sources.events_for_plan(
        plan,
        user_id=user.id,
        now=prefs.to_local(now),
        lead_minutes=prefs.lead_minutes,
        started_block_ids=_started_block_ids(user.id),
    )
    if not events:
        return 0
    return get_dispatcher().enqueue_many(events, prefs)


def sweep_all(limit: int = 500, now: datetime | None = None) -> dict[str, int]:
    """Sweep every student who could receive something.

    Filtered in SQL rather than in Python: walking every row and asking
    "do they want notifications?" is a full table scan that grows with
    signups, and the answer is no for most of them.
    """
    from sqlalchemy import func
    from sqlalchemy.orm import load_only
    from App import User, UserStreak, PushSubscription, ActiveSession, db

    now = now or utcnow()
    queued = 0
    swept = 0
    try:
        users = (
            User.query.filter(
                db.or_(
                    User.push_reminders_opt_in.is_(True),
                    User.sms_reminders_opt_in.is_(True),
                    User.email_reminders_opt_in.is_(True),
                )
            )
            .options(load_only(User.id, User.role, User.email, User.phone,
                User.push_reminders_opt_in, User.sms_reminders_opt_in, User.email_reminders_opt_in,
                User.notification_kinds, User.quiet_hours_start, User.quiet_hours_end,
                User.quiet_hours_enabled, User.utc_offset_minutes, User.reminder_lead_minutes,
                User.streak_emails_opt_in))
            .limit(max(1, limit))
            .all()
        )
    except Exception as exc:
        logger.warning("notification sweep query failed: %s", exc)
        return {"users": 0, "queued": 0}

    try:
        ids = [user.id for user in users]
        subscribed = {uid for uid, in db.session.query(PushSubscription.user_id).filter(
            PushSubscription.user_id.in_(ids)).distinct().all()} if ids else set()
        zones = dict(db.session.query(UserStreak.user_id, UserStreak.timezone).filter(
            UserStreak.user_id.in_(ids)).all()) if ids else {}
        preferences = {user.id: preferences_from_user(user, push_subscribed=user.id in subscribed,
            tz_name=zones.get(user.id, '')) for user in users}
        eligible = [uid for uid, prefs in preferences.items() if prefs.channels]
        plans = _plan_payloads_for(eligible)
        started = {}
        if eligible:
            recent = db.session.query(ActiveSession.user_id.label('uid'), ActiveSession.block_id.label('block'),
                func.row_number().over(partition_by=ActiveSession.user_id,
                    order_by=ActiveSession.id.asc()).label('position')).filter(
                ActiveSession.user_id.in_(eligible), ActiveSession.started_at >= now - timedelta(days=1)).subquery()
            for uid, block in db.session.query(recent.c.uid, recent.c.block).filter(recent.c.position <= 200).all():
                if block:
                    started.setdefault(uid, []).append(str(block))
    except Exception as exc:
        db.session.rollback()
        logger.warning('notification sweep snapshot failed (%s)', type(exc).__name__)
        return {'users': 0, 'queued': 0}
    token = _SWEEP_FACTS.set({'preferences': preferences, 'plans': plans, 'started': started})
    try:
        for user in users:
            swept += 1
            try:
                queued += sweep_user(user, now=now)
            except Exception as exc:
                # One student's broken plan must never stop the sweep.
                logger.warning("sweep failed for user %s: %s", user.id, exc)
    finally:
        _SWEEP_FACTS.reset(token)
    return {"users": swept, "queued": queued}


def sweep_streaks(limit: int = 2000, now: datetime | None = None) -> dict[str, int]:
    """Warn students whose streak breaks tonight. See sources.streak_at_risk.

    Separate from sweep_all because its audience is different: a student
    with no reminder opt-in at all still gets this one by email, so the
    opt-in filter that keeps sweep_all cheap would exclude exactly the
    students it exists for. It is bounded the other way instead -- only a
    streak extended in the last couple of days can be at risk tonight.
    """
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    from App import User, UserStreak

    now = now or utcnow()
    floor = (now.date() - timedelta(days=2)).isoformat()
    try:
        rows = (
            UserStreak.query.filter(
                UserStreak.current_streak > 0,
                UserStreak.last_qualifying_local_date >= floor,
            )
            .limit(max(1, limit))
            .all()
        )
    except Exception as exc:
        logger.warning("streak sweep query failed: %s", exc)
        return {"checked": 0, "queued": 0}

    checked = queued = 0
    for streak in rows:
        checked += 1
        try:
            try:
                zone = ZoneInfo(streak.timezone) if streak.timezone else ZoneInfo("UTC")
            except (ZoneInfoNotFoundError, ValueError, OSError):
                zone = ZoneInfo("UTC")
            local_now = now.replace(tzinfo=ZoneInfo("UTC")).astimezone(zone).replace(tzinfo=None)
            try:
                last = date.fromisoformat(str(streak.last_qualifying_local_date or "")[:10])
            except ValueError:
                continue
            event = sources.streak_at_risk(
                streak.user_id, streak.current_streak or 0, last, local_now
            )
            if event is None:
                continue
            user = User.query.get(streak.user_id)
            if user is None:
                continue
            prefs = _preferences_for(user)
            # A student whose own quiet hours have already started gets
            # nothing: the dispatcher would hold it until morning, when the
            # streak it warns about is gone.
            if prefs.quiet_hours.contains(local_now):
                continue
            queued += len(get_dispatcher().enqueue(event, prefs))
        except Exception as exc:
            logger.warning("streak sweep failed for user %s: %s", streak.user_id, exc)
    return {"checked": checked, "queued": queued}


# ── Event hooks called from elsewhere ─────────────────────────────────


def on_session_completed(session_row: Any) -> None:
    from App import User

    user_id = getattr(session_row, "user_id", None)
    if not user_id:
        return
    try:
        user = User.query.get(user_id)
        if user is None:
            return
        event = sources.session_completed_event(
            user_id=user_id,
            session_id=session_row.id,
            title=session_row.title or "Session",
            actual_minutes=session_row.active_minutes,
        )
        get_dispatcher().enqueue(event, _preferences_for(user))
    except Exception as exc:
        logger.warning("session-completed notification failed: %s", exc)


def on_plan_rescheduled(user_id: int, moved_count: int, reason: str) -> None:
    from App import User

    event = sources.reschedule_event(user_id, moved_count, reason, date.today())
    if event is None:
        return
    try:
        user = User.query.get(user_id)
        if user is not None:
            get_dispatcher().enqueue(event, _preferences_for(user))
    except Exception as exc:
        logger.warning("reschedule notification failed: %s", exc)


# ── Routes ────────────────────────────────────────────────────────────


def _supplied_cron_secret() -> str:
    """The credential the caller sent, under whichever name they used."""
    return (
        request.headers.get("X-Cron-Token")
        or request.headers.get("X-Cron-Secret")
        or request.args.get("secret")
        or ""
    )


def _cron_authorised() -> bool:
    """One secret, either header name.

    This endpoint originally read ``X-Cron-Token`` while the endpoints in
    App.py read ``X-Cron-Secret``. Same secret, same purpose, different
    spelling — and getting it wrong returns an auth error, which sends you
    looking at the secret instead of the header. Accept both rather than
    document the difference.
    """
    expected = os.getenv("CRON_SECRET") or os.getenv("CRON_TOKEN") or ""
    if not expected:
        return False
    supplied = _supplied_cron_secret()
    # compare_digest so a wrong secret cannot be recovered by timing the
    # response, the same guard the App.py endpoints use.
    return bool(supplied) and hmac.compare_digest(str(supplied), str(expected))


# ── In-process ticker ─────────────────────────────────────────────────
#
# /cron/notifications below sweeps and flushes, and it works. It was just
# never called. There is no cron entry, no scheduled job, and nothing in
# the Procfile but the web process — so the outbox was only ever swept by
# a manual request, which in practice meant never. Every part of the
# reminder pipeline was correct and the whole thing was inert: preferences
# saved, phone numbers verified, events never raised, nothing delivered.
#
# Rather than make working reminders depend on someone remembering to
# configure a scheduler, the app now drives its own timer. The HTTP
# endpoint stays, so a real external cron can still drive it (and should,
# at scale) — this is the floor, not the ceiling.

#: Seconds between ticks. A reminder is scheduled to the minute, so a
#: minute of granularity is the most precision that can matter.
TICK_SECONDS = int(os.getenv("NOTIFICATIONS_TICK_SECONDS", "60"))

# Four full days gives a student breathing room through a long weekend while
# still making the check-in timely. It is deliberately a product nudge, not
# an email campaign: only an opted-in, currently subscribed push channel is
# eligible below.
INACTIVE_CHECK_IN_AFTER = timedelta(days=4)


def sweep_inactive_check_ins(limit: int = 200, now: datetime | None = None) -> dict[str, int]:
    """Queue one optional push check-in after a verified four-day absence.

    Eligibility is intentionally narrow: student role, a persisted activity
    heartbeat, an active plan, normal notification policy approval, an
    opted-in push subscription, and the student's enabled notification kinds.
    No email or SMS channel is ever constructed here, so reminder consent is
    never repurposed as marketing or outreach consent. The event key includes
    the last active date, yielding exactly one notification per absence.
    """
    from sqlalchemy.orm import load_only
    from intelliplan.learning import policy
    from App import PushSubscription, User, db

    now = now or utcnow()
    cutoff = now - INACTIVE_CHECK_IN_AFTER
    try:
        users = (
            User.query.filter(
                User.role == "student",
                User.last_active_at.isnot(None),
                User.last_active_at <= cutoff,
                User.push_reminders_opt_in.is_(True),
            )
            .options(load_only(
                User.id, User.role, User.last_active_at, User.push_reminders_opt_in,
                User.notification_kinds, User.quiet_hours_start, User.quiet_hours_end,
                User.quiet_hours_enabled, User.utc_offset_minutes, User.reminder_lead_minutes,
            ))
            .order_by(User.last_active_at.asc())
            .limit(max(1, limit))
            .all()
        )
    except Exception as exc:
        logger.warning("inactive check-in query failed: %s", exc)
        return {"checked": 0, "queued": 0}

    checked = queued = 0
    for user in users:
        checked += 1
        try:
            if not policy.decision(user, "notifications")[0]:
                continue
            subscribed = PushSubscription.query.filter_by(user_id=user.id).first() is not None
            prefs = preferences_from_user(user, push_subscribed=subscribed,
                                          tz_name=_timezone_for(user.id))
            if Channel.PUSH not in prefs.channels or EventKind.INACTIVE_CHECK_IN not in prefs.kinds:
                continue
            # A generic "come back" is not useful without something to come
            # back to, and a student who removed their plan should not get it.
            if not _plan_for(user.id):
                continue
            event = sources.inactive_check_in_event(user.id, user.last_active_at)
            # Product-use consent applies to the push channel the student
            # selected, not to email or SMS. ``replace`` retains quiet hours
            # and kind choices while making that channel boundary explicit.
            push_only = replace(prefs, channels=frozenset({Channel.PUSH}))
            queued += len(get_dispatcher().enqueue(event, push_only))
        except Exception as exc:
            logger.warning("inactive check-in sweep failed for user %s: %s", user.id, exc)
    return {"checked": checked, "queued": queued}

#: How long a tick may hold the lease. Comfortably longer than a tick
#: takes, comfortably shorter than the gap between ticks is unimportant —
#: what matters is that a dead holder's lease expires promptly enough that
#: delivery resumes without an operator.
_LEASE_SECONDS = max(TICK_SECONDS * 3, 180)

_ticker_started = False


def _cleanup_expired_cameras():
    from App import db
    from intelliplan.services.camera_pairs import cleanup_camera_pairs
    try:
        return cleanup_camera_pairs()
    except Exception as exc:
        db.session.rollback()
        logger.error('Camera pairing cleanup failed (%s)', type(exc).__name__)
        return None


def _tick_once(app: Any) -> dict | None:
    """One sweep + flush, if this process wins the lease."""
    from App import db
    from intelliplan.notifications.models import register_lease

    CronLease = register_lease(db)
    now = utcnow()
    holder = f"{os.getpid()}"

    # Ensure the row exists. A losing race here raises on the unique/PK
    # constraint, which simply means someone else created it first.
    try:
        if db.session.get(CronLease, "notifications") is None:
            db.session.add(CronLease(name="notifications", holder="",
                                     expires_at=now))
            db.session.commit()
    except Exception:
        db.session.rollback()

    # Atomic acquire: only rows whose lease has already expired match, so
    # exactly one caller can transition it.
    try:
        claimed = (
            db.session.query(CronLease)
            .filter(CronLease.name == "notifications",
                    CronLease.expires_at <= now)
            .update(
                {"holder": holder,
                 "expires_at": now + timedelta(seconds=_LEASE_SECONDS),
                 "last_run_at": now},
                synchronize_session=False,
            )
        )
        db.session.commit()
    except Exception as exc:
        db.session.rollback()
        logger.warning("notification lease acquire failed: %s", exc)
        return None

    if not claimed:
        return None  # another worker owns this tick

    cameras_removed = _cleanup_expired_cameras()
    swept = sweep_all()
    streaks = sweep_streaks()
    check_ins = sweep_inactive_check_ins()
    # Grade Pulse's background pull rides this tick and its lease rather
    # than running a timer of its own: one worker, a few students per tick,
    # and whatever it raises lands in the outbox flushed just below.
    try:
        import grade_pulse_glue

        pulse = grade_pulse_glue.pull_due()
    except Exception as exc:
        logger.warning("grade pulse pull failed: %s", exc)
        pulse = {"pulled": 0}
    delivered = get_dispatcher().flush()
    _shorten_lease(CronLease, holder, now)
    return {"swept": swept, "streaks": streaks, "check_ins": check_ins, "grade_pulse": pulse, "camera_pairs_removed": cameras_removed,
            "delivered": delivered.as_dict()}


def _shorten_lease(CronLease: Any, holder: str, started: datetime) -> None:
    """Let the next tick start one interval after this one, not after the lease.

    The lease is long so a worker that dies mid-tick cannot wedge delivery
    for good. Left to expire on its own, it also spaced every tick
    ``_LEASE_SECONDS`` apart: reminders went out every three minutes, as the
    production send log shows, though the ticker runs every minute.
    """
    from App import db

    try:
        (db.session.query(CronLease)
         .filter(CronLease.name == "notifications", CronLease.holder == holder)
         .update({"expires_at": started + timedelta(seconds=max(1, TICK_SECONDS - 5))},
                 synchronize_session=False))
        db.session.commit()
    except Exception as exc:
        db.session.rollback()
        logger.warning("notification lease release failed: %s", exc)


def start_ticker(app: Any) -> bool:
    """Start the background timer. Safe to call more than once.

    Returns True if this call started it.
    """
    global _ticker_started

    if _ticker_started:
        return False
    if os.getenv("NOTIFICATIONS_INPROCESS_CRON", "1") == "0":
        logger.info("in-process notification ticker disabled by env")
        return False
    # Flask's reloader runs the module twice; only the child serves.
    if app.debug and os.environ.get("WERKZEUG_RUN_MAIN") != "true":
        return False

    import threading

    def _loop() -> None:
        # Stagger the first tick. Every worker booting at once and
        # immediately hitting the database is a thundering herd on the one
        # moment the process is already busiest.
        import random
        time.sleep(random.uniform(5, TICK_SECONDS))
        while True:
            try:
                with app.app_context():
                    result = _tick_once(app)
                if result and (result["delivered"].get("sent")
                               or result["swept"].get("queued")):
                    logger.info("notification tick: %s", result)
            except Exception as exc:
                # This thread must outlive every possible failure. If it
                # dies, reminders stop and nothing says so.
                logger.warning("notification tick failed: %s", exc)
            time.sleep(TICK_SECONDS)

    threading.Thread(target=_loop, name="ip-notifications",
                     daemon=True).start()
    _ticker_started = True
    logger.info("in-process notification ticker started (every %ss)", TICK_SECONDS)
    return True


@notifications_bp.route("/cron/notifications", methods=["GET", "POST"])
def cron_notifications():
    """Sweep for new events, then deliver what is due.

    Both halves in one endpoint so a single cron entry keeps the whole
    thing moving. Safe to call more often than needed: the sweep dedupes
    and the flush claims.
    """
    if not _cron_authorised():
        # JSON, not abort(403). This is a machine endpoint: abort renders the
        # site's HTML error page, so a scheduler's log filled up with a
        # stylesheet and the reason was nowhere in it.
        if not os.getenv("CRON_SECRET") and not os.getenv("CRON_TOKEN"):
            return jsonify({
                "status": "error",
                "message": "cron not configured: CRON_SECRET is unset on the server.",
            }), 503
        if not _supplied_cron_secret():
            return jsonify({
                "status": "error",
                "message": "unauthorized: no cron secret was sent. Set X-Cron-Token "
                           "(or X-Cron-Secret). In PowerShell the variable is "
                           "$env:CRON_SECRET, not $CRON_SECRET.",
            }), 401
        return jsonify({
            "status": "error",
            "message": "unauthorized: that cron secret does not match.",
        }), 401
    cameras_removed = _cleanup_expired_cameras()
    swept = sweep_all()
    streaks = sweep_streaks()
    check_ins = sweep_inactive_check_ins()
    delivered = get_dispatcher().flush()
    return jsonify({"status": "ok", "swept": swept, "streaks": streaks, "check_ins": check_ins, "camera_pairs_removed": cameras_removed,
                    "delivered": delivered.as_dict()})


@notifications_bp.route("/api/notifications/preferences", methods=["GET", "POST"])
def notification_preferences():
    from App import db

    if not current_user.is_authenticated:
        return jsonify({"error": "login required"}), 401

    if request.method == "POST":
        body = request.get_json(silent=True) or {}
        _apply_preferences(current_user, body)
        try:
            db.session.commit()
        except Exception as exc:
            db.session.rollback()
            logger.warning("preference save failed: %s", exc)
            return jsonify({"error": "Could not save preferences."}), 500

    prefs = _preferences_for(current_user)
    return jsonify(
        {
            "channels": sorted(c.value for c in prefs.channels),
            "kinds": sorted(k.value for k in prefs.kinds),
            "lead_minutes": prefs.lead_minutes,
            "utc_offset_minutes": prefs.utc_offset_minutes,
            "quiet_hours": {
                "enabled": prefs.quiet_hours.enabled,
                "start": prefs.quiet_hours.start_hour,
                "end": prefs.quiet_hours.end_hour,
            },
            "all_kinds": [k.value for k in EventKind],
            # Marketing consent rides along on this endpoint for the settings
            # page's convenience, but it is NOT a notification channel and is
            # never derived from `channels`. See _apply_preferences.
            "marketing_emails_opt_in": bool(
                getattr(current_user, "marketing_emails_opt_in", False)
                and getattr(current_user, "marketing_consent_version", None)
                == "weekly_v1"
            ),
        }
    )


def _apply_preferences(user: Any, body: dict) -> None:
    """Write validated preference fields. Unknown keys are ignored."""
    channels = body.get("channels")
    if isinstance(channels, list):
        wanted = {str(c).lower() for c in channels}
        user.push_reminders_opt_in = "push" in wanted
        user.sms_reminders_opt_in = "sms" in wanted
        # "email" here is the transactional deadline reminder the student
        # asked for. It is deliberately not read as marketing consent — see
        # the comment on User.marketing_emails_opt_in. The marketing flag is
        # only ever set from its own explicit key below.
        user.email_reminders_opt_in = "email" in wanted

    if "marketing_emails_opt_in" in body:
        from datetime import datetime

        wants_marketing = bool(body["marketing_emails_opt_in"])
        if wants_marketing and (
            not getattr(user, "marketing_emails_opt_in", False)
            or getattr(user, "marketing_consent_version", None) != "weekly_v1"
        ):
            # Stamp the date only on the off→on edge. Re-saving the settings
            # page must not keep moving the consent date forward: the whole
            # value of the timestamp is that it records when they actually
            # agreed, and a date that drifts evidences nothing.
            user.marketing_opt_in_at = datetime.utcnow()
            user.marketing_consent_version = "weekly_v1"
            # Clear any suppression for this address. Without this the
            # toggle silently does nothing for anyone who ever clicked
            # unsubscribe — the flag would flip on and the gate would keep
            # refusing. A signed-in person asking for the mail again is
            # stronger, fresher evidence than the old unsubscribe.
            _clear_suppression(getattr(user, "email", None))
        user.marketing_emails_opt_in = wants_marketing
        # Turning it off leaves marketing_opt_in_at alone on purpose. It is
        # the record of a consent that did happen; erasing it destroys the
        # evidence trail for the period when mail was legitimately sent.

    kinds = body.get("kinds")
    if isinstance(kinds, list):
        valid = []
        for k in kinds:
            try:
                valid.append(EventKind(str(k)).value)
            except ValueError:
                continue
        user.notification_kinds = ",".join(valid)

    for field, attr, lo, hi in (
        ("lead_minutes", "reminder_lead_minutes", 5, 24 * 60),
        ("utc_offset_minutes", "utc_offset_minutes", -12 * 60, 14 * 60),
    ):
        if field in body:
            try:
                setattr(user, attr, max(lo, min(hi, int(body[field]))))
            except (TypeError, ValueError):
                pass

    quiet = body.get("quiet_hours")
    if isinstance(quiet, dict):
        if "enabled" in quiet:
            user.quiet_hours_enabled = bool(quiet["enabled"])
        for key, attr in (("start", "quiet_hours_start"), ("end", "quiet_hours_end")):
            if key in quiet:
                try:
                    hour = int(quiet[key])
                except (TypeError, ValueError):
                    continue
                if 0 <= hour <= 23:
                    setattr(user, attr, hour)


@notifications_bp.route("/api/notifications/recent", methods=["GET"])
def recent_notifications():
    if not current_user.is_authenticated:
        return jsonify({"error": "login required"}), 401
    dispatcher = get_dispatcher()
    return jsonify(
        {
            "pending": dispatcher.pending_count(current_user.id),
            "recent": [r.to_dict() for r in dispatcher.recent(current_user.id, 20)],
        }
    )


#: How far back the desktop feed looks. Long enough to cover a laptop that
#: slept through a tick, short enough that waking it does not replay the day.
DESKTOP_FEED_WINDOW = timedelta(minutes=30)
DESKTOP_FEED_LIMIT = 20


@notifications_bp.route("/api/notifications/desktop-feed", methods=["GET"])
def desktop_feed():
    """Reminders that have come due, for the desktop app to show itself.

    The desktop build cannot hold a Web Push subscription, so a push row
    queued for one of its users has nowhere to go and dies with "no active
    push subscriptions". The reminder was still due. This hands the app the
    same rows so it can raise them as operating-system notifications.

    Keyed on when a row was scheduled, not on whether delivery succeeded:
    a row held back by quiet hours stays out until its time comes, and one
    the dispatcher cancelled as stale is never shown.
    """
    if not current_user.is_authenticated:
        return jsonify({"error": "login required"}), 401

    from App import NotificationOutbox, _touch_desktop_install

    now = utcnow()
    install_id = request.args.get("install")
    if install_id:
        _touch_desktop_install(current_user.id, install_id, now)
    rows = (
        NotificationOutbox.query.filter(
            NotificationOutbox.user_id == current_user.id,
            NotificationOutbox.channel == Channel.PUSH.value,
            NotificationOutbox.state != "cancelled",
            NotificationOutbox.scheduled_for <= now,
            NotificationOutbox.scheduled_for >= now - DESKTOP_FEED_WINDOW,
        )
        .order_by(NotificationOutbox.scheduled_for.asc())
        .limit(DESKTOP_FEED_LIMIT)
        .all()
    )
    return jsonify({
        "status": "ok",
        "notifications": [
            {"id": r.id, "kind": r.kind, "title": r.title or "IntelliPlan",
             "body": r.body or "", "url": r.url or "/"}
            for r in rows
            if not (r.expires_at and r.expires_at <= now)
        ],
    })


@notifications_bp.route("/api/notifications/test", methods=["POST"])
def send_test_notification():
    """Queue a real message through the real pipeline.

    Deliberately not a shortcut that calls the provider directly: a test
    button that bypasses the queue proves the provider works and nothing
    else, which is exactly the part that was never broken.
    """
    if not current_user.is_authenticated:
        return jsonify({"error": "login required"}), 401

    from intelliplan.notifications.events import NotificationEvent

    prefs = _preferences_for(current_user)
    if not prefs.channels:
        return jsonify({"error": "Turn on at least one channel first."}), 400

    event = NotificationEvent(
        kind=EventKind.SESSION_UPCOMING,
        user_id=current_user.id,
        dedupe_key=f"test:{utcnow().isoformat(timespec='seconds')}",
        context={"title": "Test notification", "minutes_until": 0, "planned_minutes": 25},
        url="/active",
    )
    dispatcher = get_dispatcher()
    rows = dispatcher.enqueue(event, prefs)
    result = dispatcher.flush(limit=10)
    return jsonify(
        {
            "status": "ok",
            "queued": [r.channel for r in rows],
            "delivered": result.as_dict(),
        }
    )


def _clear_suppression(address: str | None) -> None:
    """Remove an address from the marketing suppression list.

    Only ever called for a signed-in user re-enabling marketing on their own
    settings page. There is no other route back off the suppression list,
    which is deliberate: it must not be possible to un-suppress someone
    without them asking, in their own account.
    """
    if not address:
        return
    from App import EmailSuppression, db

    try:
        rows = EmailSuppression.query.filter_by(email=address.strip().lower()).all()
        for row in rows:
            db.session.delete(row)
    except Exception as exc:
        logger.warning("could not clear suppression for %s: %s", address, exc)
