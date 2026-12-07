/* Chat overlay: WebSocket client and message routing.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

function connectWS() {
  try {
    setHealth('warning');
    state.ws = new WebSocket(CONFIG.wsUrl);
    state.ws.onopen = () => {
      state.wsReconnectAttempts = 0;
      setHealth('healthy');
    };
    state.ws.onmessage = ev => {
      try {
        const d = JSON.parse(ev.data);
        if (d.type === 'connected') {
          // Server replays persisted history right after this message. Clear the
          // panel + local state first so a reconnect/refresh never duplicates chat.
          clearChat();
          DOM.spList.innerHTML = '';
          state.msgHistory = [];
          state.pinnedId = null;
          state.userScrolledUp = false;
        } else if (d.type === 'youtube-chat') {
          addMsg({ name: d.name, text: d.text, msgType: d.msgType || 'chat', amount: d.amount, profileImageUrl: d.profileImageUrl, segments: d.segments, ytId: d.id, isMember: d.isMember }, d.isHistory ? { noAnim: true } : {});
          // Paid messages get the money routine; a custom emoji in the same
          // donation must not launch a second celebration for that message.
          if (d.msgType === 'superchat' && window.MoneyFX) window.MoneyFX.handleChat(d);
          // Sticker moment: live messages only, never replayed history.
          if (window.StickerFX && d.msgType !== 'superchat') {
            window.StickerFX.handleChat({ id: d.id, name: d.name, text: d.text, amount: d.amount, segments: d.segments, isHistory: !!d.isHistory });
          }
          if (d.msgType === 'membership' && !d.isHistory) {
            triggerMemberJoin(d.name);
          }
        } else if (d.type === 'new_user_alert') {
          showNewUserAlert(d.name);
        } else if (d.type === 'score') {
          updateScore(d.data, d.source);
          // Removed auto-popup snippet to respect manual toggles
        } else if (d.type === 'show-comment') {
          // Same colour rule as the storage path: the badge builds its tint
          // from a hex colour, which a missing colour turned into invalid CSS.
          showCommentOnScreen(d.name, d.text, d.msgType || 'chat', d.userColor || getUserColor(d.name || 'Viewer'), d.profileImageUrl || null, d.segments, d.isMember, d.amount);
        } else if (d.type === 'hide-comment') {
          hideComment();
        } else if (d.type === 'replay') {
          replayHistory();
        } else if (d.type === 'score-visible') {
          setScorecardVisible(d.data === '1');
        } else if (d.type === 'viewers') {
          setViewerCount(d.count);
        } else if (d.type === 'subscribers') {
          setSubscriberCount(d.count, d.goal, d.visible);
        } else if (d.type === 'simulcast') {
          // Sent by multistream/ while the feed is also going to Twitch/Kick.
          window.SimulcastClean?.set(d.level);
        } else if (d.type === 'like') {
          triggerLikeAnimation(d.name || 'Someone', d.count);
        } else if (d.type === 'retracted') {
          markAsRetracted(d.targetId, d.deletedStateMessage, d.message);
        }
      } catch (err) { console.error('WS message error:', err); }
    };
    state.ws.onclose = () => {
      setHealth('error');
      const delay = Math.min(1000 * Math.pow(2, state.wsReconnectAttempts) + Math.random() * 1000, 30000);
      state.wsReconnectAttempts++;
      setTimeout(connectWS, delay);
    };
    state.ws.onerror = () => state.ws?.close();
  } catch (e) {
    setHealth('error');
    setTimeout(connectWS, 5000);
  }
}
