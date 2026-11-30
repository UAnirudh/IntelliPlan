"""The learning graph must distinguish unknown evidence from correct or incorrect work."""
from types import SimpleNamespace

from intelliplan.services.learning_graph import LearningGraphService


def test_tutor_interaction_does_not_score_unknown_or_malformed_evidence():
    events, updates = [], []
    service = LearningGraphService(
        event_repo=SimpleNamespace(emit=lambda *a, **k: events.append((a, k))),
        concept_repo=SimpleNamespace(upsert=lambda *a, **k: updates.append((a, k))),
        profile_repo=None, get_study_mastery=None, get_task_feedback=None,
        get_grades=None, get_study_sessions=None, get_streak=None, get_health=None,
    )
    service.on_tutor_interaction(7, "Math", [
        {"concept": "unknown"}, {"concept": "none", "understood": None},
        {"concept": "string", "understood": "true"},
        {"concept": "known", "understood": True},
        {"concept": "needs work", "understood": False},
    ])
    assert len(events) == 1
    assert [entry[0][3] for entry in updates] == ["known", "needs work"]
    assert [entry[1]["correct"] for entry in updates] == [True, False]
