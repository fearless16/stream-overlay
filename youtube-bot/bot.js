'use strict';
/*
 * YouTube live-chat greeting bot: says hello, once per stream, to each viewer who shows up.
 *
 *   yt-chat-server.js  --WebSocket-->  viewers.js         should this person be greeted?
 *                                      greeter.js         writes the greeting (local model)
 *                                      youtube-sender.js  posts it in the live chat
 *
 * This file only connects those pieces. See AGENTS.md in this folder.
 */

const fs = require('fs');
const WebSocket = require('ws');
const config = require('./config');
const { readJson, writeJson } = require('./json-file');
const { createViewerTracker } = require('./viewers');
const { createGreeter } = require('./greeter');
const { createSender, cookieHeader } = require('./youtube-sender');

const LATE_AFTER_MS = 30 * 60 * 1000;
const MAX_QUEUE_WAIT_MS = 2 * 60 * 1000;
const MODEL_LOAD_GRACE_MS = 60 * 1000;
const STATUS_EVERY_MS = 5000;
const RECONNECT_AFTER_MS = 5000;

const processStartedAt = Date.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/*
 * Decision: refuse to start if greetings.json is broken. It is edited by hand, and a typo
 * found before the stream is better than silently losing every nickname during it.
 */
function loadGreetings() {
  try {
    return JSON.parse(fs.readFileSync(config.files.greetings, 'utf8'));
  } catch (error) {
    console.error(`[BOT] greetings.json cannot be read, fix it and start again: ${error.message}`);
    process.exit(1);
  }
}

const greetings = loadGreetings();
const viewers = createViewerTracker({
  viewersFile: config.files.viewers,
  sessionFile: config.files.session,
  videoId: config.videoId,
  ownChannelId: config.ownChannelId,
});
const greeter = createGreeter({
  apiUrl: config.llmApiUrl,
  model: config.llmModel,
  config: greetings,
  // Kept on disk so tonight's stream does not repeat last night's lines.
  history: readJson(config.files.recent, [], Array.isArray),
});
const sender = createSender({
  videoId: config.videoId,
  cookie: cookieHeader(config),
  dryRun: config.dryRun,
});

// ── Status, read by the Stream Check page (cyber-monitor.js) ───────────────────

const stats = { ai: 0, backup: 0, last: null };

function writeStatus() {
  writeJson(config.files.status, {
    startedAt: processStartedAt,
    updatedAt: Date.now(),
    ai: stats.ai,
    backup: stats.backup,
    last: stats.last,
    canSend: sender.canSend(),
    dryRun: config.dryRun,
  });
}

// ── Greeting queue ─────────────────────────────────────────────────────────────

async function modelHealthy() {
  try {
    const response = await fetch(new URL('/health', config.llmApiUrl), { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch (error) {
    return false;
  }
}

// Decision: just after start-up the model is still loading, so wait for it for up to a
// minute instead of spending backup lines on the first viewers.
async function waitForModelAtStartup() {
  while (Date.now() - processStartedAt < MODEL_LOAD_GRACE_MS && !(await modelHealthy())) {
    await sleep(2000);
  }
}

async function greet(viewer) {
  // Decision: after two minutes in the queue a greeting is just odd, so drop it.
  if (Date.now() - viewer.queuedAt > MAX_QUEUE_WAIT_MS) {
    console.log(`[BOT] Skipping ${viewer.name}, too late to greet now.`);
    return;
  }
  await waitForModelAtStartup();

  const isLate = Date.now() - viewers.startedAt > LATE_AFTER_MS;
  const result = await greeter.greet({ ...viewer, isLate });

  stats[result.source]++;
  stats.last = { text: result.text, source: result.source, reason: result.reason, at: Date.now() };
  const tally = `(${stats.ai} AI / ${stats.backup} backup)`;
  console.log(result.source === 'ai'
    ? `[BOT] AI greeting ${tally}`
    : `[BOT] BACKUP line used, ${result.reason} ${tally}`);
  writeJson(config.files.recent, greeter.history);
  writeStatus();

  // Decision: pause a few seconds, a different length each time. Instant replies look like a bot.
  await sleep(config.replyDelayMs * (0.6 + Math.random() * 0.8));
  await sender.send(result.text);
}

const queue = [];
let draining = false;

// Decision: greet one viewer at a time, so a rush of arrivals does not flood the chat.
async function drainQueue() {
  if (draining) return;
  draining = true;
  while (queue.length) {
    try {
      await greet(queue.shift());
    } catch (error) {
      console.error(`[BOT] Greeting failed: ${error.message}`);
    }
  }
  draining = false;
}

// ── Chat server connection ─────────────────────────────────────────────────────

let chat = null;

// Shown on the stream overlay when someone visits the channel's chat for the first time.
function showNewViewerAlert(name) {
  console.log(`[BOT ALERT] New viewer: ${name}`);
  if (chat?.readyState === WebSocket.OPEN) chat.send(JSON.stringify({ type: 'new_user_alert', name }));
}

function onChatMessage(data) {
  const viewer = viewers.arrivalFrom(JSON.parse(data));
  if (!viewer) return;

  if (viewer.isTest) console.log('[BOT] !testgreet received, greeting the host.');
  else if (viewer.isNew) showNewViewerAlert(viewer.name);

  queue.push({ ...viewer, queuedAt: Date.now() });
  drainQueue();
}

function connectToChat() {
  chat = new WebSocket(config.chatUrl);
  chat.on('open', () => console.log(`[BOT] Connected to the chat server at ${config.chatUrl}.`));
  chat.on('message', data => {
    try {
      onChatMessage(data);
    } catch (error) {
      console.error(`[BOT] Could not handle a chat message: ${error.message}`);
    }
  });
  chat.on('close', () => setTimeout(connectToChat, RECONNECT_AFTER_MS));
  // An error is always followed by "close", which reconnects.
  chat.on('error', error => console.warn(`[BOT] Chat server: ${error.code || error.message}. Retrying...`));
}

// ── Start ──────────────────────────────────────────────────────────────────────

console.log(viewers.resumed
  ? `[BOT] Same stream as before: ${viewers.greetedCount()} viewers already greeted.`
  : '[BOT] New stream: every viewer gets a greeting.');
writeStatus();
setInterval(writeStatus, STATUS_EVERY_MS);
modelHealthy().then(ok => console.log(ok
  ? '[BOT] AI model is ready.'
  : '[BOT] AI model is not answering yet. If this stays, run youtube-bot\\start-llm-server.bat'));
sender.setup().then(connectToChat);
