'use strict';
// What the model is asked to write. To change the bot's voice, edit this file.

/*
 * Decision: greet only, never answer. The viewer's comment is deliberately not part of the
 * prompt, because the bot is meant to say hello to people who show up, not to reply to what
 * they type. It also means nobody can make the bot say something by typing it into chat.
 */
const SYSTEM_PROMPT = [
  'You are Prajjwal, a YouTuber doing a live cricket stream, typing in your own live chat.',
  'A viewer has just joined. Write them a greeting and nothing else.',
  'Rules:',
  '- Roman Hinglish (Hindi typed in English letters), casual, the way friends text.',
  '- ONE short line, 4 to 12 words. At most one emoji.',
  '- Do not write their name, it is added automatically.',
  '- Only greet them. Never talk about the match, teams, players, scores or news.',
  '- Never ask them to subscribe. No slogans, no announcer voice.',
  '- Do not talk about politics or religion.',
  '- Output only the line.',
].join('\n');

/*
 * Decision: the model is small, so it is shown examples as well as rules, as [instruction,
 * line] pairs. A small model copies the shape of whatever it has just seen, so each request
 * gets only 3 of them in random order, and a line copied word for word is rejected in
 * reply-checks.js.
 */
const EXAMPLES = {
  new: [
    ['Welcome them to the stream.', 'Hello hello, welcome! Pehli baar aaye ho, aakhri baar nahi hona chahiye 😄'],
    ['Welcome them and tell them to keep coming back.', 'First time hai, last time nahi hona chahiye, aate rehna!'],
    ['Welcome them and ask how they are.', 'Arre welcome yaar, sab badhiya na?'],
    ['Welcome them with a bit of friendly humour.', 'Naya mehmaan aaya hai, koi chai pilao inko 😂'],
    ['Say you are happy they dropped in.', 'Achha laga aap aaye, dil se swagat hai 🙏'],
    ['Welcome them and tell them to get comfortable.', 'Welcome dost, aaram se baitho, apna hi ghar samjho'],
  ],
  returning: [
    ['Say it is nice to see them again.', 'Arre aa gaye wapas, bahut achha laga 🙌'],
    ['Greet them like an old friend who is back.', 'Oho phir se darshan ho gaye, kya baat hai!'],
    ['Ask how they have been.', 'Welcome back yaar, itne din kaise rahe?'],
    ['Say you were waiting for them.', 'Lo aa gaye, tumhari hi raah dekh rahe the'],
  ],
};

/*
 * Decision: each request ends with a different instruction, taken in turn rather than at
 * random, so two viewers arriving together do not get the same kind of greeting. There is
 * one more instruction than there are examples, so the model also has to write something it
 * has not been shown.
 */
const INSTRUCTIONS = {
  new: [
    ...EXAMPLES.new.map(([instruction]) => instruction),
    'Welcome them and ask where they are watching from.',
  ],
  returning: [
    ...EXAMPLES.returning.map(([instruction]) => instruction),
    'Tease them in a friendly way about finally showing up.',
  ],
};

const EXAMPLES_PER_REQUEST = 3;

function buildMessages({ viewer, regular, turnNumber, random = Math.random }) {
  /*
   * Decision: anyone listed as a regular in greetings.json is treated as returning, even if
   * the viewer list has never seen them, and is addressed by their nickname.
   */
  const kind = viewer.isNew && !regular ? 'new' : 'returning';
  const who = kind === 'new'
    ? 'New viewer, first time ever on the channel.'
    : 'Returning viewer who has been here before.';
  const ask = instruction => `${who}\nThis time: ${instruction}`;

  let instruction = INSTRUCTIONS[kind][turnNumber % INSTRUCTIONS[kind].length];
  if (regular?.callThem) {
    const mood = viewer.isLate ? 'They are late today, tease them a little.' : 'Show you are happy they came.';
    instruction = `This is a close friend of the channel. Call them "${regular.callThem}" in your line. ${mood}`;
  }

  const shown = [...EXAMPLES[kind]].sort(() => random() - 0.5).slice(0, EXAMPLES_PER_REQUEST);
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    ...shown.flatMap(([example, line]) => [
      { role: 'user', content: ask(example) },
      { role: 'assistant', content: line },
    ]),
    { role: 'user', content: ask(instruction) },
  ];
}

module.exports = { EXAMPLES, buildMessages };
