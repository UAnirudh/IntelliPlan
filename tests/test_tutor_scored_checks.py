"""A tutor practice result is server-scored, account-owned, and replay safe."""

from datetime import datetime, timedelta
from uuid import uuid4

import pytest

import App
from adaptive_tutor import checks, store
from adaptive_tutor.engine import build_dashboard, prepare_turn
from primer.catalog import get_item
from App import User, db, bcrypt


@pytest.fixture
def client():
    App.app.config['TESTING'] = True
    App.limiter.enabled = False
    with App.app.test_client() as test_client:
        with App.app.app_context():
            db.create_all()
        yield test_client
    App.limiter.enabled = True


def _sign_in(client, *, age=16, consent=False):
    email = f'tcheck+{uuid4().hex}@example.com'
    with App.app.app_context():
        user = User(email=email, password_hash=bcrypt.generate_password_hash('test-password').decode())
        user.birth_year = datetime.utcnow().year - age if age is not None else None
        user.parent_consent_granted = consent
        db.session.add(user)
        db.session.commit()
        uid = user.id
    with client.session_transaction() as session:
        session['_user_id'] = str(uid)
        session['_fresh'] = True
    return uid


def _grade(client, grade='Grade 7'):
    response = client.post('/api/tutor/adaptive/profile', json={'grade_level': grade})
    assert response.status_code == 200


@pytest.mark.parametrize(('raw', 'expected'), [
    ('Kindergarten', 0), ('k', 0), ('7th grade', 7), ('Grade 11', 11),
    ('12', 12), ('College freshman', 13), ('freshman', None), ('Grade 13', None),
])
def test_grade_parser_uses_an_explicit_k_to_college_level(raw, expected):
    assert checks.parse_grade(raw) == expected



def test_review_policy_blocks_practice_and_preissued_check_mutations(client, monkeypatch):
    from intelliplan.learning import policy

    uid = _sign_in(client, age=20)
    _grade(client, 'Grade 7')
    issued = client.post('/api/tutor/adaptive/check', json={'area': 'math'})
    assert issued.status_code == 200
    challenge = issued.json
    original = policy.decision
    monkeypatch.setattr(policy, 'decision', lambda user, key: (
        (False, 'institution_policy') if key == 'review' else original(user, key)))

    for method, path, data in [
        ('post', '/api/tutor/adaptive/check', {'area': 'math'}),
        ('get', '/api/tutor/adaptive/check/path', None),
        ('post', '/api/tutor/adaptive/check/hint', {'token': challenge['token']}),
        ('post', '/api/tutor/adaptive/check/answer', {
            'token': challenge['token'], 'answer': get_item(challenge['item']['id']).answer}),
    ]:
        response = getattr(client, method)(path, **({'json': data} if data is not None else {}))
        assert response.status_code == 403
        assert response.json['feature'] == 'review'
    with App.app.app_context():
        assert checks._counts(uid) == {}
        assert db.session.execute(checks.HINT.select().where(checks.HINT.c.owner_id == uid)).first() is None


def test_check_requires_signed_in_age_and_parent_consent(client):
    request = {'area': 'math'}
    assert client.post('/api/tutor/adaptive/check', json=request).status_code == 401
    uid = _sign_in(client, age=None)
    assert client.post('/api/tutor/adaptive/check', json=request).status_code == 403
    with App.app.app_context():
        user = db.session.get(User, uid)
        user.birth_year = datetime.utcnow().year - 10
        db.session.commit()
    assert client.post('/api/tutor/adaptive/check', json=request).status_code == 403
    with App.app.app_context():
        user = db.session.get(User, uid)
        user.parent_consent_granted = True
        db.session.commit()
    assert client.post('/api/tutor/adaptive/check', json=request).status_code == 403
    with App.app.app_context():
        user = db.session.get(User, uid)
        user.birth_year = 2000
        db.session.commit()
    _grade(client, 'Grade 3')
    assert client.post('/api/tutor/adaptive/check', json=request).status_code == 200


def test_scored_check_updates_tutor_from_independent_answer_only(client):
    uid = _sign_in(client)
    _grade(client, 'Grade 7')
    challenge = client.post('/api/tutor/adaptive/check', json={'area': 'math'})
    assert challenge.status_code == 200, challenge.json
    assert challenge.json['skill']['grade'] == 7
    assert 'answer' not in challenge.json['item']
    item = get_item(challenge.json['item']['id'])
    reply = client.post('/api/tutor/adaptive/check/answer', json={
        'token': challenge.json['token'], 'answer': item.answer})
    assert reply.status_code == 200, reply.json
    assert reply.json['correct'] is True and reply.json['assisted'] is False
    assert client.post('/api/tutor/adaptive/check/answer', json={
        'token': challenge.json['token'], 'answer': item.answer}).status_code == 409
    with App.app.test_request_context():
        # Bind the signed-in owner while checking the dashboard and tutor path.
        from flask_login import login_user
        login_user(db.session.get(User, uid))
        dashboard = build_dashboard()
        turn = prepare_turn(student_message='[Subject: Math]\nExplain the next step')
    row = next(row for row in dashboard['mastery'] if row['topic'] == challenge.json['skill']['title'])
    assert row['source'] == 'scored_check'
    assert row['independent_correct'] == 1 and row['total_attempts'] == 1
    assert '1 independent correct of 1 checked attempts' in turn['prompt']
    with App.app.app_context():
        stored = db.session.execute(checks.ATTEMPT.select().where(checks.ATTEMPT.c.owner_id == uid)).mappings().all()
    assert len(stored) == 1 and 'answer' not in stored[0]
    assert store.list_mastery(store.get_or_create_profile()['id']) == []


def test_correct_dollar_format_is_recorded_as_independent_practice(client):
    _sign_in(client)
    _grade(client, 'Grade 7')
    challenge = client.post('/api/tutor/adaptive/check', json={
        'area': 'math', 'skill_id': 'g6m0'})
    assert challenge.status_code == 200
    item = get_item(challenge.json['item']['id'])
    response = client.post('/api/tutor/adaptive/check/answer', json={
        'token': challenge.json['token'], 'answer': '$' + item.answer + '.00'})
    assert response.status_code == 200
    assert response.json['correct'] is True
    assert response.json['assisted'] is False
    assert response.json['practice']['independent_correct'] == 1




def test_scored_volume_check_accepts_cubic_centimeter_unit(client):
    _sign_in(client, age=20)
    _grade(client, 'Grade 5')
    challenge = client.post('/api/tutor/adaptive/check', json={'area': 'math', 'skill_id': 'g5m2'}).json
    item = get_item(challenge['item']['id'])
    answer = client.post('/api/tutor/adaptive/check/answer', json={
        'token': challenge['token'], 'answer': item.answer + ' cm³'})
    assert answer.status_code == 200
    assert answer.json['correct'] is True
    assert answer.json['practice']['independent_correct'] == 1


def test_planner_uses_only_permitted_owner_scored_practice(client, monkeypatch):
    from flask_login import login_user
    from intelliplan.learning import policy

    uid = _sign_in(client, age=20)
    _grade(client, 'Grade 7')
    challenge = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    answer = client.post('/api/tutor/adaptive/check/answer', json={
        'token': challenge['token'], 'answer': get_item(challenge['item']['id']).answer})
    assert answer.status_code == 200 and answer.json['correct'] is True
    with App.app.test_request_context():
        user = db.session.get(User, uid)
        user.ai_personalization_opt_in = True
        db.session.add(App.ConceptMastery(user_id=uid, subject='Synthetic', topic='Synthetic',
                                         concept='legacy unverified', mastery_score=1.0))
        db.session.commit()
        login_user(user)
        assert policy.decision(user, 'review')[0]
        result = App._planner_concept_mastery(uid)
        assert challenge['skill']['title'].lower() in result
        assert result[challenge['skill']['title'].lower()] == pytest.approx(2 / 3, abs=.002)
        assert 'legacy unverified' not in result
        assert App._planner_concept_mastery(uid + 1000000) == {}
        original_evidence = checks.evidence
        def revoke_during_read(owner_id, grade):
            rows = original_evidence(owner_id, grade)
            user.ai_personalization_opt_in = False
            db.session.commit()
            return rows
        monkeypatch.setattr(checks, 'evidence', revoke_during_read)
        assert App._planner_concept_mastery(uid) == {}
        monkeypatch.setattr(checks, 'evidence', original_evidence)
        user.ai_personalization_opt_in = False
        assert App._planner_concept_mastery(uid) == {}
        user.ai_personalization_opt_in = True
        monkeypatch.setattr(policy, 'decision', lambda *args: (False, 'restricted'))
        assert App._planner_concept_mastery(uid) == {}


def test_hint_marks_answer_assisted_and_wrong_answer_prompts_repair(client):
    _sign_in(client)
    _grade(client, 'Grade 9')
    challenge = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    hint = client.post('/api/tutor/adaptive/check/hint', json={'token': challenge['token']})
    assert hint.status_code == 200 and hint.json['hint']
    repeated_hint = client.post('/api/tutor/adaptive/check/hint', json={'token': challenge['token']})
    assert repeated_hint.status_code == 200 and repeated_hint.json['hint'] == hint.json['hint']
    item = get_item(challenge['item']['id'])
    answer = client.post('/api/tutor/adaptive/check/answer', json={
        'token': challenge['token'], 'answer': item.answer})
    assert answer.status_code == 200 and answer.json['assisted'] is True
    assert answer.json['practice']['independent_correct'] == 0
    assert client.post('/api/tutor/adaptive/check/hint', json={
        'token': challenge['token']}).status_code == 409
    second = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    bad = client.post('/api/tutor/adaptive/check/answer', json={
        'token': second['token'], 'answer': 'definitely incorrect'})
    assert bad.status_code == 200 and bad.json['correct'] is False
    next_check = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    assert next_check['mode'] == 'repair'
    assert next_check['skill']['id'] == second['skill']['id']
    assert next_check['item']['id'] != second['item']['id']


def test_check_token_is_bound_to_owner_and_grade(client):
    _sign_in(client)
    _grade(client, 'Grade 8')
    challenge = client.post('/api/tutor/adaptive/check', json={'area': 'reading'}).json
    _grade(client, 'Grade 9')
    assert client.post('/api/tutor/adaptive/check/answer', json={
        'token': challenge['token'], 'answer': 'anything'}).status_code == 409
    _sign_in(client)
    _grade(client, 'Grade 8')
    assert client.post('/api/tutor/adaptive/check/hint', json={
        'token': challenge['token']}).status_code == 409


def test_two_misses_offer_a_prior_grade_bridge(client):
    _sign_in(client)
    _grade(client, 'Grade 8')
    first = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    assert client.post('/api/tutor/adaptive/check/answer', json={
        'token': first['token'], 'answer': 'not the answer'}).status_code == 200
    repair = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    assert repair['mode'] == 'repair'
    assert client.post('/api/tutor/adaptive/check/answer', json={
        'token': repair['token'], 'answer': 'not the answer'}).status_code == 200
    bridge = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    assert bridge['mode'] == 'bridge'
    assert bridge['skill']['grade'] == 7


def test_college_check_uses_college_foundation_bank(client):
    _sign_in(client, age=19)
    _grade(client, 'College')
    response = client.post('/api/tutor/adaptive/check', json={'area': 'writing'})
    assert response.status_code == 200
    assert response.json['skill']['grade'] == 13
    assert response.json['item']['id'].startswith('v2g13w')


def test_two_preissued_tokens_cannot_count_the_same_item_twice(client):
    _sign_in(client)
    _grade(client, 'Grade 6')
    first = client.post('/api/tutor/adaptive/check', json={'area': 'reading'}).json
    second = client.post('/api/tutor/adaptive/check', json={'area': 'reading'}).json
    assert first['item']['id'] == second['item']['id']
    assert first['token'] != second['token']
    # A hint applies to this check step even if the page requested a second token.
    assert client.post('/api/tutor/adaptive/check/hint', json={
        'token': first['token']}).status_code == 200
    item = get_item(second['item']['id'])
    credited = client.post('/api/tutor/adaptive/check/answer', json={
        'token': second['token'], 'answer': item.answer})
    assert credited.status_code == 200 and credited.json['assisted'] is True
    duplicate = client.post('/api/tutor/adaptive/check/answer', json={
        'token': first['token'], 'answer': item.answer})
    assert duplicate.status_code == 409


def test_path_returns_account_owned_grade_level_recommendations(client):
    assert client.get('/api/tutor/adaptive/check/path').status_code == 401
    _sign_in(client)
    assert client.get('/api/tutor/adaptive/check/path').status_code == 409
    _grade(client, 'Grade 7')
    path = client.get('/api/tutor/adaptive/check/path')
    assert path.status_code == 200
    assert path.headers['Cache-Control'] == 'private, no-store'
    assert path.json['grade'] == 7
    assert [entry['area'] for entry in path.json['path']] == ['math', 'reading', 'writing']
    assert all(entry['skill']['grade'] == 7 and entry['mode'] == 'diagnostic'
               for entry in path.json['path'])


def test_due_review_precedes_new_skills_and_matches_issued_check(client):
    uid = _sign_in(client)
    _grade(client, 'Grade 7')
    first = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    item = get_item(first['item']['id'])
    assert client.post('/api/tutor/adaptive/check/answer', json={
        'token': first['token'], 'answer': item.answer}).status_code == 200

    # A new skill takes priority while this one is not due for review.
    new_skill = client.get('/api/tutor/adaptive/check/path').json['path'][0]
    assert new_skill['mode'] == 'diagnostic'
    assert new_skill['skill']['id'] != first['skill']['id']

    with App.app.app_context():
        db.session.execute(checks.ATTEMPT.update().where(
            checks.ATTEMPT.c.owner_id == uid).values(
            created_at=datetime.utcnow() - timedelta(days=2)))
        db.session.commit()

    due = client.get('/api/tutor/adaptive/check/path').json['path'][0]
    assert due['mode'] == 'review'
    assert due['skill']['id'] == first['skill']['id']
    assert due['review_due_at']
    next_check = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    assert next_check['mode'] == due['mode']
    assert next_check['skill']['id'] == due['skill']['id']


def test_assisted_success_requests_independent_check_and_does_not_leak(client):
    _sign_in(client)
    _grade(client, 'Grade 9')
    first = client.post('/api/tutor/adaptive/check', json={'area': 'reading'}).json
    assert client.post('/api/tutor/adaptive/check/hint', json={
        'token': first['token']}).status_code == 200
    assert client.post('/api/tutor/adaptive/check/answer', json={
        'token': first['token'], 'answer': get_item(first['item']['id']).answer}).status_code == 200

    path = client.get('/api/tutor/adaptive/check/path').json['path'][1]
    assert path['mode'] == 'independent'
    assert path['skill']['id'] == first['skill']['id']

    _sign_in(client)
    _grade(client, 'Grade 9')
    other = client.get('/api/tutor/adaptive/check/path').json['path'][1]
    assert other['mode'] == 'diagnostic'



def test_stored_practice_requires_distinct_items_for_transfer(client):
    uid = _sign_in(client)
    with App.app.app_context():
        checks.ensure_tables()
        now = datetime.utcnow()
        for index in range(3):
            db.session.execute(checks.ATTEMPT.insert().values(
                owner_id=uid, nonce=uuid4().hex, grade=7, skill_id='g7m0',
                sequence=index, item_id='same', correct=True, assisted=False,
                created_at=now + timedelta(seconds=index)))
        db.session.commit()
        assert checks._practice_evidence(uid)['g7m0']['next_move'] == 'diagnose'
        for index in range(3, 6):
            db.session.execute(checks.ATTEMPT.insert().values(
                owner_id=uid, nonce=uuid4().hex, grade=7, skill_id='g7m0',
                sequence=index, item_id=f'item-{index}', correct=True, assisted=False,
                created_at=now + timedelta(seconds=index)))
        db.session.commit()
        assert checks._practice_evidence(uid)['g7m0']['next_move'] == 'transfer'


def test_repeating_an_answer_early_does_not_extend_the_review_interval(client, monkeypatch):
    uid = _sign_in(client)
    _grade(client, 'Grade 7')
    first = client.post('/api/tutor/adaptive/check', json={'area': 'math'}).json
    assert client.post('/api/tutor/adaptive/check/answer', json={
        'token': first['token'], 'answer': get_item(first['item']['id']).answer}).status_code == 200
    with App.app.app_context():
        db.session.execute(checks.ATTEMPT.insert().values(
            owner_id=uid, nonce=uuid4().hex, grade=7,
            skill_id=first['skill']['id'], sequence=1,
            item_id=first['item']['id'], correct=True, assisted=False,
            created_at=datetime.utcnow()))
        db.session.commit()
        original = checks._skill_ids
        monkeypatch.setattr(checks, '_skill_ids', lambda grade, domain: (
            [first['skill']['id']] if grade == 7 and domain == 'Arithmetic'
            else original(grade, domain)))
        recommendation = checks._recommendation(uid, 7, 'math', checks._counts(uid))
    due_at = datetime.fromisoformat(recommendation['review_due_at'])
    assert recommendation['mode'] == 'practice'
    assert timedelta(hours=23) < due_at - datetime.utcnow() < timedelta(days=2)
