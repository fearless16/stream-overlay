'use strict';
// Posts a message in the YouTube live chat as the host, using their browser cookies.

const crypto = require('crypto');
const fs = require('fs');

const ORIGIN = 'https://www.youtube.com';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 10000;
const SETUP_RETRY_MS = 30000;

/*
 * Builds the Cookie header from any of the forms people export cookies in:
 * a "a=1; b=2" string or a JSON array in YOUTUBE_COOKIES, or a file named by COOKIES_FILE.
 */
function cookieHeader({ cookies = '', cookiesFile = '' }, log = console) {
  const value = cookies.trim();
  if (value.startsWith('[')) {
    try {
      return JSON.parse(value).map(c => `${c.name}=${c.value}`).join('; ');
    } catch (error) {
      log.error('[BOT] YOUTUBE_COOKIES looks like JSON but cannot be parsed.');
      return '';
    }
  }
  if (value) return value;
  if (!cookiesFile) return '';

  let raw;
  try {
    raw = fs.readFileSync(cookiesFile, 'utf8');
  } catch (error) {
    log.error(`[BOT] Cannot read COOKIES_FILE: ${error.message}`);
    return '';
  }
  /*
   * Decision: in the Netscape cookies.txt format, "#" starts a comment EXCEPT for the
   * "#HttpOnly_" prefix, which marks a real cookie. The sign-in cookies YouTube needs are
   * HttpOnly, so skipping every "#" line breaks sign-in.
   */
  const pairs = raw.split(/\r?\n/)
    .map(line => line.replace(/^#HttpOnly_/, ''))
    .filter(line => line && !line.startsWith('#'))
    .map(line => line.split('\t'))
    .filter(fields => fields.length >= 7)
    .map(fields => `${fields[5]}=${fields[6]}`);
  // A file with no tab-separated lines is taken to hold the header string itself.
  return pairs.length ? pairs.join('; ') : raw.trim();
}

// YouTube requires this signature, made from the SAPISID cookie, on every signed-in POST.
function authorization(cookie) {
  const sapisid = cookie.match(/SAPISID=([^;]+)/)?.[1];
  if (!sapisid) return null;
  const time = Math.floor(Date.now() / 1000);
  const hash = crypto.createHash('sha1').update(`${time} ${sapisid} ${ORIGIN}`).digest('hex');
  return `SAPISIDHASH ${time}_${hash}`;
}

/*
 * Pulls what is needed to post from the HTML of the live chat page.
 * Returns { apiKey, context, params }, or null if this page does not allow posting
 * (not signed in, stream not live, chat disabled).
 */
function readChatPage(html) {
  const apiKey = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/)?.[1];
  const context = html.match(/"INNERTUBE_CONTEXT"\s*:\s*({[\s\S]+?}),\s*"INNERTUBE_/)?.[1];
  const initialData = html.match(/(?:var\s+)?(?:window\[")?ytInitialData(?:"\])?\s*=\s*({[\s\S]+?});\s*(?:\n|<)/)?.[1];
  if (!apiKey || !context || !initialData) return null;

  const contents = JSON.parse(initialData).contents;
  const panel = [
    contents?.liveChatRenderer,
    contents?.twoColumnWatchNextResults?.conversationBar?.liveChatRenderer,
  ].find(renderer => renderer?.actionPanel)?.actionPanel;

  /*
   * Decision: look for the message box in every place it has been seen. This is YouTube's
   * internal page data, not a public API, and its layout differs between pages and accounts.
   */
  const shown = panel?.liveChatActionPanelRenderer?.panelToShow;
  const input = panel?.liveChatMessageInputRenderer
    || panel?.liveChatParticipantInputRenderer
    || shown?.liveChatParticipantInputRenderer
    || shown?.item?.liveChatParticipantInputRenderer
    || shown?.liveChatMessageInputRenderer;

  const params = input?.sendButton?.buttonRenderer?.serviceEndpoint?.sendLiveChatMessageEndpoint?.params;
  return params ? { apiKey, context: JSON.parse(context), params } : null;
}

function createSender({ videoId, cookie, dryRun = false, fetchImpl = fetch, now = Date.now, log = console }) {
  let chat = null;                 // result of readChatPage once posting is possible
  let lastRetryAt = -Infinity;

  const headers = {
    'User-Agent': USER_AGENT,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Origin': ORIGIN,
    'Referer': `${ORIGIN}/live_chat?v=${videoId}`,
    ...(cookie ? { Cookie: cookie } : {}),
  };

  async function setup() {
    if (dryRun) return;
    if (!cookie) {
      log.warn('[BOT] No YOUTUBE_COOKIES found. The bot cannot post in chat; only OBS alerts will work.');
      return;
    }
    try {
      const response = await fetchImpl(`${ORIGIN}/live_chat?v=${videoId}`, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`live chat page answered HTTP ${response.status}`);
      chat = readChatPage(await response.text());
      if (chat) log.log('[BOT] Signed in to live chat. The bot can post.');
      else log.warn('[BOT] Cannot post in this chat yet. Check the cookies and that the stream is live.');
    } catch (error) {
      log.error(`[BOT] Could not set up posting: ${error.message}`);
    }
  }

  // Returns true if YouTube accepted the message.
  async function send(text) {
    log.log(`[BOT REPLIES] -> ${text}`);
    if (dryRun) return false;

    /*
     * Decision: try setting up again when a message needs sending, at most every 30s. The
     * bot is often started before the stream is live, when setup cannot succeed.
     */
    if (!chat && cookie && now() - lastRetryAt >= SETUP_RETRY_MS) {
      lastRetryAt = now();
      await setup();
    }
    if (!chat) {
      log.warn('[BOT] Not sent: the bot cannot post in chat yet.');
      return false;
    }

    try {
      const signature = authorization(cookie);
      const response = await fetchImpl(`${ORIGIN}/youtubei/v1/live_chat/send_message?key=${chat.apiKey}`, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          ...(signature ? { Authorization: signature } : {}),
        },
        body: JSON.stringify({
          context: chat.context,
          params: chat.params,
          richMessage: { textSegments: [{ text }] },
          clientMessageId: `${now()}${Math.floor(Math.random() * 1000)}`,
        }),
        // Decision: always time out. Greetings are sent one at a time, so one hung request
        // would silence the bot for the rest of the stream.
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.error) {
        /*
         * Decision: after a refusal, forget what was read from the chat page so the next
         * message sets up again. It goes stale when a stream restarts or sign-in changes.
         */
        chat = null;
        log.error(`[BOT] YouTube refused the message (HTTP ${response.status}): ${data.error?.message || 'no reason given'}`);
        return false;
      }
      log.log('[BOT] Message sent to YouTube.');
      return true;
    } catch (error) {
      log.error(`[BOT] Network error sending message: ${error.message}`);
      return false;
    }
  }

  return { setup, send, canSend: () => chat !== null };
}

module.exports = { createSender, cookieHeader };
