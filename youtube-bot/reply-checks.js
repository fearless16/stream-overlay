'use strict';
// Cleans up a line from the model and decides whether it is safe and fresh enough to post.

const { EXAMPLES } = require('./prompt');

const MIN_WORDS = 3;
const MAX_WORDS = 18;
const MAX_CHARS = 140;
const RECENT_FOR_PHRASES = 10;
const RECENT_FOR_EMOJI = 3;

/*
 * Decision: these words must never go out from the host's account: abuse, sexual words,
 * politics and religion. The model is small and cannot be trusted to follow the rule in its
 * prompt, so it is enforced here. A false match only costs one more attempt.
 */
const BLOCKED = /\b(bc|mc|bsdk|chut\w*|madarch\w*|behench\w*|bhosd\w*|gaand\w*|gand[ui]\w*|lund|lawd\w*|lod[ae]\w*|randi\w*|harami\w*|kutt[ae]\w*|kamin\w*|fuck\w*|shit\w*|bitch\w*|asshole|sex\w*|porn\w*|nude\w*|bjp|congress|modi|rahul gandhi|hindu\w*|muslim\w*|islam\w*|terror\w*|jihad\w*)\b/i;

// The model talking about its instructions instead of talking to the viewer.
const AI_TALK = /\bas an ai\b|language model|\bassistant\b|instruction|\bviewer\b|their message|this time:/i;

/*
 * Decision: "hope this is not your last time" is meant kindly but reads like a threat. It is
 * only allowed in the "first time, not the last time" form, which mentions the first time.
 */
const OMINOUS = /last (stream|time)? ?(na|nahi) ho|n[o']t (be )?your last/i;

// One emoji, including joined ones such as 👨‍👩‍👧 and skin tones.
const EMOJI = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu;

const words = text => String(text).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
const signature = text => words(text).join(' ');
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The viewer's name as it is written after the "@".
function handleOf(name) {
  return String(name || '').replace(/^@+/, '').replace(/[\r\n@]+/g, ' ').trim().slice(0, 40) || 'friend';
}

/*
 * Turns the model's raw answer into one clean line: first line only, no quotes, no thinking
 * block, no name (the bot adds the @name itself) and at most one emoji.
 */
function tidyReply(raw, name) {
  let text = String(raw || '')
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, '')
    .split('\n').map(line => line.trim()).filter(Boolean)[0] || '';
  text = text.replace(/^["'“]+|["'”]+$/g, '').replace(/^@[\w.-]+[,:]?\s*/u, '');

  /*
   * Decision: the name is removed only where it stands as a whole word. Removing every
   * occurrence of the letters mangled greetings for short names (a viewer called "a" turned
   * "kaise ho aap" into "kise ho p").
   */
  const ownName = new RegExp(`(?<![\\p{L}\\p{N}])@?${escapeRegExp(handleOf(name))}(?![\\p{L}\\p{N}])`, 'giu');
  text = text.replace(ownName, '');

  let emojiCount = 0;
  text = text.replace(EMOJI, emoji => (emojiCount++ ? '' : emoji));
  return text.replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[\s,.!:;-]+/, '').trim();
}

/*
 * Decision: two lines count as "the same message" if they open with the same four words or
 * share 60% of their words. Exact matching is not enough: viewers notice near copies.
 */
function tooSimilar(a, b) {
  const x = words(a);
  const y = words(b);
  if (!x.length || !y.length) return false;
  if (x.length >= 4 && y.length >= 4 && x.slice(0, 4).join(' ') === y.slice(0, 4).join(' ')) return true;
  const setX = new Set(x);
  const setY = new Set(y);
  const shared = [...setX].filter(word => setY.has(word)).length;
  return shared / (setX.size + setY.size - shared) >= 0.6;
}

/*
 * Decision: also reject any three words in a row used in the last few greetings. Lines that
 * differ overall but keep saying "kya scene hai" are what give a bot away.
 */
function reusesPhrase(line, recent) {
  const lineWords = words(line);
  const earlier = recent.map(old => ` ${signature(old)} `);
  for (let i = 0; i + 3 <= lineWords.length; i++) {
    const phrase = ` ${lineWords.slice(i, i + 3).join(' ')} `;
    if (earlier.some(old => old.includes(phrase))) return true;
  }
  return false;
}

/*
 * Decision: an emoji used in one of the last few greetings is dropped, not rejected. The
 * words are fine, and asking the model again would only add delay.
 */
function dropRecentEmoji(line, history) {
  const used = new Set(history.slice(-RECENT_FOR_EMOJI).flatMap(old => old.match(EMOJI) || []));
  return line.replace(EMOJI, emoji => (used.has(emoji) ? '' : emoji)).replace(/\s+/g, ' ').trim();
}

/*
 * Returns why a tidied line must not be posted, or null if it is fine.
 * history is every line already used, oldest first.
 */
function findProblem(line, { regular, history }) {
  if (!line) return 'empty';
  if (/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(line)) return 'not roman script';
  if (/https?:|www\.|\.com\b/i.test(line)) return 'has a link';
  if (BLOCKED.test(line)) return 'blocked word';
  if (AI_TALK.test(line)) return 'sounds like a bot';
  if (/\bsubscribe\b/i.test(line)) return 'asks to subscribe';
  if (OMINOUS.test(line) && !/first time/i.test(line)) return 'sounds ominous';

  const count = words(line).length;
  if (count < MIN_WORDS) return 'too short';
  if (count > MAX_WORDS || line.length > MAX_CHARS) return 'too long';

  const lineSignature = signature(line);
  const isExample = Object.values(EXAMPLES).flat().some(([, example]) => signature(example) === lineSignature);
  if (isExample) return 'copied an example';

  const nickname = regular?.callThem?.split(' ')[0].toLowerCase();
  if (nickname && !line.toLowerCase().includes(nickname)) return 'left out the nickname';

  if (history.some(old => tooSimilar(old, line))) return 'too close to an earlier reply';
  if (reusesPhrase(line, history.slice(-RECENT_FOR_PHRASES))) return 'same phrase as a recent reply';
  return null;
}

module.exports = { handleOf, tidyReply, tooSimilar, dropRecentEmoji, findProblem };
