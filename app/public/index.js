/**
 * Artifacts web app - Client-side JavaScript
 * Handles artifact list, view, comments, and zone selection
 */

// Main application state
const state = {
  artifacts: [],
  currentArtifact: null,
  currentView: 'list', // 'list' or 'view'
  selection: null,
  comments: [],
  versions: []
};

// API base URL
let API_BASE = null;

// DOM elements
let loadingEl = null;
let errorEl = null;
let contentEl = null;
let selectionOverlayEl = null;
let selectionToolbarEl = null;
let zonePreviewEl = null;
let commentTextEl = null;

// Initialize the application
async function init() {
  // Remove ?token= from URL (SPEC §7)
  if (window.location.search.includes('token=')) {
    const cleanUrl = window.location.pathname + window.location.hash;
    window.history.replaceState({}, '', cleanUrl);
  }

  // Set API base URL
  API_BASE = window.location.origin + '/api';

  // Get DOM elements
  loadingEl = document.getElementById('loading');
  errorEl = document.getElementById('error');
  contentEl = document.getElementById('content');
  selectionOverlayEl = document.getElementById('selection-overlay');
  selectionToolbarEl = document.getElementById('selection-toolbar');
  zonePreviewEl = document.getElementById('zone-preview');
  commentTextEl = document.getElementById('comment-text');

  // Load artifacts
  await loadArtifacts();

  // Set up event listeners
  setupEventListeners();

  // Set up SSE for notifications
  setupSSE();

  // Handle back/forward navigation
  window.addEventListener('popstate', handleNavigation);
  
  // Initial navigation based on URL
  handleNavigation();
}

// Handle URL-based navigation
function handleNavigation() {
  const pathname = window.location.pathname;
  
  if (pathname === '/' || pathname === '/index.html') {
    showListView();
  } else if (pathname.startsWith('/artifact/')) {
    const slug = pathname.split('/')[2];
    showArtifactView(slug);
  }
}

// Load all artifacts from API
async function loadArtifacts() {
  try {
    showLoading();
    const response = await fetch(`${API_BASE}/artifacts`);
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    state.artifacts = await response.json();
    hideLoading();
    
    // Re-render current view
    if (state.currentView === 'list') {
      renderListView();
    }
    
  } catch (err) {
    showError(`Failed to load artifacts: ${err.message}`);
  }
}

// Load a single artifact
async function loadArtifact(slug) {
  try {
    showLoading();
    const response = await fetch(`${API_BASE}/artifacts/${encodeURIComponent(slug)}`);
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    state.currentArtifact = await response.json();
    state.currentView = 'view';
    
    // Load comments and versions
    await Promise.all([
      loadComments(slug),
      loadVersions(slug)
    ]);
    
    hideLoading();
    renderArtifactView();
    
  } catch (err) {
    showError(`Failed to load artifact: ${err.message}`);
  }
}

// Load comments for an artifact
async function loadComments(slug) {
  try {
    const response = await fetch(`${API_BASE}/artifacts/${encodeURIComponent(slug)}/comments`);
    
    if (response.ok) {
      state.comments = await response.json();
    } else {
      state.comments = [];
    }
  } catch (err) {
    state.comments = [];
  }
}

// Load versions for an artifact
async function loadVersions(slug) {
  try {
    const response = await fetch(`${API_BASE}/artifacts/${encodeURIComponent(slug)}/versions`);
    
    if (response.ok) {
      state.versions = await response.json();
    } else {
      state.versions = [];
    }
  } catch (err) {
    state.versions = [];
  }
}

// Show loading state
function showLoading() {
  if (loadingEl) loadingEl.style.display = 'block';
  if (errorEl) errorEl.style.display = 'none';
  if (contentEl) contentEl.innerHTML = '';
}

// Hide loading state
function hideLoading() {
  if (loadingEl) loadingEl.style.display = 'none';
}

// Show error
function showError(message) {
  hideLoading();
  if (errorEl) {
    errorEl.textContent = message;
    errorEl.style.display = 'block';
  }
  if (contentEl) contentEl.innerHTML = '';
}

// Render artifact list view
function renderListView() {
  state.currentView = 'list';
  
  if (!contentEl) return;
  
  if (state.artifacts.length === 0) {
    contentEl.innerHTML = `
      <div class="empty-state">
        <h3>No artifacts yet</h3>
        <p>Create artifacts using the MCP tools from your agent.</p>
      </div>
    `;
    return;
  }

  let html = '<div class="artifact-list">';
  
  for (const artifact of state.artifacts) {
    const typeLabel = artifact.type || 'unknown';
    const date = formatDate(artifact.updatedAt || artifact.createdAt);
    
    html += `
      <div class="artifact-card" onclick="navigateTo('/artifact/${artifact.slug}')">
        <h3>${escapeHtml(artifact.name)}</h3>
        <div class="meta">
          <span class="type">${typeLabel}</span>
          <span class="time">${date}</span>
        </div>
        <div class="slug">${artifact.slug}</div>
      </div>
    `;
  }
  
  html += '</div>';
  contentEl.innerHTML = html;
}

// Show list view
function showListView() {
  state.currentView = 'list';
  renderListView();
}

// Show artifact view
async function showArtifactView(slug) {
  state.currentView = 'view';
  await loadArtifact(slug);
}

// Render artifact view
function renderArtifactView() {
  if (!contentEl) return;
  
  const artifact = state.currentArtifact;
  if (!artifact) {
    contentEl.innerHTML = '<div class="loading">Loading...</div>';
    return;
  }

  const type = artifact.type || 'unknown';
  const ext = artifact.ext || '.txt';
  const date = formatDate(artifact.updatedAt || artifact.createdAt);
  
  let html = `
    <div class="artifact-view">
      <div class="artifact-main">
        <div class="artifact-header">
          <h2>${escapeHtml(artifact.name)}</h2>
          <div class="slug">${artifact.slug}${ext}</div>
          <div class="artifact-meta">
            <span class="badge">${type}</span>
            <span class="badge">Version ${artifact.version || 1}</span>
            <span class="time">Updated: ${date}</span>
          </div>
        </div>
        
        <div class="renderer" id="renderer">
  `;

  // Add renderer based on type
  if (type === 'html') {
    html += `
      <iframe 
        sandbox="allow-scripts" 
        srcdoc="${escapeHtmlForSrcDoc(artifact.content)}"
        id="artifact-iframe"
      ></iframe>
    `;
  } else if (type === 'markdown') {
    html += `
      <div class="markdown" id="markdown-content">
        ${renderMarkdown(artifact.content)}
      </div>
    `;
  } else if (type === 'svg') {
    html += `
      <div id="svg-container">${artifact.content}</div>
    `;
  } else if (type === 'image') {
    html += `
      <img 
        src="${API_BASE}/artifacts/${artifact.slug}/raw" 
        alt="${escapeHtml(artifact.name)}"
        id="artifact-image"
      />
    `;
  } else {
    html += `
      <pre><code>${escapeHtml(artifact.content)}</code></pre>
    `;
  }

  html += `
        </div>
        
        <div class="comments-section">
          <h4>Comments (${state.comments.length})</h4>
  `;

  // Add comments
  if (state.comments.length > 0) {
    for (const comment of state.comments) {
      const commentDate = formatDate(comment.timestamp);
      html += `
        <div class="comment-item">
          <div class="text">${escapeHtml(comment.comment)}</div>
          <div class="meta">
            <span>${commentDate}</span>
            ${comment.zone ? ` | Zone: ${JSON.stringify(comment.zone)}` : ''}
          </div>
        </div>
      `;
    }
  } else {
    html += '<p style="color: var(--text-secondary);">No comments yet</p>';
  }

  html += `
        </div>
        
        <div class="comment-form">
          <h4>Add Comment</h4>
          <p style="color: var(--text-secondary); margin-bottom: 1rem;">
            Select a zone above, then write your comment here.
          </p>
          <div class="actions">
            <button class="btn btn-secondary" onclick="navigateTo('/')">Back to List</button>
          </div>
        </div>
      </div>
      
      <div class="artifact-sidebar">
        <div class="version-list">
          <h4>Versions</h4>
  `;

  // Add version list
  if (state.versions.length > 0) {
    // Add current version first
    html += `
      <div class="version-item current">
        <span class="number">Current</span>
        <span class="time">-</span>
      </div>
    `;
    
    // Sort versions by version number descending
    const sortedVersions = [...state.versions].sort((a, b) => b.version - a.version);
    
    for (const version of sortedVersions) {
      const versionDate = formatDate(version.timestamp);
      html += `
        <div class="version-item" onclick="restoreVersion(${version.version})">
          <span class="number">v${version.version}</span>
          <span class="time">${versionDate}</span>
        </div>
      `;
    }
  } else {
    html += '<p style="color: var(--text-secondary);">No versions</p>';
  }

  html += `
        </div>
        
        <div style="margin-top: 1rem;">
          <button class="btn btn-danger" onclick="deleteArtifact('${artifact.slug}')" style="width: 100%;">
            Delete Artifact
          </button>
        </div>
      </div>
    </div>
  `;

  contentEl.innerHTML = html;
  
  // Set up selection mode based on type
  setupSelectionMode(type);
}

// Set up selection mode based on artifact type
function setupSelectionMode(type) {
  // Remove any existing selection mode
  if (document.removeEventListener) {
    document.removeEventListener('click', handleSelectionClick);
  }
  
  if (type === 'html') {
    const iframe = document.getElementById('artifact-iframe');
    if (iframe) {
      iframe.onload = () => {
        // For iframe, we need to communicate with the iframe
        // This is limited due to sandbox restrictions
        // For now, just use the whole iframe as the selection
        iframe.onclick = () => {
          state.selection = {
            type: 'html',
            selector: 'iframe',
            text: 'HTML iframe content'
          };
          showCommentDialog();
        };
      };
    }
  } else if (type === 'markdown') {
    const markdownEl = document.getElementById('markdown-content');
    if (markdownEl) {
      markdownEl.addEventListener('click', handleMarkdownClick);
    }
  } else if (type === 'svg') {
    const svgContainer = document.getElementById('svg-container');
    if (svgContainer) {
      svgContainer.addEventListener('click', handleSvgClick);
    }
  } else if (type === 'image') {
    const imageEl = document.getElementById('artifact-image');
    if (imageEl) {
      imageEl.addEventListener('click', handleImageClick);
    }
  }
}

// Handle markdown click for line selection
function handleMarkdownClick(e) {
  const content = state.currentArtifact.content;
  const lines = content.split('\n');
  
  // Get selected text
  const selectedText = window.getSelection().toString() || getParentText(e.target);
  
  // Find line range
  let lineStart = 0;
  let lineEnd = 0;
  
  // Try to find which lines contain the selected text
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(selectedText.split(' ')[0])) {
      lineStart = i + 1;
      lineEnd = Math.min(lines.length, lineStart + 2);
      break;
    }
  }
  
  state.selection = {
    type: 'markdown',
    lines: { start: lineStart, end: lineEnd },
    text: selectedText.trim()
  };
  
  showCommentDialog();
}

// Handle SVG click
function handleSvgClick(e) {
  if (e.target.tagName !== 'svg' && e.target.tagName !== 'SVG') {
    // Get element info
    const selector = getSvgSelector(e.target);
    const text = e.target.textContent || e.target.getAttribute('data-text') || '';
    
    state.selection = {
      type: 'svg',
      selector: selector,
      text: text.trim()
    };
    
    showCommentDialog();
  }
}

// Handle image click
function handleImageClick(e) {
  const img = e.target;
  const rect = img.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  
  // Calculate percentage
  const xPercent = Math.round((x / rect.width) * 100);
  const yPercent = Math.round((y / rect.height) * 100);
  
  state.selection = {
    type: 'image',
    x: xPercent,
    y: yPercent,
    text: `Click at (${xPercent}%, ${yPercent}%)`
  };
  
  showCommentDialog();
}

// Get SVG selector for an element
function getSvgSelector(el) {
  const path = [];
  let current = el;
  
  while (current && current !== document) {
    if (current.id) {
      path.unshift(`#${current.id}`);
      break;
    }
    if (current.tagName) {
      const tag = current.tagName.toLowerCase();
      const parent = current.parentNode;
      if (parent && parent.children) {
        const children = Array.from(parent.children);
        const index = children.indexOf(current) + 1;
        path.unshift(`${tag}:nth-child(${index})`);
      } else {
        path.unshift(tag);
      }
    }
    current = current.parentNode;
  }
  
  return path.join(' > ') || 'svg';
}

// Get parent text
function getParentText(node) {
  if (node.textContent) {
    return node.textContent;
  }
  if (node.parentNode) {
    return getParentText(node.parentNode);
  }
  return '';
}

// Show comment dialog
function showCommentDialog() {
  if (!state.selection) return;
  
  zonePreviewEl.textContent = `Zone: ${JSON.stringify(state.selection, null, 2)}`;
  commentTextEl.value = '';
  commentTextEl.focus();
  selectionOverlayEl.classList.add('active');
}

// Hide comment dialog
function hideCommentDialog() {
  selectionOverlayEl.classList.remove('active');
  state.selection = null;
}

// Submit comment
async function submitComment() {
  if (!state.selection || !state.currentArtifact) return;
  
  const comment = commentTextEl.value.trim();
  if (!comment) return;
  
  const slug = state.currentArtifact.slug;
  const zone = state.selection;
  
  try {
    const response = await fetch(`${API_BASE}/artifacts/${encodeURIComponent(slug)}/comments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ zone, comment })
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    // Refresh comments
    await loadComments(slug);
    renderArtifactView();
    hideCommentDialog();
    
  } catch (err) {
    alert(`Failed to submit comment: ${err.message}`);
  }
}

// Restore a version
async function restoreVersion(version) {
  if (!state.currentArtifact) return;
  
  if (!confirm(`Restore version ${version}? This will archive the current version first.`)) {
    return;
  }
  
  try {
    // Use MCP tools/call endpoint
    const response = await fetch(`${window.location.origin}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          name: 'artifacts_restore_version',
          arguments: {
            slug: state.currentArtifact.slug,
            version: version
          }
        },
        id: 1
      })
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    // Reload artifact
    await loadArtifact(state.currentArtifact.slug);
    
  } catch (err) {
    alert(`Failed to restore version: ${err.message}`);
  }
}

// Delete artifact
async function deleteArtifact(slug) {
  if (!confirm(`Delete artifact "${slug}"? This cannot be undone.`)) {
    return;
  }
  
  try {
    // Use MCP tools/call endpoint
    const response = await fetch(`${window.location.origin}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          name: 'artifacts_delete',
          arguments: { slug: slug }
        },
        id: 1
      })
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    // Go back to list
    await loadArtifacts();
    showListView();
    navigateTo('/');
    
  } catch (err) {
    alert(`Failed to delete artifact: ${err.message}`);
  }
}

// Navigate to URL
function navigateTo(path) {
  window.history.pushState({}, '', path);
  handleNavigation();
}

// Set up SSE for notifications
function setupSSE() {
  try {
    // Note: In production, we need to get the token from server.json
    // For now, we'll try to connect without token (UI server injects it)
    const sseUrl = `${window.location.origin}/mcp`;
    const eventSource = new EventSource(sseUrl);
    
    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        console.log('SSE message:', data);
        
        if (data.method === 'artifacts/comment' || data.method === 'artifacts/updated') {
          // Refresh current view
          if (state.currentView === 'view' && state.currentArtifact) {
            loadArtifact(state.currentArtifact.slug);
          } else if (state.currentView === 'list') {
            loadArtifacts();
          }
        }
      } catch (err) {
        console.error('Error parsing SSE message:', err);
      }
    };
    
    eventSource.onerror = (err) => {
      console.error('SSE connection error:', err);
      // Try to reconnect
      setTimeout(() => setupSSE(), 5000);
    };
    
  } catch (err) {
    console.error('Failed to setup SSE:', err);
  }
}

// Set up event listeners
function setupEventListeners() {
  // Comment dialog
  if (document.getElementById('cancel-comment')) {
    document.getElementById('cancel-comment').addEventListener('click', hideCommentDialog);
  }
  if (document.getElementById('submit-comment')) {
    document.getElementById('submit-comment').addEventListener('click', submitComment);
  }
  
  // Submit on Cmd/Ctrl + Enter
  if (commentTextEl) {
    commentTextEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        submitComment();
      }
    });
  }
}

// Render markdown (simplified)
function renderMarkdown(content) {
  let html = escapeHtml(content);
  
  // Headers
  html = html.replace(/^#{1,6}\s+(.+)$/gm, (match, text, level) => {
    const lvl = match.split('#')[0].length;
    return `<h${lvl}>${text}</h${lvl}>`;
  });
  
  // Bold and italic
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/_(.+?)_/g, '<em>$1</em>');
  
  // Links
  html = html.replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2">$1</a>');
  
  // Images
  html = html.replace(/!\[(.+?)\]\((.+?)\)/g, '<img src="$2" alt="$1" style="max-width: 100%;">');
  
  // Code blocks
  html = html.replace(/```([\s\S]+?)```/g, '<pre><code>$1</code></pre>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  
  // Blockquotes
  html = html.replace(/^\s*>\s(.+)$/gm, '<blockquote>$1</blockquote>');
  
  // Paragraphs
  html = html.replace(/^\s*([^\n\s].+?)(\n\n|\Z)/gm, '<p>$1</p>');
  
  // Horizontal rule
  html = html.replace(/^\s*[-_]{3,}\s*$/gm, '<hr>');
  
  return html;
}

// Escape HTML
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Escape HTML for srcdoc
function escapeHtmlForSrcDoc(html) {
  return html
    .replace(/</g, '\u003C')
    .replace(/>/g, '\u003E')
    .replace(/&/g, '\u0026')
    .replace(/"/g, '\u0022')
    .replace(/'/g, '\u0027');
}

// Format date
function formatDate(dateString) {
  if (!dateString) return 'Unknown';
  
  const date = new Date(dateString);
  const now = new Date();
  const diff = now - date;
  
  // Less than a minute
  if (diff < 60000) {
    return 'Just now';
  }
  
  // Less than an hour
  if (diff < 3600000) {
    const minutes = Math.floor(diff / 60000);
    return `${minutes}m ago`;
  }
  
  // Less than a day
  if (diff < 86400000) {
    const hours = Math.floor(diff / 3600000);
    return `${hours}h ago`;
  }
  
  // Less than a week
  if (diff < 604800000) {
    const days = Math.floor(diff / 86400000);
    return `${days}d ago`;
  }
  
  // Format as date
  return date.toLocaleDateString();
}

// Expose functions to global scope for onclick handlers
window.navigateTo = navigateTo;
window.deleteArtifact = deleteArtifact;
window.restoreVersion = restoreVersion;

// Initialize on DOM ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
