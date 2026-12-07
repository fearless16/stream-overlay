'use strict';
// Reads the YouTube live broadcast's metadata (title, description, tags, thumbnail) with the
// same read-only API key the chat bridge already uses. No YouTube OAuth needed.
require('dotenv').config();
const fs = require('fs');
const path = require('path');

const API = 'https://www.googleapis.com/youtube/v3';
const CHANNEL_ID = (process.env.CHANNEL_ID || 'UCQtCMKPc41MHd7hujVuGm5g').trim();

async function yt(endpoint, params) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new Error('YOUTUBE_API_KEY missing in .env');
  const url = `${API}/${endpoint}?${new URLSearchParams({ ...params, key })}`;
  const res = await fetch(url);
  const body = await res.json();
  if (body.error) throw new Error(`YouTube ${endpoint}: ${body.error.code} ${body.error.message}`);
  return body;
}

/** Newest video of the channel that is live right now (search.list: 100 quota units). */
async function findLiveVideoId(channelId = CHANNEL_ID) {
  const r = await yt('search', { part: 'id', channelId, eventType: 'live', type: 'video', maxResults: '1' });
  return r.items && r.items[0] ? r.items[0].id.videoId : null;
}

/** YouTube language ("hi", "en-IN", "zxx") as a 2-letter code Twitch accepts, else null. */
function platformLanguage(lang) {
  const code = String(lang || '').toLowerCase().split(/[-_]/)[0];
  return /^[a-z]{2}$/.test(code) ? code : null;
}

/**
 * @param {string} videoId
 * @returns {Promise<{videoId,title,description,tags,categoryId,language,live,thumbnailUrl,url}>}
 */
async function getVideoMeta(videoId) {
  const r = await yt('videos', { part: 'snippet,status', id: videoId });
  const item = r.items && r.items[0];
  if (!item) throw new Error(`YouTube video ${videoId} not found (private or wrong id?)`);
  const s = item.snippet;
  const t = s.thumbnails || {};
  const best = t.maxres || t.standard || t.high || t.medium || t.default;
  return {
    videoId,
    title: s.title,
    description: s.description || '',
    tags: s.tags || [],
    categoryId: s.categoryId,
    language: platformLanguage(s.defaultAudioLanguage || s.defaultLanguage),
    live: s.liveBroadcastContent, // 'live' | 'upcoming' | 'none'
    thumbnailUrl: best ? best.url : null,
    url: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

/**
 * The broadcast that is on air (or about to be). VIDEO_ID from .env is checked first because the chat
 * bridge already runs on it and a lookup costs 1 quota unit; the channel live search (100 units)
 * is the fallback. Never returns an ended video, so a stale VIDEO_ID cannot leak last match's title.
 * @returns {Promise<object|null>} video meta with `source`, or null when nothing is live
 */
async function findCurrentVideo({ allowSearch = true, onSearch } = {}) {
  const envId = (process.env.VIDEO_ID || '').trim();
  if (envId) {
    const meta = await getVideoMeta(envId).catch(() => null);
    if (meta && meta.live !== 'none') return { ...meta, source: '.env VIDEO_ID' };
  }
  if (!allowSearch) return null;
  if (onSearch) onSearch();
  const id = await findLiveVideoId();
  return id ? { ...(await getVideoMeta(id)), source: 'channel live search' } : null;
}

/**
 * Resolve which video to mirror: explicit id > the live broadcast > VIDEO_ID from .env even if not live.
 * `live` in the result tells the caller whether it is really on air.
 */
async function resolveMeta({ videoId } = {}) {
  if (videoId) return { ...(await getVideoMeta(videoId)), source: 'argument' };
  const current = await findCurrentVideo();
  if (current) return current;
  if (process.env.VIDEO_ID) return { ...(await getVideoMeta(process.env.VIDEO_ID.trim())), source: '.env VIDEO_ID (not live)' };
  throw new Error('No live YouTube broadcast found and no video id given');
}

async function downloadThumbnail(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`thumbnail download failed: ${res.status}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

module.exports = { findLiveVideoId, getVideoMeta, findCurrentVideo, resolveMeta, downloadThumbnail, platformLanguage, CHANNEL_ID };
