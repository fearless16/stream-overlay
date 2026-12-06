const { spawn } = require('child_process');

// Maximum reconnect delay: 60 seconds
const MAX_RECONNECT_DELAY_MS = 60000;
const BASE_RECONNECT_DELAY_MS = 5000;
const PROBE_TIMEOUT_MS = 12000;
const STATUS_LOG_EVERY_MS = 60000;
const HEALTHY_AFTER_MS = 30000;

function parseFps(rate) {
  const [n, d] = String(rate || '').split('/').map(Number);
  return n && d ? n / d : 0;
}

/**
 * Inspect the live OBS feed on the local RTMP hub. Resolves to
 * { codec, width, height, fps, bitrateK } (bitrateK is 0 when the stream does not say),
 * or null when the probe fails or times out.
 */
function probeInput(url) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    let p;
    try {
      p = spawn('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=codec_name,width,height,avg_frame_rate,bit_rate',
        '-of', 'json', url,
      ], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (_) { return resolve(null); }
    const timer = setTimeout(() => { try { p.kill(); } catch (_) {} finish(null); }, PROBE_TIMEOUT_MS);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => finish(null));
    p.on('close', () => {
      try {
        const s = JSON.parse(out).streams[0];
        finish({
          codec: s.codec_name,
          width: s.width,
          height: s.height,
          fps: parseFps(s.avg_frame_rate),
          bitrateK: s.bit_rate ? Math.round(Number(s.bit_rate) / 1000) : 0,
        });
      } catch (_) { finish(null); }
    });
  });
}

class Platform {
  /**
   * @param {string} name
   * @param {object} config  { enabled, url, key, maxHeight?, maxBitrateK? }
   * @param {string} inputStreamUrl
   * @param {object} [opts]  { mode: 'auto'|'copy'|'transcode', encoder, fps }
   */
  constructor(name, config, inputStreamUrl, opts = {}) {
    this.name = name;
    this.enabled = config.enabled;
    this.url = config.url;
    this.key = config.key;
    this.maxHeight = config.maxHeight || 1080;
    this.maxBitrateK = config.maxBitrateK || 6000;
    this.inputStreamUrl = inputStreamUrl;
    this.mode = opts.mode || 'auto';
    this.encoder = opts.encoder || 'h264_amf';
    this.fps = opts.fps || 60;
    this.process = null;
    this.isIntentionalStop = false;
    this.lastStats = null;
    this.lastInfo = null;
    this.relayMode = null; // 'copy' | 'transcode' once started
    this._starting = false;
    this._gen = 0; // bumped by start() and stop(); a probe that finishes under an old value is dropped
    this._spawnedAt = 0;
    this._reconnectAttempts = 0;
    this._reconnectTimer = null;
    this._lastStatusLog = 0;
  }

  /** True while an ffmpeg relay exists or is being prepared. */
  get active() {
    return this.process !== null || this._starting;
  }

  /** Copy is only safe when the feed already fits what the platform accepts. */
  shouldCopy(info) {
    if (this.mode === 'copy') return true;
    if (this.mode === 'transcode') return false;
    if (!info) return false; // cannot prove it fits: re-encode
    return info.codec === 'h264'
      && info.height > 0 && info.height <= this.maxHeight
      && info.fps > 0 && info.fps <= 60.5
      && info.bitrateK > 0 && info.bitrateK <= this.maxBitrateK * 1.05;
  }

  _outputUrl() {
    return `${this.url}/${this.key}`;
  }

  _commonOutput() {
    return ['-flvflags', 'no_duration_filesize', '-f', 'flv', this._outputUrl()];
  }

  _copyArgs() {
    return [
      '-hide_banner', '-fflags', '+genpts',
      '-i', this.inputStreamUrl,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-c', 'copy',
      ...this._commonOutput(),
    ];
  }

  // H.264 encoder flags with a fixed keyframe interval of `gop` frames.
  _encoderArgs(gop) {
    if (this.encoder === 'libx264') {
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high',
        '-x264-params', `nal-hrd=cbr:keyint=${gop}:min-keyint=${gop}:scenecut=0`];
    }
    // NOTE: -usage lowlatency / ultralowlatency silently ignore -g on AMD (one keyframe forever, which
    // the platforms reject); lowlatency_high_quality honours it. Verified: keyframes land exactly every 2 s.
    return ['-c:v', this.encoder, '-usage', 'lowlatency_high_quality', '-quality', 'quality',
      '-rc', 'cbr', '-profile:v', 'high', '-bf', '0', '-g', gop];
  }

  // Re-encode to what Twitch/Kick ingest accepts: H.264 High, <=1080p, CBR, 2 s keyframes, AAC.
  _transcodeArgs() {
    const b = `${this.maxBitrateK}k`;
    const gop = String(Math.round(this.fps * 2));
    const video = this._encoderArgs(gop);
    return [
      '-hide_banner', '-fflags', '+genpts',
      '-hwaccel', 'auto',
      '-i', this.inputStreamUrl,
      '-map', '0:v:0', '-map', '0:a:0?',
      // never upscale; keep aspect ratio; even width
      '-vf', `scale=-2:'min(ih,${this.maxHeight})':flags=bicubic,format=yuv420p`,
      '-r', String(this.fps),
      ...video,
      '-b:v', b, '-maxrate', b, '-bufsize', `${this.maxBitrateK * 2}k`,
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
      ...this._commonOutput(),
    ];
  }

  // Derived classes can override this to add custom FFmpeg arguments
  // e.g., Instagram requires 9:16 aspect ratio so it might need a scale filter
  getFfmpegArgs(info = this.lastInfo) {
    return this.shouldCopy(info) ? this._copyArgs() : this._transcodeArgs();
  }

  /** Subclasses that build their own full ffmpeg command (e.g. Instagram) skip probing. */
  get needsProbe() {
    return this.getFfmpegArgs === Platform.prototype.getFfmpegArgs && this.mode === 'auto';
  }

  start() {
    if (!this.enabled) {
      console.log(`[${this.name}] Platform is disabled.`);
      return false;
    }

    if (!this.key) {
      console.error(`[${this.name}] Missing stream key! Cannot start.`);
      return false;
    }

    // Guard: already running
    if (this.active) {
      console.warn(`[${this.name}] Stream is already running.`);
      return false;
    }

    // Clear any pending reconnect timer
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    this.isIntentionalStop = false;
    this._starting = true;
    const gen = ++this._gen;

    const go = (info) => {
      // stop() or a newer start() ran while we were probing: this launch is stale.
      if (gen !== this._gen) return;
      this._starting = false;
      if (this.isIntentionalStop) return;
      this.lastInfo = info;
      this._spawn();
    };

    if (this.needsProbe) {
      probeInput(this.inputStreamUrl).then((info) => {
        if (info) {
          console.log(`[${this.name}] Input: ${info.codec} ${info.width}x${info.height}@${info.fps.toFixed(2)} ${info.bitrateK || '?'}kbps`);
        } else {
          console.warn(`[${this.name}] Could not probe input — re-encoding to be safe.`);
        }
        go(info);
      });
    } else {
      go(null);
    }
    return true;
  }

  _spawn() {
    const args = this.getFfmpegArgs();
    this.relayMode = args.includes('copy') && !args.includes('-vf') ? 'copy' : 'transcode';
    console.log(`[${this.name}] Starting ${this.relayMode} relay to ${this.url}...`);

    this.lastStats = null;
    this._spawnedAt = Date.now();
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.process = proc;
    // Handlers only act for the process that is still current: an old ffmpeg that dies after a
    // stop()/start() must not clear the new one's handle or trigger a second, duplicate relay.
    const current = () => this.process === proc;

    proc.on('error', (err) => {
      console.error(`[${this.name}] Failed to start FFmpeg process:`, err.message);
      if (!current()) return;
      this.process = null;
      this._scheduleReconnect();
    });

    // Surface genuine warnings/errors and keep the latest progress line for status reporting.
    proc.stderr.on('data', (data) => {
      for (const line of data.toString().split(/[\r\n]+/)) {
        const msg = line.trim();
        if (!msg) continue;
        if (msg.startsWith('frame=') || /^size=\s*\d+/i.test(msg)) {
          if (current()) this._recordStats(msg);
          continue;
        }
        if (/error|failed|invalid|no such|refused|connection timed|fatal|denied|unauthorized/i.test(msg)) {
          console.error(`[${this.name} ERROR]: ${msg}`);
        }
      }
    });

    proc.on('close', (code, signal) => {
      console.log(`[${this.name}] Stream process stopped (code: ${code})`);
      if (!current()) return;
      this.process = null;

      if (!this.isIntentionalStop) {
        this._scheduleReconnect();
      } else {
        this._reconnectAttempts = 0;
      }
    });
  }

  _recordStats(line) {
    const pick = (re) => (line.match(re) || [])[1];
    this.lastStats = {
      fps: Number(pick(/fps=\s*([\d.]+)/)) || 0,
      bitrateK: Number(pick(/bitrate=\s*([\d.]+)kbits\/s/)) || 0,
      speed: Number(pick(/speed=\s*([\d.]+)x/)) || 0,
      at: Date.now(),
    };
    // A healthy relay resets its backoff counter, but only after it has been sending for a while:
    // a relay that connects, sends a burst and is dropped again must keep backing off.
    if (this.lastStats.bitrateK > 0 && Date.now() - this._spawnedAt > HEALTHY_AFTER_MS) this._reconnectAttempts = 0;
    const now = Date.now();
    if (now - this._lastStatusLog >= STATUS_LOG_EVERY_MS) {
      this._lastStatusLog = now;
      const s = this.lastStats;
      const warn = s.speed && s.speed < 0.97 ? '  <-- encoder is falling behind real time' : '';
      console.log(`[${this.name}] ${this.relayMode}: ${s.fps} fps, ${s.bitrateK} kbps, speed ${s.speed}x${warn}`);
    }
  }

  status() {
    return {
      name: this.name,
      enabled: this.enabled,
      running: this.process !== null,
      mode: this.relayMode,
      input: this.lastInfo,
      stats: this.lastStats,
    };
  }

  _scheduleReconnect() {
    if (this.isIntentionalStop) return;

    if (this._reconnectTimer) clearTimeout(this._reconnectTimer); // never leave two timers racing
    this._reconnectAttempts++;
    // Exponential backoff capped at MAX_RECONNECT_DELAY_MS
    const delay = Math.min(
      BASE_RECONNECT_DELAY_MS * Math.pow(1.5, this._reconnectAttempts - 1),
      MAX_RECONNECT_DELAY_MS
    );
    console.log(`[${this.name}] Reconnect attempt #${this._reconnectAttempts} in ${Math.round(delay / 1000)}s...`);

    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (!this.isIntentionalStop) this.start();
    }, delay);
  }

  stop() {
    this.isIntentionalStop = true;
    this._starting = false;
    this._gen++; // invalidates a probe that is still running
    this._reconnectAttempts = 0;

    // Cancel any pending reconnect
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    if (this.process) {
      console.log(`[${this.name}] Stopping stream...`);
      this.process.kill('SIGINT');
      this.process = null;
    }
  }
}

module.exports = Platform;
