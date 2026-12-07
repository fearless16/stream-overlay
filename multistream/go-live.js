'use strict';
// One-command go-live / stop for master's relay stack.
//
//   node multistream/go-live.js            preflight, start OBS if needed, start the relay feed
//                                          (OBS recording -> rtmp://127.0.0.1/live/obs) and the
//                                          YouTube stream, then wait until Twitch/Kick are receiving it
//   node multistream/go-live.js --check    preflight only; changes nothing
//   node multistream/go-live.js --stop     stop the relay feed (relays end, overlay returns to normal),
//                                          then stop the YouTube stream
//
//   --no-youtube    leave OBS Start/Stop Streaming (YouTube) alone; only the Twitch/Kick feed
//   --no-launch     never start OBS; fail if it is not already running
//
// The relay itself is `npm run multistream` (multistream/index.js); it reports its state in
// out/relay-status.json, which this script reads.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');

const OUT_DIR = process.env.MULTISTREAM_OUT_DIR || path.join(__dirname, 'out');
const STATUS_FILE = path.join(OUT_DIR, 'relay-status.json');
const RELAY_PORT = 1935;
const FEED_PATH = '/live/obs';
const OBS_URL = process.env.OBS_WS_URL || 'ws://127.0.0.1:4455';
const OBS_EXE = process.env.OBS_PATH || 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe';
/** A status file older than this means the relay process is not running. */
const STATUS_STALE_MS = 10e3;
/** A platform counts as sending only while its ffmpeg stats are this fresh. */
const STATS_FRESH_MS = 10e3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── small probes ───────────────────────────────────────────────────────────

function hasCommand(cmd) {
  try {
    execFileSync(cmd, ['-version'], { stdio: 'ignore', timeout: 10e3, windowsHide: true });
    return true;
  } catch (_) {
    return false;
  }
}

function portOpen(port, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

async function waitFor(check, { timeoutMs, everyMs = 1000 }) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(everyMs);
  }
}

function obsRunning() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq obs64.exe', '/NH'], { encoding: 'utf8', windowsHide: true });
    return /obs64\.exe/i.test(out);
  } catch (_) {
    return false;
  }
}

function obsPassword() {
  const cfg = path.join(process.env.APPDATA || '', 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json');
  if (process.env.OBS_WS_PASSWORD) return process.env.OBS_WS_PASSWORD;
  try {
    const c = JSON.parse(fs.readFileSync(cfg, 'utf8'));
    return c.server_password || undefined;
  } catch (_) {
    return undefined;
  }
}

async function connectObs(timeoutMs = 4000) {
  const OBSWebSocket = require('obs-websocket-js').default;
  const obs = new OBSWebSocket();
  obs.on('error', () => {});
  try {
    await Promise.race([
      obs.connect(OBS_URL, obsPassword(), { rpcVersion: 1 }),
      sleep(timeoutMs).then(() => { throw new Error('timeout'); }),
    ]);
    return obs;
  } catch (_) {
    try { await obs.disconnect(); } catch (__) { /* never connected */ }
    return null;
  }
}

function launchObs() {
  if (!fs.existsSync(OBS_EXE)) throw new Error(`OBS not found at ${OBS_EXE} (set OBS_PATH in .env)`);
  // OBS must start in its own folder or it cannot find its data files.
  const child = spawn(OBS_EXE, ['--use-fake-ui-for-media-stream'], {
    cwd: path.dirname(OBS_EXE), detached: true, stdio: 'ignore', windowsHide: false,
  });
  child.unref();
}

// ─── relay status (written by multistream/index.js) ─────────────────────────

function readRelayStatus(file = STATUS_FILE, now = Date.now()) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!s || typeof s.at !== 'number' || now - s.at > STATUS_STALE_MS) return null;
    return s;
  } catch (_) {
    return null;
  }
}

/** True for a relay whose ffmpeg is up and reporting a bitrate right now. */
function platformSending(p, now = Date.now()) {
  return !!(p && p.running && p.stats && p.stats.bitrateK > 0 && now - p.stats.at < STATS_FRESH_MS);
}

/** Summarise relay state: 'sending' once the feed is in and every relay is sending. */
function relaySummary(status, now = Date.now()) {
  if (!status) return { state: 'down', sending: [], waiting: [] };
  const platforms = status.platforms || [];
  const sending = platforms.filter((p) => platformSending(p, now)).map((p) => p.name);
  const waiting = platforms.filter((p) => !platformSending(p, now)).map((p) => p.name);
  if (!status.feed) return { state: 'no-feed', sending, waiting };
  if (platforms.length && !waiting.length) return { state: 'sending', sending, waiting };
  return { state: 'starting', sending, waiting };
}

// ─── preflight ──────────────────────────────────────────────────────────────

/**
 * Each check is { name, level: 'ok'|'warn'|'fail', detail }. A 'fail' blocks going live.
 * deps lets tests replace every probe.
 */
async function preflight(deps = {}) {
  const d = {
    env: process.env,
    config: require('./config'),
    hasCommand,
    portOpen,
    readTokens: () => require('./auth').readTokens(),
    getAccessToken: (p) => require('./auth').getAccessToken(p),
    relayWaitMs: 30e3,
    ...deps,
  };
  const checks = [];
  const add = (name, level, detail) => checks.push({ name, level, detail });

  for (const cmd of ['ffmpeg', 'ffprobe']) {
    if (d.hasCommand(cmd)) add(cmd, 'ok', 'found');
    else add(cmd, 'fail', `${cmd} is not on PATH; the relay needs it`);
  }

  const P = d.config.PLATFORMS;
  const enabled = Object.entries(P).filter(([, c]) => c.enabled).map(([k]) => k.toLowerCase());
  if (!enabled.length) add('platforms', 'fail', 'no platform enabled: set ENABLE_TWITCH / ENABLE_KICK=true in .env');
  else add('platforms', 'ok', enabled.join(' + '));
  for (const name of enabled) {
    if (!P[name.toUpperCase()].key) add(`${name} key`, 'fail', `${name.toUpperCase()}_STREAM_KEY is empty in .env`);
  }

  // Title/tags sync: missing pieces only switch the sync off, the video still goes out.
  const syncOff = String(d.env.MULTISTREAM_SYNC || '').toLowerCase() === 'off';
  const syncTargets = enabled.filter((p) => p === 'twitch' || p === 'kick');
  if (syncOff) {
    add('title sync', 'ok', 'off (MULTISTREAM_SYNC=off)');
  } else if (syncTargets.length) {
    if (!d.env.YOUTUBE_API_KEY) add('youtube api', 'warn', 'YOUTUBE_API_KEY is empty: Twitch/Kick titles will not follow YouTube');
    if (syncTargets.includes('twitch') && !d.env.TWITCH_CLIENT_ID) add('twitch client id', 'warn', 'TWITCH_CLIENT_ID is empty: Twitch title sync will fail');
    let tokens = {};
    try { tokens = d.readTokens() || {}; } catch (_) { tokens = {}; }
    for (const p of syncTargets) {
      if (!tokens[p]) {
        add(`${p} login`, 'warn', `not signed in: run npm run multistream:auth:${p} for title/tag sync`);
        continue;
      }
      try {
        await d.getAccessToken(p);
        add(`${p} login`, 'ok', 'token valid');
      } catch (e) {
        add(`${p} login`, 'warn', `${e.message}: run npm run multistream:auth:${p}`);
      }
    }
  }

  const relayUp = await waitFor(() => d.portOpen(RELAY_PORT), { timeoutMs: d.relayWaitMs });
  if (relayUp) add('relay', 'ok', `listening on rtmp://127.0.0.1:${RELAY_PORT}${FEED_PATH}`);
  else add('relay', 'fail', `nothing on port ${RELAY_PORT}: start it with npm run multistream (start-system.bat, answer y)`);

  const wsPort = Number(d.env.WS_PORT) || 8765;
  if (await d.portOpen(wsPort)) add('chat bridge', 'ok', `port ${wsPort}`);
  else add('chat bridge', 'warn', `nothing on port ${wsPort}: the overlay cannot hide YouTube promotion on Twitch/Kick`);

  return checks;
}

/** OBS checks that need a live connection: output mode, feed URL. */
async function checkObsOutput(obs) {
  const get = async (cat, name) => (await obs.call('GetProfileParameter', { parameterCategory: cat, parameterName: name })).parameterValue;
  try {
    const mode = await get('Output', 'Mode');
    const type = await get('AdvOut', 'RecType');
    const url = await get('AdvOut', 'FFURL');
    const toFile = await get('AdvOut', 'FFOutputToFile');
    const problems = [];
    if (mode !== 'Advanced') problems.push(`Output mode is ${mode || 'Simple'}, needs Advanced`);
    if (type !== 'FFmpeg') problems.push('Recording type is not Custom Output (FFmpeg)');
    if (String(toFile).toLowerCase() === 'true') problems.push('Custom Output saves to a file instead of a URL');
    if (!url || !url.includes('127.0.0.1') || !url.includes(FEED_PATH)) problems.push(`Recording URL is "${url || ''}", needs rtmp://127.0.0.1:${RELAY_PORT}${FEED_PATH}`);
    if (problems.length) return { name: 'obs output', level: 'fail', detail: problems.join('; ') };
    return { name: 'obs output', level: 'ok', detail: url };
  } catch (e) {
    return { name: 'obs output', level: 'warn', detail: `could not read the OBS recording settings (${e.message})` };
  }
}

function printChecks(checks, log = console.log) {
  const mark = { ok: ' ok ', warn: 'WARN', fail: 'FAIL' };
  for (const c of checks) log(`  [${mark[c.level]}] ${c.name.padEnd(16)} ${c.detail}`);
}

// ─── platform live check (read-only APIs) ───────────────────────────────────

async function platformLive(p) {
  const { getAccessToken } = require('./auth');
  const token = await getAccessToken(p);
  const get = async (url, headers = {}) => {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, ...headers } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  if (p === 'twitch') {
    const h = { 'Client-Id': process.env.TWITCH_CLIENT_ID };
    const me = (await get('https://api.twitch.tv/helix/users', h)).data[0];
    return ((await get(`https://api.twitch.tv/helix/streams?user_id=${me.id}`, h)).data || []).length > 0;
  }
  if (p === 'kick') {
    const c = ((await get('https://api.kick.com/public/v1/channels')).data || [])[0] || {};
    return !!(c.stream && c.stream.is_live);
  }
  throw new Error(`no live check for ${p}`);
}

// ─── commands ───────────────────────────────────────────────────────────────

async function getObs({ launch, log }) {
  let obs = await connectObs();
  if (obs) return obs;
  if (!launch) return null;
  if (!obsRunning()) {
    log('[go-live] Starting OBS...');
    launchObs();
  } else {
    log('[go-live] OBS is running; waiting for its WebSocket server...');
  }
  obs = await waitFor(() => connectObs(), { timeoutMs: 60e3, everyMs: 2000 });
  if (obs) await sleep(2000); // let OBS finish loading its outputs before starting them
  return obs;
}

async function start(opts, log = console.log) {
  log('[go-live] Preflight');
  const checks = await preflight({ relayWaitMs: opts.check ? 2e3 : 30e3 });
  const obs = await getObs({ launch: !opts.check && opts.launch, log });
  if (obs) {
    checks.push({ name: 'obs', level: 'ok', detail: `connected (${OBS_URL})` });
    checks.push(await checkObsOutput(obs));
  } else {
    checks.push({
      name: 'obs',
      level: opts.check ? 'warn' : 'fail',
      detail: `no OBS WebSocket at ${OBS_URL}: open OBS and enable Tools -> WebSocket Server Settings`,
    });
  }
  printChecks(checks, log);
  const failed = checks.filter((c) => c.level === 'fail');
  if (opts.check || failed.length) {
    if (obs) await obs.disconnect();
    if (failed.length) log(`[go-live] ${failed.length} check(s) failed; nothing was started.`);
    else log('[go-live] Preflight passed. Nothing was started (--check).');
    return failed.length ? 1 : 0;
  }

  try {
    const rec = await obs.call('GetRecordStatus');
    if (rec.outputActive) log('[go-live] Relay feed already running.');
    else {
      await obs.call('StartRecord');
      log('[go-live] Relay feed started (OBS recording -> local relay).');
    }
    if (opts.youtube) {
      const st = await obs.call('GetStreamStatus');
      if (st.outputActive) log('[go-live] YouTube stream already running.');
      else {
        await obs.call('StartStream');
        log('[go-live] YouTube stream started (OBS Start Streaming).');
      }
    }
  } finally {
    await obs.disconnect().catch(() => {});
  }

  log('[go-live] Waiting for the Twitch/Kick relays to send video...');
  let last = '';
  const ok = await waitFor(() => {
    const sum = relaySummary(readRelayStatus());
    const line = `${sum.state}${sum.sending.length ? `, sending: ${sum.sending.join(', ')}` : ''}${sum.waiting.length ? `, waiting: ${sum.waiting.join(', ')}` : ''}`;
    if (line !== last) { log(`[go-live]   relay ${line}`); last = line; }
    return sum.state === 'sending';
  }, { timeoutMs: 90e3, everyMs: 2000 });
  if (!ok) {
    log('[go-live] FAILED: the relays did not start sending within 90 s. Check the "MultiStream Manager" window for ffmpeg errors.');
    return 1;
  }

  // The platforms take a little while to mark a channel live; this is a confirmation only.
  const targets = Object.entries(require('./config').PLATFORMS)
    .filter(([k, c]) => c.enabled && (k === 'TWITCH' || k === 'KICK')).map(([k]) => k.toLowerCase());
  const pending = new Set(targets);
  await waitFor(async () => {
    for (const p of [...pending]) {
      try {
        if (await platformLive(p)) { log(`[go-live]   ${p} reports LIVE`); pending.delete(p); }
      } catch (e) {
        log(`[go-live]   ${p}: cannot ask whether it is live (${e.message}); the relay is sending.`);
        pending.delete(p);
      }
    }
    return pending.size === 0;
  }, { timeoutMs: 60e3, everyMs: 10e3 });
  for (const p of pending) log(`[go-live]   ${p} does not report live yet; the relay is sending, give it a minute.`);
  log('[go-live] Live. Stop everything with stop-all.bat (or: npm run go-live -- --stop).');
  return 0;
}

async function stop(opts, log = console.log) {
  const obs = await connectObs();
  if (!obs) {
    log(`[go-live] No OBS WebSocket at ${OBS_URL}; nothing to stop in OBS.`);
    return readRelayStatus() && readRelayStatus().feed ? 1 : 0;
  }
  try {
    const rec = await obs.call('GetRecordStatus');
    if (rec.outputActive) {
      await obs.call('StopRecord');
      log('[go-live] Relay feed stopped; Twitch/Kick relays are closing.');
    } else log('[go-live] Relay feed was not running.');

    if (opts.youtube) {
      const st = await obs.call('GetStreamStatus');
      if (st.outputActive) {
        await obs.call('StopStream');
        log('[go-live] YouTube stream stopped (OBS Stop Streaming).');
      } else log('[go-live] YouTube stream was not running.');
    }

    // The relay hub keeps a dropped feed open for 30 s in case OBS reconnects, so the relays
    // (and the overlay's return to normal) follow about half a minute later.
    log('[go-live] Waiting for the relays to close (about 30 s)...');
    const closed = await waitFor(() => {
      const s = readRelayStatus();
      return !s || (!s.feed && !(s.platforms || []).some((p) => p.running));
    }, { timeoutMs: 45e3, everyMs: 1000 });
    if (closed) log('[go-live] Relays closed; overlay is back to normal.');
    else log('[go-live] WARNING: the relays still report running after 45 s. Check the "MultiStream Manager" window.');
    return closed ? 0 : 1;
  } finally {
    await obs.disconnect().catch(() => {});
  }
}

function parseArgs(argv) {
  const has = (f) => argv.includes(f);
  return {
    stop: has('--stop'),
    check: has('--check') || has('--dry-run'),
    youtube: !has('--no-youtube'),
    launch: !has('--no-launch'),
  };
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  (opts.stop ? stop(opts) : start(opts))
    .then((code) => process.exit(code))
    .catch((e) => { console.error('[go-live] ERROR:', e.message); process.exit(1); });
}

module.exports = {
  preflight, checkObsOutput, readRelayStatus, relaySummary, platformSending, parseArgs, STATUS_FILE,
};
