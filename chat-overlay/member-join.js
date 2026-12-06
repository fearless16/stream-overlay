/* Chat overlay: Fullscreen membership celebration.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

let mjAnimTimer = null;
function triggerMemberJoin(name, fromStage = false) {
  if (!fromStage && window.AnimationStage) return AnimationStage.enqueue('membership', () => {
    triggerMemberJoin(name, true);
    return () => {
      clearTimeout(mjAnimTimer); mjAnimTimer = null;
      $('member-join-overlay').classList.remove('active');
      $('mj-particles').getAnimations({ subtree: true }).forEach(a => a.cancel());
      $('mj-particles').replaceChildren();
    };
  }, 10050);
  if (window.StickerFX && window.StickerFX.isBusy()) return; // sticker stage owns the screen
  if (mjAnimTimer) {
    clearTimeout(mjAnimTimer);
    $('member-join-overlay').classList.remove('active');
    void $('member-join-overlay').offsetWidth;
  }
  
  const overlay = $('member-join-overlay');
  $('mj-name').textContent = name;
  overlay.classList.add('active');
  
  // High FPS DOM particles
  const container = $('mj-particles');
  container.innerHTML = '';
  const colors = ['#00e676', '#69f0ae', '#b9f6ca', '#ffffff'];
  for (let i = 0; i < 40; i++) {
    const el = document.createElement('div');
    const size = 6 + Math.random() * 12;
    el.style.cssText = `
      position: absolute; left: 50%; top: 50%;
      width: ${size}px; height: ${size}px;
      background: ${colors[Math.floor(Math.random() * colors.length)]};
      border-radius: 50%; opacity: 0;
      box-shadow: 0 0 15px var(--green);
      transform: translate3d(-50%, -50%, 0);
      will-change: transform, opacity;
    `;
    container.appendChild(el);
    const a = Math.random() * Math.PI * 2;
    const dist = 400 + Math.random() * 600;
    const tx = Math.cos(a) * dist;
    const ty = Math.sin(a) * dist;
    const dur = (4 + Math.random() * 5) * 1000;
    const delay = Math.random() * 800;
    el.animate([
      { transform: 'translate3d(-50%, -50%, 0) scale(0)', opacity: 0, offset: 0 },
      { transform: `translate3d(calc(-50% + ${tx * 0.1}px), calc(-50% + ${ty * 0.1}px), 0) scale(1.5)`, opacity: 1, offset: 0.1 },
      { transform: `translate3d(calc(-50% + ${tx}px), calc(-50% + ${ty}px), 0) scale(0)`, opacity: 0, offset: 1 }
    ], {
      duration: dur,
      delay: delay,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards'
    });
  }
  
  mjAnimTimer = setTimeout(() => {
    overlay.classList.remove('active');
    mjAnimTimer = null;
  }, 10000);
}
