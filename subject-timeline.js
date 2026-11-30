// Analyse the source independently of the preview's playback and seek position.
(function (root) {
  'use strict';
  const tracker = typeof module === 'object' && module.exports ? require('./subject-tracker.js') : root.SubjectTracker;
  const longEdge = 192;
  const samplesPerSecond = 30;
  const maxSamples = 6000;
  const maxMaskBytes = 48 * 1024 * 1024;

  function failure(code) {
    return Object.assign(new Error(code === 'noSubject' ? 'No subject found in the selection.' : 'The source frame could not be read.'), {code});
  }

  function waitForMedia(video, event, signal, start) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const timeout = setTimeout(failed, 15000);
      function clean() {
        clearTimeout(timeout);
        video.removeEventListener(event, ready);
        video.removeEventListener('error', failed);
        signal?.removeEventListener('abort', aborted);
      }
      function ready() { clean(); resolve(); }
      function failed() { clean(); reject(failure('decode')); }
      function aborted() { clean(); reject(signal.reason); }
      video.addEventListener(event, ready);
      video.addEventListener('error', failed);
      signal?.addEventListener('abort', aborted, {once:true});
      try { start(); }
      catch (error) { clean(); reject(error); }
    });
  }

  async function seek(video, time, signal) {
    signal?.throwIfAborted();
    if (video.readyState >= 2 && !video.seeking && video.currentTime === time) return;
    await waitForMedia(video, 'seeked', signal, () => { video.currentTime = time; });
    signal?.throwIfAborted();
  }

  // Four-bit alpha preserves feathered edges. Runs take just two bytes and
  // fall back to two pixels per byte when a mask has a noisy outline.
  function createCodec(pixelCount) {
    const packedLength = Math.ceil(pixelCount / 2);
    const runs = new Uint16Array(Math.floor(packedLength / 2));
    function encode(alpha) {
      let written = 0;
      let first = 0;
      let nonzero = false;
      while (first < pixelCount) {
        const value = Math.round(alpha[first] / 17);
        nonzero ||= value !== 0;
        let next = first + 1;
        while (next < pixelCount && next - first < 4096 && Math.round(alpha[next] / 17) === value) next++;
        if (written === runs.length) break;
        runs[written++] = (value << 12) | (next - first - 1);
        first = next;
      }
      if (first === pixelCount) return nonzero ? runs.slice(0, written) : null;
      const bytes = new Uint8Array(packedLength);
      for (let i = 0; i < pixelCount; i++) {
        const value = Math.round(alpha[i] / 17);
        nonzero ||= value !== 0;
        bytes[i >> 1] |= value << ((i & 1) * 4);
      }
      return nonzero ? bytes : null;
    }
    function decode(data) {
      if (!data) return null;
      const alpha = new Uint8ClampedArray(pixelCount);
      if (data instanceof Uint16Array) {
        let offset = 0;
        for (const run of data) {
          const end = offset + (run & 4095) + 1;
          const value = run >>> 12;
          if (value) alpha.fill(value * 17, offset, end);
          offset = end;
        }
      } else {
        for (let i = 0; i < pixelCount; i++) alpha[i] = ((data[i >> 1] >>> ((i & 1) * 4)) & 15) * 17;
      }
      return alpha;
    }
    return {encode, decode};
  }

  function lowerBound(times, time) {
    let low = 0;
    let high = times.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (times[middle] < time) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  function makeTimeline(width, height, times, masks, codec) {
    let last = -1;
    let cached = null;
    function read(index) {
      const alpha = codec.decode(masks[index]);
      return alpha ? {width, height, alpha} : null;
    }
    return {
      width, height,
      count:times.length,
      lostCount:masks.filter(mask => mask === null).length,
      maskAt(time) {
        const value = Number.isFinite(time) ? time : 0;
        const next = lowerBound(times, value);
        const index = next === times.length || (next > 0 && value <= (times[next - 1] + times[next]) / 2) ? next - 1 : next;
        if (index !== last) {
          last = index;
          cached = read(index);
        }
        return cached;
      },
      *samples() {
        for (let i = 0; i < times.length; i++) yield {time:times[i], mask:read(i)};
      }
    };
  }

  function sampleTimes(end, seed, width, height) {
    const capacity = Math.min(maxSamples, Math.floor(maxMaskBytes / Math.ceil(width * height / 2)));
    const step = Math.max(1 / samplesPerSecond, end / (capacity - 3));
    const times = [0];
    for (let i = 1; i * step < end; i++) times.push(i * step);
    times.push(end);
    const seedIndex = lowerBound(times, seed);
    if (times[seedIndex] !== seed) times.splice(seedIndex, 0, seed);
    return {times, seedIndex};
  }

  async function analyze({source, sourceUrl, time = 0, rect, signal, onProgress}) {
    signal?.throwIfAborted();
    const videoSource = source.tagName === 'VIDEO';
    const inputWidth = videoSource ? source.videoWidth : source.naturalWidth;
    const inputHeight = videoSource ? source.videoHeight : source.naturalHeight;
    if (!(inputWidth > 0 && inputHeight > 0)) throw failure('decode');
    const scale = Math.min(1, longEdge / Math.max(inputWidth, inputHeight));
    const width = Math.max(1, Math.round(inputWidth * scale));
    const height = Math.max(1, Math.round(inputHeight * scale));
    const canvas = root.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', {willReadFrequently:true});
    context.imageSmoothingQuality = 'high';
    function pixels(element) {
      context.clearRect(0, 0, width, height);
      context.drawImage(element, 0, 0, width, height);
      return context.getImageData(0, 0, width, height).data;
    }
    const codec = createCodec(width * height);
    onProgress?.(0);
    if (!videoSource) {
      const mask = codec.encode(tracker.createTracker(width, height, pixels(source), rect).initial);
      if (!mask) throw failure('noSubject');
      onProgress?.(1);
      return makeTimeline(width, height, [0], [mask], codec);
    }

    const url = sourceUrl || source.currentSrc || source.src;
    if (!url) throw failure('decode');
    const video = root.document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    if (source.crossOrigin !== null && source.crossOrigin !== undefined) video.crossOrigin = source.crossOrigin;
    try {
      await waitForMedia(video, 'loadeddata', signal, () => { video.src = url; video.load(); });
      signal?.throwIfAborted();
      if (!(Number.isFinite(video.duration) && video.duration > 0)) throw failure('decode');
      const end = video.duration - Math.min(.001, video.duration / 4);
      const seedTime = Math.min(end, Math.max(0, Number.isFinite(time) ? time : 0));
      const {times, seedIndex} = sampleTimes(end, seedTime, width, height);
      await seek(video, seedTime, signal);
      const seed = pixels(video);
      const forward = tracker.createTracker(width, height, seed, rect);
      const masks = Array(times.length);
      masks[seedIndex] = codec.encode(forward.initial);
      if (!masks[seedIndex]) throw failure('noSubject');
      let finished = 1;
      let lastPercent = 0;
      async function scan(start, direction, current) {
        for (let i = start; i >= 0 && i < times.length; i += direction) {
          // A seek exactly on a frame boundary may round down in the decoder.
          // Read just inside the slot without stepping across the next sample.
          const next = times[i + 1] ?? end;
          const readTime = times[i] + Math.min(.001, (next - times[i]) / 2);
          await seek(video, readTime, signal);
          masks[i] = codec.encode(current.track(pixels(video)));
          const percent = Math.floor(++finished * 100 / times.length);
          if (percent > lastPercent && percent < 100) {
            lastPercent = percent;
            onProgress?.(percent / 100);
          }
        }
      }
      await scan(seedIndex + 1, 1, forward);
      if (seedIndex > 0) {
        const backward = tracker.createTracker(width, height, seed, rect);
        await scan(seedIndex - 1, -1, backward);
      }
      signal?.throwIfAborted();
      onProgress?.(1);
      return makeTimeline(width, height, times, masks, codec);
    } finally {
      video.removeAttribute('src');
      video.load();
    }
  }

  const api = {analyze};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SubjectTimeline = api;
})(typeof globalThis === 'object' ? globalThis : this);
