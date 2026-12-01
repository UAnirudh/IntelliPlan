from math import isfinite
from urllib.parse import urljoin, urlsplit

import requests
from requests_oauthlib import OAuth1

SCHOOLOGY_BASE = "https://api.schoology.com/v1"

def make_schoology_request(key, secret, endpoint):
    auth = OAuth1(key, secret)
    # Bounded: a school LMS that accepts the connection and then goes quiet
    # would otherwise hold this worker until the process is restarted.
    response = requests.get(f"{SCHOOLOGY_BASE}{endpoint}", auth=auth, timeout=20)
    response.raise_for_status()
    return response.json()


def _collection(data, key, *, check_pagination=True):
    """Keep partial data usable elsewhere, but never claim it is complete."""
    from intelliplan.services.lms_sync import incomplete
    if not isinstance(data, dict) or data.get('error'):
        incomplete()
        return []
    rows = data.get(key, [])
    if not isinstance(rows, list):
        incomplete()
        return []
    links = data.get('links') or {}
    total = data.get('total')
    if (not isinstance(links, dict) or (check_pagination and (links.get('next') or
            (str(total or '').isdigit() and int(total) > len(rows))))):
        incomplete()
    return rows


def _pages(key, secret, endpoint, field):
    """Follow bounded pagination without sending OAuth credentials to another host."""
    from intelliplan.services.lms_sync import incomplete
    rows = []
    next_endpoint = endpoint
    expected_path = '/v1' + endpoint
    seen = set()
    for _ in range(40):
        if next_endpoint in seen:
            incomplete()
            return rows
        seen.add(next_endpoint)
        data = make_schoology_request(key, secret, next_endpoint)
        rows.extend(_collection(data, field, check_pagination=False))
        if not isinstance(data, dict):
            return rows
        links = data.get('links') or {}
        if not isinstance(links, dict):
            return rows
        next_link = links.get('next')
        if not next_link:
            total = data.get('total')
            if str(total or '').isdigit() and int(total) > len(rows):
                incomplete()
            return rows
        try:
            target = urlsplit(urljoin(SCHOOLOGY_BASE + next_endpoint, str(next_link)))
            if (target.scheme not in ('http', 'https') or target.hostname != 'api.schoology.com'
                    or target.username is not None or target.password is not None
                    or target.port not in (None, 80, 443) or target.path != expected_path
                    or target.fragment):
                raise ValueError('unsafe pagination target')
            next_endpoint = endpoint + ('?' + target.query if target.query else '')
        except ValueError:
            incomplete()
            return rows
    incomplete()
    return rows

def test_schoology_login(key, secret):
    try:
        result = make_schoology_request(key, secret, "/users/me")
        return "uid" in result
    except:
        return False

def get_schoology_courses(key, secret):
    data = make_schoology_request(key, secret, "/courses")
    courses = data.get("course", [])
    return [{"name": c.get("title", "Unknown")} for c in courses]

def get_schoology_assignments(key, secret):
    from datetime import datetime, timezone
    PRIORITY_COLORS = {"High": "#ef4444", "Medium": "#f59e0b", "Low": "#22c55e"}

    sections = _pages(key, secret, "/sections", "section")

    assignments = []
    today = datetime.now(timezone.utc)

    for section in sections:
        sid = section.get("id")
        course_title = section.get("course_title", "Unknown")
        for a in _pages(key, secret, f"/sections/{sid}/assignments", "assignment"):
            due = a.get("due", "")
            if not due:
                continue
            try:
                due_date = datetime.strptime(due, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
            except:
                continue
            days = (due_date - today).days
            if days < -14:
                continue
            priority = "High" if days <= 3 else "Medium" if days <= 7 else "Low"
            try:
                points = float(a.get("max_points"))
                if not isfinite(points) or points < 0:
                    points = None
            except (TypeError, ValueError):
                points = None
            sizing_points = points if points is not None else 60
            rounded = max(30, round(sizing_points * 1.5 / 30) * 30)
            assignments.append({
                "id": str(a.get("id", "")),
                "course_id": str(sid),
                "title": a.get("title", "Untitled"),
                "course": course_title,
                "due_date": due_date.strftime("%Y-%m-%d"),
                "points_possible": points,
                "priority": priority,
                "difficulty": "Medium",
                "estimated_time": rounded,
                "color": PRIORITY_COLORS.get(priority, "#60a5fa"),
                "description": a.get("description", ""),
            })

    return sorted(assignments, key=lambda x: x["due_date"])

def get_schoology_grades(key, secret):
    grades_data = make_schoology_request(key, secret, "/users/me/grades")
    result = []
    for section in grades_data.get("section", []):
        final = section.get("final_grade", [{}])
        if isinstance(final, list) and final:
            grade = final[0]
        elif isinstance(final, dict):
            grade = final
        else:
            continue
        letter = grade.get("grade", "")
        percentage = grade.get("score", None)
        try:
            percentage = float(percentage)
            percentage = round(percentage, 1) if isfinite(percentage) else None
        except (TypeError, ValueError):
            percentage = None
        if not letter and percentage is None:
            continue
        result.append({
            "course": section.get("course_title", "Unknown"),
            "teacher": "",
            "letter": letter,
            "percentage": percentage,
        })
    return result
