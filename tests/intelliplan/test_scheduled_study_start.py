from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Barrier, Event
from types import SimpleNamespace

import pytest
from flask import Flask, session
from flask_sqlalchemy import SQLAlchemy

from intelliplan.api import active
from intelliplan.models.active_session import register
from intelliplan.repositories import active_sessions
from intelliplan.services.scheduled_study import due_study_block


DUE = datetime(2026, 6, 1, 16, 30, 40)
PREFERENCE = '/api/active/scheduled-start/preference'
START = '/api/active/scheduled-start'
OFFER = '/api/active/scheduled-offer'
OFFER_SCOPE = 'X-IntelliPlan-Study-Offer-Scope'


def schedule(day='2026-06-01', slot='9:30 AM - 10:00 AM', **changes):
    return [{'date': day, 'blocks': [{
        'block_id': 'synthetic-block', 'assignment': 'Synthetic study block',
        'duration_minutes': 30, 'time_slot': slot, **changes,
    }]}]


@pytest.fixture
def api(tmp_path, monkeypatch):
    app = Flask(__name__)
    app.config.update(TESTING=True, SECRET_KEY='synthetic-only',
                      SQLALCHEMY_DATABASE_URI='sqlite:///' + (tmp_path / 'scheduled.db').as_posix())
    db = SQLAlchemy(app)

    class User(db.Model):
        __tablename__ = 'users'
        id = db.Column(db.Integer, primary_key=True)
        mode = db.Column(db.String, default='ask')

    StudySession, Focus = register(db)
    with app.app_context():
        db.create_all()
        db.session.add_all([User(id=1), User(id=2)])
        db.session.commit()
    state = SimpleNamespace(allowed=True, zone='America/Los_Angeles', plan=schedule(), now=DUE,
                            after_opt_out_write=None, after_preference_read=None)
    monkeypatch.setattr(active, 'utcnow', lambda: state.now)
    monkeypatch.setattr(active_sessions, 'utcnow', lambda: state.now)
    def repository():
        return active_sessions.ActiveSessionRepository(StudySession, Focus, db.session)

    def get_config(uid):
        user = User.query.populate_existing().filter_by(id=uid).one()
        if state.after_preference_read is not None:
            state.after_preference_read(user.mode)
        return user.mode, state.zone

    def set_preference(uid, mode):
        with repository().serialize_start_preference(uid):
            User.query.filter_by(id=uid).update({'mode': mode}, synchronize_session=False)
            if mode == 'ask' and state.after_opt_out_write is not None:
                state.after_opt_out_write()
            # Mirrors SQLAccounts.set_preferences' durable write under the owner lock.
            db.session.commit()

    app.register_blueprint(active.create_active_blueprint(active.ActiveDeps(
        get_repository=repository,
        current_user_id=lambda: session.get('synthetic_user'),
        guest_session_id=lambda: None,
        get_plan=lambda: active.ActivePlan({'schedule': state.plan}, 'a' * 64),
        get_scheduled_config=get_config,
        set_scheduled_mode=set_preference,
        scheduled_allowed=lambda: state.allowed,
    )))

    def client_for(uid=None):
        client = app.test_client()
        with client.session_transaction() as cookie:
            cookie['synthetic_user'] = uid
            cookie['_id'] = 'synthetic-session'
        return client

    def count():
        with app.app_context():
            return StudySession.query.count()

    return state, client_for, count


def set_mode(client, mode):
    proof = client.get(PREFERENCE).get_json()['proof']
    return client.post(PREFERENCE, json={'mode': mode, 'proof': proof})


def test_start_requires_sign_in_and_an_explicit_preference_bound_to_that_account(api):
    _, client_for, count = api
    guest = client_for()
    assert guest.get(PREFERENCE).status_code == 401
    assert guest.post(START).status_code == 401
    first = client_for(1)
    other = client_for(2)
    before = first.get(PREFERENCE)
    assert before.get_json()['mode'] == 'ask'
    assert before.headers['Cache-Control'] == 'no-store'
    proof = before.get_json()['proof']
    assert other.post(PREFERENCE, json={'mode': 'auto', 'proof': proof}).status_code == 409
    assert first.post(START, json={'mode': 'auto'}).get_json() == {'started': False}
    assert set_mode(first, 'auto').status_code == 200
    assert other.get(PREFERENCE).get_json()['mode'] == 'ask'
    started = first.post(START, json={'title': 'Forged', 'planned_minutes': 2, 'focus_enabled': True})
    assert started.status_code == 201
    assert started.get_json()['session']['title'] == 'Synthetic study block'
    assert started.get_json()['session']['planned_minutes'] == 30
    assert count() == 1


def test_study_offer_is_read_only_and_requires_the_current_account_scope(api):
    state, client_for, count = api
    assert client_for().get(OFFER).status_code == 401
    state.now = DUE - timedelta(minutes=7)
    first = client_for(1)
    second = client_for(2)
    initial = first.get(OFFER)
    scope = initial.get_json()['scope']
    assert initial.get_json()['offer'] is None
    assert initial.headers['Cache-Control'] == 'no-store'
    assert client_for(1).get(OFFER).get_json()['scope'] == scope
    assert second.get(OFFER, headers={OFFER_SCOPE: scope}).get_json()['offer'] is None
    assert second.get(OFFER).get_json()['scope'] != scope
    upcoming = first.get(OFFER, headers={OFFER_SCOPE: scope}).get_json()['offer']
    assert len(bytes.fromhex(upcoming.pop('occurrence'))) == 32
    assert upcoming == {
        'block': 'synthetic-block', 'date': '2026-06-01', 'revision': 'a' * 64,
        'seconds_until': 380, 'seconds_remaining': 470,
    }
    assert count() == 0
    assert set_mode(first, 'auto').status_code == 200
    assert first.get(OFFER, headers={OFFER_SCOPE: scope}).get_json()['offer'] is None
    state.allowed = False
    assert first.get(OFFER, headers={OFFER_SCOPE: scope}).get_json() == {'available': False}


def test_offer_occurrence_tracks_rescheduling(api):
    state, client_for, count = api
    state.now = DUE - timedelta(minutes=7)

    def occurrence(uid):
        client = client_for(uid)
        scope = client.get(OFFER).get_json()['scope']
        return client.get(OFFER, headers={OFFER_SCOPE: scope}).get_json()['offer']['occurrence']

    original = occurrence(1)
    assert len(original) == 64
    assert occurrence(2) != original
    state.now += timedelta(minutes=1)
    state.plan = schedule(assignment='Synthetic title')
    assert occurrence(1) == original
    state.plan = schedule(slot='9:35 AM - 10:05 AM')
    assert occurrence(1) != original
    assert count() == 0


def test_study_offer_ignores_stale_ambiguous_and_active_sessions(api):
    state, client_for, count = api
    client = client_for(1)
    scope = client.get(OFFER).get_json()['scope']
    headers = {OFFER_SCOPE: scope}
    state.now = DUE + timedelta(minutes=2)
    assert client.get(OFFER, headers=headers).get_json()['offer'] is None
    state.now = DUE
    state.plan[0]['blocks'] += schedule(block_id='same-time')[0]['blocks']
    assert client.get(OFFER, headers=headers).get_json()['offer'] is None
    state.plan = schedule()
    assert client.get(OFFER, headers=headers).get_json()['offer'] is not None
    assert client.post('/api/active/start', json={'title': 'Current synthetic session', 'planned_minutes': 10}).status_code == 201
    assert client.get(OFFER, headers=headers).get_json()['offer'] is None
    assert count() == 1


def test_distinct_sql_workers_start_once_and_never_restart_the_abandoned_block(api):
    _, client_for, count = api
    clients = [client_for(1) for _ in range(2)]
    assert set_mode(clients[0], 'auto').status_code == 200
    ready = Barrier(2)

    def try_start(client):
        ready.wait(timeout=5)
        return client.post(START)

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(try_start, clients))
    assert sorted(response.status_code for response in responses) == [200, 201]
    row = next(result.get_json()['session'] for result in responses if result.status_code == 201)
    assert clients[0].post(f"/api/active/{row['id']}/finish", json={'completed': False}).status_code == 200
    assert clients[1].post(START).get_json() == {'started': False}
    assert count() == 1


def test_start_waits_for_concurrent_opt_out_then_rechecks_the_committed_mode(api):
    state, client_for, count = api
    first, second = client_for(1), client_for(1)
    assert set_mode(first, 'auto').status_code == 200
    proof = first.get(PREFERENCE).get_json()['proof']
    write_held = Event()
    read_old_mode = Event()
    allow_commit = Event()

    def hold_write():
        write_held.set()
        assert allow_commit.wait(5)

    def observe_read(mode):
        if write_held.is_set() and mode == 'auto':
            read_old_mode.set()

    state.after_opt_out_write = hold_write
    state.after_preference_read = observe_read
    with ThreadPoolExecutor(max_workers=2) as pool:
        opt_out = pool.submit(first.post, PREFERENCE, json={'mode': 'ask', 'proof': proof})
        try:
            assert write_held.wait(5)
            start = pool.submit(second.post, START)
            assert read_old_mode.wait(5)
        finally:
            allow_commit.set()
        assert opt_out.result(timeout=5).get_json()['mode'] == 'ask'
        assert start.result(timeout=5).get_json() == {'started': False}
    assert count() == 0


def test_running_session_is_preserved_and_authorization_or_clock_loss_blocks_start(api):
    state, client_for, count = api
    client = client_for(1)
    assert set_mode(client, 'auto').status_code == 200
    state.allowed = False
    assert client.post(START).get_json() == {'started': False}
    assert set_mode(client, 'auto').status_code == 403
    assert set_mode(client, 'ask').status_code == 200
    state.allowed = True
    state.zone = ''
    assert set_mode(client, 'auto').status_code == 403
    state.zone = 'America/Los_Angeles'
    assert set_mode(client, 'auto').status_code == 200
    state.now = DUE + timedelta(minutes=3)
    assert client.post(START).get_json() == {'started': False}
    state.now = DUE
    existing = client.post('/api/active/start', json={'title': 'Current manual session', 'planned_minutes': 15})
    assert existing.status_code == 201
    assert client.post(START).get_json() == {'started': False}
    assert client.get('/api/active/current').get_json()['session']['id'] == existing.get_json()['session']['id']
    assert count() == 1


@pytest.mark.parametrize('now', [datetime(2026, 11, 1, 8, 30), datetime(2026, 11, 1, 9, 30)])
def test_repeated_dst_hour_never_auto_starts(now):
    assert due_study_block(schedule('2026-11-01', '1:30 AM - 2:00 AM'), 'America/Los_Angeles', now) is None


def test_missing_dst_hour_and_overlapping_blocks_never_auto_start():
    assert due_study_block(schedule('2026-03-08', '2:30 AM - 3:00 AM'),
                           'America/Los_Angeles', datetime(2026, 3, 8, 10, 30)) is None
    overlap = schedule()
    overlap[0]['blocks'] += schedule(slot='9:00 AM - 9:45 AM', block_id='previous')[0]['blocks']
    assert due_study_block(overlap, 'America/Los_Angeles', DUE) is None
    assert due_study_block(schedule(), 'UTC', DUE) is None
    assert due_study_block(schedule(), 'America/Los_Angeles', DUE).block_id == 'synthetic-block'


@pytest.mark.parametrize('revocation', ['logout', 'epoch', 'policy'])
def test_app_rechecks_session_and_policy_at_the_actual_write_boundary(monkeypatch, revocation):
    from uuid import uuid4

    import App
    import active_glue
    from db_test_support import delete_identities_for
    from intelliplan.learning import policy

    with App.app.app_context():
        user = App.User(email=f'scheduled-{uuid4().hex}@example.test', password_hash='synthetic', birth_year=2000)
        App.db.session.add(user)
        App.db.session.commit()
        uid = user.id
        App._get_or_create_identity(uid).completed = True
        App.db.session.add(App.UserStreak(user_id=uid, timezone='America/Los_Angeles'))
        App.db.session.commit()

    def active_plan(owner):
        assert owner == uid
        return SimpleNamespace(id=23, schedule_data={'schedule': schedule()}, progress_json={})

    monkeypatch.setitem(App.app.extensions, 'schedule_plan_repository', SimpleNamespace(active=active_plan))
    monkeypatch.setattr(active, 'utcnow', lambda: DUE)
    monkeypatch.setattr(active_sessions, 'utcnow', lambda: DUE)
    monkeypatch.setattr(App.limiter, 'enabled', False)
    client = App.app.test_client()
    with client.session_transaction() as cookie:
        cookie['_user_id'] = str(uid)
        cookie['_fresh'] = True
        cookie['session_epoch'] = 0

    original_start = active_sessions.ActiveSessionRepository.start

    def revoke_before_insert(repo, **kwargs):
        check = kwargs['confirm_scheduled']

        def recheck():
            with monkeypatch.context() as patch:
                if revocation == 'logout':
                    patch.setattr(App.app.session_interface, '_retrieve_session_data', lambda sid: None)
                elif revocation == 'epoch':
                    patch.setattr(active_glue, '_scheduled_account', lambda uid: SimpleNamespace(
                        scheduled_study_start='auto', session_epoch=1))
                else:
                    patch.setattr(policy, 'decision', lambda user, feature: (False, 'restricted'))
                return check()

        return original_start(repo, **{**kwargs, 'confirm_scheduled': recheck})

    try:
        assert client.get(PREFERENCE).get_json()['available'] is True
        assert set_mode(client, 'auto').status_code == 200
        monkeypatch.setattr(active_sessions.ActiveSessionRepository, 'start', revoke_before_insert)
        assert client.post(START).get_json() == {'started': False}
        with App.app.app_context():
            assert App.ActiveSession.query.filter_by(user_id=uid).count() == 0
    finally:
        with App.app.app_context():
            App.ActiveSession.query.filter_by(user_id=uid).delete()
            App.UserStreak.query.filter_by(user_id=uid).delete()
            delete_identities_for(App.User.query.filter_by(id=uid))
            App.User.query.filter_by(id=uid).delete()
            App.db.session.commit()


def test_mongo_opt_out_is_retained_if_sql_lock_release_rolls_back(monkeypatch):
    import mongomock

    import App
    import active_glue
    from intelliplan.persistence.mongo import MongoStore
    from intelliplan.persistence.mongo_accounts import MongoAccounts

    database_client = mongomock.MongoClient()
    backend = MongoStore('mongodb://fixture', 'scheduled-accounts',
                         client_factory=lambda *args, **kwargs: database_client)
    backend.database.users.insert_one({'id': 42, 'scheduled_study_start': 'auto'})
    accounts = MongoAccounts(backend)
    monkeypatch.setattr(App, 'account_repository', lambda: accounts)

    def rollback_sql_write():
        raise RuntimeError('Synthetic SQL commit interruption')

    with App.app.app_context():
        monkeypatch.setattr(App.db.session, 'commit', rollback_sql_write)
        with pytest.raises(RuntimeError, match='SQL commit interruption'):
            active_glue._set_scheduled_mode(42, 'ask')
        assert accounts.get(42).scheduled_study_start == 'ask'
