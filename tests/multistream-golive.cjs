'use strict';
// go-live.js preflight / status logic and the relay's status file, with every probe faked.
// Run: node --test --test-force-exit tests/multistream-golive.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'golive-'));
process.env.MULTISTREAM_OUT_DIR = OUT;
test.after(() => fs.rmSync(OUT, { recursive: true, force: true }));
for (const k of ['ENABLE_TWITCH', 'ENABLE_KICK', 'ENABLE_INSTAGRAM']) process.env[k] = 'false';

const golive = require('../multistream/go-live');
const MultiStreamManager = require('../multistream/index');

const NOW = 1_000_000;
const sending = (name) => ({ name, running: true, stats: { bitrateK: 6000, at: NOW - 1000 } });

test('relaySummary: down, no feed, starting, sending', () => {
  assert.equal(golive.relaySummary(null, NOW).state, 'down');
  assert.equal(golive.relaySummary({ at: NOW, feed: false, platforms: [] }, NOW).state, 'no-feed');
  const half = golive.relaySummary({ at: NOW, feed: true, platforms: [sending('Twitch'), { name: 'Kick', running: true, stats: null }] }, NOW);
  assert.equal(half.state, 'starting');
  assert.deepEqual(half.sending, ['Twitch']);
  assert.deepEqual(half.waiting, ['Kick']);
  assert.equal(golive.relaySummary({ at: NOW, feed: true, platforms: [sending('Twitch'), sending('Kick')] }, NOW).state, 'sending');
});

test('a relay with stale ffmpeg stats or zero bitrate is not sending', () => {
  assert.equal(golive.platformSending({ running: true, stats: { bitrateK: 6000, at: NOW - 60e3 } }, NOW), false);
  assert.equal(golive.platformSending({ running: true, stats: { bitrateK: 0, at: NOW } }, NOW), false);
  assert.equal(golive.platformSending({ running: false, stats: { bitrateK: 6000, at: NOW } }, NOW), false);
});

test('readRelayStatus ignores a stale or missing file', () => {
  const f = path.join(OUT, 'probe.json');
  assert.equal(golive.readRelayStatus(f, NOW), null);
  fs.writeFileSync(f, JSON.stringify({ at: NOW - 60e3, feed: true, platforms: [] }));
  assert.equal(golive.readRelayStatus(f, NOW), null, 'a dead relay leaves an old file behind');
  fs.writeFileSync(f, JSON.stringify({ at: NOW - 1000, feed: true, platforms: [] }));
  assert.equal(golive.readRelayStatus(f, NOW).feed, true);
});

test('the relay writes the status file go-live reads, and removes it on stop', async () => {
  const m = new MultiStreamManager();
  m.feed = true;
  m.writeStatus();
  const s = golive.readRelayStatus(golive.STATUS_FILE);
  assert.ok(s, 'status file written to MULTISTREAM_OUT_DIR');
  assert.equal(s.feed, true);
  assert.equal(s.pid, process.pid);
  assert.deepEqual(s.platforms, []);
  m.overlay.whenSent = async () => true; // no chat bridge in tests
  await m.stopAll();
  assert.equal(fs.existsSync(golive.STATUS_FILE), false);
});

const platforms = (over = {}) => ({
  TWITCH: { enabled: true, key: 'tk' },
  KICK: { enabled: true, key: 'kk' },
  INSTAGRAM: { enabled: false },
  ...over,
});
const baseDeps = (over = {}) => ({
  env: { YOUTUBE_API_KEY: 'y', TWITCH_CLIENT_ID: 'c' },
  config: { PLATFORMS: platforms() },
  hasCommand: () => true,
  portOpen: async () => true,
  readTokens: () => ({ twitch: {}, kick: {} }),
  getAccessToken: async () => 'tok',
  relayWaitMs: 0,
  ...over,
});
const levels = (checks) => Object.fromEntries(checks.map((c) => [c.name, c.level]));

test('preflight passes when everything is in place', async () => {
  const checks = await golive.preflight(baseDeps());
  assert.deepEqual(checks.filter((c) => c.level !== 'ok'), []);
  assert.equal(levels(checks).platforms, 'ok');
});

test('preflight fails on missing ffmpeg, no relay, no platform or an empty stream key', async () => {
  let l = levels(await golive.preflight(baseDeps({ hasCommand: (c) => c !== 'ffmpeg', portOpen: async () => false })));
  assert.equal(l.ffmpeg, 'fail');
  assert.equal(l.relay, 'fail');
  assert.equal(l['chat bridge'], 'warn');

  l = levels(await golive.preflight(baseDeps({ config: { PLATFORMS: platforms({ TWITCH: { enabled: false }, KICK: { enabled: false } }) } })));
  assert.equal(l.platforms, 'fail');

  l = levels(await golive.preflight(baseDeps({ config: { PLATFORMS: platforms({ KICK: { enabled: true, key: '' } }) } })));
  assert.equal(l['kick key'], 'fail');
});

test('missing logins only warn: the video still goes out without title sync', async () => {
  const checks = await golive.preflight(baseDeps({
    env: {},
    readTokens: () => ({ twitch: {} }),
    getAccessToken: async () => { throw new Error('refresh failed'); },
  }));
  const l = levels(checks);
  assert.equal(l['kick login'], 'warn');
  assert.equal(l['twitch login'], 'warn');
  assert.equal(l['youtube api'], 'warn');
  assert.equal(l['twitch client id'], 'warn');
  assert.equal(checks.some((c) => c.level === 'fail'), false);
});

test('MULTISTREAM_SYNC=off skips the login checks', async () => {
  const checks = await golive.preflight(baseDeps({ env: { MULTISTREAM_SYNC: 'off' }, readTokens: () => ({}) }));
  assert.equal(levels(checks)['title sync'], 'ok');
  assert.equal(checks.some((c) => c.name.endsWith('login')), false);
});

const fakeObs = (params) => ({
  call: async (req, { parameterCategory, parameterName }) => {
    assert.equal(req, 'GetProfileParameter');
    const v = params[`${parameterCategory}.${parameterName}`];
    if (v instanceof Error) throw v;
    return { parameterValue: v };
  },
});
const goodObs = {
  'Output.Mode': 'Advanced', 'AdvOut.RecType': 'FFmpeg',
  'AdvOut.FFURL': 'rtmp://127.0.0.1:1935/live/obs', 'AdvOut.FFOutputToFile': 'false',
};

test('OBS output check: the feed must go to the local relay, not to a file', async () => {
  assert.equal((await golive.checkObsOutput(fakeObs(goodObs))).level, 'ok');
  const bad = await golive.checkObsOutput(fakeObs({ ...goodObs, 'Output.Mode': 'Simple', 'AdvOut.FFOutputToFile': 'true' }));
  assert.equal(bad.level, 'fail');
  assert.match(bad.detail, /Advanced/);
  assert.match(bad.detail, /file/);
  assert.equal((await golive.checkObsOutput(fakeObs({ ...goodObs, 'AdvOut.FFURL': 'rtmp://live.twitch.tv/app' }))).level, 'fail');
  assert.equal((await golive.checkObsOutput(fakeObs({ ...goodObs, 'Output.Mode': new Error('no such parameter') }))).level, 'warn');
});

test('arguments', () => {
  assert.deepEqual(golive.parseArgs([]), { stop: false, check: false, youtube: true, launch: true });
  assert.deepEqual(golive.parseArgs(['--stop', '--no-youtube']), { stop: true, check: false, youtube: false, launch: true });
  assert.equal(golive.parseArgs(['--dry-run']).check, true);
  assert.equal(golive.parseArgs(['--no-launch']).launch, false);
});
