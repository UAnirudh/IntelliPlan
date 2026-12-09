import pytest

from intelliplan.services.calendar_event_links import google_event_link, outlook_event_link


def test_google_preserves_event_and_optional_account_path():
    assert google_event_link("https://calendar.google.com/calendar/u/1/event?eid=Synthetic-1%3D&source=g") == (
        "https://calendar.google.com/calendar/u/1/event?eid=Synthetic-1%3D")


@pytest.mark.parametrize("value", [
    None,
    "https://calendar.google.com.evil.example/calendar/event?eid=Synthetic",
    "https://evil.example@calendar.google.com/calendar/event?eid=Synthetic",
    "https://calendar.google.com:8443/calendar/event?eid=Synthetic",
    "http://calendar.google.com/calendar/event?eid=Synthetic",
    "https://www.google.com/url?eid=Synthetic",
    "https://calendar.google.com/calendar/event?eid=Synthetic&eid=Other",
    "https://calendar.google.com/calendar/event?eid=%2F%2Fevil.example",
    "https://calendar.google.com/calendar/event?eid=Synthetic#ignored",
    "\nhttps://calendar.google.com/calendar/event?eid=Synthetic",
])
def test_google_omits_untrusted_links(value):
    assert google_event_link(value) is None


@pytest.mark.parametrize("host", ["outlook.office365.com", "outlook.live.com"])
def test_outlook_rebuilds_the_current_event_path_from_the_selected_id(host):
    current = f"https://{host}/calendar/item/occurrence%2Fid%2B123%3D"
    assert outlook_event_link(current, "occurrence/id+123=") == current
    assert outlook_event_link(
        f"https://{host}/owa/?itemid=occurrence%2Fid%2B123%3D&exvsurl=1&path=/calendar/item",
        "occurrence/id+123=") == current


@pytest.mark.parametrize("value", [
    None,
    "https://outlook.live.com.evil.example/calendar/item/occurrence",
    "https://attacker@outlook.office365.com/calendar/item/occurrence",
    "https://outlook.office365.com:443/calendar/item/occurrence",
    "https://outlook.live.com/owa/?itemid=series&path=/calendar/item",
    "https://outlook.live.com/owa/?itemid=occurrence&path=/redirect",
    "https://outlook.live.com/calendar/item/another-occurrence",
    "https://outlook.live.com/redirect?itemid=occurrence",
])
def test_outlook_omits_untrusted_or_mismatched_links(value):
    assert outlook_event_link(value, "occurrence") is None
