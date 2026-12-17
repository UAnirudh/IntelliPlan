"""Account-owned notes that are explicitly saved by the student."""
from datetime import date, timedelta, timezone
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


REVIEW_INTERVALS = {1: 3, 3: 7, 7: 14, 14: 30, 30: 30}


def _schedule_signer():
    return URLSafeTimedSerializer(current_app.secret_key, salt='learning-notes-schedule-v1')


def _apply_review_schedule(items, grades, today):
    by_id = {item['id']: item for item in items}
    if not isinstance(grades, list) or not 1 <= len(grades) <= len(items):
        raise ValueError('Invalid review size')
    seen = set()
    for grade in grades:
        if (not isinstance(grade, dict) or set(grade) != {'id', 'again'}
                or not isinstance(grade['id'], str) or grade['id'] not in by_id
                or grade['id'] in seen or type(grade['again']) is not bool):
            raise ValueError('Invalid review')
        seen.add(grade['id'])

    for grade in grades:
        item = by_id[grade['id']]
        review = item.get('review')
        if grade['again']:
            days = 1
        elif not review:
            days = 3
        elif date.fromisoformat(review['due']) > today:
            continue  # Early practice cannot accelerate a card through the intervals.
        else:
            days = REVIEW_INTERVALS[review['days']]
        item['review'] = {'days': days, 'due': (today + timedelta(days=days)).isoformat()}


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
        if (not isinstance(item, dict) or set(item) - {'review'} != {'id', 'title', 'text', 'kind', 'updated_at'}
                or not isinstance(item['id'], str) or not re.fullmatch(r'[0-9a-f]{32}', item['id'])
                or item['id'] in seen or not _plain_field(item['title'], TITLE_MAX)
                or not _plain_field(item['text'], BODY_MAX) or not isinstance(item['kind'], str)
                or item['kind'] not in NOTE_KINDS or not isinstance(item['updated_at'], str)
                or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00', item['updated_at'])):
            raise ValueError('Invalid saved note')
        if 'review' in item:
            review = item['review']
            if (not isinstance(review, dict) or set(review) != {'days', 'due'}
                    or type(review['days']) is not int or review['days'] not in REVIEW_INTERVALS
                    or not isinstance(review['due'], str)
                    or date.fromisoformat(review['due']).isoformat() != review['due']):
                raise ValueError('Invalid review schedule')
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
    if action == 'reset_review' and existing is not None:
        existing.pop('review', None)
        return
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
        existing.pop('review', None)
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
@learning_notes_bp.get('/api/learning-notes/review/due', defaults={'count_only': True})
def review_notes(count_only=False):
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
    disabled = {'due': 0} if count_only else {'enabled': False, 'items': []}
    if not policy.decision(account, 'memories')[0]:
        return reply(disabled)
    try:
        raw = repository.learning_notes(account.id)
        saved = _checked_notes(raw)
    except Exception as error:
        return _unavailable(error)
    if not saved['enabled']:
        return reply(disabled)

    if count_only:
        today = utcnow().date().isoformat()
        return reply({'due': sum(1 for note in saved['items']
                                 if 'review' in note and note['review']['due'] <= today)})

    # Domain separate read proofs so they cannot authorize a settings POST.
    signer = URLSafeTimedSerializer(current_app.secret_key, salt='learning-notes-review-v1')
    expected = _proof(account, raw)
    note_id = request.args.get('note_id')
    if note_id is None:
        items = [{key: note[key] for key in ('id', 'title', 'kind')} for note in saved['items']]
        today = utcnow().date()
        for item, note in zip(items, saved['items']):
            if 'review' in note:
                item['days_until_review'] = (date.fromisoformat(note['review']['due']) - today).days
                # Only a saved retry schedules the one-day interval.
                if item['days_until_review'] <= 0 and note['review']['days'] == 1:
                    item['retry_due'] = True
        return reply({'enabled': True, 'proof': signer.dumps(expected), 'items': items,
                      'schedule_proof': _schedule_signer().dumps(expected)})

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


@learning_notes_bp.post('/api/learning-notes/review/schedule')
def save_review_schedule():
    def reply(payload, status=200):
        return payload, status, {'Cache-Control': 'private, no-store'}

    request.max_content_length = 8192
    if not current_user.is_authenticated:
        return reply({}, status=401)

    repository = accounts()
    account = repository.get(current_user.id)
    if not account or not _session_active(account):
        return reply({}, status=401)

    policy_decision = policy.decision(account, 'memories')[0]
    if not policy_decision:
        return reply({}, status=403)

    data = request.get_json(silent=True)
    try:
        raw = repository.learning_notes(account.id)
        saved = _checked_notes(raw)
        if not saved['enabled']:
            return reply({}, status=400)

        if not isinstance(data, dict) or set(data) != {'proof', 'grades'}:
            return reply({}, 400)
        proof = data.get('proof')
        grades = data.get('grades', [])

        if not isinstance(proof, str) or not proof.isascii() or not 0 < len(proof) <= 256:
            return reply({}, status=400)

        try:
            payload = _schedule_signer().loads(proof, max_age=3600)
        except BadData:
            return reply({}, status=409)

        expected_proof = _proof(account, raw)
        if not isinstance(payload, str) or not hmac.compare_digest(payload, expected_proof):
            return reply({}, status=409)

        try:
            _apply_review_schedule(saved['items'], grades, utcnow().date())
        except ValueError:
            return reply({}, status=400)

        saved['revision'] = uuid4().hex
        value = json.dumps(saved, ensure_ascii=False, separators=(',', ':'))

        if len(value.encode()) > DOCUMENT_MAX_BYTES:
            return reply({}, status=400)

        if not _session_active(account):
            return reply({}, status=409)

        changed = repository.replace_learning_notes(
            account.id,
            int(account.session_epoch or 0),
            raw,
            value
        )

        if not changed:
            return reply({}, status=409)

        return reply({'saved': True})

    except Exception as e:
        return _unavailable(e)


def _quiz_card_title(before, after, course):
    # Keep the blank visible in long passages. Preserve existing unlabelled titles for deduplication.
    prefix = f'[{course}] ' if course else ''
    title = (before + '_____' + after).strip()
    if len(prefix + title) > TITLE_MAX:
        side = (TITLE_MAX - len(prefix) - 7) // 2
        title = ('…' if len(before) > side else '') + before[-side:] + '_____' + after[:side]
        if len(after) > side:
            title += '…'
    return prefix + title.strip()


def save_quiz_card(before, answer, after, *, course='', review_tomorrow=False):
    """Append one student-selected source sentence after desktop authorization."""
    if type(review_tomorrow) is not bool:
        return {'message': 'Invalid review option.'}, 400
    if not all(isinstance(part, str) for part in (before, answer, after)):
        return {'message': 'Invalid card.'}, 400
    if course != '' and (not _plain_field(course, 48) or not course.isprintable()
                         or '[' in course or ']' in course or '_____' in course):
        return {'message': 'Invalid course label.'}, 400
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

    title = _quiz_card_title(before, after, course.strip())
    existing = next((item for item in saved['items'] if item['kind'] == 'practice'
                     and item['title'] == title and item['text'] == sentence.strip()), None)
    response = {'saved': True}
    if existing:
        if not review_tomorrow:
            return response, 200
        if existing.get('review'):
            return {'saved': True, 'review_due': existing['review']['due']}, 200
    try:
        if not existing:
            _mutate(saved, {'action': 'create', 'kind': 'practice', 'title': title, 'text': sentence})
        if review_tomorrow:
            card = existing or saved['items'][0]
            _apply_review_schedule(saved['items'], [{'id': card['id'], 'again': True}], utcnow().date())
            response['review_due'] = card['review']['due']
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
    return response, 200
