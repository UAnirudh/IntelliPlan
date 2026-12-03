"""Rescheduling must not report an unsaved or incomplete plan as applied."""

from datetime import datetime
from types import SimpleNamespace

import pytest
from flask import Flask

from intelliplan.api.adjust import AdjustDeps, create_adjust_blueprint


def make_client(finalize, save, outcomes):
    result = SimpleNamespace(summary=lambda: {"headline": "Moved"},
                             disruption=SimpleNamespace(kind="skip_day"),
                             strategy="move", moved_sittings=1, kept_sittings=0)
    service = SimpleNamespace(adjust=lambda *args, **kwargs: (result, {"schedule": [{"blocks": []}]}))
    deps = AdjustDeps(identity=lambda: (1, None), feature_enabled=lambda uid: True,
                      now=lambda: datetime(2026, 12, 2, 9),
                      load_plan=lambda uid, gid: ({"schedule": [{"blocks": []}]}, {"done": True}),
                      build_service=lambda *args: service, finalize=finalize,
                      save_plan=save, record_outcomes=outcomes)
    app = Flask(__name__)
    app.register_blueprint(create_adjust_blueprint(deps))
    return app.test_client()


@pytest.mark.parametrize("preview", [True, False])
def test_finalize_failure_does_not_save_or_record_outcomes(preview):
    def fail(*args):
        raise RuntimeError("synthetic finalization failure")
    def unexpected(*args):
        pytest.fail("must not write")
    client = make_client(fail, unexpected, unexpected)
    response = client.post("/api/schedule/adjust", json={"action": "skip_day", "preview": preview})
    assert response.status_code == 500
    assert response.get_json()["error_code"] == "finalize_failed"
    assert "data" not in response.get_json()


@pytest.mark.parametrize("raises", [False, True])
def test_save_failure_is_not_reported_as_a_success(raises):
    def save(*args):
        if raises:
            raise RuntimeError("synthetic uncertain write")
        return False
    client = make_client(lambda data, old, progress, today: (data, progress), save, lambda *args: None)
    response = client.post("/api/schedule/adjust", json={"action": "skip_day"})
    assert response.status_code == 503
    body = response.get_json()
    assert body["error_code"] == "save_unconfirmed" and "Refresh" in body["message"]
    assert "data" not in body
