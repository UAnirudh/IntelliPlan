"""Persistent branded surfaces use solid fills instead of gradients."""

import re
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    ("source_path", "selector"),
    [
        ("Main_Project/templates/gradebook.html", r"\.gp-panel::before"),
        ("Main_Project/templates/landing.html", r"\.cta-outer \.cta-section"),
        ("static/css/ip-home.css", r"\.site-landing \.cta-outer \.cta-section"),
        ("Main_Project/templates/deep_study.html", r"\.ds-call-shell"),
        ("Main_Project/templates/deep_study.html", r"\.ds-call-avatar"),
    ],
)
def test_persistent_brand_surfaces_do_not_use_gradient_fills(source_path, selector):
    source = (ROOT / source_path).read_text(encoding="utf-8")
    rules = re.findall(selector + r"\s*\{([^}]*)\}", source)
    assert rules, f"Expected {selector} to remain a defined surface"
    assert all(not re.search(r"(?:linear|radial|conic)-gradient\s*\(", rule, re.I) for rule in rules)
