/**
 * Notifications sent over the SSE streams opened with GET /mcp.
 * Each stream belongs to the user whose token opened it and only receives that user's notifications.
 */

export const NOTIFICATION_TYPES = {
  ARTIFACTS_COMMENT: 'artifacts/comment',
  ARTIFACTS_UPDATED: 'artifacts/updated'
};

export class NotificationManager {
  constructor() {
    this.clients = new Set();
  }

  /**
   * @param {{ username: string, isAuthorized: () => boolean }} owner
   *   isAuthorized tells whether the token that opened the stream is still valid.
   */
  addClient(res, req, { username, isAuthorized }) {
    const client = { res, req, username, isAuthorized };
    this.clients.add(client);
    req.on('close', () => this.clients.delete(client));
    req.on('aborted', () => this.clients.delete(client));
    return client;
  }

  removeClient(client) {
    this.clients.delete(client);
  }

  sendToClient(client, notification) {
    try {
      const data = JSON.stringify(notification);
      client.res.write(`data: ${data}\n\n`);
    } catch {
      this.clients.delete(client);
    }
  }

  closeClient(client) {
    this.clients.delete(client);
    try { client.res.end(); } catch {}
  }

  // Every notification also closes the streams whose token was renewed or whose
  // account was removed: a revoked token stops receiving anything at the latest here.
  notifyUser(username, type, data) {
    const notification = { jsonrpc: '2.0', method: type, params: data };
    for (const client of this.clients) {
      if (!client.isAuthorized()) {
        this.closeClient(client);
      } else if (client.username === username) {
        this.sendToClient(client, notification);
      }
    }
  }

  notifyComment(username, slug, zone, comment) {
    this.notifyUser(username, NOTIFICATION_TYPES.ARTIFACTS_COMMENT, {
      slug, zone, comment, timestamp: new Date().toISOString()
    });
  }

  /** @param {'agent' | 'user'} by  an agent over MCP, or a person over REST */
  notifyUpdated(username, slug, by) {
    this.notifyUser(username, NOTIFICATION_TYPES.ARTIFACTS_UPDATED, {
      slug, by, timestamp: new Date().toISOString()
    });
  }

  closeAll() {
    for (const client of this.clients) {
      try { client.res.end(); } catch {}
    }
    this.clients.clear();
  }
}

export const notify = new NotificationManager();
export default notify;
