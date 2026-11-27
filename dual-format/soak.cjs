'use strict';

// Soak harness for the dual-stream rehearsal (docs/obs-dual-format-plan.md, section 7, gate 3).
// The recorder only reads: it calls inspect() on each feed, reads the portrait health endpoint and
// samples process memory. It never starts, stops or changes a feed. The summary judges the gates
// from the recorded samples and the operator's marks. Thresholds marked "assumed" are not in the
// plan; they are the defaults used here and are described in docs/dual-live-soak.md.

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const MIN = 60_000;
const SAMPLE_MS = 5_000;
const PROCESS_MS = MIN;
const ROTATE_BYTES = 8 * 1024 * 1024;
const WARMUP_MS = 10 * MIN;        // assumed: the first ten minutes of the dual phase are not steady state
const WINDOW_MS = 5 * MIN;         // plan: rolling five-minute windows
const LIMIT_PCT = 0.5;             // plan: under 0.5% per category
const BLIP_MS = 15_000;            // assumed: a down run shorter than this is a read blip, not a disconnect
const HEARTBEAT_GAP_MS = 30_000;   // assumed: portrait heartbeat missing this long is a gap
const RAM_WINDOW_MS = 30 * MIN;    // assumed: the first and last thirty minutes are compared
const RAM_GROWTH_PCT = 10;         // assumed
const FPS_TOLERANCE = 2;           // assumed: horizontal mean fps may fall at most this far below baseline
const KBPS_RATIO = 0.85;           // assumed: horizontal mean kbps at least this share of baseline
const CHECK_EVERY_MS = 60 * MIN;   // assumed: one operator check per hour
const PHASES = new Set(['baseline', 'dual', 'idle']);
const ROOT = path.join(process.env.LOCALAPPDATA || '.', 'StreamOverlay', 'soak');
const FIELDS = ['state', 'reason', 'error', 'sending', 'scene', 'kbps', 'fps', 'targetFps', 'bytes', 'frames', 'drops',
  'renderTotal', 'renderSkipped', 'encoderTotal', 'encoderSkipped', 'cpu', 'ramMiB', 'micMuted', 'virtualCam', 'picture', 'fullBleed'];
const GATES = [
  ['continuity-h', 'Horizontal stays sending'],
  ['continuity-v', 'Portrait stays sending'],
  ['heartbeat', 'Portrait chat-overlay heartbeat'],
  ['rates-h', 'Horizontal drop and lag rates (five-minute windows)'],
  ['rates-v', 'Portrait drop and lag rates (five-minute windows)'],
  ['baseline', 'Horizontal within its own baseline'],
  ['growth', 'Memory growth after warmup'],
  ['checks', 'Operator checks (lip sync, previews, chat)'],
];
const NOT_MEASURED = [
  'Browser-source DOM and socket growth: the recorder does not open the browser sources. Check them by hand near the end.',
  'Lip sync and visible glitches: judged by you at each check, recorded as "check ok" or "check bad" marks.',
  'YouTube ingest health: confirm each event in Studio at every hourly check. The recorder only sees OBS.',
  'Chat-bridge socket count: the bridge does not expose it.',
];
const CATEGORIES = [
  { key: 'network', num: 'drops', den: 'frames', label: 'network drops' },
  { key: 'encoder', num: 'encoderSkipped', den: 'encoderTotal', label: 'encoder lag' },
  { key: 'render', num: 'renderSkipped', den: 'renderTotal', label: 'render lag' },
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const word = text => String(text || '').trim().split(/\s+/)[0];
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (x, places = 2) => Math.round(x * 10 ** places) / 10 ** places;
const minutes = ms => round(ms / MIN, 1);
const clock = t => (t == null ? 'n/a' : new Date(t).toTimeString().slice(0, 8));
const gate = (id, name, status, detail) => ({ id, name, status, detail });

function compact(sample) {
  if (!sample) return null;
  return Object.fromEntries(FIELDS.filter(key => sample[key] !== undefined).map(key => [key, sample[key]]));
}

// ---- recorder --------------------------------------------------------------

function parseProcesses(text) {
  let list;
  try { list = JSON.parse(text || 'null'); } catch { return null; }
  const items = Array.isArray(list) ? list : list ? [list] : [];
  const memory = { chat: null, control: null };
  for (const item of items) {
    const command = item?.CommandLine || '';
    const mb = Number(item?.WorkingSetSize) / 1048576;
    if (!Number.isFinite(mb)) continue;
    const key = /yt-chat-server\.js/.test(command) ? 'chat' : /dual-format[\\/]control\.cjs/.test(command) ? 'control' : null;
    if (key) memory[key] = round((memory[key] ?? 0) + mb, 1);
  }
  return memory;
}

// Only the tag and working-set size leave this function. Command lines are not stored.
function sampleProcesses() {
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | Select-Object ProcessId,CommandLine,WorkingSetSize | ConvertTo-Json -Compress';
  return new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 10_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    (error, stdout) => resolve(error ? null : parseProcesses(stdout))));
}

function createRecorder({ horizontal, vertical, browserHealth, sampleProcesses: readProcesses = async () => null, dir,
  now = Date.now, maxBytes = ROTATE_BYTES, processEveryMs = PROCESS_MS }) {
  fs.mkdirSync(dir, { recursive: true });
  let part = 0;
  let bytes = 0;
  let phase = null;
  let lastProcess = -Infinity;
  const event = obj => fs.appendFileSync(path.join(dir, 'events.jsonl'), `${JSON.stringify({ t: now(), ...obj })}\n`);
  function readPhase() {
    try {
      const name = fs.readFileSync(path.join(dir, 'phase.txt'), 'utf8').trim();
      return PHASES.has(name) ? name : 'unset';
    } catch { return 'unset'; }
  }
  function writeSample(line) {
    const size = Buffer.byteLength(line);
    if (bytes > 0 && bytes + size > maxBytes) { part += 1; bytes = 0; }
    fs.appendFileSync(path.join(dir, `samples-${String(part).padStart(3, '0')}.jsonl`), line);
    bytes += size;
  }
  async function tick() {
    const t = now();
    const current = readPhase();
    if (current !== phase) { phase = current; event({ type: 'phase', name: current }); }
    const [h, v, browser] = await Promise.all([horizontal.inspect(), vertical.inspect(), browserHealth()]);
    const record = { t, phase, h: compact(h), v: compact(v), browser: browser?.status ?? 'offline',
      browserAgeMs: browser?.browserAgeMs ?? null, browsers: browser?.browsers ?? null };
    if (t - lastProcess >= processEveryMs) { lastProcess = t; record.rss = await readProcesses(); }
    writeSample(`${JSON.stringify(record)}\n`);
    return record;
  }
  return { tick, event, dir, readPhase };
}

function startSession(root, phaseName) {
  const dir = path.join(root, new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'current.txt'), dir);
  if (phaseName) fs.writeFileSync(path.join(dir, 'phase.txt'), phaseName);
  return dir;
}

function currentDir() {
  if (process.env.SOAK_DIR) return process.env.SOAK_DIR;
  try { return fs.readFileSync(path.join(ROOT, 'current.txt'), 'utf8').trim(); } catch {
    throw new Error('No soak session yet. Start one with: node dual-format/soak.cjs record');
  }
}

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }   // a torn last line from an interrupted write
  });
}

function readSession(dir) {
  const parts = fs.readdirSync(dir).filter(name => /^samples-\d{3}\.jsonl$/.test(name)).sort();
  return { samples: parts.flatMap(name => readLines(path.join(dir, name))), events: readLines(path.join(dir, 'events.jsonl')) };
}

// ---- summary ---------------------------------------------------------------

// A run of rows that satisfy isDown, with its duration counted from the first to the last row.
function episodes(rows, isDown) {
  const out = [];
  let open = null;
  for (const row of rows) {
    if (isDown(row)) {
      if (!open) open = { from: row.t, to: row.t, samples: 0 };
      open.to = row.t;
      open.samples += 1;
    } else if (open) { out.push(open); open = null; }
  }
  if (open) out.push(open);
  return out.map(e => ({ ...e, ms: e.to - e.from + SAMPLE_MS }));
}

function faultWindows(marks) {
  const out = [];
  let open = null;
  for (const m of marks) {
    const w = word(m.text);
    if (w === 'fault-begin' && !open) open = { from: m.t, to: Infinity, label: m.text };
    else if (w === 'fault-end' && open) { open.to = m.t; out.push(open); open = null; }
  }
  if (open) out.push(open);
  return out;
}

const inFault = (e, faults) => faults.some(f => e.from <= f.to && e.to >= f.from);

function continuityGate(id, label, key, rows, faults) {
  const first = rows.find(r => r[key]?.sending === true);
  if (!first) return gate(id, `${label} stays sending`, 'INSUFFICIENT', 'never sent during the dual phase');
  const active = rows.filter(r => r.t >= first.t);
  const down = episodes(active, r => r[key]?.sending !== true || r[key].state === 'Offline' || r[key].state === 'Recovering');
  const real = down.filter(e => e.ms >= BLIP_MS);
  const unexplained = real.filter(e => !inFault(e, faults));
  const deliberate = real.length - unexplained.length;
  const blips = down.length - real.length;
  const first1 = unexplained[0];
  const detail = `${unexplained.length} unexplained down episode(s) of 15 s or more`
    + (first1 ? `, first at ${clock(first1.from)} for ${minutes(first1.ms)} min` : '')
    + `; ${deliberate} inside fault windows; ${blips} read blip(s) under 15 s`;
  return gate(id, `${label} stays sending`, unexplained.length ? 'FAIL' : 'PASS', detail);
}

function heartbeatGate(rows, faults) {
  const first = rows.find(r => r.v?.sending === true);
  if (!first) return gate('heartbeat', 'Portrait chat-overlay heartbeat', 'INSUFFICIENT', 'portrait never sent during the dual phase');
  const active = rows.filter(r => r.t >= first.t);
  const gaps = episodes(active, r => r.v?.sending === true && r.browser !== 'healthy').filter(e => e.ms >= HEARTBEAT_GAP_MS);
  const unexplained = gaps.filter(e => !inFault(e, faults));
  return gate('heartbeat', 'Portrait chat-overlay heartbeat', unexplained.length ? 'FAIL' : 'PASS',
    `${unexplained.length} unexplained gap(s) of ${HEARTBEAT_GAP_MS / 1000} s or more while sending; limit 0`);
}

// Rolling five-minute windows that lie wholly after warmup, inside one stream session, and outside fault windows.
function rollingWindows(rows, key, faults, from) {
  const worst = Object.fromEntries(CATEGORIES.map(c => [c.key, { max: null, at: null }]));
  let evaluated = 0;
  let j = 0;
  for (let i = 0; i < rows.length; i++) {
    const end = rows[i];
    const target = end.t - WINDOW_MS;
    while (j < i && rows[j + 1].t <= target) j += 1;
    const start = rows[j];
    if (start.t > target || start.t < from) continue;
    if (faults.some(f => end.t >= f.from && start.t <= f.to)) continue;
    const span = rows.slice(j, i + 1).map(r => r[key]);
    if (!span.every(s => s && s.sending === true)) continue;
    let counted = false;
    for (const c of CATEGORIES) {
      const series = span.map(s => [s[c.num], s[c.den]]);
      if (!series.every(([n, d]) => isNum(n) && isNum(d))) continue;
      // Counters only grow within one stream session. A restart resets them, so any decrease voids the window.
      const grows = series.every((point, k) => k === 0 || (point[0] >= series[k - 1][0] && point[1] >= series[k - 1][1]));
      if (!grows) continue;
      const denominator = series[series.length - 1][1] - series[0][1];
      if (!(denominator > 0)) continue;
      const pct = 100 * (series[series.length - 1][0] - series[0][0]) / denominator;
      counted = true;
      if (worst[c.key].max === null || pct > worst[c.key].max) worst[c.key] = { max: pct, at: end.t };
    }
    if (counted) evaluated += 1;
  }
  return { evaluated, worst };
}

function rateGate(id, label, rows, key, faults, from) {
  const name = `${label} drop and lag rates (five-minute windows)`;
  const { evaluated, worst } = rollingWindows(rows, key, faults, from);
  if (!evaluated) return gate(id, name, 'INSUFFICIENT', 'no complete five-minute window while sending after warmup');
  const failing = CATEGORIES.some(c => worst[c.key].max !== null && worst[c.key].max >= LIMIT_PCT);
  const parts = CATEGORIES.map(c => (worst[c.key].max === null ? `${c.label} n/a`
    : `${c.label} worst ${round(worst[c.key].max, 2)}% at ${clock(worst[c.key].at)}`));
  return gate(id, name, failing ? 'FAIL' : 'PASS', `${evaluated} windows; ${parts.join('; ')}; limit under ${LIMIT_PCT}%`);
}

// Average rates for one feed over contiguous rows. Drop share pools only consecutive pairs with valid counters.
function steadyRates(rows, key) {
  const sending = rows.filter(r => r[key]?.sending === true);
  if (!sending.length) return null;
  let frames = 0;
  let drops = 0;
  for (let k = 1; k < rows.length; k++) {
    const a = rows[k - 1][key];
    const b = rows[k][key];
    if (a?.sending === true && b?.sending === true && [a.frames, b.frames, a.drops, b.drops].every(isNum)
        && b.frames >= a.frames && b.drops >= a.drops) {
      frames += b.frames - a.frames;
      drops += b.drops - a.drops;
    }
  }
  return {
    fps: mean(sending.map(r => r[key].fps).filter(isNum)),
    kbps: mean(sending.map(r => r[key].kbps).filter(isNum)),
    drop: frames > 0 ? (100 * drops) / frames : null,
  };
}

function baselineGate(baselineRows, steadyRows) {
  const base = steadyRates(baselineRows, 'h');
  const dual = steadyRates(steadyRows, 'h');
  if (!base || !base.fps || !dual || dual.fps === null) {
    return gate('baseline', 'Horizontal within its own baseline', 'INSUFFICIENT', 'needs ten minutes of steady horizontal baseline and dual data');
  }
  const fpsOk = dual.fps >= base.fps - FPS_TOLERANCE;
  const kbpsOk = dual.kbps === null || base.kbps === null || dual.kbps >= KBPS_RATIO * base.kbps;
  const dropOk = dual.drop === null || base.drop === null || dual.drop <= base.drop + LIMIT_PCT;
  const detail = `fps ${round(base.fps, 1)} → ${round(dual.fps, 1)} (tolerance ${FPS_TOLERANCE}); `
    + `kbps ${round(base.kbps ?? 0, 0)} → ${round(dual.kbps ?? 0, 0)} (at least ${KBPS_RATIO * 100}%); `
    + `network drop ${round(base.drop ?? 0, 2)}% → ${round(dual.drop ?? 0, 2)}% (margin ${LIMIT_PCT} points)`;
  return gate('baseline', 'Horizontal within its own baseline', fpsOk && kbpsOk && dropOk ? 'PASS' : 'FAIL', detail);
}

function growthGate(dualRows, dualStart, dualEnd) {
  const name = 'Memory growth after warmup';
  const from = dualStart + WARMUP_MS;
  if (dualEnd - from < 2 * RAM_WINDOW_MS) {
    return gate('growth', name, 'INSUFFICIENT', `needs ${minutes(WARMUP_MS + 2 * RAM_WINDOW_MS)} minutes of dual phase; have ${minutes(dualEnd - dualStart)}`);
  }
  const first = dualRows.filter(r => r.t >= from && r.t < from + RAM_WINDOW_MS);
  const last = dualRows.filter(r => r.t > dualEnd - RAM_WINDOW_MS && r.t <= dualEnd);
  const series = [
    ['horizontal OBS', r => r.h?.ramMiB],
    ['portrait OBS', r => r.v?.ramMiB],
    ['chat bridge', r => r.rss?.chat],
    ['control page', r => r.rss?.control],
  ];
  const parts = [];
  let measured = 0;
  let failing = false;
  for (const [label, get] of series) {
    const a = mean(first.map(get).filter(isNum));
    const b = mean(last.map(get).filter(isNum));
    if (a === null || b === null || a <= 0) { parts.push(`${label} not measured`); continue; }
    measured += 1;
    const growth = (100 * (b - a)) / a;
    if (growth > RAM_GROWTH_PCT) failing = true;
    parts.push(`${label} ${round(a, 0)} → ${round(b, 0)} MiB (${round(growth, 1)}%)`);
  }
  if (!measured) return gate('growth', name, 'INSUFFICIENT', parts.join('; '));
  return gate('growth', name, failing ? 'FAIL' : 'PASS', `${parts.join('; ')}; limit +${RAM_GROWTH_PCT}%`);
}

function checksGate(marks, dualStart, dualEnd) {
  const inside = marks.filter(m => m.t >= dualStart && m.t <= dualEnd);
  const ok = inside.filter(m => /^check ok\b/.test(m.text)).length;
  const bad = inside.filter(m => /^check bad\b/.test(m.text));
  const required = Math.max(1, Math.floor((dualEnd - dualStart) / CHECK_EVERY_MS));
  if (bad.length) {
    return gate('checks', 'Operator checks (lip sync, previews, chat)', 'FAIL',
      `${bad.length} problem check(s); first at ${clock(bad[0].t)}: "${bad[0].text}"`);
  }
  if (ok < required) {
    return gate('checks', 'Operator checks (lip sync, previews, chat)', 'INSUFFICIENT',
      `${ok} of ${required} required hourly checks marked "check ok"`);
  }
  return gate('checks', 'Operator checks (lip sync, previews, chat)', 'PASS', `${ok} checks ok, none bad; required ${required}`);
}

function summarize(samples, events = []) {
  const rows = [...samples].sort((a, b) => a.t - b.t);
  const marks = events.filter(e => e.type === 'mark').sort((a, b) => a.t - b.t);
  const last = rows.length ? rows[rows.length - 1].t : 0;
  const faults = faultWindows(marks);
  const baselineFirst = rows.find(r => r.phase === 'baseline');
  const dualFirst = rows.find(r => r.phase === 'dual');
  const dualStart = dualFirst ? dualFirst.t : null;
  const stopMark = dualStart === null ? null : marks.find(m => m.t >= dualStart && word(m.text) === 'stop');
  const dualEnd = stopMark ? stopMark.t : last;
  const dual = dualStart === null ? [] : rows.filter(r => r.phase === 'dual' && r.t >= dualStart && r.t <= dualEnd);
  const steady = dualStart === null ? [] : dual.filter(r => r.t >= dualStart + WARMUP_MS);
  const baseline = baselineFirst ? rows.filter(r => r.phase === 'baseline' && r.t >= baselineFirst.t + WARMUP_MS) : [];

  const gates = dualStart === null
    ? GATES.map(([id, name]) => gate(id, name, 'INSUFFICIENT', 'no dual phase recorded yet'))
    : [
      continuityGate('continuity-h', 'Horizontal', 'h', dual, faults),
      continuityGate('continuity-v', 'Portrait', 'v', dual, faults),
      heartbeatGate(dual, faults),
      rateGate('rates-h', 'Horizontal', dual, 'h', faults, dualStart + WARMUP_MS),
      rateGate('rates-v', 'Portrait', dual, 'v', faults, dualStart + WARMUP_MS),
      baselineGate(baseline, steady),
      growthGate(dual, dualStart, dualEnd),
      checksGate(marks, dualStart, dualEnd),
    ];
  const verdict = gates.some(g => g.status === 'FAIL') ? 'FAIL'
    : gates.every(g => g.status === 'PASS') ? 'PASS' : 'INCOMPLETE';
  return {
    verdict,
    gates,
    notMeasured: NOT_MEASURED,
    facts: {
      samples: rows.length,
      baselineStarted: baselineFirst ? new Date(baselineFirst.t).toISOString() : null,
      dualStarted: dualStart === null ? null : new Date(dualStart).toISOString(),
      dualEnded: dualStart === null ? null : new Date(dualEnd).toISOString(),
      dualMinutes: dualStart === null ? 0 : minutes(dualEnd - dualStart),
      faultWindows: faults.length,
    },
  };
}

function formatReport(result, dir) {
  const lines = [`Soak summary: ${dir}`, `Verdict: ${result.verdict}`, ''];
  for (const g of result.gates) lines.push(`[${g.status}] ${g.name}: ${g.detail}`);
  lines.push('', 'Not measured by the recorder:', ...result.notMeasured.map(item => `  - ${item}`));
  return lines.join('\n');
}

// ---- commands --------------------------------------------------------------

async function record(args) {
  const { Feed, browserHealth } = require('./ops.cjs');
  const { mainRoot, root } = require('./setup.cjs');
  const phaseArg = args[0] === '--phase' ? args[1] : null;
  if (phaseArg && !PHASES.has(phaseArg)) throw new Error(`Phase must be one of: ${[...PHASES].join(', ')}`);
  const dir = startSession(ROOT, phaseArg);
  const horizontal = new Feed('horizontal', mainRoot, 4455);
  const vertical = new Feed('vertical', root, 4456);
  const recorder = createRecorder({ horizontal, vertical, browserHealth, sampleProcesses, dir });
  recorder.event({ type: 'started', dir });
  let stopping = false;
  const halt = () => { stopping = true; };
  process.on('SIGINT', halt);
  process.on('SIGTERM', halt);
  console.log(`Recording to ${dir}`);
  console.log(`Phase: ${recorder.readPhase()}. Change it with: node dual-format/soak.cjs phase baseline|dual|idle`);
  console.log('Ctrl+C stops this recorder only. Neither feed is stopped.');
  while (!stopping) {
    const started = Date.now();
    try { await recorder.tick(); } catch (error) { recorder.event({ type: 'error', message: String(error.message).slice(0, 200) }); }
    await sleep(Math.max(0, SAMPLE_MS - (Date.now() - started)));
  }
  await Promise.all([horizontal.disconnect(), vertical.disconnect()]);
  recorder.event({ type: 'stopped' });
  console.log(`Stopped. Summary: node dual-format/soak.cjs summary "${dir}"`);
}

function setPhase(name) {
  if (!PHASES.has(name)) throw new Error(`Phase must be one of: ${[...PHASES].join(', ')}`);
  fs.writeFileSync(path.join(currentDir(), 'phase.txt'), name);
  console.log(`Phase set to ${name}. Samples are tagged from the recorder's next tick (about 5 seconds).`);
}

function addMark(text) {
  const clean = String(text).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
  if (!clean) throw new Error('Usage: node dual-format/soak.cjs mark <text>');
  fs.appendFileSync(path.join(currentDir(), 'events.jsonl'), `${JSON.stringify({ t: Date.now(), type: 'mark', text: clean })}\n`);
  console.log(`Marked: ${clean}`);
}

function report(dir) {
  const { samples, events } = readSession(dir);
  const result = summarize(samples, events);
  fs.writeFileSync(path.join(dir, 'summary.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(formatReport(result, dir));
}

async function main(argv) {
  const [command, ...args] = argv;
  if (command === 'record') return record(args);
  if (command === 'phase') return setPhase(args[0]);
  if (command === 'mark') return addMark(args.join(' '));
  if (command === 'summary') return report(args[0] || currentDir());
  throw new Error('Usage: node dual-format/soak.cjs record [--phase baseline|dual|idle] | phase <name> | mark <text> | summary [dir]');
}

if (require.main === module) {
  main(process.argv.slice(2)).then(() => process.exit(0), error => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { summarize, createRecorder, parseProcesses, readSession, startSession, currentDir, formatReport, PHASES, ROOT };
