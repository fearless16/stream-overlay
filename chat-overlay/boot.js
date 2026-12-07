/* Chat overlay: Start-up wiring. Runs last, once every function above exists.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

DOM.brbCloseBtn.addEventListener('click', toggleBRB);
DOM.scBackdrop.addEventListener('click', hideComment);

DOM.container.addEventListener('scroll', () => {
  state.userScrolledUp = !isAtBottom();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (state.replayTimer) { clearTimeout(state.replayTimer); state.replayTimer = null; state.replayIndex = -1; }
    hideComment();
    if (state.ws?.readyState === WebSocket.OPEN && state.ws.bufferedAmount < 32768) {
      state.ws.send('{"type":"portrait-hide-comment"}');
    }
    if (state.brbActive) toggleBRB();
  }
  if (!e.ctrlKey) return;
  if (e.key === '1') { e.preventDefault(); toggleScorecard(); }
  if (e.key === '2') { e.preventDefault(); toggleControls(); }
  if (e.key === '3') { e.preventDefault(); clearChat(); }
  if (e.key === '4') { e.preventDefault(); replayHistory(); }
});

$('popMsg').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); popChat(e); }
});
$('subGoalInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); applySubGoal(e); }
});

window.addEventListener('storage', e => {
  try {
    if (e.key === 'cricket-chat-pop') addMsg(JSON.parse(e.newValue));
    else if (e.key === 'cricket-score-update') {
      updateScore(JSON.parse(e.newValue));
    }
    else if (e.key === 'cricket-chat-clear') clearChat();
    else if (e.key === 'cricket-replay') replayHistory();
    else if (e.key === 'cricket-show-comment') {
      const d = JSON.parse(e.newValue);
      if (d.hide) { hideComment(); return; }
      const color = d.userColor || getUserColor(d.name || 'Viewer');
          showCommentOnScreen(d.name, d.text, d.msgType || d.type || 'chat', color, d.profileImageUrl || null, d.segments || null, d.isMember || false, d.amount);
    }
    else if (e.key === 'cricket-score-visible') {
      setScorecardVisible(e.newValue !== '0');
    }
  } catch (err) { console.error('Storage event error:', err); }
});

connectWS();

const isAdmin = new URLSearchParams(window.location.search).get('mode') === 'admin';
if (isAdmin) {
  DOM.ctrlPanel.classList.add('admin-mode');
  DOM.ctrlPanel.classList.add('open');
  if (!state.scorecardVisible) setScorecardVisible(true);
  $('fToggle').textContent = 'Hide';
}

DOM.scorecard.classList.add('sc-enter');
setTimeout(() => DOM.scorecard.classList.remove('sc-enter'), 900);
