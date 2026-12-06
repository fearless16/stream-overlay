'use strict';
// Mocked-API tests for the Twitch/Kick metadata sync and the relay's copy-vs-transcode decision.
// Run: node --test tests/multistream-sync.cjs   (no network, no real tokens)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ms-tok-')), 'tokens.json');
process.env.MULTISTREAM_TOKEN_FILE = tokenFile;
process.env.TWITCH_CLIENT_ID = 'cid';
process.env.STREAM_LANGUAGE = 'hi';
fs.writeFileSync(tokenFile, JSON.stringify({
  twitch: { access_token: 'tw-token', refresh_token: 'r', expires_at: Date.now() + 3600e3 },
  kick: { access_token: 'ki-token', refresh_token: 'r', expires_at: Date.now() + 3600e3 },
}));

const sync = require('../multistream/sync-metadata');
const Platform = require('../multistream/Platform');

const meta = {
  title: "India vs SL T20 LIVE | Subscribe on YouTube",
  tags: ['siraj', 'two words', 'sanju-samson', 'x'.repeat(30)],
  live: 'live',
};

function mockFetch(routes, calls) {
  global.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url: String(url), headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    for (const [re, reply] of routes) {
      if (re.test(`${method} ${url}`)) {
        const [status, body] = reply;
        return { ok: status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) };
      }
    }
    return { ok: false, status: 404, text: async () => 'unrouted ' + url };
  };
}

test('title is scrubbed of platform promotion and fits limits', () => {
  assert.equal(sync.scrubTitle(meta.title), 'India vs SL T20 LIVE');
  const p = sync.buildPayload(meta, 'twitch');
  assert.equal(p.title, 'India vs SL T20 LIVE');
  assert.ok(p.title.length <= 140);
  assert.ok(sync.fitTitle('word '.repeat(60), 140).length <= 140);
});

test('tags: <=10, <=25 chars, no spaces/special chars, unique', () => {
  const p = sync.buildPayload(meta, 'twitch');
  assert.ok(p.tags.length <= 10);
  for (const t of p.tags) assert.match(t, /^[\p{L}\p{N}]{1,25}$/u);
  assert.equal(new Set(p.tags.map((t) => t.toLowerCase())).size, p.tags.length);
  assert.ok(p.tags.includes('sanjusamson'));
  assert.ok(!p.tags.some((t) => t.length > 25));
});

test('twitch adapter: exact category match, PATCH body and auth headers', async () => {
  const calls = [];
  mockFetch([
    [/^GET https:\/\/api\.twitch\.tv\/helix\/users/, [200, { data: [{ id: '42', login: 'chan' }] }]],
    [/^GET .*search\/categories\?query=Cricket/, [200, { data: [{ id: '1', name: 'Cricket Fever' }, { id: '99', name: 'Cricket' }] }]],
    [/^PATCH .*helix\/channels\?broadcaster_id=42/, [204]],
  ], calls);
  const r = await sync.adapters.twitch(sync.buildPayload(meta, 'twitch'), false);
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.equal(patch.headers.Authorization, 'Bearer tw-token');
  assert.equal(patch.headers['Client-Id'], 'cid');
  assert.equal(patch.body.game_id, '99');
  assert.equal(patch.body.title, 'India vs SL T20 LIVE');
  assert.equal(patch.body.broadcaster_language, 'hi');
  assert.equal(r.category, 'Cricket');
});

test('kick adapter: v2 category search by name, falls back to Sports, PATCH shape', async () => {
  const calls = [];
  mockFetch([
    [/^GET https:\/\/api\.kick\.com\/public\/v2\/categories\?.*name=Cricket/, [200, { data: [] }]],
    [/^GET https:\/\/api\.kick\.com\/public\/v2\/categories\?.*name=Sports/, [200, { data: [{ id: 15, name: 'Sports' }] }]],
    [/^PATCH https:\/\/api\.kick\.com\/public\/v1\/channels$/, [204]],
  ], calls);
  const r = await sync.adapters.kick(sync.buildPayload(meta, 'kick'), false);
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.equal(patch.headers.Authorization, 'Bearer ki-token');
  assert.deepEqual(Object.keys(patch.body).sort(), ['category_id', 'custom_tags', 'stream_title']);
  assert.equal(patch.body.category_id, 15);
  assert.equal(r.category, 'Sports');
  assert.ok(patch.body.custom_tags.length <= 10);
});

test('dry run sends no PATCH', async () => {
  const calls = [];
  mockFetch([
    [/users/, [200, { data: [{ id: '42', login: 'chan' }] }]],
    [/search\/categories/, [200, { data: [{ id: '99', name: 'Cricket' }] }]],
  ], calls);
  await sync.adapters.twitch(sync.buildPayload(meta, 'twitch'), true);
  assert.ok(!calls.some((c) => c.method === 'PATCH'));
});

test('missing category never guesses a fuzzy match', async () => {
  const cat = await sync.findCategory(['Cricket'], async () => [{ id: 1, name: 'Cricket Fever' }]);
  assert.equal(cat, null);
});

test('relay: copy only when the feed already fits, otherwise transcode', () => {
  const p = new Platform('T', { enabled: true, url: 'rtmp://x/app', key: 'k', maxHeight: 1080, maxBitrateK: 6000 }, 'rtmp://127.0.0.1/live/obs', { mode: 'auto' });
  assert.equal(p.shouldCopy({ codec: 'h264', height: 1080, fps: 60, bitrateK: 5800 }), true);
  assert.equal(p.shouldCopy({ codec: 'h264', height: 2160, fps: 60, bitrateK: 5800 }), false, '4K must be re-encoded');
  assert.equal(p.shouldCopy({ codec: 'h264', height: 1080, fps: 60, bitrateK: 8000 }), false, 'over bitrate cap');
  assert.equal(p.shouldCopy({ codec: 'hevc', height: 1080, fps: 60, bitrateK: 5000 }), false, 'HEVC unsupported');
  assert.equal(p.shouldCopy({ codec: 'h264', height: 1080, fps: 60, bitrateK: 0 }), false, 'unknown bitrate cannot be proven');
  assert.equal(p.shouldCopy(null), false);
});

test('relay: transcode args give 1080p cap, CBR and 2 s keyframes', () => {
  const p = new Platform('T', { enabled: true, url: 'rtmp://x/app', key: 'k', maxBitrateK: 6000 }, 'rtmp://127.0.0.1/live/obs', { mode: 'transcode', encoder: 'h264_amf', fps: 60 });
  const a = p.getFfmpegArgs().join(' ');
  assert.match(a, /min\(ih,1080\)/);
  assert.match(a, /-usage lowlatency_high_quality/);
  assert.match(a, /-rc cbr/);
  assert.match(a, /-g 120/);
  assert.match(a, /-b:v 6000k/);
  assert.match(a, /-f flv rtmp:\/\/x\/app\/k$/);
});
