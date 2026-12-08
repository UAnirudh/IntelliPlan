"""Report incomplete connector reads without changing their normal return shape."""
from contextvars import ContextVar
from contextlib import contextmanager

_reporter = ContextVar('lms_sync_incomplete_reporter', default=None)


def deadline_identity(row):
    """Identify a source row without confusing missing IDs with real ones."""
    source, identity = row.get('source'), row.get('id')
    if not isinstance(source, str) or not source.strip() or type(identity) not in (str, int):
        return None
    identity = str(identity).strip()
    if not identity or identity in {'gc-', 'mdl-', 'bb-'} or (identity.startswith('bb-') and identity.endswith('-')):
        return None
    course = row.get('course_id')
    url = row.get('assignment_url') if source == 'canvas' else None
    if course is not None and type(course) not in (str, int):
        return None
    if url is not None and not isinstance(url, str):
        return None
    return (source, identity, str(course or ''), url or '')


def incomplete():
    reporter = _reporter.get()
    if reporter is not None:
        reporter()


@contextmanager
def capture(reporter):
    token = _reporter.set(reporter)
    try:
        yield
    finally:
        _reporter.reset(token)
