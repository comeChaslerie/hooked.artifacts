/**
 * Artifact storage module
 * Manages the artifacts of one directory (a user's directory, ARTIFACTS_HOME/users/<name>) with versioning
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, statSync, copyFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { applyTextEdits } from './text-edits.js';
import { convertBlocks } from './block-conversions.js';
import { moveElement } from './element-moves.js';
import { describeTextChange } from './text-change.js';

const TYPE_EXTENSIONS = {
  html: ['.html'],
  markdown: ['.md'],
  svg: ['.svg'],
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif']
};

const EXT_TO_TYPE = {};
for (const [type, exts] of Object.entries(TYPE_EXTENSIONS)) {
  for (const ext of exts) {
    EXT_TO_TYPE[ext] = type;
  }
}

/** An edit was made on another version than the current one: someone else wrote in between. */
export class VersionConflictError extends Error {
  constructor(slug, baseVersion, currentVersion) {
    super(`Version conflict on ${slug}: the edit was made on version ${baseVersion}, the current version is ${currentVersion}`);
    this.name = 'VersionConflictError';
    this.currentVersion = currentVersion;
  }
}

const INDEX_FILE = 'index.json';
const VERSIONS_DIR = '.versions';

// Rebuilt from its parts rather than stored in index.json, so that moving
// ARTIFACTS_HOME does not break restoreVersion.
function getVersionPath(artifactsHome, slug, version, ext) {
  return join(artifactsHome, VERSIONS_DIR, slug, `v${version}${ext}`);
}

export function initStorage(artifactsHome) {
  if (!existsSync(artifactsHome)) {
    mkdirSync(artifactsHome, { recursive: true, mode: 0o700 });
  }
  const indexPath = join(artifactsHome, INDEX_FILE);
  if (!existsSync(indexPath)) {
    writeFileSync(indexPath, JSON.stringify({}, null, 2), { mode: 0o600 });
  }
  const versionsDir = join(artifactsHome, VERSIONS_DIR);
  if (!existsSync(versionsDir)) {
    mkdirSync(versionsDir, { recursive: true, mode: 0o700 });
  }
}

export function generateSlug(artifactsHome, name) {
  const index = readIndex(artifactsHome);
  let slug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '') || 'artifact';
  let candidate = slug;
  let counter = 2;
  while (index[candidate]) {
    candidate = `${slug}-${counter}`;
    counter++;
  }
  return candidate;
}

export function readIndex(artifactsHome) {
  const indexPath = join(artifactsHome, INDEX_FILE);
  if (!existsSync(indexPath)) return {};
  try {
    return JSON.parse(readFileSync(indexPath, 'utf-8'));
  } catch {
    return {};
  }
}

export function writeIndex(artifactsHome, index) {
  const indexPath = join(artifactsHome, INDEX_FILE);
  writeFileSync(indexPath, JSON.stringify(index, null, 2), { mode: 0o600 });
}

export function getArtifactMetadata(artifactsHome, slug) {
  const index = readIndex(artifactsHome);
  return Object.hasOwn(index, slug) ? index[slug] : null;
}

// The current content is version n + 1 once n previous contents were archived.
export function currentVersion(metadata) {
  return metadata.versions.length + 1;
}

// baseVersion undefined skips the check: agents that do not pass one keep overwriting freely.
function checkBaseVersion(slug, metadata, baseVersion) {
  if (baseVersion !== undefined && baseVersion !== currentVersion(metadata)) {
    throw new VersionConflictError(slug, baseVersion, currentVersion(metadata));
  }
}

// Archives the current content under its version number, recording who had written it and, for a
// restored content, which version it came from.
function archiveCurrentContent(artifactsHome, slug, metadata, timestamp) {
  const versionNum = currentVersion(metadata);
  const versionPath = join(artifactsHome, VERSIONS_DIR, slug);
  if (!existsSync(versionPath)) mkdirSync(versionPath, { recursive: true, mode: 0o700 });
  const path = join(artifactsHome, `${slug}${metadata.ext}`);
  if (existsSync(path)) copyFileSync(path, getVersionPath(artifactsHome, slug, versionNum, metadata.ext));
  metadata.versions.push({
    version: versionNum, timestamp, by: metadata.updatedBy ?? 'agent', restoredFrom: metadata.restoredFrom
  });
  return versionNum;
}

export function createArtifact(artifactsHome, name, type, content) {
  const slug = generateSlug(artifactsHome, name);
  const ext = getExtensionForType(type);
  const path = join(artifactsHome, `${slug}${ext}`);
  if (Buffer.isBuffer(content)) {
    writeFileSync(path, content);
  } else {
    writeFileSync(path, content, 'utf-8');
  }
  const now = new Date().toISOString();
  const metadata = { name, type, ext, slug, createdAt: now, updatedAt: now, updatedBy: 'agent', versions: [] };
  const index = readIndex(artifactsHome);
  index[slug] = metadata;
  writeIndex(artifactsHome, index);
  return { slug, path, ...metadata };
}

function getExtensionForType(type) {
  const exts = TYPE_EXTENSIONS[type];
  if (!exts) throw new Error(`Unknown type: ${type}`);
  return exts[0];
}

export function getTypeFromExtension(ext) {
  return EXT_TO_TYPE[ext.toLowerCase()] || 'unknown';
}

export function getTypeFromPath(path) {
  return getTypeFromExtension(extname(path).toLowerCase());
}

/**
 * @param {{ by?: 'agent' | 'user', baseVersion?: number }} [options]
 *   by: who writes the new content. baseVersion: the version the content was written from,
 *   checked against the current one (VersionConflictError).
 */
export function updateArtifact(artifactsHome, slug, content, { by = 'agent', baseVersion } = {}) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  if (!metadata) throw new Error(`Artifact not found: ${slug}`);
  checkBaseVersion(slug, metadata, baseVersion);
  const path = join(artifactsHome, `${slug}${metadata.ext}`);
  const now = new Date().toISOString();
  const versionNum = archiveCurrentContent(artifactsHome, slug, metadata, now);
  if (Buffer.isBuffer(content)) {
    writeFileSync(path, content);
  } else {
    writeFileSync(path, content, 'utf-8');
  }
  metadata.updatedAt = now;
  metadata.updatedBy = by;
  delete metadata.restoredFrom;
  const index = readIndex(artifactsHome);
  index[slug] = metadata;
  writeIndex(artifactsHome, index);
  return { slug, version: versionNum, updatedAt: now };
}

/**
 * Applies edits of the visible text (see text-edits.js) to an HTML or SVG artifact.
 * @param {{ by?: 'agent' | 'user', baseVersion?: number }} [options]  as for updateArtifact
 */
export function editArtifactText(artifactsHome, slug, edits, { by = 'agent', baseVersion } = {}) {
  const artifact = getArtifact(artifactsHome, slug);
  // Checked before the edits: on a stale version, a mismatch would hide the real cause.
  checkBaseVersion(slug, artifact, baseVersion);
  if (artifact.type !== 'html' && artifact.type !== 'svg') {
    throw new Error(`Text edits apply to html and svg artifacts, not ${artifact.type}: replace the whole content instead`);
  }
  return updateArtifact(artifactsHome, slug, applyTextEdits(artifact.content, edits), { by, baseVersion });
}

/**
 * Changes the type of blocks (see block-conversions.js) of a Markdown artifact.
 * @param {{ by?: 'agent' | 'user', baseVersion?: number }} [options]  as for updateArtifact
 */
export function convertArtifactBlocks(artifactsHome, slug, conversions, { by = 'agent', baseVersion } = {}) {
  const artifact = getArtifact(artifactsHome, slug);
  // Checked first: on a stale version, the ids name other blocks.
  checkBaseVersion(slug, artifact, baseVersion);
  if (artifact.type !== 'markdown') throw new Error(`Only markdown artifacts have blocks to convert, not ${artifact.type}`);
  return updateArtifact(artifactsHome, slug, convertBlocks(artifact.content, conversions), { by, baseVersion });
}

/**
 * Moves an element (see element-moves.js) of an HTML artifact.
 * @param {{ by?: 'agent' | 'user', baseVersion?: number }} [options]  as for updateArtifact
 */
export function moveArtifactElement(artifactsHome, slug, move, { by = 'agent', baseVersion } = {}) {
  const artifact = getArtifact(artifactsHome, slug);
  // Checked before the move: on a stale version, its ids would name other elements.
  checkBaseVersion(slug, artifact, baseVersion);
  if (artifact.type !== 'html') throw new Error(`Moves apply to html artifacts, not ${artifact.type}`);
  return updateArtifact(artifactsHome, slug, moveElement(artifact.content, move), { by, baseVersion });
}

export function getArtifact(artifactsHome, slug) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  if (!metadata) throw new Error(`Artifact not found: ${slug}`);
  const path = join(artifactsHome, `${slug}${metadata.ext}`);
  if (!existsSync(path)) throw new Error(`Artifact file not found: ${path}`);
  const content = readFileSync(path, 'utf-8');
  return { slug, ...metadata, content, version: currentVersion(metadata) };
}

export function getArtifactRaw(artifactsHome, slug) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  if (!metadata) throw new Error(`Artifact not found: ${slug}`);
  const path = join(artifactsHome, `${slug}${metadata.ext}`);
  if (!existsSync(path)) throw new Error(`Artifact file not found: ${path}`);
  return readFileSync(path);
}

export function listArtifacts(artifactsHome) {
  return Object.values(readIndex(artifactsHome));
}

export function deleteArtifact(artifactsHome, slug) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  if (!metadata) throw new Error(`Artifact not found: ${slug}`);
  const path = join(artifactsHome, `${slug}${metadata.ext}`);
  if (existsSync(path)) rmSync(path);
  const versionPath = join(artifactsHome, VERSIONS_DIR, slug);
  if (existsSync(versionPath)) rmSync(versionPath, { recursive: true, force: true });
  const index = readIndex(artifactsHome);
  delete index[slug];
  writeIndex(artifactsHome, index);
}

export function listVersions(artifactsHome, slug) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  if (!metadata) throw new Error(`Artifact not found: ${slug}`);
  return metadata.versions.map(v => ({ version: v.version, timestamp: v.timestamp, by: v.by }));
}

/**
 * Every version of an artifact, newest first, the current one included: who wrote it, when, the
 * version it restored if any, and the words it changed (see text-change.js; null for the first
 * version, and when the file of a version is missing).
 */
export function listHistory(artifactsHome, slug) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  if (!metadata) throw new Error(`Artifact not found: ${slug}`);
  const { type, ext, createdAt, versions } = metadata;
  const current = { version: currentVersion(metadata), by: metadata.updatedBy, restoredFrom: metadata.restoredFrom };

  let previousContent = null;
  const history = [...versions, current].map(({ version, by, restoredFrom }, i) => {
    const path = version === current.version
      ? join(artifactsHome, `${slug}${ext}`) : getVersionPath(artifactsHome, slug, version, ext);
    const content = existsSync(path) ? readFileSync(path, 'utf-8') : null;
    const change = previousContent === null || content === null ? null : describeTextChange(type, previousContent, content);
    previousContent = content;
    // A saved version's timestamp is when it was archived: when the next one was written.
    return { version, at: i === 0 ? createdAt : versions[i - 1].timestamp, by: by ?? 'agent', restoredFrom, change };
  });
  return history.reverse();
}

/** @param {{ by?: 'agent' | 'user', baseVersion?: number }} [options]  as for updateArtifact */
export function restoreVersion(artifactsHome, slug, version, { by = 'agent', baseVersion } = {}) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  if (!metadata) throw new Error(`Artifact not found: ${slug}`);
  checkBaseVersion(slug, metadata, baseVersion);
  const versionInfo = metadata.versions.find(v => v.version === version);
  if (!versionInfo) throw new Error(`Version ${version} not found for artifact ${slug}`);
  const path = join(artifactsHome, `${slug}${metadata.ext}`);
  const now = new Date().toISOString();
  archiveCurrentContent(artifactsHome, slug, metadata, now);
  copyFileSync(getVersionPath(artifactsHome, slug, versionInfo.version, metadata.ext), path);
  metadata.updatedAt = now;
  metadata.updatedBy = by;
  metadata.restoredFrom = versionInfo.version;
  const index = readIndex(artifactsHome);
  index[slug] = metadata;
  writeIndex(artifactsHome, index);
  return { slug, version: versionInfo.version, restoredAt: now };
}

export function addComment(artifactsHome, slug, zone, comment) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  if (!metadata) throw new Error(`Artifact not found: ${slug}`);
  const now = new Date().toISOString();
  const commentEntry = { slug, timestamp: now, zone, comment };
  if (!metadata.sessions) metadata.sessions = [];
  metadata.sessions.push(commentEntry);
  const index = readIndex(artifactsHome);
  index[slug] = metadata;
  writeIndex(artifactsHome, index);
  return { ...commentEntry, artifact: metadata };
}

export function getComments(artifactsHome, slug) {
  const metadata = getArtifactMetadata(artifactsHome, slug);
  return metadata?.sessions || [];
}

export default {
  initStorage, generateSlug, readIndex, writeIndex, getArtifactMetadata,
  currentVersion, createArtifact, updateArtifact, editArtifactText, convertArtifactBlocks, moveArtifactElement,
  getArtifact, getArtifactRaw, listArtifacts,
  deleteArtifact, listVersions, listHistory, restoreVersion, getTypeFromExtension,
  getTypeFromPath, addComment, getComments
};
