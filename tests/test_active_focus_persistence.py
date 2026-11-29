"""Real study persistence keeps cumulative observations across restarts."""
from uuid import uuid4

import pytest

import App
from db_test_support import delete_identities_for
import active_glue
from intelliplan.learning import policy


@pytest.fixture
def study():
    previous = App.limiter.enabled
    App.limiter.enabled = False
    with App.app.app_context():
        App.db.create_all()
        user = App.User(email=f'focus-{uuid4().hex}@example.test', password_hash='x', birth_year=2000)
        App.db.session.add(user)
        App.db.session.commit()
        uid = user.id
        App._get_or_create_identity(uid).completed = True
        App.db.session.commit()
    client = App.app.test_client()
    with client.session_transaction() as session:
        session['_user_id'] = str(uid)
        session['_fresh'] = True
    response = client.post('/api/active/start', json={'title': 'Practice', 'planned_minutes': 25})
    assert response.status_code == 201
    sid = response.get_json()['session']['id']
    yield client, sid
    with App.app.app_context():
        models = policy.models()
        org_ids = [m.organization_id for m in models['Membership'].query.filter_by(user_id=uid)]
        models['Membership'].query.filter_by(user_id=uid).delete()
        if org_ids:
            models['Organization'].query.filter(models['Organization'].id.in_(org_ids)).delete(synchronize_session=False)
        App.ActiveFocusSample.query.filter_by(session_id=sid).delete()
        App.ActiveSession.query.filter_by(id=sid).delete()
        delete_identities_for(App.User.query.filter_by(id=uid))
        App.User.query.filter_by(id=uid).delete()
        App.db.session.commit()
    App.limiter.enabled = previous


@pytest.fixture
def guest_study():
    previous = App.limiter.enabled
    App.limiter.enabled = False
    guest_id = f'guest-{uuid4().hex}'
    with App.app.app_context():
        App.db.create_all()
    client = App.app.test_client()
    with client.session_transaction() as session:
        session['guest_id'] = guest_id
    response = client.post('/api/active/start', json={'title': 'Practice', 'planned_minutes': 25})
    assert response.status_code == 201
    sid = response.get_json()['session']['id']
    yield client, sid, guest_id
    with App.app.app_context():
        session_ids = [row.id for row in App.ActiveSession.query.filter_by(guest_session_id=guest_id).all()]
        if session_ids:
            App.ActiveFocusSample.query.filter(App.ActiveFocusSample.session_id.in_(session_ids)).delete(
                synchronize_session=False)
            App.ActiveSession.query.filter(App.ActiveSession.id.in_(session_ids)).delete(synchronize_session=False)
        App.db.session.commit()
    App.limiter.enabled = previous


def summary(samples, present, away=0):
    return {'samples': samples, 'present': present, 'away': away, 'absent': 0,
            'distraction_events': 1, 'longest_streak_seconds': 20}


def test_delayed_heartbeat_cannot_reopen_a_finished_session(study, monkeypatch):
    from intelliplan.repositories.active_sessions import ActiveSessionRepository

    client, sid = study
    original = ActiveSessionRepository.update_progress

    def finish_before_heartbeat(repo, row, **kwargs):
        # Simulate a finish committing after the endpoint read the row.
        App.db.session.query(App.ActiveSession).filter_by(id=sid).update(
            {'state': 'completed', 'completed_work': True}, synchronize_session=False)
        App.db.session.commit()
        return original(repo, row, **kwargs)

    monkeypatch.setattr(ActiveSessionRepository, 'update_progress', finish_before_heartbeat)
    response = client.post(f'/api/active/{sid}/heartbeat', json={'state': 'running'})
    assert response.status_code == 409
    with App.app.app_context():
        row = App.db.session.get(App.ActiveSession, sid)
        assert row.state == 'completed' and row.completed_work is True


def test_concurrent_heartbeat_snapshots_cannot_reduce_recorded_time(study):
    from sqlalchemy.orm import Session
    from intelliplan.repositories.active_sessions import ActiveSessionRepository

    _, sid = study
    with App.app.app_context(), Session(App.db.engine) as first, Session(App.db.engine) as second:
        stale = first.get(App.ActiveSession, sid)
        newer = second.get(App.ActiveSession, sid)
        repo_first = ActiveSessionRepository(App.ActiveSession, App.ActiveFocusSample, first)
        repo_second = ActiveSessionRepository(App.ActiveSession, App.ActiveFocusSample, second)
        repo_second.update_progress(newer, active_seconds=120, paused_seconds=30, pause_count=2)
        repo_first.update_progress(stale, active_seconds=60, paused_seconds=10, pause_count=1)
        first.refresh(stale)
        assert (stale.active_seconds, stale.paused_seconds, stale.pause_count) == (120, 30, 2)


def test_overlapping_finish_does_not_overwrite_or_replay_feedback(study, monkeypatch):
    from unittest.mock import Mock
    from intelliplan.repositories.active_sessions import ActiveSessionRepository

    client, sid = study
    original = ActiveSessionRepository.finish
    mirror = Mock()
    monkeypatch.setattr(active_glue, '_mirror_task_feedback', mirror)

    def another_finish_wins(repo, row, **kwargs):
        App.db.session.query(App.ActiveSession).filter_by(id=sid).update(
            {'state': 'completed', 'completed_work': True}, synchronize_session=False)
        App.db.session.commit()
        return original(repo, row, **kwargs)

    monkeypatch.setattr(ActiveSessionRepository, 'finish', another_finish_wins)
    response = client.post(f'/api/active/{sid}/finish', json={'completed': False})
    assert response.status_code == 200
    assert response.json['session']['state'] == 'completed'
    assert response.json['session']['completed_work'] is True
    mirror.assert_not_called()


def test_stale_session_sweep_cannot_expire_a_finished_session(study, monkeypatch):
    from intelliplan.repositories.active_sessions import ActiveSessionRepository

    _, sid = study
    with App.app.app_context():
        repo = ActiveSessionRepository(App.ActiveSession, App.ActiveFocusSample, App.db.session)
        row = App.db.session.get(App.ActiveSession, sid)
        original_scope = repo._scope

        class RacingQuery:
            def __init__(self, query):
                self.query = query

            def finish_elsewhere(self):
                App.db.session.query(App.ActiveSession).filter_by(id=sid).update(
                    {'state': 'completed', 'completed_work': True}, synchronize_session=False)
                App.db.session.commit()

            def all(self):
                rows = self.query.all()
                self.finish_elsewhere()
                return rows

            def update(self, *args, **kwargs):
                self.finish_elsewhere()
                return self.query.update(*args, **kwargs)

        monkeypatch.setattr(repo, '_scope', lambda query, uid, gid: RacingQuery(original_scope(query, uid, gid)))
        assert repo.expire_stale(user_id=row.user_id, guest_id=None, force=True) == 0
        App.db.session.refresh(row)
        assert row.state == 'completed' and row.completed_work is True


def test_late_opt_in_pause_resume_and_delayed_packets_preserve_saved_counts(study):
    client, sid = study
    path = f'/api/active/{sid}/heartbeat'
    assert client.post(path, json={'focus': {'summary': summary(30, 25, 5)}}).status_code == 200
    with App.app.app_context():
        assert App.db.session.get(App.ActiveSession, sid).focus_samples == 0
    first = client.post(path, json={'enable_focus': True, 'focus': {
        'offset_seconds': 60, 'summary': summary(30, 25, 5)}})
    assert first.get_json()['session']['focus']['samples'] == 30
    client.post(path, json={'state': 'paused', 'focus': {'summary': summary(30, 25, 5)}})
    resumed = client.post(path, json={'state': 'running', 'focus': {
        'offset_seconds': 180, 'summary': summary(35, 30, 5)}})
    assert resumed.get_json()['session']['focus']['samples'] == 35
    assert resumed.get_json()['session']['focus']['present'] == 30
    delayed = client.post(path, json={'focus': {'summary': summary(5, 5)}})
    assert delayed.get_json()['session']['focus']['samples'] == 35
    restored = client.get('/api/active/current').get_json()['session']['focus']
    assert (restored['samples'], restored['present'], restored['away']) == (35, 30, 5)


def test_signed_in_student_can_use_focus_check_ins(study):
    client, sid = study
    permission = client.get('/api/active/focus-permission').get_json()
    assert permission == {'allowed': True, 'reason': None}
    response = client.post(f'/api/active/{sid}/heartbeat', json={
        'enable_focus': True, 'focus': {'summary': summary(4, 3, 1)}})
    assert response.get_json()['focus_allowed'] is True
    assert response.get_json()['session']['focus']['samples'] == 4


def test_guest_timer_works_but_focus_check_ins_require_sign_in(guest_study):
    client, sid, guest_id = guest_study
    with App.app.app_context():
        guest_session = App.db.session.get(App.ActiveSession, sid)
        assert guest_session.guest_session_id == guest_id
        assert guest_session.focus_enabled is False
    assert client.get('/api/active/focus-permission').get_json() == {
        'allowed': False, 'reason': 'sign_in_required'}

    for view in ('desktop', 'phone'):
        html = client.get(f'/active?view={view}').get_data(as_text=True)
        checkbox = html[html.index('id="ipaFocusToggle"'):].split('>', 1)[0]
        assert 'disabled' in checkbox
        assert 'Sign in to enable camera check-ins' in html
        assert 'href="/login?next=%2Factive"' in html
        assert 'id="ipaCameraSource"' not in html
        assert 'id="ipaStart"' in html

    started = client.post('/api/active/start', json={
        'title': 'Another session', 'planned_minutes': 25, 'focus_enabled': True})
    assert started.status_code == 201
    assert started.get_json()['focus_allowed'] is False
    assert started.get_json()['focus_reason'] == 'sign_in_required'
    assert started.get_json()['session']['focus']['enabled'] is False
    sid = started.get_json()['session']['id']

    response = client.post(f'/api/active/{sid}/heartbeat', json={
        'enable_focus': True, 'state': 'paused',
        'focus': {'summary': summary(30, 25, 5)}})
    data = response.get_json()
    assert data['session']['state'] == 'paused'
    assert data['focus_allowed'] is False
    assert data['focus_reason'] == 'sign_in_required'
    assert data['session']['focus']['enabled'] is False
    assert data['session']['focus']['samples'] == 0


def test_database_update_uses_current_counts_instead_of_stale_loaded_row(study):
    _, sid = study
    with App.app.app_context():
        row = App.db.session.get(App.ActiveSession, sid)
        # Simulate another worker saving a later summary while this worker's
        # already-loaded ORM instance still has the original zero counters.
        App.db.session.execute(App.db.update(App.ActiveSession).where(App.ActiveSession.id == sid).values(
            focus_samples=40, focus_present_samples=30, focus_away_samples=10,
        ).execution_options(synchronize_session=False))
        active_glue._get_repository().apply_focus_summary(
            row, samples=5, present=5, away=0, absent=0, distraction_events=0,
            longest_streak_seconds=0,
        )
        assert (row.focus_samples, row.focus_present_samples, row.focus_away_samples) == (40, 30, 10)


def deny_focus(study):
    _, sid = study
    with App.app.app_context():
        uid = App.db.session.get(App.ActiveSession, sid).user_id
        models = policy.models()
        org = models['Organization'](name='Camera policy fixture', kind='school',
                                     policy={'study': True, 'focus': False})
        App.db.session.add(org)
        App.db.session.flush()
        App.db.session.add(models['Membership'](user_id=uid, organization_id=org.id, role='student'))
        App.db.session.commit()
    policy.invalidate_cache()


def test_school_focus_denial_disables_camera_but_keeps_timer_usable(study):
    client, sid = study
    deny_focus(study)
    assert client.get('/api/active/focus-permission').get_json() == {
        'allowed': False, 'reason': 'restricted'}
    for view in ('desktop', 'phone'):
        html = client.get(f'/active?view={view}').get_data(as_text=True)
        checkbox = html[html.index('id="ipaFocusToggle"'):].split('>', 1)[0]
        assert 'disabled' in checkbox
        assert 'id="ipaCameraSource"' not in html
    response = client.post(f'/api/active/{sid}/heartbeat', json={
        'enable_focus': True, 'state': 'paused', 'focus': {'summary': summary(30, 25, 5)}})
    assert response.status_code == 200
    assert response.get_json()['focus_allowed'] is False
    assert response.get_json()['session']['state'] == 'paused'
    assert response.get_json()['session']['focus']['samples'] == 0


def test_legacy_account_without_age_can_resume_timer_without_media(study):
    client, sid = study
    with App.app.app_context():
        uid = App.db.session.get(App.ActiveSession, sid).user_id
        App.db.session.get(App.User, uid).birth_year = None
        App.db.session.commit()
    data = client.get('/api/active/current').get_json()
    assert data['session']['id'] == sid
    assert data['focus_allowed'] is False
    assert client.get('/api/active/focus-permission').get_json()['allowed'] is False
    assert client.post('/api/active/camera-pairs', json={'share_video': True}).status_code == 403
    response = client.post(f'/api/active/{sid}/heartbeat', json={
        'enable_focus': True, 'focus': {'summary': summary(10, 8, 2)}})
    assert response.get_json()['session']['focus']['samples'] == 0


def test_revocation_stops_new_counts_and_does_not_erase_earlier_counts(study):
    client, sid = study
    path = f'/api/active/{sid}/heartbeat'
    client.post(path, json={'enable_focus': True, 'focus': {'summary': summary(30, 25, 5)}})
    deny_focus(study)
    response = client.post(path, json={'focus': {'summary': summary(99, 90, 9)}})
    assert response.get_json()['focus_allowed'] is False
    assert response.get_json()['session']['focus']['samples'] == 30


def test_revocation_during_progress_save_keeps_timer_but_discards_new_counts(study, monkeypatch):
    client, sid = study
    path = f'/api/active/{sid}/heartbeat'
    client.post(path, json={'enable_focus': True, 'focus': {'summary': summary(30, 25, 5)}})
    original = active_glue.ActiveSessionRepository.update_progress
    def revoke_after_progress(repo, row, **kwargs):
        result = original(repo, row, **kwargs)
        deny_focus(study)
        return result
    monkeypatch.setattr(active_glue.ActiveSessionRepository, 'update_progress', revoke_after_progress)
    response = client.post(path, json={'state': 'paused', 'focus': {'summary': summary(99, 90, 9)}})
    assert response.status_code == 200
    assert response.get_json()['session']['state'] == 'paused'
    assert response.get_json()['focus_allowed'] is False
    assert response.get_json()['session']['focus']['samples'] == 30
    response = client.post(f'/api/active/{sid}/finish', json={
        'completed': True, 'focus': {'summary': summary(99, 90, 9)}})
    assert response.status_code == 200
    assert response.get_json()['session']['focus']['samples'] == 30
