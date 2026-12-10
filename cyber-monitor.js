'use strict';
// Stream Check: a live page that shows whether you are really ready to stream.
// It asks OBS what it is hearing and seeing, so "mic OK" means sound is arriving
// and "camera OK" means a moving picture, not just that a driver is installed.
//   node cyber-monitor.js   ->   http://127.0.0.1:8769
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const fs = require('fs');
const os = require('os');
const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');
const { exec } = require('child_process');
const WebSocket = require('ws');
const { OBSWebSocket, EventSubscription } = require('obs-websocket-js/json');

const PORT = Number(process.env.STREAM_CHECK_PORT || 8769);
const OBS_PORT = Number(process.env.OBS_WS_PORT || 4455);
const CHAT_PORT = Number(process.env.WS_PORT || 8765);
const MIC_NAME = (process.env.DIAG_MIC_NAME || '').trim();
const LLM_API_URL = process.env.LLM_API_URL || 'http://127.0.0.1:8080/v1/chat/completions';
const BOT_STATUS_FILE = path.join(process.env.BOT_DATA_DIR || path.join(__dirname, 'youtube-bot'), 'bot-status.json');

const SOUND_DB = -45;        // louder than this counts as "hearing you" (room noise sits below)
const CLIP_DB = -1;
const QUIET_AFTER_MS = 10000;

// ── State ──────────────────────────────────────────────────────────────────
const obs = new OBSWebSocket();
let obsUp = false;
let obsError = '';
let stream = {};
const mics = new Map();
const cams = new Map();
const chat = { up: false, lastMessageAt: 0 };
const ai = { ok: null, ms: 0, error: '', checkedAt: 0 };
const net = { ok: null, ms: 0 };
let pc = {};

// ── OBS ────────────────────────────────────────────────────────────────────
function obsPassword() {
  if (process.env.OBS_WS_PASSWORD !== undefined) return process.env.OBS_WS_PASSWORD;
  try {
    const file = path.join(process.env.APPDATA, 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json');
    return JSON.parse(fs.readFileSync(file, 'utf8')).server_password || '';
  } catch (e) { return ''; }
}

async function connectObs() {
  try {
    await obs.connect(`ws://127.0.0.1:${OBS_PORT}`, obsPassword() || undefined, {
      rpcVersion: 1,
      eventSubscriptions: EventSubscription.All | EventSubscription.InputVolumeMeters,
    });
    obsUp = true;
    obsError = '';
    await refreshSources();
  } catch (e) {
    obsUp = false;
    obsError = /authentication/i.test(e.message) ? 'OBS refused the WebSocket password' : '';
    setTimeout(connectObs, 3000);
  }
}

obs.on('ConnectionClosed', () => {
  if (!obsUp) return;            // a failed connect already scheduled its own retry
  obsUp = false;
  mics.clear();
  cams.clear();
  stream = {};
  setTimeout(connectObs, 3000);
});

obs.on('InputVolumeMeters', ({ inputs }) => {
  const now = Date.now();
  for (const input of inputs) {
    const mic = mics.get(input.inputName);
    if (!mic) continue;
    // Each channel is [magnitude, peak, input peak]; peak is what goes to the stream
    const peak = Math.max(0, ...(input.inputLevelsMul || []).map(ch => ch[1]));
    const db = peak > 0 ? 20 * Math.log10(peak) : -100;
    mic.db = Math.max(db, mic.db - 3);   // fall back smoothly so the bar is readable
    if (db > SOUND_DB) mic.lastSoundAt = now;
    if (db > CLIP_DB) mic.clippedAt = now;
  }
});

const isMicKind = kind => /wasapi_input_capture|coreaudio_input|pulse_input|alsa_input/i.test(kind);
const isCameraKind = (kind, name) => /dshow_input|v4l2_input|av_capture|video_capture_device|ndi_source|iphone/i.test(kind)
  || (/\b(cam|camera|webcam)\b/i.test(name) && !/audio|browser|window|game/i.test(kind));

async function deviceName(inputName) {
  try {
    const { inputSettings } = await obs.call('GetInputSettings', { inputName });
    const { propertyItems } = await obs.call('GetInputPropertiesListPropertyItems', { inputName, propertyName: 'device_id' });
    const id = inputSettings.device_id || 'default';
    return propertyItems.find(p => p.itemValue === id)?.itemName || '';
  } catch (e) { return ''; }
}

// Is this source actually part of what viewers get right now?
async function isOnAir(sourceName) {
  try { return (await obs.call('GetSourceActive', { sourceName })).videoActive; } catch (e) { return false; }
}

let refreshing = false;
async function refreshSources() {
  if (!obsUp || refreshing) return;
  refreshing = true;
  try {
    const { inputs } = await obs.call('GetInputList');
    const present = new Set();
    for (const { inputName: name, inputKind: kind } of inputs) {
      if (isMicKind(kind)) {
        present.add(name);
        const mic = mics.get(name) || { name, db: -100, lastSoundAt: 0, clippedAt: 0, device: await deviceName(name) };
        mic.muted = (await obs.call('GetInputMute', { inputName: name })).inputMuted;
        mic.onAir = await isOnAir(name);
        mics.set(name, mic);
      } else if (isCameraKind(kind, name)) {
        present.add(name);
        const cam = cams.get(name) || { name, state: 'checking', same: 0, hash: '', shot: null, version: 0 };
        cam.onAir = await isOnAir(name);
        cams.set(name, cam);
      }
    }
    for (const map of [mics, cams]) for (const name of map.keys()) if (!present.has(name)) map.delete(name);
  } catch (e) { /* OBS busy or closing; next round */ }
  refreshing = false;
}

// Average brightness (0-255) of an 8-bit RGB/RGBA PNG, which is what OBS returns.
function pngBrightness(buf) {
  let pos = 8, width = 0, height = 0, channels = 0;
  const data = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[8] === 8 && body[12] === 0 ? { 2: 3, 6: 4 }[body[9]] : 0;
    }
    if (type === 'IDAT') data.push(body);
    pos += 12 + len;
  }
  if (!channels) return null;
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * channels;
  let prev = Buffer.alloc(stride), total = 0, count = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc_ = Math.abs(p - c);
        add = pa <= pb && pa <= pc_ ? a : pb <= pc_ ? b : c;
      }
      line[i] = (line[i] + add) & 255;
    }
    for (let x = 0; x < stride; x += channels * 4) {
      total += 0.299 * line[x] + 0.587 * line[x + 1] + 0.114 * line[x + 2];
      count++;
    }
    prev = line;
  }
  return count ? total / count : null;
}

let shooting = false;
async function checkCameras() {
  if (!obsUp || shooting) return;
  shooting = true;
  for (const cam of cams.values()) {
    if (!cam.onAir) { cam.state = 'hidden'; cam.shot = null; cam.same = 0; continue; }
    try {
      const { imageData } = await obs.call('GetSourceScreenshot', { sourceName: cam.name, imageFormat: 'png', imageWidth: 384 });
      const shot = Buffer.from(imageData.split(',')[1], 'base64');
      const hash = crypto.createHash('sha1').update(shot).digest('hex');
      // A real camera always has a little noise, so identical frames mean it is stuck
      cam.same = hash === cam.hash ? cam.same + 1 : 0;
      cam.hash = hash;
      cam.shot = shot;
      cam.version++;
      const light = pngBrightness(shot);
      cam.state = light !== null && light < 8 ? 'black' : cam.same >= 3 ? 'frozen' : 'live';
    } catch (e) {
      cam.state = 'nopicture';
      cam.shot = null;
    }
  }
  shooting = false;
}

let lastBytes = null;
async function checkStream() {
  if (!obsUp) return;
  try {
    const [stats, out, rec] = await Promise.all([
      obs.call('GetStats'),
      obs.call('GetStreamStatus'),
      obs.call('GetRecordStatus'),
    ]);
    const now = Date.now();
    let kbps = 0;
    if (out.outputActive && lastBytes && out.outputBytes >= lastBytes.bytes) {
      kbps = Math.round((out.outputBytes - lastBytes.bytes) * 8 / (now - lastBytes.at));
    }
    lastBytes = { bytes: out.outputBytes, at: now };
    const pct = (part, whole) => (whole ? (100 * part) / whole : 0);
    stream = {
      live: out.outputActive,
      reconnecting: out.outputReconnecting,
      recording: rec.outputActive,
      seconds: Math.round((out.outputDuration || 0) / 1000),
      kbps,
      dropped: pct(out.outputSkippedFrames, out.outputTotalFrames),
      lag: pct(stats.renderSkippedFrames, stats.renderTotalFrames),
      fps: Math.round(stats.activeFps),
      diskGb: stats.availableDiskSpace / 1024,
    };
  } catch (e) { /* next round */ }
}

// ── Chat bridge, AI model, bot, internet, PC ───────────────────────────────
function watchChat() {
  const ws = new WebSocket(`ws://127.0.0.1:${CHAT_PORT}`);
  ws.on('open', () => { chat.up = true; });
  ws.on('message', raw => {
    try {
      const m = JSON.parse(raw);
      if (m.type === 'youtube-chat' && !m.isHistory) chat.lastMessageAt = Date.now();
    } catch (e) {}
  });
  ws.on('error', () => {});
  ws.on('close', () => { chat.up = false; setTimeout(watchChat, 3000); });
}

// A real (tiny) generation: a server that is up but cannot answer must not show green.
async function checkAi() {
  const started = Date.now();
  try {
    const res = await fetch(LLM_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.LLM_MODEL || 'gemma-4-e2b',
        messages: [{ role: 'user', content: 'Say hi' }],
        max_tokens: 5,
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(res.status === 503 ? 'still loading' : `HTTP ${res.status}`);
    const data = await res.json();
    if (!data.choices?.length) throw new Error('empty answer');
    Object.assign(ai, { ok: true, ms: Date.now() - started, error: '' });
  } catch (e) {
    Object.assign(ai, { ok: false, error: e.cause?.code === 'ECONNREFUSED' ? 'not running' : e.message });
  }
  ai.checkedAt = Date.now();
  setTimeout(checkAi, ai.ok ? 60000 : 5000);
}

function readBot() {
  try {
    const bot = JSON.parse(fs.readFileSync(BOT_STATUS_FILE, 'utf8'));
    bot.running = Date.now() - bot.updatedAt < 20000;
    return bot;
  } catch (e) { return { running: false }; }
}

async function checkInternet() {
  const started = Date.now();
  try {
    await fetch('https://www.youtube.com/generate_204', { signal: AbortSignal.timeout(5000) });
    Object.assign(net, { ok: true, ms: Date.now() - started });
  } catch (e) { net.ok = false; }
}

let lastCpu = os.cpus();
function checkPc() {
  const now = os.cpus();
  let busy = 0, total = 0;
  now.forEach((cpu, i) => {
    for (const [mode, t] of Object.entries(cpu.times)) {
      const d = t - lastCpu[i].times[mode];
      total += d;
      if (mode !== 'idle') busy += d;
    }
  });
  lastCpu = now;
  let diskGb = null;
  try { const s = fs.statfsSync(__dirname); diskGb = (s.bavail * s.bsize) / 1e9; } catch (e) {}
  pc = {
    cpu: total ? Math.round((100 * busy) / total) : 0,
    ram: Math.round(100 * (1 - os.freemem() / os.totalmem())),
    ramFreeGb: os.freemem() / 1e9,
    diskGb,
  };
}

// ── Verdicts: plain-language result for each card ──────────────────────────
// level: 'ok' | 'warn' | 'bad'
const verdict = (level, title, hint = '') => ({ level, title, hint });
const obsClosed = () => verdict('bad', 'Cannot check: OBS is not connected',
  obsError || 'Open OBS. If it is open, turn on Tools → WebSocket Server Settings.');

function micVerdict(now) {
  if (!obsUp) return obsClosed();
  const all = [...mics.values()];
  if (!all.length) return verdict('bad', 'No microphone in OBS', 'Add an "Audio Input Capture" source.');
  const wanted = MIC_NAME ? all.filter(m => m.device.toLowerCase().includes(MIC_NAME.toLowerCase())) : [];
  const pool = wanted.length ? wanted : all;
  const label = wanted.length ? MIC_NAME : 'Your mic';
  const usable = pool.filter(m => m.onAir && !m.muted);
  if (!usable.length) {
    return pool.some(m => m.onAir)
      ? verdict('bad', `${label} is muted in OBS`, 'Unmute it in the Audio Mixer.')
      : verdict('bad', `${label} is not in the current scene`, 'Add the mic source to this scene.');
  }
  if (usable.some(m => now - m.clippedAt < 3000)) return verdict('warn', 'Too loud, the sound is distorting', 'Lower the gain on the mic or in OBS.');
  const heard = usable.some(m => now - m.lastSoundAt < QUIET_AFTER_MS);
  if (!heard) return verdict('warn', 'No sound coming in', 'Say something. If the bar stays flat, check the mic cable and its mute button.');
  if (MIC_NAME && !wanted.length) return verdict('warn', `Sound is coming in, but not from ${MIC_NAME}`, `No OBS source is set to the ${MIC_NAME}. Check the device in its properties.`);
  return verdict('ok', `${label} is picking up sound`);
}

function cameraVerdict() {
  if (!obsUp) return obsClosed();
  const all = [...cams.values()];
  if (!all.length) return verdict('warn', 'No camera source in OBS', 'Fine if you stream without a face cam.');
  const onAir = all.filter(c => c.onAir);
  if (!onAir.length) return verdict('warn', 'No camera in the current scene', 'Viewers cannot see you right now.');
  if (onAir.some(c => c.state === 'live')) return verdict('ok', 'Camera picture is live');
  if (onAir.some(c => c.state === 'checking')) return verdict('warn', 'Looking at the picture…');
  if (onAir.some(c => c.state === 'frozen')) return verdict('bad', 'Camera picture is frozen', 'Restart the camera app, or reconnect the phone.');
  if (onAir.some(c => c.state === 'black')) return verdict('bad', 'Camera picture is black', 'Check the phone is connected and the lens is not covered.');
  return verdict('bad', 'OBS is getting no picture', 'Start the camera app and check the device in OBS.');
}

function streamVerdict() {
  if (!obsUp) return obsClosed();
  if (stream.live === undefined) return verdict('warn', 'Reading OBS…');
  if (stream.reconnecting) return verdict('bad', 'Stream is reconnecting', 'Your upload connection dropped.');
  if (stream.live && stream.dropped > 5) return verdict('bad', `Dropping ${stream.dropped.toFixed(1)}% of frames`, 'Internet upload is too slow. Lower the bitrate.');
  if (stream.live && stream.dropped > 1) return verdict('warn', `Dropping some frames (${stream.dropped.toFixed(1)}%)`, 'Watch your upload speed.');
  if (stream.lag > 3) return verdict('warn', `OBS is struggling to draw (${stream.lag.toFixed(1)}% late)`, 'Close heavy apps or lower the resolution.');
  return verdict('ok', stream.live ? 'You are LIVE and the stream is healthy' : 'OBS is ready (not live yet)');
}

function chatVerdict(bot) {
  if (!chat.up) return verdict('bad', 'Chat server is not running', 'Run start-system.bat.');
  if (ai.ok === null) return verdict('warn', 'Testing the AI model…');
  if (!ai.ok) return verdict('bad', `AI model is ${ai.error}: viewers will get backup lines`, 'Run youtube-bot\\start-llm-server.bat.');
  if (!bot.running) return verdict('warn', 'Greeting bot is not running', 'Run start-system.bat.');
  if (!bot.canSend && !bot.dryRun) return verdict('warn', 'Bot cannot post in chat yet', 'Normal before you go live. If you are live, refresh YOUTUBE_COOKIES.');
  if (bot.last?.source === 'backup') return verdict('warn', 'Last greeting was a backup line', bot.last.reason);
  return verdict('ok', 'AI greetings are working');
}

function pcVerdict() {
  if (net.ok === false) return verdict('bad', 'No internet connection');
  if (pc.cpu > 90) return verdict('warn', 'CPU is almost full', 'Close apps you do not need.');
  if (pc.ram > 90) return verdict('warn', 'Memory is almost full', 'A big local AI model may be loaded. Unload it before streaming.');
  if (pc.diskGb !== null && pc.diskGb < 10) return verdict('warn', 'Disk space is low', 'Recordings may fail.');
  return verdict('ok', 'PC and internet look fine');
}

function snapshot() {
  const now = Date.now();
  const bot = readBot();
  const cards = {
    mic: micVerdict(now),
    camera: cameraVerdict(),
    stream: streamVerdict(),
    chat: chatVerdict(bot),
    pc: pcVerdict(),
  };
  const levels = Object.values(cards).map(c => c.level);
  const bad = levels.filter(l => l === 'bad').length;
  const warn = levels.filter(l => l === 'warn').length;
  const overall = bad ? verdict('bad', stream.live ? 'Something is broken on your live stream' : 'Not ready to go live', `${bad} to fix`)
    : warn ? verdict('warn', 'Almost ready', `${warn} to look at`)
    : verdict('ok', stream.live ? 'All good, you are live' : 'Ready to go live');
  return {
    now, overall, cards,
    mics: [...mics.values()].map(m => ({
      name: m.name, device: m.device, muted: m.muted, onAir: m.onAir,
      db: Math.round(m.db), heard: now - m.lastSoundAt < QUIET_AFTER_MS,
    })),
    cameras: [...cams.values()].map(c => ({ name: c.name, state: c.state, onAir: c.onAir, version: c.shot ? c.version : 0 })),
    stream, pc, net,
    ai: { ok: ai.ok, ms: ai.ms, error: ai.error },
    bot,
    chat: { up: chat.up, secondsAgo: chat.lastMessageAt ? Math.round((now - chat.lastMessageAt) / 1000) : null },
  };
}

// ── Web page ───────────────────────────────────────────────────────────────
const PAGE = path.join(__dirname, 'stream-check.html');

const server = http.createServer((req, res) => {
  // Only this PC: the page includes your camera picture
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || '')) { res.writeHead(403); return res.end(); }
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return fs.createReadStream(PAGE).pipe(res);
  }
  if (url.pathname === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(snapshot()));
  }
  if (url.pathname === '/camera') {
    const cam = cams.get(url.searchParams.get('name'));
    if (!cam?.shot) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    return res.end(cam.shot);
  }
  res.writeHead(404);
  res.end();
});

// ── Terminal: one line whenever a result changes ───────────────────────────
const TITLES = { mic: 'Microphone', camera: 'Camera', stream: 'OBS stream', chat: 'Chat bot', pc: 'PC' };
const MARK = { ok: '\x1b[32m✔\x1b[0m', warn: '\x1b[33m!\x1b[0m', bad: '\x1b[31m✘\x1b[0m' };
const printed = {};
const pending = {};
function printChanges() {
  const { cards } = snapshot();
  for (const [key, card] of Object.entries(cards)) {
    const line = `${card.level} ${card.title}`;
    // Print only once it has held for a moment, so a pause in speech is not news
    if (pending[key]?.line !== line) pending[key] = { line, since: Date.now() };
    if (printed[key] === line || Date.now() - pending[key].since < 3000) continue;
    printed[key] = line;
    console.log(`${new Date().toLocaleTimeString()}  ${MARK[card.level]} ${TITLES[key].padEnd(11)} ${card.title}`);
  }
}

function start() {
  const url = `http://127.0.0.1:${PORT}`;
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE' ? `Stream Check is already running at ${url}` : e.message);
    process.exit(1);
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`\n  STREAM CHECK  ->  ${url}\n  Keep this window open. Say something and look at your camera to test them.\n`);
    if (process.platform === 'win32' && process.env.STREAM_CHECK_NO_OPEN !== '1') exec(`start "" ${url}`);
    connectObs();
    watchChat();
    checkAi();
    checkInternet();
    checkPc();
    setInterval(refreshSources, 2000);
    setInterval(checkCameras, 2000);
    setInterval(checkStream, 2000);
    setInterval(checkPc, 2000);
    setInterval(checkInternet, 15000);
    setInterval(printChanges, 1000);
  });
}

if (require.main === module) start();
module.exports = { pngBrightness };
