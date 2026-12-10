# YouTube greeting bot

Says hello in the live chat, once per stream, to each viewer who shows up. It does **not**
answer comments.

## Flow

```
yt-chat-server.js ──ws:8765──▶ bot.js ──▶ viewers.js ──▶ greeter.js ──▶ youtube-sender.js
                                          who to greet    local model     posts in chat
                                                          on :8080
```

## Where to change things

| To change…                                   | Edit                |
|----------------------------------------------|---------------------|
| The bot's voice, examples, instructions      | `prompt.js`         |
| What may or may not be posted                | `reply-checks.js`   |
| Who gets greeted and when                    | `viewers.js`        |
| Retries, model settings, backup behaviour    | `greeter.js`        |
| Nicknames for regulars, backup lines         | `greetings.json`    |
| Signing in and posting to YouTube            | `youtube-sender.js` |
| Settings and file locations                  | `config.js`         |
| Queue, delays, chat connection, status file  | `bot.js`            |

## Behaviour the owner has asked for

Keep these unless the owner says otherwise.

- Greet only. Never reply to what a viewer wrote.
- Greet first-time **and** returning viewers, each once per stream.
- Greetings sound like a person typing Roman Hinglish, and do not repeat.
- Regulars are called by their nickname.
- The model is small and runs on the CPU, because OBS needs the GPU.

## Run and test

Start with `start-bot.bat` (or the repo's `start-system.bat`).

Unit tests, no model or network needed:

```powershell
npm run test:bot
```

To run the real bot without posting or touching real data, set `BOT_DRY_RUN=1` and point
`BOT_DATA_DIR` at an empty folder. In the live chat, the host can type `!testgreet`.

## Files the bot writes

All are ignored by git. `global-users.json` holds real viewers' details and this repo is
public, so never commit it.

| File                    | Holds                                      |
|-------------------------|--------------------------------------------|
| `global-users.json`     | Every viewer ever seen (decides "new")     |
| `session.json`          | Who has been greeted this stream           |
| `recent-greetings.json` | Lines already used, to avoid repeats       |
| `bot-status.json`       | Health, read by the Stream Check page      |

## Conventions

- A choice that is not obvious from the code gets a `/* Decision: … */` comment saying why.
- `config.js` is the only place that reads `process.env`.
- Modules that do I/O take `fetchImpl`, `now`, `random` or `log` as options so tests can
  replace them.
- `bot-status.json` fields are read by `../cyber-monitor.js`; change both together.
- The entry point stays `bot.js`: `stop-system.bat` finds the process by that path.
