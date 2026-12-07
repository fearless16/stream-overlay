/* Chat overlay: Fullscreen like celebration (drawn on one canvas).
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
   LIKE ANIMATION — Futuristic Fullscreen
   Every moving effect (bursts, confetti, sparks, expanding rings) is drawn on
   the one canvas. They used to be 4 ring layers with blurred glows and 45 DOM
   sparks with box-shadows: dozens of GPU layers that the integrated GPU had
   to composite at 4K next to OBS, which is what made the burst stutter.
   ════════════════════════════════════════ */
let likeAnimTimer = null;
let likeDismissTimer = null;
let likeCanvasCtx = null;
let likeAnimFrame = null;

// Plays the whole burst this much faster than the original (same paths, same
// look, less hang time). Timings below are in original seconds.
const LIKE_SPEED = 1.3;
const LIKE_W = 1920, LIKE_H = 1080;
const LIKE_COLORS = ['#ff2d55','#ff6b6b','#ff9f43','#ffd93d','#00d4ff','#4d96ff','#ff6bff','#fff','#ff1744','#a29bfe'];
const LIKE_SPARK_COLORS = ['#ff2d55','#ff6b6b','#ff9f43','#ffd93d','#00d4ff','#4d96ff','#ff6bff','#fff'];

// Size the canvas once: assigning width/height reallocates its 1920x1080
// backing store, which was a ~60 ms hitch on the first frame of every like.
function initLikeCanvas() {
  if (likeCanvasCtx) return;
  const canvas = $('like-canvas');
  if (!canvas) return;
  canvas.width = LIKE_W;
  canvas.height = LIKE_H;
  likeCanvasCtx = canvas.getContext('2d');
  LIKE_COLORS.forEach(c => _softGlowSprite(c)); // build glow sprites up front
}

// cubic-bezier(0.22, 1, 0.36, 1), the curve the old CSS sparks and rings used:
// solve x(u) = t for the curve parameter u, then return y(u).
function _likeEaseOut(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const x1 = 0.22, y1 = 1, x2 = 0.36, y2 = 1;
  const bx = (u, a, b) => 3 * a * u * (1 - u) * (1 - u) + 3 * b * u * u * (1 - u) + u * u * u;
  let lo = 0, hi = 1, u = t;
  for (let i = 0; i < 20; i++) {
    u = (lo + hi) / 2;
    if (bx(u, x1, x2) < t) lo = u; else hi = u;
  }
  return bx(u, y1, y2);
}

function _likeRandColor(list) { return list[Math.floor(Math.random() * list.length)]; }

// The sparks and dots that used to be DOM elements: they fly from near the
// centre to a random point 200-1000 px away and fade out on the way.
function _likeSparks(count) {
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const isSpark = Math.random() > 0.5;
    const angle = Math.random() * Math.PI * 2;
    const dist = 200 + Math.random() * 800;
    out[i] = {
      spark: isSpark,
      x: LIKE_W * (0.5 + (Math.random() - 0.5) * 0.3),
      y: LIKE_H * (0.5 + (Math.random() - 0.5) * 0.2),
      dx: Math.cos(angle) * dist,
      dy: Math.sin(angle) * dist,
      rot: Math.random() * Math.PI * 2,
      len: 10 + Math.random() * 16,
      size: 3 + Math.random() * 8,
      dur: 1.0 + Math.random() * 1.5,
      col: _likeRandColor(LIKE_SPARK_COLORS),
    };
  }
  return out;
}

// Four gradient rings that grow from 120 px to 12x and fade, 0.15 s apart.
function _likeDrawRings(ctx, t) {
  const cx = LIKE_W / 2, cy = LIKE_H / 2;
  for (let i = 0; i < 4; i++) {
    const p = (t - i * 0.15) / 1.2;
    if (p < 0 || p >= 1) continue;
    const s = 1 + 11 * _likeEaseOut(p);
    const r = 61 * s;
    const a = 0.9 * (1 - _likeEaseOut(p));
    ctx.globalAlpha = a * 0.12;
    ctx.strokeStyle = '#ff2d55';
    ctx.lineWidth = 7 * s;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    g.addColorStop(0, '#ff2d55');
    g.addColorStop(0.5, '#ff6bff');
    g.addColorStop(1, '#00d4ff');
    ctx.globalAlpha = a;
    ctx.strokeStyle = g;
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function _likeDrawSparks(ctx, sparks, t) {
  let alive = false;
  for (let i = 0; i < sparks.length; i++) {
    const p = sparks[i];
    const k = t / p.dur;
    if (k >= 1) continue;
    alive = true;
    const e = _likeEaseOut(k);
    const x = p.x + p.dx * e, y = p.y + p.dy * e;
    const a = 1 - e;
    if (a <= 0.01) continue;
    ctx.globalAlpha = a;
    _pkGlow(ctx, p.col, x, y, (p.spark ? p.len / 2 : p.size / 2) + 6);
    ctx.fillStyle = p.col;
    if (p.spark) {
      ctx.setTransform(1, 0, 0, 1, x, y);
      ctx.rotate(p.rot);
      ctx.fillRect(-1.5, -p.len / 2, 3, p.len);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, p.size / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return alive;
}

function triggerLikeAnimation(name, count, fromStage = false) {
  if (!fromStage && window.AnimationStage) return AnimationStage.enqueue('like', () => {
    triggerLikeAnimation(name, count, true);
    return () => { dismissLikeAnimation(true); };
  }, 7200);
  if (window.StickerFX && window.StickerFX.isBusy()) return; // sticker stage owns the screen
  if (likeAnimTimer) {
    clearTimeout(likeAnimTimer);
    dismissLikeAnimation(true);
  }

  const overlay = $('like-overlay');
  const nameEl = $('like-name');
  const countEl = $('like-count');

  nameEl.textContent = name || 'Someone';
  countEl.textContent = count ? formatCount(count) + ' likes' : '';

  // Reset and show
  overlay.classList.remove('active', 'dismissing');
  void overlay.offsetWidth;
  overlay.classList.add('active');

  initLikeCanvas();
  if (likeCanvasCtx) {
    if (likeAnimFrame) cancelAnimationFrame(likeAnimFrame);
    const ctx = likeCanvasCtx;
    const W = LIKE_W, H = LIKE_H;
    const cx = W / 2, cy = H / 2;
    const colors = LIKE_COLORS;
    // Wave 1: burst outward
    const N = 150; // 1.5x of the original 100
    const allParts = [];
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 2 + Math.random() * 14;
      const life = 1.2 + Math.random() * 1.8;
      allParts.push({
        x: cx + (Math.random() - 0.5) * 40,
        y: cy + (Math.random() - 0.5) * 40,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 5,
        life,
        maxLife: life,
        size: 2 + Math.random() * 8,
        col: _likeRandColor(colors),
        decay: 0.98 + Math.random() * 0.015,
        grav: 0.2 + Math.random() * 0.3,
        wave: 1,
      });
    }
    // Wave 2: secondary burst after 0.3s
    const N2 = 60; // 1.5x of the original 40
    for (let i = 0; i < N2; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 4 + Math.random() * 10;
      const life = 1.0 + Math.random() * 1.5;
      allParts.push({
        x: cx, y: cy,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 2,
        life,
        maxLife: life,
        size: 3 + Math.random() * 6,
        col: _likeRandColor(colors),
        decay: 0.96 + Math.random() * 0.02,
        grav: 0.3 + Math.random() * 0.4,
        wave: 2,
        delay: 0.3,
      });
    }
    const sparks = _likeSparks(45); // 1.5x of the original 30
    // Wave 3: confetti that spawns delayed (0.8s) — downward falling
    // Wave timings are measured from the first frame. A rAF timestamp counts
    // from page load, so using it directly made every wave fire at once.
    let confettiSpawned = false;
    let startT = 0;
    const clock = _pkFrameClock();
    function draw(ts) {
      if (!startT) startT = ts;
      const dt = clock(ts) * LIKE_SPEED;
      ctx.clearRect(0, 0, W, H);
      // elapsed is in original-animation seconds
      const elapsed = (ts - startT) / 1000 * LIKE_SPEED;
      let alive = !confettiSpawned || elapsed < 1.65; // rings run to 1.65s
      _likeDrawRings(ctx, elapsed);
      // Spawn confetti wave at 0.8s
      if (!confettiSpawned && elapsed > 0.8) {
        confettiSpawned = true;
        for (let i = 0; i < 45; i++) { // 1.5x of the original 30
          const life = 2.5 + Math.random() * 1.5;
          allParts.push({
            x: Math.random() * W,
            y: -20 - Math.random() * 100,
            vx: (Math.random() - 0.5) * 3,
            vy: 1 + Math.random() * 3,
            life,
            maxLife: life,
            size: 4 + Math.random() * 8,
            col: _likeRandColor(colors),
            decay: 0.999,
            grav: 0.08 + Math.random() * 0.12,
            wave: 3,
          });
        }
      }
      for (let i = 0; i < allParts.length; i++) {
        const p = allParts[i];
        if (p.life <= 0) continue;
        alive = true;
        if (p.delay && elapsed < p.delay) continue;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const k = Math.pow(p.decay, dt);
        p.vx *= k;
        p.vy *= k;
        p.vy += p.grav * dt;
        p.life -= 0.016 * dt;
        const a = _pkAlpha(p.life, p.maxLife);
        const s = p.size * (0.3 + 0.7 * a);
        ctx.globalAlpha = a * 0.85;
        ctx.fillStyle = p.col;
        if (p.wave === 3) {
          ctx.fillRect(p.x, p.y, s * 1.2, s * 0.5);
        } else {
          _pkGlow(ctx, p.col, p.x, p.y, s + 14);
          ctx.beginPath();
          ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      if (_likeDrawSparks(ctx, sparks, elapsed)) alive = true;
      ctx.globalAlpha = 1;
      if (alive) likeAnimFrame = requestAnimationFrame(draw);
      else likeAnimFrame = null;
    }
    likeAnimFrame = requestAnimationFrame(draw);
  }

  // Auto-dismiss
  likeAnimTimer = setTimeout(() => {
    dismissLikeAnimation(false);
  }, 6500);
}

function dismissLikeAnimation(instant) {
  if (likeDismissTimer) { clearTimeout(likeDismissTimer); likeDismissTimer = null; }
  // Cancel the auto-dismiss timer even on an instant dismiss: the sticker
  // overlay pre-empts a running like animation, and an orphaned timer would
  // otherwise dismiss the *next* like overlay a few seconds later.
  if (likeAnimTimer) { clearTimeout(likeAnimTimer); likeAnimTimer = null; }
  const overlay = $('like-overlay');
  if (instant) {
    overlay.classList.remove('active', 'dismissing');
    if (likeAnimFrame) { cancelAnimationFrame(likeAnimFrame); likeAnimFrame = null; }
    if (likeCanvasCtx) likeCanvasCtx.clearRect(0, 0, likeCanvasCtx.canvas.width, likeCanvasCtx.canvas.height);
  } else {
    overlay.classList.add('dismissing');
    likeDismissTimer = setTimeout(() => {
      likeDismissTimer = null;
      overlay.classList.remove('active', 'dismissing');
      if (likeAnimFrame) { cancelAnimationFrame(likeAnimFrame); likeAnimFrame = null; }
      if (likeCanvasCtx) likeCanvasCtx.clearRect(0, 0, likeCanvasCtx.canvas.width, likeCanvasCtx.canvas.height);
    }, 600);
  }
  likeAnimTimer = null;
}

// Allocate the canvas and glow sprites while idle, not on the first like.
initLikeCanvas();
