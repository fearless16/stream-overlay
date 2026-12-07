/* Chat overlay: Fullscreen like celebration (canvas + DOM particles).
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
   LIKE ANIMATION — Futuristic Fullscreen
   ════════════════════════════════════════ */
let likeAnimTimer = null;
let likeDismissTimer = null;
let likeCanvasCtx = null;
let likeAnimFrame = null;
// Plays the whole celebration this much faster than its original timings,
// with the same shapes, colours and paths. like-animation.css uses the same factor.
const LIKE_SPEED = 1.4;
const LIKE_COLORS = ['#ff2d55','#ff6b6b','#ff9f43','#ffd93d','#00d4ff','#4d96ff','#ff6bff','#fff','#ff1744','#a29bfe'];

// Sizes the canvas once. Setting canvas.width on every like reallocated the
// full 1920x1080 bitmap right as the burst started, which hitched its first frames.
function initLikeCanvas() {
  if (likeCanvasCtx) return;
  const canvas = $('like-canvas');
  if (!canvas) return;
  canvas.width = 1920;
  canvas.height = 1080;
  likeCanvasCtx = canvas.getContext('2d');
  // Build the glow sprites now instead of during the first frames of a like.
  if (typeof _softGlowSprite === 'function') LIKE_COLORS.forEach(c => _softGlowSprite(c));
}

function spawnLikeParticles(count) {
  const container = $('like-particles');
  const frag = document.createDocumentFragment();
  let longest = 0;
  const colors = ['#ff2d55','#ff6b6b','#ff9f43','#ffd93d','#00d4ff','#4d96ff','#ff6bff','#fff'];
  for (let i = 0; i < count; i++) {
    const el = document.createElement('div');
    const isSpark = Math.random() > 0.5;
    el.className = isSpark ? 'like-spark' : 'like-particle';
    const c = colors[Math.floor(Math.random() * colors.length)];
    const s = 3 + Math.random() * 8;
    if (isSpark) {
      el.style.width = '3px';
      el.style.height = (10 + Math.random() * 16) + 'px';
      el.style.borderRadius = '3px';
    } else {
      el.style.width = s + 'px';
      el.style.height = s + 'px';
      el.style.borderRadius = '50%';
    }
    el.style.background = c;
    el.style.boxShadow = '0 0 6px ' + c;
    el.style.left = (50 + (Math.random() - 0.5) * 30) + '%';
    el.style.top = (50 + (Math.random() - 0.5) * 20) + '%';
    el.style.willChange = 'transform, opacity';
    const angle = Math.random() * Math.PI * 2;
    const dist = 200 + Math.random() * 800;
    const dur = (1.0 + Math.random() * 1.5) / LIKE_SPEED;
    if (dur > longest) longest = dur;
    if (isSpark) {
      el.style.setProperty('--sx', Math.cos(angle) * dist + 'px');
      el.style.setProperty('--sy', Math.sin(angle) * dist + 'px');
      el.style.setProperty('--sr', (Math.random() * 360) + 'deg');
    } else {
      el.style.setProperty('--px', Math.cos(angle) * dist + 'px');
      el.style.setProperty('--py', Math.sin(angle) * dist + 'px');
    }
    el.style.animationDuration = dur + 's';
    frag.appendChild(el);
  }
  // One insert and one cleanup for the whole batch instead of one per particle.
  const batch = Array.from(frag.childNodes);
  container.appendChild(frag);
  setTimeout(() => batch.forEach(el => el.remove()), longest * 1000 + 200);
}

function triggerLikeAnimation(name, count, fromStage = false) {
  if (!fromStage && window.AnimationStage) return AnimationStage.enqueue('like', () => {
    triggerLikeAnimation(name, count, true);
    return () => { dismissLikeAnimation(true); $('like-particles').replaceChildren(); };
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

  // Spawn canvas particles — two waves
  initLikeCanvas();
  if (likeCanvasCtx) {
    if (likeAnimFrame) cancelAnimationFrame(likeAnimFrame);
    const ctx = likeCanvasCtx;
    const W = 1920, H = 1080;
    const cx = W / 2, cy = H / 2;
    const colors = LIKE_COLORS;
    // Wave 1: burst outward
    const N = 150; // 1.5x of the original 100
    const parts = new Array(N);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 2 + Math.random() * 14;
      const life = 1.2 + Math.random() * 1.8;
      parts[i] = {
        x: cx + (Math.random() - 0.5) * 40,
        y: cy + (Math.random() - 0.5) * 40,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 5,
        life,
        maxLife: life,
        size: 2 + Math.random() * 8,
        col: colors[Math.floor(Math.random() * colors.length)],
        decay: 0.98 + Math.random() * 0.015,
        grav: 0.2 + Math.random() * 0.3,
        wave: 1,
      };
    }
    // Wave 2: secondary burst after 0.3s
    const N2 = 60; // 1.5x of the original 40
    const parts2 = new Array(N2);
    for (let i = 0; i < N2; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 4 + Math.random() * 10;
      const life = 1.0 + Math.random() * 1.5;
      parts2[i] = {
        x: cx, y: cy,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 2,
        life,
        maxLife: life,
        size: 3 + Math.random() * 6,
        col: colors[Math.floor(Math.random() * colors.length)],
        decay: 0.96 + Math.random() * 0.02,
        grav: 0.3 + Math.random() * 0.4,
        wave: 2,
        delay: 0.3,
      };
    }
    const allParts = parts.concat(parts2);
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
      let alive = !confettiSpawned;
      const elapsed = (ts - startT) / 1000 * LIKE_SPEED;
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
            col: colors[Math.floor(Math.random() * colors.length)],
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
      ctx.globalAlpha = 1;
      if (alive) likeAnimFrame = requestAnimationFrame(draw);
    }
    likeAnimFrame = requestAnimationFrame(draw);
  }

  // Spawn DOM particles
  spawnLikeParticles(45); // 1.5x of the original 30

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
    }, 430);
  }
  likeAnimTimer = null;
}

initLikeCanvas();
