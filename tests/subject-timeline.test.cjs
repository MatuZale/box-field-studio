'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');

const code = readFileSync(join(__dirname, '../subject-timeline.js'), 'utf8');
const rect = {x:.15, y:.2, width:.45, height:.5};

function harness({duration = .2, width = 24, height = 16, holdSeek, failLoad, silhouette} = {}) {
  const seekTimes = [];
  const directions = [];
  const opened = [];
  const video = {tagName:'VIDEO', videoWidth:width, videoHeight:height, currentSrc:'blob:source', currentTime:.137};
  const photo = {tagName:'IMG', naturalWidth:width, naturalHeight:height, currentTime:0};
  let decoder;
  let cleared = false;
  let drawn;
  let seeking;
  const startedSeek = new Promise(resolve => { seeking = resolve; });
  const document = {
    createElement(tag) {
      if (tag === 'canvas') return {
        getContext:() => ({
          clearRect() {},
          drawImage(source) { drawn = source; },
          getImageData(x, y, w, h) {
            const data = new Uint8ClampedArray(w * h * 4);
            data[0] = Math.round(drawn.currentTime * 100);
            return {data};
          }
        })
      };
      assert.equal(tag, 'video');
      decoder = new class extends EventTarget {
        stamp = 0;
        duration = duration;
        readyState = 2;
        get currentTime() { return this.stamp; }
        set currentTime(time) {
          this.stamp = time;
          seekTimes.push(time);
          seeking();
          if (!holdSeek) queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
        }
        removeAttribute(name) {
          assert.equal(name, 'src');
          this.src = '';
          cleared = true;
        }
        load() {
          if (!this.src) return;
          opened.push(this.src);
          queueMicrotask(() => this.dispatchEvent(new Event(failLoad ? 'error' : 'loadeddata')));
        }
      }();
      return decoder;
    }
  };
  const SubjectTracker = {
    createTracker(w, h, rgba, selection) {
      assert.equal(selection, rect);
      const direction = [rgba[0]];
      directions.push(direction);
      const mask = marker => {
        const alpha = new Uint8ClampedArray(w * h);
        if (silhouette) return silhouette(alpha, marker);
        if (marker !== 10) alpha.fill(34 + marker, 12, 24);
        return alpha;
      };
      return {
        initial:mask(rgba[0]),
        track(next) {
          direction.push(next[0]);
          return mask(next[0]);
        }
      };
    }
  };
  const globals = {SubjectTracker, document, setTimeout, clearTimeout};
  runInNewContext(code, globals);
  return {api:globals.SubjectTimeline, video, photo, seekTimes, directions, opened, startedSeek, isCleared:() => cleared};
}

test('analyses both sides of the chosen frame without changing the source playback position', async () => {
  const {api, video, seekTimes, directions, opened, isCleared} = harness();
  const progress = [];
  const result = await api.analyze({source:video, time:.137, rect, onProgress:value => progress.push(value)});
  const samples = Array.from(result.samples());
  assert.equal(result.width, 24);
  assert.equal(result.height, 16);
  assert.equal(result.count, samples.length);
  assert.equal(samples[0].time, 0);
  assert.equal(samples.at(-1).time, .199);
  assert.ok(samples.every(({time}, i) => i === 0 || time > samples[i - 1].time));
  assert.ok(samples.some(({time}) => time === .137));
  assert.equal(directions.length, 2);
  assert.deepEqual(directions.map(side => side[0]), [14, 14]);
  assert.ok(directions[0].every((marker, i, side) => i === 0 || marker >= side[i - 1]));
  assert.ok(directions[1].every((marker, i, side) => i === 0 || marker <= side[i - 1]));
  assert.equal(video.currentTime, .137);
  assert.deepEqual(opened, ['blob:source']);
  assert.equal(seekTimes[0], .137);
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((value, i) => i === 0 || value > progress[i - 1]));
  assert.equal(isCleared(), true);
});

test('lookup matches video trimming and scrubbing, with absent masks on lost frames', async () => {
  const {api, video} = harness();
  const timeline = await api.analyze({source:video, time:.137, rect});
  const samples = Array.from(timeline.samples());
  assert.equal(timeline.lostCount, 1);
  assert.equal(timeline.maskAt(.1), null);
  const before = timeline.maskAt(.04);
  assert.equal(timeline.maskAt(.035), before);
  assert.equal(before.alpha[13], 34);
  assert.equal(timeline.maskAt(.18).alpha[13], 51);
  assert.equal(timeline.maskAt(.025).alpha[13], before.alpha[13]);
  assert.deepEqual(timeline.maskAt(-1).alpha, samples[0].mask.alpha);
  assert.deepEqual(timeline.maskAt(99).alpha, samples.at(-1).mask.alpha);
  const tie = (samples[2].time + samples[3].time) / 2;
  assert.deepEqual(timeline.maskAt(tie).alpha, samples[2].mask.alpha);
  assert.equal(timeline.maskAt(tie + .00001), null);
});

test('still image uses one mask and preserves quantized soft edges for dense masks', async () => {
  const {api, photo, opened} = harness({width:17, height:9, silhouette(alpha) {
    return alpha.map((_, i) => (i % 16) * 17);
  }});
  const timeline = await api.analyze({source:photo, rect});
  const [{time, mask}] = Array.from(timeline.samples());
  assert.equal(time, 0);
  assert.equal(timeline.count, 1);
  assert.equal(mask.alpha.length, 153);
  assert.ok(mask.alpha.every((value, i) => value === i % 16 * 17));
  assert.deepEqual(timeline.maskAt(20).alpha, mask.alpha);
  assert.deepEqual(opened, []);
});

test('cancelled analysis releases the private decoder during a stalled seek', async () => {
  const {api, video, startedSeek, isCleared} = harness({holdSeek:true});
  const task = new AbortController();
  const result = api.analyze({source:video, time:.07, rect, signal:task.signal});
  await startedSeek;
  task.abort();
  await assert.rejects(result, {name:'AbortError'});
  assert.equal(isCleared(), true);
});

test('unreadable video and empty selection report separate errors', async () => {
  const unreadable = harness({failLoad:true});
  await assert.rejects(unreadable.api.analyze({source:unreadable.video, rect}), {code:'decode'});
  assert.equal(unreadable.isCleared(), true);
  const empty = harness({silhouette:alpha => alpha});
  await assert.rejects(empty.api.analyze({source:empty.video, rect}), {code:'noSubject'});
  assert.equal(empty.isCleared(), true);
});
