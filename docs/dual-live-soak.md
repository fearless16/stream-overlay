# Dual-stream soak test: runbook

This is gate 3 of `docs/obs-dual-format-plan.md` (section 7): a horizontal-only baseline, a 30–60 minute dual rehearsal, then a six-hour soak. Everything runs on an **unlisted** event with Auto-start and Auto-stop off. Nothing here starts or stops a feed. The recorder only reads.

## What is judged

| Gate | Pass rule | Source |
| --- | --- | --- |
| Horizontal stays sending | No unexplained down episode of 15 s or more during the dual phase | Plan's "no unexplained disconnect" |
| Portrait stays sending | Same rule for portrait | Same |
| Portrait heartbeat | No unexplained gap of 30 s or more while portrait is sending | Plan's heartbeat rule; 30 s is **assumed** |
| Drop and lag rates | Every rolling five-minute window under 0.5%, per feed, per category: network drops, encoder lag, render lag | Plan: under 0.5% per category |
| Horizontal within its baseline | Dual fps no more than 2 below baseline; kbps at least 85% of baseline; network drop no more than 0.5 points above | Plan says "within baseline". The numbers are **assumed** |
| Memory growth after warmup | First and last 30 minutes of the dual phase, OBS RAM and chat/control memory, growth at most 10% | Plan: no sustained growth. 10% and 30 minutes are **assumed** |
| Operator checks | No "check bad" mark; at least one "check ok" per hour | Plan's lip-sync and visible-error checks, done by a person |

Assumed values are the defaults in `dual-format/soak.cjs`. Change them there and here together.

Warmup: the first 10 minutes of the dual phase are not judged for rates or steady-state comparisons.

Fault windows: anything between `fault-begin` and `fault-end` marks is reported as deliberate. It is excluded from the rate and continuity gates. Anything else is unexplained.

Not measured by the recorder: browser-source DOM and socket growth, lip sync (you judge it at each check), YouTube ingest health (confirm in Studio at each check), and the chat bridge's socket count.

## Before the run

1. **Windows will not sleep.** Settings → System → Power & battery → Screen and sleep → "When plugged in, put my device to sleep after": **Never**. Turn off automatic restarts for updates for the run.
2. **Keys.** Both OBS instances stream to the unlisted event's keys. The readiness check only confirms the two keys differ. It cannot tell whether an event is public, so check this yourself in Studio.
3. **Disk.** The recorder writes a few MB per six hours (bounded, rotated at 8 MB). Keep at least 1 GB free where `%LOCALAPPDATA%` is.
4. **Harness tests pass:** `node --test tests/soak.cjs` should report 19 passing.
5. **Activation first.** Run the activation steps once (the status check, the control page, and a go-live that you stop again) before starting either session. This runbook assumes they work. They have not yet been run against live OBS.

## Run order

Two sessions, in this order. Each session gets its own folder.

**Session A: rehearsal (about 1.5 hours).** Gives a first look at the gates before the long run.

1. Open a terminal in the repo and leave it open:
   `node dual-format/soak.cjs record --phase baseline`
   It prints the session folder. Ctrl+C in this window later stops the recorder only.
2. Start horizontal streaming with OBS's own **Start Streaming**. Portrait stays off. Let it run **30 minutes** (horizontal-only baseline).
3. Run `node dual-format/soak.cjs phase dual` in another terminal.
4. Start the control page: `npm run dual-live`, then open `http://127.0.0.1:8768/`. Wait until the page shows horizontal as Healthy (not Warning). Click **Arm: go live both feeds**, then **Confirm** within 20 seconds. Horizontal is already sending and Healthy, so it is left alone and portrait starts. If horizontal is Warning, go-live refuses. Wait for Healthy and arm again.
5. Run the dual phase for **60 minutes**. Mark a check at about 30 minutes and at the end (see "Hourly checks").
6. Stop: `node dual-format/soak.cjs mark stop rehearsal over`. On the page, click **Arm: stop both feeds**, then **Confirm**. In Studio, end the event. Ctrl+C in the recorder window.
7. Read the result: `node dual-format/soak.cjs summary`. Fix anything marked FAIL before session B. Rehearsal A is expected to show INCOMPLETE for memory growth, which needs 70 minutes of dual.

**Session B: six-hour soak.** Same steps with `dual` for **six hours**, then:

- Session B's folder is a new one. Do not reuse session A's.
- Expect the whole run to take about 6.5 hours plus setup.

## Hourly checks

Every hour, while the soak runs:

```
node dual-format/soak.cjs mark check ok previews, lip sync with a clap, shared chat, phone view
```

If something is wrong, mark it bad and say what it is:

```
node dual-format/soak.cjs mark check bad portrait lip sync drifts about 200 ms
```

At each check, also look at Studio's stream health for both events: bitrate, dropped frames and connection status. Do not mark a check ok without looking.

## Deliberate faults (optional, counted separately)

Use these only to check recovery, and only while you are watching. Mark them, or they count as unexplained:

```
node dual-format/soak.cjs mark fault-begin unplugged portrait camera for 30 s
(do it)
node dual-format/soak.cjs mark fault-end
```

Ideas from the plan: unplug the portrait camera or mic, reload the portrait browser source, restart the chat bridge.

## Reading the result

```
node dual-format/soak.cjs summary
```

- **PASS** only when every gate passes.
- **FAIL** means a gate failed. The line says which gate and when, for example the first unexplained episode.
- **INCOMPLETE** means some gate has too little data, or the hourly checks are missing. It is not a pass.

Each session folder contains `samples-000.jsonl` (and further numbered parts), `events.jsonl`, and `summary.json`. The folder is `%LOCALAPPDATA%\StreamOverlay\soak\<start time>\`. It is outside Git. The recorder does not log stream keys, WebSocket passwords or chat text.

## If a gate fails

| Gate | First thing to check |
| --- | --- |
| Continuity (horizontal or portrait) | The first episode's time. Match it to Studio's connection status and to the OBS log for that instance. Check the upload first; the plan budgets about 65% of the lowest sustained upload. |
| Drop and lag rates | The worst window's time. Network drops usually mean too much bitrate for the upload. Encoder or render lag usually means the machine is overloaded; watch GPU and CPU in OBS Stats. |
| Heartbeat | Portrait's browser source. A reload or refresh is the plan's recovery. Check whether the chat bridge is running. |
| Within baseline | Portrait is slowing horizontal. Stop portrait (**Arm: stop portrait**) and check the run again before continuing. |
| Memory growth | Which series grew. Growing OBS RAM points to browser sources. Growing chat or control memory points to the Node process. Stop and fix before a public run. |
| Checks | Read the "check bad" note. Fix the cause and rerun. |

If go-live ever shows **Horizontal did not report Healthy** or **Portrait start timed out**, do not press it again. Read the page's steps first. The plan's rule is: nothing is retried blindly.

## Limits of this harness (read before relying on it)

- It has not been run against live OBS or YouTube yet. The first real run is the first real test. The first thing to look at is whether the samples show real counter values rather than errors.
- Graceful shutdown: the test suite covers the recorder's writes, but not Ctrl+C itself. A hard stop still leaves a readable session (a torn last line is skipped). A clean stop writes a `stopped` event.
- Encoder lag uses OBS's output-thread counters over output-thread frames. Render lag uses render-thread counters. Network drops use the stream's own counters. These are the closest OBS exposes, and they are not the same as YouTube's own counts.
- The assumed thresholds are judgement calls, not measurements from this channel. Adjust them after Session A if they are too strict or too loose, and record why in the commit.

## Public use after the soak

The plan's gate 4 applies: a lower-stakes match first, not a marquee game. Do not switch to the public event until both sessions show PASS (session A may be INCOMPLETE only for memory growth) and every hourly check is marked ok.
