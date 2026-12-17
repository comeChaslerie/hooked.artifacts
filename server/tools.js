/**
 * MCP Tools for artifacts server
 */

import * as store from './store.js';
import { notify } from './notify.js';

// Shared with the tools/list of mcp.js: this is what agents read before calling the tool.
export const UPDATE_DESCRIPTION = 'Update an artifact. If the user edited it since your last update '
  + '(artifacts_get reports updatedBy: "user"), the update is refused until you pass baseVersion: '
  + 'read their changes with artifacts_get first, keep them, and pass the version it reported.';

export const UPDATE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    slug: { type: 'string' },
    content: { type: 'string' },
    baseVersion: { type: 'number', description: 'The version your content starts from, as artifacts_get reported it. Refused if the artifact changed since.' }
  },
  required: ['slug', 'content']
};

/**
 * Tools bound to one user: artifactsHome is that user's directory, and
 * notifications only reach that user's SSE streams.
 */
export function createTools(artifactsHome, username) {
  const tools = {
    artifacts_create: {
      description: 'Create a new artifact',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: ['html', 'markdown', 'svg', 'image'] },
          content: { type: 'string' }
        },
        required: ['name', 'type', 'content']
      },
      handler: async (params) => {
        const { name, type, content } = params;
        const result = store.createArtifact(artifactsHome, name, type, content);
        return { slug: result.slug, url: `/app/artifacts/${result.slug}` };
      }
    },
    artifacts_update: {
      description: UPDATE_DESCRIPTION,
      inputSchema: UPDATE_INPUT_SCHEMA,
      handler: async (params) => {
        const { slug, content, baseVersion } = params;
        const metadata = store.getArtifactMetadata(artifactsHome, slug);
        // The agent writes from what it last read: without baseVersion it would erase the user's
        // edit without having seen it. It stays in the versions, but the agent must read it first.
        if (metadata?.updatedBy === 'user' && baseVersion === undefined) {
          const version = store.currentVersion(metadata);
          throw new Error(`The user edited ${slug} since the last agent update: version ${version} is theirs. `
            + `Call artifacts_get to read their changes, keep them, then call artifacts_update again with baseVersion: ${version}.`);
        }
        const result = store.updateArtifact(artifactsHome, slug, content, { by: 'agent', baseVersion });
        notify.notifyUpdated(username, slug, 'agent');
        return { slug: result.slug, version: result.version };
      }
    },
    artifacts_get: {
      description: 'Get artifact metadata and content',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string' } },
        required: ['slug']
      },
      handler: async (params) => {
        const artifact = store.getArtifact(artifactsHome, params.slug);
        return { slug: artifact.slug, name: artifact.name, type: artifact.type, content: artifact.content, version: artifact.version, createdAt: artifact.createdAt, updatedAt: artifact.updatedAt, updatedBy: artifact.updatedBy };
      }
    },
    artifacts_list: {
      description: 'List all artifacts',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        return store.listArtifacts(artifactsHome).map(a => ({ slug: a.slug, name: a.name, type: a.type, ext: a.ext, createdAt: a.createdAt, updatedAt: a.updatedAt, versions: a.versions }));
      }
    },
    artifacts_delete: {
      description: 'Delete an artifact',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string' } },
        required: ['slug']
      },
      handler: async (params) => {
        store.deleteArtifact(artifactsHome, params.slug);
        notify.notifyUpdated(username, params.slug, 'agent');
        return { slug: params.slug, deleted: true };
      }
    },
    artifacts_open: {
      description: 'Get the app URL for an artifact',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string' } },
        required: ['slug']
      },
      handler: async (params) => {
        const metadata = store.getArtifactMetadata(artifactsHome, params.slug);
        if (!metadata) throw new Error(`Artifact not found: ${params.slug}`);
        return { url: `/app/artifacts/${params.slug}` };
      }
    },
    artifacts_list_versions: {
      description: 'List versions of an artifact',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string' } },
        required: ['slug']
      },
      handler: async (params) => {
        const versions = store.listVersions(artifactsHome, params.slug);
        return { slug: params.slug, versions };
      }
    },
    artifacts_restore_version: {
      description: 'Restore a specific version of an artifact',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string' }, version: { type: 'number' } },
        required: ['slug', 'version']
      },
      handler: async (params) => {
        const result = store.restoreVersion(artifactsHome, params.slug, params.version, { by: 'agent' });
        notify.notifyUpdated(username, params.slug, 'agent');
        return { slug: result.slug, version: result.version, restoredAt: result.restoredAt };
      }
    }
  };
  // Dispatch a tool call by name (used by the MCP server). Handlers are async.
  tools.executeTool = async (name, args) => {
    const tool = tools[name];
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    return tool.handler(args);
  };
  return tools;
}

export default createTools;
