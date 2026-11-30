'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createTracker} = require('../subject-tracker.js');

const width = 112;
const height = 72;
// Similar luma to the leaf green, with a different hue.
const orange = [176, 89, 46, 255];

function render(subject, {other = () => false, foreground = () => orange, background} = {}) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let color;
    if (subject(x, y) || other(x, y)) color = foreground(x, y);
    else if (background) color = background(x, y);
    else color = [52 + (x * 7 + y * 3) % 12, 118 + (y * 9 + x) % 11, 55 + (x * 3 + y * 7) % 15, 255];
    rgba.set(color, (y * width + x) * 4);
  }
  return rgba;
}

function oval(cx, cy, rx = 10, ry = 8) {
  return (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
}

function box(x, y, w, h) {
  return {x:x / width, y:y / height, width:w / width, height:h / height};
}

function measure(mask, truth) {
  let intersection = 0, expected = 0, found = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const keep = truth(x, y), visible = mask[y * width + x] > 127;
    expected += Number(keep);
    found += Number(visible);
    intersection += Number(keep && visible);
  }
  return {found, expected, iou:intersection / (expected + found - intersection)};
}

test('a rectangle learns the silhouette rather than filling the rectangle', () => {
  const subject = oval(30, 36);
  const frame = render(subject, {other:oval(14, 26, 2, 2)});
  const tracker = createTracker(width, height, frame, box(12, 24, 32, 24));
  assert.ok(tracker.initial instanceof Uint8ClampedArray);
  assert.ok(measure(tracker.initial, subject).iou > .95);
  assert.equal(tracker.initial[26 * width + 14], 0);
});

test('a tip just outside the original selection does not teach the wrong background', () => {
  const subject = oval(53, 29, 10, 9);
  const tracker = createTracker(width, height, render(subject), box(41, 21, 24, 20));
  assert.ok(measure(tracker.initial, (x, y) => y >= 21 && subject(x, y)).iou > .95);
  const moved = oval(58, 25, 10, 9);
  const mask = tracker.track(render(moved));
  assert.ok(measure(mask, moved).iou > .95);
  assert.equal(mask[16 * width + 58], 255);
});

test('tracks a translating and deforming object over a similarly bright textured background', () => {
  const initial = oval(23, 33);
  const tracker = createTracker(width, height, render(initial), box(10, 23, 26, 20));
  for (let step = 1; step <= 9; step++) {
    const x = 23 + step * 6, y = 33 + Math.round(6 * Math.sin(step));
    const subject = oval(x, y, step % 2 ? 8 : 10, 8 + step % 3);
    const mask = tracker.track(render(subject, {foreground:(px, py) => [176 + (px % 4) * 5, 89 + py % 9, 46, 255]}));
    const result = measure(mask, subject);
    assert.ok(result.iou > .9, `step ${step} IoU ${result.iou}`);
  }
});

test('recovers the connected tip beyond the motion window after a fast turn', () => {
  const upright = oval(67, 36, 7, 10);
  const tracker = createTracker(width, height, render(upright), box(58, 25, 18, 22));
  const turned = (x, y) => x >= 42 && x <= 71 && Math.abs(y - 36) <= 2 + Math.floor((x - 42) / 6);
  const distractor = oval(44, 44, 3, 2);
  const mask = tracker.track(render(turned, {other: distractor}));
  assert.ok(measure(mask, turned).iou > .95);
  assert.equal(mask[36 * width + 42], 255);
  assert.equal(mask[44 * width + 44], 0);
});

test('keeps a pale detached piece during a turn without filtering the gap or nearby green glare', () => {
  const inside = (x, y, x0, y0, x1, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const pale = (x, y) => inside(x, y, 67, 44, 72, 47);
  const stem = (x, y) => inside(x, y, 63, 43, 70, 44);
  const main = (x, y) => inside(x, y, 48, 26, 64, 40);
  const attached = (x, y) => main(x, y) || inside(x, y, 62, 39, 67, 43) || stem(x, y) || pale(x, y);
  const detached = (x, y) => main(x, y) || stem(x, y) || pale(x, y);
  const background = (x, y) => inside(x, y, 75, 43, 83, 55) ? [78, 252, 117, 255] : [48, 70, 53, 255];
  const before = render(attached, {background, foreground:(x, y) => pale(x, y) ? [207, 208, 179, 255] : orange});
  const tracker = createTracker(width, height, before, box(45, 24, 30, 26));
  const after = render(detached, {background, foreground:(x, y) => pale(x, y) ? [206, 208, 184, 255] : orange});
  const mask = tracker.track(after);
  assert.ok(measure(mask, detached).iou > .95);
  assert.equal(mask[46 * width + 70], 255);
  assert.equal(mask[45 * width + 77], 0);
  for (let x = 62; x <= 67; x++) assert.equal(mask[41 * width + x], 0);
});

test('ignores a brighter patch on the backdrop even when it touches the selected object', () => {
  function frame(subject, lightX) {
    return render(subject, {background:(x, y) => {
      const strength = Math.round(88 * Math.exp(-(((x - lightX) / 9) ** 2 + ((y - 31) / 8) ** 2)));
      return [24 + strength, 43 + strength, 32 + strength, 255];
    }});
  }
  const subject = oval(33, 38);
  const tracker = createTracker(width, height, frame(subject, 43), box(18, 19, 38, 32));
  assert.ok(measure(tracker.initial, subject).iou > .95);
  assert.ok(tracker.initial[29 * width + 43] < 128);
  for (let step = 1; step <= 7; step++) {
    const moved = oval(33 + 5 * step, 38);
    const lightX = 43 + step;
    const mask = tracker.track(frame(moved, lightX));
    const result = measure(mask, moved);
    assert.ok(result.iou > .95, `step ${step} IoU ${result.iou}`);
    assert.ok(mask[29 * width + lightX] < 128);
  }
});

test('uses brightness to track monochrome subjects and does not fill genuine holes', () => {
  const ring = cx => {
    const outside = oval(cx, 35, 10, 10), inside = oval(cx, 35, 4, 4);
    return (x, y) => outside(x, y) && !inside(x, y);
  };
  const shades = {foreground:() => [200, 200, 200, 255], background:() => [30, 30, 30, 255]};
  const tracker = createTracker(width, height, render(ring(38), shades), box(25, 22, 26, 26));
  assert.ok(measure(tracker.initial, ring(38)).iou > .99);
  const mask = tracker.track(render(ring(46), shades));
  assert.ok(measure(mask, ring(46)).iou > .99);
  assert.equal(mask[35 * width + 46], 0);
});

test('prefers the predicted subject over a nearby, larger distractor of the same color', () => {
  const tracker = createTracker(width, height, render(oval(30, 34)), box(18, 24, 24, 20));
  assert.ok(measure(tracker.track(render(oval(35, 34))), oval(35, 34)).iou > .95);
  const subject = oval(40, 35);
  const distractor = oval(63, 33, 11, 9);
  const mask = tracker.track(render(subject, {other:distractor}));
  assert.ok(measure(mask, subject).iou > .95);
  assert.equal(mask[33 * width + 63], 0);
});

test('drops the mask during occlusion and reacquires a compatible subject nearby', () => {
  const tracker = createTracker(width, height, render(oval(38, 35)), box(26, 25, 24, 20));
  const missing = render(() => false);
  assert.ok(tracker.track(missing).every(value => value === 0));
  assert.ok(tracker.track(missing).every(value => value === 0));
  assert.ok(tracker.track(missing).every(value => value === 0));
  const returned = oval(44, 37, 9, 7);
  const mask = tracker.track(render(returned, {other:oval(74, 34, 3, 3)}));
  assert.ok(measure(mask, returned).iou > .95);
  assert.equal(mask[34 * width + 74], 0);
});

test('keeps a confident fragment at the frame edge and follows the subject back into view', () => {
  const tracker = createTracker(width, height, render(oval(102, 35, 18, 12)), box(80, 20, 32, 30));
  const partial = oval(126, 35, 18, 12);
  const returning = oval(110, 35, 18, 12);
  assert.ok(measure(tracker.track(render(partial)), partial).iou > .95);
  assert.ok(measure(tracker.track(render(returning)), returning).iou > .95);
});

test('empty selections are empty and input dimensions are validated', () => {
  const blank = render(() => false);
  const tracker = createTracker(width, height, blank, box(20, 20, 28, 20));
  assert.ok(tracker.initial.every(value => value === 0));
  assert.ok(tracker.track(render(oval(32, 28))).every(value => value === 0));
  assert.throws(() => tracker.track(new Uint8Array(8)), RangeError);
  assert.throws(() => createTracker(0, height, blank, box(20, 20, 28, 20)), RangeError);
  assert.throws(() => createTracker(width, height, blank, box(width + 5, 10, 6, 8)), RangeError);
});

test('preserves partial alpha on transparent input and keeps results independent', () => {
  const subject = oval(12, 32, 10, 8);
  const tracker = createTracker(width, height, render(subject, {
    background:() => [0, 0, 0, 0], foreground:(x) => [120, 71, 48, x <= 5 ? 150 : 255]
  }), box(-4, 20, 30, 24));
  assert.equal(tracker.initial[32 * width + 4], 150);
  assert.equal(tracker.initial[22 * width + 11], 0);
  const first = tracker.track(render(() => false));
  const next = tracker.track(render(subject));
  assert.notStrictEqual(first, next);
  assert.ok(first.every(value => value === 0));
  assert.equal(tracker.initial[32 * width + 4], 150);
});
