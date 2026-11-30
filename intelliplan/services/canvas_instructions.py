"""Extract bounded Canvas resource links for the owner-scoped study view."""
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit


class _Anchors(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hrefs = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() == 'a' and len(self.hrefs) < 40:
            self.hrefs.extend(value for key, value in attrs if key.lower() == 'href' and value)


def resource_links(html, assignment_url, *, limit=4000):
    """Return safe HTTPS anchor destinations without rendering or fetching HTML."""
    if not html:
        return []
    parser = _Anchors()
    try:
        parser.feed(str(html)[:100000])
    except (ValueError, TypeError):
        return []
    links, seen, used = [], set(), 0
    for raw in parser.hrefs:
        raw = raw.strip()
        if not raw or raw.startswith('#') or len(raw) > 2048 or any(ord(c) < 32 for c in raw):
            continue
        try:
            url = urljoin(assignment_url or '', raw)
            parsed = urlsplit(url)
            if (parsed.scheme.lower() != 'https' or not parsed.hostname
                    or parsed.username is not None or parsed.password is not None
                    or parsed.port is not None and not 1 <= parsed.port <= 65535
                    or any(c.isspace() for c in parsed.netloc)):
                continue
        except (TypeError, ValueError):
            continue
        if url not in seen and used + len(url) + 1 <= limit:
            seen.add(url)
            links.append(url)
            used += len(url) + 1
    return links
