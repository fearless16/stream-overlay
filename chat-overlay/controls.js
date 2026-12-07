/* Chat overlay: Operator control panel actions: scorecard/chat toggles, POP, BRB, reset.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
   FORM HANDLERS
   ════════════════════════════════════════ */
function setScorecardVisible(visible) {
  state.scorecardVisible = !!visible;
  DOM.scorecard.classList.toggle('hidden', !state.scorecardVisible);
  const btn = $('fToggle');
  if (btn) btn.textContent = state.scorecardVisible ? 'Hide' : 'Show';
}

function toggleScorecard(e) {
  if (e) e.stopPropagation();
  setScorecardVisible(DOM.scorecard.classList.contains('hidden'));
}

// Chat Toggle
let chatVisible = true;
function setChatVisible(visible) {
  chatVisible = !!visible;
  const chatPanel = document.getElementById('chat-panel');
  if (chatPanel) chatPanel.classList.toggle('hidden', !chatVisible);
  const btn = $('chatToggleBtn');
  if (btn) btn.textContent = chatVisible ? 'Hide Chat' : 'Show Chat';
}
function toggleChatDisplay(e) {
  if (e) e.stopPropagation();
  setChatVisible(!chatVisible);
}

// Subscriber counter: applied here at once, and sent to the server, which saves
// it and broadcasts it so every open overlay (OBS + admin page) stays in sync.
function sendSubSettings(patch) {
  if (state.ws?.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify({ type: 'sub-settings', ...patch }));
}
function applySubGoal(e) {
  if (e) e.stopPropagation();
  const goal = parseInt($('subGoalInput').value, 10);
  if (!(goal > 0)) return;
  $('subGoalInput').blur();
  setSubGoal(goal);
  sendSubSettings({ goal });
}
function toggleSubWidget(e) {
  if (e) e.stopPropagation();
  const visible = DOM.subWidget.classList.contains('hidden');
  setSubWidgetVisible(visible);
  sendSubSettings({ visible });
}

function popChat(e) {
  e.stopPropagation();
  const name = $('popName').value.trim() || 'Fan';
  const text = $('popMsg').value.trim();
  const type = $('popType').value;
  if (!text) return;
  const color = getUserColor(name);
  addMsg({ name, text, msgType: type, userColor: color, segments: null });
  $('popMsg').value = '';
  $('popMsg').focus();
}

function toggleControls() {
  const wasOpen = DOM.ctrlPanel.classList.contains('open');
  DOM.ctrlPanel.classList.toggle('open');
  if (!wasOpen) {
    setTimeout(() => {
      DOM.ctrlPanel.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, 100);
  }
}

/* FIX: Reset BRB timer display when closing overlay */
function toggleBRB(e) {
  if (e) e.stopPropagation();
  state.brbActive = !state.brbActive;
  DOM.brbOverlay.classList.toggle('active', state.brbActive);
  if (state.brbActive) {
    state.brbSeconds = 0;
    DOM.brbTimer.textContent = '00:00';
    if (state.brbTimerInterval) clearInterval(state.brbTimerInterval);
    state.brbTimerInterval = setInterval(() => {
      state.brbSeconds++;
      const m = Math.floor(state.brbSeconds / 60).toString().padStart(2, '0');
      const s = (state.brbSeconds % 60).toString().padStart(2, '0');
      DOM.brbTimer.textContent = `${m}:${s}`;
    }, 1000);
  } else {
    if (state.brbTimerInterval) clearInterval(state.brbTimerInterval);
    DOM.brbTimer.textContent = '00:00';
  }
}

function resetAll(e) {
  if (e) e.stopPropagation();
  window.AnimationStage?.cancelAll('reset');
  // A running replay would keep showing comments from the chat being cleared.
  if (state.replayTimer) { clearTimeout(state.replayTimer); state.replayTimer = null; }
  state.replayIndex = -1;
  state.msgHistory = [];
  clearChat();
  DOM.spList.innerHTML = '';
  currentScore = null;
  if (_pendingWicket) { clearTimeout(_pendingWicket.timer); _pendingWicket = null; }
  _wicketFire = { team: '', count: -1, at: 0, lw: '', seq: null, source: '' };
  _lastBoundaryAnim = { key: '', type: '', at: 0 };
  if (_cricketAnimTimer) { clearTimeout(_cricketAnimTimer); _cricketAnimTimer = null; }
  __animFireCount = 0;
  DOM.scContent.innerHTML = '<div class="sc-empty">No match data</div>';
  setScorecardVisible(false);
  hideComment();
  if (state.brbActive && state.brbTimerInterval) {
    clearInterval(state.brbTimerInterval);
    state.brbTimerInterval = null;
  }
  state.brbActive = false;
  DOM.brbOverlay.classList.remove('active');
  DOM.brbTimer.textContent = '00:00';
}
