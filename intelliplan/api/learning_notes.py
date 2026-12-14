"""Account-owned notes that are explicitly saved by the student."""
from datetime import timezone
import hmac
import json
import re
import unicodedata
from uuid import uuid4

from flask import Blueprint, current_app, make_response, redirect, render_template, request, session, url_for
from flask_login import current_user, login_required
from itsdangerous import BadData, URLSafeTimedSerializer

from intelliplan.learning import policy
from intelliplan.persistence.accounts import accounts
from time_utils import utcnow


learning_notes_bp = Blueprint('learning_notes', __name__)
NOTE_KINDS = {
    'topic': 'Topic to study',
    'concept': 'Concept to revisit',
    'explanation': 'Explanation to keep',
    'practice': 'Practice or review goal',
    'recap': 'Session recap',
}
MAX_NOTES = 24
TITLE_MAX = 120
BODY_MAX = 1600
DOCUMENT_MAX_BYTES = 160_000


def _plain_field(value, limit):
    return (isinstance(value, str) and 1 <= len(value.strip()) <= limit and len(value) <= limit
            and all(ord(char) >= 32 or char in '\t\n\r' for char in value))


def _checked_notes(raw):
    if raw is None:
        return {'enabled': False, 'items': []}
    if not isinstance(raw, str) or len(raw) > DOCUMENT_MAX_BYTES or len(raw.encode()) > DOCUMENT_MAX_BYTES:
        raise ValueError('Invalid saved notes document')
    data = json.loads(raw)
    if (not isinstance(data, dict) or set(data) != {'enabled', 'items', 'revision'}
            or type(data['enabled']) is not bool or not isinstance(data['items'], list)
            or len(data['items']) > MAX_NOTES or not isinstance(data['revision'], str)
            or not re.fullmatch(r'[0-9a-f]{32}', data['revision'])):
        raise ValueError('Invalid saved notes document')
    seen = set()
    for item in data['items']:
        if (not isinstance(item, dict) or set(item) != {'id', 'title', 'text', 'kind', 'updated_at'}
                or not isinstance(item['id'], str) or not re.fullmatch(r'[0-9a-f]{32}', item['id'])
                or item['id'] in seen or not _plain_field(item['title'], TITLE_MAX)
                or not _plain_field(item['text'], BODY_MAX) or not isinstance(item['kind'], str)
                or item['kind'] not in NOTE_KINDS or not isinstance(item['updated_at'], str)
                or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00', item['updated_at'])):
            raise ValueError('Invalid saved note')
        seen.add(item['id'])
    return data


def _proof(account, raw):
    binding = json.dumps([account.get_id(), getattr(session, 'sid', None), session.get('_id'),
                          session.get('auth_time'), int(account.session_epoch or 0), raw]).encode()
    key = current_app.secret_key
    return hmac.digest(key.encode() if isinstance(key, str) else key, binding, 'sha256').hex()


def _signer():
    return URLSafeTimedSerializer(current_app.secret_key, salt='student-learning-notes-v1')


def _valid_form(account, raw, token):
    if not token or len(token) > 256:
        return False
    try:
        claimed = _signer().loads(token, max_age=3600)
    except BadData:
        return False
    return isinstance(claimed, str) and hmac.compare_digest(claimed, _proof(account, raw))


def _session_active(account):
    persisted = current_app.session_interface.open_session(current_app, request)
    return (persisted is not None and persisted.get('_user_id') == account.get_id()
            and getattr(persisted, 'sid', None) == getattr(session, 'sid', None)
            and persisted.get('auth_time') == session.get('auth_time')
            and int(persisted.get('session_epoch') or 0) == int(account.session_epoch or 0))


def _sign_in_again():
    session.clear()
    session.modified = False
    response = redirect(url_for('login', next=url_for('.manage')), 303)
    response.headers['Cache-Control'] = 'private, no-store'
    return response


def _unavailable(error):
    # Database exceptions can contain bound parameters. Log the failure type
    # only so a note's text cannot appear in an application error trace.
    current_app.logger.warning('Learning notes storage unavailable (%s)', type(error).__name__)
    return ('Learning notes are temporarily unavailable.', 503, {'Cache-Control': 'private, no-store'})


def _mutate(notes, form):
    action = form.get('action')
    if action == 'disable':
        notes['enabled'] = False
        return
    note_id = form.get('note_id')
    existing = next((note for note in notes['items'] if note['id'] == note_id), None)
    if action == 'delete' and existing is not None:
        notes['items'].remove(existing)
        return
    if action == 'enable':
        notes['enabled'] = True
        return
    if not notes['enabled'] or action not in {'create', 'edit'} or (action == 'edit' and not existing):
        raise ValueError('Choose an available note action.')
    if action == 'create' and len(notes['items']) >= MAX_NOTES:
        raise ValueError('You have reached the note limit. Delete a note to make room.')
    title = form.get('title', '').strip()
    text = form.get('text', '').strip()
    kind = form.get('kind')
    if kind not in NOTE_KINDS or not _plain_field(title, TITLE_MAX) or not _plain_field(text, BODY_MAX):
        raise ValueError('Choose a note type and provide a title and note within the length limits.')
    item = {'title': title, 'text': text, 'kind': kind,
            'updated_at': utcnow().replace(tzinfo=timezone.utc).isoformat(timespec='seconds')}
    if existing is not None and action == 'edit':
        existing.update(item)
    else:
        notes['items'].insert(0, {'id': uuid4().hex, **item})


@learning_notes_bp.route('/settings/learning-notes', methods=['GET', 'POST'])
@login_required
def manage():
    repository = accounts()
    account = repository.get(current_user.id)
    if account is None:
        return _sign_in_again()
    if not _session_active(account):
        return _sign_in_again()
    try:
        raw = repository.learning_notes(account.id)
        saved = _checked_notes(raw)
    except Exception as error:
        return _unavailable(error)
    can_write = policy.decision(account, 'memories')[0]

    def page(message='', status=200):
        response = make_response(render_template(
            'learning_notes.html', notes=saved, can_write=can_write, note_kinds=NOTE_KINDS,
            max_notes=MAX_NOTES, title_max=TITLE_MAX, body_max=BODY_MAX, message=message,
            proof=_signer().dumps(_proof(account, raw)), active_page='settings', title='Learning notes',
        ), status)
        response.headers['Cache-Control'] = 'private, no-store'
        return response

    if request.method == 'GET':
        if request.args.get('conflict') == '1':
            return page('Your notes changed in another tab. Review them and try again.', 409)
        if request.args.get('storage_full') == '1':
            return page('Your notes storage is full. Shorten or delete a note to make room.', 409)
        return page('Changes saved.' if request.args.get('saved') == '1' else '')
    request.max_content_length = 24_000
    if request.mimetype != 'application/x-www-form-urlencoded':
        return page('Submit changes from the Learning notes page.', 400)
    if not _valid_form(account, raw, request.form.get('proof')):
        return page('This page expired or your notes changed. Review them and try again.', 409)
    if not can_write and request.form.get('action') in {'enable', 'create', 'edit'}:
        return page('Your school settings limit saving learning notes.', 403)
    try:
        _mutate(saved, request.form)
    except ValueError as error:
        return page(str(error), 400)
    saved['revision'] = uuid4().hex
    value = json.dumps(saved, ensure_ascii=False, separators=(',', ':'))
    if len(value.encode()) > DOCUMENT_MAX_BYTES:
        return redirect(url_for('.manage', storage_full=1), 303)
    if not _session_active(account):
        return _sign_in_again()
    try:
        changed = repository.replace_learning_notes(account.id, int(account.session_epoch or 0), raw, value)
    except Exception as error:
        return _unavailable(error)
    if not changed:
        return redirect(url_for('.manage', conflict=1), 303)
    return redirect(url_for('.manage', saved=1), 303)


@learning_notes_bp.get('/api/learning-notes/review')
def review_notes():
    """Offer titles first. Reveal only a requested card from the same saved revision."""
    def reply(payload, status=200):
        return payload, status, {'Cache-Control': 'private, no-store'}

    # Login redirects are rejected by the desktop client. Authenticate before
    # opening storage and report expired sessions as JSON like other API errors.
    if not current_user.is_authenticated:
        return reply({'error': 'unauthorized'}, 401)
    repository = accounts()
    account = repository.get(current_user.id)
    if not account or not _session_active(account):
        return reply({'error': 'unauthorized'}, 401)
    disabled = {'enabled': False, 'items': []}
    if not policy.decision(account, 'memories')[0]:
        return reply(disabled)
    try:
        raw = repository.learning_notes(account.id)
        saved = _checked_notes(raw)
    except Exception as error:
        return _unavailable(error)
    if not saved['enabled']:
        return reply(disabled)

    # Domain separate read proofs so they cannot authorize a settings POST.
    signer = URLSafeTimedSerializer(current_app.secret_key, salt='learning-notes-review-v1')
    expected = _proof(account, raw)
    note_id = request.args.get('note_id')
    if note_id is None:
        items = [{key: note[key] for key in ('id', 'title', 'kind')} for note in saved['items']]
        return reply({'enabled': True, 'proof': signer.dumps(expected), 'items': items})

    token = request.headers.get('X-Review-Proof', '')
    try:
        claimed = signer.loads(token, max_age=3600) if 0 < len(token) <= 256 else None
    except BadData:
        claimed = None
    if not isinstance(claimed, str) or not hmac.compare_digest(claimed, expected):
        return reply({'message': 'Your notes changed. Reopen review to refresh them.'}, 409)
    for note in saved['items']:
        if note['id'] == note_id:
            return reply({key: note[key] for key in ('title', 'kind', 'text')})
    return reply({'error': 'not_found'}, 404)


def save_quiz_card(before, answer, after):
    """Append one student-selected source sentence after desktop authorization."""
    if not all(isinstance(part, str) for part in (before, answer, after)):
        return {'message': 'Invalid card.'}, 400
    sentence = before + answer + after
    if (not _plain_field(sentence, 300) or not 5 <= len(answer) <= 48 or
            not answer[0].isalpha() or not (before + after).strip() or
            any(not (char.isalpha() or unicodedata.category(char).startswith('M')) for char in answer) or
            any(0xD800 <= ord(char) <= 0xDFFF for char in sentence)):
        return {'message': 'Choose another sentence for review.'}, 400

    repository = accounts()
    account = repository.get(current_user.id)
    if not account or not _session_active(account):
        return {'message': 'Sign in again.'}, 401
    if not policy.decision(account, 'memories')[0]:
        return {'message': 'Your school settings limit saving learning notes.'}, 403
    try:
        raw = repository.learning_notes(account.id)
        saved = _checked_notes(raw)
    except Exception as error:
        return _unavailable(error)
    if not saved['enabled']:
        return {'error': 'notes_disabled', 'message': 'Turn on Learning notes before saving cards.'}, 409

    # Keep the missing word in view even for long reading passages.
    title = (before + '_____' + after).strip()
    if len(title) > TITLE_MAX:
        title = ('…' if len(before) > 56 else '') + before[-56:] + '_____' + after[:56]
        if len(after) > 56:
            title += '…'
    title = title.strip()
    if any(item['kind'] == 'practice' and item['title'] == title and item['text'] == sentence.strip()
           for item in saved['items']):
        return {'saved': True}, 200
    try:
        _mutate(saved, {'action': 'create', 'kind': 'practice', 'title': title, 'text': sentence})
    except ValueError as error:
        return {'message': str(error)}, 400
    saved['revision'] = uuid4().hex
    value = json.dumps(saved, ensure_ascii=False, separators=(',', ':'))
    if len(value.encode()) > DOCUMENT_MAX_BYTES:
        return {'message': 'Your notes storage is full. Remove a note and try again.'}, 409
    if not _session_active(account):
        return {'message': 'Sign in again.'}, 401
    try:
        changed = repository.replace_learning_notes(account.id, int(account.session_epoch or 0), raw, value)
    except Exception as error:
        return _unavailable(error)
    if not changed:
        return {'message': 'Your notes changed. Try saving again.'}, 409
    return {'saved': True}, 200
