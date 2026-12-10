'use strict';
// Writes one greeting for a viewer: asks the local model, checks the answer, and falls back
// to a hand-written line from greetings.json if no usable answer comes back.

const { buildMessages } = require('./prompt');
const { handleOf, tidyReply, dropRecentEmoji, findProblem } = require('./reply-checks');

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 15000;
const HISTORY_LIMIT = 300;
const LAST_RESORT_LINE = 'Welcome to the stream, first time sahi, last time nahi 😄';

/*
 * Decision: a regular is matched by channel ID first, then by part of their name. Part of a
 * name is loose ("boss" also matches "BigBossFan") but most entries in greetings.json have
 * no channel ID yet. Filling in channelId there makes the match exact.
 */
function findRegular(config, name, userId) {
  const regulars = Array.isArray(config.specific_users) ? config.specific_users : [];
  const lowered = String(name || '').toLowerCase();
  return regulars.find(r => r.channelId && r.channelId === userId)
    || regulars.find(r => (r.matchNames || []).some(alias => lowered.includes(alias.toLowerCase())))
    || null;
}

// The hand-written lines that suit this viewer.
function backupPool(config, viewer, regular) {
  let pool;
  if (regular) pool = (viewer.isLate && regular.late) || regular.early || regular.late;
  else pool = viewer.isNew ? config.generic_new_user : config.generic_returning_user;
  return pool?.length ? pool : [LAST_RESORT_LINE];
}

function createGreeter({
  apiUrl,
  model,
  config = {},
  history = [],          // lines already sent, oldest first; the greeter appends to it
  fetchImpl = fetch,
  random = Math.random,
  log = console,
}) {
  let turnNumber = Math.floor(random() * 100);

  function remember(line) {
    history.push(line);
    if (history.length > HISTORY_LIMIT) history.shift();
  }

  async function askModel(messages, attempt) {
    const response = await fetchImpl(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        /*
         * Decision: each retry runs hotter. A rejected line is usually a repeat, and more
         * randomness is what gets the model out of it. Capped before it turns to nonsense.
         */
        temperature: Math.min(0.9 + attempt * 0.12, 1.3),
        top_p: 0.95,
        min_p: 0.05,
        repeat_penalty: 1.1,
        max_tokens: 60,
        // Decision: no "thinking". It adds seconds per greeting, too slow for live chat.
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`model server answered HTTP ${response.status}`);
    const data = await response.json();
    return data?.choices?.[0]?.message?.content || '';
  }

  /*
   * Decision: use a backup line that has never been used; once all have been, take the one
   * used longest ago.
   */
  function backupLine(viewer, regular) {
    const lines = backupPool(config, viewer, regular);
    const unused = lines.filter(line => !history.includes(line));
    if (unused.length) return unused[Math.floor(random() * unused.length)];
    return [...lines].sort((a, b) => history.lastIndexOf(a) - history.lastIndexOf(b))[0];
  }

  function result(viewer, line, source, reason) {
    remember(line);
    return { text: `@${handleOf(viewer.name)} ${line}`, body: line, source, reason };
  }

  /*
   * viewer: { name, userId, isNew, isLate }
   * returns { text, body, source: 'ai' | 'backup', reason }
   * Never throws for a model problem: a viewer always gets some greeting.
   */
  async function greet(viewer) {
    const regular = findRegular(config, viewer.name, viewer.userId);
    const rejected = [];

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      let raw;
      try {
        raw = await askModel(buildMessages({ viewer, regular, turnNumber: turnNumber++, random }), attempt);
      } catch (error) {
        /*
         * Decision: if the model cannot be reached, go straight to a backup line. Retrying a
         * server that is down only delays the greeting.
         */
        // fetch only says "fetch failed"; the cause code (e.g. ECONNREFUSED) says why.
        const detail = error.cause?.code ? `${error.message} (${error.cause.code})` : error.message;
        log.warn(`[LLM WARN] Model not reachable: ${detail}`);
        return result(viewer, backupLine(viewer, regular), 'backup', `model not reachable: ${detail}`);
      }

      const line = tidyReply(raw, viewer.name);
      const problem = findProblem(line, { regular, history });
      if (!problem) return result(viewer, dropRecentEmoji(line, history), 'ai', null);
      rejected.push(problem);
      log.warn(`[LLM WARN] Asking again (${problem}): ${line}`);
    }

    return result(viewer, backupLine(viewer, regular), 'backup', `no usable reply (${rejected.join(', ')})`);
  }

  return { greet, history };
}

module.exports = { createGreeter, findRegular };
