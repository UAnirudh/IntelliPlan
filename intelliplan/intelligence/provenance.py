"""Avoid counting an explicitly linked session and its feedback mirror twice."""

from collections.abc import Iterable, Mapping
from typing import Any, Callable


def independent_feedback(feedback_rows: Iterable[Mapping[str, Any]] | None,
                         session_rows: Iterable[Mapping[str, Any]],
                         session_is_usable: Callable[[Mapping[str, Any]], bool]) -> list[Mapping[str, Any]]:
    represented = {
        str(row['source_session_id']) for row in session_rows
        if isinstance(row, Mapping) and row.get('source_session_id') is not None
        and session_is_usable(row)
    }
    return [row for row in feedback_rows or () if isinstance(row, Mapping) and (
        row.get('source_session_id') is None or str(row['source_session_id']) not in represented)]
