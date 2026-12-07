/* Chat overlay: Viewer count, subscriber counter (with its full-screen celebrations) and health pill.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

function setViewerCount(count) {
  const el = DOM.viewerCount;
  const raw = parseInt(el.dataset.raw, 10);
  el.textContent = formatCount(count);
  el.dataset.raw = count != null ? count : '';
  if (raw !== count) {
    el.classList.remove('updating');
    void el.offsetWidth;
    el.classList.add('updating');
  }
}

// Subscriber counter (top-left chip). The server sends
// { type:'subscribers', count, goal, visible } on connect, on every count
// change and whenever the target / visibility is changed from Controls.
function setSubscriberCount(count, goal, visible) {
  if (typeof visible === 'boolean') setSubWidgetVisible(visible);
  if (goal != null) setSubGoal(goal);
  if (count == null) return;
  const target = parseInt(count, 10) || 0;
  // The first value after load is a baseline to count up to, not a new
  // subscriber to celebrate.
  const known = DOM.subCount.dataset.raw !== '';
  const prev = parseInt(DOM.subCount.dataset.raw, 10) || 0;
  DOM.subCount.dataset.raw = target;
  if (prev !== target) animateNumber(DOM.subCount, prev, target, Math.min(1200, 300 + Math.abs(target - prev) * 6));
  renderSubProgress();
  if (!known || target <= prev) return;
  // Crossing the target plays the goal celebration instead of the +N one.
  if (prev < state.subGoal && target >= state.subGoal) celebrateSubs('goal', target);
  else celebrateSubs('sub', target, target - prev);
}

function setSubGoal(goal) {
  const g = parseInt(goal, 10);
  if (!(g > 0)) return;
  state.subGoal = g;
  DOM.subGoal.textContent = formatCount(g);
  const input = $('subGoalInput');
  if (input && document.activeElement !== input) input.value = g;
  renderSubProgress();
}

function setSubWidgetVisible(visible) {
  DOM.subWidget.classList.toggle('hidden', !visible);
  const btn = $('subToggleBtn');
  if (btn) btn.textContent = visible ? 'Hide Counter' : 'Show Counter';
}

function renderSubProgress() {
  if (DOM.subCount.dataset.raw === '') return;
  const count = parseInt(DOM.subCount.dataset.raw, 10) || 0;
  const goal = state.subGoal;
  DOM.subBarFill.style.width = Math.min(100, (count / goal) * 100) + '%';
  const reached = count >= goal;
  DOM.subWidget.classList.toggle('reached', reached);
  DOM.subRemain.textContent = reached ? 'Goal reached!' : (goal - count).toLocaleString() + ' to go';
}

// Full-screen celebration. kind 'sub' = new subscriber(s), 'goal' = target reached.
const SUB_FX_MS = { sub: 6000, goal: 10000 };
let subFxTimer = null;
function celebrateSubs(kind, count, gained = 1, fromStage = false) {
  if (!fromStage && window.AnimationStage) return AnimationStage.enqueue(kind === 'goal' ? 'sub-goal' : 'subscriber', () => {
    celebrateSubs(kind, count, gained, true);
    return endSubCelebration;
  }, SUB_FX_MS[kind] + 50);
  if (window.StickerFX && window.StickerFX.isBusy()) return; // sticker stage owns the screen
  endSubCelebration();
  const el = $('sub-celebrate');
  const goal = kind === 'goal';
  el.classList.toggle('goal', goal);
  el.style.setProperty('--sbc-dur', SUB_FX_MS[kind] + 'ms');
  $('sbc-kicker').textContent = goal ? 'Goal reached!' : (gained > 1 ? 'New subscribers!' : 'New subscriber!');
  $('sbc-big').textContent = goal ? state.subGoal.toLocaleString() : '+' + gained;
  $('sbc-sub').textContent = goal ? 'Subscribers · Thank you!' : count.toLocaleString() + ' subscribers';
  void el.offsetWidth;
  el.classList.add('active');
  DOM.subWidget.classList.add('bumping');
  spawnSubConfetti(goal ? 160 : 70, goal ? ['#00e676', '#69f0ae', '#ffd700', '#ffffff', '#00d4ff'] : ['#ffd700', '#ffb300', '#ff9500', '#ffffff'], SUB_FX_MS[kind]);
  subFxTimer = setTimeout(endSubCelebration, SUB_FX_MS[kind]);
}

function endSubCelebration() {
  clearTimeout(subFxTimer);
  subFxTimer = null;
  $('sub-celebrate').classList.remove('active');
  DOM.subWidget.classList.remove('bumping');
  const box = $('sbc-confetti');
  box.getAnimations({ subtree: true }).forEach(a => a.cancel());
  box.replaceChildren();
}

// Confetti strips falling across the whole screen, spread over the celebration.
function spawnSubConfetti(n, colors, totalMs) {
  const box = $('sbc-confetti');
  const h = window.innerHeight;
  for (let i = 0; i < n; i++) {
    const el = document.createElement('i');
    const w = 8 + Math.random() * 8;
    el.style.cssText = `position:absolute;top:0;left:${Math.random() * 100}%;width:${w}px;height:${w * 1.8}px;` +
      `background:${colors[i % colors.length]};border-radius:2px;opacity:0;will-change:transform,opacity;`;
    box.appendChild(el);
    const dur = 2500 + Math.random() * 2000;
    const drift = (Math.random() - 0.5) * 300;
    const spin = (Math.random() < 0.5 ? -1 : 1) * (360 + Math.random() * 720);
    el.animate([
      { transform: 'translate3d(0,-40px,0) rotate(0deg)', opacity: 1 },
      { transform: `translate3d(${drift}px,${h + 40}px,0) rotate(${spin}deg)`, opacity: 0.9 },
    ], { duration: dur, delay: Math.random() * Math.max(0, totalMs - dur - 300), easing: 'cubic-bezier(0.3, 0.2, 0.6, 1)', fill: 'both' });
  }
}

function setHealth(status) {
  DOM.healthInd.className = 'health-indicator ' + status;
  const texts = { healthy: 'Stream Healthy', warning: 'Connection Weak', error: 'Reconnecting...' };
  DOM.healthText.textContent = texts[status] || status;
}
