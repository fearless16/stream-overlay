'use strict';
// Safe reading and writing of the JSON files the bot owns.

const fs = require('fs');
const path = require('path');

/*
 * Decision: a missing file is normal (first run) and gives the fallback. A file that exists
 * but cannot be parsed, or has the wrong shape, is renamed out of the way first. Ignoring it
 * would let the next save overwrite it, and global-users.json holds every viewer the
 * channel has ever had.
 */
function readJson(file, fallback, isValid, log = console) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }

  try {
    const data = JSON.parse(raw);
    if (isValid(data)) return data;
  } catch (error) {
    // Not JSON: handled the same way as the wrong shape.
  }

  const aside = `${file}.broken-${Date.now()}`;
  fs.renameSync(file, aside);
  log.error(`[BOT] ${path.basename(file)} is damaged. Kept it as ${path.basename(aside)} and started fresh.`);
  return fallback;
}

/*
 * Decision: write a temporary file, then rename it over the real one. stop-system.bat kills
 * the bot with Stop-Process -Force, and a kill halfway through a plain write leaves half a
 * file behind.
 *
 * Decision: a failed save is logged, not thrown. Losing one save matters less than the bot
 * going quiet in the middle of a stream.
 */
function writeJson(file, data, { indent, log = console } = {}) {
  const temporary = `${file}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, indent));
    fs.renameSync(temporary, file);
  } catch (error) {
    log.error(`[BOT] Could not save ${path.basename(file)}: ${error.message}`);
  }
}

module.exports = { readJson, writeJson };
