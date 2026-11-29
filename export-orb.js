// Two radial particle streams diverge from around 70% of the orb's radius.
// The fixed-size status canvas is independent of the preview and encoder.
(function () {
  'use strict';

  const SIZE = 128;
  const CENTER = SIZE / 2;
  const RADIUS = 37;
  const LOOP_SECONDS = 5.1;
  const SECONDS_PER_SWATCH = 1.7;
  const TAU = Math.PI * 2;
  const FRAME_RATE = 30;

  function surface(size) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    return canvas;
  }

  function makeParticles() {
    let seed = 0x37b1d44e;
    function random() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    const lanes = Array.from({ length: 73 }, () => random() * TAU);
    const particles = [];
    for (let i = 0; i < 540; i++) {
      const angle = random() < 0.61 ? lanes[i % lanes.length] + (random() - 0.5) * 0.07 : random() * TAU;
      const size = random() ** 3.7;
      const kind = i < 138 ? 'core' : i < 336 ? 'in' : 'out';
      const roll = random() * TAU;
      const particle = {
        kind, angle, roll,
        phase: random(),
        cycles: 2 + Math.floor(random() * 3),
        split: 0.7 + 0.055 * Math.sin(roll),
        depth: random(),
        width: 0.86 + 1.55 * size,
        tail: 1.02 + 3 * size,
        brightness: (0.35 + 0.65 * random()) * (0.86 - 0.41 * Math.sin(angle)),
        drift: random() * TAU
      };
      particles.push(particle);
      if (kind === 'out' && i % 4 === 0) {
        particles.push({ ...particle, kind: 'in', depth: random(), brightness: particle.brightness * 0.8 });
      }
    }
    return particles;
  }

  function normaliseColor(value) {
    const hex = String(value || '').toLowerCase();
    if (/^#[a-f0-9]{6}$/.test(hex)) return hex;
    if (/^#[a-f0-9]{3}$/.test(hex)) return '#' + [...hex.slice(1)].map(digit => digit + digit).join('');
    return '#b8cce8';
  }

  function makeSurfaces(hex) {
    const packed = parseInt(hex.slice(1), 16);
    const channels = [packed >> 16, (packed >> 8) & 255, packed & 255];
    const tone = (strength, grey, alpha) =>
      'rgba(' + channels.map(value => Math.round(strength * value + grey)).join(',') + ',' + alpha + ')';

    const halo = surface(SIZE);
    const context = halo.getContext('2d');
    const light = context.createRadialGradient(CENTER, CENTER, 0, CENTER, CENTER, CENTER);
    // The core remains white, including when a custom cassette uses a very dark colour.
    const glowStops = [
      [0, '#ffffff'], [0.10, tone(0.17, 208, 1)], [0.21, tone(0.46, 103, 1)],
      [0.35, tone(0.45, 29, 1)], [0.50, tone(0.29, 21, 0.98)],
      [0.61, tone(0.53, 8, 0.65)], [0.77, tone(0.70, 5, 0.29)],
      [0.90, tone(0.75, 4, 0.10)], [1, tone(0.75, 4, 0)]
    ];
    for (const [offset, color] of glowStops) light.addColorStop(offset, color);
    context.fillStyle = light;
    context.fillRect(0, 0, SIZE, SIZE);

    const spark = surface(24);
    const brush = spark.getContext('2d');
    const filament = brush.createRadialGradient(12, 12, 0, 12, 12, 12);
    filament.addColorStop(0, '#ffffff');
    filament.addColorStop(0.22, tone(0.23, 195, 0.98));
    filament.addColorStop(0.45, tone(0.37, 127, 0.68));
    filament.addColorStop(0.7, tone(0.58, 71, 0.25));
    filament.addColorStop(1, tone(0.7, 46, 0));
    brush.fillStyle = filament;
    brush.fillRect(0, 0, 24, 24);
    return { color: hex, halo, spark };
  }

  function distance(particle, phase) {
    if (particle.kind === 'core') return 0.02 + (0.30 + 0.16 * particle.depth) * (1 - phase) ** 1.35;
    const inward = particle.kind === 'in';
    const limit = inward ? 0.16 + 0.19 * particle.depth : 0.925 + 0.083 * particle.depth;
    return limit + (particle.split - limit) * (1 - phase) ** (inward ? 2.35 : 2.45);
  }

  // Add the weighted layers on a clear surface so even the translucent rim
  // keeps its opacity halfway between two colours.
  function blend(context, from, to, weight) {
    context.clearRect(0, 0, from.width, from.height);
    context.globalCompositeOperation = 'lighter';
    context.globalAlpha = 1 - weight;
    context.drawImage(from, 0, 0);
    if (weight > 0) {
      context.globalAlpha = weight;
      context.drawImage(to, 0, 0);
    }
    context.globalAlpha = 1;
  }

  function create(canvas) {
    let context, sparkBlend, particles, motionPreference;
    let artwork = [];
    let active = false, requestId = 0, startTime = 0, lastFrame = -1;

    function draw(seconds) {
      const cycle = (seconds / LOOP_SECONDS) % 1;
      const position = (seconds / SECONDS_PER_SWATCH) % artwork.length;
      const index = Math.floor(position);
      const from = artwork[index], to = artwork[(index + 1) % artwork.length];
      const fraction = position - index;
      const weight = from === to ? 0 : fraction * fraction * (3 - 2 * fraction);
      context.setTransform(1, 0, 0, 1, 0, 0);
      blend(context, from.halo, to.halo, weight);
      let spark = from.spark;
      if (weight > 0) {
        blend(sparkBlend, from.spark, to.spark, weight);
        spark = sparkBlend.canvas;
      }
      for (const particle of particles) {
        const phase = (particle.phase + particle.cycles * cycle) % 1;
        const radius = distance(particle, phase);
        const angle = particle.angle + 0.018 * Math.sin(TAU * cycle + particle.drift);
        const fade = Math.min(phase / 0.095, (1 - phase) / 0.2, 1);
        const lens = 1.03 + 0.24 * Math.cos(particle.roll + TAU * cycle);
        const length = (particle.tail + 1.05 * radius) * lens;
        const width = particle.width * lens;
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);
        context.setTransform(dx, dy, -dy, dx, CENTER + dx * RADIUS * radius, CENTER + dy * RADIUS * radius);
        context.globalAlpha = Math.min(1, particle.brightness * fade * fade * (3 - 2 * fade));
        context.drawImage(spark, -length, -width, 2 * length, 2 * width);
      }
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      context.globalCompositeOperation = 'source-over';
    }

    function tick(now) {
      const elapsed = Math.max(0, (now - startTime) / 1000);
      const frame = Math.floor(elapsed * FRAME_RATE);
      if (frame !== lastFrame) {
        draw(elapsed);
        lastFrame = frame;
      }
      requestId = requestAnimationFrame(tick);
    }

    function refresh() {
      cancelAnimationFrame(requestId);
      requestId = 0;
      if (!active || document.hidden) return;
      const now = performance.now();
      draw(motionPreference.matches ? 0 : (now - startTime) / 1000);
      if (!motionPreference.matches) requestId = requestAnimationFrame(tick);
    }

    function setPalette(value) {
      const stops = Array.isArray(value) && value.length ? value : [value];
      const colors = stops.map(normaliseColor);
      if (colors.length === artwork.length && colors.every((color, i) => color === artwork[i].color)) return;
      const cache = new Map(artwork.map(layer => [layer.color, layer]));
      artwork = colors.map(color => {
        if (!cache.has(color)) cache.set(color, makeSurfaces(color));
        return cache.get(color);
      });
      if (active) refresh();
    }

    function start(value) {
      if (active) {
        if (value !== undefined) setPalette(value);
        return;
      }
      context = context || canvas.getContext('2d');
      if (!context) return;
      if (!particles) {
        canvas.width = canvas.height = SIZE;
        sparkBlend = surface(24).getContext('2d');
        particles = makeParticles();
        motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
      }
      if (value !== undefined || !artwork.length) setPalette(value);
      active = true;
      lastFrame = -1;
      startTime = performance.now();
      motionPreference.addEventListener('change', refresh);
      document.addEventListener('visibilitychange', refresh);
      refresh();
    }

    function stop() {
      if (!active) return;
      active = false;
      cancelAnimationFrame(requestId);
      requestId = 0;
      motionPreference.removeEventListener('change', refresh);
      document.removeEventListener('visibilitychange', refresh);
    }

    return { start, setColor: setPalette, stop };
  }

  window.BoxFieldExportOrb = { create };
})();
