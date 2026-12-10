require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const { createGreeter } = require('./greeter.js');

// BOT_DATA_DIR and BOT_DRY_RUN let a test run without touching real data or posting to YouTube.
const DATA_DIR = process.env.BOT_DATA_DIR || __dirname;
const DRY_RUN = process.env.BOT_DRY_RUN === '1';
const GLOBAL_USERS_FILE = path.join(DATA_DIR, 'global-users.json');
const SESSION_USERS_FILE = path.join(DATA_DIR, 'session-users.json');
const RECENT_FILE = path.join(DATA_DIR, 'recent-greetings.json');
const STATUS_FILE = path.join(DATA_DIR, 'bot-status.json');
const GREETINGS_FILE = path.join(__dirname, 'greetings.json');
// The host's own channel: never greet ourselves
const OWN_CHANNEL_ID = (process.env.CHANNEL_ID || 'UCQtCMKPc41MHd7hujVuGm5g').trim();

const LLM_API_URL = process.env.LLM_API_URL || 'http://127.0.0.1:8080/v1/chat/completions';
const LLM_MODEL = process.env.LLM_MODEL || 'gemma-4-e2b';

// --- State and Config ---
const botStartTime = Date.now();
const LATE_THRESHOLD_MS = 30 * 60 * 1000; // 30 mins
let globalUsers = [];
let sessionUsers = new Set();
let greetingsConfig = {};
let recentGreetings = [];

// Clear session users on startup (per-stream tracking)
fs.writeFileSync(SESSION_USERS_FILE, '[]');

try { globalUsers = JSON.parse(fs.readFileSync(GLOBAL_USERS_FILE, 'utf8')); } catch (e) {}
try { greetingsConfig = JSON.parse(fs.readFileSync(GREETINGS_FILE, 'utf8')); } catch (e) { console.error('[BOT] greetings.json is broken:', e.message); }
try { recentGreetings = JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8')); } catch (e) {}

// Remembered across streams, so tonight does not repeat last night's lines
const greeter = createGreeter({ apiUrl: LLM_API_URL, model: LLM_MODEL, config: greetingsConfig, history: recentGreetings });

function saveGlobalUsers() { fs.writeFileSync(GLOBAL_USERS_FILE, JSON.stringify(globalUsers, null, 2)); }
function saveSessionUsers() { fs.writeFileSync(SESSION_USERS_FILE, JSON.stringify([...sessionUsers], null, 2)); }

const crypto = require('crypto');
function generateAuthHeader(cookiesStr, origin) {
  const match = cookiesStr.match(/SAPISID=([^;]+)/);
  if (!match) return null;
  const time = Math.floor(Date.now() / 1000);
  const sha1 = crypto.createHash('sha1').update(`${time} ${match[1]} ${origin}`).digest('hex');
  return `SAPISIDHASH ${time}_${sha1}`;
}

// --- InnerTube Sender (Option 2) ---
const VIDEO_ID = process.env.VIDEO_ID;
let authCookies = process.env.YOUTUBE_COOKIES || '';
if (authCookies.trim().startsWith('[')) {
  try {
    const arr = JSON.parse(authCookies);
    authCookies = arr.map(c => `${c.name}=${c.value}`).join('; ');
  } catch (e) {
    console.error('[BOT] Failed to parse YOUTUBE_COOKIES JSON payload');
  }
} else if (!authCookies && process.env.COOKIES_FILE && fs.existsSync(process.env.COOKIES_FILE)) {
  try {
    const raw = fs.readFileSync(process.env.COOKIES_FILE, 'utf8');
    authCookies = raw.split('\n')
      .filter(l => l && !l.startsWith('#') && !l.startsWith('Http') && l.includes('\t'))
      .map(l => l.split('\t'))
      .filter(parts => parts.length >= 7)
      .map(parts => `${parts[5]}=${parts[6]}`)
      .join('; ');
    if (!authCookies) authCookies = raw.trim();
  } catch (e) {}
}

const FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Origin': 'https://www.youtube.com',
  'Referer': `https://www.youtube.com/live_chat?v=${VIDEO_ID}`,
  ...(authCookies ? { 'Cookie': authCookies } : {})
};

let innertubeApiKey = null;
let innertubeContext = null;
let sendMessageParams = null; // The critical token needed to POST a message

async function initInnerTubeSender() {
  if (!authCookies) {
    console.warn('[BOT] No YOUTUBE_COOKIES found. Bot cannot send messages to YouTube! Only OBS Alerts will work.');
    return;
  }
  try {
    const url = `https://www.youtube.com/live_chat?v=${VIDEO_ID}`;
    const res = await fetch(url, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('Live chat fetch failed');
    const html = await res.text();

    const keyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
    const ctxMatch = html.match(/"INNERTUBE_CONTEXT"\s*:\s*({[\s\S]+?}),\s*"INNERTUBE_/);
    if (keyMatch && ctxMatch) {
      innertubeApiKey = keyMatch[1];
      innertubeContext = JSON.parse(ctxMatch[1]);
    }

    const initialDataMatch = html.match(/(?:var\s+)?(?:window\[")?ytInitialData(?:"\])?\s*=\s*({[\s\S]+?});\s*(?:\n|<)/);
    if (initialDataMatch) {
      const data = JSON.parse(initialDataMatch[1]);
      // Dive into the data struct to find the send_message params
      try {
        const renderers = [
          data?.contents?.liveChatRenderer,
          data?.contents?.twoColumnWatchNextResults?.conversationBar?.liveChatRenderer,
        ];
        const renderer = renderers.find(r => r?.actionPanel);
        const actionPanel = renderer?.actionPanel;
        const inputRenderer = actionPanel?.liveChatMessageInputRenderer || 
                              actionPanel?.liveChatParticipantInputRenderer || 
                              actionPanel?.liveChatActionPanelRenderer?.panelToShow?.liveChatParticipantInputRenderer ||
                              actionPanel?.liveChatActionPanelRenderer?.panelToShow?.item?.liveChatParticipantInputRenderer ||
                              actionPanel?.liveChatActionPanelRenderer?.panelToShow?.liveChatMessageInputRenderer;
        
        sendMessageParams = inputRenderer?.sendButton?.buttonRenderer?.serviceEndpoint?.sendLiveChatMessageEndpoint?.params;
      } catch (e) {
        console.warn('[BOT] Could not find sendMessageParams in initial data.');
      }
    }

    if (innertubeApiKey && sendMessageParams) {
      console.log('[BOT] InnerTube Sender initialized successfully. Bot is LIVE and can chat!');
    } else {
      console.warn('[BOT] Failed to initialize InnerTube Sender. Bot cannot chat. (Check cookies or stream status)');
    }
  } catch (err) {
    console.error('[BOT] InnerTube Initialization Error:', err.message);
  }
}

const canSend = () => Boolean(innertubeApiKey && innertubeContext && sendMessageParams);
let lastSenderRetry = 0;

async function sendYouTubeMessage(text) {
  console.log(`[BOT REPLIES] -> ${text}`);
  if (DRY_RUN) return;
  // The bot is often started before the stream is live, so try to set up again
  if (!canSend() && authCookies && Date.now() - lastSenderRetry > 30000) {
    lastSenderRetry = Date.now();
    await initInnerTubeSender();
  }
  if (!canSend()) {
    console.warn('[BOT] Cannot send: InnerTube config missing. (Waiting for cookies/stream)');
    return;
  }

  try {
    const url = `https://www.youtube.com/youtubei/v1/live_chat/send_message?key=${innertubeApiKey}`;
    const payload = {
      context: innertubeContext,
      richMessage: {
        textSegments: [{ text: text }]
      },
      params: sendMessageParams,
      clientMessageId: Date.now().toString() + Math.floor(Math.random() * 1000).toString()
    };

    const reqHeaders = { ...FETCH_HEADERS, 'Content-Type': 'application/json' };
    const authHeader = generateAuthHeader(authCookies, 'https://www.youtube.com');
    if (authHeader) reqHeaders['Authorization'] = authHeader;

    const res = await fetch(url, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (data.error) {
      console.error('[BOT] YouTube send error:', data.error);
    } else {
      console.log('[BOT] Message successfully sent to YouTube!');
    }
  } catch (err) {
    console.error('[BOT] Network error sending message:', err.message);
  }
}

// --- WebSocket Client ---
const WS_PORT = process.env.WS_PORT || 8765;
let ws;

function connect() {
  console.log(`[BOT] Connecting to Chat Server on ws://localhost:${WS_PORT}...`);
  ws = new WebSocket(`ws://localhost:${WS_PORT}`);

  ws.on('open', () => {
    console.log('[BOT] Connected to WS. Listening for chats...');
  });

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      if (msg.type !== 'youtube-chat' && msg.type !== 'chat') return;

      const name = msg.name;
      const userId = msg.authorChannelId || name; // Fallback to name if ID is somehow missing
      if (!name) return;
      if (userId === OWN_CHANNEL_ID && msg.text !== '!testgreet') return;

      if (sessionUsers.has(userId) && msg.text !== '!testgreet') return; // Already greeted this stream

      if (msg.text === '!testgreet') {
         console.log(`[BOT] !testgreet command received from ${name}. Forcing greeting...`);
      } else {
        // New for this stream!
        sessionUsers.add(userId);
        saveSessionUsers();
      }

      // If this is a historical replay from the server, we just register them in the session silently to avoid spamming alerts.
      if (msg.isHistory && msg.text !== '!testgreet') return;

      // Lifetime check for global alert
      const isCompletelyNew = !globalUsers.some(u => u.id === userId);
      if (isCompletelyNew && msg.text !== '!testgreet') {
        globalUsers.push({ id: userId, name: name, firstSeen: Date.now() });
        saveGlobalUsers();
        triggerObsAlert(name);
      }

      enqueueGreeting({ name, userId, message: msg.text, isNew: isCompletelyNew });
    } catch (err) {
      console.error('[BOT] Websocket parse error:', err);
    }
  });

  ws.on('close', () => { setTimeout(connect, 5000); });
  ws.on('error', () => { /* ignore */ });
}

// --- Greeting Queue ---
// One at a time, with a human-sized pause: a wall of instant replies looks like a bot.
const REPLY_DELAY_MS = Number(process.env.BOT_REPLY_DELAY_MS ?? 3000);
const MAX_WAIT_MS = 2 * 60 * 1000; // a greeting later than this is just odd
const queue = [];
let busy = false;
const stats = { ai: 0, backup: 0, last: null };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function enqueueGreeting(viewer) {
  queue.push({ ...viewer, queuedAt: Date.now() });
  drainQueue();
}

async function modelHealthy() {
  try {
    const res = await fetch(new URL('/health', LLM_API_URL), { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch (e) { return false; }
}

// Right after start-up the model is still loading. Give it a minute before using backup lines.
async function waitForModelAtStartup() {
  while (Date.now() - botStartTime < 60000 && !(await modelHealthy())) await sleep(2000);
}

async function drainQueue() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const viewer = queue.shift();
    try {
      if (Date.now() - viewer.queuedAt > MAX_WAIT_MS) {
        console.log(`[BOT] Skipping ${viewer.name}, too late to greet now.`);
        continue;
      }
      await waitForModelAtStartup();
      const isLate = Date.now() - botStartTime > LATE_THRESHOLD_MS;
      const result = await greeter.greet({ ...viewer, isLate });
      stats[result.source]++;
      stats.last = { text: result.text, source: result.source, reason: result.reason, at: Date.now() };
      console.log(result.source === 'ai'
        ? `[BOT] AI greeting (${stats.ai} AI / ${stats.backup} backup)`
        : `[BOT] BACKUP line used, ${result.reason} (${stats.ai} AI / ${stats.backup} backup)`);
      fs.writeFileSync(RECENT_FILE, JSON.stringify(greeter.history));
      writeStatus();
      await sleep(REPLY_DELAY_MS * (0.6 + Math.random() * 0.8));
      await sendYouTubeMessage(result.text);
    } catch (err) {
      console.error('[BOT] Greeting failed:', err.message);
    }
  }
  busy = false;
}

// Read by the Stream Check dashboard
function writeStatus() {
  try {
    fs.writeFileSync(STATUS_FILE, JSON.stringify({
      startedAt: botStartTime, updatedAt: Date.now(),
      ai: stats.ai, backup: stats.backup, last: stats.last,
      canSend: canSend(), dryRun: DRY_RUN,
    }));
  } catch (e) {}
}

// --- OBS Alert ---
function triggerObsAlert(name) {
  console.log(`[BOT ALERT] Broadcasting new user alert for ${name}`);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'new_user_alert', name: name }));
  }
}

// Boot up
writeStatus();
setInterval(writeStatus, 5000);
modelHealthy().then(ok => console.log(ok
  ? '[BOT] AI model is ready.'
  : '[BOT] AI model is not answering yet. If this stays, run youtube-bot\\start-llm-server.bat'));
(DRY_RUN ? Promise.resolve() : initInnerTubeSender()).then(connect);
