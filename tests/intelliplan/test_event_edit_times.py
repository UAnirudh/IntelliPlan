from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest

from intelliplan.services.event_edit_times import new_series_times, unique_local_instant, validate_dates, validate_times


def test_wall_time_resolves_to_utc_without_guessing():
    zone = ZoneInfo('America/Los_Angeles')
    assert unique_local_instant(datetime(2026, 12, 2, 14), zone) == datetime(2026, 12, 2, 22, tzinfo=timezone.utc)
    with pytest.raises(ValueError):
        unique_local_instant(datetime(2026, 3, 8, 2, 30), zone)
    with pytest.raises(ValueError):
        unique_local_instant(datetime(2026, 11, 1, 1, 30), zone)
    with pytest.raises(ValueError):
        unique_local_instant(datetime(2026, 12, 2, 14, tzinfo=timezone.utc), zone)
    with pytest.raises(ValueError):
        unique_local_instant(datetime(2026, 12, 2, 14), None)


def test_non_hour_clock_change_is_not_guessed():
    zone = ZoneInfo('Australia/Lord_Howe')
    with pytest.raises(ValueError):
        unique_local_instant(datetime(2026, 4, 5, 1, 45), zone)


def test_series_time_uses_series_zone_and_preserves_original_start_day():
    start = datetime(2026, 12, 3, 1, tzinfo=timezone.utc)
    zone = ZoneInfo('America/Los_Angeles')
    assert new_series_times(start, zone, '10:30', 45) == (
        datetime(2026, 12, 2, 18, 30, tzinfo=timezone.utc),
        datetime(2026, 12, 2, 19, 15, tzinfo=timezone.utc))
    assert new_series_times(start, zone, '23:30', 90) == (
        datetime(2026, 12, 3, 7, 30, tzinfo=timezone.utc),
        datetime(2026, 12, 3, 9, tzinfo=timezone.utc))


@pytest.mark.parametrize('start,wall,minutes', [
    (datetime(2026, 3, 8, 9, tzinfo=timezone.utc), '02:30', 30),
    (datetime(2026, 11, 1, 7, tzinfo=timezone.utc), '01:30', 30),
    (datetime(2026, 11, 1, 7, tzinfo=timezone.utc), '00:30', 60),
    (datetime(2026, 12, 2, 9, tzinfo=timezone.utc), '12:00', True),
    (datetime(2026, 12, 2, 9, tzinfo=timezone.utc), '25:00', 30),
])
def test_series_time_rejects_ambiguous_invalid_or_nonexistent_times(start, wall, minutes):
    with pytest.raises(ValueError):
        new_series_times(start, ZoneInfo('America/Los_Angeles'), wall, minutes)


def test_selected_times_become_utc_instants():
    start, end = validate_times("2026-12-02T14:00:00-08:00", "2026-12-02T15:00:00-08:00", "America/Los_Angeles")
    assert start == datetime(2026, 12, 2, 22, tzinfo=timezone.utc)
    assert end == datetime(2026, 12, 2, 23, tzinfo=timezone.utc)


def test_fall_fold_accepts_each_explicit_offset():
    start, end = validate_times("2026-11-01T01:30:00-07:00", "2026-11-01T01:30:00-08:00", "America/Los_Angeles")
    assert (end - start).total_seconds() == 3600


@pytest.mark.parametrize("start,end,zone", [
    ("2026-03-08T02:30:00-08:00", "2026-03-08T04:00:00-07:00", "America/Los_Angeles"),
    ("2026-12-02T14:00:00-07:00", "2026-12-02T15:00:00-08:00", "America/Los_Angeles"),
    ("2026-12-02T14:00:00", "2026-12-02T15:00:00-08:00", "America/Los_Angeles"),
    ("2026-12-02T15:00:00-08:00", "2026-12-02T14:00:00-08:00", "America/Los_Angeles"),
    ("2026-12-02T14:00:00-08:00", "2026-12-02T15:00:00-08:00", "No/Such_Zone"),
])
def test_reject_invalid_or_ambiguous_inputs(start, end, zone):
    with pytest.raises(ValueError):
        validate_times(start, end, zone)


def test_all_day_dates_use_an_exclusive_end():
    assert (validate_dates("2026-12-02", "2026-12-03")[1] - validate_dates("2026-12-02", "2026-12-03")[0]).days == 1
    for start, end in [("2026-12-02", "2026-12-02"), ("2026-12-03", "2026-12-02"), ("20261202", "20261203")]:
        with pytest.raises(ValueError):
            validate_dates(start, end)
