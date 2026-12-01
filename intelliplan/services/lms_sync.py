"""Report incomplete connector reads without changing their normal return shape."""
from contextvars import ContextVar
from contextlib import contextmanager

_reporter = ContextVar('lms_sync_incomplete_reporter', default=None)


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
