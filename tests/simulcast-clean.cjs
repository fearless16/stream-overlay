'use strict';
// The platform-neutral overlay mode used while simulcasting to Twitch/Kick.
// Run: node --test tests/simulcast-clean.cjs   (needs Chrome; set CHROME_PATH if not in the default spot)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { launch } = require('puppeteer');
const { WebSocketServer } = require('ws');
const OverlayNotifier = require('../multistream/overlay-notify');

async function stubBridge() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(wss, 'listening');
  const received = [];
  wss.on('connection', (ws) => ws.on('message', (m) => {
    received.push(JSON.parse(m.toString()));
    // behave like yt-chat-server: relay simulcast to every other client (the overlay)
    wss.clients.forEach((c) => { if (c !== ws && c.readyState === 1) c.send(m.toString()); });
  }));
  return { wss, received, port: wss.address().port };
}

test('notifier delivers the level and re-sends it after a bridge restart', { timeout: 20_000 }, async () => {
  const a = await stubBridge();
  const n = new OverlayNotifier({ url: `ws://127.0.0.1:${a.port}`, retryMs: 200 });
  n.setLevel('clean');
  assert.equal(await n.whenSent(3000), true);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(a.received, [{ type: 'simulcast', level: 'clean' }]);

  // bridge restarts on the same port: the notifier must reconnect and re-send the level
  const port = a.port;
  a.wss.clients.forEach((c) => c.terminate()); // ws close() waits for clients; a crash would not
  await new Promise((r) => a.wss.close(r));
  const wss2 = new WebSocketServer({ port, host: '127.0.0.1' });
  const got = [];
  wss2.on('connection', (ws) => ws.on('message', (m) => got.push(JSON.parse(m.toString()))));
  await once(wss2, 'listening');
  const deadline = Date.now() + 5000;
  while (!got.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(got[0], { type: 'simulcast', level: 'clean' });
  n.close();
  await new Promise((r) => wss2.close(r));
});

test('levels normalise safely', () => {
  assert.equal(OverlayNotifier.normalize('1'), 'clean');
  assert.equal(OverlayNotifier.normalize('STRICT'), 'strict');
  assert.equal(OverlayNotifier.normalize('garbage'), 'off');
  assert.equal(OverlayNotifier.normalize(undefined), 'off');
});

test('overlay hides YouTube branding live and restores it', { timeout: 40_000 }, async (t) => {
  const executablePath = process.env.CHROME_PATH || (process.platform === 'win32'
    ? path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe') : undefined);
  if (executablePath && !fs.existsSync(executablePath)) return t.skip('Set CHROME_PATH to run Chromium coverage');
  const browser = await launch({ executablePath, headless: true, args: ['--no-first-run'] });
  t.after(() => browser.close());
  const bridge = await stubBridge();
  t.after(() => bridge.wss.close());

  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  const file = pathToFileURL(path.join(__dirname, '..', 'chat-overlay.html'));
  file.searchParams.set('ws', `ws://127.0.0.1:${bridge.port}`);
  await page.goto(file.href, { waitUntil: 'load' });

  const snap = () => page.evaluate(() => {
    const shown = (sel) => { const e = document.querySelector(sel); return !!e && getComputedStyle(e).display !== 'none'; };
    return {
      level: document.documentElement.getAttribute('data-simulcast'),
      subWidget: shown('#sub-widget'),
      chatPanel: shown('#chat-panel'),
      social: document.querySelector('#bottom-bar .bb-social').textContent,
    };
  });

  const normal = await snap();
  assert.equal(normal.level, null);
  assert.equal(normal.subWidget, true);
  assert.match(normal.social, /youtube\.com/i);

  // a second socket plays the multistream notifier; the bridge relays to the overlay
  const n = new OverlayNotifier({ url: `ws://127.0.0.1:${bridge.port}`, retryMs: 200 });
  t.after(() => n.close());
  const until = async (pred) => {
    const end = Date.now() + 5000;
    let s;
    while (Date.now() < end) { s = await snap(); if (pred(s)) return s; await new Promise((r) => setTimeout(r, 50)); }
    return s;
  };

  n.setLevel('clean');
  const clean = await until((s) => s.level === 'clean');
  assert.equal(clean.level, 'clean');
  assert.equal(clean.subWidget, true, 'subscriber counter stays visible in clean mode');
  assert.doesNotMatch(clean.social, /youtube/i, 'YouTube URL must be gone from the bottom bar');
  assert.match(clean.social, /CricketWithPrajjwal/);
  assert.equal(clean.chatPanel, true, 'clean keeps the chat panel');

  n.setLevel('strict');
  const strict = await until((s) => s.level === 'strict');
  assert.equal(strict.chatPanel, false, 'strict hides the YouTube chat panel');
  assert.equal(strict.subWidget, false);

  n.setLevel('off');
  const off = await until((s) => s.level === null);
  assert.equal(off.subWidget, true);
  assert.equal(off.chatPanel, true);
  assert.equal(off.social, normal.social, 'original banner text is restored exactly');

  // ?clean=1 on the URL works without any bridge message (manual OBS source)
  const page2 = await browser.newPage();
  const f2 = new URL(file.href);
  f2.searchParams.set('clean', '1');
  await page2.goto(f2.href, { waitUntil: 'load' });
  const direct = await page2.evaluate(() => document.documentElement.getAttribute('data-simulcast'));
  assert.equal(direct, 'clean');
});
