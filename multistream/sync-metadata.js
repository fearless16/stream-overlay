'use strict';
// Mirrors the YouTube live broadcast's title, category and tags onto Twitch and Kick, and saves
// the YouTube thumbnail locally (for an OBS "starting soon" scene, since neither platform lets an
// API set the live thumbnail).
//
//   node multistream/sync-metadata.js                 # live YouTube broadcast -> Twitch + Kick
//   node multistream/sync-metadata.js --video <id>    # mirror a specific video
//   node multistream/sync-metadata.js --dry-run       # show what would be sent
//   node multistream/sync-metadata.js --only twitch   # one platform
//
// `npm run multistream` also runs this automatically while it relays (see startAutoSync below).
//
// Optional .env: STREAM_CATEGORY (default tries "Cricket" then "Sports"), TWITCH_CATEGORY, KICK_CATEGORY,
// STREAM_TAGS (comma list), STREAM_LANGUAGE (e.g. hi, en; default: the YouTube video's language),
// STREAM_TITLE_SUFFIX, MULTISTREAM_SYNC (off to disable auto sync), MULTISTREAM_SYNC_MINUTES (default 5).
require('dotenv').config();
const path = require('path');
const fs = require('fs');
const { resolveMeta, findCurrentVideo, getVideoMeta, downloadThumbnail } = require('./youtube');
const { getAccessToken } = require('./auth');

const OUT_DIR = process.env.MULTISTREAM_OUT_DIR || path.join(__dirname, 'out');

// Platform limits. Twitch: title 140, 10 tags x 25 chars (dev.twitch.tv Modify Channel Information).
// Kick: custom_tags max 10, no documented title/tag length cap (docs.kick.com/apis/channels), so stay
// conservative at 100 / 25 rather than risk a rejected PATCH.
const LIMITS = {
  twitch: { title: 140, tags: 10, tagLen: 25 },
  kick: { title: 100, tags: 10, tagLen: 25 },
};

// Twitch rules forbid promoting other platforms in titles/tags, and the YouTube title is the source.
const PLATFORM = /(?:you\s?tube|yt\s+live|kick(?:\.com)?|twitch|instagram|insta|facebook|tiktok)/.source;
const WB = /\b/.source;
const rx = (pre) => new RegExp(pre.source + PLATFORM + WB, 'gi');
const PROMO_PHRASE = rx(/\b(?:watch|stream(?:ing)?|live|join|follow|subscribe|available|also)\s+(?:us\s+)?(?:on|at|@)\s*/);
const ON_PLATFORM = rx(/\b(?:on|at|@)\s*/);
const BARE_PLATFORM = rx(/\b/);
const CTA_WORDS = /\b(?:subscribe|sub\s+karo|like\s*&?\s*share|link\s+in\s+(?:bio|description))\b/gi;

function scrubTitle(title) {
  return title
    .replace(PROMO_PHRASE, '')
    .replace(ON_PLATFORM, '')
    .replace(BARE_PLATFORM, '')
    .replace(CTA_WORDS, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/(?:\s*[|\-–—:,]\s*){2,}/g, ' | ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s|\-–—:,]+|[\s|\-–—:,]+$/g, '')
    .trim();
}

const DEFAULT_TAGS = ['Cricket', 'IndianCricket', 'Hindi', 'English', 'LiveScore', 'Commentary', 'India'];
// Tags that name another platform or ask for a subscribe would break Twitch's simulcast rules.
const PLATFORM_TAG = /youtube|twitch|instagram|facebook|tiktok|^(?:yt|ytlive|kick|kickstreaming|insta|ig|fb|subscribe|subscribers|shorts|viral)$/i;
// Room kept for the base tags (STREAM_TAGS / DEFAULT_TAGS) after the match's own YouTube tags.
const BASE_TAG_SLOTS = 3;

/** Cut at a word boundary, never mid-word, with an ellipsis when shortened. */
function fitTitle(title, max) {
  const t = title.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = Array.from(t).slice(0, max - 1).join(''); // by code point: never splits an emoji
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:\-|(]+$/, '') + '…';
}

/** "india vs australia" -> "IndiaVsAustralia"; single words keep their own case. */
function tagWord(raw) {
  const words = String(raw).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length < 2 || !/\s/.test(String(raw).trim())) return words.join('');
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
}

/** Platform tag(s) for one YouTube tag. "A vs B" too long as one tag becomes a tag per team. */
function tagWords(raw, tagLen) {
  const whole = tagWord(raw);
  if (Array.from(whole).length <= tagLen) return [whole];
  return String(raw).split(/\s+(?:vs|v|versus)\.?\s+/i).map(tagWord);
}

/** #Hashtags in the order they appear (YouTube shows the title/description ones as SEO tags). */
function hashtags(text) {
  return Array.from(String(text || '').matchAll(/#([\p{L}\p{N}_]+)/gu), (m) => m[1]);
}

/** Twitch tags: letters/digits only (any language), no spaces, <=25 chars, <=10, unique. */
function cleanTags(raw, { tags, tagLen }) {
  const seen = new Set();
  const out = [];
  for (const t of raw.flatMap((r) => tagWords(r, tagLen))) {
    if (!t || Array.from(t).length > tagLen || PLATFORM_TAG.test(t)) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= tags) break;
  }
  return out;
}

function buildPayload(meta, platform) {
  const lim = LIMITS[platform];
  const suffix = process.env.STREAM_TITLE_SUFFIX ? ` ${process.env.STREAM_TITLE_SUFFIX}` : '';
  const base = (process.env.STREAM_TAGS ? process.env.STREAM_TAGS.split(',') : DEFAULT_TAGS).map((s) => s.trim());
  // The match's own SEO comes first: title hashtags, YouTube tags (teams, players, series), then
  // description hashtags. The base tags fill what is left, with a few slots always kept for them.
  const fromYoutube = cleanTags([...hashtags(meta.title), ...(meta.tags || []), ...hashtags(meta.description)],
    { ...lim, tags: lim.tags - Math.min(BASE_TAG_SLOTS, base.length) });
  return {
    title: fitTitle(scrubTitle(meta.title) + suffix, lim.title),
    tags: cleanTags([...fromYoutube, ...base], lim),
    // Twitch has a dedicated "Cricket" category; fall back to Sports where a platform lacks one.
    categories: [process.env[`${platform.toUpperCase()}_CATEGORY`] || process.env.STREAM_CATEGORY, 'Cricket', 'Sports'].filter(Boolean),
    language: process.env.STREAM_LANGUAGE || meta.language || null,
  };
}

async function api(method, url, { token, headers = {}, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { /* non-JSON body */ }
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 300)}`);
  return json;
}

/** First candidate name that has an exact (case-insensitive) match; never a fuzzy guess. */
async function findCategory(names, search) {
  for (const name of names) {
    const list = await search(name);
    const hit = list.find((c) => String(c.name).toLowerCase() === name.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

const adapters = {
  async twitch(payload, dry) {
    const token = await getAccessToken('twitch');
    const clientId = process.env.TWITCH_CLIENT_ID;
    const h = { 'Client-Id': clientId };
    const me = (await api('GET', 'https://api.twitch.tv/helix/users', { token, headers: h })).data[0];
    const cat = await findCategory(payload.categories, async (q) =>
      (await api('GET', `https://api.twitch.tv/helix/search/categories?${new URLSearchParams({ query: q, first: '25' })}`, { token, headers: h })).data || []);
    const body = { title: payload.title, tags: payload.tags };
    if (cat) body.game_id = cat.id;
    if (payload.language) body.broadcaster_language = payload.language;
    if (dry) return { dry: true, channel: me.login, category: cat && cat.name, body };
    await api('PATCH', `https://api.twitch.tv/helix/channels?broadcaster_id=${me.id}`, { token, headers: h, body });
    return { channel: me.login, category: cat && cat.name, body };
  },

  async kick(payload, dry) {
    const token = await getAccessToken('kick');
    // v2 search (v1 `q` is deprecated); name must be 3-100 chars.
    const cat = await findCategory(payload.categories, async (q) =>
      (await api('GET', `https://api.kick.com/public/v2/categories?${new URLSearchParams({ name: q, limit: '25' })}`, { token })).data || []);
    const body = { stream_title: payload.title, custom_tags: payload.tags };
    if (cat) body.category_id = cat.id;
    if (dry) return { dry: true, category: cat && cat.name, body };
    await api('PATCH', 'https://api.kick.com/public/v1/channels', { token, body });
    return { category: cat && cat.name, body };
  },
};

async function main() {
  const argv = process.argv.slice(2);
  const flag = (n) => argv.includes(n);
  const val = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const dry = flag('--dry-run');
  const only = val('--only');
  if (only && !adapters[only]) {
    console.error(`[sync] Unknown --only "${only}" (use: ${Object.keys(adapters).join(' | ')})`);
    process.exit(1);
  }

  const meta = await resolveMeta({ videoId: val('--video') });
  console.log(`[sync] YouTube (${meta.source}): "${meta.title}"  [${meta.live}]  ${meta.url}`);
  if (meta.live !== 'live') console.warn('[sync] WARNING: that video is not live right now. Metadata is still copied.');

  if (meta.thumbnailUrl) {
    const dest = await downloadThumbnail(meta.thumbnailUrl, path.join(OUT_DIR, 'thumbnail.jpg'));
    console.log(`[sync] Thumbnail saved: ${dest}`);
  }

  const results = await syncMeta(meta, { dry, platforms: only ? [only] : undefined });
  if (Object.values(results).some((r) => r.error)) process.exitCode = 1;
}

/** Push one YouTube meta to each platform and record the outcome in out/last-sync.json. */
async function syncMeta(meta, { dry = false, platforms = Object.keys(adapters), log = console } = {}) {
  const results = {};
  for (const platform of platforms) {
    const payload = buildPayload(meta, platform);
    try {
      results[platform] = await adapters[platform](payload, dry);
      log.log(`[sync] ${platform}: ${dry ? 'would set' : 'updated'} (category: ${results[platform].category || 'unchanged'})`, JSON.stringify(results[platform].body));
    } catch (e) {
      results[platform] = { error: e.message };
      log.error(`[sync] ${platform} FAILED: ${e.message}`);
    }
  }
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, 'last-sync.json'), JSON.stringify({ at: new Date().toISOString(), meta, results }, null, 2));
  } catch (_) { /* the record is a convenience; never fail a sync over it */ }
  return results;
}

/**
 * Keeps Twitch/Kick title, tags, category and language in step with the YouTube broadcast while the
 * relay runs. Looks for the live video every minute until found (a broadcast takes a moment to show
 * as live), then re-reads it every MULTISTREAM_SYNC_MINUTES and only PATCHes a platform whose
 * payload changed or whose last update failed. Nothing is sent while no YouTube video is live, so
 * an old title is never pushed. Returns a stop() function.
 */
function startAutoSync({ platforms, log = console, findMs = 60e3, everyMs, maxSearches = 6 } = {}) {
  const targets = (platforms || Object.keys(adapters)).filter((p) => adapters[p]);
  const pollMs = everyMs || Math.max(1, Number(process.env.MULTISTREAM_SYNC_MINUTES) || 5) * 60e3;
  const applied = {}; // platform -> JSON of the payload it last accepted
  let videoId = null;
  let searches = 0;
  let timer = null;
  let stopped = false;
  let lastWarn = '';
  const warn = (msg) => { if (msg !== lastWarn) log.warn(`[sync] ${msg}`); lastWarn = msg; };

  async function tick() {
    const meta = videoId
      ? await getVideoMeta(videoId)
      : await findCurrentVideo({ allowSearch: searches < maxSearches, onSearch: () => { searches++; } });
    if (!meta || meta.live === 'none') {
      if (videoId) warn(`YouTube video ${videoId} is no longer live; Twitch/Kick metadata left as is.`);
      else warn('No live YouTube broadcast yet; will retry. Set VIDEO_ID in .env to skip the search.');
      videoId = null;
      return false;
    }
    if (videoId !== meta.videoId) log.log(`[sync] Mirroring YouTube ${meta.videoId} (${meta.source || 'poll'}): "${meta.title}"`);
    videoId = meta.videoId;
    const due = targets.filter((p) => applied[p] !== JSON.stringify(buildPayload(meta, p)));
    if (!due.length) return true;
    const results = await syncMeta(meta, { platforms: due, log });
    for (const p of due) applied[p] = results[p].error ? undefined : JSON.stringify(buildPayload(meta, p));
    lastWarn = '';
    return true;
  }

  async function loop() {
    let found = false;
    try { found = await tick(); } catch (e) { warn(`auto sync: ${e.message}`); }
    if (!stopped) timer = setTimeout(loop, found ? pollMs : findMs);
  }
  loop();
  return function stop() { stopped = true; clearTimeout(timer); };
}

module.exports = { fitTitle, cleanTags, scrubTitle, hashtags, buildPayload, adapters, findCategory, syncMeta, startAutoSync };

if (require.main === module) {
  main().catch((e) => { console.error('[sync] FAILED:', e.message); process.exit(1); });
}
