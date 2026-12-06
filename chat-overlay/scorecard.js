/* Chat overlay: Scorecard state, number tweens, score markup and updateScore().
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
    SCORECARD — Diff-based, animated, state-of-the-art
    ════════════════════════════════════════ */
let currentScore = null;
let _animFrameIds = new Map();

const _teamColorMap = {};
const _teamPalette = [
  '#0ea5e9', '#f97316', '#22c55e', '#ef4444', '#a855f7',
  '#eab308', '#ec4899', '#14b8a6', '#f43f5e', '#6366f1',
  '#84cc16', '#06b6d4', '#d946ef', '#f59e0b', '#10b981',
];
let _paletteIdx = 0;

function getTeamColor(name) {
  if (!name) return '#6366f1';
  const key = name.trim().toLowerCase();
  if (!_teamColorMap[key]) {
    _teamColorMap[key] = _teamPalette[_paletteIdx % _teamPalette.length];
    _paletteIdx++;
  }
  return _teamColorMap[key];
}

function animateNumber(el, from, to, duration = 500) {
  if (!el) return;
  const key = el.dataset.animKey || Math.random().toString(36);
  el.dataset.animKey = key;
  if (_animFrameIds.has(key)) cancelAnimationFrame(_animFrameIds.get(key));
  const start = performance.now();
  const diff = to - from;
  function tick(now) {
    const elapsed = now - start;
    const progress = Math.min(elapsed / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    el.textContent = String(Math.round(from + diff * eased));
    if (progress < 1) _animFrameIds.set(key, requestAnimationFrame(tick));
    else _animFrameIds.delete(key);
  }
  _animFrameIds.set(key, requestAnimationFrame(tick));
}

// updateScore rebuilds the scorecard markup, which restarts every CSS
// animation in it. Looping ones (score shimmer, striker star, wicket ball,
// rate-bar sweep) are pinned to the start of the page timeline, so a rebuilt
// element carries on in the same phase instead of snapping back to frame 0.
function _keepLoopPhase(root) {
  if (!root.getAnimations) return;
  for (const a of root.getAnimations({ subtree: true })) {
    if (a.effect?.getTiming().iterations === Infinity) a.startTime = 0;
  }
}

// Two payloads that differ only in where they came from are the same score.
function _sameScore(a, b) {
  return JSON.stringify({ ...a, source: undefined }) === JSON.stringify({ ...b, source: undefined });
}

function _parseScore(scoreStr) {
  if (!scoreStr || scoreStr === '-') return { runs: 0, wickets: null, hasWickets: false };
  const m = String(scoreStr).trim().match(/^(\d+)(?:\s*[\/\-]\s*(\d+))?/);
  return {
    runs: parseInt(m?.[1]) || 0,
    wickets: m?.[2] != null ? parseInt(m[2]) || 0 : null,
    hasWickets: m?.[2] != null,
  };
}

function _scoreHtml(parsed) {
  const wk = parsed.hasWickets ? `<span class="sc-t-sep">/</span><span class="sc-t-wk" data-anim="wk">${parsed.wickets}</span>` : '';
  return `<span class="sc-t-runs" data-anim="runs">${parsed.runs}</span>${wk}`;
}

function _isBlankScore(score) {
  const s = String(score ?? '').trim();
  return !s || s === '-' || s === '--' || /^yet\s+to\s+bat$/i.test(s) || /^dnb$/i.test(s);
}

function _teamScoreBlock(team, parsed) {
  if (_isBlankScore(team.score)) {
    return `<div class="sc-t-score blank">${esc(team.note || 'Yet to bat')}</div>`;
  }
  return `<div class="sc-t-score" data-runs="${parsed.runs}" data-wk="${parsed.wickets ?? ''}">${_scoreHtml(parsed)}</div>`;
}

function _teamMeta(team, showBalls) {
  if (_isBlankScore(team.score)) return '';
  // Formats with no overs (The Hundred) show exact balls bowled instead. The
  // flag comes stamped in the payload from the poller's FORMATS config — the
  // overlay never special-cases a format name.
  if (showBalls) {
    if (team.balls != null) return `${esc(team.balls)} balls`;
    return team.overs ? `${esc(team.overs)} ov` : '';
  }
  return team.overs ? `${esc(team.overs)} ov` : '';
}

function _inningLabel(inning) {
  if (inning == null) return 'Batting';
  const i = parseInt(inning, 10);
  if (isNaN(i)) return 'Batting';
  const s = i === 1 ? 'st' : i === 2 ? 'nd' : i === 3 ? 'rd' : 'th';
  return i + s + ' Inn';
}

// Rate bars are colored by how close the rate is to the format's realistic
// ceiling, not by an absolute scale: a Test CRR of 3.5 is normal (green-ish),
// the same number in a T20 would be terrible. The ceiling comes stamped in
// the payload from the poller's FORMATS config (T20 12, ODI 10, Test 6,
// HUN RPB 3); the fmt-based fallback only covers legacy payloads.
function _rateMax(fmt, label, rateMax) {
  if (rateMax != null) return rateMax;
  if (label === 'RPB') return 3;
  if (fmt === 'T20') return 12;
  if (fmt === 'ODI') return 10;
  if (fmt === 'Test') return 6;
  return 15;
}

function _rateBarHtml(label, value, maxRate) {
  const num = parseFloat(value) || 0;
  const pct = Math.min(100, (num / (maxRate || 15)) * 100);
  const color = pct >= 70 ? '#22c55e' : pct >= 45 ? '#eab308' : '#ef4444';
  return `<div class="sc-rate"><span class="sc-rate-label">${label}</span><span class="sc-rate-val">${esc(value)}</span><div class="sc-rate-track"><div class="sc-rate-fill" style="width:${pct}%;background:${color}"></div></div></div>`;
}

function updateScore(data, source) {
  if (!data || !data.teams) {
    DOM.scContent.innerHTML = '<div class="sc-empty">No match data</div>';
    return;
  }

  const merged = { ...data };
  if (source) merged.source = source;
  if (currentScore) {
    // A backfill may only bridge fields a provider transiently omitted on the
    // SAME delivery. Delivery identity is the lastBallSeq (absolute ball
    // number); when it is missing on either side we CANNOT prove identity, so
    // no backfill happens — showing a partial scorecard is safer than gluing
    // a fresh team score to stale batter/bowler/over/wicket state.
    const seqA = currentScore.lastBallSeq;
    const seqB = merged.lastBallSeq;
    const sameDelivery = seqA != null && seqB != null && Number(seqA) === Number(seqB);
    if (sameDelivery) {
      if (!merged.batsmen && currentScore.batsmen) merged.batsmen = currentScore.batsmen;
      if (!merged.bowler && currentScore.bowler) merged.bowler = currentScore.bowler;
      if (!merged.currentOver && currentScore.currentOver) merged.currentOver = currentScore.currentOver;
      if (!merged.partnership && currentScore.partnership) merged.partnership = currentScore.partnership;
      if (!merged.lastWicket && currentScore.lastWicket &&
          _countWickets(currentScore) === _countWickets(merged)) {
        // lastWicket names ONE dismissal. Backfilling is only safe when no new
        // wicket fell between the two states — otherwise the PREVIOUS wicket's
        // how-out text would be typed onto a fresh dismissal (and a frozen
        // ballNbr on Test/Cricbuzz can't prove the delivery changed either).
        merged.lastWicket = currentScore.lastWicket;
      }
      if (!merged.target && currentScore.target) merged.target = currentScore.target;
    }
  }

  // The same score can arrive twice (WebSocket and the control page's storage
  // event). A repeat changes nothing, so it must not rebuild or flash the card.
  if (currentScore && _sameScore(currentScore, merged)) return;

  const prev = currentScore;
  currentScore = merged;
  const events = _detectEvents(prev, merged);

  function _changed(path) {
    if (!prev) return true;
    const get = (obj, p) => p.split('.').reduce((o, k) => o?.[k], obj);
    return JSON.stringify(get(prev, path)) !== JSON.stringify(get(merged, path));
  }

  const t1 = merged.teams[0] || {};
  const t2 = merged.teams[1] || {};
  const bm = merged.batsmen || [];
  const bw = merged.bowler || null;
  const t1Color = getTeamColor(t1.name);
  const t2Color = getTeamColor(t2.name);
  const fmt = merged.format || '';
  const inning = merged.inning || null;
  // Render hints stamped by the poller's FORMATS config. Fallbacks only cover
  // legacy payloads / test fixtures that predate the stamps.
  const showBalls = merged.showBalls ?? (fmt === 'HUN');
  const rateMetric = merged.rateMetric || (fmt === 'HUN' ? 'rpb' : 'crr');

  let h = '<div class="sc-bd">';
  h += `<div class="sc-tms" style="--t1c:${t1Color};--t2c:${t2Color}">`;

  const t1ScoreChanged = _changed('teams.0.score');
  const t1Parsed = _parseScore(t1.score);
  const t1Badge = _inningLabel(inning);
  h += `<div class="sc-t active${t1ScoreChanged ? ' sc-score-changed' : ''}"><div class="sc-t-badge">${t1Badge}</div><div class="sc-t-flag">${_flag(t1.name, t1.flag, t1.abbr)}</div><div class="sc-t-name" title="${esc(t1.name || 'T1')}">${esc(t1.name || 'T1')}</div>${_teamScoreBlock(t1, t1Parsed)}<div class="sc-t-ov">${_teamMeta(t1, showBalls)}</div></div>`;

  h += `<div class="sc-vs">${fmt ? `<span class="sc-format-badge">${esc(fmt)}</span>` : ''}VS</div>`;

  const t2ScoreChanged = _changed('teams.1.score');
  const t2Parsed = _parseScore(t2.score);
  const t2Badge = _isBlankScore(t2.score) ? 'Waiting' : _inningLabel(inning ? inning - 1 : null);
  h += `<div class="sc-t${t2ScoreChanged ? ' sc-score-changed' : ''}"><div class="sc-t-badge">${t2Badge}</div><div class="sc-t-flag">${_flag(t2.name, t2.flag, t2.abbr)}</div><div class="sc-t-name" title="${esc(t2.name || 'T2')}">${esc(t2.name || 'T2')}</div>${_teamScoreBlock(t2, t2Parsed)}<div class="sc-t-ov">${_teamMeta(t2, showBalls)}</div></div>`;
  h += '</div>';

  if (bm.length) {
    // Slide-in only when the batter NAMES change (a dismissal/new batter/new
    // side). Runs/balls update constantly and used to re-play the whole row
    // animation on every poll; the number tween below handles run changes.
    const batsmenChanged = !prev ||
      (prev.batsmen || []).map(b => b.name).sort().join('|') !==
      (merged.batsmen || []).map(b => b.name).sort().join('|');
    h += '<div class="sc-bmen">';
    bm.forEach((b, i) => {
      const stagger = batsmenChanged ? `animation-delay:${i * 100}ms;` : '';
      const entryClass = batsmenChanged ? ' sc-bm-enter' : '';
      h += `<div class="sc-bm${entryClass}" style="${stagger}"><span class="sc-bm-name">${esc(b.name)}${b.striker ? '<span class="str">★</span>' : ''}</span><span class="sc-bm-score"><span data-bm-runs="${i}">${esc(b.runs || '0')}</span><span class="sc-bm-score-balls">(${esc(b.balls || '0')})</span></span></div>`;
    });
    h += '</div>';
  }

  if (bw) {
    const oversDecimal = parseOvers(bw.overs);
    const eco = oversDecimal > 0 ? (parseInt(bw.runs || 0) / oversDecimal).toFixed(2) : '0.00';
    // Formats with no overs (The Hundred) rate a bowler in RPB (runs per
    // ball), never economy. Driven by the payload's rateMetric flag.
    const rateTxt = (bw.rpb)
      ? `RPB ${bw.rpb}`
      : (rateMetric === 'rpb' && parseInt(bw.balls || '0', 10) > 0)
        ? `RPB ${(parseInt(bw.runs || 0) / parseInt(bw.balls, 10)).toFixed(2)}`
        : `ECO ${eco}`;
    // Flash only when the bowler CHANGES (new bowler), not on every ball —
    // his figures change on nearly every delivery.
    const bowlerChanged = !prev || (prev.bowler?.name) !== (merged.bowler?.name);
    // No-overs formats show balls bowled instead of overs.
    const figTxt = showBalls && bw.balls != null
      ? `${esc(bw.wickets || '0')}/${esc(bw.runs || '0')} (${esc(bw.balls)} balls)`
      : `${esc(bw.wickets || '0')}/${esc(bw.runs || '0')} (${esc(bw.overs || '0')} ov)`;
    h += `<div class="sc-bowler${bowlerChanged ? ' sc-bowler-changed' : ''}"><span class="sc-bowler-name">${esc(bw.name)} <span class="sc-bowler-eco">${rateTxt}</span></span><span class="sc-bowler-fig">${figTxt}</span></div>`;
  }

  if (merged.currentOver?.length) {
    const prevOverLen = prev?.currentOver?.length || 0;
    h += '<div class="sc-over"><span class="sc-over-label">This Over</span>';
    merged.currentOver.forEach((ball, i) => {
      let cls = 'sc-ball';
      if (ball === '·' || ball === '.') cls += ' dot';
      else if (ball === 'W' || ball === 'w') cls += ' wicket';
      else if (ball === '4') cls += ' four';
      else if (ball === '6') cls += ' six';
      else if (ball === 'wd' || ball === 'nb') cls += ' wide';
      const isNew = i >= prevOverLen;
      if (isNew) cls += ' sc-ball-pop';
      h += `<div class="${cls}" style="animation-delay:${isNew ? (i - prevOverLen) * 80 : 0}ms">${esc(ball)}</div>`;
    });
    h += '</div>';
  }

  if (merged.rpb || merged.crr || merged.rrr) {
    h += '<div class="sc-rates">';
    // The Hundred has no run rate — RPB (runs per ball) is the only rate it
    // shows. CRR/RRR are for per-over formats. The metric and the color
    // ceiling come from the poller's FORMATS config via the payload.
    if (rateMetric === 'rpb') {
      if (merged.rpb) h += _rateBarHtml('RPB', merged.rpb, _rateMax(fmt, 'RPB', merged.rateMax));
    } else {
      if (merged.crr) h += _rateBarHtml('CRR', merged.crr, _rateMax(fmt, 'CRR', merged.rateMax));
      if (merged.rrr) h += _rateBarHtml('RRR', merged.rrr, _rateMax(fmt, 'RRR', merged.rateMax));
    }
    h += '</div>';
  }

  if (merged.target && merged.target.current && merged.target.total) {
    let pct = 0;
    const total = parseInt(merged.target.total);
    if (total > 0) pct = Math.min(100, (parseInt(merged.target.current || 0) / total) * 100);
    const targetChanged = _changed('target.current');
    // "Need 0" is not a chase — the batting side has already passed the
    // target. Show a clean label instead of a nonsensical "Need 0".
    const reached = parseInt(merged.target.current || '0', 10) >= parseInt(merged.target.total || '0', 10);
    const needText = reached
      ? 'Target'
      : (merged.target.need ? `Need ${esc(merged.target.need)}${merged.target.balls ? ' from ' + esc(merged.target.balls) : ''}` : 'Target');
    h += `<div class="sc-target"><div class="sc-target-label"><span>${needText}</span><span>${esc(merged.target.current)} / ${esc(merged.target.total)}</span></div><div class="sc-target-bar"><div class="sc-target-fill${targetChanged ? ' sc-target-anim' : ''}" style="width:${pct}%"></div></div></div>`;
  }

  if (merged.partnership) h += `<div class="sc-partner">Partnership: ${esc(merged.partnership)}</div>`;
  if (merged.lastWicket) h += `<div class="sc-last-wk">Last Wicket: ${esc(merged.lastWicket)}</div>`;
  if (merged.leadTrail) h += `<div class="sc-lead-trail">${esc(merged.leadTrail)}</div>`;
  // Test day/session (crex exposes day + session; cricbuzz keeps it inside the
  // status text, so this line never duplicates).
  if (merged.day || merged.session || merged.session2) {
    const sessParts = [];
    if (merged.day) sessParts.push(`Day ${esc(merged.day)}`);
    if (merged.session && merged.session !== '--') sessParts.push(esc(merged.session));
    if (merged.session2 && merged.session2 !== '--') sessParts.push(esc(merged.session2));
    if (sessParts.length) h += `<div class="sc-session">${sessParts.join(' • ')}</div>`;
  }
  // A Test's innings history — every innings so far, live one highlighted.
  if (fmt === 'Test' && Array.isArray(merged.innings) && merged.innings.length) {
    h += '<div class="sc-innings">';
    merged.innings.forEach(inn => {
      const liveCls = inn.live ? ' sc-inn-live' : '';
      const meta = (showBalls && inn.balls != null) ? `${inn.balls}b` : (inn.overs ? `${esc(inn.overs)} ov` : '');
      h += `<div class="sc-inn-chip${liveCls}"><span class="sc-inn-name">${esc(inn.name)}</span><span>${esc(inn.score)}</span>${meta ? `<span>${meta}</span>` : ''}</div>`;
    });
    h += '</div>';
  }
  // The status fades in only when its text changes, not on every rebuild.
  if (merged.status) h += `<div class="sc-status${_changed('status') ? '' : ' sc-status-same'}">${esc(merged.status)}</div>`;
  h += '</div>';

  DOM.scContent.innerHTML = h;
  _keepLoopPhase(DOM.scContent);

  if (prev) {
    const prevT1 = _parseScore(prev.teams?.[0]?.score);
    const prevT2 = _parseScore(prev.teams?.[1]?.score);
    const t1RunsEl = DOM.scContent.querySelector('.sc-t:first-child .sc-t-runs');
    const t1WkEl = DOM.scContent.querySelector('.sc-t:first-child .sc-t-wk');
    if (t1RunsEl && prevT1.runs !== t1Parsed.runs) animateNumber(t1RunsEl, prevT1.runs, t1Parsed.runs, 500);
    if (t1WkEl && t1Parsed.hasWickets && prevT1.hasWickets && prevT1.wickets !== t1Parsed.wickets) animateNumber(t1WkEl, prevT1.wickets, t1Parsed.wickets, 400);
    const t2RunsEl = DOM.scContent.querySelector('.sc-t:last-child .sc-t-runs');
    const t2WkEl = DOM.scContent.querySelector('.sc-t:last-child .sc-t-wk');
    if (t2RunsEl && prevT2.runs !== t2Parsed.runs) animateNumber(t2RunsEl, prevT2.runs, t2Parsed.runs, 500);
    if (t2WkEl && t2Parsed.hasWickets && prevT2.hasWickets && prevT2.wickets !== t2Parsed.wickets) animateNumber(t2WkEl, prevT2.wickets, t2Parsed.wickets, 400);

    if (prev.batsmen && merged.batsmen) {
      merged.batsmen.forEach((b, i) => {
        const prevB = prev.batsmen?.[i];
        if (prevB && prevB.name === b.name) {
          const prevRuns = parseInt(prevB.runs || 0);
          const currRuns = parseInt(b.runs || 0);
          if (prevRuns !== currRuns) {
            const el = DOM.scContent.querySelector(`[data-bm-runs="${i}"]`);
            if (el) animateNumber(el, prevRuns, currRuns, 500);
          }
        }
      });
    }
  }

  if (!prev) {
    DOM.scContent.querySelectorAll('.sc-rate-fill').forEach(el => {
      const targetWidth = el.style.width;
      el.style.width = '0%';
      requestAnimationFrame(() => { requestAnimationFrame(() => { el.style.width = targetWidth; }); });
    });
  }

  if (prev && _changed('target.current')) {
    const fillEl = DOM.scContent.querySelector('.sc-target-fill');
    if (fillEl) {
      const prevTotal = parseInt(prev.target?.total || merged.target.total);
      const prevCurr = parseInt(prev.target?.current || 0);
      const prevPct = prevTotal > 0 ? Math.min(100, (prevCurr / prevTotal) * 100) : 0;
      fillEl.style.transition = 'none';
      fillEl.style.width = prevPct + '%';
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          fillEl.style.transition = 'width 600ms cubic-bezier(0.22, 1, 0.36, 1)';
          fillEl.style.width = Math.min(100, (parseInt(merged.target.current || 0) / parseInt(merged.target.total)) * 100) + '%';
        });
      });
    }
  }

  // Animation dispatch: wickets check their dismissal type first (and defer
  // while it is still unknown), boundaries dedup on a source-agnostic key, and
  // the generic border flash is skipped whenever a cricket animation ran —
  // otherwise sc-update would overlap the moving ball/field graphic.
  const wicketHandled = _handleWicketAnim(DOM.scorecard, merged, prev, events);
  let animHandled = wicketHandled;
  // A wicket that is merely PARKED (still waiting on its how-out text) does
  // not block a boundary — the pending wicket owns only the sc-update flash,
  // not the whole screen. A running cricket animation does block it.
  if (events.boundary && (window.AnimationStage || !_cricketAnimTimer) && _shouldFireBoundaryAnim(events.boundary, merged.currentOver, merged.lastBallSeq)) {
    const kind = events.boundary === '6' ? '6' : '4';
    _afterWicket(() => _triggerCricketAnim(DOM.scorecard, kind));
    animHandled = true;
  }
  if (animHandled) {
    // A cricket animation (or a deferred wicket still waiting on its how-out
    // text) owns the flash — drop any border-flash class left behind so the
    // scorecard stays clean for the graphic.
    DOM.scorecard.classList.remove('sc-update');
  } else if (!_cricketAnimTimer && !_msAnimTimer) {
    DOM.scorecard.classList.remove('sc-update');
    void DOM.scorecard.offsetWidth;
    DOM.scorecard.classList.add('sc-update');
  }

  // Milestone celebrations — batter every 50 (50/100/150/200/250), bowler
  // 3/4/5-wicket haul. Fires on LIVE score deltas only (never the first
  // snapshot) and runs on its own layer, after the ball's own celebration:
  // a six that brings up a fifty plays 6 then 50, and a wicket that completes
  // a 3-for plays the dismissal (and DUCK!) then the haul, even when the
  // wicket is still waiting on its how-out text.
  // The first snapshot still runs detection so it records each batter's and
  // bowler's starting figures; only a later update may celebrate.
  const milestones = _detectMilestones(merged);
  if (prev && milestones.length) {
    milestones.forEach(ms => _afterWicket(() => _triggerMilestoneAnim(DOM.scorecard, ms.type, ms.name)));
    DOM.scorecard.classList.remove('sc-update');
  }

  setTimeout(() => {
    DOM.scContent.querySelectorAll('.sc-bm-enter').forEach(el => { el.classList.remove('sc-bm-enter'); el.style.animationDelay = ''; });
    DOM.scContent.querySelectorAll('.sc-ball-pop').forEach(el => { el.classList.remove('sc-ball-pop'); el.style.animationDelay = ''; });
  }, 1200);

}
