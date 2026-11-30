// Geometry, colour and rasterisation are shared by the canvas preview and the film encoder.
(function (root) {
  'use strict';
  const grading = typeof module === 'object' && module.exports ? require('./grading.js') : root.BoxGrade;
  const samplerGradeCache = Symbol('samplerGradeCache');
  const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(x, max));
  const smooth = x => { const t = clamp(x); return t * t * (3 - 2 * t); };
  const packed = (r, g, b) => (255 << 24 | Math.round(b) << 16 | Math.round(g) << 8 | Math.round(r)) >>> 0;
  const stops = [
    [0, 34, 27, 77], [12, 89, 78, 159], [24, 99, 143, 192], [36, 107, 207, 193],
    [48, 172, 226, 158], [60, 234, 220, 152], [70, 232, 180, 155],
    [82, 220, 150, 183], [92, 224, 190, 210], [99, 243, 232, 237]
  ];
  function makeRamp(stops) {
    return Array.from({length: 100}, (_, level) => {
      const right = Math.max(1, stops.findIndex(stop => stop[0] >= level));
      const a = stops[right - 1], b = stops[right];
      const t = (level - a[0]) / (b[0] - a[0]);
      return packed(...[1, 2, 3].map(c => a[c] + t * (b[c] - a[c])));
    });
  }
  const referenceTones = makeRamp(stops);
  const customPositions = [0, 25, 50, 75, 99];
  const shapeIds = new Map([['circle', 1], ['diamond', 2], ['hexagon', 3]]);
  function colorKey(colors) {
    if (!Array.isArray(colors) || colors.length < 1 || colors.length > 12) {
      throw new RangeError('A palette needs between 1 and 12 colours.');
    }
    for (const color of colors) {
      if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
        throw new RangeError('Each colour must be in #RRGGBB format.');
      }
    }
    return colors.join(',');
  }
  function makeCustomRamp(colors) {
    const points = colors.map((color, i) => {
      const rgb = Number.parseInt(color.slice(1), 16);
      const position = colors.length === 5 ? customPositions[i] : i * 99 / Math.max(1, colors.length - 1);
      return [position, rgb >> 16, (rgb >> 8) & 255, rgb & 255];
    });
    if (points.length === 1) return Array(100).fill(packed(...points[0].slice(1)));
    return makeRamp(points);
  }
  // Antialiased digit faces, sampled once. Each glyph has the same tabular advance.
  // Aileron digits from Pillow's default face, pre-rasterised at 22 × 32 (two four-bit samples per byte).
  const digits = Uint8Array.from(atob([
    'AAAAOL7/64MAAAAAABnv/////pEAAAAC3//+zO///SAAAB3//WERFt//0QAAn//SAAAALf/5AAP//jAAAAAD7/8wCf/5AAAAAACf/5Ad',
    '//MAAAAAAE//0U//0AAAAAAADf/0f/+QAAAAAAAK//ev/3AAAAAAAAf/+s//UAAAAAAABf/83/9AAAAAAAAE//3v/0AAAAAAAAT//v/+',
    'MAAAAAAAA+////4wAAAAAAAD7////jAAAAAAAAPv/+//QAAAAAAABP/+3/9AAAAAAAAE//3P/1AAAAAAAAX//K//cAAAAAAAB//6f/+Q',
    'AAAAAAAK//dP/9AAAAAAAA3/9B3/8wAAAAAAP//RCf/5AAAAAACf/5AD//4wAAAAA+//MACf/9IAAAAt//kAAB3//WERFt//0QAAAt//',
    '/szv//0gAAAAGe/////+kQAAAAAAOL7/64MAAAAAAAAAAAAAAAAAAAAAAAAAAoz/+wAAAAAAAAF9///7AAAAAAAAXf////sAAAAAADv/',
    '////+wAAAAAp////e//7AAAAAK///6MK//sAAAAAr/+0AAr/+wAAAACv1gAACv/7AAAAAJgQAAAK//sAAAAAEAAAAAr/+wAAAAAAAAAA',
    'Cv/7AAAAAAAAAAAK//sAAAAAAAAAAAr/+wAAAAAAAAAACv/7AAAAAAAAAAAK//sAAAAAAAAAAAr/+wAAAAAAAAAACv/7AAAAAAAAAAAK',
    '//sAAAAAAAAAAAr/+wAAAAAAAAAACv/7AAAAAAAAAAAK//sAAAAAAAAAAAr/+wAAAAAAAAAACv/7AAAAAAAAAAAK//sAAAAAAAAAAAr/',
    '+wAAAAAAAAAACv/7AAAAAAAAAAAK//sAAAAAAAAAAAr/+wAAAAAAAAAACv/7AAAAAAAAAAAK//sAAAAAAAAAAAr/+wAAAAAAAAAAAAAA',
    'AAAAAAAnre/slQAAAAAAGN//////xAAAAALP///d////YAAAHP/8YhEn7//0AACf/6EAAAAt//wQA//9EAAAAAT//0AI//cAAAAAAM//',
    'gAz/8gAAAAAAj/+gLf/AAAAAAAB//7BP/6AAAAAAAH//oBIiEAAAAAAAr/+AAAAAAAAAAAHv/0AAAAAAAAAACP/8EAAAAAAAAABP//UA',
    'AAAAAAAAAt//kAAAAAAAAAAb//wQAAAAAAAAAK//0gAAAAAAAAAK//5AAAAAAAAAAJ//9QAAAAAAAAAJ//5QAAAAAAAAAJ//9QAAAAAA',
    'AAAJ//5QAAAAAAAAAJ//9QAAAAAAAAAJ//5QAAAAAAAAAJ//5AAAAAAAAAAI//5AAAAAAAAAAI//5AAAAAAAAAAI//5QEREREREREI//',
    '/s3d3d3d3d2Q/////////////7D/////////////sAAAAAAAAAAAAAAAAAAABIze7shAAAAAAAO//////+ogAAAAbv//3N///9MAAAX/',
    '/6MREp///BAALf/2AAAABv//cAB//4AAAAAAn//AAc/9EAAAAABP/9IC//oAAAAAAB//4wX/+AAAAAAAL//SAUNBAAAAAABP/8AAAAAA',
    'AAAAAI//cAAAAAAAAAAD7/0QAAAAAAAAAE3/4wAAAAAAATRa//swAAAAAAAE7///gAAAAAAAAAX////7QAAAAAAAA7zO///2AAAAAAAA',
    'ABNt//9QAAAAAAAAAAG//9EAAAAAAAAAAC7/9QAAAAAAAAAACf/5RmYgAAAAAAAH//t//1AAAAAAAAb/+1/vgAAAAAAAB//5Lv/QAAAA',
    'AAAL//YK//cAAAAAAF//4gT//2AAAAAE7/9wAJ//+1ERE57/+gAACv///tzf//+AAAAAff//////tAAAAAABac7+24QAAAAAAAAAAAAA',
    'AAAAAAAAAAAAAAb//zAAAAAAAAAALv//MAAAAAAAAADP//8wAAAAAAAACP///zAAAAAAAABP////MAAAAAAAAd/97/8wAAAAAAAJ/+Xf',
    '/zAAAAAAAF//ge//MAAAAAAC7/0S7/8wAAAAAAv/9ALv/zAAAAAAf/+AAu//MAAAAAPv+wAC7/8wAAAAHP/jAALv/zAAAACf/2AAAu//',
    'MAAABf/6AAAC7/8wAAAd/9EAAALv/zAAAK//QAAAAu//MAAG//gAAAAC7/8wAD7/wAAAAALv/yAAv/4wEAABAu//MBD//+7u7u7u///u',
    '7v//////////////3d3d3d3d3v//7d0iIiIiIiIk7/9CIgAAAAAAAALv/yAAAAAAAAAAAu//MAAAAAAAAAAC7/8wAAAAAAAAAALv/zAA',
    'AAAAAAAAAu//MAAAAAAAAAAC7/8wAAAAAAAAAALv/zAAAAAAAAAAAAAAAAAAX///////////cABv//////////9wAI//3d3d3d3d3WAA',
    'r/0RERERERERAAC/+wAAAAAAAAAAAd/5AAAAAAAAAAAB//cAAAAAAAAAAAP/9QAAAAAAAAAABf/zAAAAAAAAAAAG/+IAAAAAAAAAAAj/',
    '0QFHmZdCAAAACv+wbP////2SAAAL/5b///////5QABz/3v6mRXz///UALf//swAAAF7//iA+//oAAAAABO//oF//0QAAAAAAj//iSqpQ',
    'AAAAAAAu//YAAAAAAAAAAAv/+QAAAAAAAAAACf/6AAAAAAAAAAAI//siMgAAAAAAAAn/+s7tIAAAAAAACv/5v/9gAAAAAAAd//Z//7AA',
    'AAAAAE//4j7/9QAAAAABz/+ACv/+QAAAABv//RAC7//5MhEn3//jAAA9///+3f///DAAAAKu//////2BAAAAAAN73v7aYgAAAAAAAAAA',
    'AAAAAAAAAAAABIzv7JQAAAAAAAKu/////7IAAAAATf/+zO///jAAAAPv/WERFt//4gAAHf+xAAAAHP/5AACf/iAAAAAD//4gAv/3AAAA',
    'AACv/2AI/+EAAAAAAG//kBz/sAAAAAAAFlZAT/9wAAAAAAAAAABv/1ACery5YQAAAJ//QI7////+gQAAv/8n//7v///7EADf/W77UhJa',
    '//+xAO/+33AAAABv//gA///4AAAAAAf//iD//9AAAAAAAd//cP//gAAAAAAAj/+w7/9AAAAAAABP/9Df/zAAAAAAAD//8M/+IAAAAAAA',
    'Lv/wr/4wAAAAAAA+/+B//0AAAAAAAE//wE//cAAAAAAAf/+QHf/QAAAAAADP/1AI//cAAAAAB//8EAHv/2AAAABv//QAAF//+TEROv//',
    'cAAAB////c3///cAAAAAXP/////8UAAAAAABat7+2VAAAAAAAAAAAAAAAAAAALu7u7u7u7u7u7u7////////////////////////////',
    '+iIiIiIiIiIzPf/jAAAAAAAAAABv/5AAAAAAAAAAAu/+IAAAAAAAAAAI//gAAAAAAAAAAC7/0gAAAAAAAAAAn/9wAAAAAAAAAAPv/RAA',
    'AAAAAAAACv/2AAAAAAAAAABP/8EAAAAAAAAAAL//UAAAAAAAAAAF//sAAAAAAAAAAA3/9AAAAAAAAAAAb/+gAAAAAAAAAAHf/jAAAAAA',
    'AAAACP/5AAAAAAAAAAAu/+IAAAAAAAAAAJ//gAAAAAAAAAAD7/0QAAAAAAAAAAr/9wAAAAAAAAAAT//RAAAAAAAAAAC//1AAAAAAAAAA',
    'Bf/8AAAAAAAAAAAM//UAAAAAAAAAAG//sAAAAAAAAAAB3/9AAAAAAAAAAAf/+gAAAAAAAAAALv/yAAAAAAAAAABbq3AAAAAAAAAAAAAA',
    'AAAAAAAAAAAAAABZzu7shAAAAAAATP//////tAAAAAf///7M7///cAAAb//8UREVz//1AAHv/6EAAAAa//0QBv/9EAAAAAHf/1AJ//kA',
    'AAAAAJ//kAv/9wAAAAAAf/+wC//3AAAAAAB//7AI//kAAAAAAJ//kAT//RAAAAAB3/9AAK//kAAAAAn/+wAAHP/6MAADr//SAAABnv/9',
    'u9//+yAAAAAZ//////5wAAAABd///////+kQAACP//tkI0fP/8IAB//+UAAAAAj//SA+//UAAAAAAI//oJ//oAAAAAAAHf/03/9QAAAA',
    'AAAJ//j//0AAAAAAAAf/+///MAAAAAAABv/73/9QAAAAAAAI//q//4AAAAAAAAz/92//4gAAAAAAX//jHf/8IAAAAATv/5AE///oMRET',
    'nv/8EABe///9zO///7IAAAKe///////GAAAAAAJq3v7shRAAAAAAAAAAAAAAAAAAAAABWd7+2mEAAAAAAFz//////FAAAAAI///9zf//',
    '9wAAAI//+TEROf//UAAF//9QAAAAX//hAB3/9gAAAAAH//gAX//AAAAAAADP/RCv/2AAAAAAAH//QN//QAAAAAAAT/9w7/4wAAAAAAA+',
    '/6D//jAAAAAAAD7/wO//MAAAAAAAP//Q3/9QAAAAAABf/+Cv/5AAAAAAAJ//8F//4gAAAAAC7//wHf/6AAAAABv//+AF//+iAAADv73/',
    '4ACP//6od679Tv/QAAf//////+Qv/7AAADrf///qME//kAAAABRnZSAAX/9gAAAAAAAAAACP/kB6qjAAAAAAAL/8AJ//cAAAAAAC7/gA',
    'X/+wAAAAAAj/8gAu//QAAAAALv+QAAj//SAAAALP/RAAAd//1hERbf/jAAAAPf//7M7//UAAAAACr/////6iAAAAAAAEnO/shAAAAAAA',
    'AAAAAAAAAAAAAA=='
  ].join('')), c => c.charCodeAt(0));
  const glyphCache = new Map();
  function glyph(number, height) {
    const key = height * 100 + number;
    if (glyphCache.has(key)) return glyphCache.get(key);
    const width = Math.max(1, Math.round(height * 1.5));
    const pair = [Math.floor(number / 10), number % 10];
    const xs = [], ys = [], alphas = [];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let ink = 0;
      for (const dy of [.25, .75]) for (const dx of [.25, .75]) {
        const gy = Math.min(31, Math.floor((y + dy) * 32 / height));
        const gx = Math.floor((x + dx) * 48 / width);
        const digit = gx < 22 ? 0 : gx >= 26 ? 1 : -1;
        if (digit < 0) continue;
        const pos = (pair[digit] * 32 + gy) * 22 + (gx - 26 * digit);
        ink += (digits[pos >> 1] >> (pos % 2 ? 0 : 4)) & 15;
      }
      if (ink) { xs.push(x); ys.push(y); alphas.push(ink / 60); }
    }
    const result = {width, xs:Uint32Array.from(xs), ys:Uint32Array.from(ys), alphas};
    if (glyphCache.size >= 5000) glyphCache.clear();
    glyphCache.set(key, result);
    return result;
  }
  // At small pitches the regular font's counters and thin stems disappear.
  // Two hand-hinted 3 × 5 figures and a one-column gutter fit a 7 × 5 label.
  const compactDigits = [
    0b111_101_101_101_111, 0b010_110_010_010_111, 0b111_001_111_100_111,
    0b111_001_111_001_111, 0b101_101_111_001_001, 0b111_100_111_001_111,
    0b111_100_111_101_111, 0b111_001_010_010_010, 0b111_101_111_101_111,
    0b111_101_111_001_111
  ];
  const compactCache = new Map();
  function compactGlyph(number, width, height) {
    const key = (height * 8 + width) * 100 + number;
    if (compactCache.has(key)) return compactCache.get(key);
    const pair = [compactDigits[Math.floor(number / 10)], compactDigits[number % 10]];
    const face = {width, xs:[], ys:[], alphas:[]};
    // Area-sample the fitted bitmap so both digits contribute even below 7 px.
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const l = x * 7 / width, r = (x + 1) * 7 / width;
      const t = y * 5 / height, b = (y + 1) * 5 / height;
      let ink = 0;
      for (let gy = Math.floor(t); gy < b; gy++) for (let gx = Math.floor(l); gx < r; gx++) {
        if (gx === 3 || !(pair[gx < 3 ? 0 : 1] & (1 << (14 - 3 * gy - gx % 4)))) continue;
        ink += (Math.min(r, gx + 1) - Math.max(l, gx)) * (Math.min(b, gy + 1) - Math.max(t, gy));
      }
      if (ink) { face.xs.push(x); face.ys.push(y); face.alphas.push(ink / ((r - l) * (b - t))); }
    }
    compactCache.set(key, face);
    return face;
  }
  function blend(a, b, t) {
    if (t >= .998) return b;
    const ar = a & 255, ag = a >>> 8 & 255, ab = a >>> 16 & 255;
    return packed(ar + ((b & 255) - ar) * t, ag + ((b >>> 8 & 255) - ag) * t, ab + ((b >>> 16 & 255) - ab) * t);
  }

  // Integrate four horizontal chords per pixel row. Interior spans can then be
  // filled in bulk; only the perimeter and the printed glyph need mask lookups.
  function buildMask(shape, span, cx, cy) {
    const rx = span / 2, ry = shape === 'hexagon' ? rx * Math.sqrt(3) / 2 : rx;
    const left = Math.floor(cx - rx), top = Math.floor(cy - ry);
    const w = Math.ceil(cx + rx) - left, h = Math.ceil(cy + ry) - top;
    const rows = new Int32Array(4 * h), coverage = new Uint8Array(w * h);
    const halfWidths = new Float64Array(4);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(y + top, cy - ry), y1 = Math.min(y + top + 1, cy + ry);
      const dy = y1 - y0;
      let widest = 0, narrowest = rx;
      for (let s = 0; s < 4; s++) {
        const v = Math.abs(y0 + (s + .5) * dy / 4 - cy) / ry;
        const half = shape === 'circle' ? rx * Math.sqrt(Math.max(0, 1 - v * v))
                   : rx * (1 - v * (shape === 'diamond' ? 1 : .5));
        halfWidths[s] = half;
        widest = Math.max(widest, half);
        narrowest = Math.min(narrowest, half);
      }
      const center = cx - left;
      const begin = Math.max(0, Math.floor(center - widest)), end = Math.min(w, Math.ceil(center + widest));
      let fullBegin = Math.ceil(center - narrowest), fullEnd = Math.floor(center + narrowest);
      if (dy < 1 || fullBegin > fullEnd) fullBegin = fullEnd = clamp(Math.floor(center), begin, end);
      const i = 4 * y;
      rows[i] = begin; rows[i+1] = fullBegin; rows[i+2] = fullEnd; rows[i+3] = end;
      coverage.fill(255, y*w + fullBegin, y*w + fullEnd);
      function edgeCoverage(x) {
        let area = 0;
        for (const half of halfWidths) {
          area += Math.max(0, Math.min(x+1, center+half) - Math.max(x, center-half));
        }
        return Math.round(255 * area * dy / 4);
      }
      for (let x=begin; x<fullBegin; x++) coverage[y*w+x]=edgeCoverage(x);
      for (let x=fullEnd; x<end; x++) coverage[y*w+x]=edgeCoverage(x);
    }
    return {left, top, w, h, rows, coverage};
  }

  function paintMask(pixels, width, height, mask, left, top, color, alpha) {
    const minX = Math.max(0, -left), maxX = Math.min(mask.w, width-left);
    for (let y = Math.max(0, -top); y < Math.min(mask.h, height-top); y++) {
      const i = 4*y, dst = (top+y)*width+left, src = y*mask.w;
      const begin = Math.max(minX,mask.rows[i]), end = Math.min(maxX,mask.rows[i+3]);
      if (begin>=end) continue;
      const fullBegin = clamp(mask.rows[i+1], begin, end), fullEnd = clamp(mask.rows[i+2], begin, end);
      for (let x=begin; x<fullBegin; x++) pixels[dst+x] = blend(pixels[dst+x],color,alpha*mask.coverage[src+x]/255);
      if (alpha>.995) pixels.fill(color,dst+fullBegin,dst+fullEnd);
      else for (let x=fullBegin; x<fullEnd; x++) pixels[dst+x] = blend(pixels[dst+x],color,alpha);
      for (let x=fullEnd; x<end; x++) pixels[dst+x] = blend(pixels[dst+x],color,alpha*mask.coverage[src+x]/255);
    }
  }

  function createModel() {
    let customKey = null, customTones;
    const gradeScratch = {};
    let classicBackground, previousTime = NaN, signature = '', states = new Map(), history = false, delta = 0;
    const masks = new Map();
    let maskBytes = 0, transitionPixels = new Uint32Array(0);
    function cachedMask(shape, shapeId, span, xPhase, yPhase) {
      const key = ((span * 8 + xPhase) * 8 + yPhase) * 4 + shapeId;
      let mask = masks.get(key);
      if (mask) return mask;
      mask = buildMask(shape, span/8, xPhase/8, yPhase/8);
      const bytes = mask.coverage.byteLength + mask.rows.byteLength;
      const budget = 4 * 1024 * 1024;
      if (bytes <= budget) {
        while (masks.size >= 1024 || maskBytes + bytes > budget) {
          const [oldKey, old] = masks.entries().next().value;
          maskBytes -= old.coverage.byteLength + old.rows.byteLength;
          masks.delete(oldKey);
        }
        masks.set(key, mask);
        maskBytes += bytes;
      }
      return mask;
    }
    function reset() { previousTime = NaN; signature = ''; states.clear(); }
    function paint(pixels, width, height, samples, columns, rows, opts, sharedGradeCache) {
      const classic = opts.variant === 'classic';
      const alwaysNumber = opts.numberMode === 'always';
      const shapeId = shapeIds.get(opts.shape);
      const palette = opts.palette || (classic ? 'source' : 'reference');
      const useSource = palette === 'source';
      const custom = palette === 'custom';
      const shadowCleanup = Number.isFinite(opts.shadowCleanup) ? clamp(Math.round(opts.shadowCleanup), 0, 100) : 50;
      // At 50 the published shadow ramp runs from signal 14 to 22 (out of 255).
      const shadowScale = shadowCleanup / 50;
      const shadowFloor = (14 / 255) * shadowScale;
      const shadowFeather = (8 / 255) * shadowScale;
      if (palette === 'custom') {
        const key = colorKey(opts.colors);
        if (key !== customKey) { customTones = makeCustomRamp(opts.colors); customKey = key; }
      }
      const tones = palette === 'custom' ? customTones : referenceTones;
      const curve = opts.grade && grading.transform(opts.grade);
      const gradeKey = curve?.key || '';
      if (gradeKey) {
        const cache = sharedGradeCache || gradeScratch;
        // Canvas snapshots can be shared between the two tape decks. The
        // streaming encoder, by contrast, refills its source buffer every frame.
        if (!sharedGradeCache || cache.source !== samples || cache.key !== gradeKey) {
          if (cache.rgba?.length !== samples.length) cache.rgba = new Uint8Array(samples.length);
          curve.applyTo(samples, cache.rgba);
          if (sharedGradeCache) { cache.source = samples; cache.key = gradeKey; }
        }
        samples = cache.rgba;
      }
      const time = Number(opts.time) || 0;
      const stamp = [width, height, columns, rows, opts.variant, opts.lumaKey, useSource, gradeKey].join('/');
      history = !opts.reset && signature === stamp && time >= previousTime && time - previousTime < .35;
      if (!history) states.clear();
      delta = history ? Math.min(1, (time - previousTime) / .033) : 1;
      previousTime = time; signature = stamp;
      const stepX = width / columns, stepY = height / rows, unit = Math.min(stepX, stepY);
      const bg = classic ? packed(9, 12, 24) : packed(2, 2, 4);
      if (classic) {
        if (!classicBackground || classicBackground.w !== width || classicBackground.h !== height) {
          const base = new Uint32Array(width * height);
          const horizontal = Array.from({length: width}, (_,x) => Math.exp(-(((x / width - .48) / .58) ** 2)));
          for (let y=0;y<height;y++) {
            const vertical = Math.exp(-(((y / height - .48) / .76) ** 2));
            for (let x=0;x<width;x++) {
              const light=horizontal[x]*vertical;
              base[y*width+x]=packed(5+5*light,7+5*light,16+9*light);
            }
          }
          classicBackground={w:width,h:height,base};
        }
        pixels.set(classicBackground.base);
      } else pixels.fill(bg);
      const levels = [null];
      const stats = {single: 0, double: 0, quad: 0};
      let size = columns * rows;
      const leaf = {w: columns, h: rows, channels: new Float32Array(size * 4), lo: new Float32Array(size), hi: new Float32Array(size), least: new Float32Array(size)};
      levels[0] = leaf;
      for (let i = 0; i < size; i++) {
        const j = i * 4, r = samples[j], g = samples[j+1], b = samples[j+2];
        const luma = (.2126*r + .7152*g + .0722*b) / 255;
        const level = classic ? luma : clamp((luma - .035) / .82) ** .83;
        let area = samples[j+3] / 255;
        if (classic && opts.lumaKey != null) area *= smooth((luma - opts.lumaKey) / .18);
        if (!classic) area *= smooth(level / .22);
        leaf.channels[j] = r; leaf.channels[j+1] = g; leaf.channels[j+2] = b; leaf.channels[j+3] = level;
        leaf.lo[i] = leaf.hi[i] = level; leaf.least[i] = area;
      }
      if (!classic) for (let depth = 1; depth <= 2; depth++) {
        const child = levels[depth-1], w = Math.ceil(child.w/2), h = Math.ceil(child.h/2);
        const level = {w, h, channels: new Float32Array(w*h*4), lo: new Float32Array(w*h), hi: new Float32Array(w*h), least: new Float32Array(w*h), mix: new Float32Array(w*h)};
        for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
          const pos=y*w+x, dest=pos*4;
          if (x*2+1>=child.w || y*2+1>=child.h) continue;
          const first = 2*y*child.w+2*x;
          const ids = [first,first+1,first+child.w,first+child.w+1];
          let low=1, high=0, cover=1, chroma=0;
          for (const i of ids) {
            low=Math.min(low,child.lo[i]); high=Math.max(high,child.hi[i]); cover=Math.min(cover,child.least[i]);
            for (let c=0;c<4;c++) level.channels[dest+c] += child.channels[i*4+c] / 4;
          }
          if (useSource) for (const i of ids) for (let c=0;c<3;c++)
            chroma = Math.max(chroma, Math.abs(child.channels[i*4+c] - level.channels[dest+c]) / 255);
          level.lo[pos]=low; level.hi[pos]=high; level.least[pos]=cover;
          const key = depth===1 ? pos : -pos-1;
          const prev = states.get(key);
          const band = depth===1 ? .27 : .175;
          const threshold = band + (prev && prev.merged ? .022 : 0);
          const merged = cover > .69 && high-low < threshold && chroma < threshold;
          const target = Number(merged), prior = prev ? prev.mix : target;
          const mix = prior + clamp(target-prior, -delta, delta);
          level.mix[pos]=mix; states.set(key,{mix, merged});
        }
        levels.push(level);
      }
      function tile(x,y,depth,alpha) {
        const level=levels[depth];
        if (x>=level.w || y>=level.h || alpha<.01) return;
        const i=y*level.w+x, mix=depth?level.mix[i]:1;
        if (depth && mix<.995) {
          for (let dy=0;dy<2;dy++) for (let dx=0;dx<2;dx++) tile(x*2+dx,y*2+dy,depth-1,alpha);
        }
        if (mix===0) return;
        // A dissolving parent covers the four children, including their central seams.
        if (!shapeId || !depth || mix >= .995 || mix <= .005) {
          drawCell(x,y,depth,alpha*mix,1);
          return;
        }
        // A circle, diamond or hexagon leaves some children outside its contour.
        // Crossfade the two complete footprints, including gaps and printed numbers.
        const n=1<<depth, x0=Math.round(x*n*stepX), y0=Math.round(y*n*stepY);
        const x1=Math.min(width,Math.round((x+1)*n*stepX)), y1=Math.min(height,Math.round((y+1)*n*stepY));
        const regionW=x1-x0, count=regionW*(y1-y0);
        if (transitionPixels.length<count) transitionPixels=new Uint32Array(count);
        for (let yy=y0;yy<y1;yy++) {
          const start=yy*width+x0, end=start+regionW, target=(yy-y0)*regionW;
          for (let k=start;k<end;k++) transitionPixels[target+k-start]=pixels[k];
          pixels.fill(bg,start,end);
        }
        drawCell(x,y,depth,alpha,mix);
        for (let yy=y0;yy<y1;yy++) {
          const start=yy*width+x0, end=start+regionW, target=(yy-y0)*regionW;
          for (let k=start;k<end;k++) pixels[k]=blend(transitionPixels[target+k-start],pixels[k],mix);
        }
      }
      function drawCell(x,y,depth,alpha,groupMix) {
        const level=levels[depth], i=y*level.w+x, j=i*4, n=1<<depth;
        const cover=level.least[i];
        const span = unit*n*(classic ? .936 : .884)*Math.sqrt(cover);
        if (shadowCleanup || custom) {
          const r=level.channels[j], g=level.channels[j+1], b=level.channels[j+2];
          // Keep saturated details such as blue strokes even at low luminance.
          const signal=Math.max(.2126*r+.7152*g+.0722*b, .32*Math.max(r,g,b))/255;
          // Near-black video backgrounds can leave a trace of coverage in every
          // cell. Fade the ink before drawing either the shape or its number.
          // In Fixed cells, lumaKey independently controls the cell's footprint.
          if (shadowCleanup) alpha*=smooth((signal - shadowFloor) / shadowFeather);
          if (custom) alpha*=Math.min(smooth(cover/.62), smooth(signal/.22));
        }
        if (alpha<.005 || span<.45) return;
        if (alpha*groupMix>.5) stats[depth===2?'quad':depth===1?'double':'single']++;
        const cx=(x+.5)*n*stepX, cy=(y+.5)*n*stepY;
        const left=cx-span/2, right=cx+span/2, top=cy-span/2, bottom=cy+span/2;
        const softEdge=custom && cover<.75;
        const x0=clamp(softEdge?Math.floor(left):Math.round(left),0,width);
        const x1=clamp(softEdge?Math.ceil(right):Math.round(right),0,width);
        const y0=clamp(softEdge?Math.floor(top):Math.round(top),0,height);
        const y1=clamp(softEdge?Math.ceil(bottom):Math.round(bottom),0,height);
        const number=Math.min(99,Math.max(0,Math.round(100*level.channels[j+3])));
        const color=useSource ? packed(level.channels[j],level.channels[j+1],level.channels[j+2]) : tones[number];
        let mask, maskLeft, maskTop;
        if (shapeId) {
          // Cache equivalent positions on a one-eighth pixel grid.
          const sx=Math.round(cx*8), sy=Math.round(cy*8);
          mask=cachedMask(opts.shape,shapeId,Math.round(span*8),sx%8,sy%8);
          maskLeft=Math.floor(sx/8)+mask.left; maskTop=Math.floor(sy/8)+mask.top;
          paintMask(pixels,width,height,mask,maskLeft,maskTop,color,alpha);
        } else for (let yy=y0; yy<y1; yy++) {
          const start=yy*width+x0, end=yy*width+x1;
          if (softEdge) {
            // Use the portion of each pixel inside the box, especially on subcell fringes.
            const rowAlpha=alpha*(Math.min(yy+1,bottom)-Math.max(yy,top));
            for (let xx=x0;xx<x1;xx++) {
              const weight=rowAlpha*(Math.min(xx+1,right)-Math.max(xx,left));
              const k=yy*width+xx;
              pixels[k]=blend(pixels[k],color,weight);
            }
          } else if (alpha>.995) pixels.fill(color,start,end);
          else for (let k=start;k<end;k++) pixels[k]=blend(pixels[k],color,alpha);
        }
        if (opts.numberMode === 'off') return;
        const fade=alwaysNumber ? cover : classic ? smooth((Math.sqrt(cover)-.72)/.16) : smooth((Math.sqrt(cover)-.47)/.3);
        let gh=Math.round(span*(classic ? .34 : .31));
        let smallFace;
        if (alwaysNumber && gh<5) {
          if (x1===x0 || y1===y0) return;
          const fit=shapeId===2 ? .66 : shapeId ? .8 : .9;
          const gw=Math.min(7,x1-x0,Math.max(1,Math.round(span*fit)));
          gh=Math.min(5,y1-y0,Math.max(1,Math.round(gw*5/7)));
          smallFace=compactGlyph(number,gw,gh);
        } else if (gh<3 || (!alwaysNumber && fade*alpha<.04)) return;
        const ty=Math.round(cy-gh/2);
        const brightness=.2126*(color&255)+.7152*(color>>>8&255)+.0722*(color>>>16&255);
        const ink = (classic || alwaysNumber) && brightness<128 ? packed(241,239,245) : packed(31,23,43);
        function print(label, weight) {
          if (weight<.01) return;
          const face=smallFace || glyph(label,gh), tx=Math.round(cx-face.width/2);
          for (let p=0;p<face.alphas.length;p++) {
            const xx=tx+face.xs[p], yy=ty+face.ys[p];
            if (xx<x0 || xx>=x1 || yy<y0 || yy>=y1) continue;
            const k=yy*width+xx;
            let opacity=face.alphas[p]*fade*alpha*weight*(classic ? .98 : .82);
            if (mask) {
              const mx=xx-maskLeft, my=yy-maskTop;
              if (mx<0 || mx>=mask.w || my<0 || my>=mask.h) continue;
              opacity *= mask.coverage[my*mask.w+mx]/255;
            } else if (alwaysNumber && softEdge) {
              opacity *= (Math.min(xx+1,right)-Math.max(xx,left)) * (Math.min(yy+1,bottom)-Math.max(yy,top));
            }
            pixels[k]=blend(pixels[k],ink,opacity);
          }
        }
        if (classic && !alwaysNumber) {
          const value=Math.min(99,level.channels[j+3]*100), low=Math.floor(value);
          const frac=smooth((value-low-.34)/.32);
          print(low,1-frac); print(Math.min(99,low+1),frac);
        } else print(number,1);
      }
      if (classic) {
        for (let y=0;y<rows;y++) for (let x=0;x<columns;x++) drawCell(x,y,0,1,1);
      } else {
        const top=levels[2];
        for (let y=0;y<top.h;y++) for (let x=0;x<top.w;x++) tile(x,y,2,1);
      }
      return stats;
    }
    return {paint, reset};
  }
  function createSampler() {
    const sampling=document.createElement('canvas');
    const sampler=sampling.getContext('2d',{willReadFrequently:true});
    const gradeCache = {};
    return function sample(source,w,h,spacing) {
      const pitch=Math.max(2,spacing||24);
      const cols=Math.ceil(w/pitch),rows=Math.ceil(h/pitch);
      if (sampling.width!==cols || sampling.height!==rows) { sampling.width=cols; sampling.height=rows; }
      sampler.clearRect(0,0,cols,rows);
      sampler.imageSmoothingEnabled=true; sampler.imageSmoothingQuality='high';
      sampler.drawImage(source,0,0,cols,rows);
      return {rgba:sampler.getImageData(0,0,cols,rows).data,cols,rows,[samplerGradeCache]:gradeCache};
    };
  }
  function createRenderer() {
    const model=createModel();
    let sample, out, pixels;
    function drawSamples(ctx,frame,opts) {
      const {rgba,cols,rows}=frame;
      const w=ctx.canvas.width,h=ctx.canvas.height;
      if (!out || out.width!==w || out.height!==h) { out=ctx.createImageData(w,h); pixels=new Uint32Array(out.data.buffer); }
      const stats=model.paint(pixels,w,h,rgba,cols,rows,opts,frame[samplerGradeCache]);
      ctx.putImageData(out,0,0);
      return stats;
    }
    function draw(ctx,source,opts) {
      sample ??= createSampler();
      return drawSamples(ctx,sample(source,ctx.canvas.width,ctx.canvas.height,opts.pitch),opts);
    }
    return {draw,drawSamples,reset:model.reset};
  }
  function createSubjectCompositor() {
    const makeCanvas = () => document.createElement('canvas').getContext('2d');
    const matte = makeCanvas(), cutout = makeCanvas(), clipped = makeCanvas();
    let currentMask;
    function size(context, width, height) {
      if (context.canvas.width !== width || context.canvas.height !== height) {
        context.canvas.width = width;
        context.canvas.height = height;
      }
    }
    function prepare(mask) {
      if (mask === currentMask) return;
      size(matte, mask.width, mask.height);
      const image = matte.createImageData(mask.width, mask.height);
      for (let i = 0; i < mask.alpha.length; i++) image.data[i * 4 + 3] = mask.alpha[i];
      matte.putImageData(image, 0, 0);
      currentMask = mask;
    }
    function maskSource(source, mask) {
      prepare(mask);
      size(cutout, mask.width, mask.height);
      cutout.clearRect(0, 0, mask.width, mask.height);
      cutout.drawImage(source, 0, 0, mask.width, mask.height);
      cutout.globalCompositeOperation = 'destination-in';
      cutout.drawImage(matte.canvas, 0, 0);
      cutout.globalCompositeOperation = 'source-over';
      return cutout.canvas;
    }
    function draw(ctx, source, effect, mask, opacity, background) {
      const {width, height} = ctx.canvas;
      ctx.clearRect(0, 0, width, height);
      const keep = background === 'keep';
      if (keep) ctx.drawImage(source, 0, 0, width, height);
      if (!mask || (keep && !effect)) return;
      prepare(mask);
      size(clipped, width, height);
      clipped.clearRect(0, 0, width, height);
      if (!keep && opacity < 1) clipped.drawImage(source, 0, 0, width, height);
      if (effect) {
        clipped.globalAlpha = keep ? 1 : opacity;
        clipped.drawImage(effect, 0, 0, width, height);
        clipped.globalAlpha = 1;
      }
      clipped.globalCompositeOperation = 'destination-in';
      clipped.drawImage(matte.canvas, 0, 0, width, height);
      clipped.globalCompositeOperation = 'source-over';
      ctx.save();
      ctx.globalAlpha = keep ? opacity : 1;
      ctx.drawImage(clipped.canvas, 0, 0);
      ctx.restore();
    }
    return {maskSource, draw};
  }
  const api={createRenderer,createModel,createSampler,createSubjectCompositor};
  if (typeof module==='object' && module.exports) module.exports=api;
  else root.BoxFilters=api;
})(typeof globalThis==='object'?globalThis:this);
