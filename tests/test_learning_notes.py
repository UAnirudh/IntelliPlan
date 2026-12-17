"""Exercise opt-in notes through the same routes on both account stores."""
import json
from pathlib import Path
import re
from uuid import uuid4

from jinja2 import ChoiceLoader, DictLoader, FileSystemLoader

from intelliplan.api import learning_notes
from intelliplan.api.learning_notes import learning_notes_bp
from intelliplan.learning import policy
from tests.test_accounts_repository import account_app


PATH = '/settings/learning-notes'
TEMPLATES = Path(__file__).resolve().parents[1] / 'Main_Project' / 'templates'


def clients(account_app, monkeypatch):
    app, repo, _passwords = account_app
    app.register_blueprint(learning_notes_bp)
    app.add_url_rule('/login', endpoint='login', view_func=lambda: 'Sign in')
    app.add_url_rule('/settings', endpoint='settings', view_func=lambda: 'Settings')
    app.jinja_loader = ChoiceLoader([
        DictLoader({'base.html': '{% block head_extra %}{% endblock %}{% block content %}{% endblock %}'}),
        FileSystemLoader(TEMPLATES),
    ])
    permitted = {'notes': True}
    monkeypatch.setattr(policy, 'decision', lambda user, key: (permitted['notes'], 'synthetic'))
    users = [repo.create(email=f'notes{number}@example.test', password_hash='synthetic') for number in (1, 2)]
    browsers = [app.test_client(), app.test_client()]
    for index, (browser, user) in enumerate(zip(browsers, users), 1):
        with browser.session_transaction() as session:
            session.update(_user_id=user.get_id(), _fresh=True, auth_time=index)
    return app, repo, users, browsers, permitted


def proof(browser):
    response = browser.get(PATH)
    assert response.status_code == 200
    assert response.headers['Cache-Control'] == 'private, no-store'
    token = re.search(r'name="proof" value="([^"]+)"', response.get_data(as_text=True))
    assert token
    return token.group(1)


def post(browser, action, *, token=None, **fields):
    return browser.post(PATH, data={'proof': token or proof(browser), 'action': action, **fields})


def test_note_crud_and_disabling_preserve_user_control(account_app, monkeypatch):
    _app, repo, (owner, other), (browser, other_browser), _permitted = clients(account_app, monkeypatch)
    first_page = browser.get(PATH).get_data(as_text=True)
    assert 'Saving is off' in first_page
    assert 'copy the text into your question yourself' in first_page
    note = {'title': '<b>Practice topic</b>', 'kind': 'concept', 'text': 'Explain the reasoning.\nTry an example.'}
    assert post(browser, 'create', **note).status_code == 400
    assert repo.learning_notes(owner.id) is None

    assert post(browser, 'enable').status_code == 303
    assert post(browser, 'create', **note).status_code == 303
    owner_page = browser.get(PATH).get_data(as_text=True)
    assert '&lt;b&gt;Practice topic&lt;/b&gt;' in owner_page
    assert '<b>Practice topic</b>' not in owner_page
    assert 'Explain the reasoning.' not in other_browser.get(PATH).get_data(as_text=True)
    [saved] = json.loads(repo.learning_notes(owner.id))['items']
    assert repo.learning_notes(other.id) is None

    assert post(browser, 'edit', note_id=saved['id'], title='Revised topic',
                kind='recap', text='Synthetic student-approved recap.').status_code == 303
    assert 'Revised topic' in browser.get(PATH).get_data(as_text=True)
    assert post(browser, 'disable').status_code == 303
    assert 'Revised topic' in browser.get(PATH).get_data(as_text=True)
    assert post(browser, 'edit', note_id=saved['id'], **note).status_code == 400
    assert post(browser, 'delete', note_id=saved['id']).status_code == 303
    assert json.loads(repo.learning_notes(owner.id))['items'] == []


def test_notes_reject_other_account_session_and_stale_page(account_app, monkeypatch):
    app, repo, (owner, other), (browser, other_browser), _permitted = clients(account_app, monkeypatch)
    assert app.test_client().get(PATH).status_code == 401
    initial = proof(browser)
    assert post(other_browser, 'enable', token=initial).status_code == 409
    with browser.session_transaction() as session:
        session['auth_time'] = 500
    assert post(browser, 'enable', token=initial).status_code == 409
    assert repo.learning_notes(other.id) is None
    assert repo.learning_notes(owner.id) is None

    assert post(browser, 'enable').status_code == 303
    stale = proof(browser)
    assert post(browser, 'create', token=stale, title='First tab', text='Successful', kind='topic').status_code == 303
    assert post(browser, 'create', token=stale, title='Second tab', text='Stale', kind='topic').status_code == 409
    [saved] = json.loads(repo.learning_notes(owner.id))['items']
    assert saved['title'] == 'First tab'


def test_school_restriction_preserves_deletion_and_disabling(account_app, monkeypatch):
    _app, repo, (owner, _other), (browser, _other_browser), permitted = clients(account_app, monkeypatch)
    post(browser, 'enable')
    note = {'title': 'Synthetic title', 'text': 'Synthetic content', 'kind': 'practice'}
    post(browser, 'create', **note)
    [saved] = json.loads(repo.learning_notes(owner.id))['items']
    permitted['notes'] = False
    assert post(browser, 'create', **note).status_code == 403
    assert post(browser, 'edit', note_id=saved['id'], **note).status_code == 403
    assert post(browser, 'delete', note_id=saved['id']).status_code == 303
    assert post(browser, 'disable').status_code == 303
    permitted['notes'] = True
    old_permission = proof(browser)
    permitted['notes'] = False
    assert post(browser, 'enable', token=old_permission).status_code == 403


def test_account_notes_cas_rejects_stale_revision_epoch_and_deleted_owner(account_app, monkeypatch):
    _app, repo, (owner, other), _browsers, _permitted = clients(account_app, monkeypatch)
    assert repo.replace_learning_notes(owner.id, 0, None, 'first')
    assert not repo.replace_learning_notes(owner.id, 0, None, 'stale')
    assert not repo.replace_learning_notes(owner.id, 1, 'first', 'old epoch')
    assert not repo.replace_learning_notes(other.id, 0, 'first', 'different owner')
    assert not repo.replace_learning_notes(999999, 0, None, 'deleted account')
    assert repo.learning_notes(owner.id) == 'first'
    assert repo.learning_notes(other.id) is None
    assert 'learning_notes_json' not in vars(repo.get(owner.id))


def test_corrupt_notes_are_unchanged_and_never_echoed(account_app, monkeypatch, caplog):
    _app, repo, (owner, _other), (browser, _other_browser), _permitted = clients(account_app, monkeypatch)
    token = proof(browser)
    for invalid in ('{"text":"Synthetic damaged note"', '{"enabled":"Synthetic damaged note","items":[]}'):
        previous = repo.learning_notes(owner.id)
        assert repo.replace_learning_notes(owner.id, 0, previous, invalid)
        for response in (browser.get(PATH), post(browser, 'enable', token=token)):
            assert response.status_code == 503
            assert response.headers['Cache-Control'] == 'private, no-store'
            assert 'Synthetic damaged note' not in response.get_data(as_text=True)
        assert repo.learning_notes(owner.id) == invalid
    assert 'Synthetic damaged note' not in caplog.text


def test_notes_limit_body_size_count_and_aggregate_storage(account_app, monkeypatch):
    _app, repo, (owner, _other), (browser, _other_browser), _permitted = clients(account_app, monkeypatch)
    assert post(browser, 'enable').status_code == 303
    enabled = repo.learning_notes(owner.id)
    oversized = {'title': 'Long entry', 'kind': 'topic', 'text': 'a' * 24_100}
    assert post(browser, 'create', **oversized).status_code == 413
    assert repo.learning_notes(owner.id) == enabled

    monkeypatch.setattr(learning_notes, 'DOCUMENT_MAX_BYTES', 300)
    assert post(browser, 'create', title='Too big to save', kind='topic', text='📝' * 100).status_code == 303
    assert repo.learning_notes(owner.id) == enabled
    assert browser.get(PATH + '?storage_full=1').status_code == 409

    monkeypatch.setattr(learning_notes, 'MAX_NOTES', 1)
    assert post(browser, 'create', title='First note', kind='topic', text='Short note.').status_code == 303
    stored = repo.learning_notes(owner.id)
    assert post(browser, 'create', title='Second note', kind='topic', text='No room.').status_code == 400
    assert repo.learning_notes(owner.id) == stored


def test_notes_page_renders_with_the_live_app_layout_and_server_session(monkeypatch):
    import App

    email = f'learning-notes-{uuid4().hex}@example.test'
    monkeypatch.setattr(App.limiter, 'enabled', False)
    with App.app.app_context():
        App.db.create_all()
        account = App.account_repository().create(
            email=email, password_hash='synthetic', attributes={'birth_year': 2000},
        )
        account_id = account.id
    browser = App.app.test_client()
    try:
        with browser.session_transaction() as sealed:
            sealed.update(_user_id=str(account_id), _fresh=True, auth_time=1, session_epoch=0)
        assert post(browser, 'enable').status_code == 303
        assert post(browser, 'create', title='Synthetic geometry', text='Review bisectors.', kind='topic').status_code == 303
        page = browser.get(PATH)
        assert page.status_code == 200
        content = page.get_data(as_text=True)
        assert 'learning-notes.css' in content
        assert 'Synthetic geometry' in content
    finally:
        with App.app.app_context():
            App.db.session.query(App.User).filter_by(id=account_id).delete()
            App.db.session.commit()


def test_review_notes_api(account_app, monkeypatch):
    app, _, _, (a, b), permitted = clients(account_app, monkeypatch)
    path = '/api/learning-notes/review'
    disabled = {'enabled': False, 'items': []}
    monkeypatch.setattr(app.login_manager, 'login_view', 'login')
    for endpoint in (path, path + '?note_id=missing'):
        signed_out = app.test_client().get(endpoint)
        assert signed_out.status_code == 401
        assert signed_out.json == {'error': 'unauthorized'}
        assert signed_out.headers['Cache-Control'] == 'private, no-store'
    assert a.get(path).json == disabled
    post(a, 'enable')
    post(b, 'enable')
    note = {'title': 'Atom', 'text': 'Synthetic body', 'kind': 'concept'}
    post(a, 'create', **note)
    response = a.get(path)
    assert response.headers['Cache-Control'] == 'private, no-store'
    assert response.json['enabled'] is True
    [item] = response.json['items']
    assert item == {'title': 'Atom', 'kind': 'concept', 'id': item['id']}
    assert b.get(path).json['items'] == []
    reveal = path + '?note_id=' + item['id']
    headers = {'X-Review-Proof': response.json['proof']}
    assert post(a, 'disable', token=response.json['proof']).status_code == 409
    assert a.get(reveal).status_code == 409
    assert b.get(reveal, headers=headers).status_code == 409
    card = a.get(reveal, headers=headers)
    assert card.json == note
    assert card.headers['Cache-Control'] == 'private, no-store'
    post(a, 'edit', note_id=item['id'], **dict(note, title='Revision'))
    assert a.get(reveal, headers=headers).status_code == 409
    headers = {'X-Review-Proof': a.get(path).json['proof']}
    permitted['notes'] = False
    assert a.get(path).json == a.get(reveal, headers=headers).json == disabled
    permitted['notes'] = True
    post(a, 'disable')
    assert a.get(reveal, headers=headers).json == disabled


def test_quiz_card_schedules_once_without_postponing_due_reviews(account_app, monkeypatch):
    from datetime import datetime
    app, repo, (owner, other), (browser, _), permitted = clients(account_app, monkeypatch)
    app.add_url_rule('/test-card', view_func=lambda: learning_notes.save_quiz_card(
        'A long sentence ' * 10, 'gravity', ' is a force.'), methods=['POST'])
    app.add_url_rule('/test-card-review', endpoint='test_review', view_func=lambda: learning_notes.save_quiz_card(
        'A long sentence ' * 10, 'gravity', ' is a force.', review_tomorrow=True), methods=['POST'])
    post(browser, 'enable')
    assert browser.post('/test-card').json == {'saved': True}
    [original] = json.loads(repo.learning_notes(owner.id))['items']
    assert 'review' not in original
    monkeypatch.setattr(learning_notes, 'utcnow', lambda: datetime(2026, 4, 1, 12))
    expected = {'saved': True, 'review_due': '2026-04-02'}
    assert browser.post('/test-card-review').json == expected
    stored = repo.learning_notes(owner.id)
    [item] = json.loads(stored)['items']
    assert item['id'] == original['id']
    assert item['review'] == {'days': 1, 'due': '2026-04-02'}
    monkeypatch.setattr(learning_notes, 'utcnow', lambda: datetime(2026, 4, 2, 12))
    assert browser.post('/test-card-review').json == expected
    assert repo.learning_notes(owner.id) == stored
    assert browser.get('/api/learning-notes/review/due').json['due'] == 1
    assert browser.get('/api/learning-notes/review').json['items'][0]['retry_due'] is True


def test_quiz_card_respects_account_policy_and_concurrent_edits(account_app, monkeypatch):
    app, repo, (owner, other), (browser, _), permitted = clients(account_app, monkeypatch)
    app.add_url_rule('/test-card', view_func=lambda: learning_notes.save_quiz_card(
        'A long sentence ' * 10, 'gravity', ' is a force.'), methods=['POST'])
    post(browser, 'enable')
    permitted['notes'] = False
    assert browser.post('/test-card').status_code == 403
    permitted['notes'] = True
    assert browser.post('/test-card').status_code == 200
    stored = repo.learning_notes(owner.id)
    [item] = json.loads(stored)['items']
    assert len(item['title']) <= 120 and '_____' in item['title']
    assert item['text'].endswith('gravity is a force.')
    assert repo.learning_notes(other.id) is None
    post(browser, 'delete', note_id=item['id'])
    monkeypatch.setattr(type(repo), 'replace_learning_notes', lambda *args: False)
    assert browser.post('/test-card').status_code == 409
    assert not json.loads(repo.learning_notes(owner.id))['items']


def test_review_schedule_is_optional_scoped_and_resettable(account_app, monkeypatch):
    app, repo, (owner, _), (browser, other), permitted = clients(account_app, monkeypatch)
    path = '/api/learning-notes/review'
    url = path + '/schedule'
    post(browser, 'enable')
    post(other, 'enable')
    for title in ('Solar', 'Light'):
        post(browser, 'create', title=title, kind='concept', text='Energy')
    data = browser.get(path).json
    grades = [{'id': item['id'], 'again': i == 0} for i, item in enumerate(data['items'])]
    payload = {'proof': data['schedule_proof'], 'grades': grades}
    assert app.test_client().post(url, json=payload).status_code == 401
    assert other.post(url, json=payload).status_code == 409
    assert browser.post(url, json=dict(payload, proof=data['proof'])).status_code == 409
    for invalid in ([], grades * 2, [dict(grades[0], again=1)], [dict(grades[0], attempt='private')],
                    [dict(grades[0], id='missing')], [grades[0]] * 2):
        assert browser.post(url, json=dict(payload, grades=invalid)).status_code == 400
    permitted['notes'] = False
    assert browser.post(url, json=payload).status_code == 403
    permitted['notes'] = True
    assert 'review' not in repo.learning_notes(owner.id)
    response = browser.post(url, json=payload)
    assert response.status_code == 200 and response.json == {'saved': True}
    assert response.headers['Cache-Control'] == 'private, no-store'
    assert browser.post(url, json=payload).status_code == 409
    assert [item['days_until_review'] for item in browser.get(path).json['items']] == [1, 3]
    assert 'again' not in repo.learning_notes(owner.id)
    assert 'Clear review schedule' in browser.get(PATH).get_data(as_text=True)
    post(browser, 'reset_review', note_id=grades[0]['id'])
    post(browser, 'edit', note_id=grades[1]['id'], title='Edited', kind='topic', text='Changed')
    assert all('days_until_review' not in item for item in browser.get(path).json['items'])


def test_review_intervals_reward_spaced_recall_only():
    from datetime import date, timedelta
    today = date(2026, 1, 1)
    items = [{'id': 'a'}]
    grades = [{'id': 'a', 'again': False}]
    for days in (3, 7, 14, 30, 30):
        learning_notes._apply_review_schedule(items, grades, today)
        learning_notes._apply_review_schedule(items, grades, today)
        today += timedelta(days=days)
        assert items[0]['review'] == {'days': days, 'due': today.isoformat()}
    grades[0]['again'] = True
    learning_notes._apply_review_schedule(items, grades, today)
    assert items[0]['review']['days'] == 1


def test_due_count_with_retry_flag(account_app, monkeypatch):
    from datetime import datetime
    _, _, _, (browser, _), _ = clients(account_app, monkeypatch)
    path = '/api/learning-notes/review'
    due = path + '/due'

    monkeypatch.setattr(learning_notes, 'utcnow', lambda: datetime(2026, 12, 31, 23))
    post(browser, 'enable')
    post(browser, 'create', kind='topic', text='secret1', title='test1')
    post(browser, 'create', kind='topic', text='secret2', title='test2')

    deck = browser.get(path).json
    assert len(deck['items']) == 2

    response = browser.post(path + '/schedule', json={
        'proof': deck['schedule_proof'],
        'grades': [{'id': card['id'], 'again': i == 0} for i, card in enumerate(deck['items'])]
    })
    assert response.status_code == 200
    assert all('retry_due' not in card for card in browser.get(path).json['items'])
    monkeypatch.setattr(learning_notes, 'utcnow', lambda: datetime(2027, 1, 1))
    assert browser.get(due).json == {'due': 1}
    assert browser.get(path).json['items'][0]['retry_due'] is True

    monkeypatch.setattr(learning_notes, 'utcnow', lambda: datetime(2027, 1, 4))

    assert browser.get(due).json == {'due': 2}

    deck_with_days = browser.get(path).json
    assert len(deck_with_days['items']) == 2

    first_item, second_item = deck_with_days['items']
    assert first_item['days_until_review'] == -3
    assert first_item['retry_due'] is True
    assert second_item['days_until_review'] == -1
    assert 'retry_due' not in second_item

    monkeypatch.setattr(learning_notes, 'utcnow', lambda: datetime(2027, 1, 5))
    deck = browser.get(path).json
    response = browser.post(path + '/schedule', json={
        'proof': deck['schedule_proof'],
        'grades': [{'id': first_item['id'], 'again': False}]
    })
    assert response.status_code == 200

    assert browser.get(due).json == {'due': 1}

    deck_with_days = browser.get(path).json
    assert len(deck_with_days['items']) == 2

    for item in deck_with_days['items']:
        assert 'retry_due' not in item


def test_due_count(account_app, monkeypatch):
    from datetime import datetime
    app, _, _, (browser, other), permitted = clients(account_app, monkeypatch)
    path = '/api/learning-notes/review'
    due = path + '/due'
    assert app.test_client().get(due).status_code == 401
    assert browser.get(due).json == {'due': 0}
    monkeypatch.setattr(learning_notes, 'utcnow', lambda: datetime(2026, 12, 31, 23))
    post(browser, 'enable')
    post(other, 'enable')
    post(browser, 'create', kind='topic', text='secret', title='test')
    deck = browser.get(path).json
    response = browser.post(path + '/schedule', json={
        'proof': deck['schedule_proof'],
        'grades': [{'id': deck['items'][0]['id'], 'again': True}]
    })
    assert response.status_code == 200
    assert browser.get(due).json == {'due': 0}
    monkeypatch.setattr(learning_notes, 'utcnow', lambda: datetime(2027, 1, 1))
    result = browser.get(due + '?note_id=' + deck['items'][0]['id'])
    assert result.headers['Cache-Control'] == 'private, no-store'
    assert result.json == {'due': 1}
    assert other.get(due).json == {'due': 0}
    permitted['notes'] = False
    assert browser.get(due).json == {'due': 0}
