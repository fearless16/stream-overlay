'use strict';
// Writes one chat greeting: asks the local model to reply to what the viewer said,
// checks the answer, and only uses a hand-written line from greetings.json if that fails.

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 15000;
const HISTORY_LIMIT = 300;

const SYSTEM_PROMPT = [
  'You are Prajjwal, a YouTuber doing a live cricket stream, typing in your own live chat.',
  'A viewer just sent their first message of the stream. Reply like a real person would: greet them and react to what they said.',
  'Rules:',
  '- Roman Hinglish (Hindi typed in English letters), casual, the way friends text.',
  '- ONE short line, 4 to 14 words. At most one emoji.',
  '- Do not write their name, it is added automatically.',
  '- Talk about what THEY said. Use a name or word from their message when you can.',
  '- You do NOT know any news, scores, trades or what is happening in the match right now. Never claim it. Give a feeling or ask what they heard.',
  '- Never ask them to subscribe. No slogans, no announcer voice.',
  '- Do not talk about politics or religion.',
  '- Output only the line.',
].join('\n');

// Example turns. A few are picked at random each time so replies do not all copy one shape.
const EXAMPLES = {
  new: [
    ['hi', 'Hello hello, welcome! Pehli baar aaye ho, aakhri baar nahi hona chahiye 😄'],
    ['kkr kiya hua', 'Welcome yaar! KKR ka hi charcha chal raha hai, tum kya chahte ho?'],
    ['bhai aavaj nahi aaraha', 'Arre welcome, abhi audio check karta hu, thoda ruko 🙏'],
    ['first time here', 'First time hai, last time nahi hona chahiye, aate rehna!'],
    ['mumbai indians best', 'Haha aate hi MI ka jhanda, sahi hai, swagat hai 😂'],
    ['good evening sir', 'Good evening! Sir mat bolo yaar, aaram se baitho'],
  ],
  returning: [
    ['aaj late ho gaya', 'Arre aa gaye wapas, tension nahi, abhi maza baaki hai 🙌'],
    ['hello bhai', 'Oho phir se darshan ho gaye, kaisa chal raha hai?'],
    ['rcb jeetega is baar', 'Tum aur tumhara RCB ka bharosa, maan gaye 😂'],
    ['kaise ho', 'Ekdum badhiya yaar, tumko dekh ke aur badhiya'],
  ],
};

const ANGLES = {
  new: [
    'Welcome them and reply to what they said.',
    'Welcome them and tell them to keep coming back.',
    'Welcome them and ask one small question about what they said.',
    'Welcome them with a bit of friendly humour about what they said.',
    'Say you are happy they dropped in, then reply to them.',
  ],
  returning: [
    'Say it is nice to see them again and reply to what they said.',
    'Greet them like an old friend who is back.',
    'Tease them in a friendly way about what they said.',
    'Say you were waiting for them, then reply to them.',
  ],
};

// Words that must never go out from the host's account, or into the model's prompt.
const BLOCKED = /\b(bc|mc|bsdk|chut\w*|madarch\w*|behench\w*|bhosd\w*|gaand\w*|gand[ui]\w*|lund|lawd\w*|lod[ae]\w*|randi\w*|harami\w*|kutt[ae]\w*|kamin\w*|fuck\w*|shit\w*|bitch\w*|asshole|sex\w*|porn\w*|nude\w*|bjp|congress|modi|rahul gandhi|hindu\w*|muslim\w*|islam\w*|terror\w*|jihad\w*)\b/i;
const AI_TALK = /\bas an ai\b|language model|\bassistant\b|instruction|\bviewer\b|their message|this time:/i;
// A viewer must not be able to dictate what the bot says.
const DICTATION = /\b(ignore|prompt|repeat after|say (this|that|i)|bolo ki|likho|type karo)\b/i;

const EMOJI = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu;

const words = text => String(text).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
const signature = text => words(text).join(' ');

// True when two lines would read as "the same message" to someone watching chat.
function tooSimilar(a, b) {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return false;
  if (x.length >= 4 && y.length >= 4 && x.slice(0, 4).join(' ') === y.slice(0, 4).join(' ')) return true;
  const sx = new Set(x), sy = new Set(y);
  const shared = [...sx].filter(w => sy.has(w)).length;
  return shared / (sx.size + sy.size - shared) >= 0.6;
}

// Three words in a row that one of the last few replies already used ("kya scene hai")
// is the verbal tic that gives a bot away.
function reusesPhrase(body, recent) {
  const w = words(body);
  const earlier = recent.map(line => ` ${signature(line)} `);
  for (let i = 0; i + 3 <= w.length; i++) {
    const phrase = ` ${w.slice(i, i + 3).join(' ')} `;
    if (earlier.some(line => line.includes(phrase))) return true;
  }
  return false;
}

// Drop the emoji if a recent reply already used it.
function varyEmoji(body, recent) {
  const used = new Set(recent.flatMap(line => line.match(EMOJI) || []));
  return body.replace(EMOJI, e => (used.has(e) ? '' : e)).replace(/\s+/g, ' ').trim();
}

function handleOf(name) {
  return String(name || '').replace(/^@+/, '').replace(/[\r\n@]+/g, ' ').trim().slice(0, 40) || 'friend';
}

// What the viewer typed, trimmed down to something safe to show the model.
function cleanViewerMessage(text) {
  const msg = String(text || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/:[a-z0-9_+-]+:/gi, ' ')       // YouTube emoji shortcuts such as :skull:
    .replace(/@[\w.-]+/g, ' ')
    .replace(/["“”\r\n]+/g, ' ')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  if (!msg || msg.startsWith('!') || BLOCKED.test(msg) || DICTATION.test(msg)) return '';
  return msg;
}

// Tidies the model's answer: one line, no name or quotes, no more than one emoji.
function tidyReply(raw, name) {
  let text = String(raw || '')
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, '')
    .split('\n').map(l => l.trim()).filter(Boolean)[0] || '';
  text = text.replace(/^["'“]+|["'”]+$/g, '').replace(/^@[\w.-]+[,:]?\s*/u, '');
  const esc = handleOf(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  text = text.replace(new RegExp(`@?${esc}`, 'ig'), '');
  let emojiSeen = 0;
  text = text.replace(EMOJI, e => (emojiSeen++ ? '' : e));
  return text.replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[\s,.!:;-]+/, '').trim();
}

function findRegular(config, name, userId) {
  const list = Array.isArray(config.specific_users) ? config.specific_users : [];
  const low = String(name || '').toLowerCase();
  return list.find(u => u.channelId && u.channelId === userId)
    || list.find(u => (u.matchNames || []).some(alias => low.includes(alias.toLowerCase())))
    || null;
}

const asList = value => (Array.isArray(value) ? value : value ? [value] : []);
const pick = (list, random) => list[Math.floor(random() * list.length)];

function createGreeter(options) {
  const {
    apiUrl, model, config = {},
    history = [],               // lines already sent, oldest first
    fetchImpl = fetch,
    random = Math.random,
    log = console,
  } = options;
  let lastError = null;
  let angleIndex = Math.floor(random() * 100);

  const isRepeat = body => history.some(old => tooSimilar(old, body));

  function remember(body) {
    history.push(body);
    if (history.length > HISTORY_LIMIT) history.shift();
  }

  function buildMessages(viewer, regular) {
    const kind = viewer.isNew && !regular ? 'new' : 'returning';
    const shots = [...EXAMPLES[kind]].sort(() => random() - 0.5).slice(0, 3);
    const describe = kind === 'new'
      ? 'New viewer, first time ever on the channel.'
      : 'Returning viewer who has been here before.';
    const said = cleanViewerMessage(viewer.message);
    const turn = msg => `${describe} ${msg ? `Their message: "${msg}"` : 'They just joined the chat.'}`;
    let angle = ANGLES[kind][angleIndex++ % ANGLES[kind].length];
    if (regular?.callThem) {
      angle = `This is a close friend of the channel. Call them "${regular.callThem}" in your line. ${viewer.isLate ? 'They are late today, tease them a little.' : 'Show you are happy they came.'}`;
    }
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      ...shots.flatMap(([u, a]) => [{ role: 'user', content: turn(u) }, { role: 'assistant', content: a }]),
      { role: 'user', content: `${turn(said)}\nThis time: ${angle}` },
    ];
  }

  function problemWith(body, regular) {
    if (!body) return 'empty';
    if (/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(body)) return 'not roman script';
    if (/https?:|www\.|\.com\b/i.test(body)) return 'has a link';
    if (BLOCKED.test(body)) return 'blocked word';
    if (AI_TALK.test(body)) return 'sounds like a bot';
    if (/\bsubscribe\b/i.test(body)) return 'asks to subscribe';
    if (/last (stream|time)? ?(na|nahi) ho|n[o']t (be )?your last/i.test(body) && !/first time/i.test(body)) return 'sounds ominous';
    const count = words(body).length;
    if (count < 3) return 'too short';
    if (count > 18 || body.length > 140) return 'too long';
    const sig = signature(body);
    if (Object.values(EXAMPLES).flat().some(([, a]) => signature(a) === sig)) return 'copied an example';
    if (regular?.callThem && !body.toLowerCase().includes(regular.callThem.split(' ')[0].toLowerCase())) return 'left out the nickname';
    if (isRepeat(body)) return 'too close to an earlier reply';
    if (reusesPhrase(body, history.slice(-10))) return 'same phrase as a recent reply';
    return null;
  }

  async function askModel(messages, attempt) {
    const response = await fetchImpl(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        temperature: Math.min(0.9 + attempt * 0.12, 1.3),
        top_p: 0.95,
        min_p: 0.05,
        repeat_penalty: 1.1,
        max_tokens: 60,
        // Thinking can add seconds per greeting, too slow for live chat
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`model server answered HTTP ${response.status}`);
    const data = await response.json();
    return data?.choices?.[0]?.message?.content || '';
  }

  function backupLine(viewer, regular) {
    let pool;
    if (regular) {
      pool = asList((viewer.isLate && regular.late) || regular.early || regular.anytime || regular.late);
    } else {
      pool = asList(viewer.isNew ? config.generic_new_user : config.generic_returning_user);
    }
    if (!pool.length) pool = ['Welcome to the stream, first time sahi, last time nahi 😄'];
    const lines = pool.map(l => l.replace(/\{name\}/g, '').replace(/\s+/g, ' ').trim());
    const unused = lines.filter(l => !history.includes(l));
    if (unused.length) return pick(unused, random);
    // Every line has been used: take the one used longest ago.
    return lines.sort((a, b) => history.lastIndexOf(a) - history.lastIndexOf(b))[0];
  }

  // viewer: { name, userId, message, isNew, isLate }
  // returns { text, source: 'ai' | 'backup', reason }
  async function greet(viewer) {
    const regular = findRegular(config, viewer.name, viewer.userId);
    const rejected = [];
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      let raw;
      try {
        raw = await askModel(buildMessages(viewer, regular), attempt);
        lastError = null;
      } catch (error) {
        // fetch only says "fetch failed"; the cause code (e.g. ECONNREFUSED) says why
        lastError = error.cause?.code ? `${error.message} (${error.cause.code})` : error.message;
        log.warn(`[LLM WARN] Model not reachable: ${lastError}`);
        break;
      }
      const body = tidyReply(raw, viewer.name);
      const problem = problemWith(body, regular);
      if (!problem) {
        const line = varyEmoji(body, history.slice(-3));
        remember(line);
        return { text: `@${handleOf(viewer.name)} ${line}`, body: line, source: 'ai', reason: null };
      }
      rejected.push(problem);
      log.warn(`[LLM WARN] Asking again (${problem}): ${body}`);
    }
    const body = backupLine(viewer, regular);
    remember(body);
    const reason = lastError ? `model not reachable: ${lastError}` : `no usable reply (${rejected.join(', ')})`;
    return { text: `@${handleOf(viewer.name)} ${body}`, body, source: 'backup', reason };
  }

  return { greet, history, lastError: () => lastError };
}

module.exports = { createGreeter, tidyReply, cleanViewerMessage, tooSimilar, findRegular, handleOf };
