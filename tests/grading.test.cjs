'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {DEFAULTS, normalize, isNeutral, transform} = require('../grading.js');
const {createModel, createRenderer, createSampler} = require('../filters.js');

test('saved settings are constrained to the same ranges and steps as the controls', () => {
  for (const missing of [undefined, null, {}, {saturation: null, exposure: NaN, green: '12'}]) {
    assert.deepEqual(normalize(missing), DEFAULTS);
    assert(isNeutral(missing));
  }
  assert.deepEqual(normalize({exposure: 1.37, contrast: -120, saturation: 245, red: 0.1, blue: -10.6}),
    {exposure: 1.4, contrast: -75, saturation: 200, red: 0, green: 0, blue: -11});
  assert.equal(transform({red: 0.01}).key, '');
  assert.equal(transform({red: 44}), transform({...DEFAULTS, red: 44}));
});

test('exposure uses stops of linear light and channel contrast pivots through the midtones', () => {
  assert.deepEqual(transform({exposure: 1})(64, 128, 188), [90, 176, 255]);
  assert.deepEqual(transform({exposure: 1, contrast: -75, red: -75})(255, 255, 255), [255, 255, 255]);
  const gray = level => [level, level, level];
  for (const [i, channel] of ['red', 'green', 'blue'].entries()) {
    const grade = transform({[channel]: 75});
    for (const code of [0, 255]) assert.deepEqual(grade(...gray(code)), gray(code));
    for (const code of [50, 205]) {
      const rgb = grade(...gray(code));
      assert(code < 128 ? rgb[i] < code : rgb[i] > code);
      for (let c = 0; c < 3; c++) if (c !== i) assert.equal(rgb[c], code);
    }
  }
  const master = transform({contrast: 70});
  for (const code of [16, 70, 120, 220]) {
    assert.deepEqual(master(...gray(code)), transform({red: 70, green: 70, blue: 70})(...gray(code)));
  }
});

test('alternating tape corrections retain both transforms while switching presets bounds the cache', () => {
  const a = {red:59, saturation:121}, b = {red:-59, saturation:121};
  const left = transform(a), right = transform(b);
  for (let i = 0; i < 4; i++) {
    assert.equal(transform({...DEFAULTS, ...a}), left);
    assert.equal(transform({...DEFAULTS, ...b}), right);
  }
  transform({exposure:-1.5});
  transform({contrast:82});
  assert.notEqual(transform(a), left);
});

test('saturation mixes in linear light, reaches monochrome and keeps grey samples neutral', () => {
  assert.deepEqual(transform({saturation: 0})(255, 0, 0), [127, 127, 127]);
  assert.deepEqual(transform({saturation: 0})(0, 255, 0), [220, 220, 220]);
  assert.deepEqual(transform({saturation: 0})(0, 0, 255), [76, 76, 76]);
  for (const saturation of [0, 53, 100, 165, 200]) {
    const grade = transform({saturation});
    for (let i = 0; i < 256; i++) assert.deepEqual(grade(i, i, i), [i, i, i]);
  }
});

const width = 48, height = 48, cols = 2, rows = 2;
const options = {variant:'merged', palette:'source', shape:'circle', time:0};
function paint(model, rgba, opts) {
  const pixels = new Uint32Array(width * height);
  const stats = model.paint(pixels, width, height, rgba, cols, rows, opts);
  return {pixels, stats};
}

test('tone and alpha reach both filter models before cell formation and tape mapping', () => {
  const grade = {exposure:.8, saturation:76, green:29, contrast:12};
  const curve = transform(grade);
  const raw = Uint8Array.of(30,150,210,255, 120,125,190,0, 210,30,50,111, 70,60,180,234);
  const original = raw.slice();
  const graded = new Uint8Array(raw.length);
  curve.applyTo(raw, graded);
  for (let i = 0; i < raw.length; i += 4) {
    assert.deepEqual(Array.from(graded.slice(i, i+4)), [...curve(raw[i],raw[i+1],raw[i+2]), raw[i+3]]);
  }
  for (const variant of ['classic','merged']) for (const palette of ['custom','reference','source']) {
    const opts = {...options, variant, palette, colors:['#3080AE','#E46E42'], lumaKey:.15};
    const before = paint(createModel(), raw, opts);
    assert.deepEqual(before, paint(createModel(), raw, {...opts, grade:DEFAULTS}));
    const actual = paint(createModel(), raw, {...opts, grade});
    assert.deepEqual(actual, paint(createModel(), graded, opts));
    assert.notDeepEqual(actual.pixels, before.pixels);
  }
  assert.deepEqual(raw, original);
});

test('a grade change or bypass on a paused frame immediately updates its merge geometry', () => {
  const model = createModel();
  const raw = Uint8Array.of(45,45,45,255, 210,210,210,255, 210,210,210,255, 45,45,45,255);
  const reference = paint(model, raw, options);
  assert.deepEqual(reference.stats,{single:4,double:0,quad:0});
  const grade = {contrast:-75};
  const graded = paint(model, raw, {...options, grade});
  assert.deepEqual(graded.stats, {single:0,double:1,quad:0});
  assert.deepEqual(paint(model, raw, options), reference);
});

test('streamed frames that refill a single native buffer are graded afresh', () => {
  const model = createModel(), input = new Uint8Array(cols * rows * 4);
  const opts = {...options, variant:'classic', grade:{exposure:1, saturation:41}};
  for (const tone of [100, 182, 23]) {
    input.fill(tone);
    for (let i = 3; i < input.length; i += 4) input[i] = 255;
    const result = paint(model, input, opts);
    assert.deepEqual(result, paint(createModel(), input, opts));
  }
});

test('canvas rendering and side-by-side tapes use the same corrected snapshot as the encoder', t => {
  let rgba;
  const samplingContext = {
    clearRect() {}, drawImage(source) { rgba = source; },
    getImageData() { return {data:rgba.slice()}; }
  };
  const originalDocument = globalThis.document;
  globalThis.document = {createElement: () => ({getContext: () => samplingContext})};
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  const ctx = {
    canvas:{width, height},
    createImageData: () => ({width,height,data:new Uint8ClampedArray(width*height*4)}),
    putImageData(image) { this.pixels = new Uint32Array(image.data.buffer); }
  };
  const left = createRenderer(), right = createRenderer(), sample = createSampler();
  const first = Uint8Array.of(60,130,180,255, 95,173,180,255, 213,43,0,128, 200,173,92,255);
  const second = first.slice().reverse();
  const snapshots = [first, second].map(raw => sample(raw, width, height, 24));
  const opts = {...options, pitch:24, grade:{blue:-30, red:40, saturation:55}, reset:true};
  for (const frame of [snapshots[0], snapshots[1], snapshots[0]]) {
    for (const [deck, palette] of [[left,'source'],[right,'reference']]) {
      const tape = {...opts, palette};
      deck.drawSamples(ctx, frame, tape);
      assert.deepEqual(ctx.pixels, paint(createModel(), frame.rgba, tape).pixels);
    }
  }
  left.draw(ctx, first, opts);
  assert.deepEqual(ctx.pixels, paint(createModel(), first, opts).pixels);

  const palette = {palette:'custom', colors:['#54396E','#F98172','#FFE6AD']};
  const soft = {...opts, ...palette, grade:{red:-60, contrast:-45}};
  const hard = {...opts, ...palette, grade:{red:60, contrast:45}};
  for (const frame of [snapshots[0], snapshots[1], snapshots[0]]) {
    left.drawSamples(ctx, frame, soft);
    const leftPixels = ctx.pixels.slice();
    right.drawSamples(ctx, frame, hard);
    assert.deepEqual(leftPixels, paint(createModel(), frame.rgba, soft).pixels);
    assert.deepEqual(ctx.pixels, paint(createModel(), frame.rgba, hard).pixels);
    assert.notDeepEqual(ctx.pixels, leftPixels);
  }
});
