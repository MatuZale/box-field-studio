// Source-sample colour correction, shared by the inspector, canvas and local encoder.
(function (root) {
  'use strict';
  const DEFAULTS = Object.freeze({exposure: 0, contrast: 0, saturation: 100, red: 0, green: 0, blue: 0});
  const keys = Object.keys(DEFAULTS);
  const minimum = {exposure: -2, contrast: -75, saturation: 0, red: -75, green: -75, blue: -75};
  const maximum = {exposure: 2, contrast: 100, saturation: 200, red: 100, green: 100, blue: 100};
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function normalize(input) {
    const values = {};
    for (const key of keys) {
      const value = input?.[key];
      if (Number.isFinite(value)) {
        const scale = key === 'exposure' ? 10 : 1;
        values[key] = Math.round(clamp(value, minimum[key], maximum[key]) * scale) / scale || 0;
      } else values[key] = DEFAULTS[key];
    }
    return values;
  }
  const neutral = values => keys.every(key => values[key] === DEFAULTS[key]);
  const isNeutral = input => neutral(normalize(input));
  const linear = s => s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
  function srgb(light) {
    if (light >= 1) return 1;
    return light <= .0031308 ? 12.92 * light : 1.055 * light ** (1 / 2.4) - .055;
  }

  // Raise the slope at middle grey while keeping the black and white points fixed.
  function contrastCurve(value, slope) {
    if (value === 0 || value === 1 || slope === 1) return value;
    const a = value ** slope;
    return a / (a + (1 - value) ** slope);
  }

  // 16-bit linear light -> 8-bit sRGB. Fill contiguous spans once using the
  // half-code thresholds so saturated colour mixing needs no per-pixel powers.
  let encoded;
  function encodingTable() {
    if (encoded) return encoded;
    encoded = new Uint8Array(65536);
    let start = 0;
    for (let code = 0; code < 255; code++) {
      const end = Math.ceil(linear((code + .5) / 255) * 65535);
      encoded.fill(code, start, end);
      start = end;
    }
    encoded.fill(255, start);
    return encoded;
  }

  // Each side of the divider can reuse its own lookup tables across frames.
  const transforms = [];
  function transform(input) {
    const values = normalize(input);
    const key = neutral(values) ? '' : keys.map(k => values[k]).join(',');
    const cached = transforms.find(curve => curve.key === key);
    if (cached) return cached;

    const gain = 2 ** values.exposure;
    const saturation = values.saturation / 100;
    const masterSlope = 1 + values.contrast / 100;
    function channelTable(channel) {
      const slope = masterSlope * (1 + values[channel] / 100);
      return Float64Array.from({length: 256}, (_, code) => {
        const exposed = gain === 1 ? code / 255 : srgb(gain * linear(code / 255));
        const shaped = contrastCurve(exposed, slope);
        return saturation === 1 ? Math.round(255 * shaped) : linear(shaped);
      });
    }
    const red = channelTable('red'), green = channelTable('green'), blue = channelTable('blue');
    const toSrgb = saturation === 1 ? null : encodingTable();
    const encode = light => toSrgb[Math.round(65535 * clamp(light, 0, 1))];

    function write(r, g, b, result, offset) {
      const rr = red[r], gg = green[g], bb = blue[b];
      if (saturation === 1) {
        result[offset] = rr;
        result[offset + 1] = gg;
        result[offset + 2] = bb;
      } else {
        const luminance = .2126 * rr + .7152 * gg + .0722 * bb;
        result[offset] = encode(luminance + saturation * (rr - luminance));
        result[offset + 1] = encode(luminance + saturation * (gg - luminance));
        result[offset + 2] = encode(luminance + saturation * (bb - luminance));
      }
      return result;
    }
    const toByte = value => clamp(Math.round(value), 0, 255);
    function colour(r, g, b) {
      return write(toByte(r), toByte(g), toByte(b), [], 0);
    }
    colour.key = key;
    colour.applyTo = (source, destination) => {
      for (let i = 0; i < source.length; i += 4) {
        write(source[i], source[i + 1], source[i + 2], destination, i);
        destination[i + 3] = source[i + 3];
      }
    };
    if (transforms.length === 2) transforms.shift();
    transforms.push(colour);
    return colour;
  }
  const api = {DEFAULTS, normalize, isNeutral, transform};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BoxGrade = api;
})(typeof globalThis === 'object' ? globalThis : this);
