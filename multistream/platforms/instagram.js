const Platform = require('../Platform');

class InstagramPlatform extends Platform {
  constructor(config, inputStreamUrl, opts) {
    super('Instagram', config, inputStreamUrl, opts);
  }

  getFfmpegArgs() {
    // Instagram wants 9:16 vertical video, 1080x1920 at most, 30 fps, keyframe every 2 s.
    // Center-crop the 16:9 feed to 9:16 (rounded to an even width: an odd 1215 px crop of the 4K
    // canvas makes the AMD encoder fail with "SubmitInput() failed"), then scale down to 1080x1920.
    const fps = 30;
    return [
      '-hide_banner', '-fflags', '+genpts',
      '-i', this.inputStreamUrl,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', 'crop=trunc(ih*9/16/2)*2:ih,scale=1080:1920:flags=bicubic,format=yuv420p',
      '-r', String(fps),
      // Shared encoder flags: keeps the AMF usage that actually honours the keyframe interval.
      ...this._encoderArgs(String(fps * 2)),
      '-b:v', '3000k', '-maxrate', '3000k', '-bufsize', '6000k',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
      '-flvflags', 'no_duration_filesize', '-f', 'flv', `${this.url}/${this.key}`,
    ];
  }
}

module.exports = InstagramPlatform;
