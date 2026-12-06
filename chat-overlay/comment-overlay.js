/* Chat overlay: Show-comment card and the replay of recent comments.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
   SHOW COMMENT OVERLAY
   ════════════════════════════════════════ */
let scDismissTimer = null;

function showCommentOnScreen(name, text, type, userColor, profileImageUrl, segments, isMember, amount) {
  const t = type || 'chat';
  const c = userColor || 'var(--neon-red)';
  const isMem = (t === 'membership') || (t === 'chat' && isMember);

  const avatarEl = $('sc-avatar');
  if (profileImageUrl) {
    avatarEl.innerHTML = `<img src="${esc(profileImageUrl)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" onerror="this.onerror=null;this.style.display='none'">`;
  } else {
    avatarEl.textContent = initials(name || 'V');
  }
  avatarEl.style.borderColor = isMem ? 'var(--green)' : c;

  $('sc-name').textContent = name || 'Viewer';

  const card = document.querySelector('.sc-card');
  const b = $('sc-badge');
  
  if (isMem) {
    card.classList.add('membership');
    card.style.borderLeftColor = 'var(--green)';
    b.textContent = 'Member';
    b.style.background = 'rgba(0,230,118,0.12)';
    b.style.color = 'var(--green)';
    b.style.borderColor = 'rgba(0,230,118,0.25)';
  } else {
    card.classList.remove('membership');
    card.style.borderLeftColor = c;
    b.textContent = t === 'superchat' ? `Super Chat${amount ? ' ' + amount : ''}` : t.charAt(0).toUpperCase() + t.slice(1);
    b.style.background = `${c}33`;
    b.style.color = c;
    b.style.borderColor = 'transparent';
  }

  $('sc-msg').innerHTML = segments ? renderSegments(segments) : renderEmoji(esc(text || ''));

  DOM.showComment.classList.add('active');

  if (scDismissTimer) clearTimeout(scDismissTimer);
  scDismissTimer = setTimeout(hideComment, CONFIG.autoDismiss);
}

function hideComment() {
  if (scDismissTimer) { clearTimeout(scDismissTimer); scDismissTimer = null; }
  DOM.showComment.classList.remove('active');
  const card = document.querySelector('.sc-card');
  if (card) {
    card.style.animation = '';
    card.offsetHeight;
  }
}

/* ════════════════════════════════════════
   REPLAY LAST N COMMENTS
   ════════════════════════════════════════ */
function replayHistory() {
  if (state.replayTimer) {
    clearTimeout(state.replayTimer);
    state.replayTimer = null;
  }
  if (state.msgHistory.length === 0) return;
  hideComment();
  state.replayIndex = Math.max(0, state.msgHistory.length - 10);
  function showNext() {
    if (state.replayIndex >= state.msgHistory.length) {
      state.replayIndex = -1;
      // The last card leaves on the normal dismiss timer, shortened. A comment
      // shown after the replay resets that timer instead of being hidden by a
      // stray one.
      clearTimeout(scDismissTimer);
      scDismissTimer = setTimeout(hideComment, 3000);
      return;
    }
    const m = state.msgHistory[state.replayIndex++];
    const color = m.userColor || getUserColor(m.name || 'Viewer');
    showCommentOnScreen(m.name, m.text, m.type || 'chat', color, m.profileImageUrl, m.segments, m.isMember, m.amount);
    state.replayTimer = setTimeout(showNext, 3500);
  }
  showNext();
}
