'use strict';
// Every setting the bot reads. Nothing else in this folder touches process.env.

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const env = process.env;

/*
 * Decision: BOT_DATA_DIR moves everything the bot writes, and BOT_DRY_RUN stops it posting.
 * Together they let you run the real bot against a fake chat without losing viewer data or
 * sending anything to a live stream.
 */
const dataDir = env.BOT_DATA_DIR || __dirname;

module.exports = {
  videoId: env.VIDEO_ID || '',
  chatUrl: `ws://localhost:${env.WS_PORT || 8765}`,

  /*
   * Decision: the host's channel ID has a built-in default. The bot posts from this account,
   * so without it the bot would see its own messages and greet itself.
   */
  ownChannelId: (env.CHANNEL_ID || 'UCQtCMKPc41MHd7hujVuGm5g').trim(),

  llmApiUrl: env.LLM_API_URL || 'http://127.0.0.1:8080/v1/chat/completions',
  llmModel: env.LLM_MODEL || 'gemma-4-e2b',

  cookies: env.YOUTUBE_COOKIES || '',
  cookiesFile: env.COOKIES_FILE || '',

  dryRun: env.BOT_DRY_RUN === '1',
  replyDelayMs: Number(env.BOT_REPLY_DELAY_MS ?? 3000),

  files: {
    greetings: path.join(__dirname, 'greetings.json'),      // edited by hand
    viewers: path.join(dataDir, 'global-users.json'),       // everyone ever seen
    session: path.join(dataDir, 'session.json'),            // who was greeted this stream
    recent: path.join(dataDir, 'recent-greetings.json'),    // lines already used
    status: path.join(dataDir, 'bot-status.json'),          // read by cyber-monitor.js
  },
};
