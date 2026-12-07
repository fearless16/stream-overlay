/* Chat overlay: platform-neutral ("simulcast clean") mode.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Levels: 'off' (normal YouTube branding), 'clean' (no YouTube URL / subscriber pop-ups),
   'strict' (clean + no subscriber counter, YouTube chat panel, likes, member joins, new-viewer alerts).
   Set by ?clean=1|strict on the URL, or live via the {type:'simulcast', level} socket message
   that multistream/ sends when the Twitch/Kick relay starts and stops. */

(function () {
  const LEVELS = ['off', 'clean', 'strict'];
  const NEUTRAL_SOCIAL = '#CricketWithPrajjwal';
  let originalSocial = null;

  function normalize(v) {
    const s = String(v == null ? '' : v).toLowerCase();
    if (s === '1' || s === 'true' || s === 'on') return 'clean';
    return LEVELS.includes(s) ? s : 'off';
  }

  function set(level) {
    level = normalize(level);
    const root = document.documentElement;
    if (level === 'off') root.removeAttribute('data-simulcast');
    else root.setAttribute('data-simulcast', level);

    // The bottom-bar line names the YouTube channel URL; keep only the hashtag while simulcasting.
    const social = document.querySelector('#bottom-bar .bb-social');
    if (social) {
      if (originalSocial === null) originalSocial = social.textContent;
      social.textContent = level === 'off' ? originalSocial : NEUTRAL_SOCIAL;
    }
    window.SimulcastClean.level = level;
    return level;
  }

  window.SimulcastClean = { set, level: 'off', normalize };
  const fromUrl = new URLSearchParams(location.search).get('clean');
  if (fromUrl !== null) set(fromUrl);
})();
