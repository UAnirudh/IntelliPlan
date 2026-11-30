"""A graded Canvas assignment must actually reach the gradebook.

Reported symptom: a grade came in for a History assignment and did not show
up. Two independent causes, either of which produces exactly that, and both
of which fail silently -- the page renders cleanly, just without the row.

1. **Only the first ten assignments were ever fetched.** Canvas defaults to
   ten items per page. ``get_assignments`` had already been fixed for this
   (its comment spells the bug out), but ``get_gradebook_detail``,
   ``get_missing_assignments``, ``get_grades`` and ``_fetch_courses`` were
   all still single un-paginated GETs. In a course with more than ten
   assignments the newly graded one usually is not in the first ten, and
   Canvas orders that endpoint by position rather than by date, so which ten
   you get is arbitrary -- matching "some of my grades show and this one
   doesn't". ``per_page=100`` alone only moves the cliff, so ``_get_list``
   follows the Link header.

2. **A score with no letter grade was labelled ""**. Canvas leaves ``grade``
   empty whenever there is no letter to report -- an assignment graded on
   points alone, or a course with no grading scheme -- while still sending a
   real ``score``. ``display_score`` fell through to ``""``, and both
   gradebook.html and grademodel.html list ``""`` among their pending
   labels, so the row was classified ungraded and dropped out of the graded
   view. The score was fetched, carried the whole way, and discarded at the
   last step. This one does not need a big course: it hides a grade on
   assignment number two.
"""

from __future__ import annotations

import types

import pytest

import canvas_helper


#: The frontend's own graded test, transcribed from gradebook.html's
#: isGraded() and grademodel.html's normalizeAssignment(). Kept here so a
#: change to display_score that breaks the page fails a test instead.
_PENDING_LABELS = {
    "", "not graded", "not due", "missing", "pending", "ungraded", "-", "–", "n/a",
}


def frontend_counts_as_graded(row):
    if row is None:
        return False
    earned = row.get("points_earned")
    if earned == "" or earned is None:
        return False
    label = str(row.get("display_score") or "").strip().lower()
    return label not in _PENDING_LABELS


class _Resp:
    def __init__(self, payload, links=None):
        self._payload = payload
        self.links = links or {}
        self.status_code = 200

    def json(self):
        return self._payload


def fake_canvas(monkeypatch, *, n_assignments, graded_index, grade_value,
                course_score=None, course_letter=None):
    """A Canvas that paginates at ten like the real one."""
    assignments = [
        {"id": 1000 + i, "name": f"History essay {i}", "points_possible": 20,
         "due_at": "2026-09-01T00:00:00Z", "course_id": 55}
        for i in range(n_assignments)
    ]
    submissions = [
        {"assignment_id": 1000 + graded_index, "score": 18, "grade": grade_value},
    ]

    def fake_get(url, headers=None, timeout=None):
        if "/courses/55/assignments" in url:
            per = 100 if "per_page=100" in url else 10
            page = 1
            import re
            m = re.search(r"[?&]page=(\d+)", url)
            if m:
                page = int(m.group(1))
            start = (page - 1) * per
            chunk = assignments[start:start + per]
            links = {}
            if start + per < len(assignments):
                links = {"next": {"url":
                    f"https://x/api/v1/courses/55/assignments?per_page={per}&page={page + 1}"}}
            return _Resp(chunk, links)
        if "submissions" in url:
            return _Resp(submissions)
        if url.rstrip("/").endswith("/courses") or "/courses?" in url:
            course = {"id": 55, "name": "AP US History"}
            if course_score is not None or course_letter is not None:
                course["enrollments"] = [{
                    "computed_current_score": course_score,
                    "computed_current_grade": course_letter,
                }]
            return _Resp([course])
        return _Resp([])

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=fake_get))


def history_rows():
    detail = canvas_helper.get_gradebook_detail("https://x", "tok")
    course = next((c for c in detail if "History" in c["course"]), None)
    return course["assignments"] if course else []


# ── Pagination ───────────────────────────────────────────────────────


def test_every_assignment_is_fetched_not_just_the_first_page(monkeypatch):
    fake_canvas(monkeypatch, n_assignments=25, graded_index=17, grade_value=None)
    assert len(history_rows()) == 25


def test_a_grade_beyond_the_first_page_reaches_the_gradebook(monkeypatch):
    fake_canvas(monkeypatch, n_assignments=25, graded_index=17, grade_value=None)
    row = next((r for r in history_rows() if r["title"] == "History essay 17"), None)
    assert row is not None, "the graded assignment never arrived"
    assert frontend_counts_as_graded(row)


def test_pagination_follows_the_link_header_past_one_hundred(monkeypatch):
    """per_page=100 alone would silently truncate a very large course."""
    fake_canvas(monkeypatch, n_assignments=230, graded_index=225, grade_value=None)
    rows = history_rows()
    assert len(rows) == 230
    assert any(r["title"] == "History essay 225" for r in rows)


# ── A score with no letter grade ─────────────────────────────────────


def test_a_points_only_grade_is_not_labelled_as_pending(monkeypatch):
    """The case that hides a grade without needing a big course at all."""
    fake_canvas(monkeypatch, n_assignments=5, graded_index=2, grade_value=None)
    row = next(r for r in history_rows() if r["title"] == "History essay 2")
    assert row["points_earned"] == 18
    assert row["display_score"] == "18"
    assert row["display_score"] not in _PENDING_LABELS
    assert frontend_counts_as_graded(row)


def test_grade_modeler_detail_always_includes_a_course_total(monkeypatch):
    """The modeler's current grade must never be a missing JSON field."""
    fake_canvas(monkeypatch, n_assignments=5, graded_index=2, grade_value=None)
    course = canvas_helper.get_gradebook_detail("https://x", "tok")[0]
    assert course["percentage"] == 90.0
    assert course["letter"] == "A-"


def test_grade_modeler_prefers_canvas_official_course_total(monkeypatch):
    """Weighted Canvas totals beat the points-only fallback."""
    fake_canvas(
        monkeypatch,
        n_assignments=5,
        graded_index=2,
        grade_value=None,
        course_score="97.4",
        course_letter="A+",
    )
    course = canvas_helper.get_gradebook_detail("https://x", "tok")[0]
    assert course["percentage"] == 97.4
    assert course["letter"] == "A+"


def test_a_letter_grade_is_still_preferred_when_canvas_sends_one(monkeypatch):
    fake_canvas(monkeypatch, n_assignments=5, graded_index=2, grade_value="A-")
    row = next(r for r in history_rows() if r["title"] == "History essay 2")
    assert row["display_score"] == "A-"
    assert frontend_counts_as_graded(row)


def test_a_pass_fail_grade_survives(monkeypatch):
    fake_canvas(monkeypatch, n_assignments=5, graded_index=2, grade_value="complete")
    row = next(r for r in history_rows() if r["title"] == "History essay 2")
    assert row["display_score"] == "complete"
    assert frontend_counts_as_graded(row)


def test_a_zero_score_reads_as_graded_not_blank(monkeypatch):
    """Scoring zero is a grade. It used to render blank, which the page then
    counted as pending -- so a zero quietly vanished from the average."""
    fake_canvas(monkeypatch, n_assignments=5, graded_index=2, grade_value=None)

    def zero_sub(url, headers=None, timeout=None):
        return _Resp([{"assignment_id": 1002, "score": 0, "grade": None}])

    original = canvas_helper.requests.get

    def routed(url, headers=None, timeout=None):
        if "submissions" in url:
            return zero_sub(url)
        return original(url, headers=headers, timeout=timeout)

    canvas_helper.requests = types.SimpleNamespace(get=routed)
    row = next(r for r in history_rows() if r["title"] == "History essay 2")
    assert row["points_earned"] == 0
    assert row["display_score"] == "0"
    assert frontend_counts_as_graded(row)


def test_a_genuinely_ungraded_assignment_still_says_not_graded(monkeypatch):
    """The inverse guard: this must not turn every row into a graded one."""
    fake_canvas(monkeypatch, n_assignments=5, graded_index=2, grade_value=None)
    row = next(r for r in history_rows() if r["title"] == "History essay 4")
    assert row["display_score"] == "Not Graded"
    assert row["points_earned"] == ""
    assert not frontend_counts_as_graded(row)


# ── The paginated fetch helper itself ────────────────────────────────


def test_get_list_returns_empty_on_an_error_body(monkeypatch):
    """Canvas answers {"errors": [...]} rather than a list; callers expect []."""
    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(
        get=lambda *a, **k: _Resp({"errors": [{"message": "nope"}]})))
    assert canvas_helper._get_list("https://x/api/v1/courses", {}) == []


def test_get_list_survives_a_transport_failure(monkeypatch):
    def boom(*a, **k):
        raise OSError("connection reset")
    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=boom))
    assert canvas_helper._get_list("https://x/api/v1/courses", {}) == []


def test_get_list_stops_rather_than_looping_on_a_self_referential_link(monkeypatch):
    """A next link pointing at the page you just asked for would spin forever."""
    same = "https://x/api/v1/courses?per_page=100"
    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(
        get=lambda *a, **k: _Resp([{"id": 1}], {"next": {"url": same}})))
    assert canvas_helper._get_list("https://x/api/v1/courses", {}) == [{"id": 1}]


def test_complete_list_rejects_cross_origin_next_link(monkeypatch):
    """Never send the Canvas bearer token to a pagination link on another host."""
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        response = _Resp([{"id": 1}], {"next": {"url": "https://other.example/steal"}})
        response.ok = True
        return response

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=get))
    with pytest.raises(canvas_helper.CanvasListUnavailable):
        canvas_helper._get_list("https://x/api/v1/courses", {"Authorization": "Bearer synthetic"},
                                require_complete=True)
    assert len(calls) == 1



@pytest.mark.parametrize("next_url", ["https://other.example/steal", "http://x/api/v1/courses?page=2"])
def test_partial_list_never_sends_token_to_another_origin(monkeypatch, next_url):
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        return _Resp([{"id": 1}], {"next": {"url": next_url}})

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=get))
    assert canvas_helper._get_list("https://x/api/v1/courses", {"Authorization": "Bearer synthetic"}) == [{"id": 1}]
    assert len(calls) == 1


def test_list_stops_on_a_multi_page_cycle(monkeypatch):
    first = "https://x/api/v1/courses?per_page=100"
    second = "https://x/api/v1/courses?page=2"
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        return _Resp([{"id": len(calls)}], {"next": {"url": second if url == first else first}})

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=get))
    assert canvas_helper._get_list("https://x/api/v1/courses", {}) == [{"id": 1}, {"id": 2}]
    assert calls == [first, second]






def test_cancelled_pagination_does_not_start_another_page(monkeypatch):
    import threading
    import time

    cancelled = threading.Event()
    calls = []
    def get(url, **kwargs):
        calls.append(url)
        cancelled.set()
        response = _Resp([{'id': 1}], {'next': {'url': 'https://x/api/v1/courses?page=2'}})
        response.ok = True
        return response
    monkeypatch.setattr(canvas_helper, 'requests', types.SimpleNamespace(get=get))
    with pytest.raises(canvas_helper.CanvasListUnavailable):
        canvas_helper._get_list('https://x/api/v1/courses', {}, require_complete=True,
                                deadline=time.monotonic() + 60, cancel_event=cancelled)
    assert len(calls) == 1


def test_canvas_read_slots_bound_timed_out_syncs_and_recover(monkeypatch):
    import threading

    slots = threading.BoundedSemaphore(1)
    release = threading.Event()
    started = threading.Event()
    finished = threading.Event()
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        started.set()
        try:
            assert release.wait(3)
            response = _Resp([])
            response.ok = True
            return response
        finally:
            finished.set()

    monkeypatch.delenv('SCHOOL_PILOT', raising=False)
    monkeypatch.setattr(canvas_helper, '_active_canvas_reads', slots)
    monkeypatch.setattr(canvas_helper, 'requests', types.SimpleNamespace(get=get))
    try:
        first = canvas_helper.fetch_assignment_overview('https://x/api/v1', {}, budget=0.2)
        assert started.is_set()
        assert first == (None, None)
        assert canvas_helper.fetch_assignment_overview('https://x/api/v1', {}, budget=0.2) == (None, None)
        assert canvas_helper.fetch_course_assignment_lists('https://x/api/v1', {}, [7], budget=0.2) == ({}, False)
        assert len(calls) == 1
    finally:
        release.set()
        assert finished.wait(3)
    # Wait until the finished worker has returned its slot.
    assert slots.acquire(timeout=3)
    slots.release()
    monkeypatch.setattr(canvas_helper, '_active_canvas_reads', threading.BoundedSemaphore(2))
    courses, checked = canvas_helper.fetch_assignment_overview('https://x/api/v1', {}, budget=1)
    assert courses == [] and checked == set()


def test_canvas_read_slot_is_released_when_a_fetch_fails(monkeypatch):
    import threading

    monkeypatch.setattr(canvas_helper, '_active_canvas_reads', threading.BoundedSemaphore(1))
    def fail():
        raise OSError('synthetic failure')
    with pytest.raises(OSError):
        canvas_helper._bounded_canvas_read(fail)
    assert canvas_helper._bounded_canvas_read(lambda: 'recovered') == 'recovered'


@pytest.mark.parametrize('blocked', ['courses', 'checklist'])
def test_canvas_overview_returns_other_source_when_one_is_slow(monkeypatch, blocked):
    import threading
    import time

    release = threading.Event()
    finished = threading.Event()
    calls = []

    def get(url, **kwargs):
        kind = 'checklist' if '/planner/overrides' in url else 'courses'
        calls.append((kind, url))
        if kind == blocked:
            try:
                assert release.wait(3)
                next_url = 'https://x/api/v1/' + ('planner/overrides' if kind == 'checklist' else 'courses') + '?page=2'
                response = _Resp([], {'next': {'url': next_url}})
                response.ok = True
                return response
            finally:
                finished.set()
        data = ([{'id': 7, 'name': 'Synthetic course'}] if kind == 'courses' else
                [{'plannable_type': 'assignment', 'plannable_id': 11, 'marked_complete': True}])
        response = _Resp(data)
        response.ok = True
        return response

    monkeypatch.delenv('SCHOOL_PILOT', raising=False)
    monkeypatch.setattr(canvas_helper, 'requests', types.SimpleNamespace(get=get))
    started = time.monotonic()
    try:
        courses, checklist = canvas_helper.fetch_assignment_overview('https://x/api/v1', {}, budget=0.2)
        assert time.monotonic() - started < 1.5
        if blocked == 'checklist':
            assert courses == [{'id': 7, 'name': 'Synthetic course'}]
            assert checklist is None
        else:
            assert courses is None
            assert checklist == {'11'}
    finally:
        release.set()
        assert finished.wait(3)
    # The blocked request may finish, but its next page must not be requested.
    time.sleep(0.05)
    assert len(calls) == 2


def test_course_fetch_returns_at_budget_and_keeps_completed_courses(monkeypatch):
    import threading
    import time

    release = threading.Event()
    finished = threading.Event()
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        if "/courses/2/" in url:
            try:
                assert release.wait(3)
                response = _Resp([{"id": 2}], {"next": {"url": "https://x/api/v1/courses/2/assignments?page=2"}})
                response.ok = True
                return response
            finally:
                finished.set()
        response = _Resp([{"id": 1}])
        response.ok = True
        return response

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=get))
    started = time.monotonic()
    try:
        rows, complete = canvas_helper.fetch_course_assignment_lists(
            "https://x/api/v1", {"Authorization": "Bearer synthetic"}, [1, 2], budget=0.2)
        assert time.monotonic() - started < 1.5
        assert not complete
        assert rows == {1: [{"id": 1}]}
    finally:
        release.set()
        assert finished.wait(3)
    # Allow the worker to inspect the deadline after the blocked request returns.
    for _ in range(100):
        if len(calls) > 2:
            break
        time.sleep(0.005)
    assert len(calls) == 2


def test_course_fetch_cancels_queued_courses(monkeypatch):
    import threading

    release = threading.Event()
    finished = threading.Event()
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        try:
            assert release.wait(3)
            response = _Resp([])
            response.ok = True
            return response
        finally:
            finished.set()

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=get))
    try:
        rows, complete = canvas_helper.fetch_course_assignment_lists(
            "https://x/api/v1", {}, [1, 2, 3], budget=0.2, max_workers=1)
        assert rows == {}
        assert not complete
        assert len(calls) == 1
    finally:
        release.set()
        assert finished.wait(3)
    assert len(calls) == 1


def test_get_list_is_bounded_by_a_page_cap(monkeypatch):
    """A server that always advertises another page must not hang the sync."""
    seen = {"n": 0}

    def endless(url, headers=None, timeout=None):
        seen["n"] += 1
        return _Resp([{"id": seen["n"]}], {
            "next": {"url": f"https://x/api/v1/courses?per_page=100&page={seen['n'] + 1}"}})

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=endless))
    rows = canvas_helper._get_list("https://x/api/v1/courses", {})
    assert len(rows) == canvas_helper._MAX_PAGES


# ── Grades show, assignments don't ───────────────────────────────────
#
# Reported: the Grade Modeler showed a course grade with no assignments
# under it. The course total comes from /courses (enough scope for grades);
# the assignment list came from exactly one endpoint, and a developer key
# without its scope answers that endpoint with a 401 body that used to turn
# silently into "no assignments".


def scoped_canvas(monkeypatch, working_route):
    denied = {"errors": [{"message": "user not authorized to perform that action"}]}
    assignment = {"id": 7, "name": "Unit 3 Test", "points_possible": 50,
                  "due_at": "2026-09-20T00:00:00Z"}
    submission = {"assignment_id": 7, "score": 44, "grade": None}

    def fake_get(url, headers=None, timeout=None):
        if url.rstrip("/").endswith("/courses") or "/courses?" in url:
            return _Resp([{"id": 55, "name": "AP US History", "enrollments": [
                {"computed_current_score": 88.0, "computed_current_grade": "B+"}]}])
        route = (
            "users_self" if "/users/self/courses/55/assignments" in url
            else "groups" if "/assignment_groups" in url
            else "submissions" if "include[]=assignment" in url
            else "assignments" if "/courses/55/assignments" in url
            else "other"
        )
        if route != working_route:
            return _Resp(denied)
        if route == "users_self":
            return _Resp([dict(assignment, submission=submission)])
        if route == "groups":
            return _Resp([{"id": 1, "name": "Tests", "assignments": [dict(assignment, submission=submission)]}])
        return _Resp([dict(submission, assignment=assignment)])

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=fake_get))


@pytest.mark.parametrize("route", ["users_self", "groups", "submissions"])
def test_assignments_arrive_when_the_course_assignments_route_is_denied(monkeypatch, route):
    scoped_canvas(monkeypatch, route)
    course = canvas_helper.get_gradebook_detail("https://x", "tok")[0]
    assert course["percentage"] == 88.0
    assert [a["title"] for a in course["assignments"]] == ["Unit 3 Test"]
    row = course["assignments"][0]
    assert row["points_earned"] == 44 and row["points_possible"] == 50
    assert frontend_counts_as_graded(row)


def test_a_denied_route_is_logged_not_swallowed(monkeypatch, capsys):
    scoped_canvas(monkeypatch, "groups")
    canvas_helper.get_gradebook_detail("https://x", "tok")
    out = capsys.readouterr().out
    assert "non-list body from /api/v1/courses/55/assignments" in out or "/courses/55/assignments" in out
    assert "tok" not in out


# ── Modelling needs ids, categories and weights ──────────────────────


def weighted_canvas(monkeypatch, *, apply_weights=True, groups_denied=False):
    def fake_get(url, headers=None, timeout=None):
        if url.rstrip("/").endswith("/courses") or "/courses?" in url:
            return _Resp([{"id": 55, "name": "AP US History",
                           "apply_assignment_group_weights": apply_weights,
                           "enrollments": [{"computed_current_score": 88.0}]}])
        if "/assignment_groups" in url:
            if groups_denied:
                return _Resp({"errors": [{"message": "unauthorized"}]})
            return _Resp([{"id": 9, "name": "Tests", "group_weight": 60},
                          {"id": 8, "name": "Homework", "group_weight": 40}])
        if "/courses/55/assignments" in url:
            return _Resp([
                {"id": 1, "name": "Quiz", "points_possible": 10, "assignment_group_id": 9},
                {"id": 2, "name": "Quiz", "points_possible": 10, "assignment_group_id": 8},
            ])
        if "submissions" in url:
            return _Resp([{"assignment_id": 1, "score": 9}, {"assignment_id": 2, "score": None, "excused": True}])
        return _Resp([])

    monkeypatch.setattr(canvas_helper, "requests", types.SimpleNamespace(get=fake_get))
    return canvas_helper.get_gradebook_detail("https://x", "tok")[0]


def test_every_row_has_its_own_id_even_when_titles_repeat(monkeypatch):
    course = weighted_canvas(monkeypatch)
    assert [a["id"] for a in course["assignments"]] == ["1", "2"]


def test_category_weights_reach_the_modeler(monkeypatch):
    course = weighted_canvas(monkeypatch)
    assert course["weighting"] == "groups"
    assert course["groups"] == [{"id": "9", "name": "Tests", "weight": 60.0},
                                {"id": "8", "name": "Homework", "weight": 40.0}]
    assert [a["group"] for a in course["assignments"]] == ["Tests", "Homework"]
    assert course["assignments"][1]["excused"] is True


def test_an_unweighted_course_is_modelled_on_points(monkeypatch):
    assert weighted_canvas(monkeypatch, apply_weights=False)["weighting"] == "points"


def test_unreadable_categories_fall_back_to_points_not_to_nothing(monkeypatch):
    course = weighted_canvas(monkeypatch, groups_denied=True)
    assert course["weighting"] == "points"
    assert len(course["assignments"]) == 2
