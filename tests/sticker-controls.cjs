const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocketServer } = require('ws');
const virtualClock = require('./helpers/animation-clock.cjs');
const ROOT = path.resolve(__dirname, '..');
const ARTIFACTS = path.join(process.env.LOCALAPPDATA || ROOT, 'Temp', 'opencode', 'sticker-controls-review');

(async () => {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, new URL(req.url, 'http://localhost').pathname);
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
    try { res.setHeader('Content-Type', types[path.extname(file)] || 'text/plain'); res.end(fs.readFileSync(file)); }
    catch (_) { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ws = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise(r => ws.on('listening', r));
  const { default: puppeteer } = await import('puppeteer');
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  const errors = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1920, height: 1080 });
    page.on('pageerror', err => errors.push(err.message));
    await page.setRequestInterception(true);
    page.on('request', req => /^https:/.test(req.url()) ? req.abort() : req.continue());
    await page.evaluateOnNewDocument(() => { window.__realTimeout = window.setTimeout.bind(window); });
    await page.evaluateOnNewDocument(virtualClock);
    await page.evaluateOnNewDocument(() => {
      const base = 1800000000000 + Number(sessionStorage.getItem('sticker-test-elapsed') || 0);
      Object.defineProperty(performance, 'timeOrigin', { value: base });
      Date.now = () => base + performance.now();
      addEventListener('pagehide', () => {
        try { sessionStorage.setItem('sticker-test-elapsed', base - 1800000000000 + performance.now()); } catch {}
      });
    });
    const url = `http://127.0.0.1:${server.address().port}/chat-overlay.html?ws=${encodeURIComponent(`ws://127.0.0.1:${ws.address().port}`)}`;
    await page.goto(url, { waitUntil: 'load' });
    await delay(100);
    const settle = async () => {
      for (let i = 0; i < 200; i++) {
        if (!await page.evaluate(() => StickerFX.status().claiming)) return;
        await delay(5);
      }
      throw Error('Sticker claim did not settle');
    };
    const run = async fn => { const result = await page.evaluate(fn); await settle(); return result; };
    const tick = async ms => { await settle(); await page.evaluate(ms => __advance(ms), ms); await settle(); };
    const status = async () => { await settle(); return page.evaluate(() => StickerFX.status()); };
    await tick(4500);
    assert.equal((await status()).enabled, true);
    assert.equal(await run(() => document.getElementById('stickerStatus').textContent), 'Ready');

    // Real WebSocket dispatch still renders emoji chat when the effect is blocked.
    const send = async id => {
      for (const socket of ws.clients) socket.send(JSON.stringify({ type: 'youtube-chat', msgType: 'chat', id, name: id, text: ':disgusting:' }));
      await page.waitForFunction(id => document.getElementById('chat-container').textContent.includes(id),
        { polling: 10, timeout: 5000 }, id);
      await settle();
    };
    await send('first');
    assert.equal((await status()).playing, true);
    assert.equal((await status()).cooldownMs, 120000);
    await send('second-viewer');
    assert.equal(await run(() => AnimationStage.status().queued), 0);
    await tick(7600);
    assert.equal((await status()).playing, false);
    assert.equal((await status()).cooldownMs, 112400);
    await tick(80);
    assert.equal(await run(() => StickerFX.play()), false);
    await run(() => { toggleControls(); });
    await delay(10);
    assert.match(await run(() => document.getElementById('stickerStatus').textContent), /^Cooldown 1:5/);
    await run(() => document.getElementById('stickerToggleBtn').click());
    assert.equal((await status()).enabled, false);
    await send('disabled-viewer');
    assert.equal(await run(() => document.getElementById('chat-container').textContent.includes('disabled-viewer')), true);
    await run(() => document.getElementById('stickerToggleBtn').click());
    assert.equal(await run(() => StickerFX.play()), false);
    await tick(112319);
    assert.equal((await status()).cooldownMs, 1);
    assert.equal(await run(() => StickerFX.play()), false);
    await tick(1);
    assert.equal(await run(() => StickerFX.play({ name: 'Exact boundary' })), true);
    await tick(1000);
    await run(() => StickerFX.setEnabled(false));
    assert.equal((await status()).raf, false);
    assert.equal(await run(() => AnimationStage.status().active), null);
    assert.equal((await status()).cooldownMs, 119000);
    console.log('PASS WS chat display, global exact 120s start-based cooldown, no deferred replay, immediate stop');

    await page.reload({ waitUntil: 'load' }); await delay(100);
    assert.equal((await status()).enabled, false);
    assert.ok((await status()).cooldownMs > 0);
    await run(() => StickerFX.setEnabled(true));
    assert.equal(await run(() => StickerFX.play()), false);
    await tick((await status()).cooldownMs);
    await run(() => {
      AnimationStage.enqueue('donation-test', () => () => { window.__donationCleaned = true; }, 15000);
      StickerFX.play({ name: 'Queued sticker' });
      triggerLikeAnimation('Like viewer', 1);
      for (let i = 0; i < 50000; i++) StickerFX.handleChat({ id: 'spam-' + i, text: ':disguxting:' });
    });
    assert.equal(await run(() => AnimationStage.status().queued), 2);
    assert.equal((await status()).seen, 240);
    assert.equal((await status()).cooldownMs, 0); // Queue time does not consume cooldown.
    await run(() => StickerFX.setEnabled(false));
    assert.equal(await run(() => AnimationStage.status().active), 'donation-test');
    assert.equal(await run(() => AnimationStage.status().queued), 1);
    assert.equal((await status()).pending, false);
    await tick(15000);
    assert.equal(await run(() => AnimationStage.status().active), 'like');
    await run(() => AnimationStage.cancelAll());
    await run(() => {
      StickerFX.setEnabled(true);
      AnimationStage.enqueue('hold', () => {}, 1000);
      StickerFX.play();
      resetAll();
    });
    assert.equal((await status()).pending, false);
    assert.equal(await run(() => StickerFX.play()), true);
    await page.keyboard.press('Escape');
    assert.equal((await status()).raf, false);
    assert.ok((await status()).cooldownMs > 0);
    console.log('PASS refresh persistence, 50,000 trigger spam, bounded dedupe/queue, selective cancellation, Reset/Escape');

    // Same-origin controls can govern a separate overlay window.
    const control = await browser.newPage();
    await control.goto(url, { waitUntil: 'load' });
    await control.evaluate(() => StickerFX.setEnabled(false));
    await page.waitForFunction(() => !StickerFX.status().enabled);
    await control.close();
    for (const socket of ws.clients) socket.close();
    await delay(60); await tick(2200); await delay(100);
    await send('after-reconnect');
    assert.equal((await status()).playing, false);
    assert.equal((await status()).enabled, false);
    await run(() => StickerFX.setEnabled(true));
    await tick((await status()).cooldownMs + 1);
    await run(() => document.getElementById('brb-overlay').classList.add('active'));
    assert.equal(await run(() => StickerFX.play()), false);
    await run(() => document.getElementById('brb-overlay').classList.remove('active'));
    await delay(10);
    assert.equal(await run(() => StickerFX.play()), true);
    await run(() => resetAll());
    await tick((await status()).cooldownMs);
    await run(() => {
      AnimationStage.enqueue('hold', () => {}, 1000);
      for (let i = 0; i < 1024; i++) AnimationStage.enqueue('capacity', () => {}, 10);
    });
    assert.equal(await run(() => StickerFX.play()), false);
    assert.equal((await status()).pending, false);
    await run(() => AnimationStage.cancelAll());
    await run(() => {
      AnimationStage.enqueue('hold', () => {}, 1000);
      StickerFX.play();
      StickerFX.stop('manual-stop');
    });
    assert.equal((await status()).pending, false);
    assert.equal(await run(() => AnimationStage.status().queued), 0);
    assert.equal(await run(() => AnimationStage.status().active), 'hold');
    await run(() => AnimationStage.cancelAll());
    await run(() => {
      AnimationStage.enqueue('hold', () => {}, 1000);
      StickerFX.play();
    });
    await tick(999);
    assert.equal((await status()).cooldownMs, 0);
    await tick(1);
    assert.equal((await status()).cooldownMs, 120000);
    await run(() => {
      triggerLikeAnimation('Retained after sticker', 1);
      StickerFX.setEnabled(false);
    });
    assert.equal(await run(() => AnimationStage.status().active), 'like');
    await run(() => {
      AnimationStage.cancelAll();
      AnimationStage.enqueue('skipped-guard', () => false, 1000);
    });
    assert.equal(await run(() => AnimationStage.status().active), null);
    await run(() => StickerFX.setEnabled(true));
    await run(async () => {
      toggleControls();
      if (document.getElementById('ctrl-panel').classList.contains('open')) toggleControls();
      for (let i = 0; i < 2160; i++) {
        __advance(120000);
        const started = new Promise(resolve => {
          const listener = e => {
            if (e.detail.type !== 'start') return;
            document.removeEventListener('sticker-fx', listener);
            resolve();
          };
          document.addEventListener('sticker-fx', listener);
        });
        StickerFX.play();
        await started;
        AnimationStage.cancelAll();
        await new Promise(resolve => __realTimeout(resolve, 0));
      }
    });
    await tick(1000);
    assert.equal((await status()).raf, false);
    assert.equal((await status()).pending, false);
    assert.equal(await run(() => document.querySelectorAll('#sfx-root').length), 1);
    assert.equal(await run(() => __clockJobs()), 0);
    console.log('PASS settings sync, WS reconnect, BRB, queue-full recovery, delayed start, selective active stop, skipped job, 72h simulated cleanup');

    // No shared stage: standalone preview uses identical drop/cooldown rules.
    await run(() => { window.AnimationStage = null; });
    await tick(120000);
    assert.equal(await run(() => StickerFX.play()), true);
    assert.equal(await run(() => StickerFX.play()), false);
    await tick(7600);
    assert.equal(await run(() => StickerFX.play()), false);
    await run(() => StickerFX.setEnabled(false));
    await page.reload({ waitUntil: 'load' }); await delay(100);
    assert.equal((await status()).enabled, false);
    await run(() => {
      Object.defineProperty(Storage.prototype, 'setItem', { value: () => { throw Error('Storage denied'); } });
      StickerFX.setEnabled(true);
    });
    assert.equal((await status()).health, 'warning');
    assert.equal(await run(() => StickerFX.play()), false);
    await tick((await status()).cooldownMs);
    assert.equal(await run(() => StickerFX.play()), true);
    await run(() => StickerFX.setEnabled(false));
    assert.equal((await status()).raf, false);
    assert.deepEqual(errors, []);
    console.log('PASS standalone cooldown and storage-failure in-memory recovery; no uncaught browser errors');

    // Real clock / real rendering in a clean browser profile, not simulated FPS.
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    const context = await browser.createBrowserContext();
    const real = await context.newPage();
    real.on('pageerror', err => errors.push(err.message));
    await real.setViewport({ width: 1920, height: 1080 });
    await real.setRequestInterception(true);
    real.on('request', req => /^https:/.test(req.url()) ? req.abort() : req.continue());
    await real.goto(url + '&mode=admin', { waitUntil: 'load' });
    await delay(4700);
    const before = await real.metrics();
    await real.evaluate(() => StickerFX.play({ name: 'Real playback check' }));
    await delay(8000);
    const after = await real.metrics();
    const actual = await real.evaluate(() => ({ sticker: StickerFX.status(), stage: AnimationStage.status() }));
    assert.equal(actual.sticker.playing, false);
    assert.equal(actual.sticker.raf, false);
    assert.equal(actual.stage.active, null);
    assert.ok(actual.sticker.stats.frames > 100);
    assert.ok(actual.sticker.cooldownMs > 110000 && actual.sticker.cooldownMs < 114000);
    await real.screenshot({ path: path.join(ARTIFACTS, 'controls-cooldown.png') });
    await real.click('#stickerToggleBtn');
    assert.equal(await real.evaluate(() => StickerFX.status().enabled), false);
    await real.screenshot({ path: path.join(ARTIFACTS, 'controls-disabled.png') });
    await real.reload({ waitUntil: 'load' });
    assert.equal(await real.evaluate(() => StickerFX.status().enabled), false);
    const report = { actual, cpuTaskSeconds: after.TaskDuration - before.TaskDuration,
      heapDelta: after.JSHeapUsedSize - before.JSHeapUsedSize };
    fs.writeFileSync(path.join(ARTIFACTS, 'browser-results.json'), JSON.stringify(report, null, 2));
    await context.close();
    assert.deepEqual(errors, []);
    console.log('PASS real-time 7.6s sticker playback, canvas cleanup, Controls screenshots and persisted OFF');
    console.log('Review artifacts:', ARTIFACTS);
  } finally {
    await browser.close();
    for (const socket of ws.clients) socket.terminate();
    await new Promise(r => ws.close(r));
    await new Promise(r => server.close(r));
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
