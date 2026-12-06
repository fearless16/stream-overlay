/* Chat overlay: Fullscreen new-viewer alert.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

// --- User Alert Animation ---
let userAlertTimer;
function showNewUserAlert(name, fromStage = false) {
  if (!fromStage && window.AnimationStage) return AnimationStage.enqueue('new-viewer', () => {
    showNewUserAlert(name, true);
    return () => {
      clearTimeout(userAlertTimer);
      $('user-alert-overlay').classList.remove('active');
      $('user-alert-cannon').replaceChildren();
    };
  }, 5250);
  if (window.StickerFX && window.StickerFX.isBusy()) return; // sticker stage owns the screen
  const alertOverlay = document.getElementById('user-alert-overlay');
  const alertNameEl = document.getElementById('user-alert-name');
  const alertCannon = document.getElementById('user-alert-cannon');
  
  clearTimeout(userAlertTimer);
  alertOverlay.classList.remove('active');
  alertCannon.innerHTML = ''; 
  void alertOverlay.offsetWidth; // Force reflow
  
  alertNameEl.textContent = name;
  alertOverlay.classList.add('active');
  
  const emojis = ['🏏', '🔥', '🎉', '🤯', '💯', '✨', '🏆', '💎'];
  for(let i = 0; i < 25; i++) {
    const el = document.createElement('div');
    el.className = 'emoji-item';
    el.textContent = emojis[Math.floor(Math.random() * emojis.length)];
    const angle = Math.random() * Math.PI * 2;
    const distance = 300 + Math.random() * 500;
    el.style.setProperty('--end-x', `calc(-50% + ${Math.cos(angle) * distance}px)`);
    el.style.setProperty('--end-y', `calc(-50% + ${Math.sin(angle) * distance}px)`);
    el.style.setProperty('--rot', `${Math.random() * 720 - 360}deg`);
    el.style.animationDelay = `${Math.random() * 0.2}s`;
    alertCannon.appendChild(el);
  }
  
  userAlertTimer = setTimeout(() => alertOverlay.classList.remove('active'), 5000);
}
