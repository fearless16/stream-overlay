/* Chat overlay: Shared canvas particle helpers (frame clock, physics step, cached sprites).
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
   PARTICLE KIT
   Used by cricket-fx.js, milestone-fx.js and like-animation.js.

   Motion is written in "60 fps frames": a velocity is pixels per frame at
   60 fps and a lifetime loses 0.016 per such frame. The frame clock turns
   real elapsed time into that unit, so a dropped or slow frame moves the
   particles the right distance instead of slowing the whole burst down.

   Glow is drawn from cached gradient sprites. ctx.shadowBlur re-blurs every
   shape on every frame, which is what made busy bursts stutter.
   ════════════════════════════════════════ */
const _PK_FRAME_MS = 1000 / 60;
const _PK_MAX_DT = 3;                 // a stall never jumps more than 3 frames
const _glowCache = {};
const _softGlowCache = {};
const _textSpriteCache = {};
const _glyphSpriteCache = {};
const _TEXT_SPRITE_PX = 96;
const _TEXT_SPRITE_FONT = 64;
const _GLYPH_SPRITE_PX = 128;
const _GLYPH_SPRITE_FONT = 64;
const _GLYPH_SPRITE_BLUR = 14;

// Returns a function that maps a rAF timestamp to elapsed 60 fps frames since
// the previous call. A call without a timestamp (the first, synchronous
// render) counts as one frame and restarts the clock.
function _pkFrameClock() {
  let last = 0;
  return ts => {
    if (typeof ts !== 'number') { last = 0; return 1; }
    const dt = last ? Math.min((ts - last) / _PK_FRAME_MS, _PK_MAX_DT) : 1;
    last = ts;
    return dt > 0 ? dt : 0;
  };
}

// Advances one _scP particle by dt frames. Same order as the original
// per-frame update; damping becomes d^dt so it is frame-rate independent.
// Off-screen particles bleed extra speed so they do not fly on for ever.
function _pkStep(p, dt, w, h, margin) {
  p.x += p.vx * dt; p.y += p.vy * dt;
  const k = Math.pow(p.d, dt);
  p.vx *= k; p.vy *= k;
  p.vy += p.g * dt;
  p.rot += p.rotV * dt;
  p.l -= 0.016 * dt;
  if (p.x < -margin || p.x > w + margin || p.y < -margin || p.y > h + margin) {
    const o = Math.pow(0.98, dt);
    p.vx *= o; p.vy *= o;
  }
}

// Particles are born with up to 1.3x their nominal life. That surplus keeps
// them at full strength for a moment; it must never exceed 1, because the
// canvas ignores globalAlpha > 1 and keeps the previous particle's value.
function _pkAlpha(life, maxLife) {
  return Math.min(1, Math.max(0, life / maxLife));
}

// '#rgb' / '#rrggbb' -> 'rgba(r,g,b,a)'. Fading a gradient to the colour's
// own transparent version avoids the dark fringe of fading to transparent black.
function _pkRgba(color, a) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  if (!m) return a === 0 ? 'rgba(0,0,0,0)' : color;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16);
  return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
}

// Solid-core glow disc (milestone particles).
function _glowSprite(color) {
  let s = _glowCache[color];
  if (s) return s;
  s = document.createElement('canvas');
  const S = 64;
  s.width = S; s.height = S;
  const g = s.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, 1, S / 2, S / 2, S / 2);
  grad.addColorStop(0, color);
  grad.addColorStop(0.55, color);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  _glowCache[color] = s;
  return s;
}

// Soft halo with a falloff close to a canvas shadow, drawn under a shape in
// place of ctx.shadowBlur.
function _softGlowSprite(color) {
  let s = _softGlowCache[color];
  if (s) return s;
  s = document.createElement('canvas');
  const S = 64;
  s.width = S; s.height = S;
  const g = s.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, _pkRgba(color, 0.75));
  grad.addColorStop(0.3, _pkRgba(color, 0.45));
  grad.addColorStop(0.65, _pkRgba(color, 0.14));
  grad.addColorStop(1, _pkRgba(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  _softGlowCache[color] = s;
  return s;
}

// Draws the soft halo centred on (x, y) with the given radius.
function _pkGlow(ctx, color, x, y, r) {
  if (r <= 0) return;
  ctx.drawImage(_softGlowSprite(color), x - r, y - r, r * 2, r * 2);
}

// Pre-renders a glowing text/emoji glyph ONCE (per color+text) so the render
// loop only does a cheap scaled drawImage instead of per-frame fillText
// (rasterizing an emoji glyph each frame was ~1.3ms — the haul jank source).
function _textSprite(color, txt) {
  const key = color + '|' + txt;
  let s = _textSpriteCache[key];
  if (s) return s;
  const S = _TEXT_SPRITE_PX;
  s = document.createElement('canvas');
  s.width = S; s.height = S;
  const g = s.getContext('2d');
  const F = _TEXT_SPRITE_FONT;
  const grad = g.createRadialGradient(S / 2, S / 2, F * 0.2, S / 2, S / 2, S / 2);
  grad.addColorStop(0, color);
  grad.addColorStop(0.55, color);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  g.font = F + 'px Impact,system-ui';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#fff';
  g.fillText(txt, S / 2, S / 2);
  _textSpriteCache[key] = s;
  return s;
}

// A coloured glyph with its glow baked in: the cricket look (glyph in the
// particle colour, glow of the same colour) without a per-frame fillText.
function _glyphSprite(color, txt) {
  const key = color + '|' + txt;
  let s = _glyphSpriteCache[key];
  if (s) return s;
  const S = _GLYPH_SPRITE_PX;
  s = document.createElement('canvas');
  s.width = S; s.height = S;
  const g = s.getContext('2d');
  g.font = _GLYPH_SPRITE_FONT + 'px Impact,system-ui';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = color;
  g.shadowColor = color;
  g.shadowBlur = _GLYPH_SPRITE_BLUR;
  g.fillText(txt, S / 2, S / 2);
  _glyphSpriteCache[key] = s;
  return s;
}
