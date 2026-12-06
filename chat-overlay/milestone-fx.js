/* Chat overlay: Batter milestone and bowler haul celebration on the scorecard.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
   MILESTONE ENGINE — batter 50/100/150/200/250, bowler 3/4/5-wicket haul
   Fires off live score deltas in updateScore (never on the first
   snapshot), renders on its own sc-ms-layer (2 lines: milestone
   label + CONGRATULATIONS) so the classic cricket celebrations
   are untouched.
   ════════════════════════════════════════ */
let _msCtx = null, _msW = 0, _msH = 0, _msParts = [], _msFrame = null;
const _msBurstTimers = new Set();
let _msAnimTimer = null;
const _msClock = _pkFrameClock();
let _msQueued = null;   // milestone held while a classic celebration runs
let _scQueued = null;   // classic celebration held while a milestone runs
let _msBatter = {};        // batter name -> Set of milestone runs already celebrated
let _msBowlers = {};       // bowler name -> { lastWk, fired: Set of hauls celebrated }

const _MAX_PARTS = 320;
// Sprites, frame clock and physics step live in particle-kit.js.

function _msCanvasInit() {
  const c = document.getElementById('sc-ms-canvas');
  if (!c) return;
  const dpr = window.devicePixelRatio || 1;
  const layer = document.getElementById('sc-ms-layer');
  const r = layer.getBoundingClientRect();
  c.width = Math.max(10, r.width * dpr); c.height = Math.max(10, r.height * dpr);
  c.style.width = r.width + 'px'; c.style.height = r.height + 'px';
  _msCtx = c.getContext('2d'); _msCtx.scale(dpr, dpr);
  _msW = r.width; _msH = r.height;
}

function _msSpawn(cx, cy, n, o) {
  if (window.AnimationStage && !String(AnimationStage.status().active || '').startsWith('milestone-')) return;
  for (let i = 0; i < n && _msParts.length < _MAX_PARTS; i++) _msParts.push(_scP(cx, cy, o));
}

function _msRender(ts) {
  const ctx = _msCtx;
  if (!ctx) return;
  const dt = _msClock(ts);
  ctx.clearRect(0, 0, _msW, _msH);
  let alive = false;
  for (let i = 0; i < _msParts.length; i++) {
    const p = _msParts[i];
    if (p.l <= 0) continue;
    alive = true;
    _pkStep(p, dt, _msW, _msH, 60);
    const alpha = _pkAlpha(p.l, p.ml);
    const sz = p.s * (0.3 + 0.7 * alpha);
    ctx.globalAlpha = alpha * p.op;
    ctx.fillStyle = p.c;
    if (p.gl) { const gr = sz * 3.4; ctx.drawImage(_glowSprite(p.c), p.x - gr, p.y - gr, gr * 2, gr * 2); }
    if (p.t === 1) {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillRect(-sz, -sz * 0.3, sz * 2, sz * 0.6); ctx.restore();
    } else if (p.t === 2) {
      ctx.strokeStyle = p.c; ctx.lineWidth = 1.5 + 2 * alpha;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.beginPath();
      ctx.moveTo(0, -sz); ctx.lineTo(sz, 0); ctx.lineTo(0, sz); ctx.lineTo(-sz, 0);
      ctx.closePath(); ctx.stroke(); ctx.restore();
    } else if (p.t === 3) {
      const spr = _textSprite(p.c, p.txt || '0');
      const target = sz * 2.2 / _TEXT_SPRITE_FONT * _TEXT_SPRITE_PX;
      ctx.drawImage(spr, p.x - target / 2, p.y - target / 2, target, target);
    } else if (p.t === 4) {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.beginPath();
      ctx.moveTo(0, -sz); ctx.lineTo(-sz * 0.866, sz * 0.5); ctx.lineTo(sz * 0.866, sz * 0.5);
      ctx.closePath(); ctx.fill(); ctx.restore();
    } else if (p.t === 5) {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.beginPath();
      ctx.moveTo(0, -sz); ctx.lineTo(sz * 0.7, 0); ctx.lineTo(0, sz); ctx.lineTo(-sz * 0.7, 0);
      ctx.closePath(); ctx.fill(); ctx.restore();
    } else if (p.t === 7) {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.beginPath();
      for (let k = 0; k < 10; k++) {
        const r = k % 2 === 0 ? sz : sz * 0.45;
        const ang = -Math.PI / 2 + k * Math.PI / 5;
        const px = Math.cos(ang) * r, py = Math.sin(ang) * r;
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill(); ctx.restore();
    } else if (p.t === 9) { // Cyber Hexagon
      ctx.strokeStyle = p.c; ctx.lineWidth = 2 + alpha * 2;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.beginPath();
      for (let j = 0; j < 6; j++) {
        ctx.lineTo(sz * 1.5 * Math.cos(j * Math.PI / 3), sz * 1.5 * Math.sin(j * Math.PI / 3));
      }
      ctx.closePath(); ctx.stroke(); ctx.restore();
    } else if (p.t === 10) { // Sci-Fi HUD Ring
      ctx.strokeStyle = p.c; ctx.lineWidth = 1 + alpha * 3;
      ctx.save(); ctx.translate(p.x, p.y);
      ctx.beginPath(); ctx.arc(0, 0, sz * 2, p.rot, p.rot + Math.PI * 1.2);
      ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, sz * 1.2, -p.rot, -p.rot + Math.PI * 0.8);
      ctx.stroke();
      ctx.restore();
    } else if (p.t === 11) { // Laser Streak
      ctx.fillStyle = p.c;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(Math.atan2(p.vy, p.vx));
      ctx.fillRect(-sz * 3, -sz * 0.2, sz * 6, sz * 0.4);
      ctx.restore();
    } else {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillRect(-sz, -sz, sz * 2, sz * 2); ctx.restore();
    }
  }
  ctx.globalAlpha = 1;
  if (alive) _msFrame = requestAnimationFrame(_msRender);
  else { _msParts = []; _msFrame = null; }
}

function _msSpawnEvent(type) {
  const setTimeout = (fn, delay) => {
    const id = window.setTimeout(() => { _msBurstTimers.delete(id); fn(); }, delay);
    _msBurstTimers.add(id); return id;
  };
  _msCanvasInit();
  _msParts = [];
  if (_msFrame) { cancelAnimationFrame(_msFrame); _msFrame = null; }
  const cx = _msW / 2, cy = _msH / 2;
  const burst = (n, cols, opts) => _msSpawn(cx, cy, n, Object.assign({ scatter: 55, g: 0.03, d: 0.97 }, opts, { c: cols }));
  // Color identity per event — matches the CSS gradients
  const C50  = ['#00e5ff', '#2979ff', '#00c8ff', '#7b4dff', '#a7f3ff'];
  const C100 = ['#ff2ec4', '#ff0080', '#ff8adf', '#c084fc', '#ff00a0'];
  const C150 = ['#c6ff00', '#aaff00', '#00e676', '#4caf50', '#d9ff4d'];
  const C200 = ['#ffd700', '#ffb300', '#ff9100', '#ff6d00', '#ffe45c'];
  const C250 = ['#b06bff', '#8b5cf6', '#6d28d9', '#c4a0ff', '#7c3aed'];
  const C3   = ['#00ffa3', '#00e676', '#00c853', '#5cffb0', '#a7ffdc'];
  const C4   = ['#ff5252', '#ff1744', '#d50000', '#ff8a80', '#ff6b6b'];
  const C5   = ['#ff9100', '#ffab40', '#ff3d00', '#ff6d00', '#ffcc80'];
  if (type === 50) {
    burst(150, C50, { l: 3.6, sp: 3 + Math.random() * 13, gl: 16, t: [7,0,0,0,1,4,5] });
    setTimeout(() => burst(80, [C50[0], C50[4]], { l: 2.6, sp: 2 + Math.random() * 7, gl: 12, t: [1,4,5,7] }), 250);
    setTimeout(() => _msSpawn(cx, cy, 60, { c: [C50[0], C50[3], '#fff'], l: 2.4, sp: 1 + Math.random() * 4, g: 0.02, d: 0.99, gl: 14, t: 3, txt: Math.random() > 0.5 ? '0' : '1', scatter: 70 }), 550);
    setTimeout(() => burst(26, [C50[0], C50[3]], { l: 2.8, sp: 1 + Math.random() * 3, g: 0, d: 0.99, gl: 10, t: 7, s: 8 + Math.random() * 12, scatter: 20 }), 800);
  } else if (type === 100) {
    burst(170, C100, { l: 3.8, sp: 4 + Math.random() * 15, gl: 18, t: [7,0,0,0,1,4,5] });
    setTimeout(() => burst(90, [C100[2], C100[0]], { l: 2.8, sp: 2 + Math.random() * 8, gl: 14, t: [1,4,5,7] }), 250);
    setTimeout(() => _msSpawn(cx, cy, 70, { c: [C100[0], '#fff', C100[3]], l: 2.4, sp: 1 + Math.random() * 4, g: 0.02, d: 0.99, gl: 16, t: 3, txt: '✦', scatter: 70 }), 550);
    setTimeout(() => burst(20, [C100[2], C100[0]], { l: 3, sp: 1 + Math.random() * 3, g: 0, d: 0.99, gl: 12, t: 7, s: 10 + Math.random() * 14, scatter: 24 }), 800);
  } else if (type === 150) {
    burst(190, C150, { l: 4, sp: 4 + Math.random() * 16, gl: 18, t: [7,0,0,0,1,4,5] });
    setTimeout(() => burst(110, [C150[0], C150[2]], { l: 3, sp: 2 + Math.random() * 9, gl: 14, t: [1,4,5,7] }), 250);
    setTimeout(() => _msSpawn(cx, cy, 80, { c: [C150[0], C150[2], '#fff'], l: 2.6, sp: 1 + Math.random() * 5, g: 0.02, d: 0.99, gl: 16, t: 3, txt: '✦', scatter: 80 }), 550);
    setTimeout(() => burst(30, [C150[0], C150[2]], { l: 3.2, sp: 1 + Math.random() * 3, g: 0, d: 0.99, gl: 12, t: 7, s: 9 + Math.random() * 14, scatter: 24 }), 800);
  } else if (type === 200) {
    burst(210, C200, { l: 4, sp: 4 + Math.random() * 16, gl: 18, t: [7,0,0,0,1,4,5] });
    setTimeout(() => burst(120, [C200[0], C200[2]], { l: 3, sp: 2 + Math.random() * 9, gl: 14, t: [1,4,5,7] }), 250);
    setTimeout(() => _msSpawn(cx, cy, 90, { c: [C200[0], C200[3], '#fff'], l: 2.6, sp: 1 + Math.random() * 5, g: 0.02, d: 0.99, gl: 16, t: 3, txt: '✦', scatter: 80 }), 550);
    setTimeout(() => burst(34, [C200[2], C200[0]], { l: 3.2, sp: 1 + Math.random() * 3, g: 0, d: 0.99, gl: 12, t: 7, s: 9 + Math.random() * 14, scatter: 24 }), 800);
  } else if (type === 250) {
    burst(230, C250, { l: 4.2, sp: 4 + Math.random() * 17, gl: 20, t: [7,0,0,0,1,4,5] });
    setTimeout(() => burst(130, [C250[0], C250[2]], { l: 3, sp: 2 + Math.random() * 10, gl: 15, t: [1,4,5,7] }), 250);
    setTimeout(() => _msSpawn(cx, cy, 100, { c: [C250[0], C250[3], '#fff'], l: 2.8, sp: 1 + Math.random() * 5, g: 0.02, d: 0.99, gl: 18, t: 3, txt: '✦', scatter: 90 }), 550);
    setTimeout(() => burst(38, [C250[1], C250[0]], { l: 3.4, sp: 1 + Math.random() * 3, g: 0, d: 0.99, gl: 13, t: 7, s: 10 + Math.random() * 15, scatter: 26 }), 800);
  } else if (type === 'haul3') {
    burst(160, C3, { l: 3.6, sp: 3 + Math.random() * 14, gl: 16, t: [7,0,0,0,1,4,5] });
    setTimeout(() => burst(100, [C3[0], C3[1]], { l: 2.8, sp: 2 + Math.random() * 8, gl: 14, t: [1,4,5,7] }), 200);
    setTimeout(() => _msSpawn(cx, cy, 60, { c: [C3[0], C3[1], '#fff'], l: 2.5, sp: 2 + Math.random() * 5, g: 0.03, d: 0.98, gl: 16, t: 3, txt: '⚡', scatter: 60 }), 450);
    setTimeout(() => burst(40, [C3[1], C3[0]], { l: 3, sp: 1 + Math.random() * 3, g: 0, d: 0.99, gl: 12, t: 7, s: 10 + Math.random() * 16, scatter: 20 }), 700);
  } else if (type === 'haul4') {
    burst(185, C4, { l: 3.8, sp: 3 + Math.random() * 15, gl: 18, t: [7,0,0,0,1,4,5] });
    setTimeout(() => burst(110, [C4[0], C4[2]], { l: 3, sp: 2 + Math.random() * 9, gl: 15, t: [1,4,5,7] }), 200);
    setTimeout(() => _msSpawn(cx, cy, 70, { c: [C4[0], C4[3], '#fff'], l: 2.6, sp: 2 + Math.random() * 5, g: 0.03, d: 0.98, gl: 18, t: 3, txt: '⚡', scatter: 65 }), 450);
    setTimeout(() => burst(45, [C4[1], C4[0]], { l: 3.1, sp: 1 + Math.random() * 3, g: 0, d: 0.99, gl: 13, t: 7, s: 11 + Math.random() * 16, scatter: 22 }), 700);
  } else if (type === 'haul5') {
    burst(210, C5, { l: 4, sp: 4 + Math.random() * 16, gl: 20, t: [7,0,0,0,1,4,5] });
    setTimeout(() => burst(125, [C5[0], C5[2]], { l: 3, sp: 2 + Math.random() * 10, gl: 16, t: [1,4,5,7] }), 200);
    setTimeout(() => _msSpawn(cx, cy, 80, { c: [C5[0], C5[1], '#fff'], l: 2.7, sp: 2 + Math.random() * 5, g: 0.03, d: 0.98, gl: 18, t: 3, txt: '⚡', scatter: 70 }), 450);
    setTimeout(() => burst(50, [C5[2], C5[0]], { l: 3.2, sp: 1 + Math.random() * 3, g: 0, d: 0.99, gl: 14, t: 7, s: 11 + Math.random() * 17, scatter: 24 }), 700);
  }
  _msRender();
}

function _triggerMilestoneAnim(card, type, name, fromStage = false) {
  if (!fromStage && window.AnimationStage) return AnimationStage.enqueue('milestone-' + type, () => {
    _triggerMilestoneAnim(card, type, name, true);
    return () => {
      clearTimeout(_msAnimTimer); _msAnimTimer = null;
      _msBurstTimers.forEach(id => clearTimeout(id)); _msBurstTimers.clear();
      if (_msFrame) cancelAnimationFrame(_msFrame);
      _msFrame = null; _msParts = [];
      _msCtx?.clearRect(0, 0, _msW, _msH);
      card.classList.remove('sc-ms-50', 'sc-ms-100', 'sc-ms-150', 'sc-ms-200', 'sc-ms-250', 'sc-ms-3', 'sc-ms-4', 'sc-ms-5');
      $('sc-ms-layer').classList.remove('active');
    };
  }, 4050);
  const layer = document.getElementById('sc-ms-layer');
  if (!card || !layer) return;
  // A classic celebration owns the screen — hold this milestone and play it
  // the moment that animation ends, so the two never overlap.
  if (_cricketAnimTimer) { _msQueued = { type, name }; return; }
  const cls = type === 'haul3' ? 'sc-ms-3'
    : type === 'haul4' ? 'sc-ms-4'
    : type === 'haul5' ? 'sc-ms-5'
    : 'sc-ms-' + type;
  if (_msAnimTimer) { clearTimeout(_msAnimTimer); _msAnimTimer = null; }
  card.classList.remove('sc-ms-50', 'sc-ms-100', 'sc-ms-150', 'sc-ms-200', 'sc-ms-250', 'sc-ms-3', 'sc-ms-4', 'sc-ms-5');
  layer.classList.remove('active');
  void card.offsetWidth;
  card.classList.add(cls);
  layer.classList.add('active');
  _msSpawnEvent(type);
  _msAnimTimer = setTimeout(() => {
    card.classList.remove('sc-ms-50', 'sc-ms-100', 'sc-ms-150', 'sc-ms-200', 'sc-ms-250', 'sc-ms-3', 'sc-ms-4', 'sc-ms-5');
    layer.classList.remove('active');
    _msAnimTimer = null;
    // A classic celebration that arrived mid-milestone plays the moment this ends.
    if (_scQueued) { const q = _scQueued; _scQueued = null; _triggerCricketAnim(card, q); }
  }, 4000);
}

// Returns every milestone crossed this update, in play order: each batter's
// biggest new one, then the bowler's haul. Several can land in one update
// (a run-out on the ball that brings up a fifty, or a poll that caught two
// balls), and none may be dropped. A batter or bowler seen for the first time
// only sets a baseline, and the caller ignores the result of the first
// snapshot, so a half-watched match does not celebrate milestones that fell
// before the overlay opened.
function _detectMilestones(merged) {
  const out = [];
  if (!merged || !Array.isArray(merged.batsmen)) return out;
  (merged.batsmen || []).forEach(b => {
    if (!b || !b.name) return;
    const runs = parseInt(b.runs, 10);
    if (isNaN(runs)) return;
    // First sighting is a baseline, like the bowler's below: milestones the
    // batter passed before the overlay saw them are marked, never celebrated.
    if (!_msBatter[b.name]) {
      _msBatter[b.name] = new Set([50, 100, 150, 200, 250].filter(m => runs >= m));
      return;
    }
    const set = _msBatter[b.name];
    // Same name back below 30 = a fresh innings, allow the milestone again.
    if (runs < 30 && set.has(50)) set.clear();
    const crossed = [50, 100, 150, 200, 250].filter(m => runs >= m && !set.has(m));
    if (crossed.length) {
      const m = crossed[crossed.length - 1];
      set.add(m);
      out.push({ type: m, name: b.name });
    }
  });
  const bw = merged.bowler;
  if (bw && bw.name) {
    const wk = parseInt(bw.wickets, 10);
    const wkNum = isNaN(wk) ? 0 : wk;
    // Each bowler keeps their own record, because bowlers swap every over:
    // a bowler back for a new spell who takes a wicket on its first ball
    // still has the haul celebrated. The first sighting is a baseline, and
    // a bowler back at 0 wickets has started a new innings.
    const seen = _msBowlers[bw.name];
    if (!seen || (wkNum === 0 && seen.lastWk > 0)) {
      _msBowlers[bw.name] = { lastWk: wkNum, fired: new Set() };
    } else {
      // Only celebrate hauls actually crossed this update, each exactly once.
      const hauls = [3, 4, 5].filter(h => wkNum >= h && h > seen.lastWk && !seen.fired.has(h));
      if (hauls.length) {
        const h = hauls[hauls.length - 1];
        seen.fired.add(h);
        out.push({ type: 'haul' + h, name: bw.name });
      }
      seen.lastWk = Math.max(seen.lastWk, wkNum);
    }
  }
  return out;
}
