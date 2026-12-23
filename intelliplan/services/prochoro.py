"""Public practice previews only. No student identity or private API traffic."""
from dataclasses import dataclass
from typing import Protocol
from urllib.parse import urlencode


@dataclass(frozen=True)
class Question:
    subject: str
    prompt: str
    choices: tuple[str, str, str]
    correct: int
    explanation: str


class PreviewSource(Protocol):
    """A future partner adapter reads a local snapshot, never a live page request."""

    def snapshot(self) -> tuple[Question, ...]: ...


# Original IntelliPlan examples. Nothing here counts toward Prochoro progress.
SAMPLES = (
    Question('AP Statistics', 'Which measure of center is least affected by a single extreme score?',
             ('Mean', 'Median', 'Midrange'), 1, 'The median depends on the middle position in the sorted data.'),
    Question('AP Biology', 'Which organelle builds proteins from the instructions in mRNA?',
             ('Ribosome', 'Lysosome', 'Golgi apparatus'), 0, 'Ribosomes read mRNA and link amino acids together.'),
    Question('AP Calculus AB', 'If f(x) = x² + 3x, what is the slope of the tangent at x = 2?',
             ('4', '5', '7'), 2, 'The derivative is 2x + 3. At x = 2, that gives 7.'),
)


def _valid(q):
    return (isinstance(q, Question) and isinstance(q.choices, tuple) and len(q.choices) == 3
            and type(q.correct) is int and 0 <= q.correct < 3
            and all(isinstance(s, str) and 0 < len(s.strip()) <= limit for s, limit in (
                (q.subject, 40), (q.prompt, 150), (q.explanation, 180), *((c, 48) for c in q.choices)))
            and len(set(q.choices)) == 3)


def spotlight(placement: str, source: PreviewSource | None = None):
    """Only fixed campaign labels may leave the site, even with a partner feed."""
    if placement not in ('home', 'recommendation'):
        raise ValueError('Unknown Prochoro placement')
    questions = SAMPLES
    if source is not None:
        try:
            rows = source.snapshot()
            if isinstance(rows, tuple) and len(rows) == 3 and all(map(_valid, rows)):
                questions = rows
        except (OSError, ValueError):
            pass

    def link(path, label):
        query = urlencode(dict(utm_source='intelliplan', utm_medium='referral',
                               utm_campaign='ap_practice', utm_content=label))
        return f'https://prochoro.net/{path}?{query}'

    return dict(questions=questions, app=link('app/', placement),
                visit=link('', placement), share=link('', 'share'),
                finish=link('app/', 'preview_complete'))
