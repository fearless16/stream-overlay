/* Chat overlay: Chat list: add, retract, delete, pin and clear messages.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

/* ════════════════════════════════════════
   MESSAGE SYSTEM — XSS-safe (no inline onclicks)
   ════════════════════════════════════════ */
function addMsg(data, options = {}) {
  const { noAnim = false, isDemo = false } = options;
  const type = data.msgType || data.type || 'chat';
  const name = data.name || 'Viewer';
  const text = data.text || '';
  const amount = data.amount || null;
  const profileImageUrl = data.profileImageUrl || null;
  const segments = data.segments || null;
  const ytId = data.ytId || null;
  const isMember = data.isMember || false;

  if (!isDemo) {
    state.hasRealData = true;
    state.msgHistory.push({ name, text, type, amount, profileImageUrl, segments, userColor: getUserColor(name), isMember });
    if (state.msgHistory.length > 20) state.msgHistory.shift();
  }

  const userColor = getUserColor(name);
  const el = document.createElement('div');
  const msgId = Date.now() + Math.random().toString(36).substr(2, 9);
  
  // If isMember is true and it's a regular chat, force membership class so it highlights green
  el.className = `msg ${type}${type === 'chat' && isMember ? ' membership' : ''}`;
  
  el.dataset.id = msgId;
  if (ytId) el.dataset.ytId = ytId;
  el.dataset.userColor = userColor;
  el.style.setProperty('--user-color', userColor);
  if (state.pinnedId === msgId) el.classList.add('pinned');

  let badge = '';
  if (type === 'superchat') badge = `<span class="badge superchat">Super Chat${amount ? ' ' + esc(amount) : ''}</span>`;
  else if (type === 'membership') badge = `<span class="badge membership">Member</span>`;
  else if (type === 'moderator') badge = `<span class="badge moderator">Mod</span>`;
  else if (type === 'announcement') badge = `<span class="badge announcement">Announce</span>`;
  else if (isMember) badge = `<span class="badge membership">Member</span>`;

  el.innerHTML = `
    <div class="msg-actions">
      <button class="msg-action-btn pin" title="Pin">📌</button>
      <button class="msg-action-btn show" title="Show">👁</button>
      <button class="msg-action-btn del" title="Delete">✕</button>
    </div>
    <div class="msg-top">${badge}<span class="name" style="color:${userColor}">${esc(name)}</span><span class="msg-time">${formatTime()}</span></div>
    <div class="text">${segments ? renderSegments(segments) : renderEmoji(esc(text))}</div>
  `;

  el.querySelector('.msg-action-btn.pin').addEventListener('click', (e) => {
    e.stopPropagation();
    pinMessage(msgId);
  });
  el.querySelector('.msg-action-btn.show').addEventListener('click', (e) => {
    e.stopPropagation();
    showCommentOnScreen(name, text, type, userColor, profileImageUrl, segments, isMember, amount);
    // Only the explicit Show action nominates a real comment for portrait.
    if (ytId && !isDemo && state.ws?.readyState === WebSocket.OPEN && state.ws.bufferedAmount < 32768) {
      state.ws.send(JSON.stringify({ type: 'portrait-comment', id: ytId, name: name.slice(0, 112), text: text.slice(0, 384) }));
    }
  });
  el.querySelector('.msg-action-btn.del').addEventListener('click', (e) => {
    e.stopPropagation();
    deleteMessage(msgId);
    if (ytId && !isDemo && state.ws?.readyState === WebSocket.OPEN && state.ws.bufferedAmount < 32768) {
      state.ws.send(JSON.stringify({ type: 'portrait-hide-comment', id: ytId }));
    }
  });

  if (!noAnim) el.classList.add('new-entry');

  el.addEventListener('click', () => {
    showCommentOnScreen(name, text, type, userColor, profileImageUrl, segments, isMember, amount);
    el.style.boxShadow = '0 0 0 2px rgba(255,255,255,0.3), 0 0 20px rgba(255,255,255,0.1)';
    setTimeout(() => el.style.boxShadow = '', 300);
  });

  if (!noAnim) {
    el.addEventListener('animationend', () => el.classList.remove('new-entry'), { once: true });
  }

  // Keep the list at the cap. Rows already exiting stay in the DOM for their
  // exit animation, so only rows that stay are counted; otherwise a burst of
  // chat keeps re-marking the same oldest row and the list grows unbounded.
  const staying = DOM.container.querySelectorAll(':scope > .msg:not(.exiting)');
  for (let i = 0; i <= staying.length - CONFIG.maxMessages; i++) removeMsgEl(staying[i], 600);

  DOM.container.appendChild(el);
  if (!state.userScrolledUp) scrollToBottom(false);
  updateCount();

  if (type === 'superchat' && amount) {
    const si = document.createElement('div');
    si.className = 'sp-item';
    si.innerHTML = `<span class="sp-name">${esc(name)}</span><span class="sp-text">${segments ? renderSegments(segments) : renderEmoji(esc(text.substring(0, 45)))}</span><span class="sp-amt">${esc(amount)}</span>`;
    if (DOM.spList.firstChild) DOM.spList.insertBefore(si, DOM.spList.firstChild);
    else DOM.spList.appendChild(si);
    while (DOM.spList.children.length > 5) DOM.spList.lastChild.remove();
  }
}

function updateCount() {
  const count = DOM.container.children.length;
  DOM.chatCount.textContent = count;
  DOM.chatCount.classList.add('pulse');
  setTimeout(() => DOM.chatCount.classList.remove('pulse'), 300);
}

function markAsRetracted(targetId, deletedStateMessage, originalMsg) {
  const el = document.querySelector(`[data-yt-id="${targetId}"]`);
  if (!el) return;
  el.classList.add('retracted');
  el.dataset.retractedAt = Date.now();

  // Update the text content if YouTube provides a retraction message
  if (deletedStateMessage && originalMsg) {
    const textEl = el.querySelector('.text');
    if (textEl) {
      textEl.innerHTML = `<em style="color:#ff6b6b;font-style:italic">${esc(deletedStateMessage)}</em>`;
    }
  }
}

// Plays the exit animation, then removes the row and refreshes the header
// count once. The timeout covers a row whose animation never ends.
function removeMsgEl(el, fallbackMs) {
  el.classList.add('exiting');
  const done = () => {
    if (!el.isConnected) return;
    el.remove();
    updateCount();
  };
  el.addEventListener('animationend', done, { once: true });
  setTimeout(done, fallbackMs);
}

/* FIX: Clears pinned state when pinned message is deleted */
function deleteMessage(id) {
  const el = document.querySelector(`[data-id="${id}"]`);
  if (el) {
    if (state.pinnedId === id) state.pinnedId = null;
    removeMsgEl(el, 500);
  }
}

function pinMessage(id) {
  document.querySelectorAll('.msg.pinned').forEach(m => m.classList.remove('pinned'));
  const el = document.querySelector(`[data-id="${id}"]`);
  if (el) {
    el.classList.add('pinned');
    state.pinnedId = id;
    DOM.container.appendChild(el);
  }
}

function clearChat(event) {
  if (event) event.stopPropagation();
  while (DOM.container.firstChild) DOM.container.firstChild.remove();
  updateCount();
}
