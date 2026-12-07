# Multistream: setup, sync and growth playbook

Researched 2026-12-06. Items marked **UNVERIFIED** were not confirmed on an official page.
Nobody can promise "viral"; this is what raises the odds and what avoids getting the channels actioned.

## 1. How the pipeline works now

```
OBS (4K60) --FFmpeg output--> rtmp://127.0.0.1/live/obs  (node-media-server hub, npm run multistream)
                                   |-- ffmpeg --> Twitch   (1080p60 H.264 CBR 6000k, 2 s keyframes)
                                   '-- ffmpeg --> Kick     (same encode, RTMPS)
```

- Your horizontal OBS canvas is 3840x2160 @ 60. The old relay used `-c:v copy`, which sent 4K60 to
  platforms that accept at most 1080p60. `multistream/Platform.js` now probes the feed and copies only
  when it already fits (H.264, <=1080p, <=60 fps, <=6 Mbps); otherwise it re-encodes with `h264_amf`.
- AMD gotcha (verified here): `-usage lowlatency` ignores `-g` and emits one keyframe forever.
  The relay uses `lowlatency_high_quality`, which gives keyframes exactly every 2.000 s.
- Tunables in `.env`: `MULTISTREAM_MODE=auto|copy|transcode`, `MULTISTREAM_ENCODER=h264_amf|libx264`,
  `TWITCH_BITRATE_K`, `KICK_BITRATE_K` (default 6000), `TWITCH_RTMP_URL` (Mumbai: `rtmps://aps30.contribute.live-video.net/app`).
- Upload: two 6 Mbps encodes need about 12+ Mbps sustained on top of the YouTube feed. Size the uplink for the sum.
- Platform limits: Twitch 1080p60 = 6000 kbps CBR, 2 s keyframe, AAC (broadcasting-guidelines). Kick: CBR only,
  1000-8000 kbps, 1080p60 max, H.264 only (no HEVC), 2 s keyframe, 48 kHz stereo (help.kick.com).
  Keep both platforms at the same quality: Twitch requires the Twitch viewer experience not be worse than elsewhere.

### One click: start-all.bat / stop-all.bat

- `start-all.bat` runs `start-system.bat all` (no y/n question, relay included), then `npm run go-live`.
  `npm run go-live` runs a preflight first:
  - It checks that ffmpeg/ffprobe are installed, Twitch/Kick are enabled with stream keys, the relay is on port 1935,
    the chat bridge is up, and the Twitch/Kick logins work.
  - It reads the OBS recording settings and checks that they send to `rtmp://127.0.0.1:1935/live/obs`.
  - It starts OBS if it is closed.
  - It starts the relay feed (OBS recording) and the YouTube stream (OBS Start Streaming).
  - It waits until every relay reports a bitrate, then asks Twitch/Kick whether the channel shows as live.
- `stop-all.bat` runs `npm run go-live -- --stop`, then `stop-system.bat`:
  - It stops the feed and the YouTube stream, then waits for the relays to close (about 30 s, see below)
    so the overlay returns to its YouTube layout.
  - `stop-system.bat` then ends every window, including the relay and the monitor.
- `npm run go-live -- --check` runs the preflight only and starts nothing.
  `--no-youtube` leaves OBS Start/Stop Streaming alone; `--no-launch` never opens OBS.
- The relay reports its state in `multistream/out/relay-status.json` every 2 s; go-live reads it.
- node-media-server keeps a dropped feed open for 30 s in case OBS reconnects. The Twitch/Kick relays therefore end
  about 30 s after the feed stops, not at once.
- `OBS_PATH` overrides `C:\Program Files\obs-studio\bin\64bit\obs64.exe`. The OBS WebSocket password is read from
  OBS's own config, or `OBS_WS_PASSWORD`.

## 2. Mirror the YouTube title, category and tags

```powershell
npm run multistream:auth:twitch    # once: prints a code + URL, approve as the channel owner
npm run multistream:auth:kick      # once: needs redirect https://localhost:8793/simulcast/oauth (or KICK_REDIRECT_URI) registered in the Kick dev app; accept the one-time localhost certificate warning
npm run multistream:sync -- --dry-run   # preview, sends nothing
npm run multistream:sync                # live YouTube broadcast -> Twitch + Kick, now
```

- **Automatic:** `npm run multistream` (what `start-system.bat` starts) runs this sync by itself as soon as the OBS feed
  arrives, then re-reads the YouTube video every `MULTISTREAM_SYNC_MINUTES` (default 5) and re-sends only when the title or
  tags changed. Nothing is sent while no YouTube video is live, so an ended `VIDEO_ID` never pushes last match's title.
  `MULTISTREAM_SYNC=off` turns it off. The two `auth` commands above are still needed once, or every sync logs "Not authorized".
- Finds the broadcast via `VIDEO_ID` when that video is live or upcoming (1 quota unit), else the channel live search
  (100 units; the auto sync stops searching after 6 tries). `--video <id>` overrides.
- Title: same as YouTube, with promo of other platforms removed ("Subscribe on YouTube", "Watch on Kick") because Twitch bans it.
  Twitch limit 140 chars. Kick documents no cap; the script stays at 100 to be safe.
- Category: tries `Cricket` then `Sports` (exact name match only). Twitch has a Cricket category; Kick's `/categories/cricket` 404s, so
  expect Sports there unless the v2 search finds one.
- Tags: Twitch max 10, 25 chars, letters/digits only. Twitch advises changing tags each time you go live.
  Order: title hashtags, the YouTube video's tags, description hashtags, then `STREAM_TAGS` (or the default
  Cricket/IndianCricket/Hindi...), which always keeps at least 3 slots. Multi-word tags join ("india vs australia" ->
  `IndiaVsAustralia`); one too long for 25 chars splits per team (`DubaiCapitals`, `DesertVipers`). Tags naming
  another platform (YouTube, yt, Kick, Twitch, Instagram...) or "subscribe" are dropped.
- Description: neither Twitch nor Kick has a per-stream description in its API, so YouTube's description is used only
  for its hashtags.
- Run it **before** going live on Kick when you can. For KPP partners an API category change mid-stream can reset the multistream toggle.
- Language: `STREAM_LANGUAGE=hi`, or else the YouTube video's audio language when it is set (Twitch only; Kick language is dashboard-only).

### Thumbnails (the honest answer)
- Twitch live thumbnails are auto snapshots about every 5 minutes and cannot be customised or refreshed. No API field.
- Kick exposes thumbnail/banner read-only; no write endpoint is documented.
- Workaround: the sync saves `multistream/out/thumbnail.jpg`. Put that image full-screen in an OBS "starting soon" scene for the first
  minutes, so the first snapshot matches your YouTube thumbnail. No guarantee of which frame is sampled.
- YouTube itself can be set via `thumbnails.set` (50 quota units) if you want to push a Twitch/Kick-optimised image back.

## 3. Rules that can get you actioned

| Risk | Detail | Action |
|---|---|---|
| **On-stream promotion (Twitch)** | Banners, titles, QR codes, alerts or chat commands promoting other platforms are banned. Panel/bio links are fine. Twitch warns first. | Handled by the overlay's neutral mode (section 6): the `youtube.com/@prajjwal` banner and SUBSCRIBERS goal are hidden while the relay runs. |
| Merged chat on screen | Twitch FAQ allows personal-use tools; secondary reports say Terms still prohibit on-stream merged chat. | Keep per-platform chat off the shared feed until Twitch Support confirms in writing. |
| Kick multistream toggle | Only KPP partners have it; with it on, KPP earnings drop 50%. Non-partner rules **UNVERIFIED**. | `KICK_PARTNER_MODE=non-partner` is in your `.env`; revisit if you join KPP. |
| Copyright | Twitch/YouTube disable streams on ongoing infringement; sports rebroadcasts are the top strike source. | Never relay TV/broadcaster video, audio or score bugs, or highlights. Your own voice/camera/graphics are the safe lane. |
| Score data | Your poller scrapes live-score sites. ESPNcricinfo terms are personal non-commercial; no licensed-data terms found. **Legal status UNVERIFIED.** | Prefer a licensed score API before monetising. |
| Keys | Kick key reset invalidates the old key instantly. `.tokens.json` and `.env` hold secrets. | Both are git-ignored; never paste keys in chat or logs. |

## 4. Getting discovered (what is sourced vs opinion)

Sourced:
- Twitch directory browsing is filterable by category and tags; tags show on stream cards. Ranking is unpublished.
- Twitch dual format (vertical + horizontal) is open to all streamers (Jun 2026); Twitch reports vertical layouts drive more clicks.
  You already build a portrait feed (`dual-format/`); whether it can feed Twitch dual format from your setup is **UNVERIFIED**.
- Twitch Affiliate (Jun 2026): 25 followers, 4 hours, 4 days, 3 avg viewers on 4 days within 30 days. Partner needs 6 streams at 75 avg.
- Kick Partner eligibility: 75 avg CCV, 30 hours, 25 subs, 250 chatters, 3 VODs / 30 days, 250 followers; "Fast Track" exists for
  creators with an established following elsewhere (your YouTube).
- Raids need 5 viewers on Kick (2 per 24 h). Twitch lets the receiver set viewer range.
- Clips from Twitch can be shared to YouTube/TikTok/Instagram/Snapchat, landscape or portrait.

Opinion (unsourced, but the standard playbook):
1. **Clips are the engine, not the live directory.** A new Twitch/Kick channel with a handful of viewers will not be found by browsing.
   Wickets, last-over finishes and your reaction moments, cut into 20-40 s vertical clips, are what travel (Shorts/Reels/TikTok).
2. Pick one anchor slot and keep it (e.g. every match day, same start time). Consistency feeds Affiliate/Partner thresholds too.
3. Title formula: lead with the match and the hook, not the channel. `IND vs SL T20 LIVE | Hindi commentary + score`.
4. Cross-promote only off-stream: panels, bio, YouTube description, community posts, clip captions.
5. Talk to chat on every platform even though one feed serves all. Kick holds you responsible for everything on the channel.
6. Use Twitch Predictions/Polls (scopes `channel:manage:predictions`, `channel:manage:polls`) for match moments; Kick has channel rewards
   (`channel:rewards:write`) but no predictions/polls API.

## 5. Common mistakes

1. Copying a 4K feed to platforms that cap at 1080p60 (fixed).
2. VBR on Kick (rejected), HEVC on Kick/AMD, keyframes not at 2 s (fixed: verified every 2.000 s).
3. Promoting the other platform in the Twitch title/overlay (title scrubbed; overlay still open, section 6).
4. Changing category on Kick while live (do the sync pre-stream).
5. Refresh tokens: Twitch's are single-use and expire after 30 days idle. The script saves the newest one each refresh; if it ever fails, re-run the auth command.

## 6. Platform-neutral overlay ("clean mode")

OBS renders one canvas, so YouTube and the Twitch/Kick relay see the same pixels. A separate clean render would need a third OBS
instance (camera via virtual camera, its own audio route, extra GPU load on a 4K60 rig) and the same rehearsal the portrait feed needed.
Instead the overlay switches mode while the relay runs:

| Level | Hidden | Use |
|---|---|---|
| `off` | nothing (normal YouTube branding) | YouTube-only streams |
| `clean` (default) | `youtube.com/@prajjwal` banner text (only `#CricketWithPrajjwal` remains), new-subscriber pop-ups (the counter chip stays) | simulcast |
| `strict` | clean + subscriber counter, YouTube chat panel, like animation, member-join, new-viewer alert | if Twitch Support says merged chat on screen is not allowed |

- Automatic: when OBS starts publishing, `npm run multistream` tells the chat bridge `clean`, waits for it to be delivered, then
  starts the relays about 0.8 s later (verified ordering). When the relays stop it sends `off`. If the chat bridge is unreachable
  it warns loudly; start `guardian.js` first. The bridge remembers the level, so refreshing the OBS browser source keeps it.
- Choose the level with `SIMULCAST_CLEAN=off|clean|strict` in `.env`.
- Manual: `npm run multistream:clean -- strict` (or `off`), or add `?clean=1` / `?clean=strict` to the overlay URL in OBS.
- Trade-off: YouTube viewers also see the neutral layout while you simulcast. Set `SIMULCAST_CLEAN=off` to keep full YouTube branding,
  at the risk of a Twitch warning.
- Still not done: score and alert content that comes from YouTube (superchat money effects, sticker FX, comment-on-screen) stays visible in
  every level. The unused `.env` keys `TWITCH_CLEAN_FEED`, `SIMULCAST_OBS_PROFILE`, `TWITCH_BANDWIDTH_TEST` do nothing; ignore or delete them.
- Tests: `npm run test:multistream` (overlay behaviour is checked in headless Chrome against the real `chat-overlay.html`).
