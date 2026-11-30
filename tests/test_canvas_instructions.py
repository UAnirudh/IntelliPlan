from intelliplan.services.canvas_instructions import resource_links


def test_keeps_relative_and_external_https_links_as_bounded_data():
    html = '''<p>Read the worksheet.</p>
      <a href="/courses/7/files/3?download=1&amp;v=2">Worksheet</a>
      <a href="https://example.test/reference">Reference</a>
      <a href="/courses/7/files/3?download=1&amp;v=2">Duplicate</a>'''
    result = resource_links(html, 'https://canvas.example.test/courses/7/assignments/11')
    assert result == ['https://canvas.example.test/courses/7/files/3?download=1&v=2',
                      'https://example.test/reference']


def test_rejects_unsafe_or_malformed_targets():
    html = '''<a href="javascript:alert(1)">bad</a>
      <a href="http://insecure.test/file">bad</a>
      <a href="https://user:password@example.test/file">bad</a>
      <a href="https://example.test:999999/file">bad</a>
      <a href="#part">jump</a>'''
    assert resource_links(html, 'https://canvas.example.test/course') == []


def test_keeps_whole_links_within_total_limit():
    url = 'https://example.test/' + 'a' * 800
    result = resource_links(f'<a href="{url}">Link</a>', 'https://canvas.example.test/course')
    assert result == [url]
    assert sum(len(link) + 1 for link in result) <= 4000
    assert resource_links(f'<a href="{url}">Link</a>', '', limit=100) == []
