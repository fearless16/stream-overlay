'use strict';
// Decides who gets a greeting, and remembers who has already had one.

const { readJson, writeJson } = require('./json-file');

const CHAT_TYPES = new Set(['youtube-chat', 'chat']);
const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const TEST_COMMAND = '!testgreet';

function createViewerTracker({ viewersFile, sessionFile, videoId, ownChannelId, now = Date.now, log = console }) {
  const everyone = readJson(viewersFile, [], Array.isArray, log);  // [{ id, name, firstSeen }]
  const knownIds = new Set(everyone.map(viewer => viewer.id));

  /*
   * Decision: "this stream" means the same VIDEO_ID within 12 hours. Restarting the bot in
   * the middle of a stream must not greet everyone again, and a new stream must greet
   * everyone afresh. The age limit covers a VIDEO_ID that was left unchanged in .env.
   */
  const saved = readJson(sessionFile, null, session => Array.isArray(session?.greeted), log);
  const resumed = saved !== null
    && saved.videoId === videoId
    && now() - saved.startedAt < SESSION_MAX_AGE_MS;
  const startedAt = resumed ? saved.startedAt : now();
  const greeted = new Set(resumed ? saved.greeted : []);

  const saveSession = () => writeJson(sessionFile, { videoId, startedAt, greeted: [...greeted] }, { log });
  saveSession();

  function rememberForever(id, name) {
    knownIds.add(id);
    everyone.push({ id, name, firstSeen: now() });
    writeJson(viewersFile, everyone, { indent: 2, log });
  }

  /*
   * Takes one message from the chat server. Returns { name, userId, isNew, isTest } when it
   * means someone has just shown up and should be greeted, otherwise null.
   * isNew means this is their first time ever on the channel.
   */
  function arrivalFrom(message) {
    if (!CHAT_TYPES.has(message?.type) || !message.name) return null;

    /*
     * Decision: replayed history is ignored completely, not even marked as greeted. The chat
     * server saves its last messages to disk and replays them to every client that
     * connects, including messages from the PREVIOUS stream. Marking those people as
     * greeted meant the channel's regulars never got a greeting.
     */
    if (message.isHistory) return null;

    const name = message.name;
    const userId = message.authorChannelId || name;

    /*
     * Decision: the host is never greeted, except by typing !testgreet to check the bot
     * works. Only the host may use it, otherwise any viewer could make the bot post over and
     * over. A test is not recorded, so it can be repeated.
     */
    if (userId === ownChannelId) {
      if (message.text !== TEST_COMMAND) return null;
      return { name, userId, isNew: !knownIds.has(userId), isTest: true };
    }

    /*
     * Decision: one greeting per viewer per stream, triggered by their first message.
     * What they say is never looked at, and later messages get no response: this bot
     * greets, it does not chat. Both first-timers and returning viewers are greeted.
     */
    if (greeted.has(userId)) return null;
    greeted.add(userId);
    saveSession();

    const isNew = !knownIds.has(userId);
    if (isNew) rememberForever(userId, name);
    return { name, userId, isNew, isTest: false };
  }

  return { arrivalFrom, resumed, startedAt, greetedCount: () => greeted.size };
}

module.exports = { createViewerTracker };
