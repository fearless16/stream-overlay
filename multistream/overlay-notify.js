'use strict';
// Tells the chat bridge (and through it the OBS overlay) which platform-neutral level to show.
// Keeps a socket open and re-sends the current level after every reconnect, so a bridge restart
// or an overlay refresh mid-stream cannot leave the Twitch/Kick feed carrying YouTube branding.
const WebSocket = require('ws');

const LEVELS = ['off', 'clean', 'strict'];

class OverlayNotifier {
  /** @param {{url?: string, retryMs?: number}} [opts] */
  constructor({ url, retryMs = 5000 } = {}) {
    this.url = url || `ws://127.0.0.1:${process.env.WS_PORT || 8765}`;
    this.retryMs = retryMs;
    this.level = 'off';
    this.ws = null;
    this._timer = null;
    this._closed = false;
  }

  static normalize(v) {
    const s = String(v == null ? '' : v).toLowerCase();
    if (s === '1' || s === 'true' || s === 'on') return 'clean';
    return LEVELS.includes(s) ? s : 'off';
  }

  /** Set the level now; it is re-sent on every (re)connect until changed. */
  setLevel(level) {
    this.level = OverlayNotifier.normalize(level);
    this._send();
    this._ensure();
  }

  _send() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'simulcast', level: this.level }));
      return true;
    }
    return false;
  }

  _ensure() {
    if (this._closed || this.ws || this._timer) return;
    let ws;
    try { ws = new WebSocket(this.url); } catch (_) { return this._retry(); }
    this.ws = ws;
    ws.on('open', () => this._send());
    ws.on('error', () => { /* 'close' follows */ });
    ws.on('close', () => { this.ws = null; this._retry(); });
  }

  _retry() {
    if (this._closed || this._timer) return;
    this._timer = setTimeout(() => { this._timer = null; this._ensure(); }, this.retryMs);
    this._timer.unref();
  }

  /** Resolves once the current level has reached the bridge (or after timeoutMs). */
  async whenSent(timeoutMs = 3000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN && this.ws.bufferedAmount === 0) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  }

  close() {
    this._closed = true;
    clearTimeout(this._timer);
    if (this.ws) { try { this.ws.close(); } catch (_) { /* already closed */ } }
  }
}

module.exports = OverlayNotifier;

// CLI: node multistream/overlay-notify.js clean|strict|off   (one-shot, for testing in OBS)
if (require.main === module) {
  require('dotenv').config();
  const n = new OverlayNotifier();
  n.setLevel(process.argv[2] || 'clean');
  n.whenSent(5000).then((ok) => {
    console.log(ok ? `[overlay] level -> ${n.level}` : `[overlay] could not reach ${n.url} (is the chat bridge running?)`);
    n.close();
    process.exit(ok ? 0 : 1);
  });
}
