// Foreground extraction and tracking on a small RGBA frame, shared by preview and export.
(function (root) {
  'use strict';

  const colorBins = 16 ** 3;
  const transparent = colorBins;
  const chromaBins = 33;
  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

  function selection(rect, width, height) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
        rect.width <= 0 || rect.height <= 0) throw new RangeError('Invalid subject rectangle.');
    const x0 = clamp(Math.floor(rect.x * width), 0, width);
    const y0 = clamp(Math.floor(rect.y * height), 0, height);
    const x1 = clamp(Math.ceil((rect.x + rect.width) * width), 0, width);
    const y1 = clamp(Math.ceil((rect.y + rect.height) * height), 0, height);
    if (x1 <= x0 || y1 <= y0) throw new RangeError('The subject rectangle is outside the frame.');
    return {x0, y0, x1, y1};
  }

  function around(x, y, radiusX, radiusY, width, height) {
    return {
      x0: clamp(Math.floor(x - radiusX), 0, width), y0: clamp(Math.floor(y - radiusY), 0, height),
      x1: clamp(Math.ceil(x + radiusX), 0, width), y1: clamp(Math.ceil(y + radiusY), 0, height)
    };
  }

  function extendSearch(search, region, marginX, marginY, width, height) {
    return {
      x0: region.x0 === search.x0 ? Math.max(0, search.x0 - marginX) : search.x0,
      y0: region.y0 === search.y0 ? Math.max(0, search.y0 - marginY) : search.y0,
      x1: region.x1 === search.x1 ? Math.min(width, search.x1 + marginX) : search.x1,
      y1: region.y1 === search.y1 ? Math.min(height, search.y1 + marginY) : search.y1
    };
  }

  function colorsOf(rgba, colors, chromas) {
    if (!rgba || rgba.length !== colors.length * 4) throw new RangeError('Invalid RGBA subject frame.');
    for (let i = 0, j = 0; i < colors.length; i++, j += 4) {
      if (rgba[j + 3] < 16) {
        colors[i] = transparent;
        continue;
      }
      const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
      colors[i] = (r & 240) << 4 | (g & 240) | b >> 4;
      chromas[i] = (Math.round((r - g) / 16) + 16) * chromaBins + Math.round((b - g) / 16) + 16;
    }
  }

  function colorDistances(histogram, minimum) {
    // Two passes give the Manhattan distance from every quantized RGB color to
    // the nearest color in the model. The axes retain differences in hue.
    const distance = new Uint8Array(colorBins + 1);
    for (let i = 0; i < colorBins; i++) {
      if (histogram[i] >= minimum) continue;
      const r = i >> 8, g = (i >> 4) & 15, b = i & 15;
      distance[i] = Math.min(48, r ? distance[i - 256] + 1 : 48,
        g ? distance[i - 16] + 1 : 48, b ? distance[i - 1] + 1 : 48);
    }
    for (let i = colorBins - 1; i >= 0; i--) {
      const r = i >> 8, g = (i >> 4) & 15, b = i & 15;
      distance[i] = Math.min(distance[i], r < 15 ? distance[i + 256] + 1 : 48,
        g < 15 ? distance[i + 16] + 1 : 48, b < 15 ? distance[i + 1] + 1 : 48);
    }
    return distance;
  }

  function chromaDistances(histogram, minimum) {
    // Signed channel differences keep light and dark shades of a color close.
    // This stops a bright part of a blurred backdrop becoming the subject.
    const distance = new Uint8Array(chromaBins ** 2);
    distance.fill(63);
    for (let i = 0; i < distance.length; i++) if (histogram[i] >= minimum) distance[i] = 0;
    for (let i = 0; i < distance.length; i++) {
      if (i >= chromaBins) distance[i] = Math.min(distance[i], distance[i - chromaBins] + 1);
      if (i % chromaBins) distance[i] = Math.min(distance[i], distance[i - 1] + 1);
    }
    for (let i = distance.length - 1; i >= 0; i--) {
      if (i + chromaBins < distance.length) distance[i] = Math.min(distance[i], distance[i + chromaBins] + 1);
      if (i % chromaBins < chromaBins - 1) distance[i] = Math.min(distance[i], distance[i + 1] + 1);
    }
    return distance;
  }

  function appearance(histogram, minimum) {
    return {rgb: colorDistances(histogram.rgb, minimum), chroma: chromaDistances(histogram.chroma, minimum)};
  }

  function makeHistogram() {
    return {rgb: new Uint32Array(colorBins + 1), chroma: new Uint32Array(chromaBins ** 2)};
  }

  function neighborhoodHistogram(colors, chromas, bounds, width, height, gap = 0) {
    const {x0, y0, x1, y1} = bounds;
    const margin = Math.max(4, Math.round(Math.max(x1 - x0, y1 - y0) * .22));
    const ring = around((x0 + x1) / 2, (y0 + y1) / 2,
      (x1 - x0) / 2 + margin, (y1 - y0) / 2 + margin, width, height);
    const histogram = makeHistogram();
    function add(i) {
      histogram.rgb[colors[i]]++;
      if (colors[i] !== transparent) histogram.chroma[chromas[i]]++;
    }
    let count = 0;
    for (let y = ring.y0; y < ring.y1; y++) for (let x = ring.x0; x < ring.x1; x++) {
      if (x >= x0 - gap && x < x1 + gap && y >= y0 - gap && y < y1 + gap) continue;
      add(y * width + x);
      count++;
    }
    // A selection over the entire frame can still use the frame edge as context.
    if (!count) {
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (x > 0 && x < width - 1 && y > 0 && y < height - 1) continue;
        add(y * width + x);
      }
    }
    return histogram;
  }

  function foregroundColors(colors, chromas, labels, bounds, width) {
    const histogram = makeHistogram();
    let count = 0;
    for (let y = bounds.y0; y < bounds.y1; y++) for (let x = bounds.x0; x < bounds.x1; x++) {
      const i = y * width + x;
      if (labels[i] === bounds.id) {
        histogram.rgb[colors[i]]++;
        histogram.chroma[chromas[i]]++;
        count++;
      }
    }
    return appearance(histogram, Math.max(1, Math.floor(count * .001)));
  }

  function components(evidence, labels, queue, bounds, width, minimum) {
    const regions = [];
    const {x0, y0, x1, y1} = bounds;
    labels.fill(0);
    let label = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const start = y * width + x;
      if (evidence[start] < minimum || labels[start]) continue;
      const id = ++label;
      let end = 1, totalX = 0, totalY = 0, strength = 0, left = x, right = x, top = y, bottom = y;
      queue[0] = start;
      labels[start] = id;
      for (let head = 0; head < end; head++) {
        const i = queue[head], px = i % width, py = Math.floor(i / width);
        totalX += px;
        totalY += py;
        strength += evidence[i];
        if (px < left) left = px;
        if (px > right) right = px;
        if (py < top) top = py;
        if (py > bottom) bottom = py;
        for (let ny = Math.max(y0, py - 1); ny <= Math.min(y1 - 1, py + 1); ny++) {
          for (let nx = Math.max(x0, px - 1); nx <= Math.min(x1 - 1, px + 1); nx++) {
            const next = ny * width + nx;
            if (evidence[next] < minimum || labels[next]) continue;
            labels[next] = id;
            queue[end++] = next;
          }
        }
      }
      if (end >= 3) regions.push({id, start, area: end, x: totalX / end, y: totalY / end, strength: strength / end,
        x0: left, y0: top, x1: right + 1, y1: bottom + 1});
    }
    return regions;
  }

  function matte(region, rgba, labels, evidence, bounds, width, height, alpha) {
    const {x0, y0, x1, y1} = bounds;
    for (let y = Math.max(y0, region.y0 - 1); y < Math.min(y1, region.y1 + 1); y++) {
      for (let x = Math.max(x0, region.x0 - 1); x < Math.min(x1, region.x1 + 1); x++) {
        const i = y * width + x;
        if (!evidence[i]) continue;
        if (labels[i] === region.id) {
          alpha[i] = rgba[i * 4 + 3];
          continue;
        }
        // Keep only a partial silhouette at weak pixels next to the object.
        let neighbors = 0;
        if (x > 0 && labels[i - 1] === region.id) neighbors++;
        if (x + 1 < width && labels[i + 1] === region.id) neighbors++;
        if (y > 0 && labels[i - width] === region.id) neighbors++;
        if (y + 1 < height && labels[i + width] === region.id) neighbors++;
        if (neighbors) alpha[i] = Math.max(alpha[i], (neighbors >= 3 ? 1 : neighbors * .2) * rgba[i * 4 + 3]);
      }
    }
    return alpha;
  }

  function shiftedOverlap(region, previous, lastMask, labels, width, height) {
    const dx = Math.round(region.x - previous.x), dy = Math.round(region.y - previous.y);
    const x0 = Math.max(region.x0, 0, dx), x1 = Math.min(region.x1, width, width + dx);
    const y0 = Math.max(region.y0, 0, dy), y1 = Math.min(region.y1, height, height + dy);
    let common = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (labels[y * width + x] === region.id && lastMask[(y - dy) * width + x - dx] >= 128) common++;
    }
    return 2 * common / (region.area + previous.area);
  }

  function strongest(regions, score) {
    let best = null, bestScore = 0;
    for (const region of regions) {
      const value = score(region);
      if (value > bestScore) {
        best = region;
        bestScore = value;
      }
    }
    return best;
  }

  function near(mask, width, height, x, y, radius) {
    for (let py = Math.max(0, y - radius); py < Math.min(height, y + radius + 1); py++) {
      for (let px = Math.max(0, x - radius); px < Math.min(width, x + radius + 1); px++) {
        if (mask[py * width + px] >= 128) return true;
      }
    }
    return false;
  }

  function createTracker(width, height, seedRgba, rect) {
    if (![width, height].every(Number.isSafeInteger) || width < 1 || height < 1 || width * height > 1048576) {
      throw new RangeError('Invalid subject frame size.');
    }
    const box = selection(rect, width, height);
    const size = width * height;
    const maxStep = Math.max(4, Math.max(width, height) * .12);
    const colors = new Uint16Array(size), chromas = new Uint16Array(size), evidence = new Uint8Array(size);
    const labels = new Uint32Array(size), queue = new Uint32Array(size);
    const recoveryEvidence = new Uint8Array(size), recoveryLabels = new Uint32Array(size);
    const fragmentGap = Math.max(2, Math.round(Math.max(width, height) * .03));
    colorsOf(seedRgba, colors, chromas);
    const boxWidth = box.x1 - box.x0, boxHeight = box.y1 - box.y0;
    // Keep a small gap around the user's rectangle so a slightly clipped
    // object tip does not teach the tracker that its colors belong to the background.
    const gap = clamp(Math.round(Math.min(boxWidth, boxHeight) * .1), 1, 8);
    const background = appearance(neighborhoodHistogram(colors, chromas, box, width, height, gap), 1);
    const centerX = (box.x0 + box.x1 - 1) / 2, centerY = (box.y0 + box.y1 - 1) / 2;
    const rank = region => {
      if (region.area < Math.max(4, boxWidth * boxHeight * .008)) return 0;
      const offset = Math.hypot((region.x - centerX) / boxWidth, (region.y - centerY) / boxHeight);
      return region.area * Math.min(1, region.strength / 4) / (1 + 2 * offset);
    };
    function findSeed(useChroma) {
      for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
        const i = y * width + x, color = colors[i];
        const rgb = background.rgb[color];
        const chroma = background.chroma[chromas[i]];
        evidence[i] = Math.min(8, rgb, useChroma ? Math.max(rgb ? 1 : 0, chroma) : 8);
      }
      return strongest(components(evidence, labels, queue, box, width, 2), rank);
    }
    const colorful = findSeed(true);
    const colorMask = colorful && matte(colorful, seedRgba, labels, evidence, box, width, height, new Uint8ClampedArray(size));
    const colorAppearance = colorful && foregroundColors(colors, chromas, labels, colorful, width);
    const tonal = findSeed(false);
    const useChroma = colorful && colorful.area >= Math.max(boxWidth * boxHeight * .02, (tonal?.area ?? 0) * .25);
    const seed = useChroma ? colorful : tonal;
    const initial = useChroma ? colorMask : new Uint8ClampedArray(size);
    if (seed && !useChroma) matte(seed, seedRgba, labels, evidence, box, width, height, initial);
    const original = useChroma ? colorAppearance : seed && foregroundColors(colors, chromas, labels, seed, width);
    let recent = original, previous = seed, lastMask = initial.slice();
    let lastForeground = lastMask;
    let x = seed?.x, y = seed?.y, vx = 0, vy = 0, lost = 0, area = seed?.area;

    function recover(rgba, found, regions, search, primaryMask) {
      // Weak chroma can hide pale detail that is still distinct in the seed RGB.
      // Reclassify it only to evaluate detached pieces for the rendered matte.
      let paleFound = false;
      if (useChroma) for (let py = search.y0; py < search.y1; py++) for (let px = search.x0; px < search.x1; px++) {
        const i = py * width + px, color = colors[i];
        const pale = evidence[i] === 1 && original.rgb[color] <= 1 &&
          background.rgb[color] >= 13 && background.chroma[chromas[i]] === 1;
        paleFound ||= pale;
        recoveryEvidence[i] = pale ? 2 : evidence[i];
      }
      if (!paleFound && regions.length <= 1) return primaryMask;
      const localLabels = paleFound ? recoveryLabels : labels;
      const localEvidence = paleFound ? recoveryEvidence : evidence;
      if (paleFound) regions = components(localEvidence, localLabels, queue, search, width, 2);
      const primary = regions.find(region => region.id === localLabels[found.start]);
      let allowance = Math.ceil(Math.min(found.area * .65, area * .25));
      if (!primary || primary.area - found.area > allowance) return primaryMask;
      allowance -= primary.area - found.area;
      let result = primaryMask;
      // A detached piece needs both proximity to the current silhouette and
      // support from the last frame. Do not reconnect it by painting the gap.
      for (const region of regions) {
        if (region.id === primary.id || region.area > allowance ||
            region.x0 > primary.x1 + fragmentGap || region.x1 < primary.x0 - fragmentGap ||
            region.y0 > primary.y1 + fragmentGap || region.y1 < primary.y0 - fragmentGap) continue;
        let close = false, stable = 0;
        for (let py = region.y0; py < region.y1; py++) for (let px = region.x0; px < region.x1; px++) {
          const i = py * width + px;
          if (localLabels[i] !== region.id) continue;
          close ||= near(primaryMask, width, height, px, py, fragmentGap);
          if (original.rgb[colors[i]] <= 1 && near(lastForeground, width, height, px, py, Math.ceil(fragmentGap / 2))) stable++;
        }
        if (!close || stable < region.area * .45) continue;
        if (result === primaryMask) result = primaryMask.slice();
        matte(region, rgba, localLabels, localEvidence, search, width, height, result);
        allowance -= region.area;
      }
      return result;
    }

    function track(rgba) {
      colorsOf(rgba, colors, chromas);
      if (!seed) return new Uint8ClampedArray(size);
      const widthBefore = previous.x1 - previous.x0, heightBefore = previous.y1 - previous.y0;
      const drift = Math.min(20, lost * 2.5);
      const rx = Math.max(8, widthBefore * .9, boxWidth * .4) + Math.abs(vx) + drift;
      const ry = Math.max(8, heightBefore * .9, boxHeight * .4) + Math.abs(vy) + drift;
      const expectedX = clamp(x + vx, 0, width - 1), expectedY = clamp(y + vy, 0, height - 1);
      let search = around(expectedX, expectedY, rx, ry, width, height);
      const currentBackground = colorDistances(neighborhoodHistogram(colors, chromas, search, width, height).rgb, 1);
      function classify(bounds) {
        for (let py = bounds.y0; py < bounds.y1; py++) for (let px = bounds.x0; px < bounds.x1; px++) {
          const i = py * width + px, color = colors[i];
          evidence[i] = 0;
          if (color === transparent) continue;
          const index = chromas[i];
          const rgb = Math.min(original.rgb[color], recent.rgb[color] + (lost ? 1 : 0));
          const chroma = Math.min(original.chroma[index], recent.chroma[index] + (lost ? 1 : 0));
          const fg = useChroma ? Math.min(rgb, chroma + 1) : rgb;
          // A second object elsewhere in the frame may share the same color.
          // New surroundings can veto unconfirmed colors, not the seed palette.
          const bg = original.rgb[color] <= 1 ? background.rgb[color] :
            Math.min(background.rgb[color], currentBackground[color] + 1);
          const chromaBg = useChroma ? Math.max(1, background.chroma[index]) : 8;
          if (fg <= 3) evidence[i] = Math.min(chromaBg, clamp(bg - fg, 0, 8));
        }
        return components(evidence, labels, queue, bounds, width, 2);
      }

      let regions = classify(search);
      let found = strongest(regions, region => {
        const ratio = region.area / area;
        const crossesEdge = (region.x0 === 0 && previous.x0 < widthBefore * .5) ||
          (region.x1 === width && width - previous.x1 < widthBefore * .5) ||
          (region.y0 === 0 && previous.y0 < heightBefore * .5) ||
          (region.y1 === height && height - previous.y1 < heightBefore * .5);
        const minimumRatio = lost ? .28 : crossesEdge && region.strength >= 3 ? .045 : .13;
        if (region.area < 4 || ratio < minimumRatio || ratio > 3.2) return 0;
        const distance = Math.hypot((region.x - expectedX) / rx, (region.y - expectedY) / ry);
        if (distance > (lost ? .85 : .92)) return 0;
        const shape = shiftedOverlap(region, previous, lastMask, labels, width, height);
        if (lost > 2 && shape < .3) return 0;
        return (1 + shape) * Math.min(1, region.strength / 4) * Math.min(ratio, 1 / ratio) ** .34 /
          (1 + 2.5 * distance ** 2);
      });
      if (!found) {
        x = expectedX;
        y = expectedY;
        vx *= .75;
        vy *= .75;
        lost++;
        return new Uint8ClampedArray(size);
      }
      // The motion window finds the object. If its silhouette touches an inner
      // edge of that window, continue the same connected region past the edge.
      const extended = extendSearch(search, found, Math.max(12, Math.ceil(boxWidth * .55)),
        Math.max(12, Math.ceil(boxHeight * .55)), width, height);
      if (extended.x0 !== search.x0 || extended.y0 !== search.y0 || extended.x1 !== search.x1 || extended.y1 !== search.y1) {
        const extendedRegions = classify(extended);
        const continued = extendedRegions.find(region => region.id === labels[found.start]);
        if (continued && continued.area <= Math.max(found.area * 2.5, area * 4.5)) {
          found = continued;
          search = extended;
          regions = extendedRegions;
        } else {
          regions = classify(search);
        }
      }
      const primaryMask = matte(found, rgba, labels, evidence, search, width, height, new Uint8ClampedArray(size));
      const mask = lost ? primaryMask : recover(rgba, found, regions, search, primaryMask);
      // An edge fragment cannot tell us the size or center of the whole subject.
      if (found.area < .13 * area) return mask;
      vx = clamp(.35 * vx + .65 * (found.x - x), -maxStep, maxStep);
      vy = clamp(.35 * vy + .65 * (found.y - y), -maxStep, maxStep);
      x = found.x;
      y = found.y;
      if (!lost && found.area >= area * .55 && found.area <= area * 1.65 && found.strength >= 3) {
        recent = foregroundColors(colors, chromas, labels, found, width);
      }
      area = .7 * area + .3 * found.area;
      previous = found;
      lastMask = primaryMask.slice();
      lastForeground = mask === primaryMask ? lastMask : mask.slice();
      lost = 0;
      return mask;
    }
    return {initial, track};
  }

  const api = {createTracker};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SubjectTracker = api;
})(typeof globalThis === 'object' ? globalThis : this);
