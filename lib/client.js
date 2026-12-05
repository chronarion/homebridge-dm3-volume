'use strict';

/** Minimal client for the dm3-controller volume HTTP API (see its VOLUME_API.md). */
class VolumeApiClient {
  constructor(host, port, timeoutMs = 3000) {
    this.base = `http://${host}:${port}`;
    this.timeoutMs = timeoutMs;
  }

  async _request(method, path, body) {
    const res = await fetch(this.base + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      // non-JSON body; fall through with null
    }
    if (!res.ok) {
      const msg = (json && json.error) || `HTTP ${res.status}`;
      const err = new Error(`${method} ${path}: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  /** Read-only snapshot: {percent, level_db, muted, connected, safety_limit_percent, ...} */
  getVolume() {
    return this._request('GET', '/volume');
  }

  setPercent(percent) {
    return this._request('POST', '/volume', { percent });
  }

  mute() {
    return this._request('POST', '/mute');
  }

  unmute() {
    return this._request('POST', '/unmute');
  }
}

module.exports = { VolumeApiClient };
