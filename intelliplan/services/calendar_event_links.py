"""Build native calendar links from authenticated provider responses."""

import re
from urllib.parse import parse_qs, quote, urlsplit, urlunsplit


def _provider_url(value, hosts):
    if not isinstance(value, str) or not value.isascii() or any(
            char.isspace() or ord(char) < 32 or ord(char) == 127 or char == "\\" for char in value):
        return None
    try:
        url = urlsplit(value)
    except ValueError:
        return None
    if url.scheme == "https" and url.netloc.lower() in hosts and not url.fragment:
        return url
    return None


def google_event_link(value):
    url = _provider_url(value, {"www.google.com", "calendar.google.com"})
    if not url or not re.fullmatch(r"/calendar/(?:u/[0-9]+/)?event", url.path):
        return None
    ids = parse_qs(url.query, keep_blank_values=True).get("eid", [])
    if len(ids) != 1 or not re.fullmatch(r"[A-Za-z0-9_-]+={0,2}", ids[0]):
        return None
    return urlunsplit(("https", url.netloc.lower(), url.path, "eid=" + quote(ids[0], safe=""), ""))


def outlook_event_link(value, event_id):
    url = _provider_url(value, {"outlook.office365.com", "outlook.live.com"})
    if not url or not isinstance(event_id, str) or not re.fullmatch(r"[A-Za-z0-9_/+-]+={0,2}", event_id):
        return None
    path = "/calendar/item/" + quote(event_id, safe="")
    if url.path == "/owa/":
        query = parse_qs(url.query, keep_blank_values=True)
        if query.get("path") != ["/calendar/item"] or query.get("itemid") != [event_id]:
            return None
    elif url.path != path:
        return None
    # Graph's legacy OWA links need the current calendar item path.
    return urlunsplit(("https", url.netloc.lower(), path, "", ""))
