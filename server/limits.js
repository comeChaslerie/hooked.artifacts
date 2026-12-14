/**
 * Protections against an authenticated account flooding the server: bounded request
 * bodies (size and concurrent reads per user) and a per-user request rate limit.
 */

export const DEFAULT_MAX_BODY_SIZE = 10 * 1024 * 1024;
export const DEFAULT_RATE_LIMIT = 300;
export const MAX_CONCURRENT_BODY_READS = 4;
const RATE_LIMIT_WINDOW_MS = 60_000;

class RequestBodyTooLargeError extends Error {
  constructor(maxBodySize) {
    super(`Request body exceeds ${maxBodySize} bytes`);
  }
}

/**
 * Reads the whole request body as UTF-8, rejecting with RequestBodyTooLargeError as soon as
 * Content-Length or the bytes actually received (chunked requests) exceed maxBodySize.
 * Past the limit, the rest of the body is no longer stored.
 */
function readBody(req, maxBodySize) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > maxBodySize) {
      reject(new RequestBodyTooLargeError(maxBodySize));
      return;
    }
    const chunks = [];
    let received = 0;
    const onData = (chunk) => {
      received += chunk.length;
      if (received > maxBodySize) {
        req.off('data', onData);
        req.off('end', onEnd);
        reject(new RequestBodyTooLargeError(maxBodySize));
        return;
      }
      chunks.push(chunk);
    };
    // Concatenating buffers, not strings, so a multi-byte character split across chunks stays intact.
    const onEnd = () => {
      try {
        resolve(Buffer.concat(chunks).toString('utf8'));
      } catch (err) {
        reject(err);
      }
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', reject);
  });
}

/**
 * Fixed-window counter per key (the username): at most `limit` requests per window.
 * A limit of 0 disables it. Expired windows are purged, at most once per window.
 */
export class RateLimiter {
  constructor({ limit = DEFAULT_RATE_LIMIT, windowMs = RATE_LIMIT_WINDOW_MS, now = Date.now } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.windows = new Map();
    this.nextPurgeAt = 0;
  }

  /**
   * Counts `count` requests for `key`. A refused call counts nothing.
   * @returns {{ allowed: true } | { allowed: false, retryAfterSeconds: number }}
   */
  consume(key, count = 1) {
    if (this.limit === 0) return { allowed: true };
    const now = this.now();
    this.purgeExpired(now);

    let window = this.windows.get(key);
    if (!window || now >= window.endsAt) {
      window = { endsAt: now + this.windowMs, count: 0 };
      this.windows.set(key, window);
    }
    if (window.count + count > this.limit) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((window.endsAt - now) / 1000)) };
    }
    window.count += count;
    return { allowed: true };
  }

  get size() {
    return this.windows.size;
  }

  purgeExpired(now) {
    if (now < this.nextPurgeAt) return;
    for (const [key, window] of this.windows) {
      if (now >= window.endsAt) this.windows.delete(key);
    }
    this.nextPurgeAt = now + this.windowMs;
  }
}

/**
 * Reads request bodies with two bounds per user: maxBodySize bytes each, and at most
 * MAX_CONCURRENT_BODY_READS bodies being received at once (so memory stays below
 * accounts × MAX_CONCURRENT_BODY_READS × maxBodySize).
 */
export class BodyReader {
  constructor({ maxBodySize = DEFAULT_MAX_BODY_SIZE } = {}) {
    this.maxBodySize = maxBodySize;
    this.reading = new Map(); // username → bodies being received
  }

  /** Returns the body, or null after answering (429, 413, or connection dropped). */
  async readOrRespond(req, res, username) {
    const count = this.reading.get(username) ?? 0;
    if (count >= MAX_CONCURRENT_BODY_READS) {
      sendTooManyRequests(res, 1);
      return null;
    }
    this.reading.set(username, count + 1);
    try {
      return await readBody(req, this.maxBodySize);
    } catch (err) {
      if (err instanceof RequestBodyTooLargeError) sendRequestBodyTooLarge(res, err);
      else res.destroy();
      return null;
    } finally {
      const left = this.reading.get(username) - 1;
      if (left === 0) this.reading.delete(username);
      else this.reading.set(username, left);
    }
  }
}

// Both refusals close the connection: otherwise Node keeps reading the rest of the body
// to reuse it, and a flood of refused requests inflates the server's memory.
function sendRequestBodyTooLarge(res, err) {
  res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
  res.end(JSON.stringify({ error: err.message }));
}

export function sendTooManyRequests(res, retryAfterSeconds) {
  res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(retryAfterSeconds), Connection: 'close' });
  res.end(JSON.stringify({ error: 'Too many requests' }));
}
