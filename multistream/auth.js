'use strict';
// One-time OAuth login for Twitch and Kick (authorization code + PKCE on a localhost callback),
// plus silent token refresh. Tokens live in multistream/.tokens.json (git-ignored).
//
//   node multistream/auth.js twitch     authorize the Twitch app for channel:manage:broadcast
//   node multistream/auth.js kick       authorize the Kick app for channel:read/channel:write
//
// Twitch uses the device-code flow (no redirect URI to register: you type a short code on twitch.tv).
// Kick needs KICK_REDIRECT_URI registered on its developer console first, and Kick only accepts an
// HTTPS redirect, so the one-time callback is served over HTTPS with a self-signed localhost
// certificate (the browser warns once: Advanced -> continue to localhost).
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const TOKEN_FILE = process.env.MULTISTREAM_TOKEN_FILE || path.join(__dirname, '.tokens.json');
// The default is the redirect the Kick app was registered with for the earlier go-live tool.
const REDIRECT_URI = process.env.KICK_REDIRECT_URI || 'https://localhost:8793/simulcast/oauth';
const CERT_DIR = path.join(__dirname, '..', 'data');

const PROVIDERS = {
  twitch: {
    authorize: 'https://id.twitch.tv/oauth2/authorize',
    token: 'https://id.twitch.tv/oauth2/token',
    scopes: ['channel:manage:broadcast'],
    clientId: () => process.env.TWITCH_CLIENT_ID,
    clientSecret: () => process.env.TWITCH_CLIENT_SECRET,
    device: 'https://id.twitch.tv/oauth2/device',
    pkce: false,
  },
  kick: {
    authorize: 'https://id.kick.com/oauth/authorize',
    token: 'https://id.kick.com/oauth/token',
    scopes: ['channel:read', 'channel:write'],
    clientId: () => process.env.KICK_CLIENT_ID,
    clientSecret: () => process.env.KICK_CLIENT_SECRET,
    pkce: true,
  },
};

function readTokens() {
  try { return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')); } catch (_) { return {}; }
}

function saveTokens(provider, t) {
  const all = readTokens();
  all[provider] = {
    access_token: t.access_token,
    refresh_token: t.refresh_token || (all[provider] && all[provider].refresh_token),
    scope: t.scope,
    expires_at: Date.now() + (Number(t.expires_in) || 3600) * 1000,
  };
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(all, null, 2), { mode: 0o600 });
  return all[provider];
}

async function tokenRequest(provider, params) {
  const p = PROVIDERS[provider];
  const base = { client_id: p.clientId() };
  if (p.clientSecret()) base.client_secret = p.clientSecret();
  const body = new URLSearchParams({ ...base, ...params });
  const res = await fetch(p.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    const err = new Error(`${provider} token endpoint ${res.status}: ${JSON.stringify(json)}`);
    err.body = json;
    throw err;
  }
  return json;
}

/** A valid access token, refreshing silently when it is within 2 minutes of expiry. */
async function getAccessToken(provider) {
  const t = readTokens()[provider];
  if (!t) throw new Error(`Not authorized for ${provider}. Run: node multistream/auth.js ${provider}`);
  if (t.expires_at - Date.now() > 120000) return t.access_token;
  if (!t.refresh_token) throw new Error(`${provider} token expired and has no refresh token. Re-run: node multistream/auth.js ${provider}`);
  let fresh;
  try {
    fresh = await tokenRequest(provider, { grant_type: 'refresh_token', refresh_token: t.refresh_token });
  } catch (e) {
    // Twitch refresh tokens are single-use and lapse after 30 days idle; Kick's lifetime is undocumented.
    throw new Error(`${e.message}\nRefresh failed. Re-run: node multistream/auth.js ${provider}`);
  }
  return saveTokens(provider, fresh).access_token;
}

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function loginDevice(provider) {
  const p = PROVIDERS[provider];
  const res = await fetch(p.device, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: p.clientId(), scopes: p.scopes.join(' ') }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.device_code) throw new Error(`${provider} device endpoint ${res.status}: ${JSON.stringify(d)}`);
  console.log(`\nOpen ${d.verification_uri} in your browser, log in as the channel owner and approve.\n(code: ${d.user_code})\n`);
  const deadline = Date.now() + (Number(d.expires_in) || 1800) * 1000;
  const wait = (Number(d.interval) || 5) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, wait));
    try {
      const t = await tokenRequest(provider, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: d.device_code,
        scopes: p.scopes.join(' '),
      });
      saveTokens(provider, t);
      console.log(`[auth] ${provider} authorized. Scopes: ${[].concat(t.scope || p.scopes).join(' ')}`);
      return;
    } catch (e) {
      const msg = JSON.stringify(e.body || {});
      if (!/authorization_pending|slow_down/i.test(msg)) throw e;
    }
  }
  throw new Error('Device code expired before it was approved');
}

/** Self-signed localhost certificate for the HTTPS callback, made once with OpenSSL (Git for Windows ships it). */
function localCert() {
  const key = path.join(CERT_DIR, 'oauth-localhost.key');
  const cert = path.join(CERT_DIR, 'oauth-localhost.crt');
  if (!fs.existsSync(key) || !fs.existsSync(cert)) {
    fs.mkdirSync(CERT_DIR, { recursive: true });
    const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '3650',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'];
    const git = process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Git') : '';
    const candidates = ['openssl', path.join(git, 'usr', 'bin', 'openssl.exe'), path.join(git, 'mingw64', 'bin', 'openssl.exe')];
    const made = candidates.some((exe) => {
      try { execFileSync(exe, args, { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } }); return true; } catch (_) { return false; }
    });
    if (!made) throw new Error('Cannot create the localhost HTTPS certificate. Install OpenSSL (Git for Windows ships it) and retry.');
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

async function login(provider) {
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown provider "${provider}" (twitch | kick)`);
  if (!p.clientId() || (!p.device && !p.clientSecret())) {
    throw new Error(`${provider.toUpperCase()}_CLIENT_ID${p.device ? '' : ' / ' + provider.toUpperCase() + '_CLIENT_SECRET'} missing in .env`);
  }
  if (p.device) return loginDevice(provider);
  const state = b64url(crypto.randomBytes(16));
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());

  const q = new URLSearchParams({
    client_id: p.clientId(),
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: p.scopes.join(' '),
    state,
  });
  if (p.pkce) { q.set('code_challenge', challenge); q.set('code_challenge_method', 'S256'); }
  const authUrl = `${p.authorize}?${q}`;

  const redirect = new URL(REDIRECT_URI);
  const tls = redirect.protocol === 'https:' ? localCert() : null;
  const code = await new Promise((resolve, reject) => {
    const handle = (req, res) => {
      const u = new URL(req.url, REDIRECT_URI);
      if (u.pathname !== redirect.pathname) { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain' });
      res.end(ok ? `${provider} authorized. You can close this tab.` : 'Authorization failed or state mismatch.');
      server.close();
      ok ? resolve(u.searchParams.get('code')) : reject(new Error(u.searchParams.get('error_description') || u.searchParams.get('error') || 'state mismatch / no code'));
    };
    const server = tls ? https.createServer(tls, handle) : http.createServer(handle);
    server.on('error', reject);
    server.listen(Number(redirect.port) || (tls ? 443 : 80), '127.0.0.1', () => {
      console.log(`\nOpen this URL in your browser and approve access (redirect must be registered as ${REDIRECT_URI}):\n\n${authUrl}\n`);
      if (tls) console.log('The browser warns about the self-signed localhost certificate once: choose Advanced -> continue to localhost.\n');
    });
    setTimeout(() => { server.close(); reject(new Error('Timed out waiting for authorization (5 min)')); }, 300000).unref();
  });

  const params = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI };
  if (p.pkce) params.code_verifier = verifier;
  const t = await tokenRequest(provider, params);
  saveTokens(provider, t);
  console.log(`[auth] ${provider} authorized. Scopes: ${t.scope || p.scopes.join(' ')}`);
}

module.exports = { getAccessToken, readTokens, login, REDIRECT_URI };

if (require.main === module) {
  login(process.argv[2]).catch((e) => { console.error('[auth] FAILED:', e.message); process.exit(1); });
}
