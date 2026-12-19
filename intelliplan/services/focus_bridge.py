"""Pure focus decisions for the desktop/browser relay. No browser or account access."""

from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from .event_edit_times import local_instants
from .focus_shield import MAX_BLOCKLIST, normalize_domain


CAPABILITIES = {"warn": "navigation_warn", "block": "navigation_block", "close_tab": "tab_close_automatic"}


def _utc(value):
    if not isinstance(value, datetime) or value.utcoffset() is None:
        raise ValueError("An aware timestamp is required")
    return value.astimezone(timezone.utc)


def active_window(now, timezone_name, weekdays, start, end):
    """Return UTC boundaries of the current occurrence, including overnight windows."""
    utc_now = _utc(now)
    if any(type(m) is not int or not 0 <= m < 1440 for m in (start, end)):
        raise ValueError("Invalid minute")
    if not isinstance(weekdays, tuple) or any(type(d) is not int or not 0 <= d <= 6 for d in weekdays):
        raise ValueError("Invalid weekday")
    if start == end:
        return None
    zone = ZoneInfo(timezone_name)
    today = now.astimezone(zone).date()
    for day in (today, today - timedelta(days=1)):
        if day.weekday() not in weekdays:
            continue
        begin = _boundary(day, start, zone)
        finish = _boundary(day + timedelta(days=int(end < start)), end, zone, end=True)
        if begin <= utc_now < finish:
            return (begin, finish)
    return None


def _boundary(day, minute, zone, *, end=False):
    local = datetime.combine(day, time.min) + timedelta(minutes=minute)
    for _ in range(1441):
        instants = local_instants(local, zone)
        if instants:
            return max(instants) if end else min(instants)
        local += timedelta(minutes=1)
    raise ValueError("No valid instant found")


@dataclass(frozen=True)
class ActivePolicy:
    mode: str
    targets: tuple[str, ...]
    policy_ref: str
    occurrence_ref: str
    session_ref: str | None = None
    consent_ref: str | None = None
    allows: tuple[str, ...] = ()
    exceptions: tuple[tuple[str, datetime], ...] = ()
    until: datetime | None = None


def _domains(values):
    # Unlike user input in Focus Shield, wire values must already be canonical.
    result = set()
    for host in values:
        if not isinstance(host, str) or normalize_domain(host) != host:
            raise ValueError("Invalid focus hostname")
        result.add(host)
        if len(result) > MAX_BLOCKLIST:
            raise ValueError("Too many focus hostnames")
    return sorted(result)


def _stamp(value):
    return _utc(value).isoformat().replace("+00:00", "Z")


def clear(base, reason):
    return dict(base, intent="clear", reason=reason, targetDomains=[], allowDomains=[])


def focus_snapshot(pair_id, revision, now, session_policy, recurring_policy, capabilities,
                   approved_consent=None, *, next_change=None):
    """Compose a relay decision from authorized, currently active policy records.

    The caller supplies the pair-scoped consent for this exact policy revision
    and the next scheduled activation, even when it is currently inactive.
    """
    if not isinstance(pair_id, str) or not pair_id or type(revision) is not int or not 0 < revision < 2**53:
        raise ValueError("Invalid pairing or revision")
    base = dict(version=1, type="focus.snapshot", pairId=pair_id, revision=revision)
    now = _utc(now)
    policies = [p for p in (session_policy, recurring_policy) if p is not None]
    if not policies:
        return clear(base, "disabled")
    try:
        if session_policy is not None and not session_policy.session_ref:
            return clear(base, "unavailable")
        if recurring_policy is not None and recurring_policy.session_ref is not None:
            return clear(base, "unavailable")
        chosen = policies[0]
        if not chosen.targets or not chosen.policy_ref or not chosen.occurrence_ref:
            return clear(base, "unavailable")
        if chosen.mode not in CAPABILITIES:
            return clear(base, "unsupported_mode")
        return _apply(base, now, policies, capabilities, approved_consent, next_change)
    except (ValueError, TypeError):
        # Never drop a malformed exception and silently widen enforcement.
        return clear(base, "unavailable")


def _apply(base, now, policies, capabilities, approved_consent, next_change):
    chosen = policies[0]

    if CAPABILITIES[chosen.mode] not in capabilities:
        return clear(base, "unsupported_mode")

    if chosen.mode == "close_tab" and (not chosen.consent_ref or chosen.consent_ref != approved_consent):
        return clear(base, "consent_required")

    lease_end = now + timedelta(seconds=90)
    if next_change is not None:
        lease_end = min(lease_end, _utc(next_change))
    allows = []

    for p in policies:
        allows.extend(p.allows)
        if p.until is not None:
            lease_end = min(lease_end, _utc(p.until))

        for host, expiry in p.exceptions:
            expiry = _utc(expiry)
            if expiry > now:
                allows.append(host)
                lease_end = min(lease_end, expiry)

    if lease_end <= now:
        return clear(base, "unavailable")
    session = chosen.session_ref is not None

    result = dict(
        base,
        intent="apply",
        mode=chosen.mode,
        reason="running" if session else "scheduled",
        scope="session" if session else "always_on",
        sessionRef=chosen.session_ref,
        policyRef=chosen.policy_ref,
        occurrenceRef=chosen.occurrence_ref,
        issuedAt=_stamp(now),
        leaseExpiresAt=_stamp(lease_end),
        targetDomains=_domains(chosen.targets),
        allowDomains=_domains(allows)
    )

    if chosen.mode == "close_tab":
        result["consentRef"] = chosen.consent_ref

    return result
