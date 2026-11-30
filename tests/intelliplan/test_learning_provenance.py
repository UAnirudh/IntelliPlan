"""Mirrored feedback must not count the same sitting twice."""

from datetime import datetime

import pytest

from intelliplan.intelligence.behavior import build_behavior_model
from intelliplan.intelligence.estimation import build_estimation_model


NOW = datetime(2026, 1, 1, 12)
SESSION = {'source_session_id': 17, 'estimated': 30, 'actual': 40,
           'started_at': NOW, 'at': NOW, 'completed': True}
MIRROR = {'source_session_id': 17, 'estimated_time': 30, 'actual_time': 40,
          'completed_at': NOW}
INDEPENDENT = {'estimated_time': 20, 'actual_time': 25, 'completed_at': NOW}


def test_behavior_uses_mirror_only_when_session_is_missing():
    model = build_behavior_model([SESSION], [MIRROR, INDEPENDENT], now=NOW)
    assert model.total_weight == pytest.approx(2)
    assert build_behavior_model([], [MIRROR, INDEPENDENT], now=NOW).total_weight == pytest.approx(2)


def test_estimation_uses_mirror_only_when_session_is_usable():
    model = build_estimation_model([MIRROR, INDEPENDENT], [SESSION], now=NOW)
    assert model.global_level.weight == pytest.approx(2)
    invalid_session = {**SESSION, 'estimated': 0}
    model = build_estimation_model([MIRROR, INDEPENDENT], [invalid_session], now=NOW)
    assert model.global_level.weight == pytest.approx(2)


def test_existing_feedback_table_migration_is_additive_and_repeatable():
    from types import SimpleNamespace
    from sqlalchemy import create_engine, inspect, text
    from sqlalchemy.orm import Session
    from intelliplan.migrations import apply_active_session_migrations

    engine = create_engine('sqlite:///:memory:')
    with engine.begin() as connection:
        connection.execute(text('CREATE TABLE task_feedback (id INTEGER PRIMARY KEY, title TEXT)'))
        connection.execute(text("INSERT INTO task_feedback (id, title) VALUES (1, 'synthetic')"))
    with Session(engine) as session:
        db = SimpleNamespace(engine=engine, session=session, create_all=lambda: None)
        apply_active_session_migrations(db)
        apply_active_session_migrations(db)
        assert 'source_session_id' in {c['name'] for c in inspect(engine).get_columns('task_feedback')}
        assert session.execute(text('SELECT title, source_session_id FROM task_feedback')).one() == ('synthetic', None)


def test_existing_active_session_pause_timestamp_migration_is_additive():
    from types import SimpleNamespace
    from sqlalchemy import create_engine, inspect, text
    from sqlalchemy.orm import Session
    from intelliplan.migrations import apply_active_session_migrations

    engine = create_engine('sqlite:///:memory:')
    with engine.begin() as connection:
        connection.execute(text('CREATE TABLE active_sessions (id INTEGER PRIMARY KEY, state TEXT)'))
        connection.execute(text("INSERT INTO active_sessions (id, state) VALUES (1, 'paused')"))
    with Session(engine) as session:
        db = SimpleNamespace(engine=engine, session=session, create_all=lambda: None)
        apply_active_session_migrations(db)
        apply_active_session_migrations(db)
        assert 'paused_at' in {c['name'] for c in inspect(engine).get_columns('active_sessions')}
        assert session.execute(text('SELECT state, paused_at FROM active_sessions')).one() == ('paused', None)
