/**
 * Notification broadcast module
 */

export const NOTIFICATION_TYPES = {
  ARTIFACTS_COMMENT: 'artifacts/comment',
  ARTIFACTS_UPDATED: 'artifacts/updated'
};

export class NotificationManager {
  constructor() {
    this.clients = new Set();
  }

  addClient(res, req) {
    const client = { res, req, id: Date.now().toString() };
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

  broadcast(type, data) {
    const notification = { jsonrpc: '2.0', method: type, params: data };
    for (const client of this.clients) {
      this.sendToClient(client, notification);
    }
  }

  broadcastComment(slug, zone, comment) {
    this.broadcast(NOTIFICATION_TYPES.ARTIFACTS_COMMENT, {
      slug, zone, comment, timestamp: new Date().toISOString()
    });
  }

  broadcastUpdated(slug) {
    this.broadcast(NOTIFICATION_TYPES.ARTIFACTS_UPDATED, {
      slug, timestamp: new Date().toISOString()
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
