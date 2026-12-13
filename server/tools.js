/**
 * MCP Tools for artifacts server
 */

import * as store from './store.js';
import { notify } from './notify.js';

export function createTools(artifactsHome) {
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
      description: 'Update an existing artifact',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string' }, content: { type: 'string' } },
        required: ['slug', 'content']
      },
      handler: async (params) => {
        const { slug, content } = params;
        const result = store.updateArtifact(artifactsHome, slug, content);
        notify.broadcast('artifacts/updated', { slug, timestamp: new Date().toISOString() });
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
        return { slug: artifact.slug, name: artifact.name, type: artifact.type, content: artifact.content, version: artifact.version, createdAt: artifact.createdAt, updatedAt: artifact.updatedAt };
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
        notify.broadcast('artifacts/updated', { slug: params.slug, timestamp: new Date().toISOString() });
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
        const result = store.restoreVersion(artifactsHome, params.slug, params.version);
        notify.broadcast('artifacts/updated', { slug: params.slug, timestamp: new Date().toISOString() });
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
