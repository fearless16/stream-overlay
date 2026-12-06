/* Chat overlay: Pure formatting helpers (names, colours, times, counts, overs).
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

function initials(name) {
  return name.split(/\s+/).map(w => w[0]).join('').substring(0, 2).toUpperCase() || 'V';
}

function getUserColor(name) {
  if (state.userColors.has(name)) return state.userColors.get(name);
  const color = state.colorPool[state.colorIndex % state.colorPool.length];
  state.colorIndex++;
  state.userColors.set(name, color);
  return color;
}

function formatTime() {
  const now = new Date();
  return now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatCount(n) {
  if (n == null || isNaN(n)) return '—';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K';
  return String(n);
}

/* FIX: Proper cricket overs parser (base-6 balls) */
function parseOvers(oversStr) {
  if (!oversStr) return 0;
  const str = String(oversStr).trim();
  if (!str) return 0;
  const parts = str.split('.');
  const full = parseInt(parts[0]) || 0;
  const balls = parseInt(parts[1] || '0') % 6;
  return full + (balls / 6);
}
