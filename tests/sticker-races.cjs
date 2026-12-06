// Real Chromium Web Locks and storage events; no mocked mutex or coordination.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const virtualClock = require('./helpers/animation-clock.cjs');
const ROOT = path.resolve(__dirname, '..');
const ARTIFACTS = path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'sticker-controls-review');
fs.mkdirSync(ARTIFACTS, { recursive: true });

(async () => {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/stage.html') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<body><div id="brb-overlay"></div><script src="animation-stage.js"></script>' +
        '<script src="sticker-fx/assets/disgusting-cloud.js"></script><script src="sticker-fx/sticker-fx.js"></script>');
      return;
    }
    const file = path.join(ROOT, pathname);
    try {
      res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' })[path.extname(file)] || 'text/plain');
      res.end(fs.readFileSync(file));
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { default: puppeteer } = await import('puppeteer');
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  const base = `http://127.0.0.1:${server.address().port}`;
  const errors = [], results = [];
  async function settle(page) {
    for (let i = 0; i < 200; i++) {
      if (await page.evaluate(() => [window, ...Array.from(frames)].every(w => !w.StickerFX?.status().claiming))) return;
      await delay(5);
    }
    throw Error('Claim did not settle');
  }
  async function test(name, fn, fixture = '/sticker-fx/preview.html') {
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await page.setViewport({ width: 1920, height: 1080 });
      page.on('pageerror', e => errors.push(e.message));
      await page.setRequestInterception(true);
      page.on('request', r => r.url().startsWith('https:') ? r.abort() : r.continue());
      await page.evaluateOnNewDocument(virtualClock);
      await page.evaluateOnNewDocument(() => {
        const base = 1800000000000 + Number(sessionStorage.getItem('sticker-test-elapsed') || 0);
        Object.defineProperty(performance, 'timeOrigin', { value: base });
        addEventListener('pagehide', () => {
          try { if (window === top) sessionStorage.setItem('sticker-test-elapsed', base - 1800000000000 + performance.now()); } catch {}
        });
      });
      const url = fixture.startsWith('file:') ? fixture : base + fixture;
      await page.goto(url, { waitUntil: 'load' });
      await fn(page, url);
      results.push({ name, passed: true });
      console.log('PASS', name);
    } finally { await context.close(); }
  }
  const frame = (page, url) => page.evaluate(async url => {
    const f = document.createElement('iframe'); f.src = url;
    const loaded = new Promise(resolve => f.onload = resolve);
    document.body.appendChild(f); await loaded;
  }, url);
  try {
    await test('OFF cannot be overwritten by stale playback', async (page, url) => {
      await frame(page, url);
      const accepted = await page.evaluate(() => {
        StickerFX.setEnabled(false);
        return frames[0].StickerFX.play();
      });
      await settle(page);
      assert.equal(accepted, false);
      const state = await page.evaluate(() => ({ saved: JSON.parse(localStorage.getItem('cricket-sticker-fx-enabled-v2')),
        states: [StickerFX.status(), frames[0].StickerFX.status()] }));
      assert.equal(state.saved, false);
      assert.ok(state.states.every(s => !s.enabled && !s.playing && !s.pending));
    });
    await test('stale OFF/ON preserves cooldown, stops playback, and survives refresh', async (page, url) => {
      await frame(page, url);
      await page.evaluate(() => {
        document.addEventListener('sticker-fx', function toggle(e) {
          if (e.detail.type !== 'start') return;
          document.removeEventListener('sticker-fx', toggle);
          window.__before = localStorage.getItem('cricket-sticker-fx-cooldown-v2');
          frames[0].StickerFX.setEnabled(false);
          frames[0].StickerFX.setEnabled(true);
          window.__after = localStorage.getItem('cricket-sticker-fx-cooldown-v2');
        });
        StickerFX.play();
      });
      await settle(page); await delay(30);
      const state = await page.evaluate(() => ({ before: __before, after: __after, sticker: StickerFX.status() }));
      assert.equal(state.before, state.after);
      assert.equal(state.sticker.cooldownMs, 120000);
      assert.equal(state.sticker.playing, false);
      await page.reload({ waitUntil: 'load' });
      assert.equal(await page.evaluate(() => StickerFX.status().cooldownMs), 120000);
      assert.equal(await page.evaluate(() => StickerFX.play()), false);
    });
    await test('simultaneous instances have one winner and no deferred loser', async (page, url) => {
      await frame(page, url);
      await page.evaluate(() => { StickerFX.play(); frames[0].StickerFX.play(); });
      await settle(page); await delay(20);
      let states = await page.evaluate(() => [StickerFX.status(), frames[0].StickerFX.status()]);
      assert.equal(states.filter(s => s.playing).length, 1);
      assert.ok(states.every(s => !s.pending));
      await page.evaluate(() => { __advance(120001); frames[0].__advance(120001); });
      states = await page.evaluate(() => [StickerFX.status(), frames[0].StickerFX.status()]);
      assert.ok(states.every(s => !s.playing && !s.pending && s.cooldownMs === 0));
      assert.equal(await page.evaluate(() => frames[0].StickerFX.play()), true);
      await settle(page);
      assert.equal(await page.evaluate(() => frames[0].StickerFX.status().playing), true);
    });
    await test('clock jumps cannot bypass or extend the active two-minute cooldown', async page => {
      await page.evaluate(() => StickerFX.play()); await settle(page);
      await page.evaluate(() => StickerFX.stop());
      for (const offset of [180000, -3600000, 86400000]) {
        const state = await page.evaluate(offset => {
          window.__originalDateNow ||= Date.now;
          Date.now = () => __originalDateNow() + offset;
          StickerFX.setEnabled(false); StickerFX.setEnabled(true);
          return { cooldown: StickerFX.status().cooldownMs, accepted: StickerFX.play() };
        }, offset);
        assert.equal(state.cooldown, 120000); assert.equal(state.accepted, false);
      }
      await page.evaluate(() => __advance(119999));
      assert.equal(await page.evaluate(() => StickerFX.play()), false);
      await page.evaluate(() => __advance(1));
      assert.equal(await page.evaluate(() => StickerFX.play()), true); await settle(page);
      assert.equal(await page.evaluate(() => StickerFX.status().playing), true);
    });
    await test('claim cancellation before grant cannot resurrect playback', async page => {
      for (const action of ['stop', 'reset', 'off', 'escape', 'pagehide']) {
        await page.evaluate(action => {
          StickerFX.setEnabled(true); StickerFX.play();
          if (action === 'stop') StickerFX.stop();
          if (action === 'reset') AnimationStage.cancelAll('reset');
          if (action === 'off') StickerFX.setEnabled(false);
          if (action === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
          if (action === 'pagehide') dispatchEvent(new PageTransitionEvent('pagehide'));
        }, action);
        await settle(page); await delay(10);
        const state = await page.evaluate(() => ({ sticker: StickerFX.status(), stage: AnimationStage.status() }));
        assert.equal(state.sticker.playing, false, action);
        assert.equal(state.sticker.pending, false, action);
        assert.equal(state.sticker.cooldownMs, 0, action);
        assert.equal(state.stage.active, null, action);
      }
    }, '/stage.html');
    await test('refresh preserves elapsed cooldown instead of restarting two minutes', async page => {
      await page.evaluate(() => StickerFX.play()); await settle(page);
      await page.evaluate(() => { __advance(30000); Date.now = () => 9900000000000; });
      assert.equal(await page.evaluate(() => StickerFX.status().cooldownMs), 90000);
      await page.reload({ waitUntil: 'load' });
      assert.equal(await page.evaluate(() => StickerFX.status().cooldownMs), 90000);
      assert.equal(await page.evaluate(() => StickerFX.play()), false);
      await page.evaluate(() => { __advance(90000); StickerFX.play(); }); await settle(page);
      assert.equal(await page.evaluate(() => StickerFX.status().playing), true);
    });
    await test('OFF in a start listener clears all sticker timers and preserves the next animation', async page => {
      await page.evaluate(() => {
        __advance(4500);
        document.addEventListener('sticker-fx', function disable(e) {
          if (e.detail.type !== 'start') return;
          document.removeEventListener('sticker-fx', disable);
          StickerFX.setEnabled(false);
        });
        StickerFX.play();
        AnimationStage.enqueue('donation', () => {}, 1000);
      });
      await settle(page);
      assert.equal(await page.evaluate(() => AnimationStage.status().active), 'donation');
      await page.evaluate(() => __advance(1000));
      const state = await page.evaluate(() => ({ sticker: StickerFX.status(), jobs: __clockJobs() }));
      assert.equal(state.sticker.raf, false);
      assert.equal(state.sticker.playing, false);
      assert.equal(state.sticker.pending, false);
      assert.equal(state.jobs, 0);
    }, '/stage.html');
    await test('queued global reservation cancels selectively and recovers after owner closes', async (page, url) => {
      await frame(page, url);
      await page.evaluate(() => { AnimationStage.enqueue('donation', () => {}, 15000); StickerFX.play(); });
      await settle(page);
      assert.equal(await page.evaluate(() => StickerFX.status().pending), true);
      await page.evaluate(() => frames[0].StickerFX.play()); await settle(page);
      assert.equal(await page.evaluate(() => frames[0].StickerFX.status().pending), false);
      await page.evaluate(() => StickerFX.setEnabled(false));
      assert.deepEqual(await page.evaluate(() => AnimationStage.status().active), 'donation');
      assert.equal(await page.evaluate(() => AnimationStage.status().queued), 0);
      await page.evaluate(() => { StickerFX.setEnabled(true); frames[0].StickerFX.play(); }); await settle(page);
      assert.equal(await page.evaluate(() => frames[0].StickerFX.status().playing), true);
      await page.evaluate(() => document.querySelector('iframe').remove());
      await delay(30);
      // Simulate expiry in the surviving document, then check automatic lock recovery.
      await page.evaluate(() => { __advance(120001); StickerFX.play(); }); await settle(page);
      assert.equal(await page.evaluate(() => StickerFX.status().playing), true);
    }, '/stage.html');
    await test('missing/rejected coordination fails closed and retries cleanly', async page => {
      await page.evaluate(() => {
        window.__locks = navigator.locks;
        Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
      });
      assert.equal(await page.evaluate(() => StickerFX.play()), false);
      assert.equal(await page.evaluate(() => StickerFX.status().health), 'warning');
      await page.evaluate(() => Object.defineProperty(navigator, 'locks', {
        configurable: true, value: { request() { throw Error('Expected lock failure'); } },
      }));
      await page.evaluate(() => StickerFX.play()); await settle(page);
      assert.equal(await page.evaluate(() => StickerFX.status().pending), false);
      assert.equal(await page.evaluate(() => StickerFX.status().cooldownMs), 0);
      await page.evaluate(() => Object.defineProperty(navigator, 'locks', {
        configurable: true, value: { request() { return new Promise(() => {}); } },
      }));
      await page.evaluate(() => StickerFX.play());
      // Yield so the simulated hung request is running before advancing time.
      await delay(10);
      await page.evaluate(() => __advance(2000));
      assert.equal(await page.evaluate(() => StickerFX.status().pending), false);
      assert.equal(await page.evaluate(() => StickerFX.status().health), 'warning');
      await page.evaluate(() => Object.defineProperty(navigator, 'locks', { configurable: true, value: __locks }));
      await page.evaluate(() => StickerFX.play()); await settle(page);
      assert.equal(await page.evaluate(() => StickerFX.status().playing), true);
      assert.equal(await page.evaluate(() => StickerFX.status().health), 'healthy');
    });
    await test('async stage preserves full duration, times out safely and ignores late completion', async page => {
      await page.evaluate(() => {
        window.__cleaned = 0; window.__cancelled = 0;
        AnimationStage.enqueue('async', () => new Promise(resolve => { window.__ready = resolve; }), 7600,
          () => { __cancelled++; });
        AnimationStage.enqueue('next', () => {}, 1000);
        __advance(1500);
        __ready(() => { __cleaned++; });
      });
      await page.evaluate(() => __advance(7599));
      assert.equal(await page.evaluate(() => AnimationStage.status().active), 'async');
      await page.evaluate(() => __advance(1));
      assert.equal(await page.evaluate(() => AnimationStage.status().active), 'next');
      assert.equal(await page.evaluate(() => __cleaned), 1);
      await page.evaluate(() => {
        AnimationStage.cancelAll();
        AnimationStage.enqueue('hung', () => new Promise(resolve => { window.__late = resolve; }), 7600,
          () => { __cancelled++; });
        AnimationStage.enqueue('survivor', () => {}, 1000);
        __advance(2000);
      });
      assert.equal(await page.evaluate(() => AnimationStage.status().active), 'survivor');
      assert.equal(await page.evaluate(() => __cancelled), 1);
      assert.equal(await page.evaluate(() => AnimationStage.status().health), 'warning');
      await page.evaluate(() => __late(() => { throw Error('Expected late cleanup failure'); }));
      assert.equal(await page.evaluate(() => AnimationStage.status().active), 'survivor');
      await page.evaluate(() => __advance(999));
      assert.equal(await page.evaluate(() => AnimationStage.status().active), 'survivor');
      await page.evaluate(() => __advance(1));
      assert.equal(await page.evaluate(() => AnimationStage.status().active), null);
      await page.evaluate(() => {
        AnimationStage.enqueue('rejected', () => Promise.reject(Error('Expected async failure')), 1000);
        AnimationStage.enqueue('recovered', () => {}, 1000);
      });
      assert.equal(await page.evaluate(() => AnimationStage.status().active), 'recovered');
    }, '/stage.html');
    await test('legacy OFF/deadline migrate without reset and preview can re-enable', async page => {
      await page.evaluate(() => localStorage.setItem('cricket-sticker-fx-state-v1', JSON.stringify({
        enabled: false, cooldownUntil: Date.now() + 60000,
      })));
      await page.reload({ waitUntil: 'load' });
      assert.equal(await page.evaluate(() => StickerFX.status().enabled), false);
      await page.click('#stickerToggleBtn');
      const state = await page.evaluate(() => StickerFX.status());
      assert.equal(state.enabled, true);
      assert.ok(state.cooldownMs > 59000 && state.cooldownMs <= 60000);
      await page.screenshot({ path: path.join(ARTIFACTS, 'preview-controls.png') });
      await page.evaluate(() => __advance(60001));
      await page.click('.hot'); await settle(page);
      assert.equal(await page.evaluate(() => StickerFX.status().playing), true);
    });
    await test('file:// preview supports coordinated playback, OFF and refresh', async page => {
      assert.equal(await page.evaluate(() => !!navigator.locks?.request), true);
      await page.evaluate(() => StickerFX.play()); await settle(page);
      assert.equal(await page.evaluate(() => StickerFX.status().playing), true);
      await page.click('#stickerToggleBtn');
      assert.equal(await page.evaluate(() => StickerFX.status().playing), false);
      await page.reload({ waitUntil: 'load' });
      assert.equal(await page.evaluate(() => StickerFX.status().enabled), false);
      assert.equal(await page.evaluate(() => StickerFX.play()), false);
    }, pathToFileURL(path.join(ROOT, 'sticker-fx/preview.html')).href);
    assert.deepEqual(errors, []);
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    fs.writeFileSync(path.join(ARTIFACTS, 'race-results.json'), JSON.stringify(results, null, 2));
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(err => { console.error(err); process.exitCode = 1; });
