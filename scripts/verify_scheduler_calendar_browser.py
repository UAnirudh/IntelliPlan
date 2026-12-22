"""Rendered Scheduler calendar acceptance checks with synthetic provider replies.

Uses isolated SQLite and a Flask-authenticated student to render the real page.
All browser API calls are intercepted; no provider credentials or writes are used.
"""
import json
import mimetypes
import os
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.update(
    DATABASE_URL='sqlite:///:memory:', SECRET_KEY='scheduler-browser-fixture-only',
    APP_BASE_URL='https://scheduler.test', FLASK_ENV='testing',
    NOTIFICATIONS_INPROCESS_CRON='0', FOLLOWTHROUGH_INPROCESS_CRON='0',
)
import App  # noqa: E402 -- storage must be isolated before application import.

App.app.config['TESTING'] = True
App.limiter.enabled = False
# This browser acceptance test never reads connected provider data.
App._calendar_busy_by_date = lambda *args, **kwargs: {}
OUT = Path(os.getenv('SCHEDULER_CALENDAR_BROWSER_OUTPUT',
                     str(ROOT / 'output/playwright/scheduler-calendar')))
OUT.mkdir(parents=True, exist_ok=True)

with App.app.app_context():
    App.db.create_all()
    student = App.User(email='scheduler-browser@example.test', name='Student',
                       role='student', birth_year=2005, parent_consent_granted=True,
                       password_hash='fixture-only')
    App.db.session.add(student)
    App.db.session.flush()
    uid = student.id
    App._get_or_create_identity(uid).completed = True
    for doc in App.policy_versions.all_docs():
        App.db.session.add(App.PolicyAcknowledgement(
            user_id=uid, doc=doc, version=App.policy_versions.current_version(doc)))
    App.db.session.commit()

client = App.app.test_client()
with client.session_transaction() as session:
    session.update(_user_id=str(uid), _fresh=True, session_epoch=0)
rendered_response = client.get('/scheduler')
assert rendered_response.status_code == 200, rendered_response.status_code
RENDERED = rendered_response.get_data(as_text=True)

MARKUP = '<img src="https://untrusted.invalid/secret" onerror="window.injected=true">'
PLAN = {
    'overview': 'A confirmed study block with a specific start and end.',
    'total_study_time': '1 hour', 'notes': [],
    'schedule': [{'date': '2026-11-02', 'day_name': 'Monday', 'total_hours': 1,
                  'workload_level': 'light', 'blocks': [
                      {'block_id': 'd1-b1', 'assignment': 'Algebra practice',
                       'course': 'Math', 'time_slot': '2:00 PM - 3:00 PM',
                       'duration_minutes': 60, 'notes': 'Solve and check five equations.',
                       'color': '#3b82f6'},
                      {'block_id': 'd1-b2', 'assignment': 'Imported task',
                       'course': 'Math', 'time_slot': '3:00 PM - 3:30 PM',
                       'duration_minutes': 30,
                       'color': '#fff" onpointerenter="window.injected=true'}]}],
}


def run_width(browser, width):
    with App.app.app_context():
        App.SavedSchedule.query.filter_by(user_id=uid).delete()
        App.db.session.commit()
    context = browser.new_context(viewport={'width': width, 'height': 960},
                                  timezone_id='Asia/Tokyo', reduced_motion='reduce',
                                  service_workers='block')
    context.tracing.start(screenshots=True, snapshots=True, sources=True)
    context.add_init_script("localStorage.setItem('ip_tour_done','1');")
    page = context.new_page()
    page.clock.install(time=datetime(2026, 11, 1, 23, 30, tzinfo=timezone.utc))
    errors, exports, generated, requests, hostile_requests = [], [], [], [], []
    submission_writes, event_edits, editor_dates, study_reflows = [], [], [], []
    state = {'outlook': True, 'export': 'partial', 'submitted': False, 'single': False, 'all_day': False, 'study_failure': False, 'cross_calendar': True}
    page.on('pageerror', lambda error: errors.append(str(error)))

    def route(handler):
        req = handler.request
        parsed = urlsplit(req.url)
        if parsed.hostname != 'scheduler.test':
            if parsed.hostname == 'untrusted.invalid':
                hostile_requests.append(req.url)
            return handler.abort()
        requests.append({'method': req.method, 'path': parsed.path})
        if parsed.path == '/scheduler':
            return handler.fulfill(content_type='text/html', body=RENDERED)
        if parsed.path.startswith('/static/'):
            path = (ROOT / parsed.path.lstrip('/')).resolve()
            if path.is_relative_to(ROOT / 'static') and path.is_file():
                return handler.fulfill(body=path.read_bytes(),
                                       content_type=mimetypes.guess_type(path)[0]
                                       or 'application/octet-stream')
            return handler.fulfill(status=404)
        if parsed.path == '/calendar/connections':
            return handler.fulfill(json={'google': False, 'outlook': state['outlook']})
        if parsed.path == '/schedule/export.ics':
            response = client.post(parsed.path, json=req.post_data_json)
            return handler.fulfill(status=response.status_code, body=response.get_data(),
                                   content_type='text/calendar')
        if parsed.path == '/calendar/events':
            return handler.fulfill(json={'connected': True, 'events': [],
                                         'providers': {'outlook': {'connected': True}}})
        if parsed.path == '/api/scheduler/calendar':
            query = parse_qs(parsed.query)
            count = int(query.get('days', ['1'])[0])
            start = date.fromisoformat(query['date'][0])
            busy = {'kind': 'busy', 'title': 'Busy', 'subtitle': 'From your calendar',
                    'start': '10:00', 'end': '11:00', 'start_minute': 600, 'end_minute': 660}
            days = [{'date': (start + timedelta(days=index)).isoformat(), 'items': [busy], 'exams': []}
                    for index in range(count)]
            return handler.fulfill(json={'status': 'ok', 'items': [busy], 'exams': [],
                                         'days': days, 'calendar_unavailable': False})
        if parsed.path == '/api/today/timeline/move':
            if state['study_failure'] and not req.post_data_json.get('preview'):
                return handler.abort('failed')
            response = client.post(parsed.path, json=req.post_data_json)
            return handler.fulfill(status=response.status_code, json=response.get_json())
        if parsed.path == '/api/calendar/editor/accounts':
            accounts = [{'id': '7', 'provider': 'google', 'name': 'Example'}]
            if state['cross_calendar']:
                accounts.append({'id': '8', 'provider': 'outlook', 'name': 'school-outreach-coordinators@example.test'})
            return handler.fulfill(json={'accounts': accounts})
        if parsed.path == '/api/calendar/editor/calendars':
            calendars = [{'id': 'school', 'name': 'Advanced mathematics and computing classes'}] if parse_qs(parsed.query).get('provider') == ['outlook'] else [
                {'id': 'primary', 'name': 'Personal'}]
            return handler.fulfill(json={'calendars': calendars})
        if parsed.path == '/api/calendar/editor/events':
            editor_dates.append(req.post_data_json['date'])
            if req.post_data_json['provider'] == 'outlook':
                return handler.fulfill(json={'events': [{'id': 'class', 'version': 'v1', 'title': 'Joint problem-solving session for this term’s competition group',
                    'start': {'dateTime': '2026-11-02T10:15:00+09:00'}, 'end': {'dateTime': '2026-11-02T10:45:00+09:00'},
                    'event_type': 'singleInstance'}]})
            if state['all_day']:
                return handler.fulfill(json={'events': [{'id': 'example', 'version': '"v1"', 'title': 'Conference',
                    'start': {'date': '2026-11-02'}, 'end': {'date': '2026-11-04'}, 'all_day': True,
                    'event_type': 'default', 'series_id': 'series', 'has_attendees': True}]})
            return handler.fulfill(json={'events': [{'id': 'example', 'version': '"v1"', 'title': 'Practice',
                'start': {'dateTime': '2026-11-02T10:00:00+09:00'}, 'end': {'dateTime': '2026-11-02T11:00:00+09:00'},
                'event_type': 'default', 'series_id': None if state['single'] else 'series', 'has_attendees': True},
                {'id': 'later', 'version': '"v2"', 'title': 'Late meeting',
                 'start': {'dateTime': '2026-11-02T11:00:00+09:00'}, 'end': {'dateTime': '2026-11-02T12:00:00+09:00'},
                 'event_type': 'default'}]})
        if parsed.path == '/api/calendar/editor/move':
            event_edits.append(json.loads(req.post_data))
            return handler.fulfill(json={'status': 'ok', 'saved': True})
        if parsed.path == '/api/calendar/editor/series/preview':
            if state['all_day']:
                return handler.fulfill(json={'series': {'version': '"s1"', 'frequency': 'weekly', 'interval': 1,
                    'has_attendees': True, 'frequencies': ['weekly'], 'anchor_date': '2026-11-02',
                    'day_edit': {'duration_days': 2}}})
            if state['single']:
                return handler.fulfill(json={'series': {'version': '"v1"', 'frequency': 'none', 'interval': 1,
                    'has_attendees': True, 'frequencies': ['daily', 'weekly', 'monthly', 'yearly'],
                    'anchor_date': '2026-11-02', 'is_new': True, 'recurrence_zone': 'Asia/Tokyo', 'weekly_days': ['monday']}})
            return handler.fulfill(json={'series': {'version': '"s1"', 'frequency': 'weekly', 'interval': 1, 'has_attendees': True,
                                                   'frequencies': ['daily', 'weekly', 'monthly', 'yearly'], 'anchor_date': '2026-11-02'}})
        if parsed.path == '/api/calendar/editor/series/interval':
            event_edits.append(json.loads(req.post_data))
            return handler.fulfill(json={'status': 'ok', 'saved': True})
        if parsed.path == '/api/calendar/editor/series/days':
            event_edits.append(json.loads(req.post_data))
            return handler.fulfill(json={'status': 'ok', 'saved': True})
        if parsed.path == '/calendar/export':
            exports.append({'method': req.method, 'body': json.loads(req.post_data)})
            if state['export'] == 'network':
                return handler.abort('failed')
            if state['export'] == 'error':
                return handler.fulfill(status=503, json={'status': 'error', 'message': MARKUP})
            return handler.fulfill(json={'status': 'ok', 'created': 1,
                'providers': {'outlook': {'created': 1}, 'google': {'error': 'temporarily unavailable'}}})
        if parsed.path == '/api/scheduler/assignments':
            actionable = {'source': 'canvas', 'course': 'Math', 'due_date': '2026-10-23',
                          'estimated_time': 30, 'submission_status': 'needs_action',
                          'requires_action': True, 'awaiting_grade': False,
                          'submission_verified': False, 'status_label': 'Needs your attention',
                          'submission': {'workflow_state': 'unsubmitted', 'submitted_at': None}}
            algebra = {**actionable, 'id': '11', 'title': 'Algebra practice'}
            essay = {**actionable, 'id': '12', 'title': 'History essay'}
            if state['submitted']:
                essay.update(submission_status='student_reported', requires_action=False,
                             awaiting_grade=True, student_submission_override=True,
                             status_label='You marked submitted · waiting for grade')
            waiting = {**actionable, 'id': '13', 'title': 'Submitted biology lab ' + MARKUP,
                       'submission': {'workflow_state': 'submitted', 'submitted_at': '2026-10-22T12:00:00Z'},
                       'submission_status': 'awaiting_grade', 'requires_action': False,
                       'awaiting_grade': True, 'submission_verified': True,
                       'status_label': 'Submitted · waiting for grade'}
            assert parse_qs(parsed.query).get('include_waiting') == ['1']
            return handler.fulfill(json=[algebra, essay, waiting])
        if parsed.path == '/api/assignment/submission':
            body = json.loads(req.post_data)
            submission_writes.append(body)
            assert req.method == 'POST' and body['assignment']['id'] == '12'
            state['submitted'] = body['action'] == 'submitted'
            return handler.fulfill(json={'status': 'ok', 'submission_status':
                                         'student_reported' if state['submitted'] else 'needs_action'})
        if parsed.path == '/generate_schedule':
            generated.append(json.loads(req.post_data))
            return handler.fulfill(json={'status': 'ok', 'data': PLAN})
        if parsed.path == '/schedule/reflow':
            study_reflows.append(json.loads(req.post_data))
            with patch.object(App, 'build_scheduler_personalization', return_value=(None, None, None)):
                response = client.post(parsed.path, json=study_reflows[-1])
            return handler.fulfill(status=response.status_code, json=response.get_json())
        if parsed.path in ('/schedule/save', '/schedule/saved'):
            response = client.open(parsed.path, method=req.method, data=req.post_data,
                                   content_type=req.headers.get('content-type'))
            return handler.fulfill(status=response.status_code, json=response.get_json())
        if parsed.path == '/archive/context':
            return handler.fulfill(json={'custom_tasks': []})
        if parsed.path == '/schedule/progress':
            return handler.fulfill(json={'status': 'ok', 'id': 1})
        if parsed.path == '/api/schedule/forecast':
            return handler.fulfill(json={'status': 'ok', 'risk': {'tasks': []}})
        if parsed.path == '/api/schedule/autopilot':
            return handler.fulfill(json={'status': 'ok', 'changed': False})
        return handler.fulfill(json={})

    page.route('**/*', route)
    checks = []

    def capture(name):
        assert not errors, errors
        assert not hostile_requests, hostile_requests
        assert not page.evaluate('Boolean(window.injected)'), 'Server markup executed'
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
        page.screenshot(path=str(OUT / f'{name}-{width}.png'), full_page=True)

    try:
        page.goto('https://scheduler.test/scheduler', wait_until='networkidle')
        cookie = page.get_by_role('button', name='Essential only', exact=True)
        if cookie.is_visible():
            cookie.click()
        expect(page.locator('#generateBtn')).to_be_visible()
        expect(page.locator('#hoursPerDay')).to_be_hidden()
        views = page.get_by_role('tablist', name='Study scheduler views')
        expect(views.get_by_role('tab', name='Build a plan')).to_have_attribute('aria-selected', 'true')
        expect(views.get_by_role('tab', name='My plan')).to_be_visible()
        expect(page.locator('.scheduler-loading p')).to_have_text(
            'Plani is finding study time around your week…')
        page.wait_for_function('allAssignments.length === 2')
        page.locator('#assignmentQueue summary').click()
        expect(page.locator('#assignmentQueueCount')).to_contain_text('2 to do · 1 waiting')
        expect(page.locator('.assignment-queue-row')).to_have_count(2)
        page.locator('#assignmentWaitingFilter').click()
        expect(page.locator('.assignment-queue-row')).to_have_count(1)
        expect(page.locator('.assignment-queue-row')).to_contain_text('Submitted biology lab ' + MARKUP)
        assert page.locator('#assignmentQueue img').count() == 0
        page.locator('#assignmentActionableFilter').click()
        page.get_by_role('button', name='I’ve submitted this: History essay', exact=True).click()
        expect(page.locator('#assignmentQueueStatus')).to_contain_text('Marked submitted by you')
        expect(page.locator('#assignmentWaitingFilter')).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('#assignmentQueueCount')).to_contain_text('1 to do · 2 waiting')
        expect(page.locator('.assignment-queue-row')).to_have_count(2)
        checks.append('Waiting-grade filter and manual submission preserve submitted work without scheduling it')
        capture('waiting-for-grade-filter')
        with page.expect_response(lambda res: urlsplit(res.url).path == '/schedule/save') as saved:
            page.locator('#generateBtn').click()
        assert saved.value.status == 200 and saved.value.json()['status'] == 'ok'
        expect(page.locator('#weekPlanStatus')).to_have_text('Plan saved.')
        expect(page.locator('#saveScheduleBtn')).to_be_hidden()
        assert generated[0]['preferred_time'] == 'auto'
        assert generated[0]['skip_clarify'] is True
        expect(page.locator('#scheduleResults')).to_be_visible()
        expect(page.locator('.day-card .block-title').first).to_have_text('Algebra practice')
        expect(page.locator('.day-card .time-slot').first).to_contain_text('2:00 PM')
        expect(page.locator('.block-swatch')).to_have_count(1)
        assert page.locator('.block-swatch').evaluate('(el) => el.style.backgroundColor') == 'rgb(59, 130, 246)'
        assert page.locator('.block-swatch[onpointerenter]').count() == 0
        assert page.locator('.day-blocks img').count() == 0
        assert not page.evaluate('Boolean(window.injected)'), 'Imported schedule color executed markup'
        page.evaluate('''plan => {
          const copy = structuredClone(plan);
          copy.schedule[0].blocks.push({block_id: 'untimed', assignment: 'Needs placement',
                                        duration_minutes: 30, unplaced: true});
          renderSchedule(copy);
        }''', PLAN)
        expect(page.locator('#scheduleDays .time-block').filter(has_text='Needs placement')).to_contain_text('Needs a time')
        page.evaluate('plan => renderSchedule(plan)', PLAN)
        checks.append('A moved session without a clock time is clearly labeled')
        expect(page.locator('#calExportBtn')).to_have_text('Add to calendar')
        assert len(generated) == 1
        assert [row['id'] for row in generated[0]['assignments']] == ['11'], generated
        capture('generated-study-plan')
        checks.append('Real Generate and renderSchedule render timed study block and export action')
        with App.app.app_context():
            active = App.SavedSchedule.query.filter_by(user_id=uid, is_active=True).one()
            assert json.loads(active.schedule_data)['schedule'][0]['blocks'][0]['assignment'] == 'Algebra practice'
        stored = client.get('/schedule/saved').get_json()
        assert stored['status'] == 'ok'
        assert stored['data']['schedule'][0]['blocks'][0]['assignment'] == 'Algebra practice'
        checks.append('One click generates and persists the plan through the real save and read endpoints')

        with page.expect_response(lambda res: urlsplit(res.url).path == '/calendar/export'):
            page.locator('#calExportBtn').click()
        notice = page.locator('#calExportStatus')
        expect(notice).to_contain_text('Added 1 event. Could not update Google Calendar.')
        assert len(exports) == 1
        assert exports[0]['method'] == 'POST'
        assert exports[0]['body']['skip_overlaps'] is True
        assert exports[0]['body']['timezone'] == 'Asia/Tokyo'
        assert exports[0]['body']['schedule_data'] == PLAN
        capture('partial-provider-export')
        checks.append('One export POST includes overlap protection and timezone; partial error is visible')

        state['export'] = 'error'
        page.locator('#calExportBtn').click()
        expect(notice).to_have_text(MARKUP)
        assert notice.locator('img').count() == 0
        capture('export-provider-error')
        state['export'] = 'network'
        page.locator('#calExportBtn').click()
        expect(notice).to_contain_text('Could not confirm export. Check your calendar before trying again.')
        # Advance retry timers without a wall-clock sleep: neither failure may
        # schedule a silent second POST to an endpoint that creates events.
        page.clock.fast_forward(30000)
        page.wait_for_load_state('networkidle')
        assert len(exports) == 3, exports
        checks.append('Provider/network export failures stay visible, inert, and never auto-retry POST')
        capture('export-network-failure')
        state['outlook'] = False
        with page.expect_download() as downloaded:
            page.locator('#calExportBtn').click()
        downloaded_file = downloaded.value.path().read_text(encoding='utf-8')
        assert downloaded.value.suggested_filename.endswith('.ics')
        assert 'BEGIN:VCALENDAR' in downloaded_file and 'SUMMARY:Algebra practice (Math)' in downloaded_file
        expect(notice).to_contain_text('Calendar file downloaded.')
        assert len(exports) == 3
        checks.append('The same button downloads a real calendar file with no connected provider')
        page.get_by_role('button', name='Undo submitted: History essay', exact=True).click()
        expect(page.locator('#assignmentQueueStatus')).to_contain_text('Moved back to work that needs attention')
        expect(page.locator('#assignmentActionableFilter')).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('#assignmentQueueCount')).to_contain_text('2 to do · 1 waiting')
        expect(page.locator('.assignment-queue-row')).to_have_count(2)
        page.wait_for_function('allAssignments.length === 2')
        assert [write['action'] for write in submission_writes] == ['submitted', 'reopen']
        page.locator('#tab-calendar').click()
        page.locator('#agendaItems button').get_by_text('Find event to edit').click()
        expect(page.locator('#eventEditor')).to_have_attribute('open', '')
        expect(page.locator('#eventEditorForm [name=account]')).to_be_hidden()
        expect(page.locator('#eventEditorForm [name=calendar]')).to_be_hidden()
        expect(page.locator('#eventEditorForm [name=event]')).to_have_value('')
        expect(page.locator('#eventEditorWindow')).to_be_visible()
        options = page.locator('#eventEditorForm [name=event] option')
        expect(options).to_have_count(3)
        expect(options.nth(1)).to_contain_text('Personal · Example · Google Calendar')
        expect(options.nth(2)).to_contain_text('Advanced mathematics and computing classes · school-outreach-coordinators@example.test · Outlook')
        capture('busy-event-window')
        page.locator('#eventEditorForm [name=event]').select_option(label=options.nth(2).text_content())
        expect(page.locator('#eventEditorSource')).to_have_text('Advanced mathematics and computing classes · school-outreach-coordinators@example.test · Outlook')
        event_select = page.locator('#eventEditorForm [name=event]')
        custom_picker = event_select.evaluate("select => getComputedStyle(select).appearance === 'base-select'")
        if width < 600 and custom_picker:
            assert event_select.bounding_box()['height'] > 60, 'The event control must grow when its label wraps.'
        capture('busy-event-source')
        if custom_picker:
            event_select.click()
            page.wait_for_function("document.querySelector('#eventEditorForm [name=event]').matches(':open')")
            capture('busy-event-picker')
            page.keyboard.press('Escape')
        state['cross_calendar'] = False
        page.locator('#eventEditorShowAll').click()
        expect(page.locator('#eventEditorForm [name=event] option')).to_have_count(3)
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('#agendaItems button').get_by_text('Find event to edit').click()
        expect(page.locator('#eventEditorForm [name=event] option')).to_have_count(2)
        checks.append('The busy interval searches both connected providers with source labels and manual calendar browsing')
        page.locator('#eventEditorForm [name=eventSearch]').fill('Practice')
        expect(page.locator('#eventEditorStatus')).to_have_text('1 event matches.')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        page.locator('#eventEditorReview').click()
        page.locator('#eventEditorForm [name=eventSearch]').fill('missing')
        expect(page.locator('#eventEditorSave')).to_be_hidden()
        expect(page.locator('#eventEditorForm [name=event]')).to_be_disabled()
        page.locator('#eventEditorForm [name=eventSearch]').fill('Practice')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        page.locator('#eventEditorReview').click()
        checks.append('Search filters event names and invalidates an earlier review')
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('#agendaItems button').get_by_text('Find event to edit').click()
        expect(page.locator('#eventEditorSave')).to_be_hidden()
        expect(page.locator('#eventEditorForm [name=event]')).to_have_value('')
        assert not event_edits
        checks.append('A busy block opens the chooser without guessing or writing an event')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        page.locator('#eventEditorReview').click()
        page.locator('[data-agenda-view=week]').click()
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('.agenda-week-day').nth(1).get_by_text('Find event to edit').click()
        expect(page.locator('#agendaDate')).to_have_value('2026-11-03')
        expect(page.locator('#eventEditorForm [name=event]')).to_have_value('')
        expect(page.locator('#eventEditorSave')).to_be_hidden()
        assert editor_dates[-1] == '2026-11-02' and not event_edits
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('#agendaDate').fill('2026-11-02')
        expect(page.locator('#eventEditorWindow')).to_be_hidden()
        page.locator('#eventEditorForm [name=event]').select_option('0')
        page.locator('#eventEditorReview').click()
        page.locator('[data-agenda-view=week]').click()
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('.agenda-week-day h3 button').nth(1).click()
        expect(page.locator('#agendaDate')).to_have_value('2026-11-03')
        assert editor_dates[-1] == '2026-11-03'
        expect(page.locator('#eventEditorSave')).to_be_hidden()
        page.locator('[data-agenda-view=month]').click()
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('#agendaRange button').nth(3).click()
        expect(page.locator('#agendaDate')).to_have_value('2026-11-04')
        assert editor_dates[-1] == '2026-11-04'
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('#agendaDate').fill('2026-11-02')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        checks.append('Selecting a week or month day refreshes the event editor before another change')
        page.locator('#eventEditorForm [name=start]').fill('2026-11-03T09:00')
        expect(page.locator('#eventEditorForm [name=end]')).to_have_value('2026-11-03T10:00')
        page.locator('#eventEditorForm [name=start]').fill('2026-11-02T10:00')
        expect(page.locator('#eventEditorForm [name=end]')).to_have_value('2026-11-02T11:00')
        assert not event_edits
        checks.append('Changing the start preserves the current event duration before review')
        page.locator('#eventLater').click()
        expect(page.locator('#eventEditorForm [name=start]')).to_have_value('2026-11-03T10:00')
        expect(page.locator('#eventEditorForm [name=end]')).to_have_value('2026-11-03T11:00')
        page.locator('#eventEarlier').click()
        page.locator('#eventShorter').click()
        page.locator('#eventShorter').click()
        expect(page.locator('#eventEditorForm [name=end]')).to_have_value('2026-11-02T10:30')
        page.locator('#eventEditorReview').click()
        expect(page.locator('#eventEditorPreview')).to_contain_text('Only this occurrence changes')
        assert not event_edits
        capture('event-editor-review')
        page.locator('#eventEditorSave').click()
        expect(page.locator('#eventEditorStatus')).to_have_text('Event updated.')
        assert len(event_edits) == 1 and event_edits[0]['end'] == '2026-11-02T10:30:00+09:00'
        checks.append('Selected calendar occurrence is reviewed before a synthetic move and duration change')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        page.locator('#eventRepeatLoad').click()
        page.locator('#eventRepeatInterval').fill('2')
        page.locator('#eventRepeatFrequency').select_option('monthly')
        page.locator('#eventRepeatReview').click()
        expect(page.locator('#eventRepeatPreview')).to_contain_text('whole series')
        assert len(event_edits) == 1
        capture('event-editor-repeat-review')
        page.locator('#eventRepeatSave').click()
        expect(page.locator('#eventEditorStatus')).to_have_text('Repeat interval updated.')
        assert len(event_edits) == 2 and event_edits[1]['frequency'] == 'monthly' and event_edits[1]['interval'] == 2
        checks.append('A synthetic series frequency change is reviewed before it is saved')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        page.locator('#eventRepeatLoad').click()
        page.locator('#eventRepeatEndMode').select_option('never')
        page.locator('#eventRepeatReview').click()
        expect(page.locator('#eventRepeatPreview')).to_contain_text('continue indefinitely')
        assert len(event_edits) == 2
        capture('event-editor-repeat-no-end-review')
        checks.append('Removing a series end is disclosed before any write')
        state['single'] = True
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('#agendaDate').dispatch_event('change')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        expect(page.locator('#eventRepeatLoad')).to_have_text('Make this repeat')
        page.locator('#eventRepeatLoad').click()
        page.locator('#eventRepeatFrequency').select_option('weekly')
        page.locator('#eventRepeatWeekdays input[value=friday]').check()
        expect(page.locator('#eventRepeatWeekdays')).to_be_visible()
        page.locator('#eventRepeatReview').click()
        expect(page.locator('#eventRepeatPreview')).to_contain_text('no end date')
        expect(page.locator('#eventRepeatPreview')).to_contain_text('Monday, Friday')
        expect(page.locator('#eventRepeatPreview')).to_contain_text('Asia/Tokyo')
        assert len(event_edits) == 2
        capture('event-editor-new-repeat-review')
        page.locator('#eventRepeatSave').click()
        expect(page.locator('#eventEditorStatus')).to_have_text('Repeating series created.')
        assert len(event_edits) == 3 and event_edits[2]['frequency'] == 'weekly' and event_edits[2]['tz'] == 'Asia/Tokyo'
        checks.append('Creating a synthetic recurring series discloses its time zone and open end before saving')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        page.locator('#eventRepeatLoad').click()
        page.locator('#eventRepeatEndMode').select_option('count')
        page.locator('#eventRepeatEndCount').fill('5')
        page.locator('#eventRepeatReview').click()
        expect(page.locator('#eventRepeatPreview')).to_contain_text('after 5 occurrences')
        assert len(event_edits) == 3
        capture('event-editor-repeat-count-review')
        page.locator('#eventRepeatEndMode').select_option('on')
        page.locator('#eventRepeatEndDate').fill('2026-12-15')
        page.locator('#eventRepeatReview').click()
        expect(page.locator('#eventRepeatPreview')).to_contain_text('Later occurrences may disappear')
        assert len(event_edits) == 3
        capture('event-editor-repeat-end-review')
        page.locator('#eventRepeatSave').click()
        expect(page.locator('#eventEditorStatus')).to_have_text('Repeating series created.')
        assert len(event_edits) == 4 and event_edits[3]['end_date'] == '2026-12-15'
        checks.append('A synthetic repeat end date is reviewed before it is saved')
        state['all_day'] = True
        with page.expect_response(lambda res: urlsplit(res.url).path == '/api/calendar/editor/events'):
            page.locator('#agendaDate').dispatch_event('change')
        page.locator('#eventEditorForm [name=event]').select_option('0')
        page.locator('#eventRepeatLoad').click()
        expect(page.locator('#eventSeriesDayFields')).to_be_visible()
        page.locator('#eventSeriesDays').fill('3')
        page.locator('#eventSeriesDaysReview').click()
        expect(page.locator('#eventSeriesDaysPreview')).to_contain_text('whole all-day series 3 days')
        assert len(event_edits) == 4
        capture('event-editor-series-days-review')
        page.locator('#eventSeriesDaysSave').click()
        expect(page.locator('#eventEditorStatus')).to_have_text('Series length updated.')
        assert len(event_edits) == 5 and event_edits[4]['duration_days'] == 3
        checks.append('All-day series length is reviewed before a synthetic provider write')
        checks.append('Undo submitted restores assignment to actionable work without changing LMS')
        # Persist a synthetic untimed block, then exercise the actual preview and commit endpoint.
        with App.app.app_context():
            row = App.SavedSchedule.query.filter_by(user_id=uid, is_active=True).one()
            persisted = json.loads(row.schedule_data)
            persisted['schedule'][0]['blocks'].append({'block_id': 'untimed-test', 'task_id': 'untimed-task',
                'assignment': 'Moved study session', 'duration_minutes': 45, 'unplaced': True})
            row.schedule_data = json.dumps(persisted)
            App.db.session.commit()
        page.evaluate('''plan => { _lastScheduleData = plan; renderInteractive(); }''', persisted)
        page.locator('#tab-interactive').click()
        page.locator('.iv-block').filter(has_text='Moved study session').get_by_role('button', name='Choose time').click()
        expect(page.locator('#placeStudyDialog')).to_be_visible()
        page.locator('#placeStudyTime').fill('14:30')
        page.locator('#placeStudyReview').click()
        expect(page.locator('#placeStudyStatus')).to_contain_text('during Algebra practice')
        expect(page.locator('#placeStudyConfirm')).to_be_hidden()
        page.locator('#placeStudyTime').fill('16:00')
        page.locator('#placeStudyReview').click()
        expect(page.locator('#placeStudyConfirm')).to_be_visible()
        page.locator('#placeStudyTime').fill('16:30')
        expect(page.locator('#placeStudyConfirm')).to_be_hidden()
        page.locator('#placeStudyReview').click()
        expect(page.locator('#placeStudyConfirm')).to_be_visible()
        capture('place-study-review')
        page.locator('#placeStudyConfirm').click()
        expect(page.locator('#placeStudyDialog')).to_be_hidden()
        expect(page.locator('.iv-block').filter(has_text='Moved study session')).to_contain_text('4:30')
        with App.app.app_context():
            saved_plan = json.loads(App.SavedSchedule.query.filter_by(user_id=uid, is_active=True).one().schedule_data)
            placed = next(b for b in saved_plan['schedule'][0]['blocks'] if b['block_id'] == 'untimed-test')
            assert not placed.get('unplaced') and placed['start_iso'].endswith('16:30:00')
        checks.append('An untimed session is placed only after conflict checking and review')
        exact_plan = client.get('/schedule/saved').get_json()
        assert page.evaluate('_scheduleEditRevision') == exact_plan['revision']
        move_button = page.get_by_role('button', name='Move Algebra practice', exact=True)
        move_button.focus()
        move_button.press('Enter')
        with page.expect_response(lambda res: urlsplit(res.url).path == '/schedule/reflow') as keyboard_move:
            page.get_by_role('menuitem', name='Move later in the day').press('Enter')
        assert keyboard_move.value.status == 200 and keyboard_move.value.json()['saved']
        assert study_reflows[-1]['schedule_id'] == exact_plan['id']
        assert study_reflows[-1]['revision'] == exact_plan['revision']
        expect(page.locator('#ivLive')).to_have_text('Study time saved.')
        expect(page.locator('.iv-block').first).to_contain_text('Imported task')
        with page.expect_response(lambda res: urlsplit(res.url).path == '/schedule/reflow') as drop:
            page.evaluate("ivPerformDrop('d1-b2', 0, 1)")
        assert drop.value.status == 200 and drop.value.json()['saved']
        expect(page.locator('.iv-block').first).to_contain_text('Algebra practice')
        stored_order = [b['block_id'] for b in client.get('/schedule/saved').get_json()['data']['schedule'][0]['blocks']]
        assert stored_order[:2] == ['d1-b1', 'd1-b2']
        checks.append('Keyboard and adjacent drop both save the exact loaded revision')
        with App.app.app_context():
            row = App.SavedSchedule.query.filter_by(user_id=uid, is_active=True).one()
            persisted = json.loads(row.schedule_data)
            persisted['schedule'][0]['blocks'].append({'block_id': 'network-test', 'task_id': 'network-task',
                'assignment': 'Network test', 'duration_minutes': 30, 'unplaced': True})
            row.schedule_data = json.dumps(persisted)
            App.db.session.commit()
        page.evaluate('''plan => { _lastScheduleData = plan; renderInteractive(); }''', persisted)
        state['study_failure'] = True
        page.locator('.iv-block').filter(has_text='Network test').get_by_role('button', name='Choose time').click()
        page.locator('#placeStudyTime').fill('18:00')
        page.locator('#placeStudyReview').click()
        expect(page.locator('#placeStudyConfirm')).to_be_visible()
        page.locator('#placeStudyConfirm').click()
        expect(page.locator('#placeStudyStatus')).to_contain_text('Could not confirm the save')
        expect(page.locator('#placeStudyConfirm')).to_be_hidden()
        expect(page.locator('#placeStudyReview')).to_be_disabled()
        page.locator('#placeStudyCancel').click()
        checks.append('An interrupted placement reports an unconfirmed save')
        capture('submission-undo-restored')
        page.goto('https://scheduler.test/scheduler?view=calendar&period=week&date=2026-11-03',
                  wait_until='domcontentloaded')
        expect(page.locator('[data-agenda-view="week"]')).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('#agendaDate')).to_have_value('2026-11-03')
        expect(page.locator('#tab-calendar')).to_have_attribute('aria-selected', 'true')
        page.locator('[data-agenda-view="day"]').click()
        expect(page.locator('[data-agenda-view="day"]')).to_have_attribute('aria-pressed', 'true')
        assert parse_qs(urlsplit(page.url).query) == {
            'view': ['calendar'], 'period': ['day'], 'date': ['2026-11-03'],
        }
        page.locator('#tab-creator').click()
        assert 'view' not in parse_qs(urlsplit(page.url).query)
        checks.append('The calendar URL restores the selected date and period')

        return {'width': width, 'passed': True, 'checks': checks,
                'export_posts': len(exports),
                'browser_errors': errors, 'horizontal_overflow': False}
    finally:
        context.tracing.stop(path=str(OUT / f'trace-{width}.zip'))
        context.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            channel=os.getenv('STUDY_CAMERA_BROWSER_CHANNEL') or None)
        results = [run_width(browser, width) for width in (1280, 390)]
        browser.close()
    report = {'passed': True, 'rendered_signed_in_scheduler': True,
              'source': 'synthetic provider replies; isolated SQLite; no live calendar writes',
              'results': results}
    (OUT / 'result.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report, indent=2))
