/* Chat overlay: Boundary/wicket canvas celebration on the scorecard.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
   CRICKET CANVAS PARTICLE ENGINE
   ════════════════════════════════════════ */
let _scCtx = null;
let _scW = 0, _scH = 0;
let _scParts = [];
const _scBurstTimers = new Set();
let _scAnimFrame = null;
let _cricketAnimTimer = null;
const _scClock = _pkFrameClock();

function _scCanvasInit() {
  const c = document.getElementById('sc-canvas');
  if (!c) return;
  const dpr = window.devicePixelRatio || 1;
  const layer = document.getElementById('sc-anim-layer');
  const r = layer.getBoundingClientRect();
  c.width = r.width * dpr; c.height = r.height * dpr;
  c.style.width = r.width + 'px'; c.style.height = r.height + 'px';
  _scCtx = c.getContext('2d'); _scCtx.scale(dpr, dpr);
  _scW = r.width; _scH = r.height;
}

function _scP(x, y, o) {
  const a = o.a != null ? o.a + (Math.random() - 0.5) * 0.5 : Math.random() * 6.283;
  const sp = o.sp != null ? o.sp * (0.5 + Math.random()) : 2 + Math.random() * 8;
  const clr = Array.isArray(o.c) ? o.c[Math.floor(Math.random() * o.c.length)] : (o.c || '#fff');
  const tArr = Array.isArray(o.t) ? o.t : [o.t || 0];
  const scatter = o.scatter || 0;
  return {
    x: x + (Math.random() - 0.5) * scatter,
    y: y + (Math.random() - 0.5) * scatter,
    vx: Math.cos(a) * sp + (o.dx || 0) * (0.7 + Math.random() * 0.6),
    vy: Math.sin(a) * sp + (o.dy || 0) * (0.7 + Math.random() * 0.6),
    l: (o.l || 1.5) * (0.7 + Math.random() * 0.6),
    ml: o.l || 1.5,
    s: (o.s || (2 + Math.random() * 6)) * (0.4 + Math.random() * 1.2),
    c: clr,
    d: (o.d || 0.97) * (0.96 + Math.random() * 0.04),
    g: (o.g || 0) * (0.5 + Math.random()),
    gl: o.gl || 0, op: (o.op || 0.85) * (0.5 + Math.random() * 0.5),
    t: tArr[Math.floor(Math.random() * tArr.length)],
    rot: Math.random() * 6.283,
    rotV: (Math.random() - 0.5) * 0.25,
    txt: o.txt || '',
  };
}

function _scSpawn(cx, cy, n, o) {
  if (window.AnimationStage && !String(AnimationStage.status().active || '').startsWith('cricket-')) return;
  for (let i = 0; i < n; i++) _scParts.push(_scP(cx, cy, o));
}

function _scRender(ts) {
  const ctx = _scCtx;
  if (!ctx) return;
  const dt = _scClock(ts);
  ctx.clearRect(0, 0, _scW, _scH);
  let alive = false;
  for (let i = 0; i < _scParts.length; i++) {
    const p = _scParts[i];
    if (p.l <= 0) continue;
    alive = true;
    _pkStep(p, dt, _scW, _scH, 50);
    const alpha = _pkAlpha(p.l, p.ml);
    const sz = p.s * (0.3 + 0.7 * alpha);
    ctx.globalAlpha = alpha * p.op;
    ctx.fillStyle = p.c;
    // Halo under the shape; the glyph type carries its own glow.
    if (p.gl && p.t !== 3) _pkGlow(ctx, p.c, p.x, p.y, sz + p.gl * alpha);
    if (p.t === 1) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillRect(-sz, -sz * 0.3, sz * 2, sz * 0.6);
      ctx.restore();
    } else if (p.t === 2) {
      ctx.strokeStyle = p.c;
      ctx.lineWidth = 1.5 + 2 * alpha;
      ctx.beginPath(); ctx.arc(p.x, p.y, sz, 0, 6.283); ctx.stroke();
    } else if (p.t === 3) {
      const spr = _glyphSprite(p.c, p.txt || '✦');
      const target = sz * 2.5 / _GLYPH_SPRITE_FONT * _GLYPH_SPRITE_PX;
      ctx.drawImage(spr, p.x - target / 2, p.y - target / 2, target, target);
    } else if (p.t === 4) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.beginPath();
      ctx.moveTo(0, -sz);
      ctx.lineTo(-sz * 0.866, sz * 0.5);
      ctx.lineTo(sz * 0.866, sz * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (p.t === 5) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.beginPath();
      ctx.moveTo(0, -sz);
      ctx.lineTo(sz * 0.7, 0);
      ctx.lineTo(0, sz);
      ctx.lineTo(-sz * 0.7, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (p.t === 6) {
      const s2 = sz * 0.4;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillRect(-s2, -s2, s2 * 2, s2 * 2);
      ctx.beginPath();
      ctx.arc(s2 * 1.5, 0, s2 * 0.5, 0, 6.283);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-s2 * 1.5, 0, s2 * 0.5, 0, 6.283);
      ctx.fill();
      ctx.restore();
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
      ctx.beginPath(); ctx.arc(p.x, p.y, sz, 0, 6.283); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  if (alive) _scAnimFrame = requestAnimationFrame(_scRender);
  else { _scParts = []; _scAnimFrame = null; }
}

function _scSpawnEvent(eventType) {
  const setTimeout = (fn, delay) => {
    const id = window.setTimeout(() => { _scBurstTimers.delete(id); fn(); }, delay);
    _scBurstTimers.add(id); return id;
  };
  _scCanvasInit();
  _scParts = [];
  if (_scAnimFrame) { cancelAnimationFrame(_scAnimFrame); _scAnimFrame = null; }
  const cx = _scW / 2, cy = _scH / 2;
  if (eventType === '4') {
    _scSpawn(cx, cy, 80, { c: ['#ff2d95','#ff66b2','#ff3399','#ff0066'], l: 3.5, sp: 5 + Math.random() * 20, scatter: 80, g: 0.05, d: 0.96, gl: 14, t: [9, 10, 11, 11, 1, 4] });
    setTimeout(() => _scSpawn(cx, cy, 80, { c: ['#ff2d95','#ff66b2','#ff3399','#ff0066'], l: 3.5, sp: 5 + Math.random() * 20, scatter: 80, g: 0.05, d: 0.96, gl: 14, t: [9, 10, 11, 11, 1, 4] }), 250);
    setTimeout(() => _scSpawn(cx, cy, 30, { c: '#ff66b2', l: 2.5, sp: 1 + Math.random() * 5, scatter: 20, g: 0.08, d: 0.97, gl: 8, t: [1,4,5] }), 500);
  } else if (eventType === '6') {
    const cols = ['#00ff88','#00e676','#00c853','#69f0ae','#a7ffb8'];
    _scSpawn(cx, cy, 150, { c: cols, l: 3.8, sp: 8 + Math.random() * 25, scatter: 120, g: 0.03, d: 0.97, gl: 18, t: [9, 9, 10, 11, 11] });
    setTimeout(() => _scSpawn(cx, cy, 60, { c: '#00ff88', l: 3, sp: 2 + Math.random() * 8, scatter: 30, g: 0.06, d: 0.97, gl: 22, t: [0,1,4,5,6] }), 250);
    setTimeout(() => _scSpawn(cx, cy, 60, { c: ['#00ff88','#fff','#69f0ae'], l: 3, sp: 1 + Math.random() * 4, scatter: 60, g: 0.02, d: 0.99, gl: 10, t: 3, txt: '✦' }), 600);
  } else if (eventType === 'bold') {
    _scSpawn(cx, cy, 60, { c: ['#ff2d55','#cc0022','#ff6b6b','#ff1744'], l: 3 + Math.random(), sp: 2 + Math.random() * 10, scatter: 35, g: 0.06, d: 0.95, gl: 12, t: [9, 10, 11, 11, 2, 7] });
    setTimeout(() => _scSpawn(cx, cy, 60, { c: ['#ff2d55','#cc0022','#ff6b6b','#ff1744'], l: 3 + Math.random(), sp: 2 + Math.random() * 10, scatter: 35, g: 0.06, d: 0.95, gl: 12, t: [9, 10, 11, 11, 2, 7] }), 150);
    setTimeout(() => _scSpawn(cx, cy, 60, { c: ['#ff2d55','#cc0022','#ff6b6b','#ff1744'], l: 3 + Math.random(), sp: 2 + Math.random() * 10, scatter: 35, g: 0.06, d: 0.95, gl: 12, t: [9, 10, 11, 11, 2, 7] }), 300);
    setTimeout(() => _scSpawn(cx, cy, 30, { c: '#ff2d55', l: 2, sp: 4 + Math.random() * 8, scatter: 25, g: 0.1, d: 0.93, gl: 10, t: [1,4,5] }), 500);
  } else if (eventType === 'caught') {
    _scSpawn(cx, cy, 120, { c: ['#ff6348','#ff4757','#ff2d55','#ff9f43','#e17055'], l: 3.2, sp: 2 + Math.random() * 7, scatter: 45, g: 0.07, d: 0.97, gl: 10, t: [0,0,0,1,4,5], dy: -3 });
    setTimeout(() => _scSpawn(cx, cy, 60, { c: '#ff6348', l: 2.8, sp: 1 + Math.random() * 4, scatter: 120, g: 0.04, d: 0.98, gl: 8, t: 3, txt: '⚡', dy: -4 }), 350);
  } else if (eventType === 'lbw') {
    _scSpawn(cx, cy, 110, { c: ['#eab308','#ff6348','#fbbf24','#fff','#f59e0b'], l: 3.5, sp: 3 + Math.random() * 10, scatter: 80, g: 0.06, d: 0.97, gl: 14, t: [0,0,0,1,4,5,5] });
    setTimeout(() => _scSpawn(cx, cy, 40, { c: '#eab308', l: 2.5, sp: 2 + Math.random() * 6, scatter: 25, g: 0.06, d: 0.97, gl: 12, t: [0,1,4,5] }), 300);
    setTimeout(() => _scSpawn(cx, cy, 20, { c: '#fff', l: 2, sp: 1 + Math.random() * 3, scatter: 80, g: 0.02, d: 0.99, gl: 22, t: 3, txt: '⚖' }), 500);
  } else if (eventType === 'runout') {
    _scSpawn(cx, cy, 150, { c: ['#ff2d55','#ff6b35','#cc0022','#ff1744','#ff8a80'], l: 3.2, sp: 5 + Math.random() * 20, scatter: 120, g: 0.05, d: 0.95, gl: 12, t: [0,0,0,1,4,4,5,6] });
    setTimeout(() => _scSpawn(cx, cy, 50, { c: '#ff2d55', l: 2.5, sp: 1 + Math.random() * 5, scatter: 30, g: 0.07, d: 0.96, gl: 10, t: [1,4,5,6] }), 200);
    setTimeout(() => _scSpawn(cx, cy, 30, { c: '#ff6b35', l: 2.5, sp: 3 + Math.random() * 8, scatter: 35, g: 0.1, d: 0.94, gl: 8, t: [1,4,5] }), 500);
  } else if (eventType === 'duck') {
    _scSpawn(cx, cy, 100, { c: ['#ffa502','#ff6348','#ff8c00','#f59e0b','#ffd93d'], l: 3.2, sp: 2 + Math.random() * 8, scatter: 80, g: 0.05, d: 0.97, gl: 10, t: [0,0,0,1,4,5], dy: -1 });
    setTimeout(() => _scSpawn(cx, cy, 40, { c: '#ffa502', l: 2.5, sp: 1 + Math.random() * 4, scatter: 35, g: 0.04, d: 0.98, t: 3, txt: '🦆', dy: -3, gl: 8 }), 300);
    setTimeout(() => _scSpawn(cx, cy, 30, { c: '#ff6348', l: 2, sp: 3 + Math.random() * 6, scatter: 30, g: 0.08, d: 0.95, gl: 8, t: [1,4,5] }), 600);
  } else if (eventType === 'wicket') {
    const cols = ['#8b5cf6','#ff2d55','#a78bfa','#c084fc','#ff6b6b'];
    _scSpawn(cx, cy, 110, { c: cols, l: 3.4, sp: 3 + Math.random() * 11, scatter: 42, g: 0.06, d: 0.96, gl: 12, t: [0,0,0,1,4,5] });
    setTimeout(() => _scSpawn(cx, cy, 70, { c: ['#8b5cf6','#fff','#a78bfa'], l: 2.8, sp: 2 + Math.random() * 7, scatter: 38, g: 0.05, d: 0.97, gl: 10, t: [1,4,5] }), 200);
    setTimeout(() => _scSpawn(cx, cy, 30, { c: '#fff', l: 2.2, sp: 1 + Math.random() * 4, scatter: 45, g: 0.03, d: 0.99, gl: 16, t: 3, txt: '⚡' }), 500);
  }
  _scRender();
}

function _triggerCricketAnim(card, eventType, fromStage = false) {
  if (!fromStage && window.AnimationStage) return AnimationStage.enqueue('cricket-' + eventType, () => {
    _triggerCricketAnim(card, eventType, true);
    return () => {
      clearTimeout(_cricketAnimTimer); _cricketAnimTimer = null;
      _scBurstTimers.forEach(id => clearTimeout(id)); _scBurstTimers.clear();
      if (_scAnimFrame) cancelAnimationFrame(_scAnimFrame);
      _scAnimFrame = null; _scParts = [];
      _scCtx?.clearRect(0, 0, _scW, _scH);
      card.classList.remove('sc-cricket-' + eventType, 'sc-flash-wicket', 'sc-flash-boundary', 'sc-shake');
      $('sc-anim-layer').classList.remove('active');
    };
  }, 4050);
  // A milestone celebration owns the screen — queue this classic event and
  // play it the moment the milestone ends, so the two never overlap.
  if (_msAnimTimer) { _scQueued = eventType; return; }
  __animFireCount++;
  const layer = $('sc-anim-layer');
  const cls = 'sc-cricket-' + eventType;
  if (_cricketAnimTimer) { clearTimeout(_cricketAnimTimer); _cricketAnimTimer = null; }
  card.classList.remove('sc-flash-boundary', 'sc-flash-wicket', 'sc-shake', 'sc-update',
    'sc-cricket-4', 'sc-cricket-6',
    'sc-cricket-bold', 'sc-cricket-caught',
    'sc-cricket-lbw', 'sc-cricket-runout',
    'sc-cricket-duck', 'sc-cricket-wicket');
  layer.classList.remove('active');
  void card.offsetWidth;
  card.classList.add(cls);
  layer.classList.add('active');
  if (eventType === 'bold' || eventType === 'caught' || eventType === 'lbw' || eventType === 'runout' || eventType === 'duck' || eventType === 'wicket') {
    card.classList.add('sc-flash-wicket', 'sc-shake');
  } else {
    card.classList.add('sc-flash-boundary');
  }
  _scSpawnEvent(eventType);
  _cricketAnimTimer = setTimeout(() => {
    card.classList.remove(cls,
      'sc-cricket-4', 'sc-cricket-6',
      'sc-cricket-bold', 'sc-cricket-caught',
      'sc-cricket-lbw', 'sc-cricket-runout',
      'sc-cricket-duck', 'sc-cricket-wicket',
      'sc-flash-wicket', 'sc-flash-boundary', 'sc-shake');
    layer.classList.remove('active');
    _cricketAnimTimer = null;
    // A milestone that arrived mid-celebration plays the moment this ends.
    if (_msQueued) { const q = _msQueued; _msQueued = null; _triggerMilestoneAnim(card, q.type, q.name); }
  }, 4000);
}

function _scDemoLoop() {
  const events = ['4','6','bold','caught','lbw','runout','duck'];
  let i = 0;
  function next() {
    const card = document.getElementById('scorecard');
    if (!card) return;
    _triggerCricketAnim(card, events[i % events.length]);
    i++;
    setTimeout(next, 4200);
  }
  next();
}
