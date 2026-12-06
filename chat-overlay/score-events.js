/* Chat overlay: Ball-by-ball event detection and the wicket/boundary de-duplication gates.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

function _detectWicketType(lastWicket) {
  if (!lastWicket) return null;
  const s = _normalizeLW(lastWicket);
  // Cricbuzz writes "Batter c Fielder Name b Bowler". The c / st / b markers
  // are lowercase and always follow the batter's name. Matching them
  // case-insensitively, or at the start, read a batter's own initial as a
  // mode: "B Kumar 12 (9)" became bowled, "C Green b Starc" became caught.
  // The fielder between c and b can be anything: "c Finn Allen b",
  // "c R Sharma b", "c & b", "c †Pant b", "c (sub) Patel b".
  const multiWordName = '[A-Za-zÀ-Ý][A-Za-zÀ-Ý\'.-]*(?:\\s+[A-Za-zÀ-Ý][A-Za-zÀ-Ý\'.-]*){0,2}';
  if (/\brun\s*out\b/i.test(s)) return 'runout';
  if (/\blbw\b/i.test(s)) return 'lbw';
  if (/\s(?:c|st)\s+\S.*?\s+b\s/.test(s)) return 'caught';
  // Crex appends a bare mode keyword ("Jamie Smith caught 0 (3)") when the
  // dismissal text is available.
  if (/\b(?:caught|stumped)\b/i.test(s)) return 'caught';
  if (/\bhit\s+wicket\b/i.test(s)) return 'bold';
  // "Batter b Bowler 5(3)" — bowled with no fielder to name.
  if (new RegExp(`\\sb\\s+${multiWordName}`).test(s)) return 'bold';
  if (/\bbowled\b/i.test(s)) return 'bold';
  return null;
}

// Strip Cricbuzz's trailing " - 39/1" score suffix so the batter's own
// figures/mode are matched cleanly (the team score has nothing to do with
// the dismissal type or a duck).
function _normalizeLW(s) {
  return String(s || '').replace(/\s+-\s+\d{1,4}\/\d{1,2}\s*$/, '').trim();
}

function _detectDuck(lastWicket) {
  if (!lastWicket) return false;
  const s = _normalizeLW(lastWicket);
  if (/\b(?:golden\s+)?duck\b/i.test(s)) return true;
  // A duck = the batter's own runs are 0, written as a trailing "0", "0 (2)"
  // or "0(2)". "10 (5)" is NOT a duck — the space-before-0 guard keeps a
  // multi-digit runs figure from matching on its last digit.
  return /(?:^|\s)0(?:\s*\(\s*\d+\s*\))?\s*$/.test(s);
}

function _countWickets(score) {
  let total = 0;
  (score?.teams || []).forEach(t => {
    const p = _parseScore(t.score);
    if (p.hasWickets) total += p.wickets || 0;
  });
  return total;
}

function _detectEvents(prev, curr) {
  const events = { boundary: null, wicket: false };
  if (!prev) return events;
  const prevOver = prev.currentOver || [];
  const currOver = curr.currentOver || [];
  // A "new ball" is one whose absolute sequence number moved on. Comparing the
  // whole currentOver array is not enough: Crex's feed window can SHRINK
  // (~6-8 deliveries kept), and a source flip re-derives a different array for
  // the SAME live state — both used to re-fire a boundary/wicket animation for
  // a ball that already played. Comparing only the last token misses
  // back-to-back identical balls ("...4" → new "4"). lastBallSeq (crex
  // `delivery` / cricbuzz `ballNbr`) is the one stable identity for "a new
  // ball landed", so it gates the event. Without a seq, fall back to the whole
  // array diff (which at least never re-fires a byte-identical over).
  const seqA = curr.lastBallSeq != null ? curr.lastBallSeq : null;
  const seqB = prev.lastBallSeq != null ? prev.lastBallSeq : null;
  const overChanged = JSON.stringify(currOver) !== JSON.stringify(prevOver);
  // An "append" = the previous over view is a strict PREFIX of the new one,
  // i.e. new balls were added at the end. This is the fallback that keeps
  // Tests alive: a Test's ballNbr can be stale (completed innings), so the
  // seq never moves even though the live innings is scoring — but the over
  // array still grows. Appends are provably new balls. Shrinks (Crex feed
  // window) and source-flip re-derives are never prefixes, so they stay
  // suppressed.
  const appended = prevOver.length > 0 && currOver.length > prevOver.length &&
    prevOver.every((b, i) => b === currOver[i]);
  // An over ROLLOVER resets the feed to the first ball of the next over: prev
  // ends the old over's last ball, curr starts the new one, so the array
  // shrank but the last ball CHANGED. With a stale Test seq this is the only
  // signal that a first-ball boundary/wicket landed — the append test can't
  // see it. Shrinks and source-flip re-derives of the SAME live ball keep the
  // same last token, so they stay suppressed. Guarded to prevOver.length >=
  // currOver.length so a genuine append never double-counts.
  const lastChanged = currOver.length > 0 && prevOver.length > 0 &&
    currOver[currOver.length - 1] !== prevOver[prevOver.length - 1];
  const newBall = (currOver.length > 0) && (
    (seqA != null && seqB != null)
      ? (seqA !== seqB || appended || (prevOver.length >= currOver.length && lastChanged))
      : (overChanged || lastChanged)
  );
  if (newBall) {
    const lastBall = currOver[currOver.length - 1];
    if (lastBall === '4' || lastBall === '6') events.boundary = lastBall;
    if (lastBall === 'W' || lastBall === 'w') events.wicket = true;
  }
  if (!events.wicket && _countWickets(curr) > _countWickets(prev)) {
    events.wicket = true;
  }
  if (!events.wicket && prev.batsmen && curr.batsmen) {
    const prevNames = prev.batsmen.map(b => b.name).sort().join('|');
    const currNames = curr.batsmen.map(b => b.name).sort().join('|');
    if (prevNames !== currNames && prev.batsmen.length > 0 && curr.batsmen.length > 0) events.wicket = true;
  }
  // The dismissal type is not read here: the how-out text can still be the
  // previous wicket's, which only _freshHowOut can tell apart.
  return events;
}

// The how-out text of the newest wicket the overlay already accounted for.
// The feed keeps showing the PREVIOUS dismissal's text for a poll or two
// after a new W lands, so a new wicket may only be typed from text that
// differs from this one. Typing it from the stale text replayed the old
// mode, e.g. a previous duck played DUCK! again for the next wicket.
let _lwSpent = null;

// Cricbuzz ends the text with the score at the fall ("... - 56/3"). The
// trailing wicket count says which wicket the text is about.
function _lwWicketNo(lastWicket) {
  const m = String(lastWicket || '').match(/\s-\s+\d{1,4}\/(\d{1,2})\s*$/);
  return m ? Number(m[1]) : null;
}

function _batWickets(score) {
  const p = _parseScore(score?.teams?.[0]?.score);
  return p.hasWickets ? p.wickets : null;
}

// Returns the how-out text when it can be about the wicket that just fell,
// or null while it is still an older dismissal's text.
function _freshHowOut(merged) {
  const lw = merged.lastWicket || '';
  if (!lw || lw === _lwSpent) return null;
  const n = _lwWicketNo(lw);
  const wk = _batWickets(merged);
  if (n != null && wk != null && n < wk) return null;
  return lw;
}

// Plays one dismissal: its type (or a neutral WICKET! when the text never
// said how), then DUCK! when the batter made 0. A duck is an extra beat
// after the dismissal, never a replacement for it.
function _playWicket(card, lw) {
  if (lw) _lwSpent = lw;
  _triggerCricketAnim(card, (lw && _detectWicketType(lw)) || 'wicket');
  if (lw && _detectDuck(lw)) _triggerCricketAnim(card, 'duck');
}

// Celebrations from the same update as a wicket still waiting on its text
// (a bowler's haul, a fifty on a run-out ball, a later boundary) play after
// that wicket, in the order the ball produced them.
function _afterWicket(fn) {
  if (_pendingWicket) _pendingWicket.after.push(fn);
  else fn();
}

function _resolvePendingWicket(card, lw) {
  const p = _pendingWicket;
  if (!p) return;
  clearTimeout(p.timer);
  _pendingWicket = null;
  _playWicket(card, lw);
  p.after.forEach(fn => fn());
}

// One wicket = one animation. Cricbuzz reports a single wicket across up to
// three separate polls: the 'W' ball landing in currentOver, the score-delta
// bump, and the batsmen list swap. Each one makes _detectEvents say
// "wicket" again, which used to re-fire the full animation 2-3 times. This
// tracks the last wicket we animated and suppresses the repeat echoes.
const WICKET_ANIM_COOLDOWN = 20000;
let _wicketFire = { team: '', count: -1, at: 0, lw: '', seq: null, source: '' };

// A wicket's how-out text (Crex lastWicket) lags the 'W' ball by 1-2 polls,
// so firing the instant the count bumps shows a neutral "WICKET!" and the
// cooldown then swallows the typed correction (CAUGHT!/LBW!/…). Instead,
// when the type is unknown at detection time, park the animation in a grace
// window and let the late how-out text upgrade it to the typed burst. The
// window must cover at least 2 poll cycles (default SCORE_POLL_INTERVAL is
// 6000ms) or the typed text still arrives after the neutral fired.
let WICKET_TYPE_GRACE_MS = 12000;
let _pendingWicket = null;

// Test/instrumentation surface only — counts every _triggerCricketAnim call.
let __animFireCount = 0;

function _shouldFireWicketAnim(merged, prev) {
  const team = ((merged.teams?.[0]?.abbr) || (merged.teams?.[0]?.name) || '').trim();
  const total = _countWickets(merged);
  const now = Date.now();
  const lw = merged.lastWicket || '';
  const f = _wicketFire;

  // First wicket event ever: this is the overlay's first read of a live
  // stream. A W-ball already in the currentOver with NO score bump is one of
  // the fallen wickets (a snapshot), not a live dismissal — baseline silently.
  // But if the score-count actually rose since the previous payload, the
  // wicket IS live and must animate even on the first event.
  if (f.team === '' && f.count === -1) {
    const prevCount = prev ? _countWickets(prev) : -1;
    const bumped = prevCount >= 0 && total > prevCount;
    _wicketFire = { team, count: total, at: now, lw, seq: merged.lastBallSeq, source: merged.source };
    return bumped;
  }

  // New batting side: reset the baseline. An innings flip is not a wicket
  // event. A source flip that changes the abbreviation (Crex "SB" vs Cricbuzz
  // "SOU" for the SAME side) is not an innings flip either — re-baseline
  // silently so it can't re-fire. Only an unambiguous score-count rise fires.
  if (f.team !== team) {
    const realWicket = total > f.count;
    _wicketFire = { team, count: total, at: now, lw, seq: merged.lastBallSeq, source: merged.source };
    return realWicket;
  }

  // A count drop means a new innings started — never fire for that.
  if (total < f.count - 2) {
    _wicketFire = { team, count: total, at: now, lw, seq: merged.lastBallSeq, source: merged.source };
    return false;
  }

  // Count strictly rose since the last fire → an unambiguous new wicket.
  // This also covers back-to-back wickets inside the cooldown window.
  if (total > f.count) {
    _wicketFire = { team, count: total, at: now, lw, seq: merged.lastBallSeq, source: merged.source };
    return true;
  }

  // Same count within the cooldown: echo of the wicket we already animated
  // (score-delta landing or batsmen swap). Suppress.
  if (now - f.at < WICKET_ANIM_COOLDOWN) {
    return false;
  }

  // Same count but older than the cooldown: a W-ball here is a new wicket
  // whose score is lagging the commentary — BUT only when the how-out text
  // changed AND the ball is not provably the same one we already animated.
  // A persistent stale W (Crex marks a ball W that isn't a dismissal yet, or
  // echoes an old one) must stay quiet, and the same ball with a late-arriving
  // how-out text must not re-fire once the type already animated via the grace
  // window. When the seq is absent/stale on either side (Cricbuzz/CFLL Test
  // path), we cannot prove identity, so a changed how-out text is allowed to
  // fire — otherwise genuine wickets there would be silently swallowed.
  const sameSeqProven = f.seq != null && merged.lastBallSeq != null && Number(merged.lastBallSeq) === Number(f.seq);
  if (lw && lw !== f.lw && !sameSeqProven) {
    _wicketFire = { team, count: total + 1, at: now, lw, seq: merged.lastBallSeq, source: merged.source };
    return true;
  }
  return false;
}

function _teamAbbrOf(score) {
  return ((score?.teams?.[0]?.abbr) || (score?.teams?.[0]?.name) || '').trim();
}

// Check the dismissal type before animating a wicket. When fresh how-out
// text already names the mode, play it right away. Otherwise hold the wicket
// in _pendingWicket until text about THIS wicket lands (typed upgrade) or the
// grace window expires (neutral "WICKET!", plus DUCK! when the text said 0).
// Returns true whenever the update was wicket-handled, so the caller skips
// the generic sc-update border flash.
function _handleWicketAnim(card, merged, prev, events) {
  const team = _teamAbbrOf(merged);
  const total = _countWickets(merged);
  // The first snapshot's text is about a wicket that fell before the overlay
  // opened, so it can never type a live one.
  if (!prev) _lwSpent = merged.lastWicket || null;
  const pending = _pendingWicket;

  if (pending && pending.team === team && pending.count === total) {
    // Same wicket, still waiting on its how-out text. The text still on the
    // feed may be the previous dismissal's; only fresh text may type it.
    const lw = _freshHowOut(merged);
    if (lw) {
      pending.lw = lw;
      if (_detectWicketType(lw)) _resolvePendingWicket(card, lw);
    }
    // Pending wicket owns the flash whether it fired or is still waiting —
    // suppress the generic border flash for every poll until it resolves.
    return true;
  }
  if (pending) {
    if (pending.team !== team || total > pending.count) {
      // A second wicket landed before the first one's text resolved (a Test
      // collapse), or the pending wicket's side is gone (all out / new
      // innings). That dismissal DID happen, so play it with what it has.
      _resolvePendingWicket(card, pending.lw);
    } else {
      // The count fell back: the wicket was a feed correction. Drop it, but
      // keep what was waiting behind it.
      clearTimeout(pending.timer);
      _pendingWicket = null;
      pending.after.forEach(fn => fn());
    }
  }

  if (!events.wicket || !_shouldFireWicketAnim(merged, prev)) {
    _spendHowOut(merged);
    return false;
  }

  const lw = _freshHowOut(merged);
  if (lw && _detectWicketType(lw)) {
    _playWicket(card, lw);
    return true;
  }
  const p = { team, count: total, lw, after: [], timer: 0 };
  p.timer = setTimeout(() => { if (_pendingWicket === p) _resolvePendingWicket(card, p.lw); }, WICKET_TYPE_GRACE_MS);
  _pendingWicket = p;
  return true;
}

// Text that changed with no new wicket to type belongs to a wicket already
// shown (late text after a neutral WICKET!, or an echo poll), so it must not
// type the next one. Cricbuzz text that is AHEAD of the score (its fall count
// above the current one) is about the wicket about to land; keep it fresh.
function _spendHowOut(merged) {
  const lw = merged.lastWicket || '';
  if (!lw || lw === _lwSpent) return;
  const n = _lwWicketNo(lw);
  const wk = _batWickets(merged);
  if (n != null && wk != null && n > wk) return;
  _lwSpent = lw;
}

// One boundary = one animation. The same 4/6 ball can re-arrive across several
// polls (commentary lag, over resets, source switches); each re-arrival makes
// _detectEvents see a fresh "last ball" and used to re-fire the full animation.
// A boundary is identified by the exact currentOver content — identical content
// inside the cooldown window is the same ball, so the echoes are suppressed. A
// genuinely new boundary appends a ball and changes the content, so it still
// fires — even back-to-back 4s/6s.
const BOUNDARY_ANIM_COOLDOWN = 12000;
let _lastBoundaryAnim = { key: '', type: '', at: 0 };

function _shouldFireBoundaryAnim(type, currOver, seq) {
  const now = Date.now();
  // Key on the whole currentOver + the ball's absolute seq, so that a shrunken
  // Crex feed window, a stale echo, or a source flip can never re-fire the same
  // boundary a second time. Deliberately NOT source-suffixed: the same live
  // boundary arriving via WS, localStorage, or a re-derived over must map to
  // ONE key, or the cooldown can't match across channels and it fires twice.
  const key = JSON.stringify(currOver || []) + '|' + type + '|seq:' + (seq == null ? '' : seq);
  const f = _lastBoundaryAnim;
  if (f.key === key && (now - f.at) < BOUNDARY_ANIM_COOLDOWN) return false;
  _lastBoundaryAnim = { key, type, at: now };
  return true;
}
