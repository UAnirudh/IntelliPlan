"""Saved-plan reads and conditional timeline writes across SQL and MongoDB."""
from datetime import datetime
from hashlib import sha256
from types import SimpleNamespace

from flask import current_app

from intelliplan.persistence.json_values import dumps_exact
from intelliplan.persistence.records import unpack_record


class Plan(SimpleNamespace):
    def __init__(self, raw):
        values = {'schedule_data': None, 'progress_json': None, **unpack_record(raw)}
        values.pop('_id', None)
        if isinstance(values.get('created_at'), str):
            values['created_at'] = datetime.fromisoformat(values['created_at'])
        super().__init__(**values)


def plan_revision(row):
    """Identify the exact active plan and progress used to render an offer."""
    if row is None:
        return None
    payload = dumps_exact([row.id, row.schedule_data, row.progress_json])
    return sha256(payload.encode("utf-8")).hexdigest()


def plans():
    injected = current_app.extensions.get('schedule_plan_repository')
    if injected is not None:
        return injected
    store = current_app.extensions.get('mongo_store')
    if store is not None:
        from intelliplan.persistence.mongo_schedule_plans import MongoPlans
        return MongoPlans(store)
    from App import SavedSchedule, User, db
    return SQLPlans(db, SavedSchedule, User)


class SQLPlans:
    def __init__(self, db, model, users):
        self.db, self.model, self.users = db, model, users

    def active(self, uid):
        row = self._active_query(uid).populate_existing().first()
        return Plan({column.name: getattr(row, column.name) for column in row.__table__.columns}) if row else None

    def _active_query(self, uid):
        return self.model.query.filter_by(user_id=int(uid), is_active=True).order_by(
            self.model.created_at.desc(), self.model.id.desc())

    def replace(self, uid, expected, serialized):
        return self._replace_field(uid, expected, serialized, 'schedule_data')

    def replace_progress(self, uid, expected, serialized):
        return self._replace_field(uid, expected, serialized, 'progress_json')

    def _replace_field(self, uid, expected, serialized, field):
        if not isinstance(serialized, str):
            raise ValueError('A serialized plan is required')
        if expected is None or expected.user_id != int(uid):
            return False
        try:
            if self.users.query.filter_by(id=int(uid)).populate_existing().with_for_update().first() is None:
                self.db.session.rollback()
                return False
            active = self._active_query(uid).with_entities(self.model.id, self.model.created_at).first()
            if active is None or active.id != expected.id or active.created_at != expected.created_at:
                self.db.session.rollback()
                return False
            changed = self.model.query.filter_by(user_id=int(uid), id=expected.id, is_active=True,
                created_at=expected.created_at, schedule_data=expected.schedule_data,
                progress_json=expected.progress_json).update(
                    {field: serialized}, synchronize_session=False)
            self.db.session.commit()
            return bool(changed)
        except Exception:
            self.db.session.rollback()
            raise
