/**
 * Artifacts Web App - Main application logic
 */

// Remove token from URL
function removeTokenFromUrl() {
  const url = new URL(window.location.href);
  if (url.searchParams.has('token')) {
    url.searchParams.delete('token');
    window.history.replaceState({}, document.title, url.pathname + url.search);
  }
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = String(text);
  return div.innerHTML;
}

function formatDate(dateString) {
  return new Date(dateString).toLocaleString();
}

function getContentType(ext) {
  const types = {
    '.html': 'text/html', '.md': 'text/markdown', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.gif': 'image/gif'
  };
  return types[ext] || 'application/octet-stream';
}

function renderArtifact(artifact) {
  const type = artifact.type;
  const content = artifact.content;
  switch (type) {
    case 'html':
      const htmlContent = `<!DOCTYPE html><html><head><meta charset="UTF-8"><base href="/"><style>body{margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,sans-serif}*{cursor:text;user-select:text}</style></head><body>${content}</body></html>`;
      return `<iframe sandbox="allow-scripts" srcdoc="${escapeHtmlForSrcDoc(htmlContent)}" style="width:100%;border:1px solid #ccc;min-height:500px"></iframe>`;
    case 'markdown':
      return `<pre style="background:#f5f5f5;padding:16px;border-radius:4px;overflow-x:auto;user-select:none"><code>${escapeHtml(content)}</code></pre>`;
    case 'svg':
      return `<div style="background:white;padding:16px;border:1px solid #ccc;cursor:pointer">${content}</div>`;
    case 'image':
      return `<img src="/api/artifacts/${artifact.slug}/raw" alt="${artifact.name}" style="max-width:100%;border:1px solid #ccc;cursor:crosshair">`;
    default:
      return `<pre style="background:#f5f5f5;padding:16px;border-radius:4px">${escapeHtml(content)}</pre>`;
  }
}

function escapeHtmlForSrcDoc(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')
    .replace(/\t/g, '&#9;');
}

function updateNavActive(path) {
  const links = document.querySelectorAll('.nav-link');
  links.forEach(link => {
    link.classList.remove('active');
    if (link.getAttribute('href') === '/') {
      if (path === '/') link.classList.add('active');
    } else if (link.getAttribute('href') === '/new') {
      if (path === '/new') link.classList.add('active');
    }
  });
}

async function loadArtifactList() {
  const container = document.getElementById('main-content');
  try {
    const response = await fetch('/api/artifacts');
    if (!response.ok) throw new Error('Failed to load artifacts');
    const artifacts = await response.json();
    let html = `<div class="artifact-list"><h2>Artifacts</h2>`;
    if (artifacts.length === 0) {
      html += '<p>No artifacts yet. <a href="/new">Create one</a>.</p>';
    } else {
      html += '<ul class="artifact-grid">';
      for (const artifact of artifacts) {
        html += `<li class="artifact-card"><a href="/artifacts/${artifact.slug}" class="artifact-link">
          <span class="artifact-name">${escapeHtml(artifact.name)}</span>
          <span class="artifact-type">${artifact.type}</span>
          <span class="artifact-date">${formatDate(artifact.updatedAt)}</span></a></li>`;
      }
      html += '</ul>';
    }
    html += '</div>';
    container.innerHTML = html;
    updateNavActive('/');
  } catch (err) {
    container.innerHTML = `<div class="error">Error: ${escapeHtml(err.message)}</div>`;
  }
}

async function loadArtifactView(slug) {
  const container = document.getElementById('main-content');
  try {
    const [artifactResponse, commentsResponse] = await Promise.all([
      fetch(`/api/artifacts/${slug}`),
      fetch(`/api/artifacts/${slug}/comments`)
    ]);
    if (!artifactResponse.ok) throw new Error('Artifact not found');
    const artifact = await artifactResponse.json();
    const commentsData = commentsResponse.ok ? await commentsResponse.json() : { comments: [] };
    let html = `<div class="artifact-view" data-slug="${slug}">
      <div class="artifact-header">
        <h2>${escapeHtml(artifact.name)}</h2>
        <div class="artifact-meta">
          <span class="type-badge">${artifact.type}</span>
          <span class="date">Updated: ${formatDate(artifact.updatedAt)}</span>
          <span class="version">v${artifact.version || 1}</span>
        </div>
        <div class="artifact-actions">
          <a href="/artifacts/${slug}/versions" class="btn btn-secondary">Versions</a>
          <a href="/" class="btn btn-secondary">Back to list</a>
        </div>
      </div>
      <div class="artifact-renderer" id="renderer">${renderArtifact(artifact)}</div>
      <div class="comments-section" id="comments-section">
        <h3>Comments (${commentsData.comments ? commentsData.comments.length : 0})</h3>
        <div id="comments-list"></div>
      </div>
      <div class="selection-panel" id="selection-panel" style="display:none">
        <h3>Add Comment</h3>
        <div class="form-group"><label>Selected Zone:</label><div id="zone-preview"></div></div>
        <div class="form-group"><label for="comment-text">Comment:</label>
          <textarea id="comment-text" rows="3"></textarea>
        </div>
        <button id="submit-comment" class="btn btn-primary">Submit Comment</button>
        <button id="cancel-comment" class="btn btn-secondary">Cancel</button>
      </div></div>`;
    container.innerHTML = html;
    updateNavActive('/artifacts/' + slug);
    setupSelectionMode(artifact);
    renderComments(commentsData.comments || []);
    setupCommentForm(slug);
    startUpdatePoll(slug);
  } catch (err) {
    container.innerHTML = `<div class="error">Error: ${escapeHtml(err.message)}</div>`;
  }
}

function setupSelectionMode(artifact) {
  const type = artifact.type;
  const renderer = document.getElementById('renderer');
  switch (type) {
    case 'html': setupHtmlSelection(renderer, artifact); break;
    case 'markdown': setupMarkdownSelection(renderer, artifact); break;
    case 'svg': setupSvgSelection(renderer, artifact); break;
    case 'image': setupImageSelection(renderer, artifact); break;
  }
}

function setupHtmlSelection(renderer, artifact) {
  const iframe = renderer.querySelector('iframe');
  if (!iframe) return;
  iframe.onload = () => {
    const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
    iframeDoc.addEventListener('mouseup', (e) => {
      const selection = iframeDoc.getSelection();
      if (selection && !selection.isCollapsed) {
        const selectedText = selection.toString();
        showSelectionPanel({ type: 'html', selector: 'text', text: selectedText });
      }
    });
  };
}

function setupMarkdownSelection(renderer, artifact) {
  const pre = renderer.querySelector('pre');
  if (!pre) return;
  const lines = pre.querySelectorAll('code > span');
  let selectedLines = [];
  lines.forEach((line, index) => {
    line.style.cursor = 'pointer';
    line.addEventListener('click', (e) => {
      const lineNum = index + 1;
      const idx = selectedLines.indexOf(lineNum);
      if (e.ctrlKey || e.metaKey) {
        if (idx === -1) selectedLines.push(lineNum); else selectedLines.splice(idx, 1);
      } else if (e.shiftKey && selectedLines.length > 0) {
        const last = selectedLines[selectedLines.length - 1];
        selectedLines = [];
        for (let i = Math.min(last, lineNum); i <= Math.max(last, lineNum); i++) selectedLines.push(i);
      } else {
        selectedLines = [lineNum];
      }
      updateLineHighlights(lines, selectedLines);
      const selectedText = getSelectedText(lines, selectedLines);
      if (selectedLines.length > 0) {
        showSelectionPanel({ type: 'markdown', lines: selectedLines, text: selectedText });
      }
    });
  });
}

function updateLineHighlights(lines, selectedLines) {
  lines.forEach((line, index) => {
    const lineNum = index + 1;
    if (selectedLines.includes(lineNum)) line.classList.add('selected');
    else line.classList.remove('selected');
  });
}

function getSelectedText(lines, selectedLines) {
  const sorted = [...selectedLines].sort((a, b) => a - b);
  return sorted.map(l => lines[l - 1]?.textContent).filter(Boolean).join('\n');
}

function setupSvgSelection(renderer, artifact) {
  const svg = renderer.querySelector('svg');
  if (!svg) return;
  svg.addEventListener('click', (e) => {
    if (e.target !== svg) {
      const element = e.target;
      const text = element.textContent || '';
      showSelectionPanel({ type: 'svg', selector: element.tagName.toLowerCase(), text });
    }
  });
}

function setupImageSelection(renderer, artifact) {
  const img = renderer.querySelector('img');
  if (!img) return;
  const container = renderer;
  container.style.position = 'relative';
  container.style.cursor = 'crosshair';
  container.addEventListener('click', (e) => {
    const rect = img.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width * 100).toFixed(2);
    const y = ((e.clientY - rect.top) / rect.height * 100).toFixed(2);
    showSelectionPanel({ type: 'image', x: parseFloat(x), y: parseFloat(y), text: `Image at (${x}%, ${y}%)` });
  });
}

function showSelectionPanel(zone) {
  const panel = document.getElementById('selection-panel');
  const preview = document.getElementById('zone-preview');
  let previewText = `<strong>Type:</strong> ${zone.type}<br>`;
  if (zone.selector) previewText += `<strong>Selector:</strong> ${escapeHtml(zone.selector)}<br>`;
  if (zone.lines) previewText += `<strong>Lines:</strong> ${zone.lines.join(', ')}<br>`;
  if (zone.x !== undefined && zone.y !== undefined) previewText += `<strong>Coordinates:</strong> (${zone.x}%, ${zone.y}%)<br>`;
  if (zone.text) previewText += `<strong>Text:</strong> ${escapeHtml(zone.text.substring(0, 100))}${zone.text.length > 100 ? '...' : ''}`;
  preview.innerHTML = previewText;
  document.getElementById('comment-text').value = '';
  document.getElementById('comment-text').focus();
  panel.dataset.currentZone = JSON.stringify(zone);
  panel.style.display = 'block';
}

function setupCommentForm(slug) {
  const submitBtn = document.getElementById('submit-comment');
  const cancelBtn = document.getElementById('cancel-comment');
  const panel = document.getElementById('selection-panel');
  submitBtn.addEventListener('click', async () => {
    const zoneStr = panel.dataset.currentZone;
    const comment = document.getElementById('comment-text').value;
    if (!zoneStr || !comment) return;
    const zone = JSON.parse(zoneStr);
    try {
      const response = await fetch(`/api/artifacts/${slug}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zone, comment })
      });
      if (response.ok) {
        panel.style.display = 'none';
        const commentsResponse = await fetch(`/api/artifacts/${slug}/comments`);
        const commentsData = await commentsResponse.json();
        renderComments(commentsData.comments || []);
      } else {
        alert('Failed to submit comment');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    }
  });
  cancelBtn.addEventListener('click', () => { panel.style.display = 'none'; });
}

function renderComments(comments) {
  const container = document.getElementById('comments-list');
  if (comments.length === 0) {
    container.innerHTML = '<p>No comments yet.</p>';
    return;
  }
  let html = '<ul class="comments-list">';
  for (const comment of comments) {
    const zone = comment.zone;
    let zoneText = '';
    if (zone.type) zoneText += `type: ${zone.type}`;
    if (zone.selector) zoneText += ` | selector: ${zone.selector}`;
    if (zone.lines) zoneText += ` | lines: ${zone.lines.join(',')}`;
    if (zone.x !== undefined && zone.y !== undefined) zoneText += ` | coords: (${zone.x}%, ${zone.y}%)`;
    html += `<li class="comment-item"><div class="comment-meta"><span class="comment-date">${formatDate(comment.timestamp)}</span><span class="comment-zone">${escapeHtml(zoneText)}</span></div><div class="comment-text">${escapeHtml(comment.comment)}</div></li>`;
  }
  html += '</ul>';
  container.innerHTML = html;
}

function startUpdatePoll(slug) {
  setInterval(async () => {
    try {
      const response = await fetch(`/api/artifacts/${slug}`);
      if (response.ok) {
        const artifact = await response.json();
        const renderer = document.getElementById('renderer');
        if (renderer) {
          renderer.innerHTML = renderArtifact(artifact);
          setupSelectionMode(artifact);
          setupCommentForm(slug);
        }
      }
    } catch {}
  }, 5000);
}

function loadNewArtifactPage() {
  const container = document.getElementById('main-content');
  container.innerHTML = `<div class="new-artifact"><h2>Create New Artifact</h2>
    <form id="new-artifact-form" class="artifact-form">
      <div class="form-group"><label for="artifact-name">Name:</label><input type="text" id="artifact-name" required></div>
      <div class="form-group"><label for="artifact-type">Type:</label>
        <select id="artifact-type" required><option value="html">HTML</option><option value="markdown">Markdown</option><option value="svg">SVG</option><option value="image">Image</option></select></div>
      <div class="form-group"><label for="artifact-content">Content:</label><textarea id="artifact-content" rows="15" required></textarea></div>
      <div class="form-actions"><button type="submit" class="btn btn-primary">Create</button><a href="/" class="btn btn-secondary">Cancel</a></div>
    </form></div>`;
  updateNavActive('/new');
  const form = document.getElementById('new-artifact-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('artifact-name').value;
    const type = document.getElementById('artifact-type').value;
    const content = document.getElementById('artifact-content').value;
    try {
      const response = await fetch('/api/artifacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'artifacts_create', params: { name, type, content } })
      });
      if (response.ok) {
        const result = await response.json();
        window.location.href = `/artifacts/${result.slug}`;
      } else {
        throw new Error('Failed to create artifact');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    }
  });
}

async function init() {
  removeTokenFromUrl();
  const path = window.location.pathname;
  if (path === '/') {
    await loadArtifactList();
  } else if (path.startsWith('/artifacts/')) {
    const slug = path.substring('/artifacts/'.length);
    if (slug.endsWith('/versions')) {
      // Load versions page
      await loadVersionsPage(slug.replace('/versions', ''));
    } else {
      await loadArtifactView(slug);
    }
  } else if (path === '/new') {
    loadNewArtifactPage();
  } else {
    document.getElementById('main-content').innerHTML = '<h2>Not Found</h2>';
  }
}

async function loadVersionsPage(slug) {
  const container = document.getElementById('main-content');
  try {
    const [artifactResponse, versionsResponse] = await Promise.all([
      fetch(`/api/artifacts/${slug}`),
      fetch(`/api/artifacts/${slug}/versions`)
    ]);
    if (!artifactResponse.ok) throw new Error('Artifact not found');
    const artifact = await artifactResponse.json();
    const versionsData = versionsResponse.ok ? await versionsResponse.json() : { versions: [] };
    let html = `<div class="versions-page" data-slug="${slug}">
      <div class="versions-header">
        <h2>Versions for ${escapeHtml(artifact.name)}</h2>
        <div class="versions-meta"><span class="type-badge">${artifact.type}</span><span class="current-version">Current: v${artifact.version || 1}</span></div>
        <div class="versions-actions"><a href="/artifacts/${slug}" class="btn btn-secondary">Back to artifact</a></div>
      </div>
      <div class="versions-list"><h3>Available Versions</h3><ul class="version-items">`;
    const versions = versionsData.versions || [];
    if (versions.length === 0) {
      html += '<li class="version-item">No versions yet.</li>';
    } else {
      for (const version of versions) {
        html += `<li class="version-item"><div class="version-info"><span class="version-number">v${version.version}</span><span class="version-date">${formatDate(version.timestamp)}</span></div><div class="version-actions"><a href="#" class="btn btn-secondary restore-btn" data-version="${version.version}">Restore</a></div></li>`;
      }
    }
    html += '</ul></div></div>';
    container.innerHTML = html;
    updateNavActive('/artifacts/' + slug + '/versions');
    setupRestoreButtons(slug);
  } catch (err) {
    container.innerHTML = `<div class="error">Error: ${escapeHtml(err.message)}</div>`;
  }
}

function setupRestoreButtons(slug) {
  const buttons = document.querySelectorAll('.restore-btn');
  buttons.forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      const version = parseInt(btn.dataset.version, 10);
      if (!confirm(`Restore version ${version}?`)) return;
      try {
        const response = await fetch(`/api/artifacts/${slug}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'artifacts_restore_version', params: { slug, version } })
        });
        if (response.ok) {
          alert('Version restored!');
          window.location.href = `/artifacts/${slug}`;
        } else {
          throw new Error('Failed to restore version');
        }
      } catch (err) {
        alert('Error: ' + err.message);
      }
    });
  });
}

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', init);
if (document.readyState !== 'loading') init();
