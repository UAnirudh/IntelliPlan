"""Native saved-plan timeline boundary with exact source-document proof."""
from intelliplan.persistence.codec import update_fields
from intelliplan.persistence.schedule_plans import Plan


class MongoPlans:
    def __init__(self, store):
        self.store = store

    def ensure_indexes(self):
        self.store.database.saved_schedules.create_index('id', unique=True)
        self.store.database.saved_schedules.create_index([('user_id', 1), ('is_active', 1), ('created_at', -1), ('id', -1)])

    def active(self, uid):
        raw = self._active_document(self.store.database, uid)
        return Plan(raw) if raw else None

    def _active_document(self, db, uid, *, session=None):
        return db.saved_schedules.find_one({'user_id': int(uid), 'is_active': True},
            sort=[('created_at', -1), ('id', -1)], session=session)

    def replace(self, uid, expected, serialized):
        return self._replace_field(uid, expected, serialized, 'schedule_data')

    def replace_progress(self, uid, expected, serialized):
        return self._replace_field(uid, expected, serialized, 'progress_json')

    def _replace_field(self, uid, expected, serialized, field):
        if not isinstance(serialized, str):
            raise ValueError('A serialized plan is required')
        if expected is None or expected.user_id != int(uid):
            return False
        def write(db, active):
            if not db.users.update_one({'id': int(uid)}, {'$inc': {'_schedule_revision': 1}}, session=active).matched_count:
                return False
            raw = self._active_document(db, uid, session=active)
            if raw is None or raw['id'] != expected.id:
                return False
            current = Plan(raw)
            if any(getattr(current, key, None) != getattr(expected, key, None)
                   for key in ('created_at', 'schedule_data', 'progress_json')):
                return False
            db.saved_schedules.update_one({'_id': raw['_id']}, update_fields({field: serialized}), session=active)
            return True
        return self.store.transaction(write)
