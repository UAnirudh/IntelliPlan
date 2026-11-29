"""A hint and an answer for the same check must not cross in flight."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event, current_thread

from flask import Flask
from flask_sqlalchemy import SQLAlchemy
from adaptive_tutor import checks
from primer.generated import item_for_skill


def test_answer_and_hint_are_serialized(tmp_path, monkeypatch):
    app = Flask(__name__)
    app.config['SQLALCHEMY_DATABASE_URI'] = f"sqlite:///{(tmp_path / 'checks.db').as_posix()}"
    db = SQLAlchemy(app)
    with app.app_context():
        checks._META.create_all(db.engine)
        app.extensions['tutor_checks_ready'] = True

    item = item_for_skill('g7m0', 0)
    challenge = {'nonce': 'synthetic-check', 'grade': 7, 'skill_id': item.skill_id,
                 'sequence': 0, 'item_id': item.id}
    observed = Event()
    release = Event()
    hint_finished = Event()
    original = checks.hinted

    def pause_answer(*args):
        result = original(*args)
        if current_thread().name.startswith('answer-worker'):
            observed.set()
            assert release.wait(5)
        return result

    monkeypatch.setattr(checks, 'hinted', pause_answer)

    def submit_answer():
        with app.app_context():
            return checks.answer(1, challenge, item.answer)

    def request_hint():
        try:
            with app.app_context():
                return checks.reveal_hint(1, challenge)
        finally:
            hint_finished.set()

    with ThreadPoolExecutor(max_workers=1, thread_name_prefix='answer-worker') as answer_pool, \
         ThreadPoolExecutor(max_workers=1, thread_name_prefix='hint-worker') as hint_pool:
        answer_future = answer_pool.submit(submit_answer)
        try:
            assert observed.wait(5)
            hint_future = hint_pool.submit(request_hint)
            # The hint must wait for the answer transaction to finish.
            assert not hint_finished.wait(0.25)
        finally:
            release.set()
        assert answer_future.result(timeout=5)['assisted'] is False
        try:
            hint_future.result(timeout=5)
        except ValueError as exc:
            assert 'already been answered' in str(exc)
        else:
            raise AssertionError('A hint must not be revealed after the answer was saved')
    with app.app_context():
        assert db.session.execute(checks.CHECK_LOCK.select()).all() == []


def test_hint_first_is_recorded_before_the_answer(tmp_path, monkeypatch):
    app = Flask(__name__)
    app.config['SQLALCHEMY_DATABASE_URI'] = f"sqlite:///{(tmp_path / 'checks.db').as_posix()}"
    db = SQLAlchemy(app)
    with app.app_context():
        checks._META.create_all(db.engine)
        app.extensions['tutor_checks_ready'] = True

    item = item_for_skill('g7m0', 0)
    challenge = {'nonce': 'synthetic-check', 'grade': 7, 'skill_id': item.skill_id,
                 'sequence': 0, 'item_id': item.id}
    locked = Event()
    release = Event()
    answer_finished = Event()
    original = checks._lock_check_owner

    def pause_hint(owner_id):
        original(owner_id)
        if current_thread().name.startswith('hint-worker'):
            locked.set()
            assert release.wait(5)

    monkeypatch.setattr(checks, '_lock_check_owner', pause_hint)

    def request_hint():
        with app.app_context():
            return checks.reveal_hint(1, challenge)

    def submit_answer():
        try:
            with app.app_context():
                return checks.answer(1, challenge, item.answer)
        finally:
            answer_finished.set()

    with ThreadPoolExecutor(max_workers=1, thread_name_prefix='hint-worker') as hint_pool, \
         ThreadPoolExecutor(max_workers=1, thread_name_prefix='answer-worker') as answer_pool:
        hint_future = hint_pool.submit(request_hint)
        try:
            assert locked.wait(5)
            answer_future = answer_pool.submit(submit_answer)
            assert not answer_finished.wait(0.25)
        finally:
            release.set()
        assert hint_future.result(timeout=5) == item.hint
        assert answer_future.result(timeout=5)['assisted'] is True
    with app.app_context():
        assert db.session.execute(checks.CHECK_LOCK.select()).all() == []
