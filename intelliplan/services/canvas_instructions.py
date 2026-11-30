"""Keep Canvas assignment resource links as bounded plain text."""
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit


class _Anchors(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hrefs = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() == 'a' and len(self.hrefs) < 40:
            self.hrefs.extend(value for key, value in attrs if key.lower() == 'href' and value)


def append_resource_links(text, html, assignment_url, *, limit=4000):
    """Append safe HTTPS anchor destinations without rendering or fetching HTML."""
    text = str(text or '')[:limit]
    if not html:
        return text
    parser = _Anchors()
    try:
        parser.feed(str(html)[:100000])
    except (ValueError, TypeError):
        return text
    links, seen = [], set()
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
        if url not in seen and url not in text:
            seen.add(url)
            links.append(url)
    if not links:
        return text
    prefix = '\nLinked resources:\n'
    links = [url for url in links if len(url) + len(prefix) + 1 <= limit]
    if not links:
        return text
    # Reserve enough room for at least one complete link.
    output = text[:max(0, limit - len(prefix) - len(links[0]) - 1)] + prefix
    for url in links:
        line = url + '\n'
        if len(output) + len(line) <= limit:
            output += line
    return output.rstrip()
