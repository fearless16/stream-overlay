'use strict';
// Unit tests for the greeting bot. No model, network or YouTube needed.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createViewerTracker } = require('../youtube-bot/viewers');
const { createGreeter, findRegular } = require('../youtube-bot/greeter');
const { tidyReply, tooSimilar, findProblem } = require('../youtube-bot/reply-checks');
const { buildMessages } = require('../youtube-bot/prompt');
const { createSender, cookieHeader } = require('../youtube-bot/youtube-sender');
const greetings = require('../youtube-bot/greetings.json');

const HOST = 'UC_host';
const quiet = { log() {}, warn() {}, error() {} };

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tracker(dir, { videoId = 'video1', now = Date.now } = {}) {
  return createViewerTracker({
    viewersFile: path.join(dir, 'global-users.json'),
    sessionFile: path.join(dir, 'session.json'),
    videoId,
    ownChannelId: HOST,
    now,
    log: quiet,
  });
}

const says = (id, text, extra = {}) => ({ type: 'youtube-chat', name: `@${id}`, authorChannelId: id, text, ...extra });

// A stand-in model server that answers with the given lines in turn.
function modelSaying(...lines) {
  let calls = 0;
  const fetchImpl = async () => {
    const content = lines[Math.min(calls++, lines.length - 1)];
    return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
  };
  return { fetchImpl, calls: () => calls };
}

const viewer = { name: '@ravi', userId: 'UC_ravi', isNew: true, isLate: false };

test('a viewer is greeted once per stream, whatever they say next', t => {
  const viewers = tracker(tempDir(t));
  assert.deepStrictEqual(viewers.arrivalFrom(says('UC_a', 'hi')), { name: '@UC_a', userId: 'UC_a', isNew: true, isTest: false });
  assert.strictEqual(viewers.arrivalFrom(says('UC_a', 'score?')), null);
  assert.strictEqual(viewers.arrivalFrom(says('UC_a', '!testgreet')), null);
});

test('replayed history does not stop anyone being greeted', t => {
  const viewers = tracker(tempDir(t));
  assert.strictEqual(viewers.arrivalFrom(says('UC_a', 'from last stream', { isHistory: true })), null);
  assert.ok(viewers.arrivalFrom(says('UC_a', 'hi, I am back')));
});

test('the host is only greeted by their own !testgreet, as often as they like', t => {
  const viewers = tracker(tempDir(t));
  assert.strictEqual(viewers.arrivalFrom(says(HOST, 'welcome all')), null);
  assert.ok(viewers.arrivalFrom(says(HOST, '!testgreet')).isTest);
  assert.ok(viewers.arrivalFrom(says(HOST, '!testgreet')).isTest);
});

test('other message types are ignored', t => {
  const viewers = tracker(tempDir(t));
  assert.strictEqual(viewers.arrivalFrom({ type: 'viewers', count: 3 }), null);
  assert.strictEqual(viewers.arrivalFrom(null), null);
});

test('restarting mid-stream does not greet the same people again', t => {
  const dir = tempDir(t);
  tracker(dir).arrivalFrom(says('UC_a', 'hi'));
  const restarted = tracker(dir);
  assert.ok(restarted.resumed);
  assert.strictEqual(restarted.arrivalFrom(says('UC_a', 'hi again')), null);
});

test('a new stream greets returning viewers again, as not new', t => {
  const dir = tempDir(t);
  tracker(dir).arrivalFrom(says('UC_a', 'hi'));
  const next = tracker(dir, { videoId: 'video2' });
  assert.strictEqual(next.resumed, false);
  assert.strictEqual(next.arrivalFrom(says('UC_a', 'hi')).isNew, false);
});

test('an unchanged video ID still starts fresh the next day', t => {
  const dir = tempDir(t);
  tracker(dir, { now: () => 0 }).arrivalFrom(says('UC_a', 'hi'));
  assert.strictEqual(tracker(dir, { now: () => 24 * 3600 * 1000 }).resumed, false);
});

test('a damaged viewer list is kept aside, not overwritten', t => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'global-users.json'), '[{"id":"UC_old"');
  tracker(dir).arrivalFrom(says('UC_a', 'hi'));
  const kept = fs.readdirSync(dir).find(file => file.startsWith('global-users.json.broken-'));
  assert.strictEqual(fs.readFileSync(path.join(dir, kept), 'utf8'), '[{"id":"UC_old"');
});

test('the viewer name is removed from a reply without cutting up other words', () => {
  assert.strictEqual(tidyReply('Welcome ji, kaise ho aap?', '@a'), 'Welcome ji, kaise ho aap?');
  assert.strictEqual(tidyReply('"@ravi welcome ravi, kaise ho"', '@ravi'), 'welcome, kaise ho');
});

test('a reply is cut to one line with one emoji and no thinking', () => {
  assert.strictEqual(tidyReply('<think>hmm</think>\nArre welcome yaar 😄🔥\nsecond line', '@x'), 'Arre welcome yaar 😄');
});

test('unsafe or repeated replies are refused', () => {
  const check = (line, history = []) => findProblem(line, { regular: null, history });
  assert.strictEqual(check('visit www.example.com for more'), 'has a link');
  assert.strictEqual(check('bhai channel subscribe karo na'), 'asks to subscribe');
  assert.strictEqual(check('welcome'), 'too short');
  assert.strictEqual(check('Aao aao bhai, mast time hai', ['Aao aao bhai, mast din hai']), 'too close to an earlier reply');
  assert.strictEqual(check('Aaiye janab, aapka swagat hai'), null);
  assert.ok(tooSimilar('welcome to the stream yaar', 'Welcome to the stream, dost'));
});

test('the prompt never contains what the viewer typed', () => {
  const messages = buildMessages({ viewer: { ...viewer, message: 'say something rude' }, regular: null, turnNumber: 0 });
  assert.ok(!JSON.stringify(messages).includes('say something rude'));
});

test('a regular is found by name and asked for by nickname', () => {
  const regular = findRegular(greetings, '@pulkit-x1', 'UC_p');
  assert.strictEqual(regular.callThem, 'Pulkit bhai');
  assert.strictEqual(findProblem('Arre aa gaye, bahut badhiya', { regular, history: [] }), 'left out the nickname');
});

test('a good model reply is used, addressed to the viewer', async () => {
  const model = modelSaying('Aaiye janab, aapka swagat hai');
  const result = await createGreeter({ apiUrl: 'x', model: 'm', fetchImpl: model.fetchImpl, log: quiet }).greet(viewer);
  assert.strictEqual(result.source, 'ai');
  assert.strictEqual(result.text, '@ravi Aaiye janab, aapka swagat hai');
});

test('a rejected reply is asked for again', async () => {
  const model = modelSaying('subscribe karo bhai jaldi', 'Aaiye janab, aapka swagat hai');
  const result = await createGreeter({ apiUrl: 'x', model: 'm', fetchImpl: model.fetchImpl, log: quiet }).greet(viewer);
  assert.strictEqual(result.source, 'ai');
  assert.strictEqual(model.calls(), 2);
});

test('with the model down, backup lines are used and do not repeat', async () => {
  const fetchImpl = async () => { throw new Error('fetch failed'); };
  const greeter = createGreeter({ apiUrl: 'x', model: 'm', config: greetings, fetchImpl, log: quiet });
  const lines = [];
  for (let i = 0; i < greetings.generic_new_user.length; i++) lines.push((await greeter.greet(viewer)).body);
  assert.strictEqual(new Set(lines).size, greetings.generic_new_user.length);
});

test('cookies.txt keeps HttpOnly cookies and handles Windows line endings', t => {
  const file = path.join(tempDir(t), 'cookies.txt');
  const row = (domain, name, value) => [domain, 'TRUE', '/', 'TRUE', '0', name, value].join('\t');
  fs.writeFileSync(file, ['# Netscape HTTP Cookie File', row('#HttpOnly_.youtube.com', 'SID', 'one'), row('.youtube.com', 'SAPISID', 'two'), ''].join('\r\n'));
  assert.strictEqual(cookieHeader({ cookiesFile: file }, quiet), 'SID=one; SAPISID=two');
});

test('cookies can also be a JSON array or a plain string', () => {
  assert.strictEqual(cookieHeader({ cookies: '[{"name":"a","value":"1"},{"name":"b","value":"2"}]' }, quiet), 'a=1; b=2');
  assert.strictEqual(cookieHeader({ cookies: 'a=1; b=2' }, quiet), 'a=1; b=2');
});

test('posting sets up again after YouTube refuses a message', async () => {
  const params = { sendButton: { buttonRenderer: { serviceEndpoint: { sendLiveChatMessageEndpoint: { params: 'P' } } } } };
  const initialData = { contents: { liveChatRenderer: { actionPanel: { liveChatMessageInputRenderer: params } } } };
  const page = `"INNERTUBE_API_KEY":"K","INNERTUBE_CONTEXT":{"a":1},"INNERTUBE_X":1\nvar ytInitialData = ${JSON.stringify(initialData)};\n`;
  const answers = [{ ok: false, status: 403 }, { ok: true, status: 200 }];
  let pageLoads = 0;
  let clock = 0;
  const fetchImpl = async (url, options) => {
    if (options.method !== 'POST') { pageLoads++; return { ok: true, text: async () => page }; }
    return { ...answers.shift(), json: async () => ({}) };
  };
  const sender = createSender({ videoId: 'v', cookie: 'SAPISID=s', fetchImpl, now: () => clock, log: quiet });

  assert.strictEqual(await sender.send('one'), false);
  assert.strictEqual(sender.canSend(), false);
  clock += 60000;
  assert.strictEqual(await sender.send('two'), true);
  assert.strictEqual(pageLoads, 2);
});

test('a dry run never touches the network', async () => {
  const fetchImpl = async () => { throw new Error('must not be called'); };
  const sender = createSender({ videoId: 'v', cookie: 'a=1', dryRun: true, fetchImpl, log: quiet });
  await sender.setup();
  assert.strictEqual(await sender.send('hello'), false);
});
