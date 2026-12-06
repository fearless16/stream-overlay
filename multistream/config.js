require('dotenv').config();

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

module.exports = {
  // Input stream configuration
  // The multistream system now strictly requires the local RTMP server to act as the central hub.
  // We ignore legacy env overrides (like UDP) to ensure the Node Media Server catches the stream.
  INPUT_STREAM_URL: 'rtmp://127.0.0.1/live/obs',

  // How the relay prepares video for the outbound platforms.
  //   auto      - probe the OBS feed; copy it when it already fits the platform's limits,
  //               otherwise re-encode (the safe default: the horizontal OBS canvas is 4K60).
  //   copy      - never re-encode (fails on 4K / over-bitrate feeds).
  //   transcode - always re-encode.
  MODE: (process.env.MULTISTREAM_MODE || 'auto').toLowerCase(),
  // h264_amf (AMD GPU, default for this machine) or libx264 (CPU fallback).
  ENCODER: process.env.MULTISTREAM_ENCODER || 'h264_amf',
  // Overlay mode while relaying to Twitch/Kick: off | clean | strict.
  //   clean  - hides the YouTube URL and subscriber goal (Twitch bans promoting other platforms on stream)
  //   strict - clean + hides YouTube chat panel, likes, member joins and new-viewer alerts
  SIMULCAST_CLEAN: process.env.SIMULCAST_CLEAN || 'clean',
  // Output frame rate the keyframe interval is computed from (keyframe every 2 s).
  FPS: num(process.env.MULTISTREAM_FPS, 60),

  // Platforms configuration
  PLATFORMS: {
    TWITCH: {
      enabled: process.env.ENABLE_TWITCH === 'true',
      url: process.env.TWITCH_RTMP_URL || 'rtmp://live.twitch.tv/app',
      key: process.env.TWITCH_STREAM_KEY,
      maxHeight: num(process.env.TWITCH_MAX_HEIGHT, 1080),
      maxBitrateK: num(process.env.TWITCH_BITRATE_K, 6000),
    },
    KICK: {
      enabled: process.env.ENABLE_KICK === 'true',
      url: process.env.KICK_RTMP_URL || 'rtmps://fa723fc1b171.global-contribute.live-video.net:443/app',
      key: process.env.KICK_STREAM_KEY,
      maxHeight: num(process.env.KICK_MAX_HEIGHT, 1080),
      maxBitrateK: num(process.env.KICK_BITRATE_K, 6000),
    },
    INSTAGRAM: {
      enabled: process.env.ENABLE_INSTAGRAM === 'true',
      url: process.env.INSTAGRAM_RTMP_URL || 'rtmps://live-upload.instagram.com:443/rtmp',
      key: process.env.INSTAGRAM_STREAM_KEY,
    }
    // Add more platforms easily via ENV
  }
};
