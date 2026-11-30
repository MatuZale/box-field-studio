'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { extname, resolve, sep } = require('node:path');
const { createInterface } = require('node:readline');
const { after, before, test } = require('node:test');

let playwright;
try { playwright = require('playwright'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
const browserName = process.env.STUDIO_TEST_BROWSER || 'chromium';
const local = process.env.STUDIO_TEST_LOCAL === '1';
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const hasFfmpeg = playwright && spawnSync(ffmpeg, ['-version']).status === 0;
const root = resolve(__dirname, '..');
const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml',
  '.webp':'image/webp', '.png':'image/png', '.mp4':'video/mp4', '.woff2':'font/woff2'};
const width = 240, height = 144, duration = 2;
const center = time => .25 + .25 * time;
let server, helper, browser, studioUrl;

before(async () => {
  if (!playwright) return;
  if (local) {
    helper = spawn(process.env.PYTHON || 'python3', ['studio_server.py', '--no-open', '--port', '0'],
      {cwd:root, stdio:['ignore','pipe','inherit']});
    const lines = createInterface({input:helper.stdout});
    try {
      [studioUrl] = await Promise.race([
        once(lines, 'line'),
        once(helper, 'exit').then(([code]) => { throw new Error(`Studio helper exited with status ${code}`); })
      ]);
    } finally { lines.close(); }
    assert.match(studioUrl, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  } else {
    server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://localhost');
      const name = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (name.startsWith(root + sep)) {
        try {
          const source = await readFile(name);
          res.writeHead(200, {'Content-Type':types[extname(name)] || 'application/octet-stream'});
          return res.end(source);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    studioUrl = `http://127.0.0.1:${server.address().port}/`;
  }
  browser = await playwright[browserName].launch();
}, {timeout:15000});

after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (helper && helper.exitCode === null && helper.signalCode === null) {
    const exited = once(helper, 'exit');
    helper.kill();
    await exited;
  }
});

function fixture(time) {
  const frame = Buffer.alloc(width*height*4);
  for (let y=0; y<height; y++) {
    for (let x=0; x<width; x++) {
      const dx = (x/width-center(time))/.10;
      const dy = (y/height-.50)/.26;
      const foreground = dx**2 + dy**2 < 1;
      const stripe = foreground && (x+y)%23 < 7;
      const offset = (y*width+x)*4;
      frame[offset] = foreground ? (stripe ? 252 : 225) : 25 + Math.round(y*.25);
      frame[offset+1] = foreground ? (stripe ? 184 : 108) : 67 + Math.round(x*.22);
      frame[offset+2] = foreground ? (stripe ? 78 : 32) : 68 + Math.round(y*.26);
      frame[offset+3] = 255;
    }
  }
  return frame;
}

async function openStudio(t, options = {}) {
  const page = await browser.newPage({acceptDownloads:true, viewport:{width:1280, height:920}, ...options});
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(studioUrl);
  return page;
}

async function load(page, file) {
  await page.locator('#fileInput').setInputFiles(file);
  await page.waitForFunction(name => document.querySelector('#fileName').textContent === name, file.name);
  await page.waitForFunction(() => !document.querySelector('#subjectScopeSetting').disabled);
  await page.evaluate(() => new Promise(requestAnimationFrame));
}

async function rgbaPng(page, rgba, name = 'subject.png') {
  const base64 = await page.evaluate(async ({width, height, rgba}) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const pixels = Uint8ClampedArray.from(atob(rgba), char => char.charCodeAt(0));
    canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  }, {width, height, rgba:rgba.toString('base64')});
  return {name, mimeType:'image/png', buffer:Buffer.from(base64, 'base64')};
}

async function getPixel(page, x, y, image) {
  return page.evaluate(async ({x, y, image}) => {
    let canvas = document.querySelector('#preview');
    if (image) {
      const blob = new Blob([Uint8Array.from(atob(image), char => char.charCodeAt(0))], {type:'image/png'});
      const bitmap = await createImageBitmap(blob);
      canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
    }
    return Array.from(canvas.getContext('2d').getImageData(Math.floor(x*canvas.width), Math.floor(y*canvas.height), 1, 1).data);
  }, {x, y, image});
}

const choose = (page, group, value) => page.locator(`label:has(> input[name="${group}"][value="${value}"])`).click();

async function startSelection(page) {
  await page.locator('#subjectStart').click();
  await page.locator('#subjectOverlay').waitFor({state:'visible'});
}

async function dragSelection(page, cx) {
  const {x, y, width, height} = await page.locator('#subjectOverlay').boundingBox();
  await page.mouse.move(x + (cx + .12)*width, y + .79*height);
  await page.mouse.down();
  await page.mouse.move(x + (cx - .12)*width, y + .21*height, {steps:7});
  await page.mouse.up();
}

async function waitReady(page) {
  await page.waitForFunction(() => ['Subject selected.', 'Obiekt zaznaczony.'].includes(document.querySelector('#subjectStatus').textContent));
  await page.evaluate(() => new Promise(requestAnimationFrame));
}

const browserSkip = playwright ? false : 'Install Playwright to run the browser checks';

test('select a subject using the keyboard and preserve or hide the background in comparison and PNG', {skip:browserSkip}, async t => {
  const page = await openStudio(t, browserName === 'webkit' ? {viewport:{width:390,height:844}, hasTouch:true, isMobile:true} : {});
  const image = await rgbaPng(page, fixture(1));
  await load(page, image);
  await choose(page, 'view', 'source');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const sourceBackground = await getPixel(page, .83, .20);
  const sourceSubject = await getPixel(page, .53, .50);
  await choose(page, 'view', 'split');
  await page.locator('#pair').selectOption('source');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.notDeepEqual(await getPixel(page, .83, .20), sourceBackground, 'whole-frame effect also processes the background');
  await page.locator('[data-lang-choice="pl"]').click();
  assert.equal(await page.locator('#subjectScopeSetting legend').textContent(), 'Zakres filtra');
  await choose(page, 'subjectScope', 'subject');
  await startSelection(page);
  assert.equal(await page.locator('#previewSplit').isHidden(), true);
  assert.equal(await page.locator('#subjectOverlay').evaluate(node => document.activeElement === node), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#subjectOverlay').isHidden(), true);
  await startSelection(page);
  for (let i=0; i<5; i++) await page.keyboard.press('ArrowRight');
  for (let i=0; i<7; i++) await page.keyboard.press('Shift+ArrowLeft');
  for (let i=0; i<6; i++) await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.match(await page.locator('#subjectCoordinates').textContent(), /szerokość 30%/);
  await page.keyboard.press('Enter');
  await waitReady(page);
  assert.equal(await page.locator('#previewSplit').isVisible(), true);
  assert.deepEqual(await getPixel(page, .83, .20), sourceBackground);
  assert.notDeepEqual(await getPixel(page, .53, .50), sourceSubject);
  await choose(page, 'subjectBackground', 'hide');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal((await getPixel(page, .83, .20))[3], 0);
  assert.equal((await getPixel(page, .16, .20))[3], 255, 'original side remains visible');
  assert.equal((await getPixel(page, .53, .50))[3], 255);
  const downloadStarted = page.waitForEvent('download');
  await page.locator('#saveFrame').click();
  const download = await downloadStarted;
  const png = (await readFile(await download.path())).toString('base64');
  assert.equal((await getPixel(page, .83, .20, png))[3], 0);
  assert.equal((await getPixel(page, .53, .50, png))[3], 255);
  await choose(page, 'subjectScope', 'frame');
  assert.equal(await page.locator('#subjectOptions').isHidden(), true);
  await choose(page, 'subjectScope', 'subject');
  await waitReady(page);
  assert.equal((await getPixel(page, .83, .20))[3], 0, 'switching filter area preserves the tracked mask');
  const replacement = await rgbaPng(page, fixture(.5), 'replacement.png');
  await load(page, replacement);
  assert.equal(await page.locator('input[name="subjectScope"][value="frame"]').isChecked(), true);
  assert.equal(await page.locator('#subjectOptions').isHidden(), true);

  const flat = await rgbaPng(page, Buffer.alloc(width*height*4, Buffer.from([36,66,59,255])), 'flat.png');
  await load(page, flat);
  await choose(page, 'subjectScope', 'subject');
  await startSelection(page);
  await page.keyboard.press('Enter');
  await page.getByText('Nie udało się wydzielić obiektu. Zaznacz go ciaśniejszym prostokątem.').waitFor();
  assert.equal(await page.locator('#saveFrame').isDisabled(), true);
  await choose(page, 'subjectScope', 'frame');
  assert.equal(await page.locator('#saveFrame').isEnabled(), true);
});

function checkedFfmpeg(args, input) {
  const result = spawnSync(ffmpeg, ['-loglevel','error', ...args], {input, maxBuffer:16*1024*1024});
  assert.equal(result.status, 0, result.stderr?.toString() || String(result.error));
  return result.stdout;
}

async function seek(page, time) {
  await page.locator('#seek').evaluate((input, value) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }, time);
  await page.waitForFunction(value => Math.abs(document.querySelector('#seek').valueAsNumber - value) < .02, time);
}

async function waitAlpha(page, x, y, expected) {
  await page.waitForFunction(({x,y,expected}) => {
    const canvas = document.querySelector('#preview');
    return canvas.getContext('2d').getImageData(Math.floor(x*canvas.width), Math.floor(y*canvas.height), 1, 1).data[3] === expected;
  }, {x,y,expected});
}

test(`track a moving subject across seeks and composite both backgrounds in a trimmed ${local ? 'local' : 'browser'} video`, {
  skip:browserSkip || (!hasFfmpeg && 'Install FFmpeg to build and decode a small video fixture'), timeout:45000
}, async t => {
  const fps = 30;
  const raw = Buffer.concat(Array.from({length:fps*duration}, (_,index) => fixture(index/fps)));
  const buffer = checkedFfmpeg(['-f','rawvideo','-pix_fmt','rgba','-s',`${width}x${height}`,'-r',String(fps),'-i','pipe:0',
    '-c:v','libx264','-pix_fmt','yuv420p','-g','12','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'], raw);
  const page = await openStudio(t);
  await load(page, {name:'moving-subject.mp4', mimeType:'video/mp4', buffer});
  await seek(page, 1);
  await page.waitForFunction(() => document.querySelector('#clock').textContent === '00:01.00');
  await choose(page, 'subjectScope', 'subject');
  await startSelection(page);
  await dragSelection(page, center(1));
  await waitReady(page);
  await choose(page, 'subjectBackground', 'hide');
  await seek(page, .25);
  await waitAlpha(page, center(.25), .5, 255);
  await waitAlpha(page, center(1), .5, 0);
  await seek(page, 1.75);
  await waitAlpha(page, center(1.75), .5, 255);
  await waitAlpha(page, center(1), .5, 0);

  await page.locator('#setOut').click();
  await seek(page, .30);
  await page.locator('#setIn').click();
  async function saveVideo() {
    await page.locator('#saveFilm').click();
    const formats = await page.locator('#exportFormat option').evaluateAll(options => options.map(option => option.value));
    if (!formats.length && !local) {
      t.diagnostic('This browser has no video recorder. Tracking and seeking passed.');
      await page.locator('#cancelExport').click();
      return null;
    }
    const preferred = local ? 'mp4' : 'webm';
    await page.locator('#exportFormat').selectOption(formats.includes(preferred) ? preferred : formats[0]);
    if (local) assert.match(await page.locator('#exportMethod').textContent(), /^FFmpeg/);
    const saved = page.waitForEvent('download', {timeout:20000});
    await page.locator('#startExport').click();
    return (await saved).path();
  }
  const hidden = await saveVideo();
  if (!hidden) return;
  const getFrame = (file, at) => checkedFfmpeg(['-ss',String(at),'-i',file,'-frames:v','1','-vf',
    `scale=${width}:${height}`,'-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
  const pixel = (frame, x, y) => Array.from(frame.subarray((Math.floor(y*height)*width+Math.floor(x*width))*3,
    (Math.floor(y*height)*width+Math.floor(x*width))*3+3));
  const early = getFrame(hidden, .18), late = getFrame(hidden, 1.10);
  assert.equal(early.length, width*height*3);
  assert.equal(late.length, width*height*3);
  assert.ok(Math.max(...pixel(early, center(.48), .50)) > 65, 'object is visible near its early position');
  assert.ok(Math.max(...pixel(early, center(1.40), .50)) < 22, 'future position has no effect yet');
  assert.ok(Math.max(...pixel(late, center(1.40), .50)) > 65, 'object is visible near its later position');
  assert.ok(Math.max(...pixel(late, center(.48), .50)) < 22, 'effect has left its earlier position');

  await choose(page, 'subjectBackground', 'keep');
  const kept = getFrame(await saveVideo(), .18);
  assert.equal(kept.length, width*height*3);
  // Use the same encoder for the source baseline, since video codecs and
  // browser colour management may shift even an unfiltered RGB pixel.
  await choose(page, 'subjectScope', 'frame');
  await page.locator('#opacity').evaluate(input => {
    input.value = 0;
    input.dispatchEvent(new Event('input'));
  });
  const baseline = getFrame(await saveVideo(), .18);
  assert.equal(baseline.length, width*height*3);
  for (const [x, y] of [[.87,.20], [.30,.15], [.55,.50]]) {
    const encoded = pixel(kept, x, y), original = pixel(baseline, x, y);
    assert.ok(encoded.every((value, channel) => Math.abs(value-original[channel]) < 8),
      `exported background ${encoded} differs from unfiltered export ${original} at ${x}, ${y}`);
  }
  assert.ok(pixel(kept, center(.48), .50).some((value, channel) =>
    Math.abs(value-pixel(baseline, center(.48), .50)[channel]) > 25));
});
