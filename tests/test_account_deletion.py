"""Account deletion has to actually delete the account.

Google Play requires a working in-app deletion path, and GDPR/CCPA require
the data to genuinely go. Both are broken by the same quiet failure: a table
carrying a ``users.id`` foreign key that nobody added to the deletion plan.

On SQLite that only leaks orphan rows, so it looks fine locally. On the
Postgres production runs, the unlisted reference makes the final
``DELETE FROM users`` raise and the endpoint returns a 500 — which is how
this shipped with roughly half the tables missing, plus ``day_archive`` for
a table actually named ``day_archives``.

The first test below is the one that matters: it walks the live model
registry rather than a hand-maintained list, so a model added next year
fails here instead of in production.
"""

from __future__ import annotations

import re
import uuid
from datetime import date, datetime

import pytest

import App as app_module
import chatbot_api
from adaptive_tutor import checks as tutor_checks, education, store as adaptive_store
from primer import store as primer_store


@pytest.fixture
def ctx():
    with app_module.app.app_context():
        yield


def _deletion_plan_source() -> str:
    """The literal body of ``_account_delete_impl``.

    Read as text on purpose. The plan is a local variable built at call time,
    and importing it would mean running a deletion; the point here is to
    check the source names every table, which the text answers directly.
    """
    import inspect

    return inspect.getsource(app_module._account_delete_impl)


def _tables_with_user_fk() -> dict[str, set[str]]:
    """Every mapped table holding a foreign key into ``users.id``, and which
    of its columns hold it.

    Straight off the SQLAlchemy metadata, so it sees models registered from
    ``intelliplan/models/`` as well as the ones declared in App.py. A table
    can carry more than one such column — ``student_links`` has two — and
    clearing only one of them leaves a row that still blocks the delete.
    """
    found: dict[str, set[str]] = {}
    for table in app_module.db.metadata.tables.values():
        for column in table.columns:
            for fk in column.foreign_keys:
                if fk.target_fullname == "users.id":
                    found.setdefault(table.name, set()).add(column.name)
    return found


#: A parenthesised subquery. Stripped before a statement's columns are read,
#: so that `WHERE session_id IN (SELECT id FROM active_sessions WHERE
#: user_id = :uid)` is not taken as evidence that active_focus_samples has a
#: user_id column.
_SUBQUERY = re.compile(r"\(\s*SELECT.*?\)", re.S | re.I)


def _statements_for(table: str, source: str) -> list[str]:
    """Every DELETE/UPDATE in the plan whose *target* is ``table``.

    Matched per-table rather than by searching the whole source, because a
    column name appearing somewhere in the plan proves nothing about the
    statement that actually filters this table. The weaker check passed
    happily while `live_sessions` was filtered on a `user_id` it does not
    have, because `owner_id` appeared further down on the study_groups line.
    """
    pattern = re.compile(
        rf"(?:DELETE\s+FROM|UPDATE)\s+{re.escape(table)}\b[^\"]*", re.S
    )
    return [_SUBQUERY.sub(" ", m.group(0)) for m in pattern.finditer(source)]


def test_every_table_referencing_users_is_covered_on_the_right_column(ctx):
    """The regression guard. Add a model with a foreign key into users.id and
    this fails until the deletion plan learns about it — on the column that
    key actually uses."""
    source = _deletion_plan_source()
    problems = []
    for table, columns in sorted(_tables_with_user_fk().items()):
        if table == "users":
            # Self-reference (referred_by_id), handled by nulling out rather
            # than deleting so a referrer's departure cannot cascade into
            # someone else's account.
            assert "referred_by_id = NULL" in source
            continue
        statements = _statements_for(table, source)
        if not statements:
            problems.append(f"{table}: never targeted")
            continue
        # Every column pointing at users.id has to be filtered on somewhere.
        # student_links carries two, and clearing only one leaves a row that
        # still blocks the user delete.
        blob = " ".join(statements)
        for column in columns:
            if not re.search(rf"\b{re.escape(column)}\b", blob):
                problems.append(f"{table}.{column}: not filtered on")
    assert not problems, "deletion plan gaps: " + "; ".join(problems)


def test_the_plan_never_filters_on_a_column_the_table_does_not_have(ctx):
    """A statement naming a missing column raises, the per-statement except
    swallows it, and the rows stay — invisibly. This is how `live_sessions`
    was filtered on a `user_id` it has never had."""
    source = _deletion_plan_source()
    tables = app_module.db.metadata.tables
    problems = []
    for table_name, table in tables.items():
        real_columns = {c.name for c in table.columns}
        for statement in _statements_for(table_name, source):
            for referenced in re.findall(r"(\w+)\s*=\s*(?::uid|NULL)", statement):
                if referenced not in real_columns:
                    problems.append(f"{table_name}.{referenced} does not exist")
    assert not problems, "; ".join(problems)


def test_the_plan_only_names_tables_that_exist(ctx):
    """A typo like `day_archive` for `day_archives` is swallowed by the
    per-statement except and silently deletes nothing."""
    source = _deletion_plan_source()
    real = (set(app_module.db.metadata.tables) | set(primer_store._META.tables)
            | set(adaptive_store._META.tables) | set(tutor_checks._META.tables) | set(education._META.tables)
            | set(chatbot_api._TUTOR_MEMORY_META.tables))
    named = set(re.findall(r"DELETE FROM (\w+)", source)) | set(
        re.findall(r"UPDATE (\w+) SET", source)
    )
    unknown = sorted(t for t in named if t not in real)
    assert not unknown, f"deletion plan names tables that do not exist: {unknown}"


def test_the_plan_deletes_children_before_their_parents(ctx):
    """Order is load-bearing under enforced foreign keys."""
    source = _deletion_plan_source()

    def position(needle: str) -> int:
        index = source.find(needle)
        assert index != -1, needle
        return index

    # Focus samples reference active_sessions.
    assert position("active_focus_samples") < position("DELETE FROM active_sessions")
    # Votes reference feature_requests.
    assert position("DELETE FROM feature_request_votes") < position(
        "DELETE FROM feature_requests"
    )
    # The user row goes last of all.
    assert position("DELETE FROM users WHERE id") > position("DELETE FROM manual_tasks")


def test_the_lifecycle_email_ledger_is_cleared_but_suppression_is_not(ctx):
    """Unsubscribing is keyed by address precisely so it outlives the
    account. Clearing it on delete would let a re-registered address be
    mailed again."""
    source = _deletion_plan_source()
    assert "DELETE FROM email_sends" in source
    assert "email_suppression" not in source


def test_a_study_group_survives_its_owner_leaving(ctx):
    """Other students' shared workspace is not this user's to delete."""
    source = _deletion_plan_source()
    assert "UPDATE study_groups SET owner_id = NULL" in source
    assert "DELETE FROM study_groups" not in source


def test_admin_grant_erasure_explicitly_handles_both_roles_and_audit_references(ctx):
    source = _deletion_plan_source()
    grants = ' '.join(_statements_for('account_admin_grants', source))
    audit = ' '.join(_statements_for('account_admin_access_audit', source))
    assert 'DELETE FROM account_admin_grants WHERE user_id = :uid' in grants
    assert 'SET granted_by_id = NULL WHERE granted_by_id = :uid' in grants
    assert 'SET actor_id = NULL WHERE actor_id = :uid' in audit
    assert 'SET target_id = NULL WHERE target_id = :uid' in audit
    assert source.index('DELETE FROM account_admin_grants') < source.index('DELETE FROM users WHERE id')


def _admin_erasure_records():
    users = [app_module.User(email=f'admin-erase-{uuid.uuid4().hex}@example.test',
             birth_year=1980, password_hash='x') for _ in range(4)]
    app_module.db.session.add_all(users)
    app_module.db.session.flush()
    issuer, victim, survivor, unrelated = users
    Grant = app_module.app.extensions['account_admin_grant_model']
    Audit = app_module.app.extensions['account_admin_audit_model']
    app_module.db.session.add_all([
        Grant(user_id=victim.id, granted_by_id=issuer.id),
        Grant(user_id=survivor.id, granted_by_id=victim.id),
        Grant(user_id=unrelated.id, granted_by_id=issuer.id),
    ])
    audits = [Audit(actor_id=victim.id, target_id=survivor.id, action='grant'),
              Audit(actor_id=issuer.id, target_id=victim.id, action='grant'),
              Audit(actor_id=victim.id, target_id=victim.id, action='revoke'),
              Audit(actor_id=issuer.id, target_id=unrelated.id, action='grant')]
    app_module.db.session.add_all(audits)
    app_module.db.session.commit()
    return tuple(user.id for user in users), [row.id for row in audits]


def _delete_as(user_id):
    from flask_login import login_user
    user = app_module.db.session.get(app_module.User, user_id)
    with app_module.app.test_request_context():
        login_user(user)
        response = app_module._account_delete_impl()
    return response[0] if isinstance(response, tuple) else response


def test_admin_erasure_preserves_unrelated_authority_and_cannot_leak_to_reused_id(ctx):
    (issuer, victim, survivor, unrelated), audit_ids = _admin_erasure_records()
    response = _delete_as(victim)
    assert response.get_json()['status'] == 'ok'
    app_module.db.session.expire_all()
    Grant = app_module.app.extensions['account_admin_grant_model']
    Audit = app_module.app.extensions['account_admin_audit_model']
    assert app_module.db.session.get(Grant, victim) is None
    assert app_module.db.session.get(Grant, survivor).granted_by_id is None
    assert app_module.db.session.get(Grant, unrelated).granted_by_id == issuer
    assert [(app_module.db.session.get(Audit, identity).actor_id,
             app_module.db.session.get(Audit, identity).target_id) for identity in audit_ids] == [
        (None, survivor), (issuer, None), (None, None), (issuer, unrelated)]
    replacement = app_module.User(id=victim, email=f'reused-{uuid.uuid4().hex}@example.test',
                                  birth_year=1980, password_hash='x')
    app_module.db.session.add(replacement)
    app_module.db.session.commit()
    assert app_module.is_admin(replacement) is False
    assert app_module.is_admin(app_module.db.session.get(app_module.User, survivor)) is True
    assert app_module.is_admin(app_module.db.session.get(app_module.User, unrelated)) is True


def test_admin_erasure_rolls_back_grants_and_audit_with_failed_account_delete(ctx):
    from sqlalchemy import event
    (issuer, victim, survivor, unrelated), audit_ids = _admin_erasure_records()
    def fail_user_delete(conn, cursor, statement, parameters, context, executemany):
        if statement.strip().startswith('DELETE FROM users WHERE id'):
            raise RuntimeError('Synthetic final-delete failure')
    event.listen(app_module.db.engine, 'before_cursor_execute', fail_user_delete)
    try:
        response = _delete_as(victim)
    finally:
        event.remove(app_module.db.engine, 'before_cursor_execute', fail_user_delete)
    assert response.get_json()['status'] == 'error'
    app_module.db.session.expire_all()
    Grant = app_module.app.extensions['account_admin_grant_model']
    Audit = app_module.app.extensions['account_admin_audit_model']
    assert app_module.db.session.get(app_module.User, victim) is not None
    assert app_module.db.session.get(Grant, victim).granted_by_id == issuer
    assert app_module.db.session.get(Grant, survivor).granted_by_id == victim
    assert app_module.db.session.get(Grant, unrelated).granted_by_id == issuer
    assert [(app_module.db.session.get(Audit, identity).actor_id,
             app_module.db.session.get(Audit, identity).target_id) for identity in audit_ids] == [
        (victim, survivor), (issuer, victim), (victim, victim), (issuer, unrelated)]


def test_deleting_an_account_removes_the_user_and_their_rows(ctx):
    """End to end against the real database."""
    user = app_module.User(
        email=f"del-{uuid.uuid4().hex[:10]}@example.test",
        name="Sam",
        birth_year=2000,
        password_hash="x",
        created_at=datetime.utcnow(),
        learning_notes_json='{"enabled":true,"items":[{"title":"Synthetic note to erase"}]}',
    )
    app_module.db.session.add(user)
    app_module.db.session.commit()
    user_id = user.id
    primer_learner = primer_store.create_learner(user_id, 'Sky', 'forest')
    primer_nonce = uuid.uuid4().hex
    primer_store.reveal_hint(primer_learner['id'], primer_nonce, 0)
    primer_store.record_attempt(primer_learner['id'], 'read_sounds', 'sound_m', primer_nonce, True)
    primer_store.set_weekly_goal(primer_learner['id'], 4)
    primer_store.record_offline_checkin(primer_learner['id'], 'Reading')
    primer_store.create_nudge(primer_learner['id'], 'explore')

    tutor_checks.ensure_tables()
    education.ensure_tables()
    app_module.db.session.execute(education.PLAN.insert().values(
        owner_id=user_id, goal_json='{}', snapshot_json='{}', steps_json='[]',
        progress_json='{}', revision=1, updated_at=datetime.utcnow()))
    adaptive_store.ensure_tables()
    chatbot_api._ensure_tutor_memory_table()
    profile_id = app_module.db.session.execute(adaptive_store.PROFILE.insert().values(
        user_id=user_id, guest_session_id=None)).inserted_primary_key[0]
    app_module.db.session.execute(adaptive_store.MASTERY.insert().values(
        profile_id=profile_id, subject='Math', topic='Old inferred score',
        mastery_score=60, confidence_level=20, total_attempts=1,
        correct_attempts=1, last_practiced=datetime.utcnow(),
        created_at=datetime.utcnow(), updated_at=datetime.utcnow()))
    app_module.db.session.execute(tutor_checks.ATTEMPT.insert().values(
        owner_id=user_id, nonce=uuid.uuid4().hex, grade=7, skill_id='g7m0',
        sequence=0, item_id='v1g7m0-00001', correct=True, assisted=False,
        created_at=datetime.utcnow()))
    app_module.db.session.execute(tutor_checks.HINT.insert().values(
        owner_id=user_id, nonce=uuid.uuid4().hex, skill_id='g7m0',
        sequence=1, created_at=datetime.utcnow()))
    app_module.db.session.execute(chatbot_api._TUTOR_MEMORY_TABLE.insert().values(
        user_id=user_id, messages_json='[]', profile_json='{}'))
    app_module.db.session.execute(chatbot_api._TUTOR_CONVO_TABLE.insert().values(
        user_id=user_id, title='Old chat', messages_json='[]'))
    app_module.db.session.commit()

    app_module.db.session.add_all(
        [
            app_module.ManualTask(user_id=user_id, title="A task"),
            app_module.SavedSchedule(user_id=user_id, name="Week", schedule_data="{}"),
            app_module.DayArchive(
                user_id=user_id,
                archive_date=date(2026, 8, 1),
                item_type="schedule",
                payload="{}",
            ),
            app_module.EmailSend(user_id=user_id, email_key="welcome", status="sent"),
            app_module.ActiveSession(user_id=user_id, title="Session", state="paused"),
        ]
    )
    app_module.db.session.add(app_module.OpenAIIdentityLink(
        user_id=user_id, issuer="https://auth.openai.com", client_id="oaiapp_test",
        subject=f"delete-{uuid.uuid4().hex}",
    ))
    app_module.db.session.add(app_module.OpenAISignInTransaction(
        user_id=user_id, state_hash=uuid.uuid4().hex, browser_hash=uuid.uuid4().hex,
        nonce="temporary-nonce", code_verifier="temporary-verifier",
        expires_at=datetime.utcnow(),
    ))
    app_module.db.session.commit()

    app_module._lms_cache_put(user_id, [{'title': 'Synthetic cached task'}])
    app_module._lms_calendar_cache_put(user_id, [{'title': 'Synthetic cached deadline'}])
    with app_module.app.test_request_context():
        from flask_login import login_user

        login_user(user)
        response = app_module._account_delete_impl()

    payload = response[0] if isinstance(response, tuple) else response
    assert payload.get_json()["status"] == "ok", payload.get_json()
    assert app_module._lms_cache_get(user_id) is None
    assert app_module._lms_calendar_cache_get(user_id) is None

    app_module.db.session.expire_all()
    assert app_module.User.query.filter_by(id=user_id).first() is None
    assert app_module.OpenAIIdentityLink.query.filter_by(user_id=user_id).count() == 0
    assert app_module.OpenAISignInTransaction.query.filter_by(user_id=user_id).count() == 0
    for model in (
        app_module.ManualTask,
        app_module.SavedSchedule,
        app_module.DayArchive,
        app_module.EmailSend,
        app_module.ActiveSession,
    ):
        assert model.query.filter_by(user_id=user_id).count() == 0, model.__name__
    from sqlalchemy import select
    assert app_module.db.session.execute(select(primer_store.LEARNER).where(primer_store.LEARNER.c.owner_id == user_id)).first() is None
    assert app_module.db.session.execute(select(primer_store.STATE).where(primer_store.STATE.c.learner_id == primer_learner['id'])).first() is None
    assert app_module.db.session.execute(select(primer_store.ATTEMPT).where(primer_store.ATTEMPT.c.learner_id == primer_learner['id'])).first() is None
    assert app_module.db.session.execute(select(primer_store.HINT).where(primer_store.HINT.c.learner_id == primer_learner['id'])).first() is None
    assert app_module.db.session.execute(select(primer_store.JOURNEY).where(primer_store.JOURNEY.c.learner_id == primer_learner['id'])).first() is None
    assert app_module.db.session.execute(select(primer_store.PARENT_SETTING).where(primer_store.PARENT_SETTING.c.learner_id == primer_learner['id'])).first() is None
    assert app_module.db.session.execute(select(primer_store.OFFLINE_CHECKIN).where(primer_store.OFFLINE_CHECKIN.c.learner_id == primer_learner['id'])).first() is None
    assert app_module.db.session.execute(select(primer_store.NUDGE).where(primer_store.NUDGE.c.learner_id == primer_learner['id'])).first() is None
    assert app_module.db.session.execute(select(primer_store.PROFILE).where(primer_store.PROFILE.c.learner_id == primer_learner['id'])).first() is None
    assert app_module.db.session.execute(select(tutor_checks.ATTEMPT).where(tutor_checks.ATTEMPT.c.owner_id == user_id)).first() is None
    assert app_module.db.session.execute(select(education.PLAN).where(education.PLAN.c.owner_id == user_id)).first() is None
    assert app_module.db.session.execute(select(tutor_checks.HINT).where(tutor_checks.HINT.c.owner_id == user_id)).first() is None
    assert app_module.db.session.execute(select(adaptive_store.PROFILE).where(adaptive_store.PROFILE.c.user_id == user_id)).first() is None
    assert app_module.db.session.execute(select(adaptive_store.MASTERY).where(adaptive_store.MASTERY.c.profile_id == profile_id)).first() is None
    assert app_module.db.session.execute(select(chatbot_api._TUTOR_MEMORY_TABLE).where(chatbot_api._TUTOR_MEMORY_TABLE.c.user_id == user_id)).first() is None
    assert app_module.db.session.execute(select(chatbot_api._TUTOR_CONVO_TABLE).where(chatbot_api._TUTOR_CONVO_TABLE.c.user_id == user_id)).first() is None


def test_foundations_family_page_is_private_and_renders(ctx):
    client = app_module.app.test_client()
    anonymous = client.get('/foundations/parent')
    assert anonymous.status_code in (302, 303)
    assert '/login' in anonymous.headers['Location']
    user = app_module.User(
        email=f"family-{uuid.uuid4().hex[:10]}@example.test",
        name="Family",
        birth_year=2000,
        password_hash="x",
        created_at=datetime.utcnow(),
    )
    app_module.db.session.add(user)
    app_module.db.session.commit()
    with app_module.app.test_request_context('/foundations/parent'):
        from flask_login import login_user
        login_user(user)
        page = app_module.app.full_dispatch_request()
    assert page.status_code == 200, page.headers.get('Location')
    assert b'parentWorkspace' in page.data
    assert b'foundations_parent.js' in page.data
    assert b'noindex' in page.data.lower()
    with app_module.app.test_request_context():
        from flask_login import login_user
        login_user(user)
        app_module._account_delete_impl()


# ── The public deletion page ────────────────────────────────────────
#
# Google Play requires a URL explaining how to delete an account, reachable
# without installing the app and without signing in. The Play Console field
# points at it, so a regression here is a store-listing failure rather than a
# broken page — and it would fail silently, since nothing else links to it.


def test_the_deletion_page_is_public(ctx):
    client = app_module.app.test_client()
    for path in ("/delete-account", "/account-deletion"):
        response = client.get(path)
        assert response.status_code == 200, f"{path} -> {response.status_code}"


def test_the_deletion_page_explains_both_routes_and_the_exceptions(ctx):
    """A page that only says 'email us' does not satisfy the policy, and one
    that claims everything is deleted contradicts what deletion does."""
    body = app_module.app.test_client().get("/delete-account").get_data(as_text=True)
    for phrase in (
        "Settings",              # the in-app route
        "Delete account",
        "What gets deleted",
        "Study groups you created",   # the retention exception
        "unsubscribe list",
    ):
        assert phrase in body, phrase


def test_the_deletion_page_needs_no_session(ctx):
    """It renders for a signed-out visitor — a reviewer opens it cold."""
    with app_module.app.test_client() as client:
        with client.session_transaction() as session:
            session.clear()
        assert client.get("/delete-account").status_code == 200
