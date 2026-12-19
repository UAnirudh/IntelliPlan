import pytest
from datetime import datetime, timedelta, timezone
from intelliplan.services.focus_bridge import ActivePolicy, active_window, focus_snapshot


@pytest.mark.parametrize("timezone_name, weekday, start, end, begin_utc, finish_utc", [
    ("UTC", 0, 600, 660, "2026-03-09T10:00:00+00:00", "2026-03-09T11:00:00+00:00"),
    ("UTC", 6, 1380, 60, "2026-03-08T23:00:00+00:00", "2026-03-09T01:00:00+00:00"),
    ("America/New_York", 6, 150, 240, "2026-03-08T07:00:00+00:00", "2026-03-08T08:00:00+00:00"),
    ("America/New_York", 6, 75, 105, "2026-11-01T05:15:00+00:00", "2026-11-01T06:45:00+00:00"),
])
def test_active_window(timezone_name, weekday, start, end, begin_utc, finish_utc):
    begin = datetime.fromisoformat(begin_utc)
    finish = datetime.fromisoformat(finish_utc)

    assert active_window(begin, timezone_name, (weekday,), start, end) == (begin, finish)
    assert active_window(finish - timedelta(seconds=1), timezone_name, (weekday,), start, end) == (begin, finish)
    assert active_window(finish, timezone_name, (weekday,), start, end) is None


def test_session_policy_with_recurring_exceptions():
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    expiry = now + timedelta(seconds=30)

    session_policy = ActivePolicy(
        mode="warn",
        targets=("games.example",),
        policy_ref="p1",
        occurrence_ref="o1",
        allows=("class.games.example",),
        session_ref="session"
    )

    recurring_policy = ActivePolicy(
        mode="block",
        targets=("other.example",),
        policy_ref="p2",
        occurrence_ref="o2",
        exceptions=(("lab.games.example", expiry),)
    )

    capabilities = {"navigation_warn"}

    result = focus_snapshot(
        pair_id="pair_123",
        revision=1,
        now=now,
        session_policy=session_policy,
        recurring_policy=recurring_policy,
        capabilities=capabilities,
        approved_consent=None
    )

    assert result["intent"] == "apply"
    assert result["mode"] == "warn"
    assert result["targetDomains"] == ["games.example"]
    assert result["allowDomains"] == ["class.games.example", "lab.games.example"]
    assert result["leaseExpiresAt"] == "2026-01-01T00:00:30Z"


@pytest.mark.parametrize("consent", [None, "wrong_ref"])
def test_recurring_policy_consent_logic(consent):
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)

    recurring_policy = ActivePolicy(
        mode="close_tab",
        targets=("tab.example",),
        policy_ref="p3",
        occurrence_ref="o3",
        consent_ref="approved",
    )

    result_fail = focus_snapshot(
        pair_id="pair_456",
        revision=1,
        now=now,
        session_policy=None,
        recurring_policy=recurring_policy,
        capabilities={"tab_close_automatic"},
        approved_consent=consent
    )
    assert result_fail["intent"] == "clear"
    assert result_fail["reason"] == "consent_required"

    result_pass = focus_snapshot(
        pair_id="pair_456",
        revision=1,
        now=now,
        session_policy=None,
        recurring_policy=recurring_policy,
        capabilities={"tab_close_automatic"},
        approved_consent="approved"
    )
    assert result_pass["consentRef"] == "approved"
    assert result_pass["leaseExpiresAt"] == "2026-01-01T00:01:30Z"


def test_unsupported_mode():
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)

    policy = ActivePolicy(
        mode="invalid_mode",
        targets=("test.com",),
        policy_ref="p4",
        occurrence_ref="o4"
    )

    result = focus_snapshot(
        pair_id="pair_789",
        revision=1,
        now=now,
        session_policy=None,
        recurring_policy=policy,
        capabilities=set(),
        approved_consent=None
    )

    assert result["intent"] == "clear"
    assert result["reason"] == "unsupported_mode"


@pytest.mark.parametrize("host", ["https://games.example", "*.example", "games.example/path",
                                   "intelliplan.tech", "login.intelliplan.tech", "bad"])
def test_invalid_exception_never_widens_policy(host):
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    policy = ActivePolicy("block", ("games.example",), "p", "o", allows=(host,))
    result = focus_snapshot("pair", 1, now, None, policy, {"navigation_block"})
    assert result == dict(version=1, type="focus.snapshot", pairId="pair", revision=1,
                          intent="clear", reason="unavailable", targetDomains=[], allowDomains=[])


def test_boundary_and_lease_expiry():
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    end = now + timedelta(seconds=15)
    policy = ActivePolicy("warn", ("games.example",), "p", "o", until=end)
    args = (None, policy, {"navigation_warn"})
    assert focus_snapshot("pair", 1, now, *args)["leaseExpiresAt"] == "2026-01-01T00:00:15Z"
    result = focus_snapshot("pair", 2, now, *args, next_change=now + timedelta(seconds=5))
    assert result["leaseExpiresAt"] == "2026-01-01T00:00:05Z"
    assert focus_snapshot("pair", 3, end, *args)["intent"] == "clear"
    assert focus_snapshot("pair", 4, now, None, policy, set())["reason"] == "unsupported_mode"


def test_overflow_and_missing_identity_clear():
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    policy = ActivePolicy("warn", ("games.example",), "p", "o",
                          allows=tuple(f"school{i}.example" for i in range(61)))
    assert focus_snapshot("pair", 1, now, None, policy, {"navigation_warn"})["intent"] == "clear"
    invalid = ActivePolicy("warn", ("games.example",), "p", "o")
    assert focus_snapshot("pair", 2, now, invalid, None, {"navigation_warn"})["intent"] == "clear"


def test_empty_and_invalid_windows():
    now = datetime(2026, 11, 1, 6, tzinfo=timezone.utc)
    assert active_window(now, "America/New_York", (6,), 75, 75) is None
    for weekdays, start in [((True,), 0), ((7,), 0), ((6,), -1), ((6,), 1440)]:
        with pytest.raises(ValueError):
            active_window(now, "UTC", weekdays, start, 80)
