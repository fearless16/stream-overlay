'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { summarize, createRecorder, parseProcesses, readSession } = require('../dual-format/soak.cjs');

const S = 5_000;
const MIN = 60_000;

// One feed at 5-second steps. OBS counters are cumulative; `rates(t)` gives this instant's behaviour.
function feedRows(count, rates) {
  const zero = () => ({ frames: 0, drops: 0, encoderTotal: 0, encoderSkipped: 0, renderTotal: 0, renderSkipped: 0 });
  let c = zero();
  const rows = [];
  for (let i = 0; i < count; i++) {
    const r = rates(i * S);
    if (r.reset) c = zero();
    if (r.sending) {
      c.frames += 150;
      c.drops += 150 * (r.dropPct ?? 0) / 100;
      c.encoderTotal += 150;
      c.encoderSkipped += 150 * (r.encPct ?? 0) / 100;
    }
    c.renderTotal += 150;
    c.renderSkipped += 150 * (r.renderPct ?? 0) / 100;
    rows.push({ state: r.state ?? (r.sending ? 'Healthy' : 'Idle'), sending: !!r.sending, fps: r.fps ?? 30,
      kbps: r.sending ? (r.kbps ?? 6000) : 0, ramMiB: r.ram ?? 1000, ...c });
  }
  return rows;
}

// A session: baseline (horizontal only) first, then dual. Rates per feed come from functions of absolute time.
function session({ baselineMin = 0, dualMin = 0, h = () => ({}), v = () => ({}), browser = () => 'healthy',
  rss = () => ({ chat: 80, control: 60 }), marks = [] } = {}) {
  const dualStart = baselineMin * MIN;
  const count = Math.round(((baselineMin + dualMin) * MIN) / S);
  const inDual = t => t >= dualStart;
  const hRows = feedRows(count, t => ({ sending: true, ...h(t) }));
  const vRows = feedRows(count, t => (inDual(t) ? { sending: true, ram: 900, kbps: 4000, ...v(t) } : { sending: false, ...v(t) }));
  const samples = Array.from({ length: count }, (_, i) => {
    const t = i * S;
    return { t, phase: inDual(t) ? 'dual' : 'baseline', h: hRows[i], v: vRows[i], browser: browser(t), rss: rss(t) };
  });
  const events = marks.map(m => ({ t: m.t, type: 'mark', text: m.text }));
  return { samples, events };
}

const check = (t, text = 'check ok lip sync and previews') => ({ t, text });
const stop = t => ({ t, text: 'stop both feeds' });
const gate = (result, id) => result.gates.find(g => g.id === id);

// 30 minutes horizontal-only, then 100 minutes dual, one operator check at dual+60, stop at the end.
const cleanMarks = [check(90 * MIN), stop(130 * MIN)];
const clean = (extra = {}) => session({ baselineMin: 30, dualMin: 100, marks: cleanMarks, ...extra });

test('a clean baseline and dual run passes every gate', () => {
  const { samples, events } = clean();
  const result = summarize(samples, events);
  assert.equal(result.verdict, 'PASS', JSON.stringify(result.gates, null, 1));
});

test('a 5-minute 1% network drop on portrait fails the rolling five-minute rate gate', () => {
  const drop = t => (t >= 60 * MIN && t < 65 * MIN ? { dropPct: 1 } : {});
  const { samples, events } = clean({ v: drop });
  const result = summarize(samples, events);
  assert.equal(gate(result, 'rates-v').status, 'FAIL', gate(result, 'rates-v').detail);
  assert.equal(gate(result, 'rates-h').status, 'PASS');
  assert.equal(result.verdict, 'FAIL');
});

test('the same drop inside a declared fault window is excluded from the rate gate', () => {
  const drop = t => (t >= 60 * MIN && t < 65 * MIN ? { dropPct: 1 } : {});
  const marks = [...cleanMarks, { t: 60 * MIN, text: 'fault-begin portrait mic test' }, { t: 65 * MIN, text: 'fault-end' }];
  const { samples, events } = clean({ v: drop, marks });
  const result = summarize(samples, events);
  assert.equal(gate(result, 'rates-v').status, 'PASS', gate(result, 'rates-v').detail);
});

test('portrait going down for 2 minutes with no fault marked is an unexplained disconnect', () => {
  const down = t => (t >= 70 * MIN && t < 72 * MIN ? { sending: false, state: 'Idle' } : {});
  const { samples, events } = clean({ v: down });
  const result = summarize(samples, events);
  assert.equal(gate(result, 'continuity-v').status, 'FAIL');
  assert.match(gate(result, 'continuity-v').detail, /1 unexplained/);
});

test('the same portrait outage inside fault markers is reported as deliberate, not a failure', () => {
  const down = t => (t >= 70 * MIN && t < 72 * MIN ? { sending: false, state: 'Idle' } : {});
  const marks = [...cleanMarks, { t: 70 * MIN, text: 'fault-begin portrait camera unplugged' }, { t: 72 * MIN, text: 'fault-end' }];
  const { samples, events } = clean({ v: down, marks });
  const result = summarize(samples, events);
  assert.equal(gate(result, 'continuity-v').status, 'PASS', gate(result, 'continuity-v').detail);
});

test('a portrait heartbeat missing for 60 seconds fails, and a 20-second blip does not', () => {
  const longGap = t => (t >= 70 * MIN && t < 71 * MIN ? 'waiting' : 'healthy');
  const shortGap = t => (t >= 70 * MIN && t < 70 * MIN + 20 * 1000 ? 'waiting' : 'healthy');
  const bad = summarize(...Object.values(clean({ browser: longGap })));
  assert.equal(gate(bad, 'heartbeat').status, 'FAIL', gate(bad, 'heartbeat').detail);
  const ok = summarize(...Object.values(clean({ browser: shortGap })));
  assert.equal(gate(ok, 'heartbeat').status, 'PASS', gate(ok, 'heartbeat').detail);
});

test('horizontal RAM growing about 16% over the run fails the growth gate; a flat trend passes', () => {
  const rising = session({ baselineMin: 30, dualMin: 100, marks: cleanMarks, h: t => ({ ram: 1000 + 3 * (t / MIN) }) });
  assert.equal(gate(summarize(rising.samples, rising.events), 'growth').status, 'FAIL');
  const gentle = session({ baselineMin: 30, dualMin: 100, marks: cleanMarks, h: t => ({ ram: 1000 + (t / MIN) }) });
  assert.equal(gate(summarize(gentle.samples, gentle.events), 'growth').status, 'PASS');
});

test('horizontal dropping below its baseline frame rate fails the baseline gate', () => {
  const slow = session({ baselineMin: 30, dualMin: 100, marks: cleanMarks, h: t => (t >= 30 * MIN ? { fps: 27 } : {}) });
  assert.equal(gate(summarize(slow.samples, slow.events), 'baseline').status, 'FAIL');
  const close = session({ baselineMin: 30, dualMin: 100, marks: cleanMarks, h: t => (t >= 30 * MIN ? { fps: 29 } : {}) });
  assert.equal(gate(summarize(close.samples, close.events), 'baseline').status, 'PASS');
});

test('a short dual run is insufficient for the growth and check gates rather than a pass', () => {
  const short = session({ baselineMin: 30, dualMin: 20 });
  const result = summarize(short.samples, short.events);
  assert.equal(gate(result, 'growth').status, 'INSUFFICIENT');
  assert.equal(gate(result, 'checks').status, 'INSUFFICIENT');
  assert.equal(result.verdict, 'INCOMPLETE');
});

test('a lip-sync problem marked during the run fails the operator checks gate', () => {
  const { samples, events } = clean({ marks: [...cleanMarks, { t: 80 * MIN, text: 'check bad lip sync drifts 200 ms' }] });
  const result = summarize(samples, events);
  assert.equal(gate(result, 'checks').status, 'FAIL');
});

test('samples after the intended stop are not judged, so a clean stop is not an outage', () => {
  const afterStop = t => (t >= 90 * MIN ? { sending: false, state: 'Idle' } : {});
  const marks = [check(60 * MIN), stop(90 * MIN)];
  const { samples, events } = session({ baselineMin: 30, dualMin: 100, marks, v: afterStop });
  const result = summarize(samples, events);
  assert.equal(gate(result, 'continuity-v').status, 'PASS', gate(result, 'continuity-v').detail);
});

test('no dual phase yet gives an incomplete verdict instead of throwing', () => {
  const only = session({ baselineMin: 30 });
  const result = summarize(only.samples, only.events);
  assert.equal(result.verdict, 'INCOMPLETE');
  assert.equal(gate(result, 'continuity-h').status, 'INSUFFICIENT');
});

test('a full six-hour clean run with hourly checks passes, and is summarized quickly', () => {
  const marks = [1, 2, 3, 4, 5, 6].map(h => check((30 + 60 * h) * MIN)).concat([stop(390 * MIN)]);
  const { samples, events } = session({ baselineMin: 30, dualMin: 360, marks });
  const started = Date.now();
  const result = summarize(samples, events);
  assert.equal(result.verdict, 'PASS', JSON.stringify(result.gates, null, 1));
  assert.ok(Date.now() - started < 5000, 'summary of a six-hour run should take well under five seconds');
});

// ---- recorder --------------------------------------------------------------

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soak-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A feed double that only answers inspect(). Any other call throws, so the recorder cannot change OBS.
function readOnlyFeed(label, extra = {}) {
  let inspected = 0;
  const feed = {
    label,
    get inspected() { return inspected; },
    inspect: async () => { inspected += 1; return { state: 'Healthy', sending: true, fps: 30, password: 'must-not-be-recorded', ...extra }; },
    call: () => { throw new Error('the recorder must not call OBS directly'); },
    disconnect: () => { throw new Error('the recorder must not disconnect feeds'); },
  };
  return feed;
}

test('the recorder tags samples with the phase file and records only whitelisted fields', async t => {
  const dir = tmpDir(t);
  const horizontal = readOnlyFeed('horizontal');
  const vertical = readOnlyFeed('vertical', { sending: false, state: 'Idle' });
  const recorder = createRecorder({ horizontal, vertical, browserHealth: async () => null, dir, now: () => 1_000 });
  fs.writeFileSync(path.join(dir, 'phase.txt'), 'dual');
  const record = await recorder.tick();
  assert.equal(record.phase, 'dual');
  assert.equal(record.browser, 'offline');
  assert.equal(horizontal.inspected, 1);
  const { samples, events } = readSession(dir);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].h.password, undefined, 'secrets never reach the log');
  assert.equal(samples[0].v.state, 'Idle');
  assert.ok(events.some(e => e.type === 'phase' && e.name === 'dual'));
});

test('an unknown phase name is recorded as unset', async t => {
  const dir = tmpDir(t);
  const recorder = createRecorder({ horizontal: readOnlyFeed('h'), vertical: readOnlyFeed('v'), browserHealth: async () => null, dir, now: () => 1 });
  fs.writeFileSync(path.join(dir, 'phase.txt'), 'rehearsal-but-typo');
  assert.equal((await recorder.tick()).phase, 'unset');
});

test('samples rotate into bounded parts and read back in order', async t => {
  const dir = tmpDir(t);
  let now = 0;
  const recorder = createRecorder({ horizontal: readOnlyFeed('h'), vertical: readOnlyFeed('v'), browserHealth: async () => null, dir, now: () => now, maxBytes: 400 });
  for (let i = 0; i < 6; i++) { now = i * S; await recorder.tick(); }
  const parts = fs.readdirSync(dir).filter(n => /^samples-\d{3}\.jsonl$/.test(n));
  assert.ok(parts.length > 1, 'a small byte cap should split the samples into parts');
  const { samples } = readSession(dir);
  assert.deepEqual(samples.map(s => s.t), [0, 1, 2, 3, 4, 5].map(i => i * S));
});

test('process memory is sampled about once a minute, not on every five-second tick', async t => {
  const dir = tmpDir(t);
  let now = 0;
  let calls = 0;
  const recorder = createRecorder({ horizontal: readOnlyFeed('h'), vertical: readOnlyFeed('v'), browserHealth: async () => null, dir,
    now: () => now, processEveryMs: MIN, sampleProcesses: async () => { calls += 1; return { chat: 70, control: 50 }; } });
  for (let i = 0; i <= 12; i++) { now = i * S; await recorder.tick(); }
  assert.equal(calls, 2, 'one call at the start and one a minute later');
});

test('process listing keeps chat-bridge and control memory and ignores other node processes', () => {
  const text = JSON.stringify([
    { ProcessId: 10, CommandLine: 'node C:\\repo\\yt-chat-server.js', WorkingSetSize: 100 * 1048576 },
    { ProcessId: 11, CommandLine: 'node C:\\repo\\dual-format\\control.cjs', WorkingSetSize: 50 * 1048576 },
    { ProcessId: 12, CommandLine: 'node C:\\repo\\youtube-bot\\bot.js', WorkingSetSize: 999 * 1048576 },
  ]);
  assert.deepEqual(parseProcesses(text), { chat: 100, control: 50 });
  assert.deepEqual(parseProcesses(JSON.stringify({ ProcessId: 1, CommandLine: 'node x.js', WorkingSetSize: 1 })), { chat: null, control: null });
  assert.equal(parseProcesses('not json'), null);
});

test('a torn last line from an interrupted write is skipped, not fatal', t => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'samples-000.jsonl'), '{"t":0,"phase":"dual"}\n{"t":5000,"pha');
  const { samples } = readSession(dir);
  assert.deepEqual(samples.map(s => s.t), [0]);
});
