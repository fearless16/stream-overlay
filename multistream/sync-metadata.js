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
// Optional .env: STREAM_CATEGORY (default tries "Cricket" then "Sports"), TWITCH_CATEGORY, KICK_CATEGORY,
// STREAM_TAGS (comma list), STREAM_LANGUAGE (e.g. hi, en), STREAM_TITLE_SUFFIX.
require('dotenv').config();
const path = require('path');
const fs = require('fs');
const { resolveMeta, downloadThumbnail } = require('./youtube');
const { getAccessToken } = require('./auth');

const OUT_DIR = path.join(__dirname, 'out');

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

/** Cut at a word boundary, never mid-word, with an ellipsis when shortened. */
function fitTitle(title, max) {
  const t = title.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = Array.from(t).slice(0, max - 1).join(''); // by code point: never splits an emoji
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:\-|(]+$/, '') + '…';
}

/** Twitch tags: letters/digits only (any language), no spaces, <=25 chars, <=10, unique. */
function cleanTags(raw, { tags, tagLen }) {
  const seen = new Set();
  const out = [];
  for (const r of raw) {
    const t = String(r).replace(/[^\p{L}\p{N}]/gu, '');
    if (!t || t.length > tagLen) continue;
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
  // Single-word YouTube tags (team/player names, hashtags) make good extra platform tags.
  const ytWords = meta.tags.filter((t) => !/\s/.test(t));
  return {
    title: fitTitle(scrubTitle(meta.title) + suffix, lim.title),
    tags: cleanTags([...base, ...ytWords], lim),
    // Twitch has a dedicated "Cricket" category; fall back to Sports where a platform lacks one.
    categories: [process.env[`${platform.toUpperCase()}_CATEGORY`] || process.env.STREAM_CATEGORY, 'Cricket', 'Sports'].filter(Boolean),
    language: process.env.STREAM_LANGUAGE || null,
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

  const results = {};
  for (const platform of Object.keys(adapters)) {
    if (only && only !== platform) continue;
    const payload = buildPayload(meta, platform);
    try {
      results[platform] = await adapters[platform](payload, dry);
      console.log(`[sync] ${platform}: ${dry ? 'would set' : 'updated'} (category: ${results[platform].category || 'unchanged'})`, JSON.stringify(results[platform].body));
    } catch (e) {
      results[platform] = { error: e.message };
      console.error(`[sync] ${platform} FAILED: ${e.message}`);
    }
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'last-sync.json'), JSON.stringify({ at: new Date().toISOString(), meta, results }, null, 2));
  if (Object.values(results).some((r) => r.error)) process.exitCode = 1;
}

module.exports = { fitTitle, cleanTags, scrubTitle, buildPayload, adapters, findCategory };

if (require.main === module) {
  main().catch((e) => { console.error('[sync] FAILED:', e.message); process.exit(1); });
}
