'use strict';
/**
 * The TV loops as one long, ordinary stream.
 *
 * Each mood is six short MPEG-TS pieces that repeat for hours. Marking every repeat as a discontinuity is
 * legal HLS, but TVs that are not Apple's play AirPlay video with their own player, and not all of those
 * handle hundreds of restarts well. So round r of a piece is served with its clock and packet counters
 * moved on by r loops, and the player just sees time passing.
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const PACKET = 188;
const PIECES = 6;
const LOOP_TICKS = 24 * 90000;           // must match LOOP in tools/tv/record.js
const WRAP = 2 ** 33;
const counters = new Map();

const pidOf = (b, p) => ((b[p + 1] & 0x1f) << 8) | b[p + 2];

/** Payload packets per stream in one loop: how far the 4 bit continuity counters move on each round. */
function countersOf(dir) {
  if (!counters.has(dir)) {
    const job = (async () => {
      const count = new Map();
      for (let i = 0; i < PIECES; i++) {
        const b = await fs.readFile(path.join(dir, `${i}.ts`));
        for (let p = 0; p < b.length; p += PACKET) if (b[p + 3] & 0x10) count.set(pidOf(b, p), (count.get(pidOf(b, p)) || 0) + 1);
      }
      return count;
    })();
    job.catch(() => counters.delete(dir));
    counters.set(dir, job);
  }
  return counters.get(dir);
}

/** Adds ticks to a 33 bit PTS or DTS, which is spread over five bytes with marker bits between. */
function moveStamp(b, p, ticks) {
  const t = (((b[p] >> 1) & 7) * 2 ** 30 + ((b[p + 1] << 22) | ((b[p + 2] >> 1) << 15) | (b[p + 3] << 7) | (b[p + 4] >> 1)) + ticks) % WRAP;
  const low = t % 2 ** 30;
  b[p] = (b[p] & 0xf1) | (Math.floor(t / 2 ** 30) << 1);
  b[p + 1] = (low >> 22) & 0xff;
  b[p + 2] = (((low >> 15) & 0x7f) << 1) | 1;
  b[p + 3] = (low >> 7) & 0xff;
  b[p + 4] = ((low & 0x7f) << 1) | 1;
}

function movePcr(b, p, ticks) {
  const t = (b.readUInt32BE(p) * 2 + (b[p + 4] >> 7) + ticks) % WRAP;
  b.writeUInt32BE(Math.floor(t / 2), p);
  b[p + 4] = (b[p + 4] & 0x7f) | ((t % 2) << 7);
}

/** One piece of a mood as it should be in the given round. */
async function piece(dir, round, name) {
  const b = await fs.readFile(path.join(dir, name));
  if (round === 0) return b;
  const count = await countersOf(dir);
  const ticks = round * LOOP_TICKS;
  for (let p = 0; p + PACKET <= b.length; p += PACKET) {
    const start = b[p + 1] & 0x40;
    const control = b[p + 3];
    b[p + 3] = (control & 0xf0) | ((control + round * (count.get(pidOf(b, p)) || 0)) & 15);
    let q = p + 4;
    if (control & 0x20) {
      const length = b[q];
      if (length > 0) {
        b[q + 1] &= 0x7f;                // no longer a fresh start
        if (b[q + 1] & 0x10) movePcr(b, q + 2, ticks);
      }
      q += 1 + length;
    }
    if (start && control & 0x10 && q + 19 <= p + PACKET && b[q] === 0 && b[q + 1] === 0 && b[q + 2] === 1) {
      if (b[q + 7] & 0x80) moveStamp(b, q + 9, ticks);
      if ((b[q + 7] & 0xc0) === 0xc0) moveStamp(b, q + 14, ticks);
    }
  }
  return b;
}

module.exports = { piece };
