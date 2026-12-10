# Cricket With Prajjwal — Stream Overlay

YouTube Live chat + cricket score overlay wired into OBS Studio. The chat
server bridges YouTube's API to a local WebSocket; OBS loads the HTML
overlay as a Browser Source.

## Quick start (Windows)

| File | What it does |
|------|--------------|
| `start-system.bat` | Starts the chat server, score/hockey pollers, cyber-monitor, the YouTube bot and its local LLM (Gemma 4 E2B on port 8080), each in its own window. Asks whether to also start the Twitch/Kick relay. |
| `stop-system.bat` | Stops everything `start-system.bat` started. |
| `start-all.bat` | One click: `start-system.bat` with the relay, then `npm run go-live` (opens OBS if needed, checks setup, starts the feed, waits until Twitch/Kick are live). |
| `stop-all.bat` | One click: `npm run go-live -- --stop`, then `stop-system.bat`. |
| `start-dual.bat` | Horizontal + portrait (dual-format) daily start. See `docs/obs-dual-format-plan.md`. |

Twitch/Kick simulcast setup and troubleshooting: `docs/multistream-growth.md`.

## Real-mode setup

1. Get a YouTube Data API v3 key: https://console.cloud.google.com/apis/credentials
2. Set `YOUTUBE_API_KEY` in `.env`
3. Set `VIDEO_ID` to the **currently-live** stream's ID (the part after `?v=` in the URL)
4. Start. The chat appears in the overlay within ~5s of being posted.

## Local testing

- `npm run mock` starts a fake chat/score feed on `ws://localhost:8770`. Open
  the overlay with `?ws=ws://localhost:8770` to use it; it does not touch the
  real server ports, YouTube or OBS.
- `npm test` runs the automated test suites (multistream, portrait, animations,
  sticker and money FX).

## Files

```
.env                         - keys and settings (not in git)
chat-overlay.html            - the overlay; scripts and styles live in chat-overlay/
yt-chat-server.js            - YouTube chat bridge + overlay WebSocket (8765) / HTTP (8766)
guardian.js                  - keeps yt-chat-server.js running
live-score-poller.js         - cricket score from Cricbuzz/Crex (guardian-score.js keeps it running)
hockey-score-poller.js       - hockey score (hockey-guardian.js keeps it running)
mock-server.js               - fake feed for testing
youtube-bot/                 - chat bot (greetings via local LLM)
multistream/                 - Twitch/Kick relay, title sync and go-live
dual-format/                 - portrait/dual-format tools
money-fx/, sticker-fx/       - super chat and sticker effects
obs-connect.js               - injects the browser source into OBS via WebSocket v5
stream.sh                    - macOS/Linux menu (legacy)
```

## OBS layer order

Put the **Cricket Overlay** source **above** your camera/capture sources.
The center of the overlay is transparent — let the game feed show through.

## Keyboard shortcuts (in the overlay)

- `Ctrl+1` — toggle scorecard
- `Ctrl+2` — toggle controls panel
- `Ctrl+3` — clear chat
- `Esc` — dismiss the popped comment
