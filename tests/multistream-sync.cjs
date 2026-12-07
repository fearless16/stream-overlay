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
process.env.MULTISTREAM_OUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-out-'));
process.env.TWITCH_CLIENT_ID = 'cid';
process.env.STREAM_LANGUAGE = 'hi';
test.after(() => {
  fs.rmSync(path.dirname(tokenFile), { recursive: true, force: true });
  fs.rmSync(process.env.MULTISTREAM_OUT_DIR, { recursive: true, force: true });
});
fs.writeFileSync(tokenFile, JSON.stringify({
  twitch: { access_token: 'tw-token', refresh_token: 'r', expires_at: Date.now() + 3600e3 },
  kick: { access_token: 'ki-token', refresh_token: 'r', expires_at: Date.now() + 3600e3 },
}));

const sync = require('../multistream/sync-metadata');
const Platform = require('../multistream/Platform');
// The modules load the real .env; keep the operator's own tag/title settings out of the assertions.
delete process.env.STREAM_TAGS;
delete process.env.STREAM_TITLE_SUFFIX;
delete process.env.VIDEO_ID;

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
        return { ok: status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)), json: async () => body };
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

test('tags: the match\'s YouTube SEO comes first, multi-word tags join, platform tags drop', () => {
  const p = sync.buildPayload({
    title: 'IND vs AUS LIVE #INDvsAUS #YouTubeLive',
    description: 'Full match commentary #T20WorldCup #Subscribe',
    tags: ['india vs australia', 'Mohammed Siraj', 'youtube live', 'yt', 'kick', 'twitch stream'],
  }, 'twitch');
  assert.deepEqual(p.tags.slice(0, 4), ['INDvsAUS', 'IndiaVsAustralia', 'MohammedSiraj', 'T20WorldCup']);
  assert.ok(!p.tags.some((t) => /youtube|twitch|^kick$|^yt$|subscribe/i.test(t)), p.tags.join());
  assert.ok(p.tags.includes('Cricket'), 'base tags still fill the rest');
  assert.ok(p.tags.length <= 10);
});

test('a long "A vs B" tag becomes one tag per team', () => {
  const p = sync.buildPayload({ title: 'x', tags: ['dubai capitals vs desert vipers', 'dc vs dv live'] }, 'twitch');
  assert.deepEqual(p.tags.slice(0, 3), ['DubaiCapitals', 'DesertVipers', 'DcVsDvLive']);
});

test('base tags keep a few slots even when YouTube has many tags', () => {
  const many = Array.from({ length: 20 }, (_, i) => `player${i}`);
  const p = sync.buildPayload({ title: 'x', tags: many }, 'kick');
  assert.equal(p.tags.length, 10);
  assert.deepEqual(p.tags.slice(7), ['Cricket', 'IndianCricket', 'Hindi']);
});

test('language: STREAM_LANGUAGE wins, else the YouTube video language', () => {
  const saved = process.env.STREAM_LANGUAGE;
  try {
    assert.equal(sync.buildPayload({ title: 'x', tags: [], language: 'en' }, 'twitch').language, 'hi');
    delete process.env.STREAM_LANGUAGE;
    assert.equal(sync.buildPayload({ title: 'x', tags: [], language: 'en' }, 'twitch').language, 'en');
    assert.equal(sync.buildPayload({ title: 'x', tags: [] }, 'twitch').language, null);
  } finally { process.env.STREAM_LANGUAGE = saved; }
  const yt = require('../multistream/youtube');
  assert.equal(yt.platformLanguage('en-IN'), 'en');
  assert.equal(yt.platformLanguage('zxx'), null);
});

const ytVideo = (id, title, live = 'live') => [200, { items: [{ id, snippet: { title, description: '', tags: ['india vs sl'], defaultAudioLanguage: 'hi', liveBroadcastContent: live, thumbnails: {} } }] }];
const twitchRoutes = [
  [/^GET https:\/\/api\.twitch\.tv\/helix\/users/, [200, { data: [{ id: '42', login: 'chan' }] }]],
  [/search\/categories/, [200, { data: [{ id: '99', name: 'Cricket' }] }]],
  [/^PATCH .*helix\/channels/, [204]],
];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('auto sync: patches once, re-patches only when the YouTube title changes', async () => {
  process.env.YOUTUBE_API_KEY = 'k';
  process.env.VIDEO_ID = 'vid1';
  let title = 'IND vs SL LIVE';
  const calls = [];
  mockFetch([[/googleapis.*videos/, null], ...twitchRoutes], calls);
  const routed = global.fetch;
  global.fetch = async (url, init) => (/googleapis.*videos/.test(url)
    ? { ok: true, status: 200, json: async () => ytVideo('vid1', title)[1] }
    : routed(url, init));
  const quiet = { log() {}, warn() {}, error() {} };
  const stop = sync.startAutoSync({ platforms: ['twitch'], everyMs: 30, findMs: 30, log: quiet });
  try {
    await wait(100);
    let patches = calls.filter((c) => c.method === 'PATCH');
    assert.equal(patches.length, 1, 'unchanged meta is not re-sent');
    assert.equal(patches[0].body.title, 'IND vs SL LIVE');
    assert.equal(patches[0].body.broadcaster_language, 'hi');
    assert.ok(patches[0].body.tags.includes('IndiaVsSl'));
    title = 'IND vs SL LIVE | 2nd Innings';
    await wait(100);
    patches = calls.filter((c) => c.method === 'PATCH');
    assert.equal(patches.length, 2);
    assert.equal(patches[1].body.title, 'IND vs SL LIVE | 2nd Innings');
  } finally { stop(); delete process.env.VIDEO_ID; }
});

test('auto sync: an ended VIDEO_ID is never mirrored; the live search finds the real one', async () => {
  process.env.YOUTUBE_API_KEY = 'k';
  process.env.VIDEO_ID = 'old';
  const calls = [];
  mockFetch([
    [/googleapis.*videos\?.*id=old/, ytVideo('old', 'Last week match', 'none')],
    [/googleapis.*search\?/, [200, { items: [{ id: { videoId: 'new' } }] }]],
    [/googleapis.*videos\?.*id=new/, ytVideo('new', 'Today match')],
    ...twitchRoutes,
  ], calls);
  const stop = sync.startAutoSync({ platforms: ['twitch'], everyMs: 1000, findMs: 1000, log: { log() {}, warn() {}, error() {} } });
  try {
    await wait(80);
    const patches = calls.filter((c) => c.method === 'PATCH');
    assert.equal(patches.length, 1);
    assert.equal(patches[0].body.title, 'Today match');
  } finally { stop(); delete process.env.VIDEO_ID; }
});

test('auto sync: nothing is sent while no YouTube video is live', async () => {
  process.env.YOUTUBE_API_KEY = 'k';
  const calls = [];
  mockFetch([[/googleapis.*search\?/, [200, { items: [] }]], ...twitchRoutes], calls);
  const stop = sync.startAutoSync({ platforms: ['twitch'], everyMs: 20, findMs: 20, maxSearches: 2, log: { log() {}, warn() {}, error() {} } });
  try {
    await wait(120);
    assert.ok(!calls.some((c) => c.method === 'PATCH'));
    assert.equal(calls.filter((c) => /search\?/.test(c.url)).length, 2, 'live search is capped (100 quota units each)');
  } finally { stop(); }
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
