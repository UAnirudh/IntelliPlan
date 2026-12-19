"""Unit tests for the personalized scheduling engine.

The engine is deliberately free of Flask/DB imports, so these run standalone:
    pytest tests/test_scheduler_engine.py
"""

from datetime import date, datetime

import pytest

from scheduler_engine import (
    DEFAULT_STAMINA_MINUTES,
    MIN_SAMPLES_FOR_SIGNAL,
    SLOT_WINDOWS,
    StudyDNA,
    Window,
    build_study_dna,
    describe_week,
    parse_commitments,
    place_day_blocks,
    strip_auto_breaks,
    summarize_progress,
    windows_for_date,
    long_break_after_for,
    slot_for_hour,
)

MONDAY = date(2026, 7, 27)  # a Monday
SATURDAY = date(2026, 8, 1)


# ── parse_commitments ─────────────────────────────────────────────


def test_parses_the_placeholder_example_from_settings():
    busy = parse_commitments("soccer Mon/Wed 4–6 pm, piano Fri 5 pm")
    assert busy["Mon"] == [(16 * 60, 18 * 60)]
    assert busy["Wed"] == [(16 * 60, 18 * 60)]
    assert busy["Fri"] == [(17 * 60, 18 * 60)]  # single time → 1 hour


def test_trailing_meridiem_applies_to_both_ends_of_a_range():
    assert parse_commitments("band Tue 4-6 pm")["Tue"] == [(16 * 60, 18 * 60)]


def test_meridiem_does_not_invert_a_range_that_crosses_noon():
    # "11–1 pm" must be 11 AM to 1 PM, not 11 PM to 1 PM.
    assert parse_commitments("lab Thu 11–1 pm")["Thu"] == [(11 * 60, 13 * 60)]


def test_bare_hours_are_read_as_afternoon_for_a_student():
    assert parse_commitments("practice Mon 4-6")["Mon"] == [(16 * 60, 18 * 60)]


def test_full_day_names_and_and_separator():
    busy = parse_commitments("debate Monday and Thursday 3-5 pm")
    assert busy["Mon"] == busy["Thu"] == [(15 * 60, 17 * 60)]


@pytest.mark.parametrize("text", ["", None, "just some free text", "12345"])
def test_unparseable_commitments_yield_empty_dict(text):
    assert parse_commitments(text) == {}


# ── windows_for_date ──────────────────────────────────────────────


def test_windows_follow_recorded_availability_not_preferred_time():
    avail = {"Mon": ["morning"]}
    windows = windows_for_date(
        MONDAY, avail, preferred_time="evening", now=datetime(2026, 7, 20, 8, 0)
    )
    assert len(windows) == 1
    assert windows[0].start.hour == SLOT_WINDOWS["morning"][0]
    assert windows[0].end.hour == SLOT_WINDOWS["morning"][1]


def test_falls_back_to_preferred_time_when_day_has_no_availability():
    windows = windows_for_date(
        SATURDAY, {"Mon": ["morning"]}, preferred_time="afternoon",
        now=datetime(2026, 7, 20, 8, 0),
    )
    assert windows[0].start.hour == SLOT_WINDOWS["afternoon"][0]


def test_full_day_name_keys_are_accepted():
    windows = windows_for_date(
        MONDAY, {"Monday": ["morning"]}, now=datetime(2026, 7, 20, 8, 0)
    )
    assert windows[0].start.hour == 6


def test_explicit_clock_range_is_used_instead_of_a_broad_slot():
    windows = windows_for_date(
        MONDAY,
        {"Mon": {"start": "16:30", "end": "20:15"}},
        preferred_time="morning",
        now=datetime(2026, 7, 20, 8, 0),
    )
    assert len(windows) == 1
    assert (windows[0].start.hour, windows[0].start.minute) == (16, 30)
    assert (windows[0].end.hour, windows[0].end.minute) == (20, 15)


def test_invalid_clock_range_falls_back_to_the_preferred_slot():
    windows = windows_for_date(
        MONDAY,
        {"Mon": {"start": "20:00", "end": "16:00"}},
        preferred_time="afternoon",
        now=datetime(2026, 7, 20, 8, 0),
    )
    assert (windows[0].start.hour, windows[0].end.hour) == (12, 17)


def test_commitments_carve_a_hole_in_the_free_window():
    windows = windows_for_date(
        MONDAY, {"Mon": ["evening"]}, commitments="soccer Mon 6-7 pm",
        now=datetime(2026, 7, 20, 8, 0),
    )
    # Evening is 17–22; soccer 18–19 splits it into 17–18 and 19–22.
    assert [(w.start.hour, w.end.hour) for w in windows] == [(17, 18), (19, 22)]


def test_adjacent_slots_merge_into_one_window():
    windows = windows_for_date(
        MONDAY, {"Mon": ["afternoon", "evening"]}, now=datetime(2026, 7, 20, 8, 0)
    )
    assert len(windows) == 1
    assert (windows[0].start.hour, windows[0].end.hour) == (12, 22)


def test_today_is_trimmed_to_start_after_now():
    now = datetime(2026, 7, 27, 19, 12)
    windows = windows_for_date(MONDAY, {"Mon": ["evening"]}, now=now)
    assert windows[0].start >= now
    assert windows[0].start.hour == 19


def test_slivers_below_the_minimum_are_dropped():
    now = datetime(2026, 7, 27, 21, 50)  # 10 minutes left of the evening slot
    assert windows_for_date(MONDAY, {"Mon": ["evening"]}, now=now) == []


# ── build_study_dna ───────────────────────────────────────────────


def _row(est=60, act=60, course="Math", day="Mon", slot="evening"):
    return {
        "estimated_time": est, "actual_time": act, "course": course,
        "day_of_week": day, "time_of_day": slot,
    }


def test_no_history_produces_no_signal():
    dna = build_study_dna([])
    assert not dna.has_signal
    assert dna.to_prompt() == ""
    assert dna.stamina_minutes == DEFAULT_STAMINA_MINUTES


def test_a_single_row_is_not_enough_to_act_on():
    assert not build_study_dna([_row()]).has_signal


def test_detects_a_student_who_underestimates():
    dna = build_study_dna([_row(est=60, act=90) for _ in range(6)])
    assert dna.estimation_ratio == pytest.approx(1.5)
    assert dna.adjust_estimate(60) == 90
    assert "50% longer than" in dna.to_prompt()


def test_per_course_bias_overrides_the_global_ratio():
    rows = [_row(est=60, act=60, course="Art") for _ in range(6)]
    rows += [_row(est=60, act=120, course="Physics") for _ in range(3)]
    dna = build_study_dna(rows)
    assert dna.adjust_estimate(60, "Physics") == 120
    assert dna.adjust_estimate(60, "Art") == 60


def test_absurd_ratios_are_discarded_as_bad_data():
    # A 60-minute estimate "actually" taking 1 minute is a mis-click.
    rows = [_row(est=60, act=1) for _ in range(6)]
    assert build_study_dna(rows).estimation_ratio is None


def test_best_slot_is_where_the_student_actually_finishes_work():
    rows = [_row(slot="morning") for _ in range(8)] + [_row(slot="evening")]
    assert build_study_dna(rows).best_slot == "morning"


def test_stamina_tracks_the_median_finished_block():
    dna = build_study_dna([_row(est=60, act=30) for _ in range(6)])
    assert dna.stamina_minutes == 30


def test_stamina_is_clamped_to_a_sane_range():
    dna = build_study_dna([_row(est=200, act=400) for _ in range(6)])
    assert dna.stamina_minutes == 90


def test_low_adherence_asks_for_a_lighter_plan():
    dna = build_study_dna(
        [_row() for _ in range(6)], progress_records=[{"total": 20, "done": 4}]
    )
    assert dna.adherence == 0.2
    assert "plan fewer, shorter blocks" in dna.to_prompt()


def test_high_adherence_unlocks_an_ambitious_plan():
    dna = build_study_dna(
        [_row() for _ in range(6)], progress_records=[{"total": 20, "done": 19}]
    )
    assert "full, ambitious plan" in dna.to_prompt()


def test_adjust_estimate_is_identity_without_signal():
    assert StudyDNA().adjust_estimate(75) == 75


# ── summarize_progress ────────────────────────────────────────────


def test_summarize_progress_handles_the_current_client_shape():
    assert summarize_progress({"d1-b1": {"done": True}, "d1-b2": {"done": False}}) == {
        "total": 2, "done": 1,
    }


def test_summarize_progress_handles_legacy_bare_booleans():
    assert summarize_progress({"a": True, "b": False}) == {"total": 2, "done": 1}


def test_summarize_progress_accepts_a_json_string():
    assert summarize_progress('{"a": {"done": true}}') == {"total": 1, "done": 1}


@pytest.mark.parametrize("bad", ["not json", None, 42, []])
def test_summarize_progress_never_raises_on_garbage(bad):
    assert summarize_progress(bad) == {"total": 0, "done": 0}


# ── place_day_blocks ──────────────────────────────────────────────


def _window(h1, h2, day=MONDAY):
    return Window(
        start=datetime.combine(day, datetime.min.time()).replace(hour=h1),
        end=datetime.combine(day, datetime.min.time()).replace(hour=h2),
    )


def _block(title="Essay", minutes=45, difficulty="Medium", is_break=False):
    return {
        "assignment": title, "course": "English", "duration_minutes": minutes,
        "difficulty": difficulty, "is_break": is_break,
    }


def test_blocks_land_inside_the_given_window():
    placed, overflow = place_day_blocks([_block(), _block()], [_window(17, 22)])
    assert not overflow
    for b in placed:
        start = datetime.fromisoformat(b["start_iso"])
        end = datetime.fromisoformat(b["end_iso"])
        assert start.hour >= 17 and end.hour <= 22


def test_blocks_never_overlap_each_other():
    placed, _ = place_day_blocks([_block() for _ in range(3)], [_window(17, 22)])
    for prev, cur in zip(placed, placed[1:]):
        assert datetime.fromisoformat(prev["end_iso"]) <= datetime.fromisoformat(cur["start_iso"])


def test_work_that_does_not_fit_overflows_instead_of_running_past_midnight():
    # One 45-minute window cannot hold three 45-minute blocks.
    placed, overflow = place_day_blocks([_block() for _ in range(3)], [_window(21, 22)])
    assert len(placed) == 1
    assert len(overflow) == 2


def test_blocks_hop_to_the_next_window_when_the_first_fills_up():
    placed, overflow = place_day_blocks(
        [_block(minutes=50) for _ in range(2)], [_window(7, 8), _window(17, 22)]
    )
    assert not overflow
    assert datetime.fromisoformat(placed[0]["start_iso"]).hour == 7
    assert datetime.fromisoformat(placed[1]["start_iso"]).hour == 17


def test_a_later_block_backfills_room_left_in_an_earlier_window():
    # Placement used to walk windows one way only: once a block was too big for
    # the morning and moved to the evening, every block after it was stuck in
    # the evening too — even a short one that fit the gap the big block left.
    # Here 90 minutes cannot fit the 70 left after the first block, but the
    # 30-minute block that follows it can.
    placed, overflow = place_day_blocks(
        [_block("Long essay", minutes=100), _block("Problem set", minutes=90),
         _block("Flashcards", minutes=30)],
        [_window(7, 10), _window(17, 22)],
    )
    assert not overflow
    cards = next(b for b in placed if b["assignment"] == "Flashcards")
    assert datetime.fromisoformat(cards["start_iso"]).hour < 12, (
        "the short block should use the morning gap, not pile into the evening"
    )


def test_backfilling_never_overlaps_what_is_already_in_that_window():
    placed, _ = place_day_blocks(
        [_block("A", minutes=100), _block("B", minutes=90), _block("C", minutes=30),
         _block("D", minutes=25)],
        [_window(7, 10), _window(17, 22)],
    )
    by_window = {}
    for b in placed:
        by_window.setdefault(datetime.fromisoformat(b["start_iso"]).hour < 12, []).append(b)
    for group in by_window.values():
        group.sort(key=lambda b: b["start_iso"])
        for prev, cur in zip(group, group[1:]):
            assert datetime.fromisoformat(prev["end_iso"]) <= datetime.fromisoformat(cur["start_iso"])


def test_placed_blocks_come_back_in_clock_order():
    # The scheduler renders this list top to bottom, so a block that backfilled
    # an earlier window must not appear below the evening work it was placed
    # after.
    placed, _ = place_day_blocks(
        [_block("A", minutes=100), _block("B", minutes=90), _block("C", minutes=30)],
        [_window(7, 10), _window(17, 22)],
    )
    starts = [b["start_iso"] for b in placed]
    assert starts == sorted(starts)


def test_reflow_never_backfills_a_hand_arranged_plan():
    # Backfilling is right when the engine chose the order and wrong when the
    # student did. Dragging three blocks into place and getting the third one
    # back above the second is the plan rearranging itself under their hands.
    placed, _ = place_day_blocks(
        [_block("First", minutes=100), _block("Second", minutes=90),
         _block("Third", minutes=30)],
        [_window(7, 10), _window(17, 22)],
        preserve_order=True,
    )
    titles = [b["assignment"] for b in placed if not b.get("is_break")]
    assert titles == ["First", "Second", "Third"]


def test_backfill_cannot_push_more_urgent_work_into_overflow():
    dna = StudyDNA(sample_size=10, best_slot="morning")
    urgent = _block("Due tomorrow", minutes=90)
    urgent["due_date"] = "2026-07-28"
    later = _block("Due next month", minutes=30)
    later["due_date"] = "2026-08-28"
    placed, overflow = place_day_blocks([later, urgent], [_window(7, 9), _window(17, 18)], dna)
    assert [b["assignment"] for b in overflow] == []
    assert next(b for b in placed if b["assignment"] == "Due tomorrow")


def test_no_windows_means_everything_overflows():
    placed, overflow = place_day_blocks([_block()], [])
    assert placed == []
    assert len(overflow) == 1


def test_a_long_block_is_split_into_sittings_not_trimmed():
    # This used to assert the 180-minute block came back as a single 45-minute
    # one. That threw away 135 minutes of required work: the student was shown
    # a plan that could not possibly finish the assignment, and the only record
    # of it was a `split_note` key nothing rendered.
    dna = StudyDNA(sample_size=10, stamina_minutes=30)
    placed, overflow = place_day_blocks([_block(minutes=180)], [_window(17, 22)], dna)
    work = [b for b in placed if not b.get("is_break")]
    assert len(work) == 4                                   # 180 / (30 * 1.5)
    assert all(b["duration_minutes"] <= 45 for b in work)
    total = sum(b["duration_minutes"] for b in work) + sum(
        b["duration_minutes"] for b in overflow
    )
    assert total == 180, "every minute of the assignment must survive the split"


def test_split_parts_say_which_sitting_they_are():
    dna = StudyDNA(sample_size=10, stamina_minutes=30)
    placed, _ = place_day_blocks([_block("Lab report", minutes=120)], [_window(15, 22)], dna)
    work = [b for b in placed if not b.get("is_break")]
    assert [b["part_index"] for b in work] == [1, 2, 3]
    assert all(b["part_total"] == 3 for b in work)
    assert "part 1 of 3" in work[0]["assignment"].lower()


def test_a_split_leaves_no_useless_stub_sitting():
    # 100 minutes with a 45-minute cap is 3 sittings. Filling greedily gives
    # 45 + 45 + 10, and a 10-minute sitting is not worth opening the book for.
    dna = StudyDNA(sample_size=10, stamina_minutes=30)
    placed, _ = place_day_blocks([_block(minutes=100)], [_window(15, 22)], dna)
    work = [b for b in placed if not b.get("is_break")]
    assert len(work) == 3
    assert min(b["duration_minutes"] for b in work) >= 30
    assert sum(b["duration_minutes"] for b in work) == 100


def test_split_parts_that_do_not_fit_today_overflow_to_be_carried():
    # The caller moves overflow to the next available day, so a split must not
    # cram every sitting into one evening.
    dna = StudyDNA(sample_size=10, stamina_minutes=30)
    placed, overflow = place_day_blocks([_block(minutes=180)], [_window(19, 20)], dna)
    assert len(placed) == 1
    assert len(overflow) == 3
    assert sum(b["duration_minutes"] for b in placed + overflow) == 180


def test_reflow_does_not_re_split_what_the_student_arranged():
    # preserve_order is the drag-and-drop path. Splitting there would multiply
    # the blocks the student just positioned by hand.
    dna = StudyDNA(sample_size=10, stamina_minutes=30)
    placed, _ = place_day_blocks(
        [_block(minutes=180)], [_window(15, 22)], dna, preserve_order=True
    )
    assert len(placed) == 1
    assert placed[0]["duration_minutes"] == 180


def test_an_already_split_block_is_not_split_again():
    dna = StudyDNA(sample_size=10, stamina_minutes=30)
    once, _ = place_day_blocks([_block(minutes=120)], [_window(15, 22)], dna)
    twice, _ = place_day_blocks(strip_auto_breaks(once), [_window(15, 22)], dna)
    assert len([b for b in twice if not b.get("is_break")]) == 3


def test_a_block_barely_over_the_cap_is_left_whole():
    # 46 minutes against a 45-minute cap is one minute of overshoot. Splitting
    # it produces two 23-minute sittings — half the student's actual capacity,
    # for no benefit. A minute over is not two sittings' worth of work.
    dna = StudyDNA(sample_size=10, stamina_minutes=30)   # cap = 45
    placed, _ = place_day_blocks([_block(minutes=46)], [_window(15, 22)], dna)
    work = [b for b in placed if not b.get("is_break")]
    assert len(work) == 1
    assert work[0]["duration_minutes"] == 46
    assert "part_total" not in work[0]


def test_breaks_are_never_split():
    dna = StudyDNA(sample_size=10, stamina_minutes=20)
    placed, _ = place_day_blocks(
        [_block("Lunch", minutes=60, is_break=True)], [_window(12, 14)], dna
    )
    assert len(placed) == 1
    assert placed[0]["duration_minutes"] == 60


def test_hard_work_is_steered_into_the_measured_best_slot():
    dna = StudyDNA(sample_size=10, best_slot="morning")
    placed, _ = place_day_blocks(
        [_block("Easy reading", difficulty="Easy"), _block("Hard proof", difficulty="Hard")],
        [_window(17, 19), _window(7, 9)],
        dna,
    )
    hard = next(b for b in placed if b["assignment"] == "Hard proof")
    assert hard["window_slot"] == "morning"


def test_urgent_easy_work_is_not_displaced_by_hard_work_due_later():
    # The difficulty sort used to run on its own, so a Hard assignment due next
    # week was placed ahead of an Easy one due tomorrow — and when the evening
    # ran out, the one with the deadline was the one that overflowed.
    dna = StudyDNA(sample_size=10, best_slot="morning")
    due_soon = _block("Quiz corrections", difficulty="Easy")
    due_soon["due_date"] = "2026-07-28"
    due_later = _block("Research paper", difficulty="Hard")
    due_later["due_date"] = "2026-08-14"
    placed, overflow = place_day_blocks(
        [due_later, due_soon], [_window(7, 8), _window(17, 18)], dna
    )
    assert placed[0]["assignment"] == "Quiz corrections"
    assert not overflow


def test_the_deadline_that_overflows_is_the_furthest_away():
    dna = StudyDNA(sample_size=10, best_slot="morning")
    blocks = []
    for title, due in (("Due Friday", "2026-07-31"), ("Due Monday", "2026-08-03"),
                       ("Due tomorrow", "2026-07-28")):
        b = _block(title, minutes=45)
        b["due_date"] = due
        blocks.append(b)
    # Room for two 45-minute blocks, not three.
    placed, overflow = place_day_blocks(blocks, [_window(7, 8), _window(17, 18)], dna)
    assert [b["assignment"] for b in placed] == ["Due tomorrow", "Due Friday"]
    assert [b["assignment"] for b in overflow] == ["Due Monday"]


def test_difficulty_still_decides_between_work_due_the_same_day():
    dna = StudyDNA(sample_size=10, best_slot="morning")
    easy = _block("Easy reading", difficulty="Easy")
    hard = _block("Hard proof", difficulty="Hard")
    easy["due_date"] = hard["due_date"] = "2026-07-30"
    placed, _ = place_day_blocks([easy, hard], [_window(17, 19), _window(7, 9)], dna)
    hard_block = next(b for b in placed if b["assignment"] == "Hard proof")
    assert hard_block["window_slot"] == "morning"


def test_work_without_a_due_date_keeps_the_difficulty_ordering():
    # LMS items the model renamed never match the lookup, so they arrive with
    # no due date. They must not all jump the queue or all sink to the bottom
    # in a way that changes what happened before deadlines were considered.
    dna = StudyDNA(sample_size=10, best_slot="morning")
    placed, _ = place_day_blocks(
        [_block("Easy reading", difficulty="Easy"), _block("Hard proof", difficulty="Hard")],
        [_window(17, 19), _window(7, 9)],
        dna,
    )
    assert placed[0]["assignment"] == "Hard proof"


def test_day_placement_ranks_difficult_work_without_needing_study_history():
    """Difficulty must affect the next action for a new student too.

    The old ordering only ran when the student had enough history to identify
    a best time slot. That made a new student's plan fall back to input order.
    """
    placed, _ = place_day_blocks(
        [_block("Easy reading", difficulty="Easy"),
         _block("Hard proof", difficulty="Hard")],
        [_window(17, 19)],
    )
    assert placed[0]["assignment"] == "Hard proof"


def test_the_break_interval_follows_the_students_measured_stamina():
    from scheduler_engine import long_break_after_for

    # Two sittings' worth of work is the natural unit for "you have earned a
    # real break". A student who finishes 25-minute blocks should not be made
    # to work 90 minutes straight to earn one.
    assert long_break_after_for(StudyDNA(sample_size=10, stamina_minutes=25)) == 50
    assert long_break_after_for(StudyDNA(sample_size=10, stamina_minutes=60)) == 120


def test_the_break_interval_is_unchanged_for_a_student_we_know_nothing_about():
    from scheduler_engine import LONG_BREAK_AFTER_MINUTES, long_break_after_for

    assert long_break_after_for(StudyDNA()) == LONG_BREAK_AFTER_MINUTES
    assert long_break_after_for(None) == LONG_BREAK_AFTER_MINUTES


def test_the_break_interval_stays_inside_humane_bounds():
    from scheduler_engine import long_break_after_for

    # Too short and the plan is more break than work; too long and the break
    # stops being a break.
    assert long_break_after_for(StudyDNA(sample_size=10, stamina_minutes=20)) >= 45
    assert long_break_after_for(StudyDNA(sample_size=10, stamina_minutes=90)) <= 120


def test_a_short_stamina_student_gets_their_break_sooner():
    dna = StudyDNA(sample_size=10, stamina_minutes=25)
    from scheduler_engine import long_break_after_for

    placed, _ = place_day_blocks(
        [_block(minutes=30) for _ in range(3)],
        [_window(15, 22)],
        dna,
        long_break_after=long_break_after_for(dna),
    )
    assert any(b.get("is_break") and b.get("auto") for b in placed), (
        "90 minutes of work should not pass without a break for a 25-minute student"
    )


def test_a_long_run_of_work_gets_a_forced_break():
    placed, _ = place_day_blocks([_block(minutes=50) for _ in range(3)], [_window(15, 22)])
    assert any(b.get("is_break") and b["assignment"] == "Long break" for b in placed)


def test_the_day_never_ends_on_a_break():
    # A trailing "take a break" block is just a block that says stop working.
    placed, _ = place_day_blocks([_block(minutes=50) for _ in range(2)], [_window(15, 22)])
    assert not placed[-1].get("is_break")


def test_the_day_never_ends_on_a_break_across_several_windows():
    # The break rule asks "is there more work after this block?" in list order.
    # Once a later block can backfill an earlier window, the answer can be yes
    # while the work still lands hours *before* the break — leaving the evening
    # to close on "step away, eat, walk".
    placed, _ = place_day_blocks(
        [_block("Long essay", minutes=100), _block("Problem set", minutes=90),
         _block("Flashcards", minutes=30)],
        [_window(7, 10), _window(17, 22)],
    )
    assert not placed[-1].get("is_break")


def test_a_break_the_plan_authored_may_end_the_day():
    # Only engine-inserted breaks are trimmed. If the model or the student put
    # a break last on purpose, that is their call to make.
    placed, _ = place_day_blocks(
        [_block(minutes=45), _block("Dinner", minutes=30, is_break=True)],
        [_window(17, 22)],
    )
    assert placed[-1]["assignment"] == "Dinner"


def test_empty_input_is_a_no_op():
    assert place_day_blocks([], [_window(17, 22)]) == ([], [])


# ── describe_week ─────────────────────────────────────────────────


def test_describe_week_is_empty_without_availability():
    assert describe_week(None) == ""


def test_describe_week_lists_real_hours_and_busy_periods():
    text = describe_week({"Mon": ["evening"], "Tue": []}, "soccer Mon 6-7 pm")
    assert "Mon: evening" in text
    assert "busy" in text
    assert "Tue: no study time available" in text


# ── Measured sittings (/active) ───────────────────────────────────────
#
# The app records real timed sittings: how long the student actually
# worked, how long they held focus, how often they drifted, and whether
# the work got done. None of it reached the scheduler — these cover the
# wiring, and specifically the places where a measurement must beat a
# self-report.


def _session(**kw):
    base = {
        "planned_minutes": 60,
        "active_minutes": 60,
        "course": "",
        "completed_work": True,
        "distraction_events": 0,
        "focus_streak_minutes": 0,
        "day_of_week": "Mon",
        "time_of_day": "evening",
    }
    base.update(kw)
    return base


def test_sessions_alone_are_enough_to_personalize():
    """A student who has never filled in a feedback form, but has run real
    sittings, is not a blank slate."""
    dna = build_study_dna(session_rows=[_session() for _ in range(6)])
    assert dna.has_signal
    assert dna.session_samples == 6


def test_measured_focus_beats_remembered_duration():
    """Block size should come from how long they held focus, not from how
    long the task took including every interruption."""
    rows = [
        _session(active_minutes=90, planned_minutes=90, focus_streak_minutes=25)
        for _ in range(MIN_SAMPLES_FOR_SIGNAL)
    ]
    dna = build_study_dna(session_rows=rows)
    assert dna.has_measured_focus
    assert dna.focus_streak_minutes == 25
    # 90 was the wall-clock effort; 25 is what they can actually sustain.
    assert dna.block_minutes() == 25


def test_focus_streak_ignored_when_not_measured():
    """A zero from a session with the check-in off is an absence of
    measurement, not a measurement of zero focus."""
    dna = build_study_dna(session_rows=[_session(focus_streak_minutes=0) for _ in range(8)])
    assert dna.focus_streak_minutes is None
    assert not dna.has_measured_focus
    assert dna.block_minutes() == dna.stamina_minutes


def test_sessions_reveal_estimation_bias():
    rows = [
        _session(planned_minutes=30, active_minutes=60)
        for _ in range(MIN_SAMPLES_FOR_SIGNAL)
    ]
    dna = build_study_dna(session_rows=rows)
    assert dna.estimation_ratio == pytest.approx(2.0)
    assert dna.adjust_estimate(30) == 60


def test_frequent_distraction_shortens_the_run_before_a_break():
    steady = build_study_dna(session_rows=[
        _session(active_minutes=30, focus_streak_minutes=30) for _ in range(8)
    ])
    distracted = build_study_dna(session_rows=[
        _session(active_minutes=30, focus_streak_minutes=30, distraction_events=3)
        for _ in range(8)
    ])
    assert distracted.distractions_per_hour is not None
    assert distracted.distractions_per_hour > steady.distractions_per_hour
    assert long_break_after_for(distracted) < long_break_after_for(steady)


def test_distraction_rate_needs_an_hour_of_evidence():
    """One distraction in a ten-minute sitting is not six per hour."""
    dna = build_study_dna(session_rows=[
        _session(active_minutes=5, distraction_events=1) for _ in range(5)
    ])
    assert dna.distractions_per_hour is None


def test_unfinished_sittings_are_reported():
    rows = [_session(completed_work=(i < 2)) for i in range(10)]
    dna = build_study_dna(session_rows=rows)
    assert dna.session_completion == pytest.approx(0.2)
    assert "smaller pieces" in dna.to_prompt()


def test_late_night_is_evening_not_morning():
    """1 AM must not be credited to the morning slot — that would steer next
    week's hardest work into a slot they never study in."""
    assert slot_for_hour(1) == "evening"
    assert slot_for_hour(23) == "evening"
    assert slot_for_hour(8) == "morning"
    assert slot_for_hour(14) == "afternoon"


def test_feedback_and_sessions_pool():
    feedback = [
        {"estimated_time": 30, "actual_time": 45, "course": "bio",
         "day_of_week": "Mon", "time_of_day": "evening"}
        for _ in range(2)
    ]
    sessions = [_session(planned_minutes=30, active_minutes=45, course="bio")
                for _ in range(2)]
    dna = build_study_dna(feedback, None, sessions)
    assert dna.estimation_ratio == pytest.approx(1.5)
    assert dna.course_ratios["bio"] == pytest.approx(1.5)


def test_no_sessions_changes_nothing():
    """The pre-existing contract: no history means no personalization."""
    dna = build_study_dna([], [], [])
    assert not dna.has_signal
    assert dna.block_minutes() == DEFAULT_STAMINA_MINUTES
    assert dna.to_prompt() == ""


# ── Day allocation ────────────────────────────────────────────────────
#
# Deciding *which day* work lands on used to be the language model's job,
# and it is the thing that made plans feel unspaced: five assignments on
# Monday, an empty Thursday, and the essay the night before it is due.
# These cover the four rules that replaced it.

from datetime import date as _date, timedelta

from scheduler_engine import (
    DEADLINE_BUFFER_DAYS,
    allocate_across_days,
    plan_capacity,
)

ALLOC_MON = _date(2026, 3, 2)   # a real Monday
# Deliberately not named MONDAY: this module already defines one, and
# shadowing it silently retimes every window test above.


def _week(minutes_per_day=180, days=7, start=ALLOC_MON):
    return {(start + timedelta(days=i)).isoformat(): minutes_per_day
            for i in range(days)}


def _task(title, est, due_offset=None, course="", start=ALLOC_MON):
    t = {"title": title, "est_minutes": est, "course": course}
    if due_offset is not None:
        t["due_date"] = (start + timedelta(days=due_offset)).isoformat()
    return t


def _totals(placed):
    return {day: sum(b["duration_minutes"] for b in blocks)
            for day, blocks in placed.items()}


def test_work_spreads_instead_of_stacking_on_day_one():
    """The headline behaviour: a week of work should use the week."""
    tasks = [_task(f"Task {i}", 60, due_offset=6) for i in range(6)]
    placed, unplaced = allocate_across_days(tasks, _week(), ALLOC_MON)
    assert not unplaced
    used = [d for d, m in _totals(placed).items() if m > 0]
    assert len(used) >= 4, f"work crammed into {len(used)} day(s): {_totals(placed)}"


def test_load_stays_even_across_the_week():
    tasks = [_task(f"Task {i}", 60, due_offset=6) for i in range(6)]
    placed, _ = allocate_across_days(tasks, _week(), ALLOC_MON)
    loads = [m for m in _totals(placed).values()]
    # No day should carry more than double the lightest *used* day.
    used = [m for m in loads if m > 0]
    assert max(used) <= min(used) * 2 + 1, f"lopsided: {loads}"


def test_a_long_task_is_split_across_separate_days():
    """Distributed practice: four hours of one subject is not one sitting,
    and it is not four sittings on the same afternoon either."""
    dna_free = allocate_across_days(
        [_task("Essay", 240, due_offset=6)], _week(), ALLOC_MON)[0]
    days_used = [d for d, b in dna_free.items() if b]
    assert len(days_used) > 1, "a 4-hour task was placed on a single day"
    for blocks in dna_free.values():
        titles = [b["title"] for b in blocks]
        assert titles.count("Essay") <= 1, "two sittings of one task on one day"


def test_split_parts_are_labelled():
    placed, _ = allocate_across_days(
        [_task("Essay", 240, due_offset=6)], _week(), ALLOC_MON)
    parts = [b for blocks in placed.values() for b in blocks]
    assert all(b["part_total"] == len(parts) for b in parts)
    assert sorted(b["part_index"] for b in parts) == list(range(1, len(parts) + 1))
    # Same shape split_oversized_blocks() emits, so downstream cannot tell
    # which path did the splitting.
    assert all(b["parent_title"] == "Essay" for b in parts)
    assert all(b["split_note"] for b in parts)


def test_nothing_is_scheduled_after_its_deadline():
    tasks = [_task("Quiz prep", 90, due_offset=2)]
    placed, unplaced = allocate_across_days(tasks, _week(), ALLOC_MON)
    assert not unplaced
    due = (ALLOC_MON + timedelta(days=2)).isoformat()
    for day, blocks in placed.items():
        if blocks:
            assert day <= due, f"scheduled {day}, due {due}"


def test_work_aims_to_finish_before_the_due_date():
    """Finishing *on* the deadline means any slip is a miss."""
    placed, _ = allocate_across_days(
        [_task("Report", 60, due_offset=4)], _week(), ALLOC_MON)
    scheduled = [d for d, b in placed.items() if b]
    target = (ALLOC_MON + timedelta(days=4 - DEADLINE_BUFFER_DAYS)).isoformat()
    assert max(scheduled) <= target


def test_the_finish_early_buffer_is_spent_before_the_work_is_dropped():
    """A nearly-spent today must not delete tomorrow's homework.

    The buffer above pulls a task due tomorrow back onto today, which leaves
    exactly one eligible day. When that day is almost gone -- the 9pm
    planning session this scheduler exists to serve -- the sitting fits
    nowhere and the task was dropped, while the deadline itself sat empty.

    That is the one outcome worse than scheduling it late: the work is off
    the plan *and* still due, so the student is worse off than if they had
    never asked. Finishing early is a preference; being scheduled at all is
    not, so the preference is what gives way.
    """
    cap = {
        ALLOC_MON.isoformat(): 35,                          # nearly spent
        (ALLOC_MON + timedelta(days=1)).isoformat(): 300,   # the deadline
    }
    placed, unplaced = allocate_across_days(
        [_task("Problem set", 45, due_offset=1)], cap, ALLOC_MON)

    assert not unplaced, "work due tomorrow was dropped"
    due = (ALLOC_MON + timedelta(days=1)).isoformat()
    assert [d for d, b in placed.items() if b] == [due]


def test_the_urgent_task_is_not_the_one_that_gets_dropped():
    """Sanity on the ordering the bug exposed: when today is nearly spent,
    it was the task due *tomorrow* that vanished while the essay due in
    three days was placed comfortably. Both fit; neither is dropped."""
    cap = {(ALLOC_MON + timedelta(days=i)).isoformat(): (35 if i == 0 else 300)
           for i in range(7)}
    placed, unplaced = allocate_across_days(
        [_task("Problem set", 45, due_offset=1),
         _task("Essay", 90, due_offset=3)], cap, ALLOC_MON)

    assert not unplaced
    titles = {b["title"] for blocks in placed.values() for b in blocks}
    assert titles == {"Problem set", "Essay"}


def test_urgency_is_slack_not_just_the_nearest_date():
    """A big task due Friday is more urgent than a small one due Thursday.

    Ordering purely by due date starts the worksheet first and leaves the
    project without enough days. Slack — days available per sitting — puts
    the project first, which is the only order in which both finish.
    """
    cap = {(ALLOC_MON + timedelta(days=i)).isoformat(): 120 for i in range(5)}
    big = _task("Big project", 180, due_offset=4)
    small = _task("Worksheet", 60, due_offset=3)
    placed, unplaced = allocate_across_days([small, big], cap, ALLOC_MON)
    assert not unplaced, f"could not fit: {unplaced}"

    def _days_for(title):
        return sorted(d for d, b in placed.items()
                      if any(x["title"] == title for x in b))

    # The project starts no later than the worksheet despite being due after
    # it, because it is the one that cannot afford to wait.
    assert min(_days_for("Big project")) <= min(_days_for("Worksheet"))


def test_equal_slack_work_uses_difficulty_and_declared_priority_to_break_ties():
    """Comparable deadlines should not reduce planning to a due-date sort."""
    cap = {ALLOC_MON.isoformat(): 60}
    easy = _task("Vocabulary", 60, due_offset=0)
    easy.update({"difficulty": "Easy", "priority": "Low"})
    hard = _task("Proof practice", 60, due_offset=0)
    hard.update({"difficulty": "Hard", "priority": "High"})

    placed, unplaced = allocate_across_days([easy, hard], cap, ALLOC_MON)

    assert [block["title"] for block in placed[ALLOC_MON.isoformat()]] == ["Proof practice"]
    assert [block["title"] for block in unplaced] == ["Vocabulary"]


def test_urgent_work_still_outranks_a_distant_hard_assignment():
    """Difficulty informs a tie; it never lets a distant task steal tomorrow."""
    cap = {ALLOC_MON.isoformat(): 60}
    urgent = _task("Quick corrections", 60, due_offset=0)
    urgent.update({"difficulty": "Easy", "priority": "Low"})
    distant = _task("Research paper", 60, due_offset=10)
    distant.update({"difficulty": "Hard", "priority": "High"})

    placed, unplaced = allocate_across_days([distant, urgent], cap, ALLOC_MON)

    assert [block["title"] for block in placed[ALLOC_MON.isoformat()]] == ["Quick corrections"]
    assert [block["title"] for block in unplaced] == ["Research paper"]


def test_a_long_task_spreads_across_its_window_not_its_first_days():
    """Four sittings with a week available should use the week.

    Front-packing is the failure this allocator exists to fix: it both
    clusters the work and eats the early days that a tighter deadline is
    the only one able to use.
    """
    # 120 minutes is ~3 sittings against a 6-day window, so there is real
    # room to choose. Front-packing would give days 0,1,2; spreading uses
    # the far end of the window too.
    placed, unplaced = allocate_across_days(
        [_task("Project", 120, due_offset=6)], _week(), ALLOC_MON)
    assert not unplaced
    days = sorted(d for d, b in placed.items() if b)
    assert len(days) > 1

    window_start, window_end = ALLOC_MON, ALLOC_MON + timedelta(days=5)
    span = (_date.fromisoformat(days[-1]) - _date.fromisoformat(days[0])).days
    available = (window_end - window_start).days
    # It reaches at least two-thirds of the way down the window rather than
    # bunching against its start.
    assert span >= available * 2 / 3, f"clustered: {days}"


def test_overflow_is_reported_not_silently_dropped():
    cap = {ALLOC_MON.isoformat(): 60}
    tasks = [_task("A", 60, due_offset=0), _task("B", 60, due_offset=0)]
    placed, unplaced = allocate_across_days(tasks, cap, ALLOC_MON)
    assert len(unplaced) == 1
    assert sum(len(b) for b in placed.values()) == 1


def test_undated_work_still_gets_placed():
    placed, unplaced = allocate_across_days(
        [_task("Read ahead", 60)], _week(), ALLOC_MON)
    assert not unplaced
    assert sum(len(b) for b in placed.values()) == 1


def test_overdue_work_is_scheduled_today_not_dropped():
    overdue = _task("Late lab", 60, due_offset=-3)
    placed, unplaced = allocate_across_days([overdue], _week(), ALLOC_MON)
    assert not unplaced
    assert placed[ALLOC_MON.isoformat()], "overdue work was not brought forward"


def test_a_day_with_no_free_time_gets_nothing():
    cap = _week()
    busy = (ALLOC_MON + timedelta(days=2)).isoformat()
    cap[busy] = 0
    tasks = [_task(f"T{i}", 60, due_offset=6) for i in range(5)]
    placed, _ = allocate_across_days(tasks, cap, ALLOC_MON)
    assert placed[busy] == []


def test_estimates_are_corrected_by_measured_bias():
    """A student who runs 50% over their own estimates gets blocks sized
    to what the work actually takes them."""
    from scheduler_engine import build_study_dna
    dna = build_study_dna([
        {"estimated_time": 40, "actual_time": 60, "course": "",
         "day_of_week": "Mon", "time_of_day": "evening"}
        for _ in range(6)
    ])
    assert dna.estimation_ratio == 1.5
    placed, _ = allocate_across_days(
        [_task("Homework", 40, due_offset=6)], _week(), ALLOC_MON, dna)
    total = sum(b["duration_minutes"] for blocks in placed.values() for b in blocks)
    assert total == 60


def test_empty_inputs_are_safe():
    assert allocate_across_days([], _week(), ALLOC_MON) == (
        {d: [] for d in _week()}, [])
    placed, unplaced = allocate_across_days([_task("X", 60)], {}, ALLOC_MON)
    assert placed == {} and len(unplaced) == 1


def test_plan_capacity_reads_real_availability():
    """Capacity comes from the student's own windows.

    Note what an empty entry means: windows_for_date treats "no slots
    recorded for this weekday" as *unknown*, not as *unavailable*, and
    falls back to the preferred slot. So Tuesday below is a full evening,
    not a blank day — a distinction that matters, because reading it the
    other way would silently refuse to schedule anything for a student who
    never filled in their availability.
    """
    cap = plan_capacity(ALLOC_MON, 3, {"Mon": ["evening"], "Tue": [], "Wed": ["morning"]})
    assert cap[ALLOC_MON.isoformat()] == 300               # 17:00-22:00
    assert cap[(ALLOC_MON + timedelta(days=1)).isoformat()] == 300   # fallback
    assert cap[(ALLOC_MON + timedelta(days=2)).isoformat()] == 360   # 06:00-12:00


def test_a_genuinely_busy_day_has_no_capacity():
    """Commitments, unlike a blank availability entry, really do remove time."""
    cap = plan_capacity(
        ALLOC_MON, 1, {"Mon": ["evening"]},
        commitments="Mon 5pm-10pm practice",
    )
    assert cap[ALLOC_MON.isoformat()] == 0


def test_real_calendar_events_remove_allocator_capacity():
    """The day allocator budgets against plan_capacity, so a calendar event
    has to reach it — not just the per-day placement pass.

    Without this the two halves disagree: windows_for_date knows about the
    dentist appointment and the allocator deciding which day work lands on
    does not, so it hands that day its full free time and places work
    straight into the appointment.
    """
    avail = {d: ["evening"] for d in
             ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")}
    tuesday = ALLOC_MON + timedelta(days=1)

    free = plan_capacity(ALLOC_MON, 3, avail)
    assert free[tuesday.isoformat()] == 300

    blocked = plan_capacity(
        ALLOC_MON, 3, avail,
        busy_by_date={tuesday: [(17 * 60, 22 * 60)]},
    )
    assert blocked[tuesday.isoformat()] == 0
    # Only that day moves.
    assert blocked[ALLOC_MON.isoformat()] == 300


def test_work_avoids_a_day_the_calendar_has_taken():
    avail = {d: ["evening"] for d in
             ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")}
    tuesday = ALLOC_MON + timedelta(days=1)
    capacity = plan_capacity(
        ALLOC_MON, 5, avail,
        busy_by_date={tuesday: [(17 * 60, 22 * 60)]},
    )
    tasks = [_task(f"T{i}", 60, due_offset=4) for i in range(4)]
    placed, unplaced = allocate_across_days(tasks, capacity, ALLOC_MON)
    assert not unplaced
    assert placed[tuesday.isoformat()] == [], "scheduled over a calendar event"


def test_rescheduling_before_midnight_does_not_reopen_todays_past_windows():
    now = datetime(2026, 7, 27, 23, 53)
    assert windows_for_date(MONDAY, {"Mon": "evening"}, now=now) == []
    assert windows_for_date(date(2026, 7, 28), {"Tue": "afternoon"}, now=now)[0].start.hour == 12
