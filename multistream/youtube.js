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

/**
 * @param {string} videoId
 * @returns {Promise<{videoId,title,description,tags,categoryId,live,thumbnailUrl,url}>}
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
    live: s.liveBroadcastContent, // 'live' | 'upcoming' | 'none'
    thumbnailUrl: best ? best.url : null,
    url: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

/**
 * Resolve which video to mirror: explicit id > the channel's live broadcast > VIDEO_ID from .env.
 * `live` in the result tells the caller whether it is really on air.
 */
async function resolveMeta({ videoId } = {}) {
  let id = videoId;
  let source = 'argument';
  if (!id) {
    id = await findLiveVideoId();
    source = 'channel live search';
  }
  if (!id && process.env.VIDEO_ID) {
    id = process.env.VIDEO_ID;
    source = '.env VIDEO_ID (not live)';
  }
  if (!id) throw new Error('No live YouTube broadcast found and no video id given');
  const meta = await getVideoMeta(id);
  return { ...meta, source };
}

async function downloadThumbnail(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`thumbnail download failed: ${res.status}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

module.exports = { findLiveVideoId, getVideoMeta, resolveMeta, downloadThumbnail, CHANNEL_ID };
