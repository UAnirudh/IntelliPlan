"""Exercise the actual study bar and panel styles with both motion preferences."""
from pathlib import Path

import pytest

playwright = pytest.importorskip("playwright.sync_api")

BASE_DIR = Path(__file__).resolve().parents[1] / "desktop" / "src"
FILES_TO_TEST = ["study-assistant-bar.html", "study-assistant.html"]


@pytest.fixture(scope="module")
def browser_context():
    with playwright.sync_playwright() as p:
        if not Path(p.chromium.executable_path).exists():
            pytest.skip("Chromium is not installed")
        browser = p.chromium.launch(headless=True)
        context = browser.new_context()
        yield context
        browser.close()


@pytest.mark.parametrize("filename", FILES_TO_TEST)
@pytest.mark.parametrize("motion_mode", ["reduce", "no-preference"])
def test_animations_and_motion_reduction(browser_context, filename, motion_mode):
    page = browser_context.new_page()

    # Only Electron provides the preload bridge. Exercise the CSS in isolation.
    page.route("**/*.js", lambda route: route.abort())

    page.emulate_media(reduced_motion=motion_mode)
    page.goto((BASE_DIR / filename).as_uri())
    expected = "unfold" if "bar" in filename else "reveal-coach"
    result = page.evaluate("""() => {
        const body = document.body;
        const name = getComputedStyle(body).animationName;
        // Restart deterministically even on slow runners where loading took >250ms.
        body.style.animationName = 'none';
        void body.offsetWidth;
        body.style.animationName = '';
        const frames = [];
        for (const animation of body.getAnimations()) {
            animation.pause();
            const {duration, iterations} = animation.effect.getTiming();
            if (iterations !== 1 || duration > 300) throw Error('unexpected motion');
            for (const fraction of [.01, .5, .9]) {
                animation.currentTime = duration * fraction;
                frames.push(getComputedStyle(body).clipPath);
            }
        }
        return {name, frames};
    }""")
    page.close()
    if motion_mode == "reduce":
        assert result == {"name": "none", "frames": []}
    else:
        assert result["name"] == expected
        assert len(set(result["frames"])) == 3
