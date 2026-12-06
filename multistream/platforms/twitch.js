const Platform = require('../Platform');

class TwitchPlatform extends Platform {
  constructor(config, inputStreamUrl, opts) {
    super('Twitch', config, inputStreamUrl, opts);
  }

  // Inherits the base relay: copy when the feed already fits, otherwise re-encode to 1080p60 H.264.
}

module.exports = TwitchPlatform;