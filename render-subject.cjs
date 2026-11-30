'use strict';
const {readFileSync} = require('node:fs');

// Header: mask width, height and count (uint32 LE). Each entry holds a
// float64 source time in seconds and two four-bit alpha samples per byte.
function readTrack(path) {
  const data = readFileSync(path);
  if (data.length < 12) throw Error('Incomplete subject track');
  const width = data.readUInt32LE(0), height = data.readUInt32LE(4), count = data.readUInt32LE(8);
  const pixels = width * height, stride = 8 + Math.ceil(pixels / 2);
  if (!width || !height || width > 320 || height > 320 || !count || count > 6000 || data.length !== 12 + count * stride)
    throw Error('Invalid subject track dimensions');
  const times = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const time = data.readDoubleLE(12 + i * stride);
    if (!Number.isFinite(time) || time < 0 || (i && time <= times[i - 1])) throw Error('Invalid subject track times');
    times[i] = time;
  }
  const alpha = new Uint8Array(pixels);
  let previous = -1;
  function maskAt(time) {
    let left = 0, right = count - 1;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (time > (times[middle] + times[middle + 1]) / 2) left = middle + 1;
      else right = middle;
    }
    if (left === previous) return false;
    previous = left;
    const start = 20 + left * stride;
    for (let i = 0; i < pixels; i++) alpha[i] = ((data[start + (i >> 1)] >> (i % 2 * 4)) & 15) * 17;
    return true;
  }
  return {width, height, alpha, maskAt};
}

function axis(length, samples, cells) {
  const low = new Uint16Array(length), high = new Uint16Array(length);
  const fraction = new Float32Array(length), cell = new Uint16Array(length);
  for (let i = 0; i < length; i++) {
    const at = Math.max(0, Math.min(samples - 1, (i + .5) * samples / length - .5));
    low[i] = Math.floor(at);
    high[i] = Math.min(samples - 1, low[i] + 1);
    fraction[i] = at - low[i];
    cell[i] = Math.floor((i + .5) * cells / length);
  }
  return {low, high, fraction, cell};
}

function createSubjectRenderer(path, width, height, columns, rows, background, opacity) {
  const track = readTrack(path);
  const x = axis(width, track.width, columns), y = axis(height, track.height, rows);
  const alpha = new Uint8Array(width * height);
  const sums = new Float64Array(columns * rows * 4);
  const area = new Uint32Array(columns * rows);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) area[y.cell[row] * columns + x.cell[col]]++;
  }
  function samples(source, time, grid) {
    if (track.maskAt(time)) {
      for (let row = 0; row < height; row++) {
        const top = y.low[row] * track.width, bottom = y.high[row] * track.width;
        const vertical = y.fraction[row];
        for (let col = 0; col < width; col++) {
          const left = x.low[col], right = x.high[col], horizontal = x.fraction[col];
          const a = track.alpha[top + left], b = track.alpha[bottom + left];
          const upper = a + (track.alpha[top + right] - a) * horizontal;
          const lower = b + (track.alpha[bottom + right] - b) * horizontal;
          alpha[row * width + col] = Math.round(upper + (lower - upper) * vertical);
        }
      }
    }
    if (!opacity) return;
    sums.fill(0);
    for (let row = 0; row < height; row++) {
      const cellRow = y.cell[row] * columns;
      for (let col = 0; col < width; col++) {
        const i = row * width + col, j = i * 4;
        if (!alpha[i] || !source[j + 3]) continue;
        const weight = alpha[i] * source[j + 3] / 255, k = (cellRow + x.cell[col]) * 4;
        sums[k] += source[j] * weight;
        sums[k + 1] += source[j + 1] * weight;
        sums[k + 2] += source[j + 2] * weight;
        sums[k + 3] += weight;
      }
    }
    grid.fill(0);
    for (let i = 0; i < area.length; i++) {
      const j = i * 4, weight = sums[j + 3];
      if (!weight) continue;
      for (let channel = 0; channel < 3; channel++) grid[j + channel] = Math.round(sums[j + channel] / weight);
      grid[j + 3] = Math.round(weight / area[i]);
    }
  }
  function composite(source, target) {
    const keep = background === 'keep';
    const dark = [2, 2, 4];
    for (let i = 0; i < alpha.length; i++) {
      const j = i * 4, coverage = alpha[i] / 255;
      const effect = coverage * opacity;
      const original = keep ? 1 - effect : coverage * (1 - opacity);
      for (let channel = 0; channel < 3; channel++) {
        target[j + channel] = Math.round(source[j + channel] * original + target[j + channel] * effect
          + (keep ? 0 : dark[channel] * (1 - coverage)));
      }
      target[j + 3] = 255;
    }
  }
  return {samples, composite};
}
module.exports = {createSubjectRenderer};
