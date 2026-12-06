/* Chat overlay: Viewer count, subscriber goal (with its celebration) and health pill.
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

// Subscriber goal widget — animates the live count up toward `goal`. No data
// yet → keep the widget hidden so it never shows a misleading "— / 500".
function setSubscriberCount(count, goal) {
  if (count == null) return;
  const widget = DOM.subWidget;
  widget.classList.remove('hidden');
  if (goal != null) {
    state.subGoal = goal;
    DOM.subGoal.textContent = formatCount(goal);
  }
  const target = parseInt(count, 10) || 0;
  // The server sends the count on every connect, so the first value is a
  // baseline to count up to, not a new subscriber to celebrate.
  const known = DOM.subCount.dataset.raw !== '';
  const prev = parseInt(DOM.subCount.dataset.raw, 10) || 0;
  DOM.subCount.dataset.raw = target;
  if (known && target > prev) triggerSubBump();
  if (prev !== target) animateNumber(DOM.subCount, prev, target, Math.min(1200, 300 + Math.abs(target - prev) * 6));
  const pct = state.subGoal > 0 ? Math.min(100, (target / state.subGoal) * 100) : 0;
  DOM.subBarFill.style.width = pct + '%';
  if (target >= state.subGoal) {
    widget.classList.add('reached');
    DOM.subRemain.textContent = 'GOAL REACHED!';
  } else {
    widget.classList.remove('reached');
    DOM.subRemain.textContent = (state.subGoal - target).toLocaleString() + ' to go';
  }
}

// Replay the gold bump/burst celebration each time a new subscriber arrives.
function triggerSubBump(fromStage = false) {
  if (!fromStage && window.AnimationStage) return AnimationStage.enqueue('subscriber', () => {
    triggerSubBump(true);
    return () => DOM.subWidget.classList.remove('bumping');
  }, 8050);
  const widget = DOM.subWidget;
  widget.classList.remove('bumping');
  void widget.offsetWidth;
  widget.classList.add('bumping');
  if (!window.AnimationStage) widget.addEventListener('animationend', () => widget.classList.remove('bumping'), { once: true });
}

function setHealth(status) {
  DOM.healthInd.className = 'health-indicator ' + status;
  const texts = { healthy: 'Stream Healthy', warning: 'Connection Weak', error: 'Reconnecting...' };
  DOM.healthText.textContent = texts[status] || status;
}
