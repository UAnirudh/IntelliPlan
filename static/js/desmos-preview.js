(() => {
  'use strict';

  const panel = document.getElementById('desmos-graphs');
  if (!panel) return;

  const form = document.getElementById('desmos-form');
  const input = document.getElementById('desmos-share-link');
  const openGraph = document.getElementById('desmos-open-graph');
  const preview = document.getElementById('desmos-preview');
  const status = document.getElementById('desmos-status');

  function previewGraph(link) {
    let url;
    try {
      url = new URL(link);
    } catch {
      url = null;
    }
    const graph = url && url.protocol === 'https:' && !url.port && !url.username && !url.password
      && ['www.desmos.com', 'desmos.com'].includes(url.hostname)
      && /^\/calculator\/([a-z0-9]+)\/?$/i.exec(url.pathname);

    if (!graph) {
      input.setCustomValidity('Paste a share link from the Desmos Graphing Calculator.');
      input.reportValidity();
      return;
    }

    const graphUrl = 'https://www.desmos.com/calculator/' + graph[1];

    const frame = document.createElement('iframe');
    frame.title = 'Shared Desmos graph';
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.src = graphUrl + '?embed';
    preview.replaceChildren(frame);
    openGraph.href = graphUrl;
    openGraph.hidden = false;
    status.textContent = 'If the preview is unavailable, open the graph in Desmos.';
  }

  input.addEventListener('input', () => input.setCustomValidity(''));
  form.addEventListener('submit', event => {
    event.preventDefault();
    previewGraph(input.value.trim());
  });
  document.getElementById('desmos-example').addEventListener('click', () => {
    input.setCustomValidity('');
    input.value = panel.dataset.desmosExample;
    previewGraph(input.value);
  });
})();
