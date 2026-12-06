'use strict';
// Relay lifecycle tests with a fake child_process (no ffmpeg/ffprobe needed).
// Run: node --test --test-force-exit tests/multistream-relay.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const cp = require('child_process');

const spawned = []; // every fake process, in spawn order
cp.spawn = (cmd, args) => {
  const p = new EventEmitter();
  p.cmd = cmd;
  p.args = args;
  p.stdout = new EventEmitter();
  p.stderr = new EventEmitter();
  p.killed = false;
  p.kill = () => { p.killed = true; };
  spawned.push(p);
  return p;
};

// Required AFTER the patch: Platform destructures spawn at load time.
const Platform = require('../multistream/Platform');
const Instagram = require('../multistream/platforms/instagram');

const cfg = { enabled: true, url: 'rtmp://x/app', key: 'k', maxHeight: 1080, maxBitrateK: 6000 };
const IN = 'rtmp://127.0.0.1/live/obs';
const make = () => { spawned.length = 0; return new Platform('T', cfg, IN, { mode: 'auto' }); };
const probes = () => spawned.filter((p) => p.cmd === 'ffprobe');
const relays = () => spawned.filter((p) => p.cmd === 'ffmpeg');
const answerProbe = (p) => {
  p.stdout.emit('data', JSON.stringify({ streams: [{ codec_name: 'h264', width: 3840, height: 2160, avg_frame_rate: '60/1', bit_rate: '20000000' }] }));
  p.emit('close', 0);
};

test('stop() while the probe runs never launches ffmpeg', () => {
  const p = make();
  p.start();
  assert.equal(probes().length, 1);
  p.stop();
  answerProbe(probes()[0]);
  return new Promise((r) => setImmediate(r)).then(() => {
    assert.equal(relays().length, 0, 'a stale probe must not spawn a relay');
    assert.equal(p.active, false);
  });
});

test('stop() then start() during a probe yields exactly one relay', async () => {
  const p = make();
  p.start();
  p.stop();
  p.start();
  assert.equal(probes().length, 2);
  answerProbe(probes()[0]); // the stale one finishes first
  answerProbe(probes()[1]);
  await new Promise((r) => setImmediate(r));
  assert.equal(relays().length, 1);
  p.stop();
});

test('an old ffmpeg dying after stop()/start() does not clobber or duplicate the new relay', async () => {
  const p = make();
  p.start();
  answerProbe(probes()[0]);
  await new Promise((r) => setImmediate(r));
  const oldRelay = relays()[0];
  p.stop();
  assert.equal(oldRelay.killed, true);
  p.start();
  answerProbe(probes()[1]);
  await new Promise((r) => setImmediate(r));
  const newRelay = relays()[1];
  assert.ok(newRelay, 'second relay started');

  oldRelay.emit('close', null); // the killed one finally exits
  assert.equal(p.process, newRelay, 'current process handle must survive');
  assert.equal(p._reconnectTimer, null, 'no reconnect may be scheduled for a stale process');
  assert.equal(relays().length, 2);
  p.stop();
});

test('repeated failure schedules one reconnect timer at a time', async () => {
  const p = make();
  p.start();
  answerProbe(probes()[0]);
  await new Promise((r) => setImmediate(r));
  const r1 = relays()[0];
  r1.emit('error', new Error('spawn ffmpeg ENOENT'));
  const t1 = p._reconnectTimer;
  assert.ok(t1);
  p._scheduleReconnect(); // a second failure path must replace, not stack, the timer
  assert.notEqual(p._reconnectTimer, t1);
  assert.equal(p._reconnectAttempts, 2);
  p.stop();
  assert.equal(p._reconnectTimer, null);
});

test('backoff counter is not reset by an immediate burst of output', () => {
  const p = make();
  p._reconnectAttempts = 3;
  p._spawnedAt = Date.now();
  p._recordStats('frame=  60 fps= 60 q=28.0 size=  500kB time=00:00:01.00 bitrate=4000.0kbits/s speed=1.0x');
  assert.equal(p._reconnectAttempts, 3);
  p._spawnedAt = Date.now() - 31000;
  p._recordStats('frame= 600 fps= 60 q=28.0 size= 5000kB time=00:00:10.00 bitrate=4000.0kbits/s speed=1.0x');
  assert.equal(p._reconnectAttempts, 0);
});

test('instagram: even-width 9:16 crop, 1080x1920, honoured keyframe interval', () => {
  const ig = new Instagram({ enabled: true, url: 'rtmps://i/rtmp', key: 'k' }, IN, { encoder: 'h264_amf' });
  const a = ig.getFfmpegArgs().join(' ');
  assert.match(a, /crop=trunc\(ih\*9\/16\/2\)\*2:ih,scale=1080:1920/);
  assert.match(a, /-usage lowlatency_high_quality/);
  assert.doesNotMatch(a, /ultralowlatency/);
  assert.match(a, /-g 60/);
  assert.match(a, /-r 30/);
  assert.match(a, /-f flv rtmps:\/\/i\/rtmp\/k$/);
});
