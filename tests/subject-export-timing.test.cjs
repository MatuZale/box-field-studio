'use strict';

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {resolve} = require('node:path');
const {test} = require('node:test');

let playwright;
try { playwright = require('playwright'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const browserName = process.env.STUDIO_TEST_BROWSER || 'chromium';
const available = playwright && spawnSync(ffmpeg, ['-version']).status === 0;
const skip = !available && 'Install Playwright and FFmpeg to run these browser checks';
const width = 192, height = 112, fps = 30, frameCount = 72;
const script = resolve(__dirname, '../browser-export.js');

function fixture(audio) {
  const pixels = Buffer.alloc(width * height * 3 * frameCount);
  for (let frame = 0; frame < frameCount; frame++) {
    const center = 20 + frame % 8 * 20;
    for (let y = 42; y <= 52; y++) {
      const left = ((frame * height + y) * width + center - 4) * 3;
      pixels.fill(245, left, left + 27);
    }
  }
  const tone = audio ? ['-f', 'lavfi', '-i', `sine=frequency=617:duration=${frameCount / fps}`, '-c:a', 'aac'] : [];
  const encoded = spawnSync(ffmpeg, ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`,
    '-r', String(fps), '-i', '-', ...tone, '-c:v', 'libx264', '-bf', '0', '-crf', '8', '-pix_fmt', 'yuv420p',
    '-movflags', '+frag_keyframe+empty_moov', '-f', 'mp4', '-'], {input:pixels});
  assert.equal(encoded.status, 0, encoded.stderr?.toString());
  return encoded.stdout.toString('base64');
}

async function exportInBrowser(t, {startTime, endTime, audio = false, useSubject = true, nativeFrames = true}) {
  const browser = await playwright[browserName].launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.setContent('<button type="button">Export</button>');
  await page.addScriptTag({path:script});
  await page.evaluate(({source, width, height, fps, startTime, endTime, useSubject, nativeFrames}) => {
    if (!nativeFrames) HTMLVideoElement.prototype.requestVideoFrameCallback = undefined;
    const bytes = Uint8Array.from(atob(source), character => character.charCodeAt(0));
    const sourceUrl = URL.createObjectURL(new Blob([bytes], {type:'video/mp4'}));
    const probe = document.createElement('canvas');
    probe.width = width;
    probe.height = height;
    const read = probe.getContext('2d', {willReadFrequently:true});
    const samples = [];
    window.BoxFilters = {
      createSubjectCompositor() {
        return {
          draw(context, frame, _effect, {time}) {
            read.drawImage(frame, 0, 0, width, height);
            const row = read.getImageData(0, 47, width, 1).data;
            const stripe = [];
            for (let x = 0; x < width; x++) if (row[x*4] > 200) stripe.push(x);
            const actual = stripe.length ? (stripe[0] + stripe.at(-1)) / 2 : null;
            const expected = 20 + Math.round(time * fps) % 8 * 20;
            samples.push({time, actual, expected});
            context.drawImage(probe, 0, 0);
          }
        };
      }
    };
    document.querySelector('button').onclick = () => {
      const subjectTrack = useSubject ? {maskAt:time => ({time})} : null;
      const format = BrowserVideoExport.formats().includes('mp4') ? 'mp4' : 'webm';
      window.finished = BrowserVideoExport.render({sourceUrl, width, height, opacity:0, subjectTrack,
        subjectBackground:'keep', format, startTime, endTime, pitch:24}).then(async blob => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let data = '';
        for (let offset = 0; offset < bytes.length; offset += 16384)
          data += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
        return {samples, data:btoa(data)};
      }).finally(() => URL.revokeObjectURL(sourceUrl));
    };
  }, {source:fixture(audio), width, height, fps, startTime, endTime, useSubject, nativeFrames});
  await page.locator('button').click();
  return page.evaluate(() => finished);
}

test('export uses the presented picture time for subject masks including fractional trim boundaries', {skip, timeout:30000}, async t => {
  const {samples} = await exportInBrowser(t, {startTime:.525, endTime:1.825});
  assert.ok(samples.length > 15, 'the recorder should receive moving source frames');
  assert.deepEqual(samples.filter(({actual, expected}) => actual !== expected), []);
  assert.equal(Math.round(samples[0].time * fps), 15);
  assert.ok(samples.at(-1).time >= 1.825 - 2/fps && samples.at(-1).time < 1.825);
});

for (const useSubject of [false, true]) {
  test(`short ${useSubject ? 'subject with a fallback clock' : 'whole-frame'} export retains source audio`, {skip, timeout:30000}, async t => {
    const {samples, data} = await exportInBrowser(t, {startTime:.525, endTime:.59, audio:true, useSubject, nativeFrames:false});
    assert.equal(samples.length > 0, useSubject);
    const audio = spawnSync(ffmpeg, ['-v', 'error', '-i', '-', '-map', '0:a:0', '-f', 's16le', '-'], {
      input:Buffer.from(data, 'base64')
    });
    assert.equal(audio.status, 0, audio.stderr?.toString());
    let peak = 0;
    for (let i = 0; i + 1 < audio.stdout.length; i += 2) peak = Math.max(peak, Math.abs(audio.stdout.readInt16LE(i)));
    assert.ok(peak > 100, 'the chosen tone should be audible');
  });
}
