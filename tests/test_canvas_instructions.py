from intelliplan.services.canvas_instructions import append_resource_links


def test_keeps_relative_and_external_https_links_as_plain_text():
    html = '''<p>Read the worksheet.</p>
      <a href="/courses/7/files/3?download=1&amp;v=2">Worksheet</a>
      <a href="https://example.test/reference">Reference</a>
      <a href="/courses/7/files/3?download=1&amp;v=2">Duplicate</a>'''
    result = append_resource_links('Read the worksheet.', html,
                                   'https://canvas.example.test/courses/7/assignments/11')
    assert result.startswith('Read the worksheet.\nLinked resources:\n')
    assert result.count('https://canvas.example.test/courses/7/files/3?download=1&v=2') == 1
    assert 'https://example.test/reference' in result
    assert '<a ' not in result


def test_rejects_unsafe_or_malformed_targets():
    html = '''<a href="javascript:alert(1)">bad</a>
      <a href="http://insecure.test/file">bad</a>
      <a href="https://user:password@example.test/file">bad</a>
      <a href="https://example.test:999999/file">bad</a>
      <a href="#part">jump</a>'''
    assert append_resource_links('Instructions', html, 'https://canvas.example.test/course') == 'Instructions'


def test_long_instructions_keep_a_complete_link_within_limit():
    url = 'https://example.test/' + 'a' * 800
    result = append_resource_links('x' * 4000, f'<a href="{url}">Link</a>',
                                   'https://canvas.example.test/course')
    assert len(result) <= 4000
    assert url in result
    assert result.startswith('x' * 100)


def test_does_not_duplicate_a_url_already_in_plain_text():
    url = 'https://example.test/reference'
    assert append_resource_links('Read ' + url, f'<a href="{url}">reference</a>', '') == 'Read ' + url
