const fs = require('fs');
const path = require('path');
const config = require('./config');
const TwitchPlatform = require('./platforms/twitch');
const KickPlatform = require('./platforms/kick');
const InstagramPlatform = require('./platforms/instagram');
const MultistreamServer = require('./server');
const OverlayNotifier = require('./overlay-notify');
const { startAutoSync } = require('./sync-metadata');

// Read by multistream/go-live.js to tell whether the relays are sending.
const STATUS_FILE = path.join(process.env.MULTISTREAM_OUT_DIR || path.join(__dirname, 'out'), 'relay-status.json');

class MultiStreamManager {
  constructor() {
    this.inputStreamUrl = config.INPUT_STREAM_URL;
    this.platforms = [];
    this.server = null;
    this.overlay = new OverlayNotifier();
    this._startGen = 0;
    this._stopSync = null;
    this.feed = false;
    this._statusTimer = null;
    this.relayOpts = { mode: config.MODE, encoder: config.ENCODER, fps: config.FPS };

    this.initializePlatforms();
  }

  initializePlatforms() {
    if (config.PLATFORMS.TWITCH.enabled) {
      this.platforms.push(new TwitchPlatform(config.PLATFORMS.TWITCH, this.inputStreamUrl, this.relayOpts));
    }

    if (config.PLATFORMS.KICK.enabled) {
      this.platforms.push(new KickPlatform(config.PLATFORMS.KICK, this.inputStreamUrl, this.relayOpts));
    }

    if (config.PLATFORMS.INSTAGRAM.enabled) {
      this.platforms.push(new InstagramPlatform(config.PLATFORMS.INSTAGRAM, this.inputStreamUrl, this.relayOpts));
    }

    console.log(`[MultiStream] Configured ${this.platforms.length} platforms for streaming.`);
  }

  startPlatforms() {
    if (this.platforms.length === 0) {
      console.warn('[MultiStream] No platforms enabled. Check your .env file.');
      return;
    }

    // Guard: don't double-start if OBS reconnects while streams are already active
    const alreadyRunning = this.platforms.some(p => p.active);
    if (alreadyRunning) {
      console.warn('[MultiStream] Platforms already running — ignoring duplicate OBS publish event.');
      return;
    }

    this.startMetadataSync();

    // Switch the overlay to its platform-neutral mode BEFORE any frame reaches Twitch/Kick.
    const level = OverlayNotifier.normalize(config.SIMULCAST_CLEAN);
    this.overlay.setLevel(level);
    // A newer start or any stop invalidates this launch, so a feed that drops during the wait below
    // cannot leave relays running against nothing.
    const gen = ++this._startGen;
    console.log(`[MultiStream] Overlay mode -> ${level}. Triggering FFmpeg relays from ${this.inputStreamUrl}...`);
    this.overlay.whenSent(3000).then(ok => {
      if (gen !== this._startGen) return;
      if (!ok && level !== 'off') {
        console.warn('[MultiStream] WARNING: chat bridge unreachable, so the overlay may still show YouTube branding on Twitch/Kick. Start the chat bridge (guardian.js) first.');
      }
      // Give OBS's browser source a moment to repaint the neutral layout before the first relayed frame.
      setTimeout(() => {
        if (gen !== this._startGen) return;
        this.platforms.forEach(platform => platform.start());
      }, ok ? 800 : 0);
    });
  }

  /** Mirror the YouTube title, tags, category and language onto Twitch/Kick while relaying. */
  startMetadataSync() {
    this.stopMetadataSync();
    if (String(process.env.MULTISTREAM_SYNC || '').toLowerCase() === 'off') return;
    const targets = [];
    if (config.PLATFORMS.TWITCH.enabled) targets.push('twitch');
    if (config.PLATFORMS.KICK.enabled) targets.push('kick');
    if (!targets.length) return;
    console.log(`[MultiStream] Syncing YouTube title/tags to ${targets.join(' + ')}.`);
    this._stopSync = startAutoSync({ platforms: targets });
  }

  stopMetadataSync() {
    if (this._stopSync) this._stopSync();
    this._stopSync = null;
  }

  stopPlatforms() {
    console.log('[MultiStream] Stopping all FFmpeg streams...');
    this.stopMetadataSync();
    this._startGen++; // cancel a start that is still waiting on the overlay
    this.platforms.forEach(platform => {
      platform.stop();
    });
    // Restore the normal YouTube branding once nothing is being relayed.
    this.overlay.setLevel('off');
  }

  /** Snapshot of the feed and every relay, for go-live.js. */
  status() {
    return { at: Date.now(), pid: process.pid, feed: this.feed, platforms: this.platforms.map((p) => p.status()) };
  }

  writeStatus() {
    try {
      fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
      const tmp = `${STATUS_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.status()));
      fs.renameSync(tmp, STATUS_FILE);
    } catch (_) { /* a reader holding the file open only delays the next write */ }
  }

  startAll() {
    console.log("\n=======================================================");
    console.log(" MULTISTREAM MANAGER");
    console.log("-------------------------------------------------------");
    console.log(" IMPORTANT OBS SETTINGS:");
    console.log(" - Settings > Output > Recording");
    console.log(" - Type: Standard (or Custom Output)");
    console.log(" - Action: Start Recording will trigger Multistream.");
    console.log(" - Video Encoder: AMD HW H.264 (AMF) (Crucial for AMD GPUs)");
    console.log("=======================================================\n");

    // Initialize and start the local RTMP server
    this.server = new MultistreamServer(
      // On Stream Start
      (streamPath) => {
        // e.g. /live/obs
        const targetPath = new URL(this.inputStreamUrl).pathname;
        console.log(`[MultiStream] Stream event received: "${streamPath}" (expected target: "${targetPath}")`);
        if (streamPath === targetPath || (streamPath && targetPath.includes(streamPath)) || (streamPath && streamPath.includes(targetPath))) {
          console.log(`[MultiStream] OBS feed detected! Starting external streams...`);
          this.feed = true;
          this.startPlatforms();
        } else {
          console.warn(`[MultiStream] Stream path mismatch: received "${streamPath}", expected "${targetPath}"`);
        }
      },
      // On Stream Stop
      (streamPath) => {
        const targetPath = new URL(this.inputStreamUrl).pathname;
        console.log(`[MultiStream] Stream stop event received: "${streamPath}"`);
        if (streamPath === targetPath || (streamPath && targetPath.includes(streamPath)) || (streamPath && streamPath.includes(targetPath))) {
          console.log(`[MultiStream] OBS feed lost! Stopping external streams...`);
          this.feed = false;
          this.stopPlatforms();
        }
      }
    );

    this.server.start();
    this.writeStatus();
    this._statusTimer = setInterval(() => this.writeStatus(), 2000);
  }

  /** Stops the relays and tells the overlay to go back to normal before the sockets close. */
  async stopAll() {
    clearInterval(this._statusTimer);
    this.feed = false;
    this.stopPlatforms();
    try { fs.unlinkSync(STATUS_FILE); } catch (_) { /* never written */ }
    if (this.server) {
      this.server.stop();
    }
    await this.overlay.whenSent(1000);
    this.overlay.close();
  }
}

// If run directly
if (require.main === module) {
  process.on('uncaughtException', (err) => {
    console.error('[MultiStream UNCAUGHT EXCEPTION]:', err);
  });

  process.on('unhandledRejection', (reason, promise) => {
    console.error('[MultiStream UNHANDLED REJECTION]:', reason);
  });

  const manager = new MultiStreamManager();
  manager.startAll();

  // Exiting at once would drop the "overlay off" message, leaving YouTube viewers on the clean layout.
  process.on('SIGINT', () => {
    setTimeout(() => process.exit(0), 3000).unref();
    manager.stopAll().catch(() => {}).finally(() => process.exit(0));
  });
}

module.exports = MultiStreamManager;
