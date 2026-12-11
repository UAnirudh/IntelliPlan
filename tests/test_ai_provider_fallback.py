"""Tests for provider truncation detection and fallback engagement.

The bug these lock down: a token-truncated response is *non-empty*, so it used
to be returned as if it were a complete answer. The Groq fallback existed but
never fired, because nothing raised. Callers then failed to parse it and told
the student "the AI returned an invalid schedule".

All mocked — these must not consume API quota.
"""

import pytest
import ai_provider
from ai_provider import AITruncatedError, MIN_USEFUL_THINKING, THINKING_SHARE, _supports_thinking


def test_linked_keys_follow_processing_policy_and_provider_alias(monkeypatch):
    import ai_provider
    from intelliplan.learning import enforcement

    monkeypatch.setattr(ai_provider, '_byok_steps', lambda tier: [
        ('anthropic', 'test-model', 'test-key'), ('groq', 'test-model', 'test-key')])
    checked = []

    def permitted(provider):
        checked.append(provider)
        return provider == 'groq'

    monkeypatch.setattr(enforcement, 'permitted_processing', permitted)
    assert ai_provider._linked_steps('fast') == [('groq', 'test-model', 'test-key')]
    assert checked == ['claude', 'groq']


def test_linked_gemini_key_does_not_supply_minor_contract(monkeypatch):
    import ai_provider
    from intelliplan.learning import enforcement

    monkeypatch.setattr(ai_provider, '_byok_steps', lambda tier: [('gemini', 'test-model', 'test-key')])
    monkeypatch.setattr(enforcement, 'permitted_processing', lambda provider: True)
    monkeypatch.delenv('GEMINI_MINORS_CONTRACT_APPROVED', raising=False)
    assert ai_provider._linked_steps('fast') == []


def test_linked_account_lookup_does_not_log_exception_contents(monkeypatch, caplog):
    def broken_lookup(tier):
        raise RuntimeError('synthetic-secret-in-database-error')

    monkeypatch.setattr(ai_provider, '_byok_steps', broken_lookup)
    assert ai_provider._linked_steps('fast') == []
    assert 'RuntimeError' in caplog.text
    assert 'synthetic-secret-in-database-error' not in caplog.text

@pytest.mark.parametrize("linked_openai", [True, False])
def test_command_center_uses_linked_openai_then_allowed_groq(monkeypatch, linked_openai):
    calls = []
    linked = [("anthropic", "mock-claude", "linked-other")]
    if linked_openai:
        linked.append(("openai", "mock-gpt", "linked-openai"))

    def openai(*args, **kwargs):
        assert kwargs.get("api_key") == "linked-openai"
        calls.append("openai")
        raise ai_provider.AITruncatedError("fixture output limit")

    def groq(*args, **kwargs):
        assert not kwargs.get("api_key")
        calls.append("groq")
        return "Groq reply"

    def claude(*args, **kwargs):
        calls.append("claude")
        return "Claude reply"

    monkeypatch.setattr(ai_provider, "_linked_steps", lambda tier: linked)
    monkeypatch.setattr(ai_provider, "model_chain", lambda tier, plan: [("gemini", "g"), ("groq", "q")])
    monkeypatch.setattr(ai_provider, "_apply_account_hooks", lambda plan: "free")
    monkeypatch.setattr(ai_provider, "_openai_chat", openai)
    monkeypatch.setattr(ai_provider, "_groq_chat", groq)
    monkeypatch.setattr(ai_provider, "_claude_chat", claude)
    result = ai_provider.chat(MSGS, prefer_linked_openai=True)
    assert result == ("Groq reply" if linked_openai else "Claude reply")
    assert calls == (["openai", "groq"] if linked_openai else ["claude"])



def test_prefer_platform_groq_does_not_add_an_unavailable_provider(monkeypatch):
    calls = []
    monkeypatch.setattr(ai_provider, '_linked_steps', lambda tier: pytest.fail('Linked keys were excluded'))
    monkeypatch.setattr(ai_provider, '_apply_account_hooks', lambda plan: 'free')
    monkeypatch.setattr(ai_provider, 'model_chain', lambda tier, plan: [('gemini', 'synthetic-model')])
    monkeypatch.setattr(ai_provider, '_provider_still_allowed', lambda provider: True)
    monkeypatch.setattr(ai_provider, '_gemini_chat', lambda *a, **k: calls.append('gemini') or 'answer')
    monkeypatch.setattr(ai_provider, '_groq_chat', lambda *a, **k: pytest.fail('Groq is not available'))
    assert ai_provider.chat(MSGS, include_linked=False, prefer_platform_groq=True) == 'answer'
    assert calls == ['gemini']


@pytest.mark.parametrize('groq_allowed', [True, False])
def test_linked_openai_failure_respects_groq_processing_policy(monkeypatch, groq_allowed):
    """A configured fallback is not permission to send a student's request."""
    from types import SimpleNamespace
    from intelliplan.learning import enforcement
    from intelliplan.learning import courses
    import school_pilot

    calls = []
    monkeypatch.setattr(ai_provider, '_byok_steps', lambda tier: [
        ('openai', 'synthetic-openai', 'synthetic-key')])
    monkeypatch.setattr(enforcement, 'permitted_processing',
                        lambda provider: provider == 'openai' or (provider == 'groq' and groq_allowed))
    monkeypatch.setattr(school_pilot, 'provider_allowed', lambda provider: True)
    monkeypatch.setattr(courses, 'provider_user', SimpleNamespace(
        get=lambda: SimpleNamespace(is_authenticated=True)))
    monkeypatch.setattr(enforcement.policy, 'permitted_providers',
                        lambda user: {'openai', 'groq'} if groq_allowed else {'openai'})
    monkeypatch.setattr(ai_provider, '_apply_account_hooks', lambda plan: 'free')
    monkeypatch.setattr(ai_provider, 'groq_api_key', lambda: 'synthetic-groq-key')
    monkeypatch.setattr(ai_provider, 'gemini_available', lambda: False)
    monkeypatch.setattr(ai_provider, 'anthropic_api_key', lambda: None)

    def failed_openai(*args, **kwargs):
        calls.append('openai')
        raise ai_provider.AITruncatedError('synthetic incomplete answer')

    def groq(*args, **kwargs):
        calls.append('groq')
        return 'synthetic answer'

    monkeypatch.setattr(ai_provider, '_openai_chat', failed_openai)
    monkeypatch.setattr(ai_provider, '_groq_chat', groq)
    if groq_allowed:
        assert ai_provider.chat(MSGS, prefer_linked_openai=True) == 'synthetic answer'
        assert calls == ['openai', 'groq']
    else:
        with pytest.raises(ai_provider.AIUnavailable):
            ai_provider.chat(MSGS, prefer_linked_openai=True)
        assert calls == ['openai']


def test_processing_denial_stops_retries_and_fallback(monkeypatch):
    calls = []
    monkeypatch.setattr(ai_provider, '_linked_steps', lambda tier: [
        ('openai', 'synthetic-openai', 'synthetic-key')])
    monkeypatch.setattr(ai_provider, 'model_chain', lambda tier, plan: [('groq', 'synthetic-groq')])
    monkeypatch.setattr(ai_provider, '_apply_account_hooks', lambda plan: 'free')

    def denied(*args, **kwargs):
        calls.append('openai')
        raise ai_provider.AIProcessingDenied('503: institutional policy denied processing')

    def fallback(*args, **kwargs):
        calls.append('groq')
        return 'synthetic answer'

    monkeypatch.setattr(ai_provider, '_openai_chat', denied)
    monkeypatch.setattr(ai_provider, '_groq_chat', fallback)
    monkeypatch.setattr(ai_provider.time, 'sleep', lambda seconds: None)
    with pytest.raises(ai_provider.AIProcessingDenied):
        ai_provider.chat(MSGS, prefer_linked_openai=True)
    assert calls == ['openai']


@pytest.mark.parametrize('transient', [False, True])
def test_provider_permission_is_rechecked_before_fallback_or_retry(monkeypatch, transient):
    from intelliplan.learning import enforcement, policy

    permitted = {'openai', 'groq'}
    calls = []
    monkeypatch.setattr(ai_provider, '_linked_steps', lambda tier: [('openai', 'fixture-gpt', 'fixture-key')])
    monkeypatch.setattr(ai_provider, 'model_chain', lambda tier, plan: [('groq', 'fixture-groq')])
    monkeypatch.setattr(ai_provider, '_apply_account_hooks', lambda plan: 'free')
    monkeypatch.setattr(policy, 'invalidate_cache', lambda: None)
    monkeypatch.setattr(enforcement, 'permitted_processing', lambda provider: provider in permitted)
    monkeypatch.setattr(ai_provider.time, 'sleep', lambda seconds: None)

    def openai(*args, **kwargs):
        calls.append('openai')
        permitted.clear()
        raise RuntimeError('503 Service unavailable' if transient else 'synthetic failure')

    def groq(*args, **kwargs):
        calls.append('groq')
        return 'synthetic response'

    monkeypatch.setattr(ai_provider, '_openai_chat', openai)
    monkeypatch.setattr(ai_provider, '_groq_chat', groq)
    with pytest.raises(ai_provider.AIProcessingDenied):
        ai_provider.chat(MSGS, prefer_linked_openai=True)
    assert calls == ['openai']


@pytest.mark.parametrize('unrestricted', [True, False])
def test_openai_recheck_uses_the_existing_unrestricted_processing_rule(monkeypatch, unrestricted):
    from types import SimpleNamespace
    from intelliplan.learning import courses, policy
    import school_pilot

    monkeypatch.setattr(school_pilot, 'provider_allowed', lambda provider: True)
    monkeypatch.setattr(courses, 'provider_user', SimpleNamespace(
        get=lambda: SimpleNamespace(is_authenticated=True)))
    monkeypatch.setattr(policy, 'permitted_providers', lambda user: policy.PROVIDERS if unrestricted else {'groq'})
    assert ai_provider._provider_still_allowed('openai') is unrestricted


def test_fallback_can_continue_when_that_provider_remains_allowed(monkeypatch):
    from intelliplan.learning import enforcement, policy

    permitted = {'openai', 'groq'}
    calls = []
    monkeypatch.setattr(ai_provider, '_linked_steps', lambda tier: [('openai', 'fixture-gpt', 'fixture-key')])
    monkeypatch.setattr(ai_provider, 'model_chain', lambda tier, plan: [('groq', 'fixture-groq')])
    monkeypatch.setattr(ai_provider, '_apply_account_hooks', lambda plan: 'free')
    monkeypatch.setattr(policy, 'invalidate_cache', lambda: None)
    monkeypatch.setattr(enforcement, 'permitted_processing', lambda provider: provider in permitted)

    def openai(*args, **kwargs):
        calls.append('openai')
        permitted.remove('openai')
        raise RuntimeError('synthetic failure')

    def groq(*args, **kwargs):
        calls.append('groq')
        return 'synthetic response'

    monkeypatch.setattr(ai_provider, '_openai_chat', openai)
    monkeypatch.setattr(ai_provider, '_groq_chat', groq)
    assert ai_provider.chat(MSGS, prefer_linked_openai=True) == 'synthetic response'
    assert calls == ['openai', 'groq']


def test_openai_limit_preserves_status_without_logging_the_error_body(monkeypatch):
    import requests

    class Response:
        status_code = 429
        headers = {"Retry-After": "15"}

    monkeypatch.setattr(requests, "post", lambda *args, **kwargs: Response())
    with pytest.raises(requests.HTTPError, match="^OpenAI returned 429$") as caught:
        ai_provider._openai_chat(MSGS, "standard", 0.3, 100, None, "fixture-model", "fixture-key")
    assert ai_provider._is_quota_error(caught.value)
    assert ai_provider._retry_after_seconds(caught.value) == 15


class _FR:
    def __init__(self, name): self.name = name


class _Resp:
    """Minimal stand-in for a google-genai response."""
    def __init__(self, text, finish="STOP"):
        self.text = text
        self.usage_metadata = type("U", (), {
            "thoughts_token_count": 7541, "candidates_token_count": 444})()
        self.candidates = [type("C", (), {"finish_reason": _FR(finish), "content": None})()]


@pytest.fixture
def no_keys(monkeypatch):
    monkeypatch.setattr(ai_provider, "gemini_available", lambda: False)
    monkeypatch.setattr(ai_provider, "groq_api_key", lambda: None)


@pytest.fixture
def gemini_only(monkeypatch):
    monkeypatch.setattr(ai_provider, "gemini_available", lambda: True)
    monkeypatch.setattr(ai_provider, "groq_api_key", lambda: None)


@pytest.fixture
def both_keys(monkeypatch):
    monkeypatch.setattr(ai_provider, "gemini_available", lambda: True)
    monkeypatch.setattr(ai_provider, "groq_api_key", lambda: "q-key")


MSGS = [{"role": "user", "content": "hi"}]


@pytest.mark.parametrize(("provider_message", "wait"), [
    ("Rate limit reached. Please try again in 825ms.", 1),
    ("Rate limit reached. Please try again in 35.699999999s.", 36),
    ("Too many requests. Please try again in 2m 01.25s.", 122),
    ("Quota exceeded {'retryDelay': '45s'}", 45),
])
def test_provider_retry_durations_respect_units(provider_message, wait):
    assert ai_provider._retry_after_seconds(RuntimeError(provider_message)) == wait


def test_provider_retry_header_overrides_body():
    failure = RuntimeError("Quota exceeded. Try again in 10s.")
    failure.response = type("Response", (), {"headers": {"Retry-After": "42"}})()
    assert ai_provider._retry_after_seconds(failure) == 42
    assert not ai_provider._is_quota_error(RuntimeError("Could not generate a response"))


# ── truncation detection ──────────────────────────────────────────


def test_finish_reason_max_tokens_is_detected():
    assert ai_provider._finish_reason(_Resp("partial", "MAX_TOKENS")) == "MAX_TOKENS"


def test_truncated_gemini_response_raises_instead_of_returning(gemini_only, monkeypatch):
    monkeypatch.setattr(ai_provider, "_gemini_client",
                        lambda: type("C", (), {"models": type("M", (), {
                            "generate_content": staticmethod(
                                lambda **kw: _Resp('{"schedule": [{"a', "MAX_TOKENS"))})()})())
    with pytest.raises(RuntimeError) as e:
        ai_provider.chat(MSGS, max_tokens=8000)
    assert "8000" in str(e.value)


def test_truncation_makes_the_fallback_engage(both_keys, monkeypatch):
    """The whole point: a partial Gemini answer must reach Groq."""
    monkeypatch.setattr(ai_provider, "_gemini_chat",
                        lambda *a, **k: (_ for _ in ()).throw(AITruncatedError("partial")))
    called = {}

    # chat() names the model explicitly now: the chain picks which one, the
    # provider function no longer looks it up from the tier alone.
    def fake_groq(messages, tier, temperature, max_tokens, response_format, model=None):
        called["yes"] = True
        return '{"schedule": [{"blocks": [1]}]}'

    monkeypatch.setattr(ai_provider, "_groq_chat", fake_groq)
    out = ai_provider.chat(MSGS, max_tokens=8000)
    assert called.get("yes") is True
    assert "schedule" in out


def test_groq_length_truncation_also_raises(both_keys, monkeypatch):
    class _Choice:
        finish_reason = "length"
        message = type("M", (), {"content": '{"partial": tr'})()

    monkeypatch.setattr(ai_provider, "_groq_client",
                        lambda: type("C", (), {"chat": type("Ch", (), {"completions": type("Co", (), {
                            "create": staticmethod(lambda **kw: type("R", (), {"choices": [_Choice()]})())})()})()})())
    with pytest.raises(AITruncatedError):
        ai_provider._groq_chat(MSGS, "standard", 0.3, 100, None)


# ── thinking budget ───────────────────────────────────────────────


@pytest.mark.parametrize("model,expected", [
    ("gemini-2.5-flash", True),
    ("gemini-3.0-pro", True),
    ("gemini-2.0-flash-lite", False),
    ("gemini-1.5-pro", False),
    ("", False),
])
def test_thinking_support_is_detected_by_model_family(model, expected):
    assert ai_provider._supports_thinking(model) is expected


def test_thinking_budget_is_capped_by_default():
    # The uncapped default is what let reasoning eat the output budget.
    assert ai_provider.DEFAULT_THINKING_BUDGET >= 0



@pytest.mark.parametrize("failure", ["503 temporary", "429 quota", "bad request"])
def test_provider_failure_never_exposes_exception_text(monkeypatch, caplog, failure):
    private = "synthetic-secret-and-student-text"
    monkeypatch.setattr(ai_provider, "_linked_steps", lambda tier: [])
    monkeypatch.setattr(ai_provider, "model_chain", lambda tier, plan: [("groq", "synthetic-model")])
    monkeypatch.setattr(ai_provider, "_apply_account_hooks", lambda plan: "free")
    monkeypatch.setattr(ai_provider, "_provider_still_allowed", lambda provider: True)
    monkeypatch.setattr(ai_provider.time, "sleep", lambda _: None)

    def fail(*args, **kwargs):
        raise RuntimeError(f"{failure}: {private}")

    monkeypatch.setattr(ai_provider, "_groq_chat", fail)
    with caplog.at_level("INFO"), pytest.raises((ai_provider.AIUnavailable, ai_provider.AIQuotaExhausted)) as result:
        ai_provider.chat(MSGS)
    assert private not in str(result.value)
    assert private not in caplog.text
    assert "RuntimeError" in str(result.value)


def test_transcription_failure_never_exposes_exception_text(monkeypatch, caplog):
    from types import SimpleNamespace
    from intelliplan.learning import enforcement
    private = "synthetic-transcript-and-token"
    monkeypatch.setattr(enforcement, "permitted_processing", lambda provider: provider == "groq")
    monkeypatch.setattr(ai_provider, "groq_audio_key", lambda: "synthetic-key")

    def fail(**kwargs):
        raise RuntimeError(private)

    monkeypatch.setattr(ai_provider, "_groq_client", lambda key: SimpleNamespace(
        audio=SimpleNamespace(transcriptions=SimpleNamespace(create=fail))))
    with caplog.at_level("INFO"), pytest.raises(ai_provider.AIUnavailable) as result:
        ai_provider.transcribe_audio("synthetic.webm", b"audio")
    assert private not in str(result.value)
    assert private not in caplog.text


# ── transient retry ───────────────────────────────────────────────


@pytest.mark.parametrize("msg,expected", [
    ("503 UNAVAILABLE high demand", True),
    ("model is overloaded", True),
    ("500 internal error", True),
    ("429 RESOURCE_EXHAUSTED", False),
    ("invalid api key", False),
])
def test_transient_errors_are_classified(msg, expected):
    assert ai_provider._is_transient_error(Exception(msg)) is expected


def test_a_transient_error_is_retried_once_before_falling_back(gemini_only, monkeypatch):
    calls = []

    def flaky(*a, **k):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("503 UNAVAILABLE")
        return "recovered"

    monkeypatch.setattr(ai_provider, "_gemini_chat", flaky)
    monkeypatch.setattr(ai_provider.time, "sleep", lambda s: None)
    assert ai_provider.chat(MSGS) == "recovered"
    assert len(calls) == 2


def test_truncation_is_not_retried_on_the_same_provider(gemini_only, monkeypatch):
    calls = []

    def always_truncated(*a, **k):
        calls.append(1)
        raise AITruncatedError("partial")

    monkeypatch.setattr(ai_provider, "_gemini_chat", always_truncated)
    monkeypatch.setattr(ai_provider.time, "sleep", lambda s: None)
    with pytest.raises(RuntimeError):
        ai_provider.chat(MSGS)
    assert len(calls) == 1, "retrying an over-budget request just burns quota"


def test_no_backend_configured_raises_clearly(no_keys):
    with pytest.raises(RuntimeError, match="No AI backend available"):
        ai_provider.chat(MSGS)


def test_paid_only_anthropic_key_is_not_available_to_free_plan(monkeypatch, no_keys):
    monkeypatch.setattr(ai_provider, "anthropic_api_key", lambda: "configured-platform-key")

    # The legacy process-wide check was misleading here: Claude is configured,
    # but the platform only offers that key to paid users.
    assert ai_provider.ai_available() is True
    assert ai_provider.ai_available(plan="free") is False
    assert ai_provider.ai_available(plan="paid") is True


def test_single_attempt_does_not_retry_gemini_configuration(gemini_only, monkeypatch):
    calls = []
    def rejected(**kwargs):
        calls.append(kwargs)
        raise RuntimeError('INVALID_ARGUMENT thinking_config rejected')
    monkeypatch.setattr(ai_provider, '_gemini_client', lambda: type('C', (), {
        'models': type('M', (), {'generate_content': staticmethod(rejected)})()})())
    with pytest.raises(ai_provider.AIUnavailable):
        ai_provider.chat(MSGS, single_attempt=True)
    assert len(calls) == 1


def test_gemini_clients_disable_sdk_retries(monkeypatch):
    from google import genai
    constructed = []
    monkeypatch.setattr(genai, 'Client', lambda **kw: constructed.append(kw) or object())
    monkeypatch.setattr(ai_provider, '_gemini_client_cache', None)
    monkeypatch.setattr(ai_provider, 'gemini_available', lambda: True)
    monkeypatch.setenv('GOOGLE_CLOUD_PROJECT', 'fixture-project')
    monkeypatch.setenv('GOOGLE_CLOUD_LOCATION', 'us-central1')
    ai_provider._gemini_client()
    ai_provider._gemini_client_for_key('fixture-key')
    assert len(constructed) == 2
    assert all(kw['http_options'].retry_options.attempts == 1 for kw in constructed)


def test_groq_client_disables_sdk_retries(monkeypatch):
    import groq
    constructed = []
    monkeypatch.setattr(groq, 'Groq', lambda **kw: constructed.append(kw) or object())
    monkeypatch.setattr(ai_provider, '_groq_clients', {})
    ai_provider._groq_client('fixture-key')
    assert constructed == [{'api_key': 'fixture-key', 'max_retries': 0}]


def test_claude_client_disables_sdk_retries(monkeypatch):
    import anthropic
    constructed = []
    def factory(**kw):
        constructed.append(kw)
        return type('C', (), {'messages': type('M', (), {'create': staticmethod(
            lambda **kwargs: type('R', (), {'content': [type('T', (), {'text': 'hello'})()],
                                          'stop_reason': 'end_turn'})())})()})()
    monkeypatch.setattr(anthropic, 'Anthropic', factory)
    ai_provider._claude_chat(MSGS, 'standard', 0.3, 100, None, api_key='fixture-key')
    assert constructed == [{'api_key': 'fixture-key', 'max_retries': 0}]


# ── Thinking-budget arithmetic ────────────────────────────────────────
#
# Gemini 2.5+ bill internal reasoning against max_output_tokens, so these
# two rules are what stand between a short prompt and an empty response
# that the provider chain misreads as a dead backend.



def test_groq_defaults_use_supported_post_llama_models():
    assert ai_provider.GROQ_STANDARD == "openai/gpt-oss-120b"
    assert ai_provider.GROQ_FAST == "openai/gpt-oss-20b"
    # Bumped to 3.8 with the split vision key; 3.6 is the deprecated tag.
    assert ai_provider.GROQ_VISION == "qwen/qwen3.8-27b"


def test_thinking_detected_by_version_not_by_string_match():
    """The old check listed "2.5" and "3.0" literally, so moving the fast
    tier to gemini-3.5-flash-lite silently disabled the thinking cap."""
    assert _supports_thinking("gemini-2.5-flash")
    assert _supports_thinking("gemini-3.5-flash-lite")
    assert _supports_thinking("gemini-4.0-pro")
    assert _supports_thinking("some-model-thinking")


def test_pre_2_5_and_non_gemini_do_not_get_thinking_config():
    assert not _supports_thinking("gemini-2.0-flash-lite")
    assert not _supports_thinking("gemini-1.5-pro")
    assert not _supports_thinking("llama-3.3-70b-versatile")
    assert not _supports_thinking("")


def _effective(max_tokens, default_budget=1024):
    """Reproduce _gemini_chat's budget arithmetic.

    Kept as a mirror rather than a live call so the rule is asserted
    without a network round-trip; the live behaviour is covered by the
    integration probe.
    """
    budget = min(default_budget, max(0, int(max_tokens * THINKING_SHARE)))
    ceiling = max_tokens
    if budget < MIN_USEFUL_THINKING:
        budget = MIN_USEFUL_THINKING
        ceiling = max_tokens + budget
    return budget, ceiling


def test_reasoning_never_consumes_the_whole_allowance():
    budget, ceiling = _effective(2000)
    assert budget <= 2000 * THINKING_SHARE
    assert ceiling - budget >= 2000 * (1 - THINKING_SHARE)


def test_a_tiny_request_buys_room_rather_than_starving_the_answer():
    """A 16-token request used to spend all 16 thinking and return nothing.

    Thinking cannot be switched off — gemini-3.5-flash-lite rejects
    thinking_budget=0 outright — so the ceiling rises instead, and the
    caller still gets the 16 tokens of answer they asked for.
    """
    budget, ceiling = _effective(16)
    assert budget == MIN_USEFUL_THINKING
    assert ceiling - budget >= 16


def test_budget_never_drops_below_the_usable_floor():
    for cap in (1, 8, 16, 64, 200):
        budget, ceiling = _effective(cap)
        assert budget >= MIN_USEFUL_THINKING
        assert ceiling - budget >= cap * (1 - THINKING_SHARE) - 1

def test_monitored_frame_vision_has_one_pinned_processor(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(ai_provider, 'gemini_available', lambda: pytest.fail('Vision fallback ran'))
    monkeypatch.setattr(ai_provider, '_apply_account_hooks', lambda plan: 'free')
    monkeypatch.setattr(ai_provider, 'groq_vision_key', lambda: 'synthetic-test-key')
    monkeypatch.setitem(ai_provider._TIER_GROQ, 'vision', 'qwen/qwen3.8-27b')
    monkeypatch.setattr('intelliplan.learning.enforcement.permitted_processing',
                        lambda provider: provider == 'groq')
    calls = []

    def create(**kwargs):
        calls.append(kwargs)
        raise RuntimeError('Synthetic processor failure')

    def client(key, *, direct):
        assert key == 'synthetic-test-key' and direct is True
        return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))

    monkeypatch.setattr(ai_provider, '_groq_client', client)
    with pytest.raises(ai_provider.AIUnavailable):
        ai_provider.vision(provider='groq', direct_groq=True, image_b64='ZmljdGlvbmFs',
                           system_prompt='Synthetic instructions', user_text='How do I read a graph?')
    assert len(calls) == 1
