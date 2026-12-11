"""Unified AI provider — Groq by default, approved Gemini Vertex optionally.

All IntelliPlan AI features route through this module so we can swap
providers without touching every endpoint.
"""

from __future__ import annotations

import base64
import json
import logging
import math
import os
import re
import time
from email.utils import parsedate_to_datetime
from typing import Any, Callable, Literal

logger = logging.getLogger(__name__)

Tier = Literal["standard", "fast", "vision"]

# ── Model config ──────────────────────────────────────────────────
GEMINI_STANDARD = os.getenv("GEMINI_STANDARD_MODEL", "gemini-2.5-flash")
# gemini-2.0-flash-lite has been retired. The API's own 404 names the
# replacement: "This model models/gemini-2.0-flash-lite is no longer
# available. Please update your code to use models/gemini-3.5-flash-lite".
#
# This mattered more than a model bump: the fast tier is what generates
# the daily briefing, so every 404 fell through to the Groq fallback,
# and with no Groq key configured it fell through again to the static
# template. The Command Center was quietly serving canned text while
# reporting itself healthy — the only trace was one log line per call.
GEMINI_FAST = os.getenv("GEMINI_FAST_MODEL", "gemini-3.5-flash-lite")
GEMINI_VISION = os.getenv("GEMINI_VISION_MODEL", "gemini-2.5-flash")

# Groq decommissioned the Llama 3.3 70B and Llama 3.1 8B models on
# 2026-08-16. Keep the environment variables so deployments can override
# these defaults, but make the supported replacements the out-of-box path.
GROQ_STANDARD = os.getenv("GROQ_STANDARD_MODEL", "openai/gpt-oss-120b")
GROQ_FAST = os.getenv("GROQ_FAST_MODEL", "openai/gpt-oss-20b")
# Qwen 3.8 27B is the current Groq multimodal replacement; photo practice
# validates this vision-capable model before sending an image.
GROQ_VISION = os.getenv("GROQ_VISION_MODEL", "qwen/qwen3.8-27b")
GROQ_WHISPER = os.getenv("GROQ_WHISPER_MODEL", "whisper-large-v3-turbo")
#: Text to speech, so Plani can answer out loud in a voice session.
GROQ_TTS = os.getenv("GROQ_TTS_MODEL", "canopylabs/orpheus-v1-english")
GROQ_TTS_VOICE = os.getenv("GROQ_TTS_VOICE", "hannah")
_GROQ_ENGLISH_VOICES = frozenset({'autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy'})
_GROQ_ARABIC_VOICES = frozenset({'abdullah', 'fahad', 'sultan', 'lulwa', 'noura', 'aisha'})

_TIER_GEMINI = {"standard": GEMINI_STANDARD, "fast": GEMINI_FAST, "vision": GEMINI_VISION}
_TIER_GROQ = {"standard": GROQ_STANDARD, "fast": GROQ_FAST, "vision": GROQ_VISION}

# Claude is the paid-plan model. It is never reachable on a free account, and
# an unset ANTHROPIC_API_KEY simply drops it out of the chain.
CLAUDE_STANDARD = os.getenv("CLAUDE_STANDARD_MODEL", "claude-sonnet-5-5")
CLAUDE_FAST = os.getenv("CLAUDE_FAST_MODEL", "claude-haiku-5-5")
CLAUDE_VISION = os.getenv("CLAUDE_VISION_MODEL", "claude-sonnet-5-5")
_TIER_CLAUDE = {"standard": CLAUDE_STANDARD, "fast": CLAUDE_FAST, "vision": CLAUDE_VISION}


def anthropic_api_key() -> str | None:
    return os.getenv("ANTHROPIC_API_KEY")


#: Ordered model chain per tier. Gemini's free-tier quota is counted *per
#: model* -- a 429 on gemini-2.5-flash says nothing about the lite model's
#: allowance -- so the standard tier drops to the lite model before it leaves
#: Google at all. That single step is what kept the tutor answering after the
#: 20-requests-a-day cap on 2.5-flash was spent; before it, one exhausted
#: model took every AI feature in the product down with it.
_CHAINS: dict[str, list[tuple[str, str]]] = {
    "standard": [
        ("gemini", GEMINI_STANDARD),
        ("gemini", GEMINI_FAST),
        ("groq", GROQ_STANDARD),
        ("groq", GROQ_FAST),
    ],
    "fast": [
        ("gemini", GEMINI_FAST),
        ("gemini", GEMINI_STANDARD),
        ("groq", GROQ_FAST),
        ("groq", GROQ_STANDARD),
    ],
    "vision": [
        ("gemini", GEMINI_VISION),
        ("gemini", GEMINI_FAST),
        ("groq", GROQ_VISION),
    ],
}


# ── Account hooks ─────────────────────────────────────────────────────
# ai_provider knows nothing about users, and should not: it is imported by
# scripts and tests with no Flask app. The web app registers two callables
# instead, so the plan and the allowance apply to every AI call site in the
# product without threading a user through each one.

#: () -> "free" | "paid". Consulted only when a caller did not pass a plan.
_plan_resolver: Callable[[], str] | None = None
#: (plan) -> None. Raises AIAllowanceExceeded when the allowance is spent.
_usage_gate: Callable[[str], None] | None = None


def set_account_hooks(
    plan_resolver: Callable[[], str] | None = None,
    usage_gate: Callable[[str], None] | None = None,
) -> None:
    global _plan_resolver, _usage_gate
    _plan_resolver = plan_resolver
    _usage_gate = usage_gate


# ── Premium hooks (premium_glue.py) ───────────────────────────────────
#: () -> bool. False when this request may not use IntelliPlan's Claude key
#: (a Premium student whose month's AI budget is spent).
_claude_gate: Callable[[], bool] | None = None
#: (provider, model, usage, source) -> None. Meters a Claude call.
_spend_recorder: Callable[[str, str, Any, str], None] | None = None
#: (tier) -> [(provider, model, api_key)]. The student's own keys, tried first.
_byok_steps: Callable[[str], list[tuple[str, str, str]]] | None = None


def set_premium_hooks(
    claude_gate: Callable[[], bool] | None = None,
    spend_recorder: Callable[[str, str, Any, str], None] | None = None,
    byok_steps: Callable[[str], list[tuple[str, str, str]]] | None = None,
) -> None:
    global _claude_gate, _spend_recorder, _byok_steps
    _claude_gate = claude_gate
    _spend_recorder = spend_recorder
    _byok_steps = byok_steps


def _claude_allowed() -> bool:
    if _claude_gate is None:
        return True
    try:
        return bool(_claude_gate())
    except Exception as exc:  # a broken gate must not take AI down
        logger.warning("claude gate failed: %s", exc)
        return True


def _linked_steps(tier: str) -> list[tuple[str, str, str]]:
    if _byok_steps is None:
        return []
    try:
        from intelliplan.learning.enforcement import permitted_processing
        return [s for s in (_byok_steps(tier) or []) if s[0] in _DISPATCH and s[2]
                and permitted_processing('claude' if s[0] == 'anthropic' else s[0])
                and (s[0] != 'gemini' or os.getenv('GEMINI_MINORS_CONTRACT_APPROVED', '').lower()
                     in {'1', 'true', 'yes'})]
    except Exception as exc:
        # Database and decryption errors can include bound parameters or
        # credential material. Keep diagnostics without logging their text.
        logger.warning("linked-account lookup failed (%s)", type(exc).__name__)
        return []


def _apply_account_hooks(plan: str | None) -> str:
    """Resolve the effective plan, then charge the allowance for it."""
    effective = plan or "free"
    if plan is None and _plan_resolver is not None:
        try:
            effective = _plan_resolver() or "free"
        except Exception as exc:  # a broken resolver must not take AI down
            logger.warning("plan resolver failed: %s", exc)
            effective = "free"
    if _usage_gate is not None:
        try:
            _usage_gate(effective)
        except AIAllowanceExceeded:
            raise
        except Exception as exc:
            # Fail open. A metering bug that blocks every AI request is a
            # worse outage than a month of uncounted generations.
            logger.warning("usage gate failed: %s", exc)
    return effective


def model_chain(tier: Tier = "standard", plan: str = "free") -> list[tuple[str, str]]:
    """The ordered (provider, model) list this request may try.

    Paid plans lead with Claude; everyone shares the free ladder underneath it,
    so a paid student whose Claude call fails still gets an answer rather than
    an error. Providers with no key are dropped here rather than attempted.
    """
    chain: list[tuple[str, str]] = []
    if plan == "paid" and anthropic_api_key() and _claude_allowed():
        chain.append(("claude", _TIER_CLAUDE[tier]))
    chain.extend(_CHAINS.get(tier, _CHAINS["standard"]))
    have = {"gemini": gemini_available(), "groq": bool(groq_api_key()),
            "claude": bool(anthropic_api_key())}
    seen: set[tuple[str, str]] = set()
    out: list[tuple[str, str]] = []
    for step in chain:
        if have.get(step[0]) and step not in seen:
            seen.add(step)
            out.append(step)
    from intelliplan.learning.enforcement import filter_providers
    return filter_providers(out)

_gemini_client_cache = None
_groq_client_cache = None

# Gemini 2.5+ are *thinking* models: internal reasoning tokens are billed
# against max_output_tokens. Left unbounded, a hard prompt can spend the whole
# budget thinking and emit truncated JSON — measured at 7541 thinking / 444
# output tokens on an 8000 budget for a 12-assignment schedule. Capping
# thinking keeps the reasoning that makes plans good while guaranteeing room
# to actually write the answer (1024 thinking left 4540 output on that same
# request). Override with GEMINI_THINKING_BUDGET; -1 disables the cap.
DEFAULT_THINKING_BUDGET = int(os.getenv("GEMINI_THINKING_BUDGET", "1024"))

#: Largest share of max_output_tokens that internal reasoning may consume.
#: The remainder is reserved for the response itself, so a small max_tokens
#: can never produce an empty body — see _gemini_chat.
THINKING_SHARE = 0.4
#: Below this many tokens, reasoning is not worth the room it costs.
MIN_USEFUL_THINKING = 128


class AIQuotaExhausted(RuntimeError):
    """Every configured model refused the call for quota or rate-limit reasons.

    Distinct from AIUnavailable: the keys are fine and the request was well
    formed, but provider capacity is unavailable for this request.
    """

    def __init__(self, message: str, retry_after: int | None = None):
        super().__init__(message)
        self.retry_after = retry_after

    def user_message(self, feature: str = "Plani") -> str:
        wait = self.retry_after
        if wait and wait < 60:
            duration = f"{wait} second" + ("" if wait == 1 else "s")
        elif wait:
            minutes = math.ceil(wait / 60)
            duration = f"{minutes} minute" + ("" if minutes == 1 else "s")
        else:
            return f"{feature} is busy right now. Try again in a moment."
        return f"{feature} is busy right now. Try again in about {duration}."


class AIAllowanceExceeded(AIQuotaExhausted):
    """This student's plan has used its AI allowance for the period.

    A subclass of AIQuotaExhausted on purpose: every caller that already
    tells the student "the AI is at its limit" keeps working unchanged, and
    the ones that want to show an upgrade path can catch this narrower type.
    """

    def __init__(self, message: str, *, limit: int | None = None, used: int | None = None):
        super().__init__(message)
        self.limit = limit
        self.used = used

    def user_message(self, feature: str = "Plani") -> str:
        return str(self)


class AIUnavailable(RuntimeError):
    """No AI backend is configured at all, or every one failed for other reasons."""


class AIProcessingDenied(AIUnavailable):
    """Institutional processing denial; callers must not fall back around it."""


class AITruncatedError(RuntimeError):
    """The model hit its token ceiling and returned a partial response.

    Raised rather than returned so the provider chain treats it as a failure
    and tries the next backend. A truncated body is non-empty, so without
    this it would sail back to the caller and blow up as a JSON parse error
    with the fallback never consulted.
    """


def _supports_thinking(model: str) -> bool:
    """Thinking config is valid on the Gemini 2.5+ families.

    Parsed from the version number rather than matched against a list of
    known strings. The list version silently stopped working the moment
    the fast tier moved to gemini-3.5-flash-lite: "3.5" was in neither
    "2.5" nor "3.0", so the model was treated as non-thinking, the
    thinking cap was never applied, and reasoning tokens were free to eat
    the entire output budget — the exact failure DEFAULT_THINKING_BUDGET
    exists to prevent. Every future 3.x/4.x release would have landed the
    same way.
    """
    m = (model or "").lower()
    if "-thinking" in m:
        return True
    match = re.search(r"gemini-(\d+)(?:\.(\d+))?", m)
    if not match:
        return False
    major = int(match.group(1))
    minor = int(match.group(2) or 0)
    return (major, minor) >= (2, 5)


def gemini_api_key() -> str | None:
    return os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")


def gemini_available() -> bool:
    """Only a contractual exception permitting minor use can enable Vertex.

    A Gemini Developer API key does not authorize a student-facing app.
    Standard Cloud terms also restrict under-18 services. Set the flag only
    after obtaining a written exception for this audience; it is not certification.
    """
    approved = os.getenv("GEMINI_MINORS_CONTRACT_APPROVED", "").strip().lower() in {"1", "true", "yes"}
    return bool(approved and os.getenv("GOOGLE_CLOUD_PROJECT") and os.getenv("GOOGLE_CLOUD_LOCATION"))


def groq_api_key() -> str | None:
    return os.getenv("GROQ_API_KEY")


def groq_audio_key() -> str | None:
    """Speech key. Separate from the chat key so transcription and speech run
    on their own allowance -- a student holding a voice conversation cannot
    exhaust the key the tutor's text answers depend on."""
    return os.getenv("GROQ_AUDIO_KEY") or os.getenv("GROQ_API_KEY")


def groq_vision_key() -> str | None:
    """Image-reading key, separate for the same reason."""
    return os.getenv("GROQ_VISUAL_API_KEY") or os.getenv("GROQ_API_KEY")


def ai_available(plan: str | None = None, tier: Tier = "standard", *, include_linked: bool = True) -> bool:
    """Report whether this request can use at least one permitted provider.

    Without a plan, retain the legacy process-wide readiness check for callers
    that only need to know whether any provider is configured. When a plan is
    supplied, respect the same model/provider policy as ``chat``. In
    particular, an Anthropic key by itself does not make AI available to a
    free account because the platform Claude key is a paid-plan capability.
    Student-linked keys are included through the normal request hook.
    """
    if plan is None:
        return bool(gemini_available() or groq_api_key() or anthropic_api_key())
    try:
        if include_linked and _linked_steps(tier):
            return True
    except Exception as exc:
        logger.info("linked provider readiness check failed: %s", exc)
    return bool(model_chain(tier, plan))


def _gemini_client():
    global _gemini_client_cache
    if not gemini_available():
        raise AIUnavailable("Gemini requires an express contractual exception permitting student use.")
    if _gemini_client_cache is None:
        from google import genai
        from google.genai import types

        _gemini_client_cache = genai.Client(
            vertexai=True, project=os.environ["GOOGLE_CLOUD_PROJECT"],
            location=os.environ["GOOGLE_CLOUD_LOCATION"],
            http_options=types.HttpOptions(retry_options=types.HttpRetryOptions(attempts=1)),
        )
    return _gemini_client_cache


def _gemini_client_for_key(key: str):
    """A Gemini Developer API client on a student's own key (premium_glue)."""
    from google import genai
    from google.genai import types

    return genai.Client(api_key=key, http_options=types.HttpOptions(
        retry_options=types.HttpRetryOptions(attempts=1)))


def _openai_chat(
    messages: list[dict],
    tier: Tier,
    temperature: float,
    max_tokens: int,
    response_format: dict | None,
    model: str | None = None,
    api_key: str | None = None,
) -> str:
    """Only ever runs on a student's own linked OpenAI key."""
    import requests

    if not api_key:
        raise RuntimeError("OpenAI is only used with a linked key.")
    body: dict[str, Any] = {"model": model, "messages": messages,
                            "max_completion_tokens": max_tokens}
    if response_format:
        body["response_format"] = response_format
    r = requests.post("https://api.openai.com/v1/chat/completions", json=body, timeout=120,
                      headers={"Authorization": f"Bearer {api_key}"})
    if r.status_code >= 400:
        raise requests.HTTPError(f"OpenAI returned {r.status_code}", response=r)
    choice = (r.json().get("choices") or [{}])[0]
    content = ((choice.get("message") or {}).get("content") or "").strip()
    if choice.get("finish_reason") == "length":
        raise AITruncatedError(f"OpenAI hit max_tokens ({max_tokens}); response is partial.")
    if not content:
        raise RuntimeError("OpenAI returned an empty response.")
    return content


_groq_clients: dict[str | tuple[str, bool], Any] = {}


def _groq_client(key: str | None = None, *, direct=False):
    """One client per key. Chat, speech and vision can hold different keys, so
    a single cached client would send every call on whichever key happened to
    be used first."""
    from groq import Groq

    key = key or groq_api_key()
    if not key:
        raise RuntimeError("GROQ_API_KEY is not set.")
    cache_key = (key, True) if direct else key
    if cache_key not in _groq_clients:
        options = {}
        if direct:
            import httpx
            options = {
                'base_url': 'https://api.groq.com',
                'http_client': httpx.Client(follow_redirects=False, trust_env=False),
                'timeout': 25.0,
            }
        _groq_clients[cache_key] = Groq(api_key=key, max_retries=0, **options)
    return _groq_clients[cache_key]


def _split_messages(messages: list[dict]) -> tuple[str | None, list[dict]]:
    """Pull system prompts out; return (system_instruction, chat_messages)."""
    system_parts: list[str] = []
    chat: list[dict] = []
    for msg in messages:
        role = msg.get("role", "user")
        content = msg.get("content", "")
        if role == "system":
            if isinstance(content, str) and content.strip():
                system_parts.append(content.strip())
        else:
            chat.append(msg)
    system = "\n\n".join(system_parts) if system_parts else None
    return system, chat


def _gemini_contents(messages: list[dict]):
    from google.genai import types

    contents = []
    for msg in messages:
        role = msg.get("role", "user")
        content = msg.get("content", "")
        if role == "assistant":
            role = "model"
        if isinstance(content, str):
            contents.append(
                types.Content(role=role, parts=[types.Part.from_text(text=content)])
            )
    return contents


def _finish_reason(resp) -> str:
    for cand in getattr(resp, "candidates", None) or []:
        fr = getattr(cand, "finish_reason", None)
        if fr is not None:
            return str(getattr(fr, "name", fr)).upper()
    return ""


def _gemini_chat(
    messages: list[dict],
    tier: Tier,
    temperature: float,
    max_tokens: int,
    response_format: dict | None,
    thinking_budget: int | None = None,
    model: str | None = None,
    api_key: str | None = None,
    allow_config_retry: bool = True,
) -> str:
    from google.genai import types

    system, chat_messages = _split_messages(messages)
    if not chat_messages:
        chat_messages = messages

    model = model or _TIER_GEMINI[tier]
    config_kwargs: dict[str, Any] = {
        "temperature": temperature,
        "max_output_tokens": max_tokens,
    }
    if system:
        config_kwargs["system_instruction"] = system
    if response_format and response_format.get("type") == "json_object":
        config_kwargs["response_mime_type"] = "application/json"

    budget = DEFAULT_THINKING_BUDGET if thinking_budget is None else thinking_budget
    if budget >= 0 and _supports_thinking(model):
        # Thinking tokens are drawn from max_output_tokens, so a caller who
        # asks for a short answer can end up with no answer at all: the
        # model spends the whole allowance reasoning, returns MAX_TOKENS
        # with an empty body, and the provider chain reads that as a dead
        # backend and falls through to the static template. A caller asking
        # for 16 tokens is not asking for a 1024-token deliberation.
        #
        # Scale the reasoning to fit inside what was actually granted,
        # always leaving the larger share for the response. Below the floor
        # there is no room to think usefully, so thinking is switched off
        # rather than squeezed — a direct answer beats a truncated one.
        usable = max(0, int(max_tokens * THINKING_SHARE))
        budget = min(budget, usable)
        if budget < MIN_USEFUL_THINKING:
            # Thinking cannot simply be switched off: gemini-3.5-flash-lite
            # rejects thinking_budget=0 with a bare INVALID_ARGUMENT. So
            # hold the floor and buy the room instead — raise the ceiling
            # so the reasoning overhead comes out of a bigger allowance
            # rather than out of the caller's answer. The caller asked for
            # N tokens of response and still gets N tokens of response.
            budget = MIN_USEFUL_THINKING
            config_kwargs["max_output_tokens"] = max_tokens + budget
        config_kwargs["thinking_config"] = types.ThinkingConfig(thinking_budget=budget)

    client = _gemini_client_for_key(api_key) if api_key else _gemini_client()

    def _call(cfg: dict):
        return client.models.generate_content(
            model=model,
            contents=_gemini_contents(chat_messages),
            config=types.GenerateContentConfig(**cfg),
        )

    try:
        resp = _call(config_kwargs)
    except Exception as exc:
        # Some model families reject thinking_config outright. Losing the cap
        # is far better than losing the request, so retry once without it.
        # INVALID_ARGUMENT is included deliberately: a model that refuses a
        # thinking budget it does not support reports it as a bare 400 with
        # no mention of thinking anywhere in the message, so keying purely
        # on the word "thinking" left the request dead with a generic error.
        text = str(exc).lower()
        retryable = "thinking" in text or "invalid_argument" in text
        if not allow_config_retry or not retryable or "thinking_config" not in config_kwargs:
            raise
        logger.info("Model %s rejected thinking_config, retrying without it", model)
        config_kwargs.pop("thinking_config", None)
        resp = _call(config_kwargs)

    text = (resp.text or "").strip()
    if not text and getattr(resp, "candidates", None):
        parts = []
        for cand in resp.candidates:
            content = getattr(cand, "content", None)
            for part in getattr(content, "parts", []) or []:
                if getattr(part, "text", None):
                    parts.append(part.text)
        text = "".join(parts).strip()

    if _finish_reason(resp) == "MAX_TOKENS":
        um = getattr(resp, "usage_metadata", None)
        raise AITruncatedError(
            f"Gemini hit max_output_tokens ({max_tokens}); response is partial "
            f"(thinking={getattr(um, 'thoughts_token_count', '?')}, "
            f"output={getattr(um, 'candidates_token_count', '?')})."
        )
    if not text:
        raise RuntimeError("Gemini returned an empty response.")
    return text


def _groq_chat(
    messages: list[dict],
    tier: Tier,
    temperature: float,
    max_tokens: int,
    response_format: dict | None,
    model: str | None = None,
    api_key: str | None = None,
) -> str:
    client = _groq_client(api_key) if api_key else _groq_client()
    kwargs: dict[str, Any] = {
        "model": model or _TIER_GROQ[tier],
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if response_format:
        kwargs["response_format"] = response_format
    resp = client.chat.completions.create(**kwargs)
    choice = resp.choices[0]
    content = (choice.message.content or "").strip()
    # Same trap as Gemini: a length-truncated body is non-empty and would
    # otherwise be returned as if it were a complete answer.
    if getattr(choice, "finish_reason", None) == "length":
        raise AITruncatedError(
            f"Groq hit max_tokens ({max_tokens}); response is partial."
        )
    if not content:
        raise RuntimeError("Groq returned an empty response.")
    return content


def _is_quota_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    status = (getattr(exc, "status_code", None) or getattr(exc, "code", None)
              or getattr(getattr(exc, "response", None), "status_code", None))
    return str(status) == "429" or bool(
        re.search(r"\b(?:quota|rate[-_ ]?limit\w*|resource[-_ ]exhausted)\b", msg)
    )


def _is_transient_error(exc: Exception) -> bool:
    """A server-side blip worth one immediate retry on the same provider.

    Gemini returns 503 UNAVAILABLE under load spikes; these clear in seconds,
    and retrying is cheaper than degrading to the fallback model.
    """
    msg = str(exc).lower()
    return "503" in msg or "unavailable" in msg or "overloaded" in msg or "internal error" in msg


def _claude_chat(
    messages: list[dict],
    tier: Tier,
    temperature: float,
    max_tokens: int,
    response_format: dict | None,
    model: str | None = None,
    api_key: str | None = None,
) -> str:
    """Paid-plan path, or a student's own Anthropic key when ``api_key`` is set.

    No ``temperature``: current Claude models reject non-default sampling
    parameters with a 400, which silently dropped every paid request to the
    free models. Effort is the control instead; ``fast`` asks for low effort.
    """
    try:
        import anthropic
    except ImportError as exc:
        raise RuntimeError("anthropic package is not installed") from exc

    key = api_key or anthropic_api_key()
    if not key:
        raise RuntimeError("ANTHROPIC_API_KEY is not set.")
    system, chat_messages = _split_messages(messages)
    if not chat_messages:
        chat_messages = messages
    client = anthropic.Anthropic(api_key=key, max_retries=0)
    model = model or _TIER_CLAUDE[tier]
    kwargs: dict[str, Any] = {
        "model": model,
        "max_tokens": max_tokens,
        "messages": [{"role": m["role"], "content": m["content"]}
                     for m in chat_messages if m.get("role") in ("user", "assistant")],
        "output_config": {"effort": "low" if tier == "fast" else "medium"},
    }
    if system:
        kwargs["system"] = system
    if response_format and response_format.get("type") == "json_object":
        kwargs.setdefault("system", "")
        kwargs["system"] = (kwargs["system"] + "\n\nRespond with a single JSON object and nothing else.").strip()
    resp = client.messages.create(**kwargs)
    if _spend_recorder is not None:
        try:
            _spend_recorder("anthropic", str(getattr(resp, "model", model)), resp.usage,
                            "byok" if api_key else "platform")
        except Exception as exc:
            logger.warning("spend recorder failed: %s", exc)
    text = "".join(getattr(b, "text", "") for b in resp.content
                   if getattr(b, "type", "text") == "text").strip()
    if resp.stop_reason == "refusal":
        raise RuntimeError("Claude declined this request.")
    if resp.stop_reason == "max_tokens":
        raise AITruncatedError(f"Claude hit max_tokens ({max_tokens}); response is partial.")
    if not text:
        raise RuntimeError("Claude returned an empty response.")
    return text


#: Resolved by name at call time rather than bound here, so a test (or a
#: caller) that patches ai_provider._gemini_chat actually changes what runs.
_DISPATCH = {"gemini": "_gemini_chat", "groq": "_groq_chat", "claude": "_claude_chat",
             "anthropic": "_claude_chat", "openai": "_openai_chat"}


def _provider_still_allowed(provider: str) -> bool:
    """Re-read processing permission immediately before an outbound attempt."""
    from intelliplan.learning import enforcement, policy

    try:
        policy.invalidate_cache()
        name = 'claude' if provider == 'anthropic' else provider
        return bool(enforcement.permitted_processing(name))
    except Exception:
        logger.warning('AI provider permission could not be checked')
        return False


def chat(
    messages: list[dict],
    *,
    tier: Tier = "standard",
    temperature: float = 0.7,
    max_tokens: int = 512,
    response_format: dict | None = None,
    thinking_budget: int | None = None,
    plan: str | None = None,
    single_attempt: bool = False,
    prefer_linked_openai: bool = False,
    include_linked: bool = True,
    prefer_platform_groq: bool = False,
) -> str:
    """Chat completion, walking this tier's model chain until one answers.

    Gemini counts its free-tier quota per model, so a 429 on gemini-2.5-flash
    says nothing about the lite model's remaining allowance. The old code read
    any Gemini failure as "Gemini is down" and jumped straight to Groq, which
    on a deployment with no GROQ_API_KEY meant every AI feature in the product
    died the moment one model hit its daily cap. Walking the chain keeps the
    tutor answering on the next model instead.

    ``thinking_budget`` caps Gemini's internal reasoning tokens, which are
    billed against ``max_tokens``. ``None`` uses DEFAULT_THINKING_BUDGET;
    ``-1`` removes the cap; ``0`` disables thinking entirely.

    Raises AIQuotaExhausted when every model refused on quota, and
    AIUnavailable when nothing is configured or everything failed for some
    other reason. Callers can tell the student which of the two happened.
    """
    chain: list[tuple[str, str, str | None]] = (_linked_steps(tier) if include_linked else []) + [
        (p, m, None) for p, m in model_chain(tier, _apply_account_hooks(plan))]
    if prefer_linked_openai and any(provider == "openai" and key for provider, _, key in chain):
        # Preserve the permitted provider list and move Groq directly behind
        # the linked OpenAI key. Stable sort keeps each provider's tier order.
        order = {"openai": 0, "groq": 1}
        chain.sort(key=lambda step: order.get(step[0], 2))
    if prefer_platform_groq:
        # Reorder only providers already allowed by model_chain; never add one.
        chain.sort(key=lambda step: 0 if step[0] == 'groq' and not step[2] else 1)
    if single_attempt:
        chain = chain[:1]
    if not chain:
        raise AIUnavailable(
            "No AI backend available. Configure a permitted provider; Gemini requires an express minor-use contract."
        )

    errors: list[str] = []
    quota_hits = 0
    attempted = 0
    retry_after: int | None = None
    permission_denied = False
    #: Truncation is not a sick model, it is an answer that did not fit. The
    #: same provider's other models will cut it off in the same place, so the
    #: chain skips the rest of that provider rather than burning quota to be
    #: truncated again.
    skip_providers: set[str] = set()

    for provider, model, key in chain:
        if provider in skip_providers:
            continue
        if not _provider_still_allowed(provider):
            permission_denied = True
            continue
        attempted += 1
        fn = globals()[_DISPATCH[provider]]
        kwargs: dict[str, Any] = {"response_format": response_format, "model": model}
        if key:
            kwargs["api_key"] = key
        if provider == "gemini":
            kwargs["thinking_budget"] = thinking_budget
            if single_attempt:
                kwargs['allow_config_retry'] = False
        try:
            try:
                return fn(messages, tier, temperature, max_tokens, **kwargs)
            except AIProcessingDenied:
                raise
            except Exception as exc:
                # A 503 under load clears in seconds. One quick retry on the
                # same model beats stepping down to a weaker one.
                if (single_attempt or _is_quota_error(exc) or not _is_transient_error(exc)
                        or isinstance(exc, AITruncatedError)):
                    raise
                logger.info("%s/%s transient error (%s), retrying once", provider, model, type(exc).__name__)
                time.sleep(1.5)
                if not _provider_still_allowed(provider):
                    permission_denied = True
                    continue
                return fn(messages, tier, temperature, max_tokens, **kwargs)
        except AIProcessingDenied:
            raise
        except Exception as exc:
            error_kind = type(exc).__name__
            if isinstance(exc, AITruncatedError):
                error_kind += f" (output limit: {max_tokens})"
            errors.append(f"{provider}/{model}: {error_kind}")
            if isinstance(exc, AITruncatedError):
                skip_providers.add(provider)
                logger.warning("%s/%s truncated, moving to the next provider: %s",
                               provider, model, type(exc).__name__)
            elif _is_quota_error(exc):
                quota_hits += 1
                delay = _retry_after_seconds(exc)
                if delay is not None:
                    retry_after = min(retry_after, delay) if retry_after is not None else delay
                logger.info("%s/%s out of quota, trying next model", provider, model)
            else:
                logger.warning("%s/%s failed (%s), trying next model", provider, model, type(exc).__name__)

    if permission_denied:
        raise AIProcessingDenied('AI processing permission changed or could not be checked.')
    if quota_hits and quota_hits == attempted:
        raise AIQuotaExhausted(
            "No AI backend available: every configured model is out of quota. "
            + "; ".join(errors),
            retry_after=retry_after,
        )
    raise AIUnavailable("No AI backend available. " + "; ".join(errors))


def _retry_after_seconds(exc: Exception) -> int | None:
    """Use the HTTP hint first, then a provider's duration in the error."""
    headers = getattr(getattr(exc, "response", None), "headers", None) or {}
    header = headers.get("retry-after") or headers.get("Retry-After")
    if header:
        if re.fullmatch(r"\d{1,8}", header):
            return max(1, int(header))
        try:
            return max(1, math.ceil(parsedate_to_datetime(header).timestamp() - time.time()))
        except (TypeError, ValueError, OverflowError):
            pass
    duration = re.search(
        r"""(?:['"]retryDelay['"]:\s*['"]|(?:retry|try again) in\s+)((?:\d{1,8}(?:\.\d{1,12})?\s*(?:ms|[hms])\s*)+)""",
        str(exc), re.I,
    )
    if not duration:
        legacy = re.search(r"\bretry in (\d{1,8})(?![\d.])\b", str(exc), re.I)
        return max(1, int(legacy[1])) if legacy else None
    scale = {"h": 3600, "m": 60, "s": 1, "ms": .001}
    seconds = sum(
        float(number) * scale[unit.lower()]
        for number, unit in re.findall(r"(\d+(?:\.\d+)?)\s*(ms|[hms])", duration[1], re.I)
    )
    return max(1, math.ceil(seconds))


def vision(
    *,
    system_prompt: str,
    user_text: str,
    image_b64: str,
    image_mime: str = "image/jpeg",
    tier: Tier = "vision",
    temperature: float = 0.5,
    max_tokens: int = 1200,
    provider: Literal['groq', 'gemini'] | None = None,
    direct_groq: bool = False,
) -> str:
    """Multimodal image analysis, walking the same kind of chain chat() does.

    Snap & Solve used to be one Gemini model with one Groq fallback, so the
    day gemini-2.5-flash spent its 20 free requests the camera button stopped
    working entirely on a deployment with no Groq key -- and said only that
    vision was "temporarily unavailable". Gemini counts quota per model, so
    the vision model steps down to the lite model before leaving Google.
    """
    if provider not in {None, 'groq', 'gemini'} or (direct_groq and provider != 'groq'):
        raise AIUnavailable('Choose a supported vision provider.')
    if provider == 'groq' and _TIER_GROQ[tier] not in {'qwen/qwen3.8-27b'}:
        raise AIUnavailable('The configured Groq model has not been validated for photo input.')
    _apply_account_hooks(None)
    errors: list[str] = []
    quota_hits = 0
    attempted = 0
    retry_after: int | None = None

    from intelliplan.learning.enforcement import permitted_processing
    for gem_model in ([_TIER_GEMINI[tier], GEMINI_FAST] if provider != 'groq' and gemini_available() and permitted_processing('gemini') else []):
        attempted += 1
        try:
            from google.genai import types

            image_bytes = base64.b64decode(image_b64)
            client = _gemini_client()
            resp = client.models.generate_content(
                model=gem_model,
                contents=[
                    types.Content(
                        role="user",
                        parts=[
                            types.Part.from_bytes(data=image_bytes, mime_type=image_mime),
                            types.Part.from_text(text=user_text),
                        ],
                    )
                ],
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    temperature=temperature,
                    max_output_tokens=max_tokens,
                ),
            )
            text = (resp.text or "").strip()
            if text:
                return text
            raise RuntimeError("Gemini vision returned empty text.")
        except Exception as exc:
            errors.append(f"Gemini/{gem_model}: {type(exc).__name__}")
            if _is_quota_error(exc):
                quota_hits += 1
                retry_after = retry_after or _retry_after_seconds(exc)
                logger.info("Gemini %s out of quota for vision, trying the next model", gem_model)
            else:
                logger.warning("Gemini %s vision failed (%s), trying the next model", gem_model, type(exc).__name__)

    if provider != 'gemini' and groq_vision_key() and permitted_processing('groq'):
        attempted += 1
        try:
            key = groq_vision_key()
            client = _groq_client(key, direct=True) if direct_groq else _groq_client(key)
            resp = client.chat.completions.create(
                model=_TIER_GROQ[tier],
                messages=[
                    {"role": "system", "content": system_prompt},
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": user_text},
                            {
                                "type": "image_url",
                                "image_url": {"url": f"data:{image_mime};base64,{image_b64}"},
                            },
                        ],
                    },
                ],
                temperature=temperature,
                max_tokens=max_tokens,
            )
            if getattr(resp.choices[0], 'finish_reason', 'stop') != 'stop':
                raise AIUnavailable('Photo reading did not finish. Crop to a smaller section.')
            return resp.choices[0].message.content.strip()
        except Exception as exc:
            errors.append(f"Groq/{_TIER_GROQ[tier]}: {type(exc).__name__}")
            if _is_quota_error(exc):
                quota_hits += 1
                retry_after = retry_after or _retry_after_seconds(exc)
            logger.warning("Groq vision failed (%s)", type(exc).__name__)

    if quota_hits and quota_hits == attempted:
        raise AIQuotaExhausted(
            "No AI backend available for vision: every model is out of quota. "
            + "; ".join(errors),
            retry_after=retry_after,
        )
    raise AIUnavailable(
        "Vision analysis unavailable. Configure a permitted vision provider. "
        + ("; ".join(errors) if errors else "")
    )


# ── Speech (Fish Audio) ───────────────────────────────────────────

FISH_AUDIO_URL = os.getenv("FISH_AUDIO_URL", "https://api.fish.audio/v1/tts")
FISH_AUDIO_MODEL = os.getenv("FISH_AUDIO_MODEL", "s2.1-pro-free")

#: The voices a student can pick between. Every one is an AI-designed voice
#: rather than a clone of a real person, so nobody's likeness is being used to
#: read homework aloud. Four rather than forty: a list long enough to find a
#: voice you can stand for an hour, short enough to choose from in one glance.
FISH_VOICES = (
    {"id": "536d3a5e000945adb7038665781a4aca", "name": "Ethan",
     "description": "Clear and professional. The default for explanations."},
    {"id": "933563129e564b19a115bedd57b7406a", "name": "Sarah",
     "description": "Young and conversational, like a friend talking you through it."},
    {"id": "b347db033a6549378b48d00acb0d06cd", "name": "Selene",
     "description": "Soft and calm. Easiest to listen to late at night."},
    {"id": "bf322df2096a46f18c579d0baa36f41d", "name": "Adrian",
     "description": "Deep and measured. Suits long readings."},
)
DEFAULT_FISH_VOICE = os.getenv("FISH_AUDIO_VOICE", FISH_VOICES[0]["id"])

#: Fish bills per character, and a student who pastes an essay into the read
#: aloud button should get an error rather than a bill.
MAX_SPEECH_CHARS = int(os.getenv("MAX_SPEECH_CHARS", "4000"))


def fish_audio_key() -> str | None:
    for name in ('FISH_AUDIO_KEY', 'FISH_AUDIO_API_KEY', 'FISH_API_KEY'):
        key = (os.getenv(name) or '').strip()
        if key:
            return key
    return None


def speech_voices() -> list[dict]:
    """Voice options for the picker, with the current default marked."""
    if not fish_audio_key() and groq_audio_key():
        supported = _GROQ_ARABIC_VOICES if 'arabic' in GROQ_TTS else _GROQ_ENGLISH_VOICES
        return [{"id": name, "name": name.title(), "default": name == GROQ_TTS_VOICE,
                 "description": "Groq reading voice"} for name in sorted(supported)]
    if not fish_audio_key():
        return []
    return [{**v, "default": v["id"] == resolve_voice(None)} for v in FISH_VOICES]


def speech_capabilities() -> dict:
    """Public limits describe the selected backend without exposing credentials."""
    fish = bool(fish_audio_key())
    groq = not fish and bool(groq_audio_key())
    return {"provider": "fish_audio" if fish else "groq" if groq else "browser",
            "configured": fish or groq,
            "speech_max_chars": min(MAX_SPEECH_CHARS, 2000) if groq and
                GROQ_TTS.startswith('canopylabs/orpheus') else MAX_SPEECH_CHARS,
            "provider_max_chars": 200 if groq and GROQ_TTS.startswith('canopylabs/orpheus') else MAX_SPEECH_CHARS,
            "speech_timeout_ms": 45000 if groq else 75000}


def resolve_voice(voice: str | None) -> str:
    """Accept either a voice id or one of the names above, case-insensitively.

    The page sends whatever the student picked; being liberal here means a
    stored preference from an older build, or a name typed into config, still
    resolves instead of silently reading in the wrong voice.
    """
    wanted = (voice or "").strip()
    if not wanted:
        return DEFAULT_FISH_VOICE
    for v in FISH_VOICES:
        if wanted == v["id"] or wanted.lower() == v["name"].lower():
            return v["id"]
    # An unknown id may still be a valid Fish model the operator configured.
    return wanted


def speak(text: str, *, voice: str | None = None,
          fmt: str = "mp3") -> tuple[bytes, str]:
    """Read text aloud. Returns ``(audio_bytes, mime_type)``.

    Fish Audio rather than a chat provider's bolted-on speech: the voices are
    the point of the feature. A student listening to an explanation on the bus
    will not tolerate a robot reading, and the browser's own speechSynthesis
    is exactly that on most machines.

    Callers treat a raise as "show the text": speech is an enhancement, and a
    tutor that refuses to answer because a voice failed is worse than one that
    answers in writing.
    """
    key = fish_audio_key()
    if not isinstance(text, str) or (voice is not None and not isinstance(voice, str)):
        raise ValueError('Speech text and voice must be strings.')
    if fmt not in {'mp3', 'wav', 'opus'}:
        raise ValueError('Unsupported speech format.')
    clean = (text or "").strip()
    if not clean:
        raise ValueError("Nothing to speak.")
    if len(clean) > MAX_SPEECH_CHARS:
        raise ValueError(f"That is longer than {MAX_SPEECH_CHARS} characters to read aloud.")
    if not key:
        # Groq's TTS stays as a fallback for a deployment that has that key
        # and not this one; neither being set is a configuration problem.
        return _groq_speak(clean, voice, fmt)

    from intelliplan.learning.enforcement import permitted_processing
    if not permitted_processing('fish_audio'):
        raise AIProcessingDenied('Speech synthesis is disabled by institutional policy.')

    import requests as _http

    resp = _http.post(
        FISH_AUDIO_URL,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "model": FISH_AUDIO_MODEL,
        },
        json={"text": clean, "reference_id": resolve_voice(voice), "format": fmt},
        timeout=60,
    )
    if resp.status_code == 402 or resp.status_code == 429:
        raise AIQuotaExhausted(f"Fish Audio is out of credit or rate limited: {resp.status_code}")
    if resp.status_code >= 400:
        raise RuntimeError(f"Fish Audio returned HTTP {resp.status_code}.")
    if not resp.content:
        raise RuntimeError("Fish Audio returned no audio.")
    return resp.content, {"mp3": "audio/mpeg", "wav": "audio/wav",
                          "opus": "audio/opus"}.get(fmt, "audio/mpeg")


def _groq_speak(clean: str, voice: str | None, fmt: str) -> tuple[bytes, str]:
    from intelliplan.learning.enforcement import permitted_processing
    if not permitted_processing('groq'):
        raise AIProcessingDenied('Speech synthesis is disabled by institutional policy.')
    key = groq_audio_key()
    if not key:
        raise AIUnavailable(
            "No speech backend configured. Set FISH_AUDIO_KEY (or GROQ_AUDIO_KEY).")
    orpheus = GROQ_TTS.startswith('canopylabs/orpheus')
    if orpheus and len(clean) > min(MAX_SPEECH_CHARS, 2000):
        raise ValueError('Read up to 2000 characters per audio action.')
    supported = _GROQ_ARABIC_VOICES if 'arabic' in GROQ_TTS else _GROQ_ENGLISH_VOICES
    wanted = (voice or '').strip().lower()
    # The picker stores Fish reference IDs/names. They are not Groq voice
    # personas; use the deployment's Groq voice when falling back.
    selected = wanted if wanted in supported else GROQ_TTS_VOICE
    client = _groq_client(key)
    if hasattr(client, 'with_options'):
        # Four waves of three calls at most fit the page's 45-second action
        # budget. Disable SDK retries here; the page offers browser recovery.
        client = client.with_options(timeout=10, max_retries=0)
    def synthesize(part):
        resp = client.audio.speech.create(model=GROQ_TTS, voice=selected,
            input=part, response_format='wav')
        data = getattr(resp, 'read', None)
        audio = data() if callable(data) else getattr(resp, 'content', None)
        if not audio:
            raise RuntimeError('Speech synthesis returned no audio.')
        return audio
    if not orpheus or len(clean) <= 200:
        return synthesize(clean), 'audio/wav'
    from concurrent.futures import ThreadPoolExecutor
    chunks = _speech_chunks(clean)
    # Provider splitting belongs inside one authorized action so an ordinary
    # explanation does not spend a dozen of the student's hourly requests.
    with ThreadPoolExecutor(max_workers=3) as executor:
        clips = list(executor.map(synthesize, chunks))
    return _join_speech_waves(clips), 'audio/wav'


def _speech_chunks(text: str) -> list[str]:
    # Prefer a word boundary near 200. Enforce at least 175 characters per
    # non-final clip so unusual long words cannot inflate a 2000-character
    # action beyond 12 calls (four waves at the bounded concurrency).
    chunks = []
    while len(text) > 200:
        boundary = max(text.rfind(' ', 175, 201), text.rfind('\n', 175, 201))
        boundary = boundary if boundary >= 175 else 200
        chunks.append(text[:boundary].strip())
        text = text[boundary:].lstrip()
    if text.strip():
        chunks.append(text.strip())
    return chunks


def _join_speech_waves(clips: list[bytes]) -> bytes:
    """Join PCM frames, never concatenate complete RIFF/WAV containers."""
    import io
    import wave
    frames, expected, size = [], None, 0
    try:
        for clip in clips:
            if len(clip) > 8 * 1024 * 1024:
                raise ValueError('Oversized audio clip')
            with wave.open(io.BytesIO(clip), 'rb') as source:
                params = (source.getnchannels(), source.getsampwidth(), source.getframerate())
                if source.getcomptype() != 'NONE' or not 1 <= params[0] <= 2 or not 1 <= params[1] <= 4 or not 1 <= params[2] <= 48000:
                    raise ValueError('Unsupported audio parameters')
                if expected is not None and params != expected:
                    raise ValueError('Audio parameters changed')
                expected = params
                data = source.readframes(source.getnframes())
                if len(data) != source.getnframes() * params[0] * params[1]:
                    raise ValueError('Incomplete audio frames')
                size += len(data)
                if size > 32 * 1024 * 1024:
                    raise ValueError('Oversized combined audio')
                frames.append(data)
        if expected is None:
            raise ValueError('No audio frames')
        destination = io.BytesIO()
        with wave.open(destination, 'wb') as output:
            output.setnchannels(expected[0])
            output.setsampwidth(expected[1])
            output.setframerate(expected[2])
            for data in frames:
                output.writeframesraw(data)
        return destination.getvalue()
    except (ValueError, wave.Error, EOFError) as error:
        raise RuntimeError('Speech synthesis returned incompatible audio.') from error


def _mime_for_audio(filename: str) -> str:
    ext = (filename.rsplit(".", 1)[-1] if "." in filename else "").lower()
    return {
        "mp3": "audio/mpeg",
        "m4a": "audio/mp4",
        "wav": "audio/wav",
        "ogg": "audio/ogg",
        "webm": "audio/webm",
        "mp4": "audio/mp4",
        "flac": "audio/flac",
    }.get(ext, "audio/mpeg")


def transcribe_audio(filename: str, audio_bytes: bytes) -> str:
    """Speech-to-text: Gemini first, then Groq Whisper on the audio key.

    Whisper is the better transcriber of the two and its key is separate, so
    a student talking to Plani keeps working through a Gemini quota day. The
    typed errors matter here as much as in chat(): "your allowance is spent"
    and "speech recognition is unreachable" call for different words on the
    page, and the caller cannot tell them apart from a RuntimeError.
    """
    errors: list[str] = []
    quota_hits = 0
    attempted = 0
    retry_after: int | None = None
    mime = _mime_for_audio(filename)

    from intelliplan.learning.enforcement import permitted_processing
    if gemini_available() and permitted_processing('gemini'):
        attempted += 1
        try:
            from google.genai import types

            client = _gemini_client()
            resp = client.models.generate_content(
                model=GEMINI_FAST,
                contents=[
                    types.Content(
                        role="user",
                        parts=[
                            types.Part.from_bytes(data=audio_bytes, mime_type=mime),
                            types.Part.from_text(
                                text=(
                                    "Transcribe all spoken words in this audio verbatim. "
                                    "Output only the transcript text with no preamble."
                                )
                            ),
                        ],
                    )
                ],
                config=types.GenerateContentConfig(temperature=0.1, max_output_tokens=8000),
            )
            text = (resp.text or "").strip()
            if text:
                return text
            raise RuntimeError("Gemini transcription returned empty text.")
        except Exception as exc:
            errors.append(f"Gemini/{GEMINI_FAST}: {type(exc).__name__}")
            if _is_quota_error(exc):
                quota_hits += 1
                retry_after = retry_after or _retry_after_seconds(exc)
                logger.info("Gemini out of quota for transcription, trying Groq Whisper")
            else:
                logger.warning("Gemini transcription failed (%s), trying Groq Whisper", type(exc).__name__)

    if groq_audio_key() and permitted_processing('groq'):
        attempted += 1
        try:
            client = _groq_client(groq_audio_key())
            resp = client.audio.transcriptions.create(
                model=GROQ_WHISPER,
                file=(filename, audio_bytes),
                response_format="text",
            )
            text = resp if isinstance(resp, str) else getattr(resp, "text", "") or ""
            text = text.strip()
            if text:
                return text
            raise RuntimeError("Groq Whisper returned empty text.")
        except Exception as exc:
            errors.append(f"Groq/{GROQ_WHISPER}: {type(exc).__name__}")
            if _is_quota_error(exc):
                quota_hits += 1
                retry_after = retry_after or _retry_after_seconds(exc)
            logger.error("Groq Whisper failed: %s", type(exc).__name__)

    if quota_hits and quota_hits == attempted:
        raise AIQuotaExhausted(
            "No AI backend available for transcription: every model is out of quota. "
            + "; ".join(errors),
            retry_after=retry_after,
        )
    raise AIUnavailable(
        "Transcription unavailable. Configure a permitted transcription provider. "
        + ("; ".join(errors) if errors else "")
    )


def chat_json(
    messages: list[dict],
    *,
    tier: Tier = "standard",
    temperature: float = 0.3,
    max_tokens: int = 1200,
    single_attempt: bool = False,
) -> dict:
    """Convenience wrapper that parses a JSON object response."""
    raw = chat(
        messages,
        tier=tier,
        temperature=temperature,
        max_tokens=max_tokens,
        response_format={"type": "json_object"},
        **({'single_attempt': True} if single_attempt else {}),
    )
    raw = raw.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[-1]
        raw = raw.rsplit("```", 1)[0].strip()
    return json.loads(raw)
